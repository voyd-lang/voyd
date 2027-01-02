/** The public data representation of pkg::vx::portable::Html<Msg> at the SDK boundary. */
export type VNode<Msg = unknown> =
  | VxTextNode
  | VxFragmentNode<Msg>
  | VxElementNode<Msg>;

export type VxTextNode = {
  $variant: "Text";
  value: string;
};

export type VxFragmentNode<Msg = unknown> = {
  $variant: "Fragment";
  children: VNode<Msg>[];
};

export type VxElementNode<Msg = unknown> = {
  $variant: "Element";
  tag: string;
  attrs: Record<string, string | boolean | number>;
  events: VxEvent<Msg>[];
  children: VNode<Msg>[];
  key?: string;
};

export type VxEvent<Msg = unknown> = {
  event: keyof typeof import("./policy.js").eventTags;
  message: Msg;
};

export type VxInput = {
  event: string;
  value: string;
  checked: boolean;
};

export type VxRenderFrame<Msg = unknown> = {
  version: 1;
  root: VNode<Msg>;
};

export type Dispatch<Msg = unknown> = (
  message: Msg,
  input: VxInput,
) => void | Promise<void>;

export type VxAppRuntime<Model = unknown, Msg = unknown> = {
  render(): unknown | Promise<unknown>;
  dispatch: Dispatch<Msg>;
  getSnapshot(): Model;
  dispose?(): void;
};

export type HydrationMismatch = {
  path: string;
  reason: "tag" | "text" | "attributes" | "children";
  expected: unknown;
  actual: unknown;
};

export type HydrationMismatchHandler = (mismatch: HydrationMismatch) => void;
