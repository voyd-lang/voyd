# Authentication in Voyd

`pkg::auth` exposes account operations through three capabilities. Bind `AuthClient` to a [browser](./README.md#browser-client) or native client. In an HTTP handler, `RequestIdentity` resolves the current principal and checks recent verification. `AuthService` runs account operations using the current request and the server's private store. Neither the client nor application routes need access to credential tables.

## Sign-in

Client functions return `Result<T, AuthError>`. A successful call can still require another step. Import the union types you match on along with the module.

```voyd
use pkg::auth
use pkg::auth::{ AuthClient, AuthError, SignIn }

pub fn login(email: String, password: String): AuthClient -> Result<SignIn, AuthError>
  auth::sign_in(identifier: email, password: password)

pub fn next_screen(step: SignIn) -> String
  match step
    SignedIn: "profile"
    VerifyEmail: "email-code"
    EnrollFactor: "set-up-factor"
    VerifyFactor: "verify-factor"
    Redirecting: "leaving"
```

Only `SignedIn { session }` establishes a new session. A `Session` contains a stable `user_id` and an `expires_at_ms` timestamp. Keep credentials, setup URIs, redirect locations and recovery codes out of application storage, logs and hydration data.

| Call in `pkg::auth` | Success value | Next step |
| --- | --- | --- |
| `current()` | `Optional<Session>` | `None` means signed out. Preserve errors so the caller can retry a failed lookup. |
| `begin_sign_up(email:)` | `PendingSignUp` | Optionally supply `invitation:`. Retain the challenge's `id` and `expires_at_ms`. Ask for the code delivered by email. |
| `complete_sign_up(challenge_id:, code:, password:)` | `SignIn` | Use the pending ID on the same client. The service verifies the code before creating a local account. |
| `sign_in(identifier:, password:)` | `SignIn` | Use an email address or a configured identifier resolver. |
| `verify_email(challenge_id:, code:)` | `SignIn` | Answer `VerifyEmail { challenge_id }`. MFA can still follow. |
| `sign_in_with(provider:)` | `SignIn` | Start OIDC. Optionally supply `invitation:`. Registration policy also applies to a new issuer and subject pair. |
| `resume()` | `Optional<SignIn>` | Collect a pending OIDC result once. `None` means there is no result to collect. |
| `sign_in_with_passkey()` | `SignIn` | Ask the platform authenticator for proof. |
| `reauthenticate()` | `SignIn` | Ask the host for proof, or pass `password:` or `provider:` explicitly. |
| `link_provider(provider:)` | `SignIn` | Verify the provider identity while signed in. Matching email addresses never link accounts automatically. |
| `unlink_provider(provider:)` | `Unit` | Keep another sign-in method available. |
| `request_password_reset(email:)` | `Unit` | Ask for the reset code without disclosing account existence. |
| `reset_password(code:, password:)` | `Unit` | Supply the complete emailed code on the initiating client, then sign in again. |
| `change_password(current:, new_password:)` | `Unit` | Supply the current password. A successful change revokes sessions. |
| `sessions()` | `Array<DeviceSession>` | Each entry has a public `id`, `label`, `last_active_ms` and `current` flag. |
| `revoke_session(id)`, `sign_out()`, `sign_out_all()` | `Unit` | Revoke an owned device session, this session or every session for this account. |

In a browser, `Redirecting { location }` means the host has started navigation. Call `resume()` on return before resolving the viewer. The native client can complete authorization, callback and resumption in one call via its `UserAgent`. The noninteractive native client returns `Unsupported` for interactions that require a user interface. Both clients need platform support for passkeys and a host callback for the no-argument form of `reauthenticate()`.

## MFA

`VerifyFactor { challenge }` and `EnrollFactor { challenge }` carry an ID, permitted `methods` and expiration time in milliseconds. Offer only the listed methods. A pending challenge gives no application access. Complete it on the initiating client.

| Call in `pkg::auth::mfa` | Success value | Use |
| --- | --- | --- |
| `begin_totp()` | `TotpSetup` | Display `uri` locally so the user can set up an authenticator. |
| `confirm_totp(setup_id:, code:)` | `Enrollment` | Pass the setup's `setup_id` and the first authenticator code. Keep codes as strings to preserve leading zeros. |
| `enroll_passkey(label:)` | `Enrollment` | Register a platform credential. |
| `verify_totp(challenge_id:, code:)`, `verify_passkey(challenge_id:)` | `SignIn` | Use `challenge.id` to finish sign-in or verify a particular action. |
| `use_recovery_code(challenge_id:, code:)` | `SignIn` | Consume a single-use recovery code and follow the replacement enrollment flow. |
| `factors()` | `Array<Factor>` | Each factor has an `id`, `kind`, `label` and `created_at_ms`. |
| `regenerate_recovery_codes()` | `Array<String>` | Replace the previous set and show the new codes once. |
| `remove_factor(id)` | `Unit` | Remove a factor subject to verification and the minimum factor policy. |

After enrollment, show any `recovery_codes` once and continue with `next`. An `AuthError::StepUpRequired { challenge }` asks for proof for a specific action. Complete the challenge and ask the user to retry that action explicitly. Recovery codes cannot approve a sensitive action.

## HTTP routes

```voyd
use pkg::auth
use pkg::web::all

pub fn main(): HttpServer -> void
  serve(port: 3000) do:
    auth::web::routes(
      prefix: "/auth",
      registration: auth::Registration::Open {},
      mfa: auth::MfaPolicy::Required {}
    )

    get("/me") do:
      auth::web::signed_in do(actor):
        json({ user_id: actor.user_id() })

    post("/export") do:
      auth::web::require_recent_mfa(action: "export_data") do(actor):
        json({ authorized_user: actor.user_id() })
```

Calling `routes()` with no arguments selects `/auth`, `Closed` registration and `Required` MFA. Use `Open`, `InviteOnly` or `Closed` for registration. The stricter of the route and host registration settings applies. **The MFA settings must match.** Both default to required. To allow optional enrollment, set `mfa: auth::MfaPolicy::Optional {}` on the route and `"mfa": "optional"` in the host configuration. Match the route prefix to both the host configuration and client base path.

Choose a fixed action name for each protected operation. The service reserves names beginning with `auth.`. For unsafe methods on application routes, send the same-origin credentials and `X-Voyd-CSRF: 1` header expected by the host. Every `require_recent_mfa` request also needs the configured Origin and CSRF header. Use a POST endpoint for browser step-up, including sensitive reads. Guard callbacks run only after verification. Use `actor.user_id()` to enforce ownership and application-specific permissions.

Missing sessions return HTTP 401. Forbidden requests return 403. A 403 with a JSON `StepUpRequired` error contains a challenge, while an ordinary denial has none. An unavailable identity service returns 503. To customize these responses, use `auth::server::current_user()` for `Result<Optional<Principal>, AuthFailure>` and `auth::server::recent_mfa(action:)` for `Result<Principal, AuthError>`.

## Custom server handlers

The built-in routes handle serialization, passkey ceremonies and OIDC callbacks. To implement a custom endpoint, run one typed operation inside `auth::server::handle`. The bundled host permits one `AuthService` operation per request. The callback uses the current request and the policy supplied in server code.

```voyd
use pkg::auth
use pkg::auth::{ AuthError, AuthService, SignIn }

pub fn login(email: String, password: String): AuthService -> Result<SignIn, AuthError>
  auth::server::handle(
    registration: auth::Registration::Closed {},
    mfa: auth::MfaPolicy::Required {}
  ) do:
    auth::sign_in(identifier: email, password: password)
```

The bundled service checks the request method and path. Mount this handler at `POST /auth/sign_in` when using the default prefix. Each action uses its function name under that prefix, except for `POST /auth/signup`, `POST /auth/signup/complete` and `GET /auth/oidc/:provider/callback`. Passkey adapters start a ceremony at `POST /auth/passkey_start` before submitting the platform result. The built-in POST endpoints use JSON envelopes with a string `payload` for encoded arguments and a string `result` for the encoded Voyd result. Session cookies and callback redirects are applied by the host.
