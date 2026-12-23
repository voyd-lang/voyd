import type { VNode, VxElementNode, VxEvent, VxRenderFrame } from "./types.js";

/** Accept only the data protocol emitted by std::vx. Validate a whole tree
 * before changing the DOM or embedding any part of it in an HTML response. */
export function normalizeRenderFrame(input: unknown): VxRenderFrame {
  const value = record(input, "frame");
  if (!Object.hasOwn(value, "version")) {
    return { version: 1, root: normalizeVNode(value) };
  }
  if (value.version !== 1) invalid("frame.version", "expected version 1");
  return { version: 1, root: normalizeVNode(value.root) };
}

export function normalizeVNode(input: unknown, path = "root"): VNode {
  const node = record(input, path);
  switch (node.$variant) {
    case "Text": {
      const value = text(node.value, path + ".value");
      return { $variant: "Text", value };
    }
    case "Fragment":
      return { $variant: "Fragment", children: children(node.children, path) };
    case "Element":
      return element(node, path);
    default:
      return invalid(path, "expected Html variant Text, Fragment or Element");
  }
}

const elements = new Set([
  "section",
  "article",
  "header",
  "footer",
  "main",
  "nav",
  "aside",
  "div",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "p",
  "span",
  "strong",
  "em",
  "small",
  "b",
  "i",
  "ul",
  "ol",
  "li",
  "blockquote",
  "del",
  "table",
  "thead",
  "tbody",
  "tr",
  "th",
  "td",
  "pre",
  "code",
  "label",
  "br",
  "hr",
  "button",
  "form",
  "input",
  "textarea",
  "a",
]);

export const voidTags = new Set(["input", "br", "hr"]);

function element(node: Record<string, unknown>, path: string): VxElementNode {
  const tag = text(node.tag, path + ".tag");
  if (!elements.has(tag)) invalid(path + ".tag", "unsupported tag " + tag);
  const attrs = attributes(node.attrs, tag, path + ".attrs");
  const items = children(node.children, path);
  if (voidTags.has(tag) && items.length)
    invalid(path, tag + " cannot have children");
  if (tag === "form") checkForm(items, path);
  if (tag === "textarea") {
    if (items.some((child) => child.$variant !== "Text")) {
      invalid(path, "textarea can contain text only");
    }
    if (typeof attrs.value === "string") {
      if (
        items.length &&
        items[0].$variant === "Text" &&
        items[0].value !== attrs.value
      ) {
        invalid(path, "textarea content conflicts with its value");
      }
      items.splice(0, items.length);
      if (attrs.value) items.push({ $variant: "Text", value: attrs.value });
    }
  }
  return {
    $variant: "Element",
    tag,
    attrs,
    events: events(node.events, tag, path + ".events"),
    children: items,
    ...(node.key === undefined ? {} : { key: text(node.key, path + ".key") }),
  };
}

/** Fragments leave no DOM node. HTML parsing merges adjacent text nodes and
 * drops empty ones, so normalize before both server rendering and hydration. */
function children(input: unknown, parentPath: string): VNode[] {
  const path = parentPath + ".children";
  if (!Array.isArray(input)) return invalid(path, "expected an array");
  const result: VNode[] = [];
  const keys = new Set<string>();
  const append = (child: VNode): void => {
    if (child.$variant === "Fragment") return child.children.forEach(append);
    if (child.$variant === "Text") {
      if (!child.value) return;
      const previous = result.at(-1);
      if (previous?.$variant === "Text") {
        previous.value += child.value;
        return;
      }
    }
    if (child.$variant === "Element" && child.key !== undefined) {
      if (keys.has(child.key)) invalid(path, "duplicate key " + child.key);
      keys.add(child.key);
    }
    result.push(child);
  };
  for (const [index, item] of input.entries()) {
    append(normalizeVNode(item, path + "[" + index + "]"));
  }
  return result;
}

const common = new Set(["id", "class", "title", "aria_label", "data_id"]);
const controlTypes = new Map([
  ["button", new Set(["button", "submit", "reset"])],
  [
    "input",
    new Set([
      "button",
      "submit",
      "reset",
      "text",
      "search",
      "email",
      "password",
      "number",
      "checkbox",
      "radio",
      "date",
      "time",
      "tel",
      "url",
    ]),
  ],
]);
const additional = new Map<string, string[]>([
  ["ol", ["start"]],
  ["th", ["align"]],
  ["td", ["align"]],
  ["input", ["type", "placeholder", "name", "value", "checked", "disabled"]],
  ["textarea", ["placeholder", "name", "value", "disabled"]],
  ["button", ["name", "type", "value", "disabled"]],
  ["a", ["href"]],
]);

