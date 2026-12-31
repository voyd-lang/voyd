import { createEvents, type EventOptions } from "./events.js";
import { paintedSize } from "./canvas-size.js";
import { domAttributes, normalizeRenderFrame } from "./normalize.js";
import type {
  HydrationMismatchHandler,
  VNode,
  VxElementNode,
  VxRenderFrame,
  VxTextNode,
} from "./types.js";

export type RenderOptions<Msg> = EventOptions<Msg> & {
  onHydrationMismatch?: HydrationMismatchHandler;
  /** Disable resource requests when rendering an untrusted preview. */
  allowImages?: boolean;
};

export type VxDomRenderer = {
  render(input: unknown): void;
  hydrate(input: unknown): void;
  getSnapshot(): VxRenderFrame | undefined;
  listenerCount(): number;
  detach(): void;
  dispose(): void;
};

export function createVxDomRenderer<Msg = unknown>(
  container: Element,
  options: RenderOptions<Msg> = {},
): VxDomRenderer {
  const keys = new WeakMap<Node, string>();
  const events = createEvents(container, options);
  let snapshot: VxRenderFrame | undefined;
  const apply = (input: unknown, hydrating: boolean): void => {
    const frame = normalizeRenderFrame(input);
    const root = frame.root;
    if (options.allowImages === false) checkImages(root);
    const children =
      root.$variant === "Fragment"
        ? root.children
        : root.$variant === "Text" && !root.value
          ? []
          : [root];
    const dirty: Element[] = [];
    reconcile({
      parent: container,
      children,
      context: {
        keys,
        hydrating,
        dirty,
        bind: events.bind,
        pendingEdit: options.native?.pendingEdit,
        mismatch: hydrating ? options.onHydrationMismatch : undefined,
      },
      path: "root",
    });
    snapshot = frame;
    events.attach();
    dirty.forEach(events.reconcile);
  };
  const detach = () => {
    events.detach();
    snapshot = undefined;
  };
  return {
    render: (input) => apply(input, false),
    hydrate: (input) => apply(input, true),
    getSnapshot: () => snapshot,
    listenerCount: events.size,
    detach,
    dispose() {
      detach();
      container.replaceChildren();
    },
  };
}

export function renderVxNode<Msg = unknown>(
  tree: unknown,
  container: Element,
  options: RenderOptions<Msg> = {},
): VxDomRenderer {
  const renderer = createVxDomRenderer(container, options);
  renderer.render(tree);
  return renderer;
}

type Context = {
  keys: WeakMap<Node, string>;
  hydrating: boolean;
  dirty: Element[];
  bind(element: Element, events: VxElementNode["events"]): void;
  pendingEdit?(element: Element): boolean;
  mismatch?: HydrationMismatchHandler;
};

type Siblings = {
  parent: Element;
  children: VNode[];
  context: Context;
  path: string;
};

/** Build the key index before moving any node. A new keyed child must never
 * consume a node still needed by an existing key later in the new list. */
function reconcile({ parent, children, context, path }: Siblings): void {
  let before = parent.firstChild;
  if (!before && !children.length) return;
  // There is nothing to key or move for an existing text-only label.
  if (
    children.length === 1 &&
    children[0].$variant === "Text" &&
    before?.nodeType === 3 &&
    before === parent.lastChild
  ) {
    patchText(before, children[0].value, {
      mismatch: context.mismatch,
      path: context.mismatch ? path + "[0]" : "",
    });
    return;
  }
  const keyed = new Map<string, ChildNode>();
  const unkeyed: ChildNode[] = [];
  const existing = parent.childNodes;
  for (const child of existing) {
    const key = context.keys.get(child);
    if (context.hydrating || key === undefined) unkeyed.push(child);
    else keyed.set(key, child);
  }
  if (existing.length !== children.length) {
    context.mismatch?.({
      path,
      reason: "children",
      expected: children.length,
      actual: existing.length,
    });
  }

  let cursor = 0;
  for (let index = 0; index < children.length; index++) {
    const child = children[index];
    if (child.$variant === "Fragment")
      throw new TypeError("Unflattened fragment");
    const key = child.$variant === "Element" ? child.key : undefined;
    const current =
      key === undefined || context.hydrating
        ? unkeyed[cursor++]
        : keyed.get(key);
    const at = context.mismatch ? path + "[" + index + "]" : "";
    const node = matchNode({
      current,
      child,
      context,
      path: at,
      document: parent.ownerDocument,
    });
    if (key !== undefined) context.keys.set(node, key);
    else context.keys.delete(node);
    // Inserting before the first unplaced node leaves that cursor valid.
    // Looking up childNodes.item(index) again can rescan a live collection
    // on every move in a large reversal.
    if (before === node) before = node.nextSibling;
    else placeNode(parent, node, before);
    if (child.$variant === "Element") {
      patchElement({ element: node as Element, child, path: at, context });
    }
  }
  for (let i = parent.childNodes.length - 1; i >= children.length; i--) {
    parent.childNodes.item(i)?.remove();
  }
}

