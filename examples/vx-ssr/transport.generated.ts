// Generated from Voyd declarations. Do not edit.
import { defineCapability, defineOperation, type CapabilityImplementation } from "@voyd-lang/sdk/grants";

export const Transport = defineCapability("example.social", {
  ["fetch"]: defineOperation<[path: string], { $variant: "Feed"; "posts": { "headline": string } } | { $variant: "Profile"; "person": { "name": string; "bio": string }; "tab"?: { "caption": string } }>({"id":"example.social.fetch","effect":"example.social","mode":"tail","params":[{"kind":"string"}],"result":{"kind":"union","variants":[{"name":"Feed","fields":[{"name":"posts","schema":{"kind":"record","fields":[{"name":"headline","schema":{"kind":"string"}}]}}]},{"name":"Profile","fields":[{"name":"person","schema":{"kind":"record","fields":[{"name":"name","schema":{"kind":"string"}},{"name":"bio","schema":{"kind":"string"}}]}},{"name":"tab","schema":{"kind":"record","fields":[{"name":"caption","schema":{"kind":"string"}}]},"optional":true}]}]}}),
});
export type TransportHandlers = CapabilityImplementation<typeof Transport.operations>;
