// Generated from Voyd declarations. Do not edit.
import { defineCapability, defineOperation, type CapabilityImplementation } from "@voyd-lang/js-host";

export const AuthClient = defineCapability("voyd.auth.client", {
  ["invoke"]: defineOperation<[action: string, payload: string], string>({"id":"voyd.auth.client.invoke","effect":"voyd.auth.client","mode":"tail","params":[{"kind":"string"},{"kind":"string"}],"result":{"kind":"string"}}),
});
export type AuthClientHandlers = CapabilityImplementation<typeof AuthClient.operations>;

export const RequestIdentity = defineCapability("voyd.auth.request", {
  ["userId"]: defineOperation<[], { $variant: "Ok"; "value": { $variant: "Some"; "value": string } | { $variant: "None" } } | { $variant: "Err"; "error": { $variant: "Unavailable" } | { $variant: "Forbidden" } }>({"id":"voyd.auth.request.user_id","effect":"voyd.auth.request","mode":"tail","params":[],"result":{"kind":"union","variants":[{"name":"Ok","fields":[{"name":"value","schema":{"kind":"union","variants":[{"name":"Some","fields":[{"name":"value","schema":{"kind":"string"}}]},{"name":"None","fields":[]}]}}]},{"name":"Err","fields":[{"name":"error","schema":{"kind":"union","variants":[{"name":"Unavailable","fields":[]},{"name":"Forbidden","fields":[]}]}}]}]}}),
  ["recentMfa"]: defineOperation<[action: string], string>({"id":"voyd.auth.request.recent_mfa","effect":"voyd.auth.request","mode":"tail","params":[{"kind":"string"}],"result":{"kind":"string"}}),
});
export type RequestIdentityHandlers = CapabilityImplementation<typeof RequestIdentity.operations>;

export const AuthService = defineCapability("voyd.auth.server", {
  ["execute"]: defineOperation<[action: string, payload: string, registration: string, mfa: string], string>({"id":"voyd.auth.server.execute","effect":"voyd.auth.server","mode":"tail","params":[{"kind":"string"},{"kind":"string"},{"kind":"string"},{"kind":"string"}],"result":{"kind":"string"}}),
});
export type AuthServiceHandlers = CapabilityImplementation<typeof AuthService.operations>;