// insertBefore detaches a moved subtree and can blur its active editor.
// Prefer a state-preserving move. On older engines move the intervening
// siblings around the focused subtree instead of detaching it.
function placeNode(parent: Element, node: ChildNode, before: ChildNode | null) {
  if (node.parentNode === parent) {
    if ("moveBefore" in parent && typeof parent.moveBefore === "function") {
      parent.moveBefore(node, before);
      return;
    }
    const root = parent.getRootNode() as Document | ShadowRoot;
    if (before && root.activeElement && node.contains(root.activeElement)) {
      const after = node.nextSibling;
      while (before && before !== node) {
        const next: ChildNode | null = before.nextSibling;
        parent.insertBefore(before, after);
        before = next;
      }
      return;
    }
  }
  parent.insertBefore(node, before);
}

function matchNode({
  current,
  child,
  path,
  context,
  document,
}: {
  current?: ChildNode;
  child: VxTextNode | VxElementNode;
  path: string;
  context: Context;
  document: Document;
}): ChildNode {
  const isText = child.$variant === "Text";
  if (isText && current?.nodeType === 3) {
    patchText(current, child.value, { path, mismatch: context.mismatch });
    return current;
  }
  if (
    !isText &&
    current?.nodeType === 1 &&
    (current as Element).localName === child.tag
  )
    return current;
  if (current) {
    context.mismatch?.({
      path,
      reason: "tag",
      expected: isText ? "#text" : child.tag,
      actual: current.nodeName,
    });
  }
  return isText
    ? document.createTextNode(child.value)
    : document.createElement(child.tag);
}

function patchText(
  current: ChildNode,
  expected: string,
  { path, mismatch }: { path: string; mismatch?: HydrationMismatchHandler },
): void {
  const actual = current.nodeValue;
  if (actual === expected) return;
  mismatch?.({ path, reason: "text", expected, actual });
  current.nodeValue = expected;
}

function patchElement({
  element,
  child,
  context,
  path,
}: {
  element: Element;
  child: VxElementNode;
  context: Context;
  path: string;
}): void {
  const control = element as HTMLInputElement;
  const select = child.tag === "select";
  const input = child.tag === "input" || child.tag === "textarea" || select;
  const pending = input && context.pendingEdit?.(element);
  const selected =
    select && (context.hydrating || pending) ? control.value : undefined;
  const initial =
    select && context.hydrating
      ? (Array.from((element as HTMLSelectElement).options).find(
          (option) => option.defaultSelected,
        )?.value ??
        (element as HTMLSelectElement).options[0]?.value ??
        "")
      : control.defaultValue;
  const checkable =
    child.tag === "input" &&
    (control.type === "checkbox" || control.type === "radio");
  // An untouched checkbox can have value "on" and defaultValue "". Only its
  // checked state records interaction with the user.
  const dirtyValue =
    input && !checkable && context.hydrating && control.value !== initial;
  const dirtyChecked =
    checkable &&
    context.hydrating &&
    control.checked !== control.defaultChecked;
  patchAttrs(element, domAttributes(child), {
    path,
    mismatch: context.mismatch,
  });
  context.bind(element, child.events);
  reconcile({ parent: element, children: child.children, context, path });

  if (!input) return;
  if (
    (dirtyValue || pending) &&
    selected !== undefined &&
    control.value !== selected
  )
    control.value = selected;
  if (pending) return;
  // Do not clobber text or selection entered while the application was loading.
  if (
    !dirtyValue &&
    typeof child.attrs.value === "string" &&
    control.value !== child.attrs.value
  ) {
    control.value = child.attrs.value;
  }
  if (
    !dirtyChecked &&
    typeof child.attrs.checked === "boolean" &&
    control.checked !== child.attrs.checked
  ) {
    control.checked = child.attrs.checked;
  }
  if (dirtyValue || dirtyChecked) context.dirty.push(element);
}

function patchAttrs(
  element: Element,
  attrs: Record<string, string>,
  { path, mismatch }: { path: string; mismatch?: HydrationMismatchHandler },
): void {
  const size = paintedSize.get(element);
  if (size) {
    const canvas = element as HTMLCanvasElement;
    attrs.width = String(canvas.width);
    attrs.height = String(canvas.height);
    attrs.style =
      (attrs.style ? attrs.style + ";" : "") +
      "width:" +
      size.width +
      "px;height:" +
      size.height +
      "px";
  }
  if (!element.attributes.length && !Object.keys(attrs).length) return;
  const current = Array.from(element.attributes);
  const extra = current.filter((attr) => !Object.hasOwn(attrs, attr.name));
  const changed = Object.entries(attrs).filter(
    ([name, value]) => element.getAttribute(name) !== value,
  );
  if (extra.length || changed.length) {
    mismatch?.({
      path,
      reason: "attributes",
      expected: attrs,
      actual: Object.fromEntries(
        current.map((attr) => [attr.name, attr.value]),
      ),
    });
    extra.forEach(({ name }) => element.removeAttribute(name));
    changed.forEach(([name, value]) => element.setAttribute(name, value));
  }
}

function checkImages(node: VNode): void {
  if (node.$variant === "Text") return;
  if (
    node.$variant === "Element" &&
    node.tag === "img" &&
    node.attrs.src !== undefined
  )
    throw new Error("Image loading is disabled in this VX preview");
  node.children.forEach(checkImages);
}
