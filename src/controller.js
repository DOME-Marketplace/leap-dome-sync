import { getLeapProducts } from "./services/leapMarketApi.js";
import { getDomeResource, postDomeProduct, postDomeProductOffering, postProductOfferingPrice, patchProductSpecification, patchProductOffering } from "./services/domeMarketApi.js";
import { mapToProductSpecificationPayload, mapToProductOfferingPayload, mapToProductSpecificationPatch, mapToProductOfferingPatch, buildContactUsPricePayload, specFingerprint, offeringFingerprint } from "./transformer.js";
import { saveMapping, saveDomeSpecificationId, saveDomeOfferingId, saveDomePriceId, saveHash, clearDomeIds, initializeSchema, getMappingByLeapId } from "./services/database.js";
import { logSyncError } from "./services/errorLog.js";

// Terminal DOME statuses: the resource can never go back to Launched/Active
const TERMINAL_STATUSES = ["retired", "obsolete"];
const isTerminal = (resource) => TERMINAL_STATUSES.includes(String(resource?.lifecycleStatus ?? "").toLowerCase());

/**
 * Thrown by runSync when a sync is already running
 */
export class SyncInProgressError extends Error {
  constructor(startedAt) {
    super(`Sync already in progress (started at ${startedAt})`);
    this.name = "SyncInProgressError";
    this.startedAt = startedAt;
  }
}

// In-memory lock: only valid with a single service instance
const syncState = {
  inProgress: false,
  lastStartedAt: null,
  lastFinishedAt: null,
  lastStatus: null, // "ok" | "error"
  lastError: null
};

export function getSyncStatus() {
  return { ...syncState };
}

/**
 * Runs a sync. options.force = true sends the PATCHes even when the Leap data
 * did not change (e.g. after manual edits on DOME).
 */
export async function runSync({ force = false } = {}) {
  if (syncState.inProgress) {
    throw new SyncInProgressError(syncState.lastStartedAt);
  }

  syncState.inProgress = true;
  syncState.lastStartedAt = new Date().toISOString();
  try {
    const results = await doSync({ force });
    syncState.lastStatus = "ok";
    syncState.lastError = null;
    return results;
  } catch (err) {
    // Errors that abort the whole sync (e.g. Leap read failed)
    logSyncError("sync", err);
    syncState.lastStatus = "error";
    syncState.lastError = err.message;
    throw err;
  } finally {
    syncState.inProgress = false;
    syncState.lastFinishedAt = new Date().toISOString();
  }
}

async function doSync({ force }) {
  console.log(`▶ Sync started${force ? " (force: PATCH even if unchanged)" : ""}...`);

  // Initialize the database schema (creates tables if missing)
  initializeSchema();

  // Step 1: read products from Leap
  console.log("\n📋 Step 1: reading products from Leap...");
  const leapProducts = await getLeapProducts();
  console.log(`✓ Found ${leapProducts.length} products on Leap`);

  // Step 2: save the mappings in the database (even with null DOME ids)
  console.log("\n📋 Step 2: saving mappings to the database...");
  for (const lp of leapProducts) {
    if (!lp.id) {
      console.warn(`⚠ Leap product without id, skipped`);
      continue;
    }

    // No matching against pre-existing DOME products: dome ids = null
    saveMapping(lp.id, null);
    console.log(`  └─ Initial mapping: leap_id=${lp.id}`);
  }

  // Step 3: for each product check the mapped offering on DOME, then PATCH or POST
  console.log("\n📋 Step 3: syncing products to DOME (check offering → PATCH / POST)...");
  const results = [];

  for (const p of leapProducts) {
    if (!p.id) {
      console.warn(`⚠ Leap product without id, skipped`);
      continue;
    }

    try {
      let mapping = getMappingByLeapId(p.id);
      const existingOfferingId = mapping?.dome_offering_id;

      // Targeted check of the mapped offering:
      //   found → PATCH (or skip if Retired/Obsolete); 404 → recreate;
      //   any other error → skip (never recreate when in doubt)
      let existingOffering = null;
      if (existingOfferingId) {
        try {
          existingOffering = await getDomeResource("productOffering", existingOfferingId);
        } catch (err) {
          logSyncError(`dome:getProductOffering leap_id=${p.id}`, err);
          console.error(`  ✗ Check of offering ${existingOfferingId} for ${p.id} failed: ${err.message}. Product skipped.`);
          results.push({
            leap_id: p.id,
            status: "skipped",
            operation: "CHECK",
            dome_offering_id: existingOfferingId,
            error: err.message
          });
          continue;
        }
      }

      if (existingOffering && isTerminal(existingOffering)) {
        // Offering retired on DOME: deliberate choice, neither updated nor recreated
        console.log(`  ⏸ Product ${p.id}: offering ${existingOfferingId} is ${existingOffering.lifecycleStatus} on DOME. Excluded from sync.`);
        results.push({
          leap_id: p.id,
          status: "retired",
          operation: "NONE",
          dome_offering_id: existingOfferingId,
          lifecycleStatus: existingOffering.lifecycleStatus
        });
        continue;
      }

      if (existingOffering) {
        results.push(await updateOnDome(p, mapping, existingOffering, force));
        continue;
      }

      if (existingOfferingId) {
        // Offerings are never deleted on DOME: a 404 means the environment was wiped.
        // Reset all ids and recreate from scratch.
        console.log(`  ⚠ Product ${p.id}: offering ${existingOfferingId} not found on DOME (404). Resetting mapping and recreating...`);
        clearDomeIds(p.id);
        mapping = getMappingByLeapId(p.id);
      } else if (mapping?.dome_specification_id || mapping?.dome_price_id) {
        console.log(`  ℹ Leap product ${p.id}: previous creation incomplete, resuming...`);
      } else {
        console.log(`  ℹ Leap product ${p.id} is new: creating on DOME...`);
      }
      results.push(await createOnDome(p, mapping));

    } catch (err) {
      logSyncError(`sync leap_id=${p.id}`, err);
      console.error(`✗ Unexpected error syncing product ${p.id}:`, err.message);
      results.push({
        leap_id: p.id,
        status: "error",
        error: err.message
      });
    }
  }

  console.log("\n▶ Sync completed.");
  return results;
}

