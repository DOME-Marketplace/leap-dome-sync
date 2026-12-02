import cron from "node-cron";

/**
 * Validazione delle variabili d'ambiente all'avvio.
 * Ritorna { errors, warnings }: con errori il servizio non deve partire.
 */
export function validateEnv(env = process.env) {
  const errors = [];
  const warnings = [];

  const isSet = (name) => typeof env[name] === "string" && env[name].trim() !== "";

  const requireVar = (name, hint) => {
    if (!isSet(name)) errors.push(`${name} mancante${hint ? ` (${hint})` : ""}`);
  };

  const requireUrl = (name) => {
    requireVar(name);
    if (!isSet(name)) return;
    try {
      const u = new URL(env[name]);
      if (!["http:", "https:"].includes(u.protocol)) throw new Error();
    } catch {
      errors.push(`${name} non è un URL http(s) valido: "${env[name]}"`);
    }
  };

  // Sorgente e destinazione
  requireUrl("LEAP_MARKET_URL");
  requireUrl("DOME_MARKET_URL");
  requireVar("DOME_CATALOG_ID", "es. urn:ngsi-ld:catalog:<uuid>");
  requireVar("DOME_COMPANY_ID", "es. urn:ngsi-ld:organization:<uuid>, usato come relatedParty Seller");
  requireVar("DOME_TOKEN", "JWT di accesso Dome, necessario per POST/PATCH");

  if (!isSet("DOME_ORGANIZATION")) {
    warnings.push("DOME_ORGANIZATION non impostata: l'header X-Organization non verrà inviato");
  }

  // Formati opzionali
  for (const name of ["DOME_CATALOG_ID", "DOME_COMPANY_ID"]) {
    if (isSet(name) && !env[name].startsWith("urn:ngsi-ld:")) {
      warnings.push(`${name} non ha il formato atteso urn:ngsi-ld:...: "${env[name]}"`);
    }
  }

  if (isSet("DOME_IMAGE_BASE_URL")) {
    requireUrl("DOME_IMAGE_BASE_URL");
  }

  const cats = env.DOME_CATEGORIES || env.DOME_CATEGORIES_JSON;
  if (!cats) {
    warnings.push("DOME_CATEGORIES non impostata: verrà usato il category_id del prodotto Leap (se presente)");
  } else if (cats.trim().startsWith("[")) {
    try {
      if (!Array.isArray(JSON.parse(cats))) errors.push("DOME_CATEGORIES: il JSON deve essere un array");
    } catch (e) {
      errors.push(`DOME_CATEGORIES: JSON non valido (${e.message})`);
    }
  }

  // API e scheduler
  if (isSet("CONTROL_API_PORT")) {
    const port = Number(env.CONTROL_API_PORT);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      errors.push(`CONTROL_API_PORT non valida: "${env.CONTROL_API_PORT}"`);
    }
  }

  if (isSet("SCHEDULER_PATTERN") && !cron.validate(env.SCHEDULER_PATTERN)) {
    errors.push(`SCHEDULER_PATTERN non è un'espressione cron valida: "${env.SCHEDULER_PATTERN}"`);
  }

  if (isSet("SCHEDULER_ENABLED") && !["true", "false"].includes(env.SCHEDULER_ENABLED.toLowerCase())) {
    warnings.push(`SCHEDULER_ENABLED="${env.SCHEDULER_ENABLED}" non è true/false: verrà considerato true`);
  }

  return { errors, warnings };
}
