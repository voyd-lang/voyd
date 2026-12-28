import {
  additional,
  attributeTypes,
  common,
  controlTypes,
  documentElements,
  documentVoidTags,
  linkRelations,
  elements,
  eventTags,
  styleProperties,
  voidTags,
} from "../../vx-dom/src/policy.ts";

// Reference tables, Voyd constructors and the server renderers all use
// the same policy. Preserve the tables in Markdown for offline readers.
export function renderVxPolicy(markdown) {
  const shared = names(eventTags.keydown);
  const families = new Map();
  const specific = new Map();
  for (const [event, tags] of Object.entries(eventTags)) {
    const targets = names(tags);
    const groups = targets === shared ? families : specific;
    const label = targets === shared ? eventFamily(event) : targets;
    const list = groups.get(label) ?? [];
    list.push("on_" + event);
    groups.set(label, list);
  }
  const sections = {
    elements: [
      "| Purpose | Supported elements |",
      "| --- | --- |",
      ...elementGroups(),
      "",
      "The void elements " +
        names(voidTags) +
        " accept no children. Every tag accepts an optional string `key` and these common attributes.",
      "",
      "| Value type | Common attributes |",
      "| --- | --- |",
      ...["String", "i32", "bool"].map((type) =>
        row(
          code(type),
          names(
            [...common].filter((name) => attributeTypes.get(name) === type),
          ),
        ),
      ),
      "",
      "| Element | Additional attributes |",
      "| --- | --- |",
      ...[...additional]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([tag, attrs]) =>
          row(
            code(tag),
            attrs
              .map((name) => code(name + ": " + attributeTypes.get(name)))
              .join(", "),
          ),
        ),
      "",
      ...[...controlTypes].map(
        ([tag, values]) =>
          "For " + code(tag) + ", `type` accepts " + names(values) + ".\n",
      ),
      "Allowed style properties are " +
        names([...styleProperties].sort()) +
        ".",
    ],
    documents: [
      "| Document element | Additional string attributes |",
      "| --- | --- |",
      ...[...documentElements].map(([tag, attrs]) =>
        row(code(tag), names(attrs) || "None"),
      ),
      "",
      "The void elements " +
        names(documentVoidTags) +
        " accept no children. For `link`, `rel` accepts " +
        names(linkRelations) +
        ".",
    ],
    events: [
      "These bindings are available on " + shared + ".",
      "",
      "| Event family | Labels |",
      "| --- | --- |",
      ...[...families].map(([family, events]) => row(family, names(events))),
      "",
      "The following events have their own element lists.",
      "",
      "| Event labels | Elements |",
      "| --- | --- |",
      ...[...specific].map(([tags, events]) => row(names(events), tags)),
    ],
  };
  return markdown.replace(
    /(<!-- vx: (\w+) -->)\n[\s\S]*?\n(<!-- \/vx -->)/g,
    (_, start, key, end) => [start, "", ...sections[key], "", end].join("\n"),
  );
}

function eventFamily(name) {
  if (/pointer/.test(name)) return "Pointer";
  if (/^key/.test(name)) return "Keyboard";
  if (/^(focus|blur)$/.test(name)) return "Focus";
  if (/^(drag|drop)/.test(name)) return "Drag and drop";
  return "Mouse and wheel";
}

function elementGroups() {
  const groups = {
    "Page structure":
      "main header nav section article aside footer address div h1 h2 h3 h4 h5 h6",
    Text: "p a span strong em small b i s del mark sub sup time br hr abbr cite q blockquote",
    Code: "pre code kbd samp",
    Lists: "ol ul li dl dt dd",
    Tables: "table caption thead tbody tfoot tr th td",
    Media: "figure figcaption img canvas",
    Controls:
      "details summary form fieldset legend label input textarea select optgroup option button progress output",
  };
  const remaining = new Set(elements);
  const rows = Object.entries(groups).map(([label, line]) => {
    const tags = line.split(" ");
    for (const tag of tags)
      if (!remaining.delete(tag))
        throw Error("Unknown or duplicate VX tag " + tag);
    return row(label, names(tags));
  });
  if (remaining.size) throw Error("Document VX elements " + names(remaining));
  return rows;
}

const code = (item) => "`" + item + "`";
const names = (values) => [...values].map(code).join(", ");
const row = (first, second) => "| " + first + " | " + second + " |";
