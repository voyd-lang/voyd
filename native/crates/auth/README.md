# Authentication service

The native listener calls `voyd_auth::AuthService` in process. The Node listener uses the same Rust service through a private child process. Both serve the [Voyd API](../../../packages/auth/API.md) and accept the same [CLI](../../../apps/cli/README.md#cookies-headers-and-authentication) option, `--auth /private/config/auth.json`. The service owns account data, browser credentials and provider secrets.

## Configure a server

This example supports local registration with required MFA. Replace the placeholder with 32 random bytes in standard padded Base64. Set the origin to the public HTTPS origin of the application, install the mailer described below, and mount `pkg::auth::web::routes` with open registration. The route default is closed.

```json
{
  "origin": "https://social.example",
  "path": "/srv/social/private/auth",
  "secret": "<replace with a random 32-byte key in Base64>",
  "mailer": "/opt/social/bin/send-account-mail",
  "registration": "open",
  "mfa": "required"
}
```

Keep the file, executables and database outside static content, guest filesystem grants and ordinary application storage. Restrict access to the host account. Use a dedicated directory on a local filesystem for the private 1 GiB LMDB map. The service creates the directory with mode `0700` on Unix and refuses a group- or world-accessible directory. Set equivalent access controls on other systems. Never share this directory with a collection adapter. Monitor disk space and database capacity.

Back up the secret separately from the database. The database is bound to the secret, public origin and route prefix on first use. Changing any of them requires a migration. TOTP seeds use an encryption key derived from the secret. Losing the key prevents recovery of those seeds. Treat all backups as sensitive, including hashes and pending flow records.

| Field | Behavior |
| --- | --- |
| `origin` | Required canonical origin, including any non-default port and no path or trailing slash. Loopback HTTP is accepted for local development. Cookies always require Secure transport support. |
| `path` | Required private auth directory. Use an absolute path. |
| `secret` | Required random key. Generate a distinct key per application. |
| `prefix` | Defaults to `/auth`. Match the route prefix and client base path. Each path segment accepts letters, digits, underscores and hyphens. |
| `registration` | `open` (host default), `invite` or `closed`. The stricter of the host and route settings applies to both local and OIDC registration. |
| `invitations` | Array of SHA-256 digests encoded as unpadded Base64URL. Hash the UTF-8 bytes of each high-entropy invitation string. Give the original string to the invitee. Account creation consumes the invitation once, in the same transaction. |
| `mfa` | Defaults to `required`. The host and routes must agree. To opt into optional enrollment set `"mfa": "optional"` on the host and `MfaPolicy::Optional {}` on the routes. Enrolled accounts still require MFA. |
| `sessionTtlSeconds`, `idleTtlSeconds` | Absolute and inactivity limits. Defaults are 30 and 7 days respectively. Each accepts integers from 60 through 31,536,000 seconds. |
| `mailer` | Absolute path to the trusted delivery executable. Required for local signup, reset and email verification. |
| `identifierResolver` | Optional absolute path to a trusted handle lookup executable. Email sign-in works without this. |
| `verifyEmailOnSignIn` | Defaults to false. When true, follow local password verification with an email challenge. Email proof never counts as MFA. |
| `passkeys` | Enabled by default for HTTPS DNS names and HTTP localhost. IP literals are unsupported. Set false to disable passkeys. |
| `oidc` | Optional provider map described below. |

## Local accounts and mail delivery

Local addresses are bare ASCII mailboxes normalized to lowercase. New passwords must contain 15 through 1,024 characters after NFC normalization, with a 4,096-byte input limit. The service rejects common weak patterns and stores salted Argon2id hashes.

Both hooks run directly, with a minimal environment and a ten-second timeout. Read one newline-terminated JSON object from standard input. Return status zero for success. On Windows use a trusted `.exe`. Keep account identifiers and proofs out of logs and command arguments.

* The mailer receives `to` and `event`. For `signup`, `password_reset` and `verify_email` it also receives `code` as a string and `expires_at_ms` as a Unix timestamp in milliseconds. Deliver the string unchanged, including leading zeroes and the reset challenge prefix. Mail delivery needs to handle both known and unknown addresses uniformly. The service ignores stdout.
* The resolver receives `{"identifier":"example"}` for a non-email login. Write one JSON string containing the account mailbox or JSON `null` on stdout, up to 1,024 bytes. Only use trusted application records to perform the lookup.
* Account changes can trigger best-effort `password_changed`, `provider_linked`, `provider_unlinked` or `mfa_changed` notifications. A delivery failure after commit leaves the change in effect.

Submit an eight-digit email proof on the same device within ten minutes. A password reset requires the entire `id.code` string. Each challenge allows five attempts. Successful reset revokes sessions and leaves the account's MFA requirement intact.

## OIDC

Add an `oidc` object to the configuration, with one name per distinct HTTPS issuer. For example, this fragment configures a provider named `work`.

```json
{
  "oidc": {
    "work": {
      "issuer": "https://accounts.example",
      "clientId": "social",
      "clientSecret": "<private provider credential>",
      "endpointOrigins": ["https://keys.example"]
    }
  }
}
```

Register the exact callback URL, here `https://social.example/auth/oidc/work/callback`. The provider must support discovery, authorization code flow with PKCE, `client_secret_basic`, `max_age` and the `auth_time` claim. By default endpoints must use the issuer origin. Add only necessary trusted HTTPS origins to `endpointOrigins`, including any separate JWKS or token endpoint origins. Configure the [browser client](../../../packages/auth/README.md) to allow the authorization endpoint origin.

The callback consumes a browser-bound flow and redirects to `/`. Call `resume()` once to recover its result. The service identifies an account by issuer and subject. A matching email requires explicit linking. Linking and reauthentication require proof of the intended identity.

By default the service uses its own MFA flow after provider sign-in when policy requires it. To accept provider MFA, configure both `trustedAcr` and `requiredAmr` as nonempty arrays of strings on that provider. Use the issuer's documented assurance values. The signed claims must contain a listed `acr`, every required `amr` value and an authentication time within five minutes.

## Sessions, recovery and request protection

The browser receives opaque `__Host-voyd-session` and `__Host-voyd-flow` cookies with `Path=/; Secure; HttpOnly; SameSite=Lax`. The flow cookie binds pending ceremonies to the device. The application sees a user ID and absolute session expiry. Device-management IDs are separate from bearer secrets. Each account can have 64 live sessions. A new session at the limit revokes the least recently active one.

Required MFA can return a restricted enrollment challenge before the first session. MFA challenges and sensitive-action proof last five minutes. Bind the proof to the intended action and retry the operation explicitly after verification. The `auth.` prefix is reserved for account management. TOTP uses six digits, 30-second periods and replay checks. Passkeys require user verification. Passwordless sign-in also requires a discoverable credential.

Each account supports ten factors. Adding a factor revokes other sessions and replaces the previous recovery set with six single-use codes. Display these once and provide a way to save them privately. After primary proof, a recovery code opens a restricted five-minute enrollment flow. Completing recovery replaces all previous authenticators.

Serve the client and API on the same origin. The service checks the exact path and method for each auth endpoint. Send the configured `Origin` and `X-Voyd-CSRF: 1` on POSTs, unsafe application requests using identity, and requests for recent MFA. If present, `Sec-Fetch-Site` must be `same-origin` on these calls. Reserve GET and HEAD for reads. The OIDC callback is a separate GET protected by its one-use flow and state. Keep cookies, callback query strings, proof material and provider credentials out of logs, caches and hydration data. Apply deployment-level request and abuse limits alongside the service's transaction-backed counters.

When embedding the service, open one instance and clone it across requests. Call `handle` under Tokio with the trusted HTTP adapter's metadata. Apply response cookies and redirects only at that boundary. Return only the typed result to the guest. The application remains responsible for checking resource ownership and authorization.