/**
 * Product already on DOME: PATCH productSpecification and/or productOffering,
 * only for the parts whose Leap data changed since the last successful PATCH
 * (or all of them with force).
 * The productOfferingPrice is not touched: the one already linked to the offering stays.
 */
async function updateOnDome(p, mapping, existingOffering, force) {
  const specId = mapping.dome_specification_id;
  const offeringId = mapping.dome_offering_id;
  let specError = null;
  let offeringError = null;

  // Backfill dome_price_id for mappings created before it was stored
  if (!mapping.dome_price_id) {
    const linkedPrices = Array.isArray(existingOffering.productOfferingPrice) ? existingOffering.productOfferingPrice : [];
    if (linkedPrices.length > 1) {
      console.warn(`  ⚠ Offering ${offeringId} has ${linkedPrices.length} linked productOfferingPrices: saving the first one`);
    }
    const linkedPriceId = linkedPrices[0]?.id;
    if (linkedPriceId) {
      saveDomePriceId(p.id, linkedPriceId);
      console.log(`  └─ Saved dome_price_id (from existing offering): ${linkedPriceId}`);
    }
  }

  const specHash = specFingerprint(p);
  const offeringHash = offeringFingerprint(p);
  const specChanged = force || specHash !== mapping.spec_hash;
  const offeringChanged = force || offeringHash !== mapping.offering_hash;

  if (!specChanged && !offeringChanged) {
    console.log(`  = Product ${p.id} unchanged since the last sync: no PATCH`);
    return {
      leap_id: p.id,
      status: "unchanged",
      operation: "NONE",
      dome_specification_id: specId,
      dome_offering_id: offeringId
    };
  }

  const parts = [specChanged && "spec", offeringChanged && "offering"].filter(Boolean).join(" + ");
  console.log(`  ℹ Product ${p.id} mapped on DOME (spec=${specId}, offering=${offeringId}): PATCH ${parts}...`);

  if (specChanged) {
    try {
      await patchProductSpecification(specId, mapToProductSpecificationPatch(p));
      saveHash(p.id, "spec_hash", specHash);
      console.log(`  ✓ PATCH productSpecification for ${p.id}: ok`);
    } catch (err) {
      specError = err.message || String(err);
      logSyncError(`dome:patchProductSpecification leap_id=${p.id}`, err);
      console.warn(`  ⚠ PATCH productSpecification for ${p.id} failed: ${specError}`);
    }
  }

  if (offeringChanged) {
    try {
      await patchProductOffering(offeringId, mapToProductOfferingPatch(p));
      saveHash(p.id, "offering_hash", offeringHash);
      console.log(`  ✓ PATCH productOffering for ${p.id}: ok`);
    } catch (err) {
      offeringError = err.message || String(err);
      logSyncError(`dome:patchProductOffering leap_id=${p.id}`, err);
      console.warn(`  ⚠ PATCH productOffering for ${p.id} failed: ${offeringError}`);
    }
  }

  console.log(`✓ Product ${p.id} updated on DOME (PATCH ${parts})`);

  return {
    leap_id: p.id,
    status: specError || offeringError ? "partial" : "ok",
    dome_specification_id: specId,
    dome_offering_id: offeringId,
    operation: "PATCH",
    patched: { specification: specChanged, offering: offeringChanged },
    specError,
    offeringError
  };
}

