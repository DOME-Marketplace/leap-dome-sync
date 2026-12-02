import { getLeapProducts } from "./services/leapMarketApi.js";
import { getDomeResource, postDomeProduct, postDomeProductOffering, postProductOfferingPrice, patchProductSpecification, patchProductOffering } from "./services/domeMarketApi.js";
import { mapToProductSpecificationPayload, mapToProductOfferingPayload, mapToProductSpecificationPatch, mapToProductOfferingPatch, buildContactUsPricePayload } from "./transformer.js";
import { saveMapping, saveDomeSpecificationId, saveDomeOfferingId, saveDomePriceId, clearDomeIds, initializeSchema, getMappingByLeapId } from "./services/database.js";
import { logSyncError } from "./services/errorLog.js";

// Stati Dome terminali: la risorsa non può tornare Launched/Active
const TERMINAL_STATUSES = ["retired", "obsolete"];
const isTerminal = (resource) => TERMINAL_STATUSES.includes(String(resource?.lifecycleStatus ?? "").toLowerCase());

/**
 * Errore lanciato da runSync quando una sync è già in esecuzione
 */
export class SyncInProgressError extends Error {
  constructor(startedAt) {
    super(`Sync già in corso (avviata alle ${startedAt})`);
    this.name = "SyncInProgressError";
    this.startedAt = startedAt;
  }
}

// Lock in-memory: valido solo con una singola istanza del servizio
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

export async function runSync() {
  if (syncState.inProgress) {
    throw new SyncInProgressError(syncState.lastStartedAt);
  }

  syncState.inProgress = true;
  syncState.lastStartedAt = new Date().toISOString();
  try {
    const results = await doSync();
    syncState.lastStatus = "ok";
    syncState.lastError = null;
    return results;
  } catch (err) {
    // Errori che interrompono l'intera sync (es. lettura Leap fallita)
    logSyncError("sync", err);
    syncState.lastStatus = "error";
    syncState.lastError = err.message;
    throw err;
  } finally {
    syncState.inProgress = false;
    syncState.lastFinishedAt = new Date().toISOString();
  }
}

