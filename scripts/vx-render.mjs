import {
  additional,
  alignments,
  attributeTypes,
  common,
  controlTypes,
  documentElements,
  documentVoidTags,
  elements,
  eventTags,
  formControls,
  formProperties,
  imageProtocols,
  linkProtocols,
  linkRelations,
  loadingModes,
  styleProperties,
  voidTags,
} from "../packages/vx-dom/src/policy.ts";

// Generate the sparse field walk as well as the allowlists. A manually
// constructed VxAttrs needs exactly the same checks as a tag constructor.
export function rendererPolicy(documentFields) {
  // No body element takes both name and href. Keep name before content
  // on meta, and rel before href on link, without reordering body output.
  const names = [...attributeTypes.keys()].filter((name) => name !== "href");
  names.splice(names.indexOf("name") + 1, 0, "document", "href");
  const extra = documentFields
    .map((name) => attribute(name, "String", "doc"))
    .join("\n");
  const metadata = `  match attrs.document
    None: void
    Some { value: doc }:
${extra
  .split("\n")
  .map((line) => "    " + line)
  .join("\n")}`;
  return [
    member("body_tag", elements),
    member("empty_tag", [...voidTags, ...documentVoidTags]),
    member("form_control", formControls),
    member("shadows_form", formProperties),
    member("style_property", styleProperties),
    member("link_protocol", linkProtocols),
    member("image_protocol", imageProtocols),
    member("link_relation", linkRelations),
    member("alignment", alignments),
    member("loading_mode", loadingModes),
    pairs("control_type", controlTypes),
    pairs("supports_event", Object.entries(eventTags)),
    `fn write_attrs(~out: ByteBuffer, tag: String, {
  attrs: VxAttrs, in_form: bool, selected: Optional<bool>
}) -> Status
${names.map((name) => (name === "document" ? metadata : attribute(name, attributeTypes.get(name)))).join("\n")}
  if attrs.selected is None and (selected ?? false):
    out.extend(" selected".to_bytes())
  Ok { value: Unit {} }
`,
  ].join("\n\n");
}

function oneOf(key, values) {
  return [...values].map((s) => key + " == " + JSON.stringify(s)).join(" or ");
}

// Restrict long membership tests to the strings of the right byte length.
function member(name, values) {
  const groups = Map.groupBy(values, (value) => Buffer.byteLength(value));
  const body = [...groups]
    .sort(([a], [b]) => a - b)
    .map(([size, items]) => `    size == ${size}: ${oneOf("value", items)}`)
    .join("\n");
  return `fn ${name}(value: String) -> bool
  let size = value.byte_len()
  if
${body}
    else: false`;
}

function pairs(name, entries) {
  const groups = Map.groupBy(entries, ([, targets]) => oneOf("item", targets));
  return `fn ${name}(key: String, item: String) -> bool
  if
${[...groups]
  .map(
    ([test, group]) =>
      `    ${oneOf(
        "key",
        group.map(([key]) => key),
      )}: ${test}`,
  )
  .join("\n")}
    else: false`;
}

function attribute(name, type, source = "attrs") {
  const label = name === "html_for" ? "for" : name.replace("_", "-");
  const lines = [
    `  match ${source}.${name}`,
    "    None: void",
    "    Some { value }:",
  ];
  if (!common.has(name)) {
    const tags = [...additional, ...documentElements]
      .filter(([, names]) => names.includes(name))
      .map(([tag]) => tag);
    lines.push(
      `      if not (${oneOf("tag", tags)}):`,
      `        return Err { error: "unsupported attribute ${name} on " + tag }`,
    );
  }
  if (name === "draggable") {
    lines.push(
      '      out.extend((if value then: " draggable=\\"true\\"" else: " draggable=\\"false\\"").to_bytes())',
    );
  } else if (type === "bool") {
    lines.push(
      `      if ${name === "selected" ? "selected ?? value" : "value"}:`,
      `        out.extend(" ${label}".to_bytes())`,
    );
  } else if (type === "i32") {
    lines.push(`      out.extend(" ${label}=\\"\${value}\\"".to_bytes())`);
  } else {
    if (name === "id" || name === "name")
      lines.push(
        "      if in_form and form_control(tag) and shadows_form(value):",
        '        return Err { error: "control shadows form." + value }',
      );
    const write = `write_attr(~out, "${label}", value: value)?`;
    if (name === "value")
      lines.push(
        '      if tag != "select" and tag != "textarea":',
        `        ${write}`,
        "      else:",
        "        check_text(value)?",
      );
    else lines.push("      " + write);
  }
  return lines.join("\n");
}