/**
 * Checks whether a resource created by a previous attempt (never linked to an offering)
 * can be reused. Returns the resource, or null if it must be created again (404 or terminal status).
 * Other errors are rethrown: the product will be skipped.
 */
async function findReusable(resourceType, id, leapId) {
  if (!id) return null;
  const resource = await getDomeResource(resourceType, id);
  if (!resource) {
    console.log(`  └─ ${resourceType} ${id} not found on DOME (404): will be created again`);
    return null;
  }
  if (isTerminal(resource)) {
    console.log(`  └─ ${resourceType} ${id} is ${resource.lifecycleStatus}: will be created again`);
    return null;
  }
  console.log(`  └─ Reusing ${resourceType} ${id} from a previous attempt for ${leapId}`);
  return resource;
}

/**
 * Creates the product on DOME: spec → price → offering.
 * If a previous attempt was interrupted, reuses the spec and price already created
 * (never linked to an offering), so no orphan resources are left at every cycle.
 * IDs are saved to the DB as soon as they are created.
 */
async function createOnDome(p, mapping) {
  let specId = null;

  try {
    // productSpecification: reuse (+ PATCH with current Leap data) or POST
    let specHref;
    const reusableSpec = await findReusable("productSpecification", mapping?.dome_specification_id, p.id);
    if (reusableSpec) {
      specId = reusableSpec.id;
      specHref = reusableSpec.href ?? specId;
      await patchProductSpecification(specId, mapToProductSpecificationPatch(p));
      saveHash(p.id, "spec_hash", specFingerprint(p));
      console.log(`  ✓ PATCH of reused productSpecification for ${p.id}: ${specId}`);
    } else {
      const specResp = await postDomeProduct(mapToProductSpecificationPayload(p));
      specId = specResp?.id ?? specResp?.data?.id;
      if (!specId) {
        throw new Error("No specId returned from productSpecification POST");
      }
      specHref = specResp?.href ?? specId;
      console.log(`  ✓ POST productSpecification for ${p.id}: got specId ${specId}`);
      saveDomeSpecificationId(p.id, specId);
      saveHash(p.id, "spec_hash", specFingerprint(p));
      console.log(`  └─ Saved dome_specification_id to DB: ${specId}`);
    }

    // productOfferingPrice: reuse (only if never linked to an offering) or POST
    let priceId;
    const reusablePrice = await findReusable("productOfferingPrice", mapping?.dome_price_id, p.id);
    if (reusablePrice) {
      priceId = reusablePrice.id;
    } else {
      const priceResp = await postProductOfferingPrice(buildContactUsPricePayload());
      priceId = priceResp?.id ?? priceResp?.data?.id;
      if (!priceId) {
        throw new Error("No priceId returned from productOfferingPrice POST");
      }
      console.log(`  ✓ productOfferingPrice created: ${priceId}`);
      saveDomePriceId(p.id, priceId);
    }

    // productOffering (references spec and price)
    const offeringPayload = mapToProductOfferingPayload(p, specId, specHref, priceId);
    const offeringResp = await postDomeProductOffering(offeringPayload);
    const offeringId = offeringResp?.id ?? offeringResp?.data?.id;
    if (!offeringId) {
      throw new Error("No domeOfferingId returned from productOffering POST");
    }
    console.log(`  ✓ POST productOffering for ${p.id}: got domeOfferingId ${offeringId}`);
    saveDomeOfferingId(p.id, offeringId);
    saveHash(p.id, "offering_hash", offeringFingerprint(p));
    console.log(`  └─ Mapping complete: leap_id=${p.id}, spec=${specId}, price=${priceId}, offering=${offeringId}`);

    console.log(`✓ Product ${p.id} synced to DOME (spec + price + offering)`);

    return {
      leap_id: p.id,
      status: "ok",
      dome_specification_id: specId,
      dome_offering_id: offeringId,
      operation: "POST",
      reused: { specification: !!reusableSpec, price: !!reusablePrice },
      domeMarketResponse: offeringResp
    };

  } catch (err) {
    logSyncError(`dome:create leap_id=${p.id}`, err);
    console.error(`✗ Error creating product ${p.id}:`, err.message);
    return {
      leap_id: p.id,
      status: "error",
      error: err.message,
      dome_specification_id: specId,
      operation: "POST",
      dome_offering_id: null
    };
  }
}
