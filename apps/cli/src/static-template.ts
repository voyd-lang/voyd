export const staticFiles = {
  "src/main.voyd": `use std::vx::all

pub obj Page { file: String, title: String, body: Html<String> }
obj Post { slug: String, title: String, date: String, text: String }

fn posts() -> Array<Post>
  [
    Post {
      slug: "first-ferry",
      title: "The first ferry",
      date: "October 18",
      text: "At six the ferry took a single passenger across the bay. By the time it came back, every gull in the harbor had joined the queue."
    },
    Post {
      slug: "driftwood",
      title: "A bench for two",
      date: "October 11",
      text: "We found the plank on the beach after a storm. Two stumps and four nails later, we had a place to sit and watch the next one roll in."
    }
  ]

fn article(post: Post) -> Html<String>
  <main>
    <a href="index.html">← All notes</a>
    <article>
      <small>{post.date}</small>
      <h1>{post.title}</h1>
      <p>{post.text}</p>
    </article>
  </main>

fn home(links: Array<Html<String>>) -> Page
  let title = "Salt & Pine"
  let body: Html<String> = <main>
    <small>A coastal journal</small>
    <h1>{title}</h1>
    <ul>{fragment(links)}</ul>
  </main>
  Page { file: "index.html", title, body }

pub fn pages() -> Array<Page>
  var site = Array<Page>()
  var links = Array<Html<String>>()
  for post in posts():
    let file = "\${post.slug}.html"
    let item: Html<String> = <li>
      <a href={file}>{post.title}</a>
      <small>{post.date}</small>
    </li>
    links.push(item)
    site.push(Page { file, title: post.title, body: article(post) })
  site.insert(home(links), at: 0)
  site

test "the journal has a home page and one page per post":
  let site = pages()
  assert(site.at(0).file == "index.html")
  assert(site.len() == posts().len() + 1)
`,
  "render.mjs": String.raw`import { cp, readFile, rm, writeFile } from "node:fs/promises";
import { runWasm } from "@voyd-lang/sdk/js-host";
import { renderNodeToString } from "@voyd-lang/vx-dom/server";

process.chdir(import.meta.dirname);
const wasm = await WebAssembly.compile(await readFile("app.wasm"));
const pages = await runWasm({ wasm, entryName: "pages", args: [] });
const template = await readFile("index.html", "utf8");

// Validate all pages before replacing the previous build.
const documents = new Map();
for (const { file, title, body } of pages) {
  if (!/^[a-z0-9-]+\.html$/.test(file) || documents.has(file)) {
    throw new Error("Invalid or duplicate output filename: " + file);
  }
  const text = renderNodeToString({ $variant: "Text", value: title });
  const html = template
    .replace("<!--title-->", () => text)
    .replace("<!--page-->", () => renderNodeToString(body));
  documents.set(file, html);
}
if (!documents.has("index.html")) throw new Error("Missing index.html");

await rm("dist", { recursive: true, force: true });
await cp("public", "dist", { recursive: true });
for (const [file, html] of documents) {
  await writeFile("dist/" + file, html, { flag: "wx" });
  console.log("dist/" + file);
}
`,
  "index.html": `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <link rel="icon" href="data:,">
    <link rel="stylesheet" href="style.css">
    <title><!--title--></title>
  </head>
  <body>
    <!--page-->
  </body>
</html>
`,
  "public/style.css": `body {
  margin: 0;
  background: #faf8f1;
  color: #103942;
  font: 1.25rem/1.6 Georgia, serif;
}
main { max-width: 34rem; margin: 12vh auto; padding: 0 1.5rem; }
h1 { margin: .25em 0 .6em; font-size: clamp(2.5rem, 8vw, 4.5rem); line-height: 1.05; }
article { margin-top: 3rem; }
small { font: 600 .8rem system-ui; color: #a43a1d; }
ul { list-style: none; padding: 0; }
li {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: baseline;
  gap: .5rem;
  border-top: 1px solid #c9cfc7;
  padding: 1.2rem 0;
}
a { color: inherit; text-underline-offset: .25em; }
a:hover { color: #a43a1d; }
`,
  "vite.config.js": `import { defineConfig } from "vite";

export default defineConfig({ appType: "mpa" });
`,
};
