import { randomUUID } from "node:crypto";

// Base URL per le immagini Leap con path relativo (sovrascrivibile con DOME_IMAGE_BASE_URL)
const DEFAULT_IMAGE_BASE_URL = "https://dome-marketplace-dev2.org/charging/media/assets/";

const IMAGE_MIME_TYPES = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  avif: "image/avif"
};

/**
 * MIME type dall'estensione del file (ignorando query string e fragment); default image/jpeg
 */
function getImageMimeType(imagePath) {
  const ext = imagePath.split(/[?#]/)[0].split(".").pop().toLowerCase();
  return IMAGE_MIME_TYPES[ext] ?? "image/jpeg";
}

/**
 * URL assoluto dell'immagine: invariato se già http(s), altrimenti base URL + path
 */
function getImageUrl(imagePath) {
  if (/^https?:\/\//i.test(imagePath)) return imagePath;
  const base = process.env.DOME_IMAGE_BASE_URL || DEFAULT_IMAGE_BASE_URL;
  return `${base.replace(/\/+$/, "")}/${imagePath.replace(/^\/+/, "")}`;
}

/**
 * Payload standard "Contact us" per productOfferingPrice (priceType custom)
 */
export function buildContactUsPricePayload() {
  return {
    name: "Contact us",
    isBundle: true,
    description: "Please contact us at networking@top-ix.org.\nWe will define a custom solution and create a commercial offer tailored for your needs.",
    lifecycleStatus: "Active",
    bundledPopRelationship: [],
    priceType: "custom"
  };
}

/**
 * Estrae le productSpecCharacteristic dalle properties di tipo "input" delle varianti Leap.
 * Genera sempre nuovi ID (bypass del vincolo di non modificabilità in PATCH).
 */
function buildCharacteristics(productData) {
  const characteristics = [];
  const variants = Array.isArray(productData.variants) ? productData.variants : [];

  for (const variant of variants) {
    const properties = Array.isArray(variant.properties) ? variant.properties : [];
    for (const prop of properties) {
      if (prop.type !== "input") continue;

      const options = Array.isArray(prop.options) ? prop.options : [];
      characteristics.push({
        id: `urn:ngsi-ld:characteristic:${randomUUID()}`,
        name: prop.name || prop.code || "Unknown",
        description: prop.label || prop.tooltip || "",
        productSpecCharacteristicValue: options.map((opt, idx) => ({
          isDefault: idx === 0 || opt.isDefault === true,
          value: opt.label ?? opt.value,
          unitOfMeasure: opt.unitOfMeasure || undefined
        }))
      });
    }
  }
  return characteristics;
}

/**
 * Costruisce gli attachment (immagini) dalla product_presentation Leap
 */
function buildAttachments(productData) {
  const presentations = Array.isArray(productData.product_presentation) ? productData.product_presentation : [];
  return presentations
    .filter((pres) => pres.subtype === "image" && pres.image)
    .map((pres) => ({
      attachmentType: getImageMimeType(pres.image),
      name: pres.alt || "Product Image",
      url: getImageUrl(pres.image)
    }));
}

/**
 * Categorie per productOffering.
 * Priorità: DOME_CATEGORIES (o DOME_CATEGORIES_JSON) da env, come UUID separati da virgola
 * o array JSON; fallback su productData.category_id.
 */
function buildCategories(productData) {
  const toRef = (uuid) => ({ id: `urn:ngsi-ld:category:${uuid}`, href: `urn:ngsi-ld:category:${uuid}` });
  const envCatsRaw = process.env.DOME_CATEGORIES || process.env.DOME_CATEGORIES_JSON;

  if (!envCatsRaw) {
    return productData.category_id
      ? [{ id: productData.category_id, name: productData.codice || "Product" }]
      : [];
  }

  if (!envCatsRaw.trim().startsWith("[")) {
    return envCatsRaw.split(",").map((s) => s.trim()).filter(Boolean).map(toRef);
  }

  try {
    const parsed = JSON.parse(envCatsRaw);
    if (!Array.isArray(parsed)) {
      console.warn("DOME_CATEGORIES JSON parsed but is not an array; ignoring");
      return [];
    }
    return parsed.map((it) => {
      if (typeof it === "string") return toRef(it);
      if (it && it.id) return { id: it.id, href: it.href ?? it.id, name: it.name };
      return null;
    }).filter(Boolean);
  } catch (e) {
    console.warn("Failed to parse DOME_CATEGORIES JSON from env:", e.message);
    return [];
  }
}

/**
 * Helper comuni ai payload
 */
const getProductData = (leapProduct) => leapProduct.data ?? leapProduct;
const getProductName = (productData) => productData.title || productData.name || "Unknown";
const getProductNumber = (productData) => productData.sku || productData.codice || "";

function getVendorName(productData) {
  const vendor = productData.vendor?.data ?? productData.vendor ?? {};
  return vendor.ragione_sociale ?? vendor.name ?? "Unknown";
}

function buildSellerParty() {
  return [{
    id: process.env.DOME_COMPANY_ID,
    href: process.env.DOME_COMPANY_ID,
    role: "Seller",
    "@referredType": "Organization"
  }];
}

const OFFERING_TERMS = [{ description: "standard", name: "Agreement" }];

/**
 * Leap product → Dome productSpecification POST payload
 * Senza id/href: li assegna Dome
 */
export function mapToProductSpecificationPayload(leapProduct) {
  if (!leapProduct) {
    throw new Error("leapProduct is required for mapToProductSpecificationPayload");
  }

  const productData = getProductData(leapProduct);

  return {
    name: getProductName(productData),
    description: productData.description || "",
    version: "0.1",
    brand: getVendorName(productData),
    productNumber: getProductNumber(productData),
    lifecycleStatus: "Launched",
    isBundle: false,
    bundledProductSpecification: [],
    productSpecCharacteristic: buildCharacteristics(productData),
    productSpecificationRelationship: [],
    attachment: buildAttachments(productData),
    relatedParty: buildSellerParty(),
    resourceSpecification: [],
    serviceSpecification: []
  };
}

/**
 * Leap product → Dome productOffering POST payload
 * Riferisce la productSpecification e il productOfferingPrice già creati
 */
export function mapToProductOfferingPayload(leapProduct, productSpecId, productSpecHref, productOfferingPriceId) {
  if (!leapProduct || !productSpecId || !productOfferingPriceId) {
    throw new Error("leapProduct and productSpecId and productOfferingPriceId are required for mapToProductOfferingPayload");
  }

  const productData = getProductData(leapProduct);
  const timestamp = new Date().toISOString();

  return {
    name: getProductName(productData),
    description: productData.description || "",
    isBundle: false,
    lastUpdate: timestamp,
    lifecycleStatus: "Launched",
    version: "0.1",
    bundledProductOffering: [],
    category: buildCategories(productData),
    productOfferingPrice: [{ id: productOfferingPriceId, href: productOfferingPriceId }],
    productOfferingTerm: OFFERING_TERMS,
    productSpecification: {
      id: productSpecId,
      href: productSpecHref || productSpecId,
      name: getProductName(productData),
      version: "0.1"
    },
    resourceSpecification: [],
    serviceSpecification: [],
    relatedParty: buildSellerParty(),
    validFor: {
      startDateTime: timestamp
    }
  };
}

/**
 * Leap product → Dome productSpecification PATCH payload
 * lifecycleStatus omesso: lo stato si imposta solo in creazione
 */
export function mapToProductSpecificationPatch(leapProduct) {
  if (!leapProduct) {
    throw new Error("leapProduct is required for mapToProductSpecificationPatch");
  }

  const productData = getProductData(leapProduct);

  return {
    brand: getVendorName(productData),
    description: productData.description || "",
    name: getProductName(productData),
    productNumber: getProductNumber(productData),
    version: "0.1",
    attachment: buildAttachments(productData),
    // Nuove caratteristiche (con nuovi ID) per bypassare il vincolo di non modificabilità
    productSpecCharacteristic: buildCharacteristics(productData),
    resourceSpecification: [],
    serviceSpecification: []
  };
}

/**
 * Leap product → Dome productOffering PATCH payload
 * Omessi: lifecycleStatus (si imposta solo in creazione) e
 * productOfferingPrice (il PATCH non tocca il price già collegato)
 */
export function mapToProductOfferingPatch(leapProduct) {
  if (!leapProduct) {
    throw new Error("leapProduct is required for mapToProductOfferingPatch");
  }

  const productData = getProductData(leapProduct);

  return {
    name: getProductName(productData),
    description: productData.description || "",
    version: "0.1",
    category: buildCategories(productData),
    productOfferingTerm: OFFERING_TERMS,
    validFor: {
      startDateTime: new Date().toISOString()
    }
  };
}
