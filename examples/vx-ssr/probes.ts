import assert from "node:assert/strict";
import { createSdk } from "@voyd-lang/sdk";
import { src } from "./host.js";

const sdk = createSdk();
const roots = { src };
const imports = `use std::vx::ssr
use src::routes::Route
use src::pages::{ feed, profile }
use src::pages::profile::server::load as people
`;

async function probe(label: string, body: string, error?: RegExp) {
  const result = await sdk.check({ roots, source: imports + body });
  const message = result.diagnostics.map((d) => d.message).join("\n");
  console.log(label, message || "accepted");
  if (error) assert.match(message, error);
  else assert.equal(message, "");
}

const call = (loader: string) => `
pub fn main() -> i32
  let loads = ssr::loader(profile::page(), ${loader})
  1`;
await probe(
  "wrong data",
  call("(r: Route::Profile) => feed::Data { headline: r.user }"),
  /profile::Data but found .*feed::Data/,
);
await probe(
  "wrong route",
  call('(r: Route::Media) => profile::Data { name: r.user, bio: "" }'),
  /Incompatible function parameter .*Route::Profile/,
);
const forward = `
pub fn main(): people::Directory -> profile::Data
  let loads = ssr::loader(profile::page(), people::fetch)
  with ssr::CurrentLocation = ssr::PageLocation { path: "/people/ada", query: "", params: [] }
    loads.run(Route::Profile { user: "ada" })`;
await probe("open loader", forward);
await probe(
  "missing effect",
  forward.replace("people::Directory", "()"),
  /Directory is outside/,
);
await probe(
  "union as a generic bound",
  `fn path<R: Route>(r: R) -> String = r.url()
pub fn main() -> String = path(Route::Profile { user: "ada" })`,
  /does not implement .*Route/,
);

const array = `
pub fn main() -> i32
  let pages = [feed::page(), profile::page()]
  pages.len()`;
await probe("mixed array", array);
await probe(
  "uniform init",
  array.replace(
    "pages.len()",
    'pages.at(0).init(feed::Data { headline: "test" })\n  pages.len()',
  ),
  /Invalid arguments .*\.init/,
);

// V-542. The caller must account for Sleep with either update signature.
const example = `use std::time
union Event
  Deliver { apply: fn(): time::Sleep -> void }
fn collect(callback: fn(Event): (open) -> void): (open) -> void
  callback(Event::Deliver { apply: () => time::sleep(1i64) })
fn update(msg: Event) -> void
  match msg
    Deliver { apply }: apply()
pub fn main(): () -> void = collect(update)`;
await probe("inferred update", example, /Sleep is outside/);
await probe(
  "declared caller",
  example.replace("main(): ()", "main(): time::Sleep"),
);
await probe(
  "unused field",
  example.replace("Deliver { apply }: apply()", "Deliver: void"),
);
await probe(
  "explicit update",
  example.replace("msg: Event)", "msg: Event): time::Sleep"),
  /Sleep is outside/,
);
