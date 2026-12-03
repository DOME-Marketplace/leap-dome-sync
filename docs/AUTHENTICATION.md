# DOME machine-to-machine authentication

How a backend service authenticates to the DOME marketplace APIs without any human login, using a **LEARCredentialMachine** and the reusable module [`src/lib/domeAuth.js`](../src/lib/domeAuth.js).

Verified against the DOME **sandbox** in December 2026: token exchange, authenticated reads and a PATCH on a product specification.

## TL;DR

```js
import { createDomeAuth } from "./lib/domeAuth.js";

const auth = createDomeAuth({
  verifierUrl: "https://verifier.dome-marketplace-sbx.org/verifier",
  credential: process.env.DOME_LEAR_CREDENTIAL_MACHINE_TOKEN,
  privateKey: process.env.DOME_LEAR_CREDENTIAL_MACHINE_PRIVATE_KEY
});

const res = await fetch(`${domeApiBase}/productSpecification/${id}`, {
  headers: await auth.getAuthHeaders() // { Authorization: "Bearer ..." }
});
if (res.status === 401) auth.invalidate(); // then retry once
```

## Concepts

| Item | What it is | Secret? |
|---|---|---|
| **LEARCredentialMachine** | A Verifiable Credential (JWT, signed by the issuer, e.g. IN2) in which an organization (*mandator*) gives a machine (*mandatee*, identified by a `did:key`) a mandate with some powers. Valid for about one year. | Not by itself, but keep it private |
| **Machine private key** | The P-256 private key behind the mandatee's `did:key`. Proves that whoever presents the credential is its legitimate holder. | **Yes: credential + key = acting on behalf of the organization** |
| **did:key** | Public identifier of the machine (`did:key:zDn...`). It encodes the public key. It is the credential's `sub` and `mandate.mandatee.id`. | No |
| **Verifier** | DOME OAuth2/OIDC server that checks the credential and issues access tokens. One per environment. | — |
| **Access token** | Short-lived JWT (15 minutes) issued by the verifier, sent as `Authorization: Bearer` to the DOME APIs. | Yes (short-lived) |

> **The credential is not an access token.** Sending it directly as `Bearer` returns
> `401 {"error":"It has not been possible to obtain your user info"}`: it has to be exchanged at the verifier.

## Environments

| Environment | Verifier URL (`verifierUrl` = issuer) | API base (example) |
|---|---|---|
| Sandbox | `https://verifier.dome-marketplace-sbx.org/verifier` | `https://dome-marketplace-sbx.org/catalog` |
| Dev | `https://verifier.dome-marketplace-dev2.org` | `https://dome-marketplace-dev2.org/catalog` |
| Prod | `https://verifier.dome-marketplace.eu` | `https://dome-marketplace.eu/catalog` (to be confirmed) |

`verifierUrl` is the verifier **issuer** exactly as published in `{verifier host}/.well-known/openid-configuration`: note that only the sandbox has the `/verifier` path. The token endpoint is `{issuer}/oidc/token` and the client assertion's `aud` is the issuer. Only the sandbox was tested end to end; dev and prod URLs come from their published metadata.
A credential is most likely tied to one environment: ask the issuer for one per environment.

The same tokens are accepted by the organization's **Access Node** (e.g. `https://<access-node-host>/tmf-api/...`): only the API base URL changes, authentication does not.

## The flow

OAuth2 `client_credentials` grant with `private_key_jwt` client authentication, where the client assertion carries a Verifiable Presentation.

```
 service                                  DOME verifier                    DOME API
    |  1. VP  = sign_ES256(credential)          |                              |
    |  2. assertion = sign_ES256(vp_token=VP)   |                              |
    |  3. POST /oidc/token (client_credentials) |                              |
    |------------------------------------------>|  checks signatures, mandate, |
    |  4. { access_token, expires_in: 899 }     |  validity, issuer trust      |
    |<------------------------------------------|                              |
    |  5. GET/POST/PATCH ... Authorization: Bearer <access_token>              |
    |------------------------------------------------------------------------->|
```

All JWTs below use header `{"alg": "ES256", "typ": "JWT", "kid": "<did:key>"}` and are signed with the machine private key (ECDSA P-256, SHA-256, raw `r||s` signature as required by JWS).

### 1. Verifiable Presentation (JWT)

