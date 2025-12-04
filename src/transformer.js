/**
 * Generic mapping: Leap product → Dome productSpecification POST payload
 * Creates a new productSpecification on Dome (without id/href - API will assign them)
 * Returns payload to POST to /productSpecification
 */
export function mapToProductSpecificationPayload(leapProduct) {
  if (!leapProduct) {
    throw new Error("leapProduct is required for mapToProductSpecificationPayload");
  }

  const productData = leapProduct.data ?? leapProduct;
  const vendor = productData.vendor?.data ?? productData.vendor ?? {};
  const vendorName = vendor.ragione_sociale ?? vendor.name ?? "Unknown";

  // Extract characteristics from variants
  const productSpecCharacteristics = [];
  const variants = Array.isArray(productData.variants) ? productData.variants : [];

  for (const variant of variants) {
    const properties = Array.isArray(variant.properties) ? variant.properties : [];
    for (const prop of properties) {
      // Skip visual-only properties
      if (prop.type === "visual" && !prop.type?.includes("input")) continue;

      if (prop.type === "input") {
        const charId = `urn:ngsi-ld:characteristic:${generateUUID()}`;
        const options = Array.isArray(prop.options) ? prop.options : [];

        productSpecCharacteristics.push({
          id: charId,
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
  }

  // Build attachment from product presentation
  const attachments = [];
  const presentations = Array.isArray(productData.product_presentation) ? productData.product_presentation : [];
  for (const pres of presentations) {
    if (pres.subtype === "image" && pres.image) {
      const imageUrl = pres.image.startsWith("http") 
        ? pres.image 
        : `https://dome-marketplace-dev2.org/charging/media/assets/${pres.image}`;
      attachments.push({
        attachmentType: "image/jpeg",
        name: pres.alt || "Product Image",
        url: imageUrl
      });
    }
  }

  // Build relatedParty
  const relatedParties = [];
  relatedParties.push({
    id: process.env.DOME_COMPANY_ID,
    href: process.env.DOME_COMPANY_ID,
    role: "Seller",
    "@referredType": "Organization"
  });

  // Return payload WITHOUT id/href (Dome API will assign them)
  return {
    name: productData.title || productData.name || "Unknown",
    description: productData.description || "",
    version: "0.1",
    brand: vendorName,
    productNumber: productData.sku || productData.codice || "",
    lifecycleStatus: "Launched",
    isBundle: false,
    bundledProductSpecification: [],
    productSpecCharacteristic: productSpecCharacteristics,
    productSpecificationRelationship: [],
    attachment: attachments,
    relatedParty: relatedParties,
    resourceSpecification: [],
    serviceSpecification: []
  };
}

/**
 * Generic mapping: Leap product + productSpecification → Dome productOffering POST payload
 * Creates a new productOffering that references a productSpecification
 * Used after productSpecification has been created and has an ID
 */
export function mapToProductOfferingPayload(leapProduct, productSpecId, productSpecHref, productOfferingPriceId) {
  if (!leapProduct || !productSpecId || !productOfferingPriceId) {
    throw new Error("leapProduct and productSpecId and productOfferingPriceId are required for mapToProductOfferingPayload");
  }

  const productData = leapProduct.data ?? leapProduct;
  const timestamp = new Date().toISOString();

  // Extract pricing
  const pricingItems = productData.pricing_lists_items?.data ?? productData.pricing_lists_items ?? [];
  const priceItem = Array.isArray(pricingItems) && pricingItems.length > 0
    ? pricingItems[0]
    : { value: 0, pricingList: { name: "Contact us" } };
  const priceName = priceItem.pricingList?.data?.name ?? priceItem.pricingList?.name ?? "Contact us";
  const priceValue = priceItem.value ?? 0;

  // Build productOfferingPrice (simplified - just reference)
  const productOfferingPrices = [
    {
      id: `${productOfferingPriceId}`,
      href: `${productOfferingPriceId}`,      
    }
  ];

  // Build categories: prefer global DOME_CATEGORIES from env as comma-separated UUIDs
  // Example: DOME_CATEGORIES=uuid1,uuid2,uuid3
  // We convert each uuid -> { id: `urn:ngsi-ld:category:${uuid}`, href: same }
  let categories = [];
  const envCatsRaw = process.env.DOME_CATEGORIES || process.env.DOME_CATEGORIES_JSON;
  if (envCatsRaw) {
    // If user accidentally provided a JSON array string, try to parse it first
    if (envCatsRaw.trim().startsWith("[")) {
      try {
        const parsed = JSON.parse(envCatsRaw);
        if (Array.isArray(parsed)) {
          // Normalize parsed items that may already have id/href
          categories = parsed.map((it) => {
            if (typeof it === "string") {
              return { id: `urn:ngsi-ld:category:${it}`, href: `urn:ngsi-ld:category:${it}` };
            }
            if (it && it.id) return { id: it.id, href: it.href ?? it.id, name: it.name };
            return null;
          }).filter(Boolean);
        } else {
          console.warn("DOME_CATEGORIES JSON parsed but is not an array; ignoring");
        }
      } catch (e) {
        console.warn("Failed to parse DOME_CATEGORIES JSON from env:", e.message);
        categories = [];
      }
    } else {
      // Treat as comma-separated UUIDs
      const parts = envCatsRaw.split(",").map(s => s.trim()).filter(Boolean);
      categories = parts.map((uuid) => ({ id: `urn:ngsi-ld:category:${uuid}`, href: `urn:ngsi-ld:category:${uuid}` }));
    }
  } else {
    // Fallback: use productData.category_id when present
    if (productData.category_id) {
      categories = [{ id: productData.category_id, name: productData.codice || "Product" }];
    } else {
      categories = [];
    }
  }

  // Build relatedParty
  const relatedParties = [];
  relatedParties.push({
    id: process.env.DOME_COMPANY_ID,
    href: process.env.DOME_COMPANY_ID,
    role: "Seller",
    "@referredType": "Organization"
  });

  // Build productOffering with REFERENCE to productSpecification (not full spec)
  return {
    name: productData.title || productData.name || "Unknown",
    description: productData.description || "",
    isBundle: false,
    lastUpdate: timestamp,
    lifecycleStatus: "Launched",
    version: "0.1",
    bundledProductOffering: [],
    category: categories,
    productOfferingPrice: productOfferingPrices,
    productOfferingTerm: [
      {
        description: "standard",
        name: "Agreement"
      }
    ],
    productSpecification: {
      id: productSpecId,
      href: productSpecHref || productSpecId,
      name: productData.title || productData.name || "Unknown",
      version: "0.1"
    },
    resourceSpecification: [],
    serviceSpecification: [],
    relatedParty: relatedParties,
    validFor: {
      startDateTime: timestamp
    }
  };
}

/**
 * Helper: Generate a simple UUID v4-like string for use in Dome IDs
 */
function generateUUID() {
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

/**
 * Generic mapping: Leap product → Dome productSpecification PATCH payload
 * Handles variants and properties from Leap to update an existing productSpecification
 */
export function mapToProductSpecificationPatch(leapProduct, domeId, relatedPartyId) {
  if (!leapProduct || !domeId) {
    throw new Error("leapProduct and domeId are required for mapToProductSpecificationPatch");
  }

  const timestamp = new Date().toISOString();
  const productData = leapProduct.data ?? leapProduct;
  const vendor = productData.vendor?.data ?? productData.vendor ?? {};
  const vendorName = vendor.ragione_sociale ?? vendor.name ?? "Unknown";

  // Extract characteristics from variants
  const productSpecCharacteristics = [];
  const variants = Array.isArray(productData.variants) ? productData.variants : [];

  for (const variant of variants) {
    const properties = Array.isArray(variant.properties) ? variant.properties : [];
    for (const prop of properties) {
      // Skip visual-only properties
      if (prop.type === "visual" && !prop.type?.includes("input")) continue;

      if (prop.type === "input") {
        const charId = `urn:ngsi-ld:characteristic:${generateUUID()}`;
        const options = Array.isArray(prop.options) ? prop.options : [];

        // For PATCH, include NUOVE caratteristiche (con ID diverso) che includono i productSpecCharacteristicValue
        // Questo bypass il vincolo di non modificabilità creando nuove caratteristiche vs modificare le vecchie
        productSpecCharacteristics.push({
          id: charId,
          name: prop.name || prop.code || "Unknown",
          description: prop.label || prop.tooltip || "",
          productSpecCharacteristicValue: options.map((opt, idx) => ({
            isDefault: idx === 0 || opt.isDefault === true,
            value: opt.value ?? opt.label
          }))
        });
      }
    }
  }

  // Build attachment from product presentation
  const attachments = [];
  const presentations = Array.isArray(productData.product_presentation) ? productData.product_presentation : [];
  for (const pres of presentations) {
    if (pres.subtype === "image" && pres.image) {
      // Construct full URL if needed
      const imageUrl = pres.image.startsWith("http") 
        ? pres.image 
        : `https://dome-marketplace-dev2.org/charging/media/assets/${pres.image}`;
      attachments.push({
        attachmentType: "image/jpeg",
        name: pres.alt || "Product Image",
        url: imageUrl
      });
    }
  }

  return {
    // id: domeId,
    // href: domeId,
    brand: vendorName,
    description: productData.description || "",
    lifecycleStatus: "Launched",
    name: productData.title || productData.name || "Unknown",
    productNumber: productData.sku || productData.codice || "",
    version: "0.1",
    attachment: attachments,
    productSpecCharacteristic: productSpecCharacteristics,
    resourceSpecification: [],
    serviceSpecification: [],
    // validFor: {
    //   startDateTime: timestamp
    // }
  };
}

/**
 * Generic mapping: Leap product → Dome productOfferingPrice POST payload (NEW price)
 * Extracts pricing information from Leap product for creating a new offering price
 * Used when: 1) Initial product creation OR 2) Updating existing offering (creates new price to bypass immutability)
 */
export function mapToNewProductOfferingPricePayload(leapProduct, domeOfferingId, productSpecId) {
  if (!leapProduct) {
    throw new Error("leapProduct is required for mapToNewProductOfferingPricePayload");
  }

  const timestamp = new Date().toISOString();
  const productData = leapProduct.data ?? leapProduct;
  const pricingItems = productData.pricing_lists_items?.data ?? productData.pricing_lists_items ?? [];

  // Extract first pricing item or default
  const priceItem = Array.isArray(pricingItems) && pricingItems.length > 0
    ? pricingItems[0]
    : { value: 0, pricingList: { name: "Contact us", id: "" } };

  const priceName = priceItem.pricingList?.data?.name ?? priceItem.pricingList?.name ?? "Contact us";
  const priceValue = priceItem.value ?? 0;

  return {
    id: `urn:ngsi-ld:product-offering-price:${generateUUID()}`,
    href: `urn:ngsi-ld:product-offering-price:${generateUUID()}`,
    name: priceName,
    description: `Price for ${productData.title || productData.name || "product"}`,
    priceType: "recurring",
    unitOfMeasure: "EUR",
    recurringChargePeriodDuration: "P1M",
    price: {
      taxIncludedAmount: {
        unit: "EUR",
        value: priceValue
      },
      taxRate: 22 // Default VAT; adjust as needed
    },
    validFor: {
      startDateTime: timestamp
    }
  };
}

/**
 * Generic mapping: Leap product → Dome productOffering PATCH payload
 * Updates an existing productOffering with name, description, version, categories, terms, and validFor
 */
export function mapToProductOfferingPatch(leapProduct, domeOfferingId, priceId) {
  if (!leapProduct || !domeOfferingId) {
    throw new Error("leapProduct and domeOfferingId are required for mapToProductOfferingPatch");
  }

  const timestamp = new Date().toISOString();
  const productData = leapProduct.data ?? leapProduct;

  // Build categories from env (same logic as POST)
  let categories = [];
  const envCatsRaw = process.env.DOME_CATEGORIES || process.env.DOME_CATEGORIES_JSON;
  if (envCatsRaw) {
    if (envCatsRaw.trim().startsWith("[")) {
      try {
        const parsed = JSON.parse(envCatsRaw);
        if (Array.isArray(parsed)) {
          categories = parsed.map((it) => {
            if (typeof it === "string") {
              return { id: `urn:ngsi-ld:category:${it}`, href: `urn:ngsi-ld:category:${it}` };
            }
            if (it && it.id) return { id: it.id, href: it.href ?? it.id, name: it.name };
            return null;
          }).filter(Boolean);
        }
      } catch (e) {
        console.warn("Failed to parse DOME_CATEGORIES JSON from env:", e.message);
        categories = [];
      }
    } else {
      const parts = envCatsRaw.split(",").map(s => s.trim()).filter(Boolean);
      categories = parts.map((uuid) => ({ id: `urn:ngsi-ld:category:${uuid}`, href: `urn:ngsi-ld:category:${uuid}` }));
    }
  } else {
    if (productData.category_id) {
      categories = [{ id: productData.category_id, name: productData.codice || "Product" }];
    }
  }

  // Build productOfferingPrice reference (if provided)
  const productOfferingPrices = priceId
    ? [{ id: priceId, href: priceId }]
    : [];

  // Return PATCH payload with updatable fields
  return {
    name: productData.title || productData.name || "Unknown",
    description: productData.description || "",
    lifecycleStatus: "Launched",
    version: "0.1",
    category: categories,
    productOfferingPrice: productOfferingPrices,
    productOfferingTerm: [
      {
        description: "standard",
        name: "Agreement"
      }
    ],
    validFor: {
      startDateTime: timestamp
    }
  };
}
