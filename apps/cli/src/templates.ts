import { ssrTemplate } from "./ssr-template.js";
import { staticFiles, staticScripts } from "./static-template.js";
import { vxInstructions } from "./vx-template.js";

const consoleSource = `fn greeting(name: String) -> String
  "Hello, \${name}!"

pub fn main(): output::Output -> void
  print(greeting("Voyd"))

test "greets a reader"
  assert(greeting("Ada") == "Hello, Ada!")
`;

const webSource = `use pkg::web::all
use pkg::vx::static::all
use pkg::vx::portable

type UserRequest = { params: { id: i32 } }

fn greeting(name: String) -> String
  "Hello, \${name}!"

fn home() -> Html
  <main>
    <h1>{greeting("Voyd")}</h1>
    <a href="/api/users/7">Read user 7</a>
  </main>

pub fn main(): HttpServer -> void
  serve(port: 3000) do:
    get("/") do:
      portable::snapshot(home())
    get("/favicon.ico") do:
      no_content()
    get("/api/users/:id") do(req: UserRequest):
      json({ id: req.params.id })

test "greets a reader"
  assert(greeting("Ada") == "Hello, Ada!")
`;

const vxSource = `use pkg::vx::all

@derive(Messages)
pub union Msg
  Increment
  Reset

fn init() -> i32 = 0

fn view(n: i32) -> Html
  <main class="prose mx-auto mt-24 px-6">
    <h1>Counter</h1>
    <p class="text-5xl tabular-nums">{"\${n}"}</p>
    <button class="rounded-lg bg-teal-700 px-4 py-2 text-white hover:bg-teal-800" on_click={() => Msg::increment()}>Add one</button>
    <button class="ml-2 rounded-lg border px-4 py-2" on_click={() => Msg::reset()}>Reset</button>
  </main>

fn update(n: i32, msg: Msg) -> i32
  msg.match
    Increment: n + 1
    Reset: 0

pub fn main(): AppRuntime -> void
  run(init: init, update: update, view: view)

test "reset clears the counter"
  let n = update(3, Msg::Increment {})
  assert(n == 4)
  assert(update(n, Msg::Reset {}) == 0)
`;

const browser = `import { mountVxProgram } from "@voyd-lang/vx-dom/browser";
import url from "./app.wasm?url";

const container = document.querySelector("#app");

async function start() {
  const program = await WebAssembly.compileStreaming(fetch(url));
  const app = mountVxProgram({ container, program });
  if (import.meta.hot) import.meta.hot.dispose(() => app.dispose());
  await app.outcome;
}

start().catch((error) => {
  container.textContent = error.message;
  console.error(error);
});
`;

const index = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <link rel="icon" href="data:,">
    <title>Voyd counter</title>
    <link rel="stylesheet" href="style.css">
  </head>
  <body>
    <div id="app"></div>
    <script type="module" src="./client.js"></script>
  </body>
</html>
`;

export const templates = {
  console: {
    files: { "src/main.voyd": consoleSource },
    scripts: (cli: string) => ({
      dev: `${cli} run src --grant output`,
      build: `${cli} build src --opt --out app.wasm`,
    }),
    instructions:
      "The dev command grants stdout. The build command writes app.wasm.",
  },
  "web-ssr": {
    files: { "src/main.voyd": webSource },
    scripts: (cli: string) => ({
      dev: `${cli} serve src`,
      build: `${cli} build src --opt --out app.wasm`,
    }),
    instructions:
      "Open http://127.0.0.1:3000/ or request /api/users/7. Change ports with npm run dev -- --port 3001.",
  },
  "vx-ssr": ssrTemplate,
  "vx-spa": {
    files: {
      "src/main.voyd": vxSource,
      "client.js": browser,
      "index.html": index,
    },
    scripts: (cli: string) => ({
      compile: `${cli} build src --opt --out app.wasm`,
      dev: "npm run compile && vite",
      build: "npm run compile && vite build",
      preview: "vite preview",
    }),
    instructions:
      "Edit `init`, `update` and `view` in `src/main.voyd`. Add actions to the `Msg` union. " +
      "`@derive(Messages)` gives each action a sender. Calling `Msg::increment()` in a handler " +
      "posts `Msg::Increment {}`. VX passes the message and the current count to `update`.\n\n" +
      "Enable optional browser services in client.js. Build with npm run build.\n" +
      vxInstructions(false),
  },
  "vx-static": {
    files: staticFiles,
    scripts: staticScripts,
    instructions: `
Start in \`src/journal.voyd\`. Edit \`posts()\` to change the content, \`Document\`
to change the layout and \`generate_site()\` to add routes. Pass each complete
HTML document to \`site.add(file, document)\`. Use lowercase letters, digits and
hyphens for each slug. Keep one \`index.html\` page.

\`src/main.voyd\` connects the \`main\` and \`dev\` entry points to the publisher.
\`src/lib/site.voyd\` belongs to this project. Its \`site.render()\` method checks
the routes and renders the entire site in memory. The publisher replaces
changed files by renaming a temporary file, then removes obsolete pages
listed in \`.voyd-pages\`. Keep that manifest between builds. A new route cannot overwrite
an unrelated file. Use a single build per directory. If a build is interrupted,
check for a leftover \`.voyd-next\` file before retrying.

Run \`npm run dev\` to serve \`.voyd-dev/\`. Use \`npm run build\` for \`dist/\` and
\`npm run preview\` to check the result. The scripts select independent profiles
from \`grants.json\`. Add any content permissions to the profiles that need
them. Tests start with no grants. Only the production build lists \`public/\` to check
for conflicts. Vite compiles \`style.css\` and copies assets from
\`public/\`. Reserve top-level HTML, \`style.css\` and \`.voyd-*\` for the build.
Deploy the HTML, CSS and assets in \`dist/\`. Readers need no JavaScript or Wasm.
${vxInstructions(true)}`,
  },
};

/** In a checkout npm must link the workspace packages. Copying them would
 * make npm fetch their transitive Voyd dependencies from the registry. */
export const checkoutFiles = { ".npmrc": "install-links=false\n" };