```json
{
  "iss": "<did:key>",
  "sub": "<did:key>",
  "nbf": 1764680000,
  "iat": 1764680000,
  "exp": 1764680300,
  "jti": "<random uuid>",
  "vp": {
    "@context": ["https://www.w3.org/2018/credentials/v1"],
    "id": "urn:uuid:<random uuid>",
    "type": ["VerifiablePresentation"],
    "holder": "<did:key>",
    "verifiableCredential": ["<LEARCredentialMachine JWT>"]
  }
}
```

### 2. Client assertion (JWT)

```json
{
  "iss": "<did:key>",
  "sub": "<did:key>",
  "aud": "https://verifier.dome-marketplace-sbx.org/verifier",
  "iat": 1764680000,
  "exp": 1764680300,
  "jti": "<random uuid, never reused>",
  "vp_token": "<base64url of the VP JWT from step 1>"
}
```

- `aud` is the verifier **issuer** URL (in the sandbox, with the `/verifier` path), not the token endpoint.
- `vp_token` is the VP JWT string, base64url-encoded once more.

### 3. Token request

```http
POST https://verifier.dome-marketplace-sbx.org/verifier/oidc/token
Content-Type: application/x-www-form-urlencoded

grant_type=client_credentials
&client_id=<did:key>
&client_assertion_type=urn:ietf:params:oauth:client-assertion-type:jwt-bearer
&client_assertion=<JWT from step 2>
```

### 4. Response

```json
{ "access_token": "<JWT>", "token_type": "Bearer", "expires_in": 899 }
```

- No refresh token: when the token is about to expire, repeat steps 1–3 (with new `jti` values).
- The access token claims include `scope: "machine learcredential"`, the credential (`vc`), `mandator`, `mandatee`, `power`, and `sub` = the IP address stated in the credential's mandatee.

### 5. Calling the APIs

```http
GET https://dome-marketplace-sbx.org/catalog/productSpecification/<id>
Authorization: Bearer <access_token>
X-Organization: VATIT-XXXXXXXXXXX
```

- `X-Organization` (the organization identifier) is accepted but not required for the calls verified so far.
- On `401`, drop the cached token, get a new one and retry **once**.
- Reads of public catalog data also work without a token: do not use a read to test permissions, use a harmless write (e.g. PATCH a field with its current value).

## Permissions

What the token allows depends on the `power` list of the credential's mandate. Each entry looks like:

```json
{ "type": "domain", "domain": "DOME", "function": "ProductOffering", "action": ["Create", "Update"] }
```

Powers a LEARCredentialMachine needs, by use case:

| Use case | `function` | `action` | Needed for |
|---|---|---|---|
| Publish products (this project) | `ProductOffering` | `Create` | POST of product specifications, prices and offerings |
| | `ProductOffering` | `Update` | PATCH of specifications and offerings |
| Retire/remove products | `ProductOffering` | `Delete` | not used by this project |

All with `domain: "DOME"`. Ask the credential issuer for the powers you need when requesting the credential.

Without the needed power the API answers `403`, e.g. `{"error":"You are not authorized to create resources"}` on a POST. A token is issued anyway: the verifier does not check powers, the API does, on each operation. Check the powers before starting, with `checkCredentialPowers` (see below): this project refuses to start if `ProductOffering` `Create`/`Update` are missing.

## The `domeAuth` module

Single file, no dependencies (Node >= 18: `crypto`, `fetch`), no access to `process.env`: the caller passes the configuration. Copy [`src/lib/domeAuth.js`](../src/lib/domeAuth.js) into another project as is.

### `createDomeAuth(options)`

