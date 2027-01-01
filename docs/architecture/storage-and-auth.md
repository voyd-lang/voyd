# Storage and authentication for Voyd applications

Install `@voyd-lang/auth` in the project that owns your Voyd entry. The compiler resolves `pkg::auth` like other installed packages. No authentication service starts with the web server. Your application owns its schema, registration policy, account linking, delivery channels, routes and authorization.

| What you need | Where to start |
| --- | --- |
| Preferences, drafts, records and atomic updates | [Typed storage](../../packages/std/README.md#typed-storage) |
| A password verifier for an existing user table | [Passwords and tokens](../../packages/auth/API.md#passwords-and-tokens) |
| Revocable cookie or bearer credentials | [Sessions](../../packages/auth/API.md#sessions) |
| A database with an existing repository API | [Numeric-ID repository fixture](../../tests/integration/fixtures/auth/repository.voyd) |
| Invitation, password, TOTP, bearer and passkey workflows | [HTTP integration fixture](../../tests/integration/fixtures/auth/http.voyd) |
| A prelinked identity directory | [OpenID Connect](../../packages/auth/API.md#openid-connect) |
| Browser transport, WebAuthn and view refresh | [Compiled client](../../tests/integration/fixtures/auth/client.voyd) and [VX options](../../packages/vx-dom/README.md#invalidation-and-api-requests) |

The fixtures run on loopback with synthetic records. Never expose their setup routes. The rest of this guide shows how to integrate the public APIs into your own application.

## Choose storage independently

For collections, the host provides point reads, ordered scans and atomic commits. Voyd supplies types and codecs. Use `storage::collection<T>("name")` for MessagePack or specify a custom codec. Only public data fields are serialized by the default record codec. Keep authentication records and secrets in server-only collections.

For an editable list, use `scan_versioned`. Keep each entry's original revision until save or delete. Pass it to `set_if_revision` or `remove_if_revision` and handle `Conflict` by reloading and reconciling the edit. A fresh read immediately before saving would allow a stale editor to overwrite a newer value. [Conditional write example](../../packages/std/README.md#conditional-writes-and-ordered-scans)

The [SDK](../../packages/sdk/README.md#storage-and-authentication) provides memory and IndexedDB adapters, plus Web Storage for individual keys. Select only the permissions needed by each invocation. Use [a dedicated LMDB directory](../../packages/storage-lmdb/README.md) for durable local storage. Node and Wasmtime have distinct on-disk formats. Move data using a reviewed logical export and import, and invalidate any state bound to the old revisions. The [CLI provider guide](../../apps/cli/README.md#storage-providers) covers registering a custom package.

## Integrate an application-owned account

Use an immutable, non-recycled account ID. This example invalidates all existing sessions whenever the member record changes. An application can store a separate credential generation to allow unrelated profile changes. The two Voyd blocks below belong in the same server module.

```voyd
use pkg::web::all
use pkg::auth::{ Error, password, session, web as browser }
use std::storage
use std::time::Duration

type Member = { name: String, enabled: bool, password_hash?: String }
type Login = { member_id: String, password: String }
pub obj Viewer { name: String }
pub obj Subject { member_id: String, revision: String }
type Failure = Error | storage::StorageError

let members = storage::collection<Member>("members")
let sessions = browser::cookie(
  session::collection<Subject>("sessions"),
  name: "__Host-journal",
  ttl: Duration::from_secs(43200i64)
)

fn login(input: Login) -> Result<Viewer, Failure>
  browser::check_write()?
  let row = members.get_versioned(input.member_id)?
  let member = password::check(input.password, row, (m) => m.value.password_hash)?
  if not member.value.enabled:
    return Err { error: Error::Rejected {} }
  var checks = storage::Batch()
  checks.check_revision(members, input.member_id, member.revision)?
  let who = Subject { member_id: input.member_id, revision: member.revision }
  sessions.start(who, changes: checks)?
  Ok { value: Viewer { name: member.value.name } }
```

Here `sessions.start` commits the supplied checks and rotates the session in the same transaction, then stages the cookie. A failed write cannot issue the credential. The old cookie is not cleared until rotation succeeds. A lost response can leave a committed session that nobody received. Expire unused records and recheck before retrying an uncertain operation.

```voyd
fn current() -> Result<Optional<Viewer>, Failure>
  match sessions.current()?
    None: Ok { value: None {} }
    Some { value: who }:
      let row = members.get_versioned(who.member_id)?
      let valid = row.filter((m) => m.value.enabled and m.revision == who.revision)
      Ok { value: valid.map((m) => Viewer { name: m.value.name }) }

fn logout() -> Result<Unit, Failure>
  browser::check_write()?
  sessions.end()

fn reply<T>(result: Result<T, Failure>) -> Json<T> | Response
  match result
    Ok { value }: json(value)
    Err { error: Rejected }: text("Authentication required", status: 401)
    Err { error: Forbidden }: text("Forbidden", status: 403)
    Err { error: RateLimited }: text("Try again later", status: 429)
    Err { error: storage::StoreError::Conflict }: text("Conflict", status: 409)
    Err: text("Sign-in unavailable", status: 503)

pub fn main(): HttpServer -> void
  serve(port: 3000) do:
    post("/api/login") do(req: { body: Login }):
      reply(login(req.body))
    get("/api/me") do:
      reply(current())
    post("/api/logout") do(req: { body: Unit }):
      reply(logout())
```

Add your own provisioning path. For invitation-only signup, call `token::issue(purpose: "invite")`, store an expiring invitation under its digest and deliver the secret privately. At acceptance use `token::lookup(invitation, purpose: "invite")`, read the original revision, hash the chosen password and recheck expiry. Stage the invitation revision check, removal and unique member insertion in one batch. A conflict must leave both collections unchanged. Reject a failed invitation without disclosing whether the member already exists.

## Grant the server access

Start with these two files for the password example. Memory is appropriate for tests and loses its contents at shutdown. Replace it with your chosen provider for persistence. Use the exact browser-facing origin in `web.json`.

`storage.json`

```json
{"provider":"memory","namespace":"journal","collections":["members","sessions"]}
```

`web.json`

```json
{"origin":"http://localhost:3000","credentialCookies":["__Host-journal"]}
```

```sh
voyd build src --out app.wasm
voyd serve app.wasm --runtime node --port 3000 --web web.json --storage storage.json \
  --request-grant storage.collection.get --request-grant storage.collection.commit \
  --request-grant time.system_now --request-grant auth.token \
  --request-grant auth.password.verify
```

Use `--runtime native` for Wasmtime. Add `--request-grant auth.password.hash` when provisioning accounts. Extend the collection list for invitations and any optional helpers. HTTPS is required beyond localhost. Use the pinned hostname when opening the site. The development server listens on loopback. In production terminate TLS at a trusted boundary and keep data directories and private configuration outside guest filesystem grants.

In a same-origin client, send JSON writes with `X-Voyd-CSRF: 1`. The browser supplies the Origin and HttpOnly cookie. For VX grant `api.read` and `api.write` at mount and set `api: { cache: "no-store", writeHeaders: { "X-Voyd-CSRF": "1" } }`. Use `ssr::get` and `ssr::post` with application-defined types. Refresh the viewer after a successful mutation. Use a named invalidation source for other tabs. A failed lookup must not be treated as a confirmed sign-out.

## Add only the proofs you need

- **TOTP**. Grant `auth.totp` and a private adapter key. Bind setup to the initiating login and member. Consume the enrollment proof and write the sealed factor atomically. For a protected action check the live session, current member and original factor revisions in the same batch as the updated factor and action. Check `factor.bound_to(id)` before verification.
- **MFA before admission**. Issue a short-lived pending ticket with its own cookie and collection. The ticket has no viewer access. Apply limits before verifying passwords and codes. On success use `pending.revoke(~batch)?` and stage both the member and factor checks before `sessions.start(subject, changes: batch)?`. Clear the spent ticket after commit. The [fixture](../../tests/integration/fixtures/auth/http.voyd) runs this flow in `password_step` and `factor_step`.
- **Verification, reset and recovery**. Use a purpose- and device-bound [challenge](../../packages/auth/API.md#proofs-and-limits) with an expiration and attempt budget. Commit redemption, changes to the credential generation and any protected changes together. Keep delivery and recovery policies in application code.
- **Passkeys**. Grant the server `auth.passkey` for a configured relying party and grant only the browser `browserAuthenticator()`. Require a fresh, authorized login before enrollment or revocation. Stage `keys.verify(~batch, proof)?` with membership checks and session creation. See [passkeys](../../packages/auth/API.md#passkeys).
- **OIDC**. Start a full-page navigation. Allow only the configured callback and the provider-specific binding cookie. Resolve the verified issuer and subject through your own directory. Stage `proof.redeem(~batch)?` and the directory revision check with session creation. Cancel each provider’s pending flow on logout. See [OpenID Connect](../../packages/auth/API.md#openid-connect).

When migrating an existing deployment, follow the [record and host migration notes](../../packages/auth/API.md#migration). Keep the legacy environment available for a controlled export. The new code does not open or convert the old service database.
