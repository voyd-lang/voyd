import { micromark } from "micromark";
import type { DocumentationMember, DocumentationModel } from "./model.js";

/** Render a portable, offline reference. Only the compiler's public names
 * enter the index. Markdown uses CommonMark's safe HTML and protocol policy. */
export const renderDocumentationHtml = ({
  model,
}: {
  model: DocumentationModel;
}): string => {
  const navigation = model.modules
    .map((mod, index) => `<a href="#module-${index}">${escape(mod.id)}</a>`)
    .join("\n");
  const sections = model.modules.map((mod, index) => {
    const items = mod.items.map((item, position) => {
      const anchor = `item-${index}-${position}`;
      return `<article id="${anchor}">
        <h3><a href="#${anchor}">${escape(item.name)}</a></h3>
        ${member(item)}
        ${item.members.map((entry) => `<section class="member">${member(entry)}</section>`).join("\n")}
      </article>`;
    });
    return `<section class="module" id="module-${index}">
      <h2>${escape(mod.id)}</h2>
      ${description(mod.documentation)}
      ${items.join("\n")}
    </section>`;
  });
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(model.entryModule)} · Voyd API</title>
<style>${styles}</style>
</head>
<body>
<nav aria-label="Modules">
  <a class="brand" href="#top">Voyd <span>API</span></a>
  ${navigation}
</nav>
<main id="top">
  <h1>API reference</h1>
  ${sections.join("\n")}
</main>
</body>
</html>
`;
};

const member = (item: DocumentationMember) => {
  const parameters = item.parameterDocs?.map(
    ({ name, documentation }) =>
      `<dt><code>${escape(name)}</code></dt><dd>${description(documentation)}</dd>`,
  );
  return `<pre><code>${escape(item.signature)}</code></pre>
    ${description(item.documentation)}
    ${parameters?.length ? `<dl>${parameters.join("\n")}</dl>` : ""}`;
};

const description = (text: string | undefined): string =>
  text ? `<div class="description">${micromark(text)}</div>` : "";

const escape = (text: string): string =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

const styles = `
:root { color-scheme: light dark; --ink: #182c32; --rule: #d6e0e1; --accent: #006c61; --paper: #fff; --code: #f1f6f6 }
@media(prefers-color-scheme:dark) {
  :root { --ink: #d5e3e3; --rule: #32474c; --accent: #6fe2c5; --paper: #10191d; --code: #19282e }
}
* { box-sizing: border-box }
body { margin: auto; padding: 0 4vw; max-width: 78rem; display: grid; grid-template-columns: 14rem minmax(0,1fr); gap: 4vw;
       color: var(--ink); background: var(--paper); font: 1rem/1.6 system-ui, sans-serif }
nav { padding: 2rem 0; position: sticky; top: 0; height: 100vh; overflow-y: auto; border-right: 1px solid var(--rule) }
nav a { display: block; padding: .15rem 0; overflow-wrap: anywhere }
a { color: var(--accent); text-underline-offset: .2em }
nav a, h3 a { text-decoration: none }
a:hover, a:focus-visible { text-decoration: underline }
.brand { font-weight: 800; margin-bottom: 1.2rem; font-size: 1.4rem; color: var(--ink); letter-spacing: -.04em }
.brand span { font-size: .8rem; color: var(--accent); letter-spacing: .08em }
main { padding: 2rem 0 5rem }
h1, h2, h3 { margin: 0 0 .9rem; line-height: 1.25; letter-spacing: -.035em; overflow-wrap: anywhere }
h1 { font-size: clamp(2rem, 5vw, 3.2rem) }
h2 { margin-top: 2.5rem; font-size: 1.7rem }
h3 { font-size: 1.25rem }
.module, article { scroll-margin-top: 1rem }
article { padding: 1.4rem 0; border-top: 1px solid var(--rule) }
article:target { border-color: var(--accent) }
.member { padding-left: 1rem; border-left: 2px solid var(--rule); margin-top: 1.25rem }
pre { white-space: pre-wrap; overflow-wrap: anywhere; background: var(--code); padding: .85rem; border-radius: .4rem; margin: .6rem 0 }
code { color: var(--accent); font: .92rem/1.55 ui-monospace, monospace }
.description { overflow-wrap: anywhere }
.description img { max-width: 100% }
.description p { margin: .5rem 0 }
dl { display: grid; grid-template-columns: minmax(4rem,auto) 1fr; gap: .5rem 1rem }
dt, dd { margin: 0; overflow-wrap: anywhere }
dd .description p { margin: 0 }
@media(max-width: 48rem) {
  body { display: block }
  nav { height: auto; position: static; padding: 1rem 0; border: 0; border-bottom: 1px solid var(--rule) }
  nav a { display: inline-block; margin-right: 1rem }
  .brand { display: block; margin-bottom: .4rem }
}
`;
