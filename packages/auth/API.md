# Authentication API

Use `pkg::auth` from an installed `@voyd-lang/auth` package. The Node SDK resolves installed packages for file entries. For a closed virtual source tree, supply the package sources or an explicit package directory. Build and deploy the same Wasm artifact on the Node and Wasmtime hosts.

## Passwords and tokens

- `password::hash(secret)` returns a versioned Argon2id PHC string. `password::verify(candidate, encoded)` returns a Boolean inside a result. The default uses 19 MiB, two passes, parallelism one, a fresh 16-byte salt and a 32-byte output. [OWASP password storage guidance](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html)
- `password::needs_rehash(encoded)` signals a lower work factor. Upgrade after verification with a conditional write against the revision you verified. Both adapters accept canonical Argon2id v19 strings with 8–64 MiB, one to four iterations and lanes, 16–32-byte salts and a 32-byte output. Other encodings return `InvalidRecord`. The input limit is 65,536 UTF-8 bytes. No normalization or account policy is applied.
- `password::check(candidate, optional_row, (row) => row.value.password_hash)` returns the original row on success. A missing row or optional hash still performs the default derivation. Return an indistinguishable public rejection for failed credentials. Distinguish a provider outage internally.
- `token::generate()` returns 32 secure random bytes as unpadded base64url. `token::lookup(secret, purpose: "invite")` returns a domain-separated SHA-256 digest. `token::issue(purpose: "invite")` returns both. Persist only the key and deliver the credential privately. Never use this for a short code.

## Sessions

`session::issue(subject, ttl: duration)` returns a private credential, a digest in `key` and a `session::Record<T>` containing the subject and timestamps in milliseconds. `session::validate(record)` accepts only a live interval. Enforce uniqueness at insertion and revoke by deleting the digest. For switching accounts, insert the new record and remove the previous one atomically. The collection helper `session::collection<T>(name)` provides `find`, `rotate` and `revoke`. Use public data fields or supply a custom codec.

`session::credential(name)` offers `check`, `lookup`, `send` and `clear`. Call `check` before mutating persistence and `send` after commit. Prefer a `__Host-` name. A bare name lacks the browser's protection against sibling domains setting a parent-domain cookie with that name. `session::bearer().lookup()` reads a single Authorization field and returns an optional digest. Its `send(issued)` returns the raw bearer secret. The application must deliver it only once, in a private response, and discard the issued value. Keep it out of URL parameters and logs. Grant `authorization` for the header. See [web permissions](../web/README.md#credential-permissions).

`session::cookie<Subject>(ttl: duration)` uses the `sessions` collection and `__Host-session` cookie. To override both, use `session::cookie(name: "__Host-journal", ttl: duration, store: session::collection<Subject>("logins"))`. The host must grant those names. The collection uses the installed standard storage handlers.

Call `pkg::web::check_write()?` before a browser mutation, including login. `start` rotates the current session, `current` returns an optional subject, `require` returns a live session and `end` revokes and clears. A missing, expired or revoked session is absent. A failed provider returns an error. A lost response can leave an unused session after a successful write. Clean up expired rows. Use the session's `check(~batch)` before committing a sensitive operation alongside any member, factor or access checks. Clock checks occur before commit. Use a stronger database-side deadline if your application needs expiry enforced at the instant of commit.

To combine login and proof consumption, pass a staged batch to `sessions.start(subject, changes: batch)?` or `store.rotate(previous, next, changes: batch)?`. The helper **commits** that batch along with the new session. Do not commit it again. Use `active.revoke(~batch)?` to check and remove an observed record in the same transaction. After commit, clear the old cookie when it is not being replaced.

The [HTTP fixture](../../tests/integration/fixtures/auth/http.voyd) demonstrates both second-factor login and step-up for a sensitive operation. A password step issues only a short-lived ticket with its own cookie, subject and collection. A successful TOTP step checks the member and factor revisions, consumes the ticket, updates the factor and starts the session atomically. A separate API key repository demonstrates issuing and revoking bearer credentials without accepting a session cookie as bearer authorization.

Logout revokes the presented session. A separate password request with valid credentials can still start a fresh session. If logout must also cancel concurrent password checks, bind them to a browser-specific record before verification, change its revision on logout, and include the original revision in the admission batch. Cancel any pending passkey and OIDC ceremonies explicitly.

