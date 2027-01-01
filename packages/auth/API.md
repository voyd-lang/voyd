# Authentication API

Use `pkg::auth` from an installed `@voyd-lang/auth` package. The Node SDK resolves installed packages for file entries. For a closed virtual source tree, supply the package sources or an explicit package directory. Build and deploy the same Wasm artifact on the Node and Wasmtime hosts.

## Passwords and tokens

- `password::hash(secret)` returns a versioned Argon2id PHC string. `password::verify(candidate, encoded)` returns a Boolean inside a result. The default uses 19 MiB, two passes, parallelism one, a fresh 16-byte salt and a 32-byte output. [OWASP password storage guidance](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html)
- `password::needs_rehash(encoded)` signals a lower work factor. Upgrade after verification with a conditional write against the revision you verified. Both adapters accept canonical Argon2id v19 strings with 8–64 MiB, one to four iterations and lanes, 16–32-byte salts and a 32-byte output. Other encodings return `InvalidRecord`. The input limit is 65,536 UTF-8 bytes. No normalization or account policy is applied.
- `password::check(candidate, optional_row, (row) => row.value.password_hash)` returns the original row on success. A missing row or optional hash still performs the default derivation. Return an indistinguishable public rejection for failed credentials. Distinguish a provider outage internally.
- `token::generate()` returns 32 secure random bytes as unpadded base64url. `token::lookup(secret, purpose: "invite")` returns a domain-separated SHA-256 digest. `token::issue(purpose: "invite")` returns both. Persist only the key and deliver the credential privately. Never use this for a short code.

## Sessions

`session::issue(subject, ttl: duration)` returns a private credential, a digest in `key` and a `session::Record<T>` containing the subject and timestamps in milliseconds. `session::validate(record)` accepts only a live interval. Enforce uniqueness at insertion and revoke by deleting the digest. For switching accounts, insert the new record and remove the previous one atomically. The collection helper `session::collection<T>(name)` provides `find`, `rotate` and `revoke`. Use public data fields or supply a custom codec.

