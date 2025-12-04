import { getLeapProducts } from "./services/leapMarketApi.js";
import { getDomeProductOfferings, postDomeProduct, postDomeProductOffering, postProductOfferingPrice, patchProductSpecification, patchProductOffering } from "./services/domeMarketApi.js";
import { mapToProductSpecificationPayload, mapToProductOfferingPayload, mapToProductSpecificationPatch, mapToNewProductOfferingPricePayload, mapToProductOfferingPatch } from "./transformer.js";
import { saveMapping, saveDomeSpecificationId, saveDomeOfferingId, initializeSchema, getMappingByLeapId } from "./services/database.js";

/**
 * Crea mappa dei prodotti Dome per id (per lookup veloce)
 * domeProducts: array di oggetti { offering, productSpecification, productOfferingPrice }
 */
function buildDomeProductMap(domeProducts) {
  const map = {};
  for (const item of domeProducts) {
    const p = item?.offering ?? item;
    if (p?.id) {
      map[p.id] = item;
    }
  }
  return map;
}

// Cache in-memory dei productOfferings arricchiti
let domeOfferingsCache = [];
export function getCachedDomeOfferings() {
  return domeOfferingsCache;
}

export async function runSync() {
  console.log("▶ Inizio sincronizzazione...");

  // Inizializza schema del database (crea tabelle se non esistono)
  initializeSchema();

  // Step 1: Leggi prodotti da Leap
  console.log("\n📋 Step 1: Lettura prodotti da Leap...");
  const leapProducts = await getLeapProducts();
  console.log(`✓ Trovati ${leapProducts.length} prodotti da Leap`);

  // Step 2: Leggi productOfferings arricchiti da Dome
  console.log("\n📋 Step 2: Lettura productOfferings arricchiti da Dome...");
  let domeOfferings = [];
  try {
    domeOfferings = await getDomeProductOfferings();
    console.log(`✓ Trovati ${domeOfferings.length} productOfferings arricchiti nel catalogo Dome`);
  } catch (err) {
    console.warn(`⚠ Errore nel leggere productOfferings Dome: ${err.message}. Continuando con lista vuota.`);
    domeOfferings = [];
  }

  // Salva in cache per riutilizzo futuro
  domeOfferingsCache = domeOfferings;

  const domeProductMap = buildDomeProductMap(domeOfferings);

  // Step 3: Salva le associazioni nel database (anche con id nullo)
  console.log("\n📋 Step 3: Salvataggio associazioni nel database...");
  for (const lp of leapProducts) {
    if (!lp.id) {
      console.warn(`⚠ Prodotto Leap senza id, skippato`);
      continue;
    }

    // Tenta di trovare un abbinamento nel catalogo Dome
    // Attualmente non abbiamo una logica di matching: lasciamo dome_id = null
    // Placeholder: potremmo cercare per nome, codice o altro nei future enhancements
    let domeId = null;

    // Salva l'associazione nel database (inserisce o aggiorna)
    saveMapping(lp.id, domeId);
    console.log(`  └─ Associazione iniziale: leap_id=${lp.id}, dome_id=${domeId}`);
  }

  // Step 4: Ciclo di POST/PATCH su Dome
  console.log("\n📋 Step 4: Sincronizzazione prodotti su Dome (POST spec → POST offering / PATCH spec → PATCH offering)...");
  const results = [];

  for (const p of leapProducts) {
    if (!p.id) {
      console.warn(`⚠ Prodotto Leap senza id, skippato nel POST`);
      continue;
    }

    try {
      // Recupera mapping attuale da DB
      const existingMapping = getMappingByLeapId(p.id);
      const existingDomeOfferingId = existingMapping?.dome_offering_id;
      const existingDomeSpecId = existingMapping?.dome_specification_id;

      let domeOfferingId = existingDomeOfferingId;
      let domeSpecId = existingDomeSpecId;
      let specError = null;
      let offeringError = null;

      // Verifica se l'offering mappato esiste ancora tra quelli letti da Dome
      let offeringStillExists = false;
      if (existingDomeOfferingId && domeOfferings.length > 0) {
        offeringStillExists = domeOfferings.some(item => {
          const offering = item?.offering ?? item;
          return offering?.id === existingDomeOfferingId;
        });
      }

      // Se dome_offering_id esiste E l'offering esiste ancora su Dome → UPDATE: PATCH spec + POST nuovi price + PATCH offering
      if (existingDomeOfferingId && offeringStillExists) {
        console.log(`  ℹ Prodotto ${p.id} già mappato su Dome (spec=${existingDomeSpecId}, offering=${existingDomeOfferingId}), eseguendo PATCH...`);

        try {
          // PATCH productSpecification
          const specPayload = mapToProductSpecificationPatch(p, existingDomeSpecId, process.env.DOME_COMPANY_ID);
          const specResp = await patchProductSpecification(existingDomeSpecId, specPayload);
          console.log(`  ✓ PATCH productSpecification per ${p.id}: successo`);
        } catch (err) {
          specError = err.message || err;
          console.warn(`  ⚠ PATCH productSpecification per ${p.id} fallito: ${specError}`);
        }

        // POST nuovi productOfferingPrice (stratgia: crea nuovi price per bypassa immutabilità)
        // e aggiungi i riferimenti al PATCH dell'offering
        // Payload: modello custom "contact us" standard
        let newPriceId = null;
        try {
          const pricePayload = {
            name: "Contact us",
            isBundle: true,
            description: "Please contact us at networking@top-ix.org.\nWe will define a custom solution and create a commercial offer tailored for your needs.",
            lifecycleStatus: "Active",
            bundledPopRelationship: [],
            priceType: "custom"
          };
          const priceResp = await postProductOfferingPrice(pricePayload);
          newPriceId = priceResp?.id ?? priceResp?.data?.id;
          if (newPriceId) {
            console.log(`  ✓ POST nuovi productOfferingPrice per ${p.id}: ricevuto priceId ${newPriceId}`);
          } else {
            console.warn(`  ⚠ POST productOfferingPrice per ${p.id}: nessun ID ritornato`);
          }
        } catch (err) {
          console.warn(`  ⚠ POST productOfferingPrice per ${p.id} fallito: ${err.message || err}. Continuando con PATCH offering...`);
        }

        try {
          // PATCH productOffering (info generali: name, description, categories, terms, validFor)
          // Se è stato creato un nuovo price, includiamo il suo riferimento
          const offeringPayload = mapToProductOfferingPatch(p, existingDomeOfferingId, newPriceId);
          const offeringResp = await patchProductOffering(existingDomeOfferingId, offeringPayload);
          console.log(`  ✓ PATCH productOffering per ${p.id}: successo`);
        } catch (err) {
          offeringError = err.message || err;
          console.warn(`  ⚠ PATCH productOffering per ${p.id} fallito: ${offeringError}`);
        }

        results.push({
          leap_id: p.id,
          status: specError || offeringError ? "partial" : "ok",
          dome_specification_id: domeSpecId,
          dome_offering_id: domeOfferingId,
          operation: "PATCH",
          specError,
          offeringError
        });

        console.log(`✓ Prodotto ${p.id} aggiornato su Dome (PATCH)`);

      } else {
        // Se dome_offering_id non esiste OU l'offering è stato rimosso da Dome → CREATE: POST spec, ricevi spec ID, poi POST offering con ref a spec
        if (existingDomeOfferingId && !offeringStillExists) {
          console.log(`  ⚠ Prodotto ${p.id} mappato su DB ma offering rimosso da Dome (offering=${existingDomeOfferingId}). Ricreazione...`);
        } else {
          console.log(`  ℹ Prodotto Leap ${p.id} nuovo: POST productSpecification...`);
        }

        try {
          // Step 4a: POST productSpecification (senza id/href)
          const specPayload = mapToProductSpecificationPayload(p);
          const specResp = await postDomeProduct(specPayload);  // Nota: riusiamo postDomeProduct per spec
          domeSpecId = specResp?.id ?? specResp?.data?.id;
          
          if (!domeSpecId) {
            throw new Error("No specId returned from productSpecification POST");
          }

          console.log(`  ✓ POST productSpecification per ${p.id}: ricevuto specId ${domeSpecId}`);
          
          // Salva il dome_specification_id nel database (mapping progressivo)
          saveDomeSpecificationId(p.id, domeSpecId);
          console.log(`  └─ Salvato dome_specification_id nel DB: ${domeSpecId}`);

          // Step 4b: Creazione productOfferingPrice (necessario prima del productOffering)
          // Payload: modello custom "contact us" standard
          const pricePayload = {
            name: "Contact us",
            isBundle: true,
            description: "Please contact us at networking@top-ix.org.\nWe will define a custom solution and create a commercial offer tailored for your needs.",
            lifecycleStatus: "Active",
            bundledPopRelationship: [],
            priceType: "custom"
          };

          let createdPrice = null;
          try {
            createdPrice = await postProductOfferingPrice(pricePayload);
            console.log(`  ✓ productOfferingPrice creato: ${createdPrice?.id}`);
          } catch (priceErr) {
            console.warn(`  ⚠ Creazione productOfferingPrice fallita per ${p.id}: ${priceErr?.message || priceErr}`);
          }

          // Step 4c: POST productOffering (con riferimento alla spec e al productOfferingPrice appena creato)
          const offeringPayload = mapToProductOfferingPayload(p, domeSpecId, specResp?.href ?? domeSpecId, createdPrice?.id);

          const offeringResp = await postDomeProductOffering(offeringPayload);
          domeOfferingId = offeringResp?.id ?? offeringResp?.data?.id;

          if (!domeOfferingId) {
            throw new Error("No domeOfferingId returned from productOffering POST");
          }

          console.log(`  ✓ POST productOffering per ${p.id}: ricevuto domeOfferingId ${domeOfferingId}`);

          // Aggiorna la mappatura nel database con il dome_offering_id (mapping progressivo completato)
          saveDomeOfferingId(p.id, domeOfferingId);
          console.log(`  └─ Salvato dome_offering_id nel DB: ${domeOfferingId}`);
          console.log(`  └─ Mappatura completa: leap_id=${p.id}, dome_specification_id=${domeSpecId}, dome_offering_id=${domeOfferingId}`);

          results.push({
            leap_id: p.id,
            status: "ok",
            dome_specification_id: domeSpecId,
            dome_offering_id: domeOfferingId,
            operation: "POST",
            domeMarketResponse: offeringResp
          });

          console.log(`✓ Prodotto ${p.id} sincronizzato su Dome (POST spec + offering)`);

        } catch (postErr) {
          console.error(`✗ Errore POST prodotto ${p.id}:`, postErr.message);

          results.push({
            leap_id: p.id,
            status: "error",
            error: postErr.message,
            dome_specification_id: domeSpecId,
            operation: "POST",
            dome_offering_id: null
          });
        }
      }

    } catch (err) {
      console.error(`✗ Errore generico sync prodotto ${p.id}:`, err.message);

      results.push({
        leap_id: p.id,
        status: "error",
        error: err.message,
        dome_id: null
      });
    }
  }

  console.log("\n▶ Sync completata.");
  return results;
}

