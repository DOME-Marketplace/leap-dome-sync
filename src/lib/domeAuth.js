/**
 * domeAuth — machine-to-machine authentication for the DOME marketplace.
 *
 * Exchanges a LEARCredentialMachine (a Verifiable Credential issued as a JWT)
 * plus the machine's private key for a short-lived OAuth2 access token issued
 * by the DOME verifier. The token is then sent as "Authorization: Bearer ..."
 * to the DOME TM Forum APIs (central platform or an Access Node).
 *
 * Flow (OAuth2 client_credentials with private_key_jwt):
 *   1. Verifiable Presentation (JWT, ES256) wrapping the credential,
 *      signed with the machine key (holder = the machine's did:key)
 *   2. Client assertion (JWT, ES256) carrying the VP as base64url "vp_token",
 *      aud = verifier URL, signed with the same key
 *   3. POST {verifierUrl}/oidc/token with grant_type=client_credentials,
 *      client_id=<did:key>, client_assertion_type=jwt-bearer, client_assertion
 *   4. Response: { access_token, token_type: "Bearer", expires_in } (no refresh token)
 *
 * Self-contained on purpose (reusable across projects): no dependencies beyond
 * Node >= 18 (crypto, fetch), no access to process.env, configuration passed in.
 * See docs/AUTHENTICATION.md.
 */
import crypto from "node:crypto";

const DEFAULT_REFRESH_MARGIN_SECONDS = 60;
const DEFAULT_ASSERTION_LIFETIME_SECONDS = 300;
const DEFAULT_TIMEOUT_MS = 20000;
const JWT_BEARER = "urn:ietf:params:oauth:client-assertion-type:jwt-bearer";
const P256_MULTICODEC = "8024"; // varint of 0x1200 (p256-pub)
const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

/**
 * Error raised by domeAuth. "code" is one of:
 *   INVALID_CONFIG, INVALID_CREDENTIAL, INVALID_KEY, KEY_MISMATCH,
 *   CREDENTIAL_NOT_YET_VALID, CREDENTIAL_EXPIRED,
 *   VERIFIER_UNREACHABLE, VERIFIER_REJECTED, INVALID_TOKEN_RESPONSE
 * VERIFIER_REJECTED also carries "status" and "body" (the verifier's answer).
 */
export class DomeAuthError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = "DomeAuthError";
    this.code = code;
    Object.assign(this, extra);
  }
}

const b64url = (value) => Buffer.from(typeof value === "string" ? value : JSON.stringify(value)).toString("base64url");

function decodeJwtPayload(jwt, what) {
  const parts = typeof jwt === "string" ? jwt.trim().split(".") : [];
  if (parts.length !== 3) throw new DomeAuthError("INVALID_CREDENTIAL", `${what} is not a JWT`);
  try {
    return JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
  } catch {
    throw new DomeAuthError("INVALID_CREDENTIAL", `${what}: payload is not valid JSON`);
  }
}

function base58Decode(s) {
  let n = 0n;
  for (const c of s) {
    const i = BASE58.indexOf(c);
    if (i < 0) throw new Error(`invalid base58 character "${c}"`);
    n = n * 58n + BigInt(i);
  }
  let hex = n.toString(16);
  if (hex.length % 2) hex = "0" + hex;
  const leadingZeros = s.length - s.replace(/^1+/, "").length;
  return Buffer.concat([Buffer.alloc(leadingZeros), Buffer.from(hex, "hex")]);
}

/**
 * Compressed P-256 public key (hex) encoded in a did:key (did:key:zDn...)
 */
function didKeyToPublicKeyHex(did) {
  if (typeof did !== "string" || !did.startsWith("did:key:z")) {
    throw new DomeAuthError("INVALID_CREDENTIAL", `credential subject is not a did:key: "${did}"`);
  }
  const raw = base58Decode(did.slice("did:key:z".length));
  if (raw.subarray(0, 2).toString("hex") !== P256_MULTICODEC || raw.length !== 35) {
    throw new DomeAuthError("INVALID_CREDENTIAL", `did:key is not a P-256 key: "${did}"`);
  }
  return raw.subarray(2).toString("hex");
}

