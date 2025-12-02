import axios from "axios";

export async function getLeapProducts() {
  const url = process.env.LEAP_MARKET_URL;
  const headers = { "X-Inertia": "true" };

  try {
    // Prima chiamata senza parametri per ottenere la lista delle categorie
    const initialRes = await axios.get(url, { headers });
    const initialData = initialRes?.data ?? {};
    const props = initialData.props ?? {};

    // Prodotti eventualmente presenti nella chiamata iniziale
    const initialProducts = props.products?.data ?? [];
    const categories = Array.isArray(props.categories) ? props.categories : [];

    // Per ogni categoria, chiamata con category_id per ottenere i prodotti
    const categoryPromises = categories.map(async (cat) => {
      try {
        const r = await axios.get(url, { params: { category_id: cat.id }, headers });
        return r?.data?.props?.products?.data ?? [];
      } catch (err) {
        console.error(`Errore fetching category ${cat.id}:`, err?.message ?? err);
        return [];
      }
    });

    const productsPerCategory = await Promise.all(categoryPromises);

    // Unisco tutti i prodotti (includo anche quelli eventualmente presenti nella prima chiamata)
    const all = initialProducts.concat(...productsPerCategory);

    // Deduplica per id se presente
    const seen = new Set();
    const deduped = [];
    for (const p of all) {
      const id = p?.id ?? JSON.stringify(p);
      if (!seen.has(id)) {
        seen.add(id);
        deduped.push(p);
      }
    }

    console.log(`Leap: trovate categorie=${categories.length}, prodotti_total=${deduped.length}`);
    return deduped;

  } catch (e) {
    console.error("Errore GET Leap:", e?.message ?? e);
    throw e;
  }
}
