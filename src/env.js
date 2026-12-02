import fs from "node:fs";
import cron from "node-cron";

/**
 * Validates the environment variables at startup.
 * Returns { errors, warnings }: with errors the service must not start.
 */
export function validateEnv(env = process.env) {
  const errors = [];
  const warnings = [];

  const isSet = (name) => typeof env[name] === "string" && env[name].trim() !== "";

  const requireVar = (name, hint) => {
    if (!isSet(name)) errors.push(`${name} is missing${hint ? ` (${hint})` : ""}`);
  };

  const requireUrl = (name) => {
    requireVar(name);
    if (!isSet(name)) return;
    try {
      const u = new URL(env[name]);
      if (!["http:", "https:"].includes(u.protocol)) throw new Error();
    } catch {
      errors.push(`${name} is not a valid http(s) URL: "${env[name]}"`);
    }
  };

  // Source and destination
  requireUrl("LEAP_MARKET_URL");
  requireUrl("DOME_MARKET_URL");
  requireVar("DOME_CATALOG_ID", "e.g. urn:ngsi-ld:catalog:<uuid>");
  requireVar("DOME_COMPANY_ID", "e.g. urn:ngsi-ld:organization:<uuid>, used as the Seller relatedParty");
  requireVar("DOME_TOKEN", "DOME access JWT, required for POST/PATCH");

  if (!isSet("DOME_ORGANIZATION")) {
    warnings.push("DOME_ORGANIZATION not set: the X-Organization header will not be sent");
  }

  if (!isSet("DOME_COMPANY_NAME")) {
    warnings.push("DOME_COMPANY_NAME not set: products will have brand \"Unknown\" on DOME");
  }

  // Optional formats
  for (const name of ["DOME_CATALOG_ID", "DOME_COMPANY_ID"]) {
    if (isSet(name) && !env[name].startsWith("urn:ngsi-ld:")) {
      warnings.push(`${name} does not have the expected urn:ngsi-ld:... format: "${env[name]}"`);
    }
  }

  if (isSet("DOME_IMAGE_BASE_URL")) {
    requireUrl("DOME_IMAGE_BASE_URL");
  }

  const cats = env.DOME_CATEGORIES || env.DOME_CATEGORIES_JSON;
  if (!cats) {
    warnings.push("DOME_CATEGORIES not set: the Leap product category_id will be used (if any)");
  } else if (cats.trim().startsWith("[")) {
    try {
      if (!Array.isArray(JSON.parse(cats))) errors.push("DOME_CATEGORIES: the JSON must be an array");
    } catch (e) {
      errors.push(`DOME_CATEGORIES: invalid JSON (${e.message})`);
    }
  }

  // API and scheduler
  if (isSet("CONTROL_API_PORT")) {
    const port = Number(env.CONTROL_API_PORT);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      errors.push(`CONTROL_API_PORT is not valid: "${env.CONTROL_API_PORT}"`);
    }
  }

  // Inside Docker, 0.0.0.0 is expected (compose.yml maps the port to the host's localhost only)
  const inContainer = fs.existsSync("/.dockerenv");
  if (isSet("CONTROL_API_HOST") && !inContainer && !["127.0.0.1", "localhost", "::1"].includes(env.CONTROL_API_HOST)) {
    warnings.push(`CONTROL_API_HOST=${env.CONTROL_API_HOST}: /sync (no authentication) is reachable beyond localhost`);
  }

  if (isSet("SCHEDULER_PATTERN") && !cron.validate(env.SCHEDULER_PATTERN)) {
    errors.push(`SCHEDULER_PATTERN is not a valid cron expression: "${env.SCHEDULER_PATTERN}"`);
  }

  if (isSet("SCHEDULER_ENABLED") && !["true", "false"].includes(env.SCHEDULER_ENABLED.toLowerCase())) {
    warnings.push(`SCHEDULER_ENABLED="${env.SCHEDULER_ENABLED}" is not true/false: treated as true`);
  }

  return { errors, warnings };
}