/**
 * Parses the private key: hex (64 chars, optional 0x), PEM, or EC JWK (object or JSON string)
 * Returns { keyObject, publicKeyHex } (compressed public key).
 */
function parsePrivateKey(privateKey) {
  if (!privateKey) throw new DomeAuthError("INVALID_CONFIG", "privateKey is required");

  let d;
  try {
    if (typeof privateKey === "object") {
      d = Buffer.from(privateKey.d, "base64url");
    } else {
      const v = privateKey.trim();
      if (/^(0x)?[0-9a-fA-F]{64}$/.test(v)) {
        d = Buffer.from(v.replace(/^0x/, ""), "hex");
      } else if (v.startsWith("-----")) {
        const jwk = crypto.createPrivateKey(v.replace(/\\n/g, "\n")).export({ format: "jwk" });
        if (jwk.crv !== "P-256") throw new Error(`curve ${jwk.crv} is not P-256`);
        d = Buffer.from(jwk.d, "base64url");
      } else if (v.startsWith("{")) {
        d = Buffer.from(JSON.parse(v).d, "base64url");
      } else {
        throw new Error("unsupported format (expected hex, PEM or JWK)");
      }
    }
    if (d.length !== 32) throw new Error(`expected 32 bytes, got ${d.length}`);

    const ecdh = crypto.createECDH("prime256v1");
    ecdh.setPrivateKey(d);
    const pub = ecdh.getPublicKey(null, "uncompressed");
    const keyObject = crypto.createPrivateKey({
      format: "jwk",
      key: {
        kty: "EC",
        crv: "P-256",
        d: d.toString("base64url"),
        x: pub.subarray(1, 33).toString("base64url"),
        y: pub.subarray(33).toString("base64url")
      }
    });
    return { keyObject, publicKeyHex: ecdh.getPublicKey("hex", "compressed") };
  } catch (e) {
    if (e instanceof DomeAuthError) throw e;
    throw new DomeAuthError("INVALID_KEY", `invalid private key: ${e.message}`);
  }
}

function signJwt(header, payload, keyObject) {
  const input = `${b64url(header)}.${b64url(payload)}`;
  const signature = crypto.sign("sha256", Buffer.from(input), { key: keyObject, dsaEncoding: "ieee-p1363" });
  return `${input}.${signature.toString("base64url")}`;
}

/**
 * Reads the credential and checks the key, without any network call.
 * Returns { did, issuer, mandator, power, notBefore, expiresAt, keyMatches }.
 * Throws DomeAuthError for malformed input; does NOT throw for expiry or key
 * mismatch (see keyMatches / expiresAt), so callers can report all problems.
 */
export function inspectMachineCredential({ credential, privateKey }) {
  if (!credential) throw new DomeAuthError("INVALID_CONFIG", "credential is required");

  const payload = decodeJwtPayload(credential, "credential");
  const vc = payload.vc ?? {};
  const types = Array.isArray(vc.type) ? vc.type : [];
  const mandate = vc.credentialSubject?.mandate ?? {};
  const did = payload.sub ?? mandate.mandatee?.id;

  const toDate = (seconds, iso) => (seconds ? new Date(seconds * 1000) : iso ? new Date(iso) : null);

  const info = {
    did,
    types,
    issuer: typeof vc.issuer === "object" ? vc.issuer.id : vc.issuer ?? payload.iss,
    mandator: mandate.mandator?.organizationIdentifier ?? mandate.mandator?.id,
    mandatorName: mandate.mandator?.organization,
    power: Array.isArray(mandate.power) ? mandate.power : [],
    notBefore: toDate(payload.nbf, vc.validFrom),
    expiresAt: toDate(payload.exp, vc.validUntil),
    keyMatches: null
  };

  if (!types.includes("LEARCredentialMachine")) {
    throw new DomeAuthError("INVALID_CREDENTIAL", `credential type is ${JSON.stringify(types)}, expected LEARCredentialMachine`);
  }

  if (privateKey !== undefined) {
    const { publicKeyHex } = parsePrivateKey(privateKey);
    info.keyMatches = publicKeyHex === didKeyToPublicKeyHex(did);
  }
  return info;
}

