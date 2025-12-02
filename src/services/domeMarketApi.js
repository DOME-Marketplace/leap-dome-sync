/**
 * Post a productOffering su Dome
 * POST {{BaseURL}}/catalog/catalog/{{CatalogURI}}/productOffering
 */
export async function postDomeProductOffering(productOffering) {
  const base = process.env.DOME_MARKET_URL;
  const catalogId = process.env.DOME_CATALOG_ID;
  if (!base || !catalogId) throw new Error("DOME_MARKET_URL o DOME_CATALOG_ID non configurati");
  const url = `${base}/catalog/${catalogId}/productOffering`;
  const hdrs = buildHeaders(true, false);
  try {
    console.log("POST to Dome URL (productOffering):", url);
    console.log("POST headers:", JSON.stringify(hdrs, null, 2));
    console.log("POST payload (productOffering):", JSON.stringify(productOffering, null, 2));
  } catch (logErr) {
    console.log("POST to Dome URL (productOffering):", url);
    console.log("POST headers:", hdrs);
    console.log("POST payload (productOffering):", productOffering);
  }
  const res = await axios.post(url, productOffering, { headers: hdrs });
  return res.data;
}

/**
 * POST productOfferingPrice su Dome
 * POST {{BaseURL}}/productOfferingPrice
 */
export async function postProductOfferingPrice(pricePayload) {
  const base = process.env.DOME_MARKET_URL;
  if (!base) throw new Error("DOME_MARKET_URL non configurato");
  const url = `${base}/productOfferingPrice`;
  const hdrs = buildHeaders(true, false);
  try {
    try {
      console.log("POST to Dome URL (productOfferingPrice):", url);
      console.log("POST headers:", JSON.stringify(hdrs, null, 2));
      console.log("POST payload (productOfferingPrice):", JSON.stringify(pricePayload, null, 2));
    } catch (logErr) {
      console.log("POST to Dome URL (productOfferingPrice):", url);
      console.log("POST headers:", hdrs);
      console.log("POST payload (productOfferingPrice):", pricePayload);
    }

    const res = await axios.post(url, pricePayload, { headers: hdrs });
    return res.data;
  } catch (e) {
    console.error("Errore POST productOfferingPrice:", e?.response?.data || e.message || e);
    throw e;
  }
}
import axios from "axios";

// Base header used in all requests
// const BASE_HEADERS = { "X-Inertia": "true" };
const BASE_HEADERS = { };

// Build headers; include authentication headers (Authorization, X-Organization)
// only when includeAuth is true. This avoids sending undefined values.
function buildHeaders(includeAuth = false, includeInertia = false) {
  const h = { ...BASE_HEADERS };
  if (includeAuth && process.env.DOME_TOKEN) {
    h.Authorization = `Bearer ${process.env.DOME_TOKEN}`;
  }
  if (includeAuth && process.env.DOME_ORGANIZATION) {
    h["X-Organization"] = process.env.DOME_ORGANIZATION;
  }
  if (includeInertia) {
    h["X-Inertia"] = true;
  }
  return h;
}

/**
 * Legge il catalogo prodotti da Dome
 */
export async function getDomeProducts() {
  const url = process.env.DOME_MARKET_URL;

  try {
  const res = await axios.get(url, { headers: buildHeaders() });
    const initialData = res?.data ?? {};
    const props = initialData.props ?? {};
    const domeProducts = props.products?.data ?? [];

    console.log(`Dome: trovati ${domeProducts.length} prodotti nel catalogo`);
    return domeProducts;

  } catch (e) {
    console.error("Errore GET Dome:", e.response?.data || e.message);
    throw e;
  }
}

/**
 * Post un prodotto su Dome
 */
export async function postDomeProduct(tmfProduct) {
  const url = process.env.DOME_MARKET_URL + "/productSpecification";

  try {
  // Build headers including authentication and organization
  const hdrs = buildHeaders(true, false);

  // Log payload, url and headers to help debugging before doing the POST
  try {
    console.log("POST to Dome URL:", url);
    console.log("POST headers:", JSON.stringify(hdrs, null, 2));
    console.log("POST payload (tmfProduct):", JSON.stringify(tmfProduct, null, 2));
  } catch (logErr) {
    // Defensive: if circular refs exist in payload, fallback to basic log
    console.log("POST to Dome URL:", url);
    console.log("POST headers:", hdrs);
    console.log("POST payload (tmfProduct):", tmfProduct);
  }

  const res = await axios.post(url, tmfProduct, { headers: hdrs });
    return res.data;

  } catch (e) {
    console.error("Errore POST Dome:", e.response?.data || e.message);
    throw e;
  }
}

