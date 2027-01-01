// Generated from Voyd declarations. Do not edit.
import { defineCapability, defineOperation, type CapabilityImplementation } from "@voyd-lang/js-host";

export const CookieRead = defineCapability("voyd.web.cookies.read", {
  ["get"]: defineOperation<[name: string], { $variant: "Some"; "value": string } | { $variant: "None" }>({"id":"voyd.web.cookies.get","effect":"voyd.web.cookies.read","mode":"tail","params":[{"kind":"string"}],"result":{"kind":"union","variants":[{"name":"Some","fields":[{"name":"value","schema":{"kind":"string"}}]},{"name":"None","fields":[]}]}}),
});
export type CookieReadHandlers = CapabilityImplementation<typeof CookieRead.operations>;

export const CookieWrite = defineCapability("voyd.web.cookies.write", {
  ["set"]: defineOperation<[name: string, value: string, options: { "path": string; "secure": boolean; "http_only": boolean; "same_site": string; "max_age"?: number }], { $variant: "Ok"; "value": Record<string, never> } | { $variant: "Err"; "error": { $variant: "Denied" } | { $variant: "InvalidName" } | { $variant: "InvalidValue" } | { $variant: "LimitExceeded" } }>({"id":"voyd.web.cookies.set","effect":"voyd.web.cookies.write","mode":"tail","params":[{"kind":"string"},{"kind":"string"},{"kind":"record","fields":[{"name":"path","schema":{"kind":"string"}},{"name":"secure","schema":{"kind":"bool"}},{"name":"http_only","schema":{"kind":"bool"}},{"name":"same_site","schema":{"kind":"string"}},{"name":"max_age","schema":{"kind":"i32"},"optional":true}]}],"result":{"kind":"union","variants":[{"name":"Ok","fields":[{"name":"value","schema":{"kind":"record","fields":[]}}]},{"name":"Err","fields":[{"name":"error","schema":{"kind":"union","variants":[{"name":"Denied","fields":[]},{"name":"InvalidName","fields":[]},{"name":"InvalidValue","fields":[]},{"name":"LimitExceeded","fields":[]}]}}]}]}}),
  ["remove"]: defineOperation<[name: string, options: { "path": string; "secure": boolean; "http_only": boolean; "same_site": string; "max_age"?: number }], { $variant: "Ok"; "value": Record<string, never> } | { $variant: "Err"; "error": { $variant: "Denied" } | { $variant: "InvalidName" } | { $variant: "InvalidValue" } | { $variant: "LimitExceeded" } }>({"id":"voyd.web.cookies.remove","effect":"voyd.web.cookies.write","mode":"tail","params":[{"kind":"string"},{"kind":"record","fields":[{"name":"path","schema":{"kind":"string"}},{"name":"secure","schema":{"kind":"bool"}},{"name":"http_only","schema":{"kind":"bool"}},{"name":"same_site","schema":{"kind":"string"}},{"name":"max_age","schema":{"kind":"i32"},"optional":true}]}],"result":{"kind":"union","variants":[{"name":"Ok","fields":[{"name":"value","schema":{"kind":"record","fields":[]}}]},{"name":"Err","fields":[{"name":"error","schema":{"kind":"union","variants":[{"name":"Denied","fields":[]},{"name":"InvalidName","fields":[]},{"name":"InvalidValue","fields":[]},{"name":"LimitExceeded","fields":[]}]}}]}]}}),
});
export type CookieWriteHandlers = CapabilityImplementation<typeof CookieWrite.operations>;

