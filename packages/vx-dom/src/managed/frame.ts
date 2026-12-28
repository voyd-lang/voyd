import type { UiHandlers } from "../browser.generated.js";
import type { VNode, VxEvent } from "../types.js";
import { eventTags } from "../policy.js";

export type Frame = Parameters<UiHandlers["present"]>[0];
export type Source = Frame["sources"][number];
export type Delivery = Awaited<ReturnType<UiHandlers["receive"]>>;
export type Control = Extract<Delivery["event"], { $variant: "Control" }>;
export type Snapshot = Control["data"];
type ElementNode = Extract<Frame["nodes"][number], { $variant: "Element" }>;
type Listener = ElementNode["listeners"][number];
export type Route = Required<Listener> & { frame: number };
const defaults = {
  capture: false,
  passive: false,
  prevent_default: false,
  stop_propagation: false,
  capture_pointer: false,
};

/** The ABI validates field types. Check tree structure, bindings and slot
 * ownership here, then share DOM normalization with the server renderer. */
export function decodePresentation(
  frame: Frame,
  previous: number,
): VNode<Route> {
  if (frame.version !== 2 || frame.id !== previous + 1)
    throw new TypeError("Expected the next VX presentation (version 2)");
  if (
    !frame.nodes.length ||
    frame.nodes.length > 100_000 ||
    frame.sources.length > 1024
  )
    throw new RangeError("Invalid VX presentation size");
  let cursor = 0;
  let slot = 0;
  function read(depth: number): VNode<Route> {
    const node = frame.nodes[cursor++];
    if (!node || depth > 256)
      throw new RangeError("Invalid VX presentation depth or child count");
    if (node.$variant === "Text") return node;
    if (
      !Number.isInteger(node.count) ||
      node.count < 0 ||
      node.count > frame.nodes.length - cursor
    )
      throw new RangeError("Invalid VX child count");
    const events: VxEvent<Route>[] = [];
    if (node.$variant === "Element") {
      for (const listener of node.listeners) {
        if (listener.slot !== slot++)
          throw new TypeError("Invalid VX event slot");
        const route: Route = {
          event: listener.event,
          kind: listener.kind,
          slot: listener.slot,
          options: listener.options ?? defaults,
          frame: frame.id,
        };
        validateListener(route, node.tag);
        events.push({
          event: listener.event as VxEvent["event"],
          message: route,
        });
      }
    }
    const children: VNode<Route>[] = [];
    for (let i = 0; i < node.count; i++) children.push(read(depth + 1));
    if (node.$variant === "Fragment") return { $variant: "Fragment", children };
    const attrs: Record<string, string | number | boolean> =
      Object.create(null);
    for (const { name, value } of node.attrs) {
      if (Object.hasOwn(attrs, name))
        throw new TypeError("Duplicate VX attribute " + name);
      attrs[name] = value;
    }
    return {
      $variant: "Element",
      tag: node.tag,
      key: node.key,
      attrs,
      children,
      events,
    };
  }
  const root = read(0);
  if (cursor !== frame.nodes.length)
    throw new TypeError("Extra nodes in VX presentation");
  const identities = new Set<string>();
  for (const source of frame.sources) {
    if (source.slot !== slot++)
      throw new TypeError("Invalid VX subscription slot");
    const id = sourceId(source);
    if (!source.key || identities.has(id))
      throw new TypeError("Empty or duplicate VX subscription key");
    identities.add(id);
  }
  return root;
}

export const sourceId = ({ scope, key }: Source) =>
  JSON.stringify([scope, key]);

function validateListener({ kind, event, options }: Route, tag: string): void {
  if (
    !Object.hasOwn(eventTags, event) ||
    (kind !== "fixed" &&
      kind !== family(event) &&
      !(kind === "link" && event === "click" && tag === "a")) ||
    (kind === "input" && !["input", "textarea", "select"].includes(tag))
  )
    throw new TypeError("Invalid VX " + kind + " decoder for " + event);
  if (options.passive && (options.prevent_default || kind === "link"))
    throw new TypeError("Passive VX events cannot prevent the default action");
  if (options.capture_pointer && event !== "pointerdown")
    throw new TypeError("VX pointer capture requires pointerdown");
}

function family(name: string): string {
  if (name.startsWith("key")) return "keyboard";
  if (name.startsWith("drag") || name === "drop") return "drag";
  if (name === "scroll" || name === "wheel" || name === "submit") return name;
  if (/pointer|mouse|click|contextmenu/.test(name)) return "pointer";
  return /^(input|change|focus|blur)$/.test(name) ? "input" : "fixed";
}