| Option | Required | Description |
|---|---|---|
| `verifierUrl` | yes | Verifier issuer URL (see [Environments](#environments)) |
| `credential` | yes | LEARCredentialMachine JWT |
| `privateKey` | yes | P-256 private key: hex (64 chars, optional `0x`), PEM (also on one line with `\n`), or EC JWK (object or JSON string) |
| `logger` | no | Object with `info` or `log` (default `console`); `null` to silence |
| `refreshMarginSeconds` | no | Renew the token this long before expiry (default `60`) |
| `timeoutMs` | no | Verifier request timeout (default `20000`) |
| `fetch` | no | Custom fetch implementation (default: global `fetch`) |

It checks the configuration immediately and throws if the key does not belong to the credential or the credential is outside its validity period. It returns:

| Function | Description |
|---|---|
| `getToken()` | Valid access token, from memory or renewed. Concurrent callers share a single verifier request. |
| `getAuthHeaders()` | `{ Authorization: "Bearer <token>" }` |
| `invalidate()` | Drops the cached token: call it after a `401`, then retry once |
| `info` | Credential details (see below) |

### `inspectMachineCredential({ credential, privateKey })`

Offline (no network): decodes the credential and checks the key. Returns `{ did, types, issuer, mandator, mandatorName, power, notBefore, expiresAt, keyMatches }`. Use it for startup checks and expiry warnings; it does not throw on expiry or key mismatch, so all problems can be reported at once.

### `checkCredentialPowers({ credential | power, required })`

Offline: checks that the credential grants the `required` powers, a list of `{ domain?, function, action }` (default `PRODUCT_CATALOG_POWERS` = `ProductOffering` with `Create`, `Update`). Pass the credential JWT or the `power` array returned by `inspectMachineCredential`. Returns `{ ok, missing }`, where `missing` lists only the actions not granted. Accepts both `function`/`action` and the older `tmf_function`/`tmf_action` fields; an action `*` grants everything for that function.

```js
const { ok, missing } = checkCredentialPowers({ credential });
if (!ok) throw new Error(`missing powers: ${JSON.stringify(missing)}`);
```

### Errors

All errors are `DomeAuthError` with a `code`:

| Code | Meaning | What to do |
|---|---|---|
| `INVALID_CONFIG` | Missing option | Fix the configuration |
| `INVALID_CREDENTIAL` | Not a JWT, not a LEARCredentialMachine, subject not a P-256 `did:key` | Check the credential value |
| `INVALID_KEY` | Private key unreadable or not P-256 | Check the key format |
| `KEY_MISMATCH` | The key does not belong to the credential's `did:key` | Wrong key (or wrong credential) |
| `CREDENTIAL_NOT_YET_VALID` / `CREDENTIAL_EXPIRED` | Outside the validity period | Ask the issuer for a new credential |
| `VERIFIER_UNREACHABLE` | Network error or timeout | Check connectivity / `verifierUrl` |
| `VERIFIER_REJECTED` | Verifier answered with an error; `status` and `body` attached | See `body`; often wrong `aud`/URL, untrusted issuer, revoked credential |
| `INVALID_TOKEN_RESPONSE` | 2xx without `access_token` | Check `verifierUrl` points to the verifier |

The module never logs tokens, the credential or the key.

## Usage in this project

- Configuration (`.env`): `DOME_VERIFIER_URL`, `DOME_LEAR_CREDENTIAL_MACHINE_TOKEN`, `DOME_LEAR_CREDENTIAL_MACHINE_PRIVATE_KEY`.
- [`src/env.js`](../src/env.js) validates them at startup with `inspectMachineCredential` and `checkCredentialPowers` (errors: key mismatch, missing `ProductOffering` `Create`/`Update` powers, expired; warning: expiry within 30 days). With errors the service does not start.
- [`src/services/domeMarketApi.js`](../src/services/domeMarketApi.js) creates the authenticator on first use and wraps every call: Bearer header, and on `401` `invalidate()` + one retry.

## Operations and security

- **Protect the private key**: anyone holding the credential and the key can write to DOME on behalf of the organization. Keep `.env` out of git and readable only by the service user (`chmod 600 .env`); on servers prefer a secrets store.
- **Renewal**: the credential lasts about one year (check `expiresAt`). Ask the issuer for a new one in advance and replace it in the configuration; the key may stay the same if the new credential is issued for the same `did:key`.
- **Compromise**: if the key leaks, ask the issuer to revoke the credential and issue a new one for a new key pair.
- The mandatee in the credential names a domain and an IP address of the machine. DOME does not appear to enforce the caller's IP today, but it may: prefer running integrations from that host.

## Troubleshooting

| Symptom | Cause |
|---|---|
| `401 It has not been possible to obtain your user info` from the API | Credential sent directly as Bearer, or expired/foreign access token |
| `KEY_MISMATCH` at startup | The configured key is another key (e.g. the `did:key` string itself, or the key of another machine) |
| `VERIFIER_REJECTED` with `400` | Malformed assertion: check `aud` (= issuer from the well-known metadata), `vp_token` base64url, clock skew |
| `403` from the API with a valid token | The credential's `power` does not allow the operation (see [Permissions](#permissions)) |
