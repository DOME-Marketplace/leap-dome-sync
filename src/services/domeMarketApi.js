import axios from "axios";
import { getValidToken } from "./tokenManager.js";

/**
 * Header di autenticazione (Authorization, X-Organization), inclusi solo se configurati
 */
function buildAuthHeaders() {
  const h = {};
  if (process.env.DOME_TOKEN) {
    h.Authorization = `Bearer ${process.env.DOME_TOKEN}`;
  }
  if (process.env.DOME_ORGANIZATION) {
    h["X-Organization"] = process.env.DOME_ORGANIZATION;
  }
  return h;
}

/**
 * Base URL Dome (es. https://dome-marketplace-sbx.org/catalog)
 */
function getBaseUrl() {
  const base = process.env.DOME_MARKET_URL;
  if (!base) throw new Error("DOME_MARKET_URL non configurato");
  return base;
}

/**
 * Esegue fn; su 401 tenta il refresh del token e riprova una volta
 */
async function withTokenRefresh(fn) {
  try {
    return await fn();
  } catch (err) {
    if (err?.response?.status === 401) {
      console.log("⚠ Ricevuto 401 Unauthorized, tentativo di refresh token...");
      try {
        await getValidToken();
        return await fn();
      } catch (refreshErr) {
        console.error("✗ Refresh token fallito:", refreshErr.message);
        throw refreshErr;
      }
    }
    throw err;
  }
}

/**
 * POST/PATCH autenticato verso Dome, con log di URL e payload (mai degli header)
 * path: percorso relativo al base URL (es. "/productSpecification")
 */
async function sendToDome(method, path, payload) {
  const url = `${getBaseUrl()}${path}`;

  return withTokenRefresh(async () => {
    console.log(`${method.toUpperCase()} to Dome URL:`, url);
    console.log(`${method.toUpperCase()} payload:`, JSON.stringify(payload, null, 2));

    // Header ricostruiti a ogni tentativo: dopo un refresh contengono il nuovo token
    const res = await axios.request({ method, url, data: payload, headers: buildAuthHeaders() });
    return res.data;
  });
}

/**
 * POST productSpecification
 */
export function postDomeProduct(payload) {
  return sendToDome("post", "/productSpecification", payload);
}

/**
 * POST productOfferingPrice
 */
export function postProductOfferingPrice(payload) {
  return sendToDome("post", "/productOfferingPrice", payload);
}

/**
 * POST productOffering nel catalogo configurato (DOME_CATALOG_ID)
 */
export function postDomeProductOffering(payload) {
  const catalogId = process.env.DOME_CATALOG_ID;
  if (!catalogId) throw new Error("DOME_CATALOG_ID non configurato");
  return sendToDome("post", `/catalog/${catalogId}/productOffering`, payload);
}

/**
 * PATCH productSpecification per id/href (es. urn:ngsi-ld:product-specification:...)
 */
export function patchProductSpecification(specId, payload) {
  if (!specId) throw new Error("specId mancante per patchProductSpecification");
  return sendToDome("patch", `/productSpecification/${specId}`, payload);
}

/**
 * PATCH productOffering per id/href (es. urn:ngsi-ld:product-offering:...)
 */
export function patchProductOffering(offeringId, payload) {
  if (!offeringId) throw new Error("offeringId mancante per patchProductOffering");
  return sendToDome("patch", `/productOffering/${offeringId}`, payload);
}

/**
 * Recupera una risorsa Dome per id/href (productOffering, productSpecification, productOfferingPrice).
 * Ritorna la risorsa se esiste, null se Dome risponde 404.
 * Qualsiasi altro errore (5xx, timeout, 401 dopo refresh, risposta non valida) viene rilanciato:
 * il chiamante non deve mai interpretarlo come "risorsa inesistente".
 */
export async function getDomeResource(resourceType, id) {
  if (!resourceType || !id) throw new Error("resourceType o id mancanti per getDomeResource");
  const url = `${getBaseUrl()}/${resourceType}/${id}`;

  return withTokenRefresh(async () => {
    let res;
    try {
      res = await axios.get(url, { headers: buildAuthHeaders() });
    } catch (err) {
      if (err?.response?.status === 404) return null;
      throw err;
    }

    // Una risposta senza id (es. pagina HTML con status 200) è un errore, non un "non trovato"
    if (!res?.data || typeof res.data !== "object" || !res.data.id) {
      const err = new Error(`Risposta inattesa da Dome per ${resourceType} ${id}`);
      err.response = res;
      err.config = res?.config;
      throw err;
    }
    return res.data;
  });
}