## Proofs and limits

- `let codes = challenge::service<T>()` defaults to five attempts, five minutes and the `challenges` collection. Configure `ttl:`, `attempts:` or `store:` once on the service. Supply a typed `storage::Collection<challenge::Record<T>>` for a custom store. A specific call can override the lifetime and attempt count.
- `codes.start(subject, purpose: purpose, device: device)` returns a ticket and a six-digit code. Return the ticket to the initiating client and send the code through an independent channel. Bind `device` to a server-verified session or browser binding, never a caller-selected field. Use `consume(ticket, code, purpose: purpose, device: device)` once. For a reset, call `verify`, stage `proof.redeem(~batch)?` alongside replacing the password, check the original account revision and commit before reporting success. Cancel with `cancel`. A failed or interrupted attempt may spend one slot. A new code needs a new challenge.
- `totp::begin(issuer: issuer, label: label, binding: binding, ttl: ttl)` returns a one-time provisioning URI and a sealed pending record. Bind it to the authorized subject and persist it with `totp::pending_codec()`. Call `totp::confirm(pending, code, binding: binding)`, check live authorization and atomically remove the pending revision and insert the factor with `totp::codec()`. `totp::verify(factor, code)` returns a replacement factor. Commit it against the observed revision with the protected change. Six-digit SHA-1 codes use 30-second steps with one step of skew in either direction. The first proof is consumed too. [RFC 6238](https://www.rfc-editor.org/rfc/rfc6238.html#section-5.2)
- `recovery::collection(name).replace(owner, count: n)` inserts the initial set and returns raw recovery codes. Supply the revision from `load` when replacing a prior set. Use `consume(owner, candidate)` or `redeem(~batch, owner, candidate)` for one-time use. Use `generate`, `verify` and `stage` for custom transactions. Only one mutation per set is allowed in a batch. To consume multiple codes together, call `verify` on the previous returned record for each code, then stage the result once with the original revision.
- Apply [web rate limits](../web/README.md#rate-limits) before expensive checks and throttle challenge issuance separately. Each issued challenge also enforces its own attempt budget.

## Passkeys

Configure `relyingParties` as an array of named exact origins, for example `[{"name":"journal","origin":"https://journal.example"}]` in the adapter file. The RP ID is the hostname. Use `--request-grant auth.passkey`, `auth.token`, `time.clock` and collection read/write grants. Grant the same origin in the web policy and include `__Host-journal-passkey` in `credentialCookies` in addition to any session cookie. The web host requires a protected write for each step.

```voyd
use pkg::auth::passkey

let keys = passkey::collection<String>(relying_party: "journal")
```

Grant the `registered_keys` and `pending_assertions` collections or pass their names as `credentials:` and `pending:`. The optional `cookie:` label overrides the name derived from the relying party.

Generate a stable public handle per member and RP with `passkey::user_handle()`. Never use a secret or personally identifying information. From a live authorized session call `keys.begin_enrollment(id, handle: handle, label: label, display_name: display, binding: active.key)`. Give the options to `passkey::create` in the browser. On return, revalidate the session. Stage `keys.enroll(~batch, proof, binding: active.key)?` with `active.check(~batch)?` and the member revision, then commit. Unique insertion prevents silently reassigning an enrolled key. Use `load(id)` to check ownership before `revoke(~batch, id, revision: revision)`.

For discoverable sign-in return `keys.begin()` to the client. Send the result of `passkey::get(options)` back to the application. For a standalone assertion `keys.finish(proof)` verifies and updates the credential. To create a session, use `let id = keys.verify(~batch, proof)?`, check the current member and stage its revision check, then call `sessions.start(subject, changes: batch)?`. A concurrent credential revocation conflicts with admission. For a second factor use a non-empty, action-specific binding on both steps and stage `keys.verify(~batch, proof, binding: binding)` alongside the operation. Check the returned subject before commit. Both enrollment and authentication require user verification. Ceremonies last two minutes and are consumed even on a failed proof. The browser grant is `browserAuthenticator()` from `@voyd-lang/sdk/auth/browser`. It requires the secure top-level page, WebAuthn JSON parsing APIs and a discoverable authenticator. It does no networking.

For logout, call `keys.cancel()?` before `sessions.end()`. A new ceremony in that browser or explicit cancellation invalidates both pending and verified attempts up to the transaction that consumes them. The helper spends the challenge before verification and leaves an empty marker until commit. Purge expired pending records and markers left by failures or disconnects.

Both verifiers accept only `none` attestation with an empty attestation statement. Both check the credential type, algorithm and key material before storing it. No manufacturer or device trust is asserted. The browser and verifier must support the selected algorithm. The native adapter offers ES384, RS256 and ES256. Node uses the algorithms offered by its installed SimpleWebAuthn and WebCrypto versions. The browser permits discoverable assertions without extensions. Registration accepts the credential property request and user verification protection settings emitted by the server adapters. Operations that write authenticator data or change the RP ID require a different, explicitly reviewed integration.

The server capability `platform::Passkeys` can also verify caller-supplied records. Keep state on the server, terminate each challenge once and use conditional updates for credential state. The serialized protocol material carries a format marker and is specific to the verifier library. Keep a deployment on one verifier implementation or provide a reviewed migration before switching. [WebAuthn verification](https://www.w3.org/TR/webauthn-3/#sctn-verifying-assertion)

## OpenID Connect

Use a confidential authorization-code client with a distinct registered callback per provider. The host pins all endpoints and the public application origin. Set `--request-grant auth.oidc`, `auth.token`, `time.clock` and your collection grants. OIDC grants are available only directly on HTTP requests. In the web policy, include `"origin": "https://journal.example"` and `"navigationCookies": ["__Host-company-oidc"]`. Grant `redirects` for your local success redirect and a separate session cookie in `credentialCookies` if needed. The navigation cookie name uses the configured provider name between `__Host-` and `-oidc`.

In the private adapter file supply a random `key` as described below and a `providers` array. Replace each placeholder with a value registered with the issuer. Never grant guest filesystem access to this file.

```json
{
  "key": "<32 random bytes in unpadded base64url>",
  "providers": [{
    "name": "company",
    "issuer": "https://login.example",
    "clientId": "journal",
    "clientSecret": "<client secret>",
    "authorizationUrl": "https://login.example/authorize",
    "tokenUrl": "https://login.example/token",
    "jwksUrl": "https://login.example/keys",
    "redirectUri": "https://journal.example/login/company/return"
  }]
}
```

```voyd
use pkg::auth::oidc
use std::storage

let company = oidc::provider("company")
let directory = storage::collection<String>("company_members")
```

The provider stores pending flows in `pending_sso`. Grant that collection or pass `store: storage::collection<oidc::Flow>("my_flows", codec: oidc::flow_codec())` to `oidc::provider`. Use the same store throughout the flow.

On a GET, return the successful response from `company.begin(callback: "/login/company/return")` unchanged. The callback GET takes `req: { query: oidc::Callback }`. For identity verification alone, `let identity = company.finish(req.query)?` consumes the flow. Its cancellation window ends when that transaction commits. For sign-in use `let proof = company.verify(req.query)?` and `let identity = proof.identity`. Fetch the mapping with `directory.get_versioned(identity.key())?`. Stage `proof.redeem(~batch)?` and revision checks on the mapping and member. Call `sessions.start(subject, changes: batch)?` once. Logout, unlinking and membership changes can prevent admission until that commit.

Use `identity.key()` for the directory lookup. The key is unpadded base64url of SHA-256 over the UTF-8 bytes of `voyd.auth.identity.v2`, a zero byte, the exact verified issuer, a zero byte and the subject. Use only the verified issuer and subject when linking, with fresh proof of the existing account. Never link by an email claim. Apply membership, authorization and any issuer-specific MFA requirements to the verified identity. `auth_time_ms`, optional `acr` and the `amr` array are evidence, with no built-in definition of MFA. The [callback fixture](../../tests/integration/fixtures/auth/oidc.voyd) demonstrates prelinked accounts. Its directory setup route is strictly test-only.

A flow lasts five minutes. The adapter seals state, nonce and the PKCE verifier and binds the callback to a Secure, HttpOnly, SameSite=Lax cookie. Starting another flow in that browser for the same provider invalidates the earlier one. Duplicate, empty or malformed cookie fields deny navigation and cancellation. Clean absence permits idempotent logout. The helper spends the verifier before the network exchange. On a protected logout call `company.cancel()?` for each configured provider before `sessions.end()` to cancel pending or in-flight sign-in. If verification succeeds but admission is denied, the pending marker contains no verifier and must be cleaned up on expiry. A cancelled caller or a failed exchange must start again. Purge expired flow records, including spent markers left by disconnects. If policy changes while a request is in flight, recheck the current policy and any account revisions before admission.

The supported profile uses HTTPS, query response mode, `openid` scope, S256 PKCE, `client_secret_basic`, RS256 and one audience. The provider must honor `max_age=300` and supply a recent `auth_time`. RSA signing keys must be at least 2048 bits and permit verification when `key_ops` is present. See [RFC 7518 §3.3](https://www.rfc-editor.org/rfc/rfc7518.html#section-3.3) and [RFC 7517 §4.3](https://www.rfc-editor.org/rfc/rfc7517.html#section-4.3). No endpoint discovery, redirect following or arbitrary network access is granted. Provider URLs cannot include credentials, query strings or fragments. Use the exact callback route, with no trailing slash except at the root. A private issuer may specify its own PEM trust root as `caPem`. HTTP localhost is allowed only for the application callback in development. See [OpenID Connect Core](https://openid.net/specs/openid-connect-core-1_0.html#IDTokenValidation) and [OAuth security guidance](https://www.rfc-editor.org/rfc/rfc9700.html#section-2.1.1).

## Host access

Select only needed grants. A configuration file alone grants nothing.

| CLI grant | Operation |
| --- | --- |
| `auth.password` | Hash, verify and check for upgrade. Individual suffixes are `.hash`, `.verify` and `.needs_rehash`. |
| `auth.random`, `auth.lookup`, `auth.token` | Generate, digest or both |
| `auth.oidc` | Request-local bound authorization code flow and verified identity |
| `auth.passkey` | Discoverable WebAuthn registration and verification |
| `auth.codes`, `auth.totp` | Keyed codes and sealed authenticator credentials |
| `time.clock` | Wall and monotonic clocks |
| `storage.collection` | Selected rows in the application store |

For keyed operations pass `--auth-adapters /private/adapters.json` with a `key` field holding exactly 32 random bytes encoded as unpadded base64url. Keep it outside application files and filesystem grants. Store the key separately from backups of encrypted data and retain it through restores. Changing the root key invalidates outstanding verifiers and sealed credentials. Use separate keys for separate deployments. The CLI links the optional native adapters when selected. For Node embedding import `passwordGrant`, `tokenGrants`, `codeGrant`, `totpGrant` and `passkeyGrant` from `@voyd-lang/sdk/auth`. Pass `oidcGrants(key, providers)` from the same entry point as the SDK's `requestGrants` callback. Each adapter is independent.

## Errors

`auth::Error` distinguishes `Rejected`, `Forbidden`, `RateLimited`, `Unavailable`, `Cancelled`, `InvalidInput`, `InvalidRecord`, `Expired` and `Replayed`. Collection helpers also return `storage::StorageError`. Treat a revision conflict as a requirement to re-read and authorize again. Never automatically replay a failed sensitive operation. A missing grant is a host policy error. Keep diagnostics and authentication material private.

## Migration

| Previous API | Replacement |
| --- | --- |
| `pkg::auth::web` cookie, credential and bearer helpers | Import `pkg::auth::session` and call the same helpers there. |
| `auth::web::check_write()` | `pkg::web::check_write()` returns `WebError`. Handle `WebError::Denied` as 403 or map it to your existing error type. |
| `pkg::auth::rate_limit` | Import `pkg::web::rate_limit`. Match `rate_limit::Error::RateLimited` for HTTP 429. Stored windows retain their format. |

Handle both rate-limit errors when a route uses both packages. Auth adapters and challenge attempt budgets can still return `auth::Error::RateLimited`.

Keep existing cookie and collection names when migrating. The positional session store and per-call OIDC flow collection still work.

The old executable, `--auth` policy, client dispatcher and predefined HTTP routes have been removed. The v1 operation IDs and signatures remain reserved for existing embedders. Old programs need their old host implementation until recompiled. Configure grants explicitly and implement routes, registration rules, delivery and account linking in your application. Take a consistent offline backup before moving records. Import only verified account mappings and supported PHC verifiers through a reviewed application migration. Test them against a copy. Revoke legacy sessions and outstanding proofs, arrange re-enrollment for incompatible factor records and keep a rollback copy offline. Never open the legacy private service directory as an application collection database.
