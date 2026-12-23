const consoleSource = `fn greeting(name: String) -> String
  "Hello, \${name}!"

pub fn main(): output::Output -> void
  print(greeting("Voyd"))

test "greets a reader":
  assert(greeting("Ada") == "Hello, Ada!")
`;

const webSource = `use pkg::web::all
use std::vx::all

type UserRequest = { params: { id: i32 } }

fn greeting(name: String) -> String
  "Hello, \${name}!"

fn home() -> Html<String>
  <main>
    <h1>{greeting("Voyd")}</h1>
    <a href="/api/users/7">Read user 7</a>
  </main>

pub fn main(): HttpServer -> void
  serve(port: 3000) do:
    get("/") do:
      home()
    get("/favicon.ico") do:
      no_content()
    get("/api/users/:id") do(req: UserRequest):
      json({ id: req.params.id })

test "greets a reader":
  assert(greeting("Ada") == "Hello, Ada!")
`;

const vxSource = `use std::vx::all

pub union Msg
  Increment
  Reset

pub fn view(n: i32) -> Html<Msg>
  <main>
    <h1>Counter</h1>
    <p>{"\${n}"}</p>
    <button on_click={Msg::Increment {}}>Add one</button>
    <button on_click={Msg::Reset {}}>Reset</button>
  </main>

pub fn update(n: i32, msg: Msg) -> i32
  msg.match
    Increment: n + 1
    Reset: 0

test "reset clears the counter":
  let n = update(3, Msg::Increment {})
  assert(n == 4)
  assert(update(n, Msg::Reset {}) == 0)
`;

const browser = `import { runWasm } from "@voyd-lang/sdk/js-host";
import { createVoydVxAppRuntime, mountVxApp } from "@voyd-lang/vx-dom/browser";
import url from "./app.wasm?url";

const container = document.querySelector("#app");

async function start() {
  const wasm = await WebAssembly.compileStreaming(fetch(url));
  const host = { run: (options) => runWasm({ wasm, ...options }) };
  const app = createVoydVxAppRuntime({ host, initialModel: 0 });
  await mountVxApp({ container, app });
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
    <style>
      body { font: 1.1rem system-ui; max-width: 32rem; margin: 12vh auto; padding: 1rem; }
      p { font-size: 3rem; font-variant-numeric: tabular-nums; }
      button { font: inherit; padding: .5rem 1rem; margin-right: .5rem; }
    </style>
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
      dev: `${cli} --run --allow-output src`,
      build: `${cli} --opt --emit-wasm src > app.wasm`,
    }),
    instructions:
      "The dev command grants stdout. The build command writes app.wasm.",
  },
  "web-ssr": {
    files: { "src/main.voyd": webSource },
    scripts: (cli: string) => ({
      dev: `${cli} serve src`,
      build: `${cli} --opt --emit-wasm src > app.wasm`,
    }),
    instructions:
      "Open http://127.0.0.1:3000/ or request /api/users/7. Change ports with npm run dev -- --port 3001.",
  },
  "vx-spa": {
    files: {
      "src/main.voyd": vxSource,
      "client.js": browser,
      "index.html": index,
    },
    scripts: (cli: string) => ({
      compile: `${cli} --emit-wasm --opt src > app.wasm`,
      dev: "npm run compile && vite",
      build: "npm run compile && vite build",
      preview: "vite preview",
    }),
    instructions:
      "Recompile after editing src/main.voyd with npm run compile. Build a static site with npm run build.",
  },
};

/** In a checkout npm must link the workspace packages. Copying them would
 * make npm fetch their transitive Voyd dependencies from the registry. */
export const checkoutFiles = (template: keyof typeof templates) => ({
  ".npmrc": "install-links=false\n",
  ...(template === "vx-spa" && {
    "vite.config.js": `import { defaultClientConditions, defineConfig } from "vite";

export default defineConfig({
  resolve: { conditions: [...defaultClientConditions, "voyd-source"] },
});
`,
  }),
});
