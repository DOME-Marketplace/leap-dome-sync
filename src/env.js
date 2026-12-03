import fs from "node:fs";
import cron from "node-cron";
import { checkCredentialPowers, inspectMachineCredential, PRODUCT_CATALOG_POWERS } from "./lib/domeAuth.js";

const CREDENTIAL_EXPIRY_WARNING_DAYS = 30;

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

  // DOME machine-to-machine authentication (see docs/AUTHENTICATION.md)
  requireUrl("DOME_VERIFIER_URL");
  requireVar("DOME_LEAR_CREDENTIAL_MACHINE_TOKEN", "LEARCredentialMachine JWT");
  requireVar("DOME_LEAR_CREDENTIAL_MACHINE_PRIVATE_KEY", "P-256 private key of the machine did:key");
  if (isSet("DOME_LEAR_CREDENTIAL_MACHINE_TOKEN") && isSet("DOME_LEAR_CREDENTIAL_MACHINE_PRIVATE_KEY")) {
    checkMachineCredential(env, errors, warnings);
  }

  for (const name of ["DOME_TOKEN", "DOME_REFRESH_TOKEN"]) {
    if (isSet(name)) warnings.push(`${name} is no longer used (replaced by the machine credential): it can be removed`);
  }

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

/**
 * Checks the LEARCredentialMachine and its private key offline: format, key
 * match, required powers, validity period (errors) and upcoming expiry (warning)
 */
function checkMachineCredential(env, errors, warnings) {
  let info;
  try {
    info = inspectMachineCredential({
      credential: env.DOME_LEAR_CREDENTIAL_MACHINE_TOKEN,
      privateKey: env.DOME_LEAR_CREDENTIAL_MACHINE_PRIVATE_KEY
    });
  } catch (e) {
    errors.push(`DOME machine credential: ${e.message}`);
    return;
  }

  if (!info.keyMatches) {
    errors.push(`DOME_LEAR_CREDENTIAL_MACHINE_PRIVATE_KEY does not belong to the credential subject ${info.did}`);
  }

  const { missing } = checkCredentialPowers({ power: info.power, required: PRODUCT_CATALOG_POWERS });
  for (const m of missing) {
    errors.push(
      `DOME machine credential lacks the power ${m.function} (${m.action.join(", ")}) needed to publish products: ` +
        "ask the issuer for a credential that includes it (see docs/AUTHENTICATION.md#permissions)"
    );
  }

  const now = Date.now();
  if (info.notBefore && now < info.notBefore.getTime()) {
    errors.push(`DOME machine credential is not valid yet (from ${info.notBefore.toISOString()})`);
  }
  if (info.expiresAt) {
    const daysLeft = Math.floor((info.expiresAt.getTime() - now) / 86400000);
    if (daysLeft < 0) {
      errors.push(`DOME machine credential expired on ${info.expiresAt.toISOString()}`);
    } else if (daysLeft < CREDENTIAL_EXPIRY_WARNING_DAYS) {
      warnings.push(`DOME machine credential expires in ${daysLeft} days (${info.expiresAt.toISOString()}): ask for its renewal`);
    }
  }
}
