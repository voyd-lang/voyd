import { defineVoydPackageAdapter, type VoydPackageAdapterInvocationContext } from "@voyd-lang/package-adapter";
import { contract } from "./contract.js";

export type AdapterImplementation = {
  readonly "voyd:markdown/frontmatter@1": {
    readonly "split_frontmatter": (this: VoydPackageAdapterInvocationContext, arg0: string) => { $variant: "Ok"; "value": { "json": string; "body": string } } | { $variant: "Err"; "error": { "code": string; "message": string; "line": number; "column": number } };
  };
  readonly "voyd:markdown/renderer@2": {
    readonly "to_static": (this: VoydPackageAdapterInvocationContext, arg0: string) => ReadonlyArray<{ $variant: "Text"; "value": string } | { $variant: "Element"; "tag": string; "attrs": { "title"?: string; "href"?: string; "class"?: string; "start"?: number; "align"?: string; "checked"?: boolean }; "child_count": number }>;
  };
};

export const defineAdapter = (implementation: AdapterImplementation) =>
  defineVoydPackageAdapter(contract, implementation);