`web::credential(name)` offers `check`, `lookup`, `send` and `clear`. Call `check` before mutating persistence and `send` after commit. `web::bearer().lookup()` reads a single Authorization field and returns an optional digest. Its `send(issued)` returns the raw bearer secret once for deliberate delivery in a private response. Keep it out of URL parameters. Grant `authorization` for the header. See [web permissions](../web/README.md#credential-permissions).

`web::cookie(store, name: "__Host-journal", ttl: duration)` combines these operations. `start` rotates the current session, `current` returns an optional subject, `require` returns a live session and `end` revokes and clears. A missing, expired or revoked session is absent. A failed provider returns an error. A lost response can leave an unused session after a successful write. Clean up expired rows. Use the session's `check(~batch)` before committing a sensitive operation alongside any member, factor or access checks. Clock checks occur before commit. Use a stronger database-side deadline if your application needs expiry enforced at the instant of commit.

## Proofs and limits

- `challenge::collection<T>(name).start(subject, purpose: purpose, device: device, ttl: ttl, attempts: attempts)` returns a ticket and a six-digit code. Return the ticket to the initiating client and send the code through an independent channel. Bind `device` to a server-verified session or browser binding, never a caller-selected field. Use `consume(ticket, code, purpose: purpose, device: device)` once. For a reset, call `verify`, stage `proof.redeem(~batch)?` alongside replacing the password, check the original account revision and commit before reporting success. Cancel with `cancel`. A failed or interrupted attempt may spend one slot. A new code needs a new challenge.
- `totp::begin(issuer: issuer, label: label, binding: binding, ttl: ttl)` returns a one-time provisioning URI and a sealed pending record. Bind it to the authorized subject and persist it with `totp::pending_codec()`. Call `totp::confirm(pending, code, binding: binding)`, check live authorization and atomically remove the pending revision and insert the factor with `totp::codec()`. `totp::verify(factor, code)` returns a replacement factor. Commit it against the observed revision with the protected change. Six-digit SHA-1 codes use 30-second steps with one step of skew in either direction. The first proof is consumed too. [RFC 6238](https://www.rfc-editor.org/rfc/rfc6238.html#section-5.2)
- `recovery::collection(name).replace(owner, count: n)` inserts the initial set and returns raw recovery codes. Supply the revision from `load` when replacing a prior set. Use `consume(owner, candidate)` or `redeem(~batch, owner, candidate)` for one-time use. Use `generate`, `verify` and `stage` for custom transactions.
- `rate_limit::collection(name, limit: n, interval: duration).take(key)?` charges a slot in a fixed window. Apply account and caller limits before expensive checks and throttle challenge issuance separately. A window may burst around its boundary. Bound key creation and clean up old rows. Use a shared transactional store across instances.

## Passkeys

Configure `relyingParties` as an array of named exact origins, for example `[{"name":"journal","origin":"https://journal.example"}]` in the adapter file. The RP ID is the hostname. Use `--request-grant auth.passkey`, `auth.token`, `time.clock` and collection read/write grants. Grant the same origin in the web policy and include `__Host-journal-passkey` in `credentialCookies` in addition to any session cookie. The web host requires a protected write for each step.

```voyd
use pkg::auth::passkey

let keys = passkey::collection<String>(
  relying_party: "journal",
  credentials: "registered_keys",
  pending: "pending_assertions"
)
```

Generate a stable public handle per member and RP with `passkey::user_handle()`. Never use a secret or personally identifying information. From a live authorized session call `keys.begin_enrollment(id, handle: handle, label: label, display_name: display, binding: active.key)`. Give the options to `passkey::create` in the browser. On return, revalidate the session. Stage `keys.enroll(~batch, proof, binding: active.key)?` with `active.check(~batch)?` and the member revision, then commit. Unique insertion prevents silently reassigning an enrolled key. Use `load(id)` to check ownership before `revoke(~batch, id, revision: revision)`.

For discoverable sign-in return `keys.begin()` to the client. Send the result of `passkey::get(options)` back to `keys.finish(proof)`, then apply application admission checks to the resulting subject. For a second factor use a non-empty, action-specific binding on both steps and stage `keys.verify(~batch, proof, binding: binding)` alongside the operation. Check the returned subject before commit. Both enrollment and authentication require user verification. Ceremonies last two minutes and are consumed even on a failed proof. The browser grant is `browserAuthenticator()` from `@voyd-lang/sdk/auth/browser`. It requires the secure top-level page, WebAuthn JSON parsing APIs and a discoverable authenticator. It does no networking.

The server capability `platform::Passkeys` can also verify caller-supplied records. Keep state on the server, terminate each challenge once and use conditional updates for credential state. The serialized protocol material carries a format marker and is specific to the verifier library. Keep a deployment on one verifier implementation or provide a reviewed migration before switching. [WebAuthn verification](https://www.w3.org/TR/webauthn-3/#sctn-verifying-assertion)

## Host access

Select only needed grants. A configuration file alone grants nothing.

| CLI grant | Operation |
| --- | --- |
| `auth.password` | Hash, verify and check for upgrade. Individual suffixes are `.hash`, `.verify` and `.needs_rehash`. |
| `auth.random`, `auth.lookup`, `auth.token` | Generate, digest or both |
| `auth.passkey` | Discoverable WebAuthn registration and verification |
| `auth.codes`, `auth.totp` | Keyed codes and sealed authenticator credentials |
| `time.clock` | Wall and monotonic clocks |
| `storage.collection` | Selected rows in the application store |

For keyed operations pass `--auth-adapters /private/adapters.json` with a `key` field holding exactly 32 random bytes encoded as unpadded base64url. Keep it outside application files and filesystem grants. Store the key separately from backups of encrypted data and retain it through restores. Changing the root key invalidates outstanding verifiers and sealed credentials. Use separate keys for separate deployments. The CLI links the optional native adapters when selected. For Node embedding import `passwordGrant`, `tokenGrants`, `codeGrant` and `totpGrant` from `@voyd-lang/sdk/auth`. Each is independent.

## Errors

`auth::Error` distinguishes `Rejected`, `Forbidden`, `RateLimited`, `Unavailable`, `Cancelled`, `InvalidInput`, `InvalidRecord`, `Expired` and `Replayed`. Collection helpers also return `storage::StorageError`. Treat a revision conflict as a requirement to re-read and authorize again. Never automatically replay a failed sensitive operation. A missing grant is a host policy error. Keep diagnostics and authentication material private.

## Migration

The old executable, `--auth` policy, client dispatcher and predefined HTTP routes have been removed. The v1 operation IDs and signatures remain reserved for existing embedders. Old programs need their old host implementation until recompiled. Configure grants explicitly and implement routes, registration rules, delivery and account linking in your application. Take a consistent offline backup before moving records. Import only verified account mappings and supported PHC verifiers through a reviewed application migration. Test them against a copy. Revoke legacy sessions and outstanding proofs, arrange re-enrollment for incompatible factor records and keep a rollback copy offline. Never open the legacy private service directory as an application collection database.
