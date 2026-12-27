import assert from "node:assert/strict";

// #region double
import { createSdk, grant } from "@voyd-lang/sdk";

const sdk = createSdk();
const program = await sdk.compile({
  source: "pub fn double(n: i32) -> i32 = n * 2",
});

if (program.success) {
  console.log(await program.run({ entryName: "double", args: [21] }));
} else {
  for (const { message, span } of program.diagnostics) {
    console.error(span.file, span.start, message);
  }
}
// #endregion
assert(program.success);

// #region project
const project = await sdk.compile({
  entryPath: "main.voyd",
  files: {
    "geometry.voyd": "pub fn area(w: i32, h: i32) -> i32 = w * h",
    "main.voyd": `use src::geometry::area
pub fn main() -> i32 = area(6, 7)`,
  },
});

if (project.success) {
  console.log(await project.run({ entryName: "main" })); // 42
}
// #endregion
assert(project.success);

// #region tests
const checked = await sdk.compile({
  source: `fn double(n: i32) -> i32 = n * 2

test "double":
  assert(double(21) == 42)`,
  includeTests: true,
});

if (checked.success) {
  const summary = await checked.runTests();
  console.log(summary.passed, summary.failed); // 1 0
}
// #endregion
assert(checked.success);

// #region analysis
import { createAnalysisSession } from "@voyd-lang/sdk/analysis";

const session = createAnalysisSession();
const snapshot = session.analyze({ source: "fn answer() = missing()" });
console.log(snapshot.diagnostics[0]?.message);
session.clear();
// #endregion
assert.match(snapshot.diagnostics[0].message, /missing/);

// #region output
const message = await sdk.compile({
  source: `pub fn main(): output::Output -> void
  print("hello")`,
});

if (message.success) {
  const call = { entryName: "main" };
  const lines: string[] = [];
  const grants = [grant.output((text) => lines.push(text))];
  console.log(message.inspect(call).missing);
  await message.run({ ...call, grants });

  const sandbox = sdk.sandbox({
    grants,
    limits: { timeoutMs: 2000, maxTasks: 8, maxOutputBytes: 4096 },
  });
  console.log((await sandbox.inspect(message, call)).missing); // []
  await sandbox.run(message, call);
  console.log(lines.join("")); // two lines of output
}
// #endregion
assert(message.success);

// #region operation
const counter = await sdk.compile({
  source: `@capability(id: "example.counter")
pub trait Counter
  fn read(self) -> i32

pub fn main(): Counter -> i32
  Counter::read() + 1`,
});

if (counter.success) {
  const read = grant.handler("example.counter.read", (control) =>
    control.resume(41),
  );
  console.log(await counter.run({ entryName: "main", grants: [read] }));
}
// #endregion
assert(counter.success);

// #region handlers
import { Database, type DatabaseHandlers } from "./generated/grants.js";

const handlers: DatabaseHandlers = {
  lookupByKey: (key) => key.toUpperCase(),
  lookupById: (id) => String(id),
};
const byKey = Database.lookupByKey(handlers.lookupByKey);
const all = grant.capability(Database, handlers);
// #endregion
assert(byKey && all);