async function doSync() {
  console.log("▶ Inizio sincronizzazione...");

  // Inizializza schema del database (crea tabelle se non esistono)
  initializeSchema();

  // Step 1: Leggi prodotti da Leap
  console.log("\n📋 Step 1: Lettura prodotti da Leap...");
  const leapProducts = await getLeapProducts();
  console.log(`✓ Trovati ${leapProducts.length} prodotti da Leap`);

  // Step 2: Salva le associazioni nel database (anche con id nullo)
  console.log("\n📋 Step 2: Salvataggio associazioni nel database...");
  for (const lp of leapProducts) {
    if (!lp.id) {
      console.warn(`⚠ Prodotto Leap senza id, skippato`);
      continue;
    }

    // Nessuna logica di matching con prodotti Dome preesistenti: dome_id = null
    saveMapping(lp.id, null);
    console.log(`  └─ Associazione iniziale: leap_id=${lp.id}`);
  }

  // Step 3: Per ogni prodotto verifica l'offering mappato su Dome, poi PATCH o POST
  console.log("\n📋 Step 3: Sincronizzazione prodotti su Dome (verifica offering → PATCH / POST)...");
  const results = [];

  for (const p of leapProducts) {
    if (!p.id) {
      console.warn(`⚠ Prodotto Leap senza id, skippato nel POST`);
      continue;
    }

    try {
      let mapping = getMappingByLeapId(p.id);
      const existingOfferingId = mapping?.dome_offering_id;

      // Verifica puntuale dell'offering mappato:
      //   trovato → PATCH (o skip se Retired/Obsolete); 404 → ricreazione;
      //   qualsiasi altro errore → skip (mai ricreare nel dubbio)
      let existingOffering = null;
      if (existingOfferingId) {
        try {
          existingOffering = await getDomeResource("productOffering", existingOfferingId);
        } catch (err) {
          logSyncError(`dome:getProductOffering leap_id=${p.id}`, err);
          console.error(`  ✗ Verifica offering ${existingOfferingId} per ${p.id} fallita: ${err.message}. Prodotto saltato.`);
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
        // Offering ritirato su Dome: scelta deliberata, non si aggiorna né si ricrea
        console.log(`  ⏸ Prodotto ${p.id}: offering ${existingOfferingId} in stato ${existingOffering.lifecycleStatus} su Dome. Escluso dalla sync.`);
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
        results.push(await updateOnDome(p, mapping, existingOffering));
        continue;
      }

      if (existingOfferingId) {
        // Gli offering su Dome non vengono mai cancellati: un 404 significa ambiente ripulito.
        // Si azzerano tutti gli ID e si ricrea da zero.
        console.log(`  ⚠ Prodotto ${p.id}: offering ${existingOfferingId} non trovato su Dome (404). Reset mapping e ricreazione...`);
        clearDomeIds(p.id);
        mapping = getMappingByLeapId(p.id);
      } else if (mapping?.dome_specification_id || mapping?.dome_price_id) {
        console.log(`  ℹ Prodotto Leap ${p.id}: creazione precedente incompleta, ripresa...`);
      } else {
        console.log(`  ℹ Prodotto Leap ${p.id} nuovo: creazione su Dome...`);
      }
      results.push(await createOnDome(p, mapping));

    } catch (err) {
      logSyncError(`sync leap_id=${p.id}`, err);
      console.error(`✗ Errore generico sync prodotto ${p.id}:`, err.message);
      results.push({
        leap_id: p.id,
        status: "error",
        error: err.message
      });
    }
  }

  console.log("\n▶ Sync completata.");
  return results;
}

/**
 * Prodotto già presente su Dome: PATCH productSpecification + PATCH productOffering.
 * Il productOfferingPrice non viene toccato: resta quello già collegato all'offering.
 */
async function updateOnDome(p, mapping, existingOffering) {
  const specId = mapping.dome_specification_id;
  const offeringId = mapping.dome_offering_id;
  let specError = null;
  let offeringError = null;

  console.log(`  ℹ Prodotto ${p.id} già mappato su Dome (spec=${specId}, offering=${offeringId}), eseguendo PATCH...`);

  // Backfill dome_price_id per mapping creati prima che venisse salvato
  if (!mapping.dome_price_id) {
    const linkedPrices = Array.isArray(existingOffering.productOfferingPrice) ? existingOffering.productOfferingPrice : [];
    if (linkedPrices.length > 1) {
      console.warn(`  ⚠ Offering ${offeringId} ha ${linkedPrices.length} productOfferingPrice collegati: salvo il primo`);
    }
    const linkedPriceId = linkedPrices[0]?.id;
    if (linkedPriceId) {
      saveDomePriceId(p.id, linkedPriceId);
      console.log(`  └─ Salvato dome_price_id (da offering esistente): ${linkedPriceId}`);
    }
  }

  try {
    const specPayload = mapToProductSpecificationPatch(p);
    await patchProductSpecification(specId, specPayload);
    console.log(`  ✓ PATCH productSpecification per ${p.id}: successo`);
  } catch (err) {
    specError = err.message || String(err);
    logSyncError(`dome:patchProductSpecification leap_id=${p.id}`, err);
    console.warn(`  ⚠ PATCH productSpecification per ${p.id} fallito: ${specError}`);
  }

  try {
    const offeringPayload = mapToProductOfferingPatch(p);
    await patchProductOffering(offeringId, offeringPayload);
    console.log(`  ✓ PATCH productOffering per ${p.id}: successo`);
  } catch (err) {
    offeringError = err.message || String(err);
    logSyncError(`dome:patchProductOffering leap_id=${p.id}`, err);
    console.warn(`  ⚠ PATCH productOffering per ${p.id} fallito: ${offeringError}`);
  }

  console.log(`✓ Prodotto ${p.id} aggiornato su Dome (PATCH)`);

  return {
    leap_id: p.id,
    status: specError || offeringError ? "partial" : "ok",
    dome_specification_id: specId,
    dome_offering_id: offeringId,
    operation: "PATCH",
    specError,
    offeringError
  };
}

/**
 * Verifica se una risorsa creata in un tentativo precedente (mai collegata a un offering)
 * è riutilizzabile. Ritorna la risorsa, oppure null se va creata di nuovo (404 o stato terminale).
 * Altri errori vengono rilanciati: il prodotto verrà saltato.
 */
async function findReusable(resourceType, id, leapId) {
  if (!id) return null;
  const resource = await getDomeResource(resourceType, id);
  if (!resource) {
    console.log(`  └─ ${resourceType} ${id} non trovato su Dome (404): verrà creato di nuovo`);
    return null;
  }
  if (isTerminal(resource)) {
    console.log(`  └─ ${resourceType} ${id} in stato ${resource.lifecycleStatus}: verrà creato di nuovo`);
    return null;
  }
  console.log(`  └─ Riuso ${resourceType} ${id} da tentativo precedente per ${leapId}`);
  return resource;
}

/**
 * Crea il prodotto su Dome: spec → price → offering.
 * Se un tentativo precedente si è interrotto, riusa spec e price già creati
 * (mai collegati a un offering), così da non lasciare risorse orfane a ogni ciclo.
 * Gli ID vengono salvati nel DB man mano che vengono creati.
 */
async function createOnDome(p, mapping) {
  let specId = null;

  try {
    // productSpecification: riuso (+ PATCH con dati Leap aggiornati) o POST
    let specHref;
    const reusableSpec = await findReusable("productSpecification", mapping?.dome_specification_id, p.id);
    if (reusableSpec) {
      specId = reusableSpec.id;
      specHref = reusableSpec.href ?? specId;
      await patchProductSpecification(specId, mapToProductSpecificationPatch(p));
      console.log(`  ✓ PATCH productSpecification riusata per ${p.id}: ${specId}`);
    } else {
      const specResp = await postDomeProduct(mapToProductSpecificationPayload(p));
      specId = specResp?.id ?? specResp?.data?.id;
      if (!specId) {
        throw new Error("No specId returned from productSpecification POST");
      }
      specHref = specResp?.href ?? specId;
      console.log(`  ✓ POST productSpecification per ${p.id}: ricevuto specId ${specId}`);
      saveDomeSpecificationId(p.id, specId);
      console.log(`  └─ Salvato dome_specification_id nel DB: ${specId}`);
    }

    // productOfferingPrice: riuso (solo se mai collegato a un offering) o POST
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
      console.log(`  ✓ productOfferingPrice creato: ${priceId}`);
      saveDomePriceId(p.id, priceId);
    }

    // productOffering (riferimento a spec e price)
    const offeringPayload = mapToProductOfferingPayload(p, specId, specHref, priceId);
    const offeringResp = await postDomeProductOffering(offeringPayload);
    const offeringId = offeringResp?.id ?? offeringResp?.data?.id;
    if (!offeringId) {
      throw new Error("No domeOfferingId returned from productOffering POST");
    }
    console.log(`  ✓ POST productOffering per ${p.id}: ricevuto domeOfferingId ${offeringId}`);
    saveDomeOfferingId(p.id, offeringId);
    console.log(`  └─ Mappatura completa: leap_id=${p.id}, spec=${specId}, price=${priceId}, offering=${offeringId}`);

    console.log(`✓ Prodotto ${p.id} sincronizzato su Dome (spec + price + offering)`);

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
    console.error(`✗ Errore creazione prodotto ${p.id}:`, err.message);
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
