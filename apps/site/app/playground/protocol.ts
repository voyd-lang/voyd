import type { Span } from "@voyd-lang/sdk/browser";

export type Problem = {
  message: string;
  span?: Span;
  line?: number;
  column?: number;
};

export type Action = "run" | "test";
export type Request =
  | { action: Action; source: string; optimize: boolean }
  | { action: "call"; entryName: string; args: unknown[] };

export type Response =
  | { kind: "value"; value: unknown; output: string }
  | {
      kind: "tests";
      output: string;
      cases: { title: string; failure?: Problem }[];
    }
  | { kind: "view"; module: WebAssembly.Module; output: string }
  | { kind: "view"; initialModel: unknown; withEvent: boolean; output: string }
  | { kind: "failure"; problems: Problem[]; output: string };

export type Inbound = { id: number; request: Request };
export type Outbound = { id: number; response: Response };

export const entryPath = "/src/main.voyd";
export const outputLimit = 100_000;
