import { createEvents, type EventOptions } from "./events.js";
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
};

export type VxDomRenderer = {
  render(input: unknown): void;
  hydrate(input: unknown): void;
  getSnapshot(): VxRenderFrame | undefined;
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
  const existing = Array.from(parent.childNodes);
  const keyed = new Map<string, ChildNode>();
  const unkeyed: ChildNode[] = [];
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
  children.forEach((child, index) => {
    if (child.$variant === "Fragment")
      throw new TypeError("Unflattened fragment");
    const key = child.$variant === "Element" ? child.key : undefined;
    const current =
      key === undefined || context.hydrating
        ? unkeyed[cursor++]
        : keyed.get(key);
    const at = path + "[" + index + "]";
    const node = matchNode({
      current,
      child,
      context,
      path: at,
      document: parent.ownerDocument,
    });
    if (key !== undefined) context.keys.set(node, key);
    else context.keys.delete(node);
    const before = parent.childNodes.item(index);
    if (before !== node) parent.insertBefore(node, before);
    if (child.$variant === "Element") {
      patchElement({ element: node as Element, child, path: at, context });
    }
  });
  for (let i = parent.childNodes.length - 1; i >= children.length; i--) {
    parent.childNodes.item(i)?.remove();
  }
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
    if (current.nodeValue !== child.value) {
      context.mismatch?.({
        path,
        reason: "text",
        expected: child.value,
        actual: current.nodeValue,
      });
      current.nodeValue = child.value;
    }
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
  const input = child.tag === "input" || child.tag === "textarea";
  const checkable =
    child.tag === "input" &&
    (control.type === "checkbox" || control.type === "radio");
  // An untouched checkbox can have value "on" and defaultValue "". Only its
  // checked state records interaction with the user.
  const dirtyValue =
    input &&
    !checkable &&
    context.hydrating &&
    control.value !== control.defaultValue;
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
