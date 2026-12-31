import {
  domAttributes,
  normalizeRenderFrame,
  normalizeVNode,
  voidTags,
} from "./normalize.js";
import { encodeHydrationData, encodeVxSeed, type VxSeed } from "./payload.js";
import type { VNode } from "./types.js";

export type ServerRenderResult = { html: string; hydrationData: string };
export type RenderVxToStringOptions =
  | { tree: unknown; frame?: never }
  | { frame: unknown; tree?: never };

/** The JSON belongs in the text of a script with type application/json. */
export async function renderVxToString(
  options: RenderVxToStringOptions,
): Promise<ServerRenderResult> {
  const frame = normalizeRenderFrame(options.frame ?? options.tree);
  return {
    html: renderNode(frame.root),
    hydrationData: encodeHydrationData(frame),
  };
}

/** Only the explicitly selected seed enters the hydration script. */
export function renderVxPage({ tree, seed }: { tree: unknown; seed: VxSeed }) {
  return { html: renderNodeToString(tree), seedData: encodeVxSeed(seed) };
}

export function renderNodeToString(tree: unknown): string {
  return renderNode(normalizeVNode(tree));
}

function renderNode(node: VNode): string {
  if (node.$variant === "Text") return escapeText(node.value);
  if (node.$variant === "Fragment")
    return node.children.map(renderNode).join("");

  const attrs = Object.entries(domAttributes(node))
    .map(([name, value]) =>
      node.attrs[name] === true && name !== "draggable"
        ? " " + name
        : " " + name + '="' + escapeAttribute(value) + '"',
    )
    .join("");
  const open = "<" + node.tag + attrs + ">";
  if (voidTags.has(node.tag)) return open;

  const children = node.children.map(renderNode).join("");
  // The HTML parser consumes one leading LF in pre and textarea.
  const before =
    (node.tag === "pre" || node.tag === "textarea") && children.startsWith("\n")
      ? "\n"
      : "";
  return open + before + children + "</" + node.tag + ">";
}

const escapeText = (input: string): string =>
  input
    .replaceAll("&", "&amp;")
    .replaceAll("\r", "&#13;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");

const escapeAttribute = (input: string): string =>
  escapeText(input).replaceAll('"', "&quot;");

export type { VxRenderFrame } from "./types.js";
