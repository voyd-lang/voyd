# Voyd authentication

`pkg::auth` provides local and OpenID Connect sign-in, multifactor authentication and session management. See the [Voyd API](./API.md) for client operations, server routes and request guards.

## Server and native clients

Install `auth::web::routes` and authenticate application requests with `signed_in` or `require_recent_mfa`. Use the verified principal to authorize access to each resource. The [service configuration](https://github.com/voyd-lang/voyd/blob/main/native/crates/auth/README.md) sets the public origin, private database, mail and identity providers. Wasmtime runs the service in process. Node uses the same Rust implementation in a managed child process. The CLI accepts `--auth` on `serve`.

The [native client](https://github.com/voyd-lang/voyd/blob/main/native/crates/auth-client/README.md) binds a trusted application to an HTTPS service. The host supplies the user interface for provider navigation, passkeys and interactive prompts. Applications receive public session state and challenges. The host keeps session credentials in its credential store.

## Browser client

Mount `auth::web::routes` on the server and pass a browser client to your application. Use HTTPS and the same origin for the page and routes. The server manages the HttpOnly session cookie. The grant exposes only the public auth operations and requires no storage access.

```ts
import { browserAuth, stepUpError } from "@voyd-lang/sdk/browser"
import { mountVxProgram } from "@voyd-lang/vx-dom/browser"

const auth = browserAuth({
  basePath: "/auth",
  authorizationOrigins: ["https://accounts.example.com"],
})
const app = mountVxProgram({
  container: document.querySelector("#app")!,
  program: await WebAssembly.compileStreaming(fetch("/app.wasm")),
  services: ["api.read", "api.write"],
  grants: auth.grants,
  invalidations: { auth },
  onUnauthorized: auth.invalidate,
  onForbidden: stepUpError,
})
await app.ready
```

This example reads and updates application data through VX under `/api/`. Omit any API services your program does not use. Calls through `pkg::auth` need only `auth.grants`.

Use `sub::invalidations("auth") do(initial):` in VX to dispatch a refresh message. On the first event, call `auth::resume()` once to collect a pending OIDC callback. Finish any verification or enrollment before loading the viewer. Use `auth::current()` to resolve the active session on later events or when there is no pending step. Keep a failed lookup distinct from a signed-out session.

Switching accounts can end the previous session before the new user finishes MFA. `VerifyFactor` and `EnrollFactor` therefore trigger a refresh. `VerifyEmail` leaves the existing session in place while awaiting proof. Hide the previous viewer's data throughout an account switch, preserve the active challenge and avoid canceling a pending `resume()` during a refresh.

Outside VX, call `auth.subscribe(listener)` and retain the returned unsubscribe function. Perform the initial lookup yourself. Subscribers receive a signal on sign-in, logout, session expiry, window focus, page restoration or a change reported by another tab. The signal carries no session data. After a session rejection from an application endpoint, call `auth.invalidate()` to prompt a fresh lookup. The VX `onUnauthorized` hook above handles HTTP 401 responses from its API services.

Ignore obsolete in-flight reads when switching accounts. On unmount, call `await app.dispose()` and then `auth.dispose()` when the client is no longer shared.

### Provider redirects and verification

- When `auth::web::require_recent_mfa` returns a challenge with HTTP 403, `onForbidden: stepUpError` passes the public challenge to the calling VX API operation. Decode its error string with `json::decode<auth::AuthError>(error)`. Handle `StepUpRequired` by offering the listed TOTP or passkey methods. Other denials remain ordinary errors.
- Match `basePath` to the server route prefix. The default is `/auth`. The client submits same-origin JSON and refuses HTTP redirects on these requests. For OIDC the server supplies a separate HTTPS authorization URL. Use `authorizationOrigins` to restrict navigation to your providers' exact authorization origins. An empty list disables provider navigation.
- Pass a password or configured provider to `auth::reauthenticate`, or supply a `promptReauthentication(signal)` callback to `browserAuth` for the no-argument form. Resolve it with `{ password }`, `{ provider }` or `null` to cancel. Use a masked input and dismiss the form when the signal aborts. After a successful challenge, explicitly retry the intended operation.
- Passkeys use the browser's WebAuthn JSON parsers and credential serialization. Offer another enrolled method when the browser returns `Unsupported`. Keep passwords, setup URIs and recovery codes out of storage, logs and hydration data.
