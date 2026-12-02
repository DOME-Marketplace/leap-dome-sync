import { createHash, randomUUID } from "node:crypto";

// Base URL for Leap images with a relative path (overridable with DOME_IMAGE_BASE_URL)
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
 * MIME type from the file extension (ignoring query string and fragment); default image/jpeg
 */
function getImageMimeType(imagePath) {
  const ext = imagePath.split(/[?#]/)[0].split(".").pop().toLowerCase();
  return IMAGE_MIME_TYPES[ext] ?? "image/jpeg";
}

/**
 * Absolute image URL: unchanged if already http(s), otherwise base URL + path
 */
function getImageUrl(imagePath) {
  if (/^https?:\/\//i.test(imagePath)) return imagePath;
  const base = process.env.DOME_IMAGE_BASE_URL || DEFAULT_IMAGE_BASE_URL;
  return `${base.replace(/\/+$/, "")}/${imagePath.replace(/^\/+/, "")}`;
}

/**
 * Standard "Contact us" productOfferingPrice payload (custom priceType)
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
 * Builds the productSpecCharacteristic list from the "input" properties of the Leap variants.
 * - name: the human-readable label (Leap "input" properties have no "name", only code/label)
 * - a property repeated in several variants (same code) is added only once
 * - duplicate names get the code appended, so names stay unique
 * Always generates new IDs (works around DOME's immutability constraint on PATCH).
 */
function buildCharacteristics(productData) {
  const characteristics = [];
  const seenKeys = new Set();
  const usedNames = new Set();
  const variants = Array.isArray(productData.variants) ? productData.variants : [];

  for (const variant of variants) {
    const properties = Array.isArray(variant.properties) ? variant.properties : [];
    for (const prop of properties) {
      if (prop.type !== "input") continue;

      const key = prop.code || prop.name || prop.label;
      if (key && seenKeys.has(key)) continue;
      if (key) seenKeys.add(key);

      let name = prop.label || prop.name || prop.code || "Unknown";
      if (usedNames.has(name) && prop.code) name = `${name} (${prop.code})`;
      usedNames.add(name);

      const options = Array.isArray(prop.options) ? prop.options : [];
      characteristics.push({
        id: `urn:ngsi-ld:characteristic:${randomUUID()}`,
        name,
        description: prop.tooltip || "",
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
 * Builds the attachments (images) from the Leap product_presentation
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
 * productOffering categories.
 * Priority: DOME_CATEGORIES (or DOME_CATEGORIES_JSON) from env, as comma-separated UUIDs
 * or a JSON array; falls back to productData.category_id.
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
 * Helpers shared by the payloads
 */
const getProductData = (leapProduct) => leapProduct.data ?? leapProduct;
const getProductName = (productData) => productData.title || productData.name || "Unknown";
const getProductNumber = (productData) => productData.sku || productData.codice || "";

/**
 * productSpecification brand: the Leap vendor if present (no longer sent by Leap,
 * which only exposes vendor_id), otherwise DOME_COMPANY_NAME
 */
function getBrand(productData) {
  const vendor = productData.vendor?.data ?? productData.vendor ?? {};
  return vendor.ragione_sociale || vendor.name || process.env.DOME_COMPANY_NAME || "Unknown";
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
 * Leap product → DOME productSpecification POST payload
 * No id/href: DOME assigns them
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
    brand: getBrand(productData),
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
 * Leap product → DOME productOffering POST payload
 * References the productSpecification and productOfferingPrice already created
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
 * Leap product → DOME productSpecification PATCH payload
 * lifecycleStatus omitted: the status is only set on creation
 */
export function mapToProductSpecificationPatch(leapProduct) {
  if (!leapProduct) {
    throw new Error("leapProduct is required for mapToProductSpecificationPatch");
  }

  const productData = getProductData(leapProduct);

  return {
    brand: getBrand(productData),
    description: productData.description || "",
    name: getProductName(productData),
    productNumber: getProductNumber(productData),
    version: "0.1",
    attachment: buildAttachments(productData),
    // New characteristics (with new IDs) to work around DOME's immutability constraint
    productSpecCharacteristic: buildCharacteristics(productData),
    resourceSpecification: [],
    serviceSpecification: []
  };
}

/**
 * Leap product → DOME productOffering PATCH payload
 * Omitted, because only set on creation: lifecycleStatus, validFor and
 * productOfferingPrice (the PATCH never touches the linked price)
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
    productOfferingTerm: OFFERING_TERMS
  };
}

const sha256 = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

/**
 * Fingerprint of the productSpecification data sent to DOME.
 * Characteristic IDs are random at every call, so they are left out.
 * Includes the env-derived values (brand, image base URL), so a config change
 * also triggers an update.
 */
export function specFingerprint(leapProduct) {
  const payload = mapToProductSpecificationPatch(leapProduct);
  return sha256({
    ...payload,
    productSpecCharacteristic: payload.productSpecCharacteristic.map(({ id, ...rest }) => rest)
  });
}

/**
 * Fingerprint of the productOffering data sent to DOME (includes the categories from env)
 */
export function offeringFingerprint(leapProduct) {
  return sha256(mapToProductOfferingPatch(leapProduct));
}
