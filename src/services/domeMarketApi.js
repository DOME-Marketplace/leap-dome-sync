import axios from "axios";
import { createDomeAuth } from "../lib/domeAuth.js";

let auth = null;

/**
 * DOME authenticator (LEARCredentialMachine → access token), created on first use
 * from the environment
 */
function getAuth() {
  if (!auth) {
    auth = createDomeAuth({
      verifierUrl: process.env.DOME_VERIFIER_URL,
      credential: process.env.DOME_LEAR_CREDENTIAL_MACHINE_TOKEN,
      privateKey: process.env.DOME_LEAR_CREDENTIAL_MACHINE_PRIVATE_KEY
    });
  }
  return auth;
}

/**
 * Request headers: Bearer access token, plus X-Organization if configured
 */
async function buildAuthHeaders() {
  const h = await getAuth().getAuthHeaders();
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
 * Runs fn(headers); on 401 drops the cached token, gets a new one and retries once
 */
async function withAuth(fn) {
  try {
    return await fn(await buildAuthHeaders());
  } catch (err) {
    if (err?.response?.status !== 401) throw err;
    console.log("⚠ Got 401 Unauthorized from DOME, renewing the access token and retrying...");
    getAuth().invalidate();
    return fn(await buildAuthHeaders());
  }
}

/**
 * Authenticated POST/PATCH to DOME, logging URL and payload (never the headers)
 * path: path relative to the base URL (e.g. "/productSpecification")
 */
async function sendToDome(method, path, payload) {
  const url = `${getBaseUrl()}${path}`;

  console.log(`${method.toUpperCase()} to DOME URL:`, url);
  console.log(`${method.toUpperCase()} payload:`, JSON.stringify(payload, null, 2));

  return withAuth(async (headers) => {
    const res = await axios.request({ method, url, data: payload, headers });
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

  return withAuth(async (headers) => {
    let res;
    try {
      res = await axios.get(url, { headers });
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
