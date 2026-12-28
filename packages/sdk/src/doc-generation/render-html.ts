import { createHash } from "node:crypto";
import { micromark } from "micromark";
import type {
  DocumentationMember,
  DocumentationItem,
  DocumentationModel,
  ModuleDocumentationSection,
} from "./model.js";
import { icon, logo, orbit } from "./art.js";
import { navigation } from "./navigation.js";
import { styles } from "./styles.js";

/** Without a file name, keep the entire reference portable in one document. */
export const renderDocumentationHtml = ({
  model,
}: {
  model: DocumentationModel;
}) => renderDocumentationSite({ model }).content;

export function renderDocumentationSite({
  model,
  htmlFileName,
}: {
  model: DocumentationModel;
  htmlFileName?: string;
}) {
  const pages = new Map<string, string>();
  const modules = model.modules.length
    ? model.modules
    : [{ id: model.entryModule, items: [] }];
  const files = moduleFiles(model, htmlFileName);
  const links = new Map(
    modules.map(({ id }, position) => [
      id,
      files[position]
        ? "./" + encodeURIComponent(files[position])
        : "#module-" + position,
    ]),
  );
  const index = Array.from(links);
  const sections = modules.map((mod, position) =>
    renderModule({ mod, position, links, index }),
  );
  const sidebar = modules
    .map(({ id }, position) => {
      const name = relativeName(id, model.entryModule);
      return `${position === 1 ? "<h2>Modules</h2>" : ""}
      <a href="${escape(links.get(id)!)}" data-module="module-${position}" class="${name.includes("::") ? "nested" : ""}">
      ${icon(position ? "cube" : "book")}${position ? escape(name.split("::").at(-1)!) : "Overview"}</a>`;
    })
    .join("");
  const home = escape(links.get(modules[0].id)!);
  const search = JSON.stringify(index)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;");
  const page = (title: string, body: string) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; script-src 'sha256-${scriptHash}'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)} · Voyd API</title>
<style>${styles}</style>
</head>
<body>
<header>
  <div class="bar">
    <a class="brand" href="${home}">${logo}Voyd</a><span class="label">API Reference</span>
    <button class="search" aria-label="Search API" aria-haspopup="dialog">${icon("search")}<span>Search API…</span><kbd>/</kbd></button>
    <button class="theme" aria-label="Toggle color scheme">${icon("moon")}${icon("sun")}</button>
  </div>
</header>
<div class="layout">
  <nav class="modules" aria-label="Modules">
    <button aria-expanded="false">${icon("menu")}Modules</button>
    <div class="links">${sidebar}</div>
  </nav>
  <main>${body}</main>
</div>
<dialog aria-label="Search API">
  <form method="dialog">${icon("search")}<input type="search" aria-label="Search API" placeholder="Search modules and symbols" autofocus><button type="button">Esc</button></form>
  <div class="results"></div>