function attributes(
  input: unknown,
  tag: string,
  path: string,
): VxElementNode["attrs"] {
  const attrs = record(input, path);
  const result: VxElementNode["attrs"] = {};
  for (const [name, value] of Object.entries(attrs)) {
    const at = path + "." + name;
    if (!common.has(name) && !additional.get(tag)?.includes(name)) {
      invalid(at, "unsupported attribute on " + tag);
    }
    if (name === "disabled" || name === "checked") {
      if (typeof value !== "boolean") return invalid(at, "expected bool");
      result[name] = value;
      continue;
    }
    if (name === "start") {
      if (
        typeof value !== "number" ||
        !Number.isInteger(value) ||
        value < -2147483648 ||
        value > 2147483647
      )
        return invalid(at, "expected i32");
      result[name] = value;
      continue;
    }
    const content = text(value, at);
    if (name === "align" && !["left", "center", "right"].includes(content))
      invalid(at, "expected left, center or right");
    if (name === "href") validateLink(content, at);
    if (name === "type" && !controlTypes.get(tag)?.has(content)) {
      invalid(at, "unsupported control type");
    }
    result[name] = content;
  }
  return result;
}

// HTMLFormElement exposes named controls directly, even when their names
// shadow the methods and collections used to reconcile the form itself.
const formProperties = new Set([
  "attributes",
  "childNodes",
  "getAttribute",
  "hasAttribute",
  "insertBefore",
  "localName",
  "nodeName",
  "nodeType",
  "ownerDocument",
  "remove",
  "removeAttribute",
  "setAttribute",
]);

function checkForm(nodes: VNode[], path: string): void {
  nodes.forEach((node, index) => {
    if (node.$variant !== "Element") return;
    const at = path + ".children[" + index + "]";
    if (node.tag === "form") invalid(at, "nested forms are invalid");
    if (["input", "textarea", "button"].includes(node.tag)) {
      for (const key of ["id", "name"]) {
        const value = node.attrs[key];
        if (typeof value === "string" && formProperties.has(value)) {
          invalid(at + ".attrs." + key, "control shadows form." + value);
        }
      }
    }
    checkForm(node.children, at);
  });
}

function validateLink(input: string, path: string): void {
  let parsed: URL;
  try {
    parsed = new URL(input, "https://voyd.invalid/");
  } catch {
    return invalid(path, "invalid link");
  }
  if (!["http:", "https:", "mailto:", "tel:"].includes(parsed.protocol)) {
    invalid(path, "unsupported link protocol");
  }
}

const eventTags = {
  click: ["button", "a"],
  input: ["input", "textarea"],
  submit: ["form"],
};

function events(input: unknown, tag: string, path: string): VxEvent[] {
  if (!Array.isArray(input)) return invalid(path, "expected an array");
  const names = new Set<string>();
  return Array.from(input, (item, index) => {
    const at = path + "[" + index + "]";
    const descriptor = record(item, at);
    const name = descriptor.event;
    if (name !== "click" && name !== "input" && name !== "submit") {
      return invalid(at, "unsupported event");
    }
    if (!eventTags[name].includes(tag))
      invalid(at, "invalid " + name + " event on " + tag);
    if (names.has(name)) invalid(at, "duplicate " + name + " event");
    if (
      !Object.hasOwn(descriptor, "message") ||
      descriptor.message === undefined
    ) {
      invalid(at, "missing event message");
    }
    names.add(name);
    return { event: name, message: descriptor.message };
  });
}

function record(input: unknown, path: string): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return invalid(path, "expected an object");
  }
  return input as Record<string, unknown>;
}

function text(input: unknown, path: string): string {
  if (typeof input !== "string") return invalid(path, "expected String");
  if (input.includes("\0"))
    invalid(path, "HTML cannot preserve a null character");
  return input;
}

function invalid(path: string, reason: string): never {
  throw new TypeError("vx-dom " + path + " – " + reason);
}

/** One representation of actual DOM attributes for both SSR and updates. */
export function domAttributes(node: VxElementNode): Record<string, string> {
  const attrs: Record<string, string> = {};
  for (const [key, value] of Object.entries(node.attrs)) {
    if (value === false || (node.tag === "textarea" && key === "value"))
      continue;
    attrs[key.replace("_", "-")] = value === true ? "" : String(value);
  }
  return attrs;
}
