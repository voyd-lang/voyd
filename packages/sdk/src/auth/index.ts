/** Server adapters are opt-in. Importing the web host never loads them. */
export { passwordGrant, passwordHandlers } from "./password.js";
export { tokenGrants, codeGrant, totpGrant } from "./crypto.js";
export * from "./operations.generated.js";
export { passkeyGrant, type RelyingParty } from "./passkey.js";
export { oidcGrants, type OidcProvider } from "./oidc.js";