</dialog>
<template id="index">${search}</template>
<script type="module">${navigation}</script>
</body>
</html>
`;
  files.forEach((file, i) => {
    if (i) pages.set(file, page(modules[i].id, sections[i]));
  });
  return {
    content: page(
      modules[0].id,
      htmlFileName ? sections[0] : sections.join(""),
    ),
    pages,
  };
}

const scriptHash = createHash("sha256").update(navigation).digest("base64");

// Names come from public module paths, never source filesystem paths.
function moduleFiles(model: DocumentationModel, entry?: string) {
  if (!entry) return [];
  if (/[/\\]/.test(entry)) throw new Error("htmlFileName must be a file name");
  const used = new Set([entry.toLowerCase()]);
  const stem = entry.replace(/\.html?$/i, "");
  return model.modules.map(({ id }, i) => {
    if (!i) return entry;
    const slug = relativeName(id, model.entryModule)
      .replaceAll("::", ".")
      .replace(/[^a-zA-Z0-9_.-]/g, "_");
    let file = stem + "." + slug + ".html";
    for (let n = 2; used.has(file.toLowerCase()); n++)
      file = stem + "." + slug + "-" + n + ".html";
    used.add(file.toLowerCase());
    return file;
  });
}

const groups = {
  mod: "Modules",
  alias: "Type aliases",
  object: "Objects",
  union: "Unions",
  trait: "Traits",
  impl: "Implementations",
  const: "Constants",
  fn: "Functions",
};

const relativeName = (id: string, entry: string) =>
  id.startsWith(entry + "::") ? id.slice(entry.length + 2) : id;

function renderModule({
  mod,
  position,
  links,
  index,
}: {
  mod: ModuleDocumentationSection;
  position: number;
  links: Map<string, string>;
  index: [string, string][];
}) {
  const base = "module-" + position;
  const url = links.get(mod.id)!;
  const file = url.startsWith("#") ? "" : url;

  const toc: string[] = [];
  function link(id: string, name: string, level: string) {
    toc.push(`<a href="#${id}" class="${level}">${escape(name)}</a>`);
  }
  const title =
    !position && mod.id === "std" ? "Standard library" : escape(mod.id);
  function declaration(group: string, overloads: DocumentationItem[]) {
    const { name, kind } = overloads[0];
    if (kind === "mod") return moduleRow(overloads[0], mod.id, links);

    const id = group + "-" + anchorName(name);
    link(id, name, "symbol");
    const qualified = mod.id + "::" + name;
    index.push([qualified, file + "#" + id]);
    const members = Map.groupBy(
      overloads.flatMap((item) => item.members),
      (m) => m.name,
    );
    if (members.size) toc.push('<div class="members">');
    const details = Array.from(members, ([memberName, entries]) => {
      const anchor = id + "-" + anchorName(memberName);
      link(anchor, memberName, "member");
      index.push([qualified + "." + memberName, file + "#" + anchor]);
      return `<section id="${anchor}"><h4>${permalink(anchor, memberName)}</h4>${entries.map(member).join("")}</section>`;
    });
    if (members.size) toc.push("</div>");
    return `<article id="${id}"><h3>${permalink(id, name)}</h3>
      ${overloads.map(member).join("")}${details.join("")}</article>`;
  }
  const body = Object.entries(groups)
    .map(([kind, label]) => {
      const items = mod.items.filter((item) => item.kind === kind);
      if (!items.length) return "";
      const group = file ? kind : base + "-" + kind;
      link(group, label, "group");
      const entries = Array.from(
        Map.groupBy(items, (item) => item.name).values(),
        (overloads) => declaration(group, overloads),
      );
      return `<section id="${group}"><h2>${label}<small>${entries.length}</small></h2>${entries.join("")}</section>`;
    })
    .join("");
  const parent = mod.id.slice(0, mod.id.lastIndexOf("::"));
  const path =
    position && links.has(parent)
      ? `<a href="${escape(links.get(parent)!)}">${escape(parent)}</a> ${icon("arrow")} Module`
      : `${icon("cube")} ${escape(mod.id)}`;
  return `<div class="page" id="${base}">
    <div class="content">
      <div class="intro">${position ? "" : orbit}<div class="path">${path}</div>
      <h1>${title}</h1>${description(mod.documentation)}</div>
      ${body}
    </div>
    ${
      toc.length
        ? `<nav class="toc${mod.items.length > 1 ? " compact" : ""}" aria-label="On this page">
      <button aria-expanded="false">${icon("list")}On this page</button>
      <div class="links"><h2>${icon("list")}On this page</h2>${toc.join("")}</div>
    </nav>`
        : ""
    }
  </div>`;
}

// Encode punctuation without losing operator names or introducing ambiguous separators.
const anchorName = (name: string) =>
  name.replace(
    /[^a-zA-Z0-9_]/gu,
    (c) => "~" + c.codePointAt(0)!.toString(16) + "~",
  );

function moduleRow(
  item: DocumentationItem,
  parent: string,
  links: Map<string, string>,
) {
  const child = links.get(parent + "::" + item.name);
  const name = escape(item.name);
  const title = child ? `<a href="${escape(child)}">${name}</a>` : name;
  return `<div class="row"><span class="tile">${icon("cube")}</span>
    <div><strong>${title}</strong>${description(item.documentation)}</div>
    ${child ? icon("arrow") : ""}</div>`;
}

const permalink = (id: string, name: string) =>
  `<a href="#${id}">${escape(name)}${icon("link")}</a>`;

function member(item: DocumentationMember) {
  const parameters = item.parameterDocs?.map(
    ({ name, documentation }) =>
      `<dt><code>${escape(name)}</code></dt><dd>${description(documentation)}</dd>`,
  );
  const signature = escape(item.signature).replace(
    /\b(pub|fn|obj|impl|type|trait|let|union|for|self|[A-Z]\w*|[iuf]\d+|bool|void)\b/g,
    (token) =>
      /^[A-Z]|^[iuf]\d|^bool$|^void$/.test(token)
        ? `<b>${token}</b>`
        : `<em>${token}</em>`,
  );
  return `<pre><code>${signature}</code></pre>
    ${description(item.documentation)}
    ${parameters?.length ? `<dl>${parameters.join("")}</dl>` : ""}`;
}

const description = (text: string | undefined): string =>
  text ? `<div class="description">${micromark(text)}</div>` : "";

const escape = (text: string): string =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
