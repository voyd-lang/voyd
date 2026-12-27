import type { VxElementNode, VxTextNode } from "../types.js";

export const text = (value: string): VxTextNode => ({
  $variant: "Text",
  value,
});

export const element = (
  tag: string,
  fields: Partial<Omit<VxElementNode, "tag" | "$variant">> = {},
): VxElementNode => ({
  $variant: "Element",
  tag,
  attrs: {},
  children: [],
  events: [],
  ...fields,
});

export const button = (
  message: unknown,
  label: string,
  disabled = false,
): VxElementNode =>
  element("button", {
    attrs: { disabled },
    children: [text(label)],
    events: [{ event: "click", message }],
  });
