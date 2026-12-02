import axios from "axios";
import { logSyncError } from "./errorLog.js";

/**
 * Leap is an Inertia.js (Laravel) app: the catalog page returns its data as
 * JSON when requested with the "X-Inertia" header.
 *
 * Inertia also checks the asset version: if "X-Inertia-Version" is missing or
 * outdated it answers 409 instead of the data. The version changes on every
 * Leap release, so it is read from the HTML page and cached in memory until
 * the next 409.
 */
let inertiaVersion = null;

const REQUEST_TIMEOUT_MS = 30000;

// Keys a Laravel paginator would add next to "data"
const PAGINATION_KEYS = ["links", "meta", "next_page_url", "last_page", "current_page", "per_page", "total"];

function decodeHtmlEntities(s) {
  return s
    .replace(/&quot;/g, "\"")
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, "&");
}

/**
 * Reads the current Inertia version from the catalog HTML page
 * (data-page attribute, or <script data-page> in Inertia v2)
 */
async function fetchInertiaVersion(url) {
  const res = await axios.get(url, { timeout: REQUEST_TIMEOUT_MS, responseType: "text" });
  const html = String(res.data);
  const match =
    html.match(/data-page="([^"]*)"/) ||
    html.match(/<script[^>]*data-page[^>]*>([\s\S]*?)<\/script>/);
  if (!match) {
    throw new Error("Leap: Inertia page data not found in catalog HTML");
  }

  let page;
  try {
    page = JSON.parse(decodeHtmlEntities(match[1]));
  } catch (e) {
    throw new Error(`Leap: invalid Inertia page data in catalog HTML (${e.message})`);
  }
  if (!page?.version) {
    throw new Error("Leap: Inertia version missing from catalog page data");
  }
  return page.version;
}

/**
 * GET of the catalog as Inertia JSON. On 409 (version mismatch) refreshes
 * the version and retries once.
 */
async function getCatalogPage(url, params) {
  const request = () =>
    axios.get(url, {
      params,
      timeout: REQUEST_TIMEOUT_MS,
      headers: {
        "X-Inertia": "true",
        ...(inertiaVersion ? { "X-Inertia-Version": inertiaVersion } : {})
      },
      validateStatus: (status) => (status >= 200 && status < 300) || status === 409
    });

  let res = await request();
  if (res.status === 409) {
    const previous = inertiaVersion;
    inertiaVersion = await fetchInertiaVersion(url);
    if (inertiaVersion !== previous) {
      console.log(`Leap: Inertia version ${previous ? `changed (${previous} → ${inertiaVersion})` : `set to ${inertiaVersion}`}`);
    }
    res = await request();
    if (res.status === 409) {
      const err = new Error("Leap: still 409 after refreshing the Inertia version");
      err.response = res;
      err.config = res.config;
      throw err;
    }
  }

  const data = res.data;
  if (!data || typeof data !== "object" || !data.props) {
    const err = new Error("Leap: unexpected response (not Inertia JSON)");
    err.response = res;
    err.config = res.config;
    throw err;
  }
  return data;
}

/**
 * Reads all Leap products.
 *
 * A single request is enough: Leap currently ignores the category filter and
 * returns every product. "category_id" is passed explicitly empty because,
 * without it, Leap applies the first category as the default filter.
 *
 * Any error is thrown (never an empty list): the sync is aborted and logged.
 */
export async function getLeapProducts() {
  const url = process.env.LEAP_MARKET_URL;

  try {
    const page = await getCatalogPage(url, { category_id: "" });
    const props = page.props;
    const products = props.products;

    if (!products || !Array.isArray(products.data)) {
      throw new Error("Leap: props.products.data missing or not an array");
    }

    // No pagination today: warn loudly if it appears, products would be missed
    const paginationKeys = PAGINATION_KEYS.filter((k) => k in products);
    if (paginationKeys.length > 0) {
      const err = new Error(
        `Leap: the product list now looks paginated (${paginationKeys.join(", ")}): only the first page is read`
      );
      console.warn(`⚠ ${err.message}`);
      logSyncError("leap:pagination", err);
    }

    if (props.filters?.category_id) {
      console.warn(`⚠ Leap: category filter ${props.filters.category_id} applied: products from other categories may be missing`);
    }

    const categories = Array.isArray(props.categories) ? props.categories : [];
    const withoutId = products.data.filter((p) => !p?.id).length;
    console.log(`Leap: categories=${categories.length}, products=${products.data.length}${withoutId ? ` (${withoutId} without id)` : ""}`);
    return products.data;

  } catch (e) {
    console.error("Leap GET failed:", e?.message ?? e);
    throw e;
  }
}