/**
 * Powers a LEARCredentialMachine needs to publish products on the DOME catalog:
 * create and update product specifications, prices and offerings.
 */
export const PRODUCT_CATALOG_POWERS = Object.freeze([
  Object.freeze({ domain: "DOME", function: "ProductOffering", action: Object.freeze(["Create", "Update"]) })
]);

// Power entries use { domain, function, action } (older credentials:
// tmf_domain, tmf_function, tmf_action); action may be a string or an array
function normalizePower(p) {
  const list = (v) => (Array.isArray(v) ? v : v == null ? [] : [v]).map((s) => String(s).toLowerCase());
  return {
    domain: (p?.domain ?? p?.tmf_domain)?.toString().toLowerCase(),
    function: (p?.function ?? p?.tmf_function)?.toString().toLowerCase(),
    actions: list(p?.action ?? p?.tmf_action)
  };
}

/**
 * Checks, offline, whether the credential grants the required powers.
 *
 * Pass either the credential JWT or the "power" array (e.g. from
 * inspectMachineCredential). "required" is a list of
 * { domain?, function, action: string | string[] }; default PRODUCT_CATALOG_POWERS.
 * An action "*" in the credential grants every action of that function.
 *
 * Returns { ok, missing }, where missing lists { domain, function, action[] }
 * with only the actions not granted.
 */
export function checkCredentialPowers({ credential, power, required = PRODUCT_CATALOG_POWERS } = {}) {
  const granted = (power ?? inspectMachineCredential({ credential }).power).map(normalizePower);
  const missing = [];

  for (const req of required) {
    const want = normalizePower(req);
    const matching = granted.filter(
      (g) => g.function === want.function && (!want.domain || !g.domain || g.domain === want.domain)
    );
    const actions = Array.isArray(req.action) ? req.action : [req.action];
    const notGranted = actions.filter(
      (a) => !matching.some((g) => g.actions.includes("*") || g.actions.includes(String(a).toLowerCase()))
    );
    if (notGranted.length > 0) {
      missing.push({ domain: req.domain, function: req.function, action: notGranted });
    }
  }
  return { ok: missing.length === 0, missing };
}

/**
 * Creates an authenticator.
 *
 * options:
 *   verifierUrl     DOME verifier base URL (issuer), e.g. https://verifier.dome-marketplace-sbx.org/verifier
 *   credential      LEARCredentialMachine JWT
 *   privateKey      machine P-256 private key: hex (optional 0x), PEM, or EC JWK
 *   logger          optional, { info } or { log } (default: console); pass null to silence
 *   refreshMarginSeconds   renew the token this long before expiry (default 60)
 *   timeoutMs       verifier request timeout (default 20000)
 *   fetch           optional fetch implementation (default: global fetch)
 *
 * Returns { getToken, getAuthHeaders, invalidate, info }.
 * Throws DomeAuthError right away if the configuration is invalid, the key does
 * not match the credential or the credential is outside its validity period.
 */
