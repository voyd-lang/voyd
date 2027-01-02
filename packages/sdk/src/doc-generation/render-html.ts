import { createHash } from "node:crypto";
import { micromark } from "micromark";
import type {
  DocumentationMember,
  DocumentationItem,
  DocumentationModel,
  ModuleDocumentationSection,
} from "./model.js";
import { icon, logo } from "./art.js";
import { navigation } from "./navigation.js";
import { styles } from "./styles.js";

/** Without a file name, keep the entire reference portable in one document. */
export const renderDocumentationHtml = ({
  model,
}: {
  model: DocumentationModel;
}) => renderDocumentationSite({ model }).content;

/** Unstable. Render a linked reference from public modules in navigation order. */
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
  // Build destinations before formatting any signatures, including forward references.
  const destinations = new Map<string, string>();
  for (const mod of modules) {
    const url = links.get(mod.id)!;
    for (const item of mod.items) {
      if (item.kind === "mod") continue;
      const id = sectionId(url, item.kind) + "-" + anchorName(item.name);
      destinations.set(mod.id + "::" + item.name, pageFile(url) + "#" + id);
    }
  }
  const index = Array.from(links);
  const sections = modules.map((mod, position) =>
    renderModule({ mod, position, links, destinations, index }),
  );
  const rootOf = (id: string) => {
    while (id.includes("::")) {
      const parent = id.slice(0, id.lastIndexOf("::"));
      if (!links.has(parent)) break;
      id = parent;
    }
    return id;
  };
  const roots = modules.filter(({ id }) => id === rootOf(id));
  const entries = modules.map(({ id }, position) => {
    const root = rootOf(id);
    const top = id === root;
    const name = relativeName(id, root);
    const label =
      top && roots.length === 1
        ? "Overview"
        : top
          ? id
          : name.split("::").at(-1)!;
    const style = top ? "root" : name.includes("::") ? "nested" : "";
    const html = `<a href="${escape(links.get(id)!)}" data-module="module-${position}" class="${style}">
      ${icon(top ? "book" : "cube")}${escape(label)}</a>`;
    return { root, top, html };
  });
  const sidebar = (title: string) => {
    const active = rootOf(title);
    const libraries = entries.filter((item) => item.top);
    const children = entries.filter(
      (item) => !item.top && (!htmlFileName || item.root === active),
    );
    return (
      libraries.map((item) => item.html).join("") +
      (children.length ? "<h2>Modules</h2>" : "") +
      children.map((item) => item.html).join("")
    );
  };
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
    <div class="links">${sidebar(title)}</div>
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

const pageFile = (url: string) => (url.startsWith("#") ? "" : url);
const sectionId = (url: string, name: string) =>
  url.startsWith("#") ? url.slice(1) + "-" + name : name;

function renderModule({
  mod,
  position,
  links,
  destinations,
  index,
}: {
  mod: ModuleDocumentationSection;
  position: number;
  links: Map<string, string>;
  destinations: Map<string, string>;
  index: [string, string][];
}) {
  const base = "module-" + position;
  const url = links.get(mod.id)!;
  const file = pageFile(url);

  const toc: string[] = [];
  function link(id: string, name: string, level: string) {
    toc.push(`<a href="#${id}" class="${level}">${escape(name)}</a>`);
  }
  // A module can document a shared type parameter with a Markdown heading.
  const topics = new Map<string, string>();
  const introduction = description(mod.documentation).replace(
    /<h2>([\p{L}_][\p{L}\p{N}_]*)<\/h2>/gu,
    (heading, name: string) => {
      if (topics.has(name)) return heading;
      const id = sectionId(url, "doc-" + anchorName(name));
      topics.set(name, "#" + id);
      link(id, name, "group");
      index.push([mod.id + " · " + name, file + "#" + id]);
      return `<h2 id="${id}">${escape(name)}</h2>`;
    },
  );
  const renderMember = (item: DocumentationMember) =>
    member(item, destinations, topics);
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
      return `<section id="${anchor}"><h4>${permalink(anchor, memberName)}</h4>${entries.map(renderMember).join("")}</section>`;
    });
    if (members.size) toc.push("</div>");
    return `<article id="${id}"><h3>${permalink(id, name)}</h3>
      ${overloads.map(renderMember).join("")}${details.join("")}</article>`;
  }
  const body = Object.entries(groups)
    .map(([kind, label]) => {
      const items = mod.items.filter((item) => item.kind === kind);
      if (!items.length) return "";
      const group = sectionId(url, kind);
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
  return `<div class="page" id="${base}" data-path="${escape(mod.id)}">
    <div class="content">
      <div class="intro"><div class="path">${path}</div>
      <h1>${title}</h1>${introduction}</div>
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
  const child = links.get(
    item.references?.[0]?.target ?? parent + "::" + item.name,
  );
  const name = escape(item.name);
  const title = child ? `<a href="${escape(child)}">${name}</a>` : name;
  return `<div class="row"><span class="tile">${icon("cube")}</span>
    <div><strong>${title}</strong>${description(item.documentation?.split(/\n## /, 1)[0])}</div>
    ${child ? icon("arrow") : ""}</div>`;
}

const permalink = (id: string, name: string) =>
  `<a href="#${id}">${escape(name)}${icon("link")}</a>`;

function member(
  item: DocumentationMember,
  destinations: Map<string, string>,
  topics: Map<string, string>,
) {
  const parameters = item.parameterDocs?.map(
    ({ name, documentation }) =>
      `<dt><code>${escape(name)}</code></dt><dd>${description(documentation)}</dd>`,
  );
  let signature = "";
  let offset = 0;
  for (const { start, end, target } of item.references ?? []) {
    const name = item.signature.slice(start, end);
    const href = target ? destinations.get(target) : topics.get(name);
    if (!href) continue;
    signature += highlight(item.signature.slice(offset, start));
    signature += `<a href="${escape(href)}" title="${escape(target ?? "Type parameter " + name)}">${escape(name)}</a>`;
    offset = end;
  }
  signature += highlight(item.signature.slice(offset));
  return `<pre><code>${signature}</code></pre>
    ${description(item.documentation)}
    ${parameters?.length ? `<dl>${parameters.join("")}</dl>` : ""}`;
}

const highlight = (text: string) =>
  escape(text).replace(
    /\b(pub|fn|obj|impl|type|trait|let|union|for|self|[A-Z]\w*|[iuf]\d+|bool|void)\b/g,
    (token) =>
      /^[A-Z]|^[iuf]\d|^bool$|^void$/.test(token)
        ? `<b>${token}</b>`
        : `<em>${token}</em>`,
  );

const description = (text: string | undefined): string =>
  text ? `<div class="description">${micromark(text)}</div>` : "";

const escape = (text: string): string =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
