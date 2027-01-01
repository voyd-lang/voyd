# Native authentication client

Use `voyd-auth-client` to give a trusted Voyd application access to
`pkg::auth` on a single HTTPS service. The embedding host chooses the service,
local profile and platform UI. Keep the profile stable and unique per application
and local user. Reuse a single client or its clones to serialize account changes.
The CLI does not grant access to OS credentials.

```rust,no_run
use voyd_auth_client::{AuthClient, Endpoint, Method};
use voyd_runtime::Grants;

# #[cfg(any(target_os="linux", target_os="macos", target_os="ios", target_os="windows"))]
fn install(grants: &mut Grants) -> anyhow::Result<Endpoint> {
    let auth = AuthClient::system("https://social.example/auth", "social.desktop.default")?;
    auth.install(grants)?;
    auth.endpoint(Method::POST, "/api/notes")
}
```

Install on the application's grants before running its Wasm module. The grant
`voyd.auth.client.invoke` accepts the same operations as the browser client.
It cannot choose arbitrary destinations or HTTP headers. Never install the
client on a server request or delegate it to an untrusted module.

## Credential storage

`AuthClient::system` stores the session and pending flow together in Apple
Keychain on macOS and iOS, Windows Credential Manager, or the Linux kernel
keyring. Linux credentials can expire with the keyring and do not survive a
reboot. A locked or inaccessible vault fails the operation. For a different
platform or a persistent secure vault on Linux, use
`AuthClient::open(base, profile, vault, agent)` with a `CredentialStore`.
Implement atomic replacement and deletion, and treat all values as secrets.
The client calls this interface on a Tokio blocking worker.

The service URL includes the route prefix (normally `/auth`). Credentials
are scoped to that URL and the host's profile. The HTTP client requires trusted
TLS certificates, disallows redirects and uses no automatic proxy or retry.
Session credentials stay outside guest memory. Enrollment secrets, recovery
codes and passwords are sensitive application data. Avoid logging them or
saving them using ordinary storage.

## Interactive sign-in

Password, TOTP and recovery operations work without platform UI hooks. Pass
`SystemStore` and an implementation of `UserAgent` to `AuthClient::open` to
support interactive authentication. Unimplemented hooks return `Unsupported`.

- For OIDC, `authorize` opens the authorization URL in an external system
  authentication session. Configure the app's claimed HTTPS link for the
  exact callback path supplied by the client. Intercept the provider's return
  before the browser requests that path, then return the URL with its query
  directly to the client. The client sends the callback to the configured
  service with the pending flow, then calls `resume` and returns the resulting
  sign-in state. Keep callback parameters out of logs and guest messages.
- For passkeys, `passkey` receives the ceremony kind, HTTPS origin and WebAuthn
  options in JSON. Use the platform credential manager after validating the
  relying-party association. Return the credential's JSON representation.
  The service checks the configured HTTPS origin. A platform that attests
  only an APK signing hash needs a browser-based ceremony at that origin.
- For an empty `reauthenticate()` request, `reauthenticate` prompts the
  user and returns an object containing a password or provider name.
  Signal dismissal using `InteractionError::Cancelled`.

The client waits for each ceremony to finish before servicing another operation.
UI callbacks must not re-enter the same client.

## Application requests

Create one `Endpoint` for each trusted method and exact same-origin path.
Choose these constants in host code. Expose only the corresponding operation
and validated arguments to the guest. The response contains a status and
optional JSON with a 1 MiB limit. Neither response headers nor cookies are
returned to the guest.

```rust,no_run
use voyd_auth_client::{Endpoint, EndpointReply};

async fn save(notes: &Endpoint, text: &str) -> anyhow::Result<EndpointReply> {
    notes.request(&[], Some(&serde_json::json!({ "text": text }))).await
}
```

Application requests send only the session cookie. A `403 StepUpRequired`
from the server guard also installs a validated challenge binding. The
application should complete verification through `pkg::auth`, then explicitly
retry the original operation. The adapter never replays a write or lets an
application endpoint replace the session.