export function createDomeAuth(options = {}) {
  const {
    verifierUrl,
    credential,
    privateKey,
    logger = console,
    refreshMarginSeconds = DEFAULT_REFRESH_MARGIN_SECONDS,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    fetch: fetchImpl = globalThis.fetch
  } = options;

  if (!verifierUrl) throw new DomeAuthError("INVALID_CONFIG", "verifierUrl is required");
  if (typeof fetchImpl !== "function") throw new DomeAuthError("INVALID_CONFIG", "fetch is not available (Node >= 18 required)");

  if (typeof credential !== "string" || !credential.trim()) throw new DomeAuthError("INVALID_CONFIG", "credential is required");

  const audience = verifierUrl.replace(/\/+$/, "");
  const tokenUrl = `${audience}/oidc/token`;
  const vcJwt = credential.trim();
  const info = inspectMachineCredential({ credential: vcJwt, privateKey });
  const { keyObject } = parsePrivateKey(privateKey);
  const did = info.did;

  if (!info.keyMatches) {
    throw new DomeAuthError("KEY_MISMATCH", `the private key does not belong to the credential subject ${did}`);
  }
  checkValidity();

  const logInfo = (m) => (typeof logger?.info === "function" ? logger.info(m) : logger?.log?.(m));

  let cached = null; // { token, expiresAt (ms) }
  let pending = null;

  function checkValidity() {
    const now = Date.now();
    if (info.notBefore && now < info.notBefore.getTime()) {
      throw new DomeAuthError("CREDENTIAL_NOT_YET_VALID", `credential valid from ${info.notBefore.toISOString()}`);
    }
    if (info.expiresAt && now >= info.expiresAt.getTime()) {
      throw new DomeAuthError("CREDENTIAL_EXPIRED", `credential expired on ${info.expiresAt.toISOString()}`);
    }
  }

  function buildClientAssertion() {
    const now = Math.floor(Date.now() / 1000);
    const exp = now + DEFAULT_ASSERTION_LIFETIME_SECONDS;
    const header = { alg: "ES256", typ: "JWT", kid: did };

    const vp = signJwt(header, {
      iss: did,
      sub: did,
      nbf: now,
      iat: now,
      exp,
      jti: crypto.randomUUID(),
      vp: {
        "@context": ["https://www.w3.org/2018/credentials/v1"],
        id: `urn:uuid:${crypto.randomUUID()}`,
        type: ["VerifiablePresentation"],
        holder: did,
        verifiableCredential: [vcJwt]
      }
    }, keyObject);

    return signJwt(header, {
      iss: did,
      sub: did,
      aud: audience,
      iat: now,
      exp,
      jti: crypto.randomUUID(),
      vp_token: Buffer.from(vp).toString("base64url")
    }, keyObject);
  }

  async function requestToken() {
    checkValidity();

    const body = new URLSearchParams({
      grant_type: "client_credentials",
      client_id: did,
      client_assertion_type: JWT_BEARER,
      client_assertion: buildClientAssertion()
    });

    let res;
    try {
      res = await fetchImpl(tokenUrl, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
        body,
        signal: AbortSignal.timeout(timeoutMs)
      });
    } catch (e) {
      throw new DomeAuthError("VERIFIER_UNREACHABLE", `DOME verifier unreachable (${tokenUrl}): ${e.message}`, { cause: e });
    }

    const text = await res.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      data = undefined;
    }

    if (!res.ok) {
      throw new DomeAuthError("VERIFIER_REJECTED", `DOME verifier answered ${res.status}: ${text.slice(0, 300)}`, {
        status: res.status,
        body: data ?? text
      });
    }
    if (!data?.access_token) {
      throw new DomeAuthError("INVALID_TOKEN_RESPONSE", "DOME verifier response has no access_token");
    }

    const expiresIn = Number(data.expires_in) > 0 ? Number(data.expires_in) : 300;
    cached = { token: data.access_token, expiresAt: Date.now() + expiresIn * 1000 };
    logInfo(`DOME auth: access token obtained (valid ${expiresIn}s)`);
    return cached.token;
  }

  /**
   * Returns a valid access token, from cache or renewed. Concurrent callers
   * share a single request to the verifier.
   */
  async function getToken() {
    if (cached && Date.now() < cached.expiresAt - refreshMarginSeconds * 1000) {
      return cached.token;
    }
    if (!pending) {
      pending = requestToken().finally(() => {
        pending = null;
      });
    }
    return pending;
  }

  async function getAuthHeaders() {
    return { Authorization: `Bearer ${await getToken()}` };
  }

  /**
   * Drops the cached token (call it after a 401): the next getToken() renews it.
   */
  function invalidate() {
    cached = null;
  }

  return { getToken, getAuthHeaders, invalidate, info };
}
