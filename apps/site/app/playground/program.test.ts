import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { createSdk } from "@voyd-lang/sdk/browser";
import { createSelfHostedCompiler } from "@voyd-lang/sdk/selfhost/browser";
import { expect, it } from "vitest";
import clock from "../../examples/clock.voyd?raw";
import counter from "../../../../packages/reference/examples/counter.voyd?raw";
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
    "use std::time::Clock\npub fn main(): Clock -> i64\n  Clock::system_now()";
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
    'pub fn main() -> i32\n  42\n\ntest "check"\n  assert(main() == 0)';
  expect(await send({ action: "test", source, optimize: true })).toMatchObject({
    kind: "tests",
    cases: [{ title: "check", failure: { line: 5 } }],
  });
  expect(await send(run("pub fn main() -> i32\n  mystery()"))).toMatchObject({
    kind: "failure",
    problems: [{ line: 2, column: 3 }],
  });
});

it("runs a typed counter and clears the preview after a failed rebuild", async () => {
  const send = worker();
  expect(await send(run(counter))).toEqual({
    kind: "view",
    initialModel: 0,
    withEvent: false,
    output: "",
  });
  const add: Request = {
    action: "call",
    entryName: "update",
    args: [0, { $variant: "Add" }],
  };
  expect(await send(add)).toMatchObject({ kind: "value", value: 1 });
  expect(
    await send({ action: "call", entryName: "view", args: [1] }),
  ).toMatchObject({
    kind: "value",
    value: { $variant: "Element", tag: "section" },
  });
  expect(await send(run("pub fn"))).toMatchObject({ kind: "failure" });
  expect(await send(add)).toMatchObject({ kind: "failure" });
});

it("round-trips the wiki model and typed input through the preview protocol", async () => {
  const send = worker();
  const response = await send(run(wiki));
  expect(response).toMatchObject({ kind: "view", withEvent: true });
  if (response.kind !== "view") throw Error("Expected a wiki preview.");
  const result = await send({
    action: "call",
    entryName: "update",
    args: [
      response.initialModel,
      { $variant: "EditTitle" },
      { event: "input", value: "First draft", checked: false },
    ],
  });
  expect(result).toMatchObject({
    kind: "value",
    value: { draft: { title: "First draft" } },
  });
  if (result.kind !== "value") throw Error("Expected a changed model.");
  expect(
    await send({ action: "call", entryName: "view", args: [result.value] }),
  ).toMatchObject({
    kind: "value",
    value: { $variant: "Element", tag: "section" },
  });
});

it("compiles the homepage route without granting a server capability", async () => {
  const result = await sdk.compile({ source: server });
  expect(result.diagnostics).toEqual([]);
  expect(result.success).toBe(true);
});
