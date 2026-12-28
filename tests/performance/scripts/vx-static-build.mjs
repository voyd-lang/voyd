// Time complete processes in private copies of freshly installed starters.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { distribution } from "./vx-workload.mjs";
import { withPosts, compactShell } from "./vx-posts.mjs";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    samples: { type: "string", default: "7" },
    native: { type: "boolean" },
    output: { type: "string" },
  },
});
const count = Number(values.samples);
assert(Number.isSafeInteger(count) && count >= 1);
const projects = positionals.map((p) => resolve(p));
assert(projects.length, "Provide a freshly installed vx-static directory");
assert(process.env.npm_execpath, "Use npm run bench:vx:build");
const temp = mkdtempSync(join(tmpdir(), "voyd-build-"));
const reports = [];
try {
  for (const pages of [3, 100, 1000]) {
    const copies = projects.map((dir, i) =>
      prepare(dir, join(temp, pages + "-" + i), pages),
    );
    let expected, stylesheet;
    // Check the warmup before recording any samples. Alternate order and
    // always start with a clean dist, including for the incremental builder.
    for (let round = 0; round <= count; round++) {
      for (const item of round % 2 ? copies.toReversed() : copies) {
        const { copy, old, times } = item;
        const dist = join(copy, "dist");
        const time = (key, file, args) => {
          rmSync(dist, { recursive: true, force: true });
          const start = performance.now();
          execFileSync(file, args, { cwd: copy, stdio: "pipe" });
          const ms = performance.now() - start;
          if (round > 0) (times[key] ??= []).push(ms);
        };
        const npm = (key) =>
          time(key, process.execPath, [process.env.npm_execpath, "run", key]);
        const verify = (css) => {
          const files = readdirSync(dist)
            .filter((p) => p.endsWith(".html"))
            .sort();
          assert.equal(files.length, pages);
          const hash = createHash("sha256");
          for (const name of files) {
            const html = readFileSync(join(dist, name), "utf8");
            hash
              .update(name)
              .update("\0")
              .update(old ? compactShell(html) : html)
              .update("\0");
          }
          const digest = hash.digest("hex");
          expected ??= digest;
          assert.equal(digest, expected, copy);
          if (css) {
            const text = readFileSync(join(dist, "style.css"), "utf8");
            stylesheet ??= text;
            assert.equal(text, stylesheet);
          }
        };
        npm("compile");
        time("css", process.execPath, [
          join(copy, "node_modules/vite/bin/vite.js"),
          "build",
        ]);
        npm("build");
        verify(true);
        if (!old) {
          npm("releaseBuild");
          verify(true);
          if (values.native) {
            const runner = resolve(
              import.meta.dirname,
              "../../../native/target/release/voyd-native",
            );
            const grants = [
              "read_dir:public",
              "create_dir:dist",
              "read:dist",
              "write:dist",
              "rename:dist",
              "remove_file:dist",
            ];
            time("native", runner, [
              "app.wasm",
              ...grants.flatMap((s) => ["--grant", "fs." + s]),
            ]);
            verify(false);
          }
        }
      }
    }
    for (const { dir, copy, times, old } of copies) {
      const timings = Object.fromEntries(
        Object.entries(times).map(([k, ms]) => [k, distribution(ms)]),
      );
      reports.push({
        pages,
        project: dir,
        old,
        samples: count,
        bytes: statSync(join(copy, "app.wasm")).size,
        sha256: expected,
        ...timings,
      });
    }
    console.log(JSON.stringify(reports.slice(-copies.length)));
  }
  if (values.output)
    writeFileSync(values.output, JSON.stringify(reports, null, 2) + "\n");
} finally {
  rmSync(temp, { recursive: true, force: true });
}

function prepare(dir, copy, pages) {
  cpSync(dir, copy, {
    recursive: true,
    filter: (path) =>
      !["node_modules", "app.wasm", "dist", ".voyd-dev", ".git"].includes(
        basename(path),
      ),
  });
  symlinkSync(
    join(dir, "node_modules"),
    join(copy, "node_modules"),
    "junction",
  );
  for (const name of readdirSync(join(copy, "src"))) {
    if (!name.endsWith(".voyd")) continue;
    const file = join(copy, "src", name);
    writeFileSync(file, withPosts(readFileSync(file, "utf8"), pages));
  }
  const path = join(copy, "package.json");
  const pkg = JSON.parse(readFileSync(path, "utf8"));
  const old = pkg.scripts.build.includes("render.mjs");
  if (!old) {
    // Match the original Binaryen setting in addition to timing defaults.
    assert(pkg.scripts.build.includes("--opt-level voyd"));
    pkg.scripts.releaseBuild = pkg.scripts.build.replace(
      "--opt-level voyd",
      "--opt",
    );
    writeFileSync(path, JSON.stringify(pkg, null, 2) + "\n");
  }
  return { dir, copy, old, times: {} };
}
