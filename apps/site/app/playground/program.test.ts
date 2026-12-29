import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { createSdk } from "@voyd-lang/sdk/browser";
import { createSelfHostedCompiler } from "@voyd-lang/sdk/selfhost/browser";
import { expect, it } from "vitest";
import clock from "../../examples/clock.voyd?raw";
import labels from "../../examples/labels.voyd?raw";
import server from "../../examples/server.voyd?raw";
import values from "../../../../packages/reference/examples/values.voyd?raw";
import wiki from "../../examples/wiki/wiki.voyd?raw";
import { createSession } from "./program";
import type { Request } from "./protocol";

const stage = process.env.VOYD_SELFHOST_COMPILER;
const sdk = stage
  ? createSelfHostedCompiler({
      compiler: await readFile(stage),
      runtime: await readFile(join(dirname(stage), "runtime.wasm")),
    })
  : createSdk();

// Mirror the worker message boundary. No application may depend on state that
// is invisible to structured clone, such as a prototype or a symbol property.
function worker() {
  const send = createSession(sdk);
  return async (request: Request) =>
    structuredClone(await send(structuredClone(request)));
}
const run = (source: string) =>
  ({ action: "run", source, optimize: false }) as const;

it("displays values and captured output from the bundled examples", async () => {
  const send = worker();
  expect(await send(run(values))).toMatchObject({ kind: "value", value: 42 });
  expect(await send(run(clock))).toMatchObject({
    kind: "value",
    value: 86400n,
  });
  expect(await send(run(labels))).toMatchObject({
    kind: "value",
    output: "Distance: 42 miles\n",
  });
});

it("denies ambient clock access and identifies the attempted operation", async () => {
  const send = worker();
  const source =
    "use std::time::Time\npub fn main(): Time -> i64\n  Time::system_now()";
  expect(await send(run(source))).toMatchObject({
    kind: "failure",
    problems: [
      { line: 3, message: expect.stringContaining("voyd.std.time.system_now") },
    ],
  });
});

it("links compile errors and native test failures to their editor lines", async () => {
  const send = worker();
  const source =
    'pub fn main() -> i32\n  42\n\ntest "check":\n  assert(main() == 0)';
  expect(await send({ action: "test", source, optimize: true })).toMatchObject({
    kind: "tests",
    cases: [{ title: "check", failure: { line: 5 } }],
  });
  expect(await send(run("pub fn main() -> i32\n  mystery()"))).toMatchObject({
    kind: "failure",
    problems: [{ line: 2, column: 3 }],
  });
});

it("supports a portable preview and clears it after a failed rebuild", async () => {
  const send = worker();
  const portable = `
use std::vx::all
pub fn init() -> String = ""
pub fn view(query: String) -> portable::Html<String>
  portable::on<String>(<input value={query} />, event: "input", message: "search")
pub fn update(query: String, msg: String, input: portable::Input) -> String
  if msg == "search" then: input.value else: query
`;
  expect(await send(run(portable))).toEqual({
    kind: "view",
    initialModel: "",
    withEvent: true,
    output: "",
  });
  const search: Request = {
    action: "call",
    entryName: "update",
    args: ["", "search", { event: "input", value: "F", checked: false }],
  };
  expect(await send(search)).toMatchObject({ kind: "value", value: "F" });
  expect(
    await send({ action: "call", entryName: "view", args: ["F"] }),
  ).toMatchObject({
    kind: "value",
    value: { $variant: "Element", tag: "input" },
  });
  expect(await send(run("pub fn"))).toMatchObject({ kind: "failure" });
  expect(await send(search)).toMatchObject({ kind: "failure" });
});

it("passes only compiled instructions for the managed wiki and keeps the worker available", async () => {
  const send = worker();
  const response = await send(run(wiki));
  expect(response).toMatchObject({ kind: "view", output: "" });
  if (response.kind !== "view" || !("module" in response))
    throw Error("Expected a managed wiki.");
  expect(
    WebAssembly.Module.exports(response.module).some(
      (item) => item.name === "main",
    ),
  ).toBe(true);
  expect(response).not.toHaveProperty("initialModel");
  expect(await send(run(values))).toMatchObject({ kind: "value", value: 42 });
  expect(await send({ ...run(wiki), action: "test" })).toMatchObject({
    kind: "tests",
    cases: [
      {
        failure: undefined,
        title: expect.stringContaining("save applies changes"),
      },
    ],
  });
});

it("compiles the homepage route without granting a server capability", async () => {
  const result = await sdk.compile({ source: server });
  expect(result.diagnostics).toEqual([]);
  expect(result.success).toBe(true);
});
