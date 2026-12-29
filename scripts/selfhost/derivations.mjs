// node --conditions=voyd-source --import tsx scripts/selfhost/derivations.mjs BEFORE.wasm AFTER.wasm
import assert from "node:assert/strict";
import { cpus } from "node:os";
import { loadSelfHostedCompiler } from "@voyd-lang/sdk/selfhost";
import { runWasm } from "@voyd-lang/sdk/js-host";
import { median } from "../../apps/benchmarks/runner/stats.mjs";

const [, , before, after] = process.argv;
assert(before && after, "Pass the baseline and candidate stage3.wasm paths");
const entryPath = "/src/main.voyd";
const list = (n, f) => Array.from({ length: n }, (_, i) => f(i));
const project = (source, value) => ({
  options: { entryPath, files: { [entryPath]: source + "\n" } },
  value,
});

function objects(derive, count, width, initial = 0, edit = false) {
  const declarations = derive
    ? [
        `derive Sum for obj T
  impl T
    fn sum(self) -> i32
      var n = ${initial}
      each f in T.fields:
        n += self.$f
      n`,
      ]
    : [];
  const calls = list(count, (i) => {
    const fields = list(width, (j) =>
      edit && i === 0 && j === 0 ? "changed" : "v" + j,
    );
    if (derive) declarations.push("@derive(Sum)");
    declarations.push(
      `obj Obj${i} { ${fields.map((f) => f + ": i32").join(", ")} }`,
    );
    if (!derive)
      declarations.push(`impl Obj${i}
  fn sum(self) -> i32
    var n = ${initial}
${fields.map((f) => "    n += self." + f).join("\n")}
    n`);
    return `Obj${i} { ${fields.map((f) => f + ": 1").join(", ")} }.sum()`;
  });
  declarations.push("pub fn main() -> i32 = " + calls.join(" + "));
  return project(declarations.join("\n"), count * (width + initial));
}

function variants(derive) {
  const names = list(96, (i) => "Case" + i);
  const methods = derive
    ? `    each V in T.variants:
      fn $snake_case(V.name)() -> T = T::$V {}`
    : names
        .map((n) => `  fn ${n.toLowerCase()}() -> Event = Event::${n} {}`)
        .join("\n");
  const template = derive
    ? "derive Factories for union T\n  impl T\n" +
      methods +
      "\n@derive(Factories)\n"
    : "";
  const decl = "union Event\n  " + names.join("\n  ");
  const impl = derive ? "" : "\nimpl Event\n" + methods;
  return project(
    template +
      decl +
      impl +
      "\npub fn main() -> i32\n  var n = 0\n" +
      names
        .map((n) => `  if Event::${n.toLowerCase()}() is ${n}:\n    n += 1`)
        .join("\n") +
      "\n  n",
    names.length,
  );
}

function nested(derive) {
  const method = "fn size(self) -> i32 = self.item.size()";
  const declarations = [
    "trait Size\n  fn size(self) -> i32\nimpl Size for i32\n  fn size(self) -> i32 = self",
  ];
  if (derive)
    declarations.push(
      "derive Size for obj T\n  requires Size\n  impl Size for T\n    " +
        method,
    );
  let value = "42",
    type = "i32";
  for (let i = 0; i < 12; i++) {
    const box = "Box" + i;
    if (derive) declarations.push("@derive(Size)");
    declarations.push(`obj ${box}<A> { item: A }`);
    if (!derive)
      declarations.push(`impl<A: Size> Size for ${box}<A>\n  ${method}`);
    type = box + "<" + type + ">";
    value = type + " { item: " + value + " }";
  }
  declarations.push("pub fn main() -> i32 = " + value + ".size()");
  return project(declarations.join("\n"), 42);
}

console.log(process.version, cpus()[0].model);
const lanes = [
  [before, false],
  [after, false],
  [after, true],
];
const cases = [
  [
    "ordinary",
    () =>
      project(
        "pub fn main() -> i32\n  var n = 0\n  for x in [10, 12, 20]:\n    n += x\n  n",
        42,
      ),
  ],
  ["64 objects", (d) => objects(d, 64, 4)],
  ["128 fields", (d) => objects(d, 1, 128)],
  ["96 variants", variants],
  ["12 nested", nested],
  ["edit implementation", (d, v) => objects(d, 64, 4, v)],
  ["edit field", (d, v) => objects(d, 64, 4, 0, !!v)],
];
for (const [name, fixture] of cases) {
  const edit = name.startsWith("edit");
  const rows = await Promise.all(
    lanes.map(async ([path, derive]) => ({
      sdk: await loadSelfHostedCompiler(path, {
        compilerCache: edit ? "memory" : "none",
      }),
      versions: [fixture(derive, 0), fixture(derive, 1)],
      times: [],
      size: 0,
    })),
  );
  for (let round = 0; round < 12; round++) {
    for (let i = 0; i < 3; i++) {
      const row = rows[(i + round) % 3];
      const { options, value } = row.versions[round % 2];
      const start = performance.now();
      const result = await row.sdk.compile(options);
      const ms = performance.now() - start;
      if (!result.success)
        throw Error(JSON.stringify(result.diagnostics.slice(0, 2)));
      if (round >= 3) row.times.push(ms);
      row.size = result.wasm.byteLength;
      if (edit || round === 0)
        assert.equal(
          await runWasm({ wasm: result.wasm, entryName: "main" }),
          value,
        );
    }
  }
  console.log(
    name,
    rows
      .map((r) => median(r.times).toFixed(2) + " ms / " + r.size + " B")
      .join(" | "),
  );
}