/**
 * Recupera la lista dei productOffering dal catalogo Dome e arricchisce
 * ciascun offering con productSpecification e productOfferingPrice (dettagli)
 * Restituisce un array di oggetti: { offering, productSpecification, productOfferingPrice: [] }
 */
export async function getDomeProductOfferings({ lifecycleStatus = "Launched", limit = 100, offset = 0 } = {}) {
  const base = process.env.DOME_MARKET_URL;
  const catalogId = process.env.DOME_CATALOG_ID;

  if (!base || !catalogId) {
    throw new Error("DOME_MARKET_URL o DOME_CATALOG_ID non configurati");
  }

  const url = `${base}/catalog/${catalogId}/productOffering?lifecycleStatus=${encodeURIComponent(lifecycleStatus)}&limit=${limit}&offset=${offset}`;

  try {
  const res = await axios.get(url, { headers: buildHeaders() });
    const offerings = Array.isArray(res?.data) ? res.data : [];
    console.log(`Dome: trovati ${offerings.length} productOfferings (offset=${offset}, limit=${limit})`);

    // Per ogni offering, recupera productSpecification e productOfferingPrice
    const enriched = await Promise.all(offerings.map(async (off) => {
      let productSpecification = null;
      let productOfferingPrice = [];

      // productSpecification
      try {
        const specHref = off?.productSpecification?.href ?? off?.productSpecification?.id;
        if (specHref) {
          const specUrl = `${base}/productSpecification/${specHref}`;
          const r = await axios.get(specUrl, { headers: buildHeaders() });
          productSpecification = r?.data ?? null;
        }
      } catch (e) {
        console.warn(`Impossibile caricare productSpecification per offering ${off?.id}:`, e?.message ?? e);
        productSpecification = null;
      }

      // productOfferingPrice (può essere array)
      try {
        const prices = Array.isArray(off?.productOfferingPrice) ? off.productOfferingPrice : [];
        const pricePromises = prices.map(async (p) => {
          try {
            const priceHref = p?.href ?? p?.id;
            if (!priceHref) return null;
            const priceUrl = `${base}/productOfferingPrice/${priceHref}`;
            const rr = await axios.get(priceUrl, { headers: buildHeaders() });
            return rr?.data ?? null;
          } catch (err) {
            console.warn(`Impossibile caricare productOfferingPrice ${p?.id ?? p?.href}:`, err?.message ?? err);
            return null;
          }
        });

        const priceResults = await Promise.all(pricePromises);
        productOfferingPrice = priceResults.filter(Boolean);
      } catch (e) {
        console.warn(`Errore fetching prices per offering ${off?.id}:`, e?.message ?? e);
        productOfferingPrice = [];
      }

      return {
        offering: off,
        productSpecification,
        productOfferingPrice
      };
    }));

    return enriched;

  } catch (e) {
    console.error("Errore fetching productOfferings:", e?.response?.data || e?.message || e);
    throw e;
  }
}

/**
 * PATCH productSpecification by href/id
 * specHref: the href or id segment (e.g. urn:ngsi-ld:product-specification:...)
 * payload: object to send as patch body
 */
export async function patchProductSpecification(specHref, payload) {
  const base = process.env.DOME_MARKET_URL;
  if (!base || !specHref) throw new Error("Missing base URL or specHref for patchProductSpecification");

  const url = `${base}/productSpecification/${specHref}`;
  const hdrs = buildHeaders(true);
  
  try {
    // Log URL, headers and payload before doing the PATCH
    try {
      console.log("PATCH to Dome URL (productSpecification):", url);
      console.log("PATCH headers:", JSON.stringify(hdrs, null, 2));
      console.log("PATCH payload (productSpecification):", JSON.stringify(payload, null, 2));
    } catch (logErr) {
      console.log("PATCH to Dome URL (productSpecification):", url);
      console.log("PATCH headers:", hdrs);
      console.log("PATCH payload (productSpecification):", payload);
    }

    const res = await axios.patch(url, payload, { headers: hdrs });
    return res.data;
  } catch (e) {
    console.error(`Errore PATCH productSpecification ${specHref}:`, e?.response?.data || e.message || e);
    throw e;
  }
}

/**
 * PATCH productOffering by href/id
 * offeringHref: the href or id segment (e.g. urn:ngsi-ld:product-offering:...)
 * payload: object to send as patch body
 */
export async function patchProductOffering(offeringHref, payload) {
  const base = process.env.DOME_MARKET_URL;
  if (!base || !offeringHref) throw new Error("Missing base URL or offeringHref for patchProductOffering");

  const url = `${base}/productOffering/${offeringHref}`;
  try {
  const res = await axios.patch(url, payload, { headers: buildHeaders(true) });
    return res.data;
  } catch (e) {
    console.error(`Errore PATCH productOffering ${offeringHref}:`, e?.response?.data || e.message || e);
    throw e;
  }
}
