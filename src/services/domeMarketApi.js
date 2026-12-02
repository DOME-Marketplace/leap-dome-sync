import axios from "axios";
import { getValidToken } from "./tokenManager.js";

/**
 * Authentication headers (Authorization, X-Organization), included only if configured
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
 * DOME base URL (e.g. https://dome-marketplace-sbx.org/catalog)
 */
function getBaseUrl() {
  const base = process.env.DOME_MARKET_URL;
  if (!base) throw new Error("DOME_MARKET_URL not configured");
  return base;
}

/**
 * Runs fn; on 401 tries to refresh the token and retries once
 */
async function withTokenRefresh(fn) {
  try {
    return await fn();
  } catch (err) {
    if (err?.response?.status === 401) {
      console.log("⚠ Got 401 Unauthorized, trying to refresh the token...");
      try {
        await getValidToken();
        return await fn();
      } catch (refreshErr) {
        console.error("✗ Token refresh failed:", refreshErr.message);
        throw refreshErr;
      }
    }
    throw err;
  }
}

/**
 * Authenticated POST/PATCH to DOME, logging URL and payload (never the headers)
 * path: path relative to the base URL (e.g. "/productSpecification")
 */
async function sendToDome(method, path, payload) {
  const url = `${getBaseUrl()}${path}`;

  return withTokenRefresh(async () => {
    console.log(`${method.toUpperCase()} to DOME URL:`, url);
    console.log(`${method.toUpperCase()} payload:`, JSON.stringify(payload, null, 2));

    // Headers rebuilt on every attempt: after a refresh they carry the new token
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
 * POST productOffering into the configured catalog (DOME_CATALOG_ID)
 */
export function postDomeProductOffering(payload) {
  const catalogId = process.env.DOME_CATALOG_ID;
  if (!catalogId) throw new Error("DOME_CATALOG_ID not configured");
  return sendToDome("post", `/catalog/${catalogId}/productOffering`, payload);
}

/**
 * PATCH productSpecification by id/href (e.g. urn:ngsi-ld:product-specification:...)
 */
export function patchProductSpecification(specId, payload) {
  if (!specId) throw new Error("specId missing for patchProductSpecification");
  return sendToDome("patch", `/productSpecification/${specId}`, payload);
}

/**
 * PATCH productOffering by id/href (e.g. urn:ngsi-ld:product-offering:...)
 */
export function patchProductOffering(offeringId, payload) {
  if (!offeringId) throw new Error("offeringId missing for patchProductOffering");
  return sendToDome("patch", `/productOffering/${offeringId}`, payload);
}

/**
 * Fetches a DOME resource by id/href (productOffering, productSpecification, productOfferingPrice).
 * Returns the resource if it exists, null if DOME answers 404.
 * Any other error (5xx, timeout, 401 after refresh, invalid response) is rethrown:
 * the caller must never treat it as "resource does not exist".
 */
export async function getDomeResource(resourceType, id) {
  if (!resourceType || !id) throw new Error("resourceType or id missing for getDomeResource");
  const url = `${getBaseUrl()}/${resourceType}/${id}`;

  return withTokenRefresh(async () => {
    let res;
    try {
      res = await axios.get(url, { headers: buildAuthHeaders() });
    } catch (err) {
      if (err?.response?.status === 404) return null;
      throw err;
    }

    // A response without id (e.g. an HTML page with status 200) is an error, not a "not found"
    if (!res?.data || typeof res.data !== "object" || !res.data.id) {
      const err = new Error(`Unexpected response from DOME for ${resourceType} ${id}`);
      err.response = res;
      err.config = res?.config;
      throw err;
    }
    return res.data;
  });
}
