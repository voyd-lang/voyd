# Storage and authentication for Voyd applications

Use [`std::storage`](../../packages/std/README.md#typed-storage) for application data and [`pkg::auth`](../../packages/auth/API.md) for sign-in and sessions. Both work independently of VX. A social application can use the same interfaces to save a draft in one tab, claim a handle, publish posts and revoke a lost device.

## Ownership

| Owner | Public responsibility |
| --- | --- |
| `std::storage` | Typed keys, collections, codecs, ordered scans, conditional writes and atomic batches |
| `pkg::auth` | Platform-neutral client operations, public session state and sign-in progress |
| `pkg::auth::mfa` | Factor enrollment, challenges, recovery and factor management |
| `pkg::auth::server` | Trusted request identity, account lifecycle, sign-in policy and session revocation |
| `pkg::auth::web` | Install HTTP endpoints, handle redirects and guard routes |
| `pkg::web` | Request-scoped services, cookies, headers, redirects and typed HTTP responses |
| SDK, CLI and native hosts | Bind providers to capabilities, restrict resources, manage secrets and close resources |
| VX | Start the client, deliver messages in order, subscribe to changes and dispose subscriptions |
| Application | Profiles, handles, posts, relationships, moderation, onboarding and permissions on individual resources |

```mermaid
flowchart TB
  UI["VX or another client"] --> Keys["std::storage"]
  Keys --> Local["IndexedDB, sessionStorage or memory"]
  UI --> Auth["pkg::auth"]
  Auth --> Transport["Browser cookies or native credential adapter"]
  Transport --> Routes["pkg::auth::web routes"]
  UI --> App["Application routes"]
  App --> Guard["Request identity and route guards"]
  Guard --> Core["pkg::auth::server"]
  Routes --> Core
  Core --> Providers["Local credentials, mail, OIDC and authenticators"]
  Core --> Private["Private auth records"]
  App --> Public["Application collections"]
  Private --> Accounts["Private auth LMDB environment"]
  Public --> AppDB["Application database"]
```

The browser and server can use the same collection API against independent databases. Synchronization is an application protocol. A local cache cannot establish identity or authorize a server operation. The host grants access to named resources. Creating a typed key or collection performs no I/O and grants no access.

## Storage

| Intended lifetime | Voyd API | Browser | Node and Wasmtime |
| --- | --- | --- | --- |
| Small durable values | `persistent<T>` | IndexedDB or explicit localStorage | LMDB or provider memory |
| Small temporary values | `temporary<T>` | sessionStorage in the page | Provider memory shared by its callers |
| Indexed records | `collection<T>` | IndexedDB | LMDB or provider memory |
| Login session | `auth::current()` | HttpOnly cookie | Native client credential store or server-side request identity |

In a worker, sessionStorage is unavailable. In a server, temporary storage on a shared provider is visible to **all** requests using that provider. Reserve it for data with that scope. Partition private application records by the verified user ID and check ownership on every read and write.

Keys use typed JSON. Collection values use MessagePack by default. Both operate on the same [DTO representation](data-interop.md#wire-values), including custom DTOs. Specify `storage::json<T>()` or supply a `Codec<T>` when the on-disk format needs to differ. A migration reader can decode both versions and conditionally rewrite the old value using its revision. A decode error leaves the record intact.

### Ordering and consistency

Use sortable strings for keys, with fixed-width numbers when lexical order must match numeric order. A posts-by-author index could use `user_id/date/post_id`. Scan that author's prefix in reverse order for a timeline. Cursors resume after the last key in UTF-8 byte order. Supply the same namespace, collection, prefix, bounds and direction. A cursor is a position, never proof of authorization. Recompute the caller's allowed range for each request.

The browser uses asynchronous IndexedDB transactions and bounded cursor reads. Web Storage calls are synchronous. Node runs LMDB operations on a worker and Wasmtime uses blocking workers. The providers accept 1–384 UTF-8 bytes per key, up to 1,000 entries per page and 8 MiB of values per page. A page is a fresh read. Concurrent inserts and removals can affect later pages.

Use a `Batch` for atomic multi-collection changes. For instance, insert a normalized handle into a unique index alongside the profile, or update a post and its author index together. A failed precondition rolls back all writes. No transaction spans application callbacks. See [storage providers](../../packages/sdk/README.md#storage-and-authentication) and [Node LMDB](../../packages/storage-lmdb/README.md). Node and Wasmtime use incompatible application LMDB formats. Allocate distinct directories and transfer records through the collection API when moving between them.

## Authentication

The [HTTP routes and guards](../../packages/auth/API.md#http-routes) use the same [authentication engine](../../native/crates/auth/README.md) on both servers. Wasmtime calls it directly. Node runs the trusted executable over private pipes. Configure one service for the listener with its own private LMDB directory, stable secret, public origin, registration policy, MFA policy and identity providers. Exclude both the directory and configuration from guest filesystem grants.

- **Local signup** starts an email challenge. The initiating client submits the challenge ID, delivered code and chosen password. The service verifies the proof and claims the identity transactionally. A configured mailer is required for delivery.
- **OIDC signup** starts an authorization code flow with PKCE. The server checks the callback binding and validates the provider token. A new issuer and subject pair goes through registration policy. A returning pair resolves the existing account. Linking requires explicit verification. An email match alone never links an account. See [OIDC validation](https://openid.net/specs/openid-connect-core-1_0.html#IDTokenValidation) and [OAuth security guidance](https://www.rfc-editor.org/rfc/rfc9700.html).
- **MFA** applies to both flows. Registration defaults to closed on the Voyd routes. MFA defaults to required and the service and routes must agree. Follow `VerifyFactor` or `EnrollFactor` until `SignedIn`. Only configured issuer evidence can satisfy provider-based MFA. Recovery codes are single-use and lead to replacement enrollment. Follow the [factor and recovery API](../../packages/auth/API.md#mfa).
- **Sensitive changes** use a fixed action and a fresh proof. On a step-up challenge, verify the permitted method and let the user explicitly retry. Password reset and factor changes can invalidate other sessions. Keep the client synchronized using the [browser and VX lifecycle](../../packages/auth/README.md#browser-client) or the [native client](../../native/crates/auth-client/README.md).

The host derives identity from the current request. A public `Session` exposes the stable user ID and expiration. The session credential stays with the transport. The service uses Secure, HttpOnly, SameSite cookies. Unsafe application requests using identity guards need the configured origin and `X-Voyd-CSRF: 1`. Keep the page and API on the same origin behind HTTPS. The [web host](../../packages/web/README.md) stages cookies, headers and redirects on an isolated request, including across suspension. It restricts application metadata to explicitly permitted names. The private auth cookies remain reserved.

### From sign-in to the first post

| Durable record | Unique lookup | Owner |
| --- | --- | --- |
| Account, local credential and verified email | User ID, plus normalized email for local sign-in | Auth service |
| Linked identities | Issuer and subject pair | Auth service |
| Factors, recovery codes, challenges and sessions | Internal IDs or protected lookup values, scoped to an account or pending flow | Auth service |
| Profile and handle index | User ID and normalized handle | Application |
| Posts, author index, follows and blocks | Post ID, ordered author keys and relationship pairs | Application |

The application resolves its own viewer state. A visitor without a session is `Anonymous`. A verified user without a profile is `NeedsProfile`. A returning user with a profile is `Ready`. After a redirect, finish any pending `resume()` challenge before looking up the profile. A failed lookup shows a retryable error. Only a confirmed missing profile starts onboarding.

The profile route obtains the ID from `signed_in`, validates the proposed handle and commits both records atomically. The application can resume after an abandoned signup without replaying identity creation. The posting route accepts post content and derives the author from the principal. The server enforces profile completion, permissions and visibility for each operation.

## Verification

The [compiled example](../../tests/integration/fixtures/web/auth.voyd) and [cross-host assertions](../../scripts/native/auth.mjs) run in `npm run test:native`. They exercise account creation and session revocation, isolation between callers, CSRF checks, factor setup and paged access to protected LMDB records. The Rust service suite uses a signed test issuer and software authenticator. Validate deployment-specific mail delivery, OIDC registration, HTTPS, platform credentials and hardware authenticators in the target environment.