export const ResponseHeaders = defineCapability("voyd.web.headers", {
  ["set"]: defineOperation<[name: string, value: string], { $variant: "Ok"; "value": Record<string, never> } | { $variant: "Err"; "error": { $variant: "Denied" } | { $variant: "InvalidName" } | { $variant: "InvalidValue" } | { $variant: "LimitExceeded" } }>({"id":"voyd.web.headers.set","effect":"voyd.web.headers","mode":"tail","params":[{"kind":"string"},{"kind":"string"}],"result":{"kind":"union","variants":[{"name":"Ok","fields":[{"name":"value","schema":{"kind":"record","fields":[]}}]},{"name":"Err","fields":[{"name":"error","schema":{"kind":"union","variants":[{"name":"Denied","fields":[]},{"name":"InvalidName","fields":[]},{"name":"InvalidValue","fields":[]},{"name":"LimitExceeded","fields":[]}]}}]}]}}),
  ["append"]: defineOperation<[name: string, value: string], { $variant: "Ok"; "value": Record<string, never> } | { $variant: "Err"; "error": { $variant: "Denied" } | { $variant: "InvalidName" } | { $variant: "InvalidValue" } | { $variant: "LimitExceeded" } }>({"id":"voyd.web.headers.append","effect":"voyd.web.headers","mode":"tail","params":[{"kind":"string"},{"kind":"string"}],"result":{"kind":"union","variants":[{"name":"Ok","fields":[{"name":"value","schema":{"kind":"record","fields":[]}}]},{"name":"Err","fields":[{"name":"error","schema":{"kind":"union","variants":[{"name":"Denied","fields":[]},{"name":"InvalidName","fields":[]},{"name":"InvalidValue","fields":[]},{"name":"LimitExceeded","fields":[]}]}}]}]}}),
});
export type ResponseHeadersHandlers = CapabilityImplementation<typeof ResponseHeaders.operations>;

export const Redirect = defineCapability("voyd.web.redirects", {
  ["redirect"]: defineOperation<[location: string, status: number], void>({"id":"voyd.web.redirect","effect":"voyd.web.redirects","mode":"tail","params":[{"kind":"string"},{"kind":"i32"}],"result":{"kind":"void"}}),
});
export type RedirectHandlers = CapabilityImplementation<typeof Redirect.operations>;

export const AuthClient = defineCapability("voyd.auth.client", {
  ["invoke"]: defineOperation<[action: string, payload: string], string>({"id":"voyd.auth.client.invoke","effect":"voyd.auth.client","mode":"tail","params":[{"kind":"string"},{"kind":"string"}],"result":{"kind":"string"}}),
});
export type AuthClientHandlers = CapabilityImplementation<typeof AuthClient.operations>;

export const AuthService = defineCapability("voyd.auth.server", {
  ["execute"]: defineOperation<[action: string, payload: string, registration: string, mfa: string], string>({"id":"voyd.auth.server.execute","effect":"voyd.auth.server","mode":"tail","params":[{"kind":"string"},{"kind":"string"},{"kind":"string"},{"kind":"string"}],"result":{"kind":"string"}}),
});
export type AuthServiceHandlers = CapabilityImplementation<typeof AuthService.operations>;

export const RequestIdentity = defineCapability("voyd.auth.request", {
  ["userId"]: defineOperation<[], { $variant: "Ok"; "value": { $variant: "Some"; "value": string } | { $variant: "None" } } | { $variant: "Err"; "error": { $variant: "Unavailable" } | { $variant: "Forbidden" } }>({"id":"voyd.auth.request.user_id","effect":"voyd.auth.request","mode":"tail","params":[],"result":{"kind":"union","variants":[{"name":"Ok","fields":[{"name":"value","schema":{"kind":"union","variants":[{"name":"Some","fields":[{"name":"value","schema":{"kind":"string"}}]},{"name":"None","fields":[]}]}}]},{"name":"Err","fields":[{"name":"error","schema":{"kind":"union","variants":[{"name":"Unavailable","fields":[]},{"name":"Forbidden","fields":[]}]}}]}]}}),
  ["recentMfa"]: defineOperation<[action: string], string>({"id":"voyd.auth.request.recent_mfa","effect":"voyd.auth.request","mode":"tail","params":[{"kind":"string"}],"result":{"kind":"string"}}),
});
export type RequestIdentityHandlers = CapabilityImplementation<typeof RequestIdentity.operations>;
