// Exercise the same compiled application with CLI-selected providers and a
// linked, host-owned database. Never open a production directory in this test.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "voyd-storage-adapter-"));
const cli = resolve("apps/cli/bin/vt.js");
const wasm = join(dir, "edits.wasm");
const config = join(dir, "storage.json");

function run(args, expected = 0) {
  const result = spawnSync(process.execPath, [cli, ...args], {
    cwd: dir,
    encoding: "utf8",
    timeout: 300000,
  });
  if (result.error) throw result.error;
  assert.equal(result.status, expected, result.stderr + result.stdout);
  return expected ? result.stderr : result.stdout;
}

try {
  run([
    "build",
    resolve("tests/integration/fixtures/storage.voyd"),
    "--out",
    wasm,
  ]);
  const options = { namespace: "journal", collections: ["notes"] };
  const select = (provider, path) =>
    writeFileSync(config, JSON.stringify({ ...options, provider, path }));
  const invoke = (runtime, expected = 0) =>
    run(
      [
        "run",
        wasm,
        "--runtime",
        runtime,
        "--storage",
        config,
        "--grant",
        "storage.collection",
      ],
      expected,
    );
  const exercise = (runtime) =>
    assert.deepEqual(JSON.parse(invoke(runtime)), {
      $variant: "Ok",
      value: "winner",
    });
  for (const runtime of ["node", "native"]) {
    select("memory");
    exercise(runtime);
    select("lmdb", runtime);
    exercise(runtime);
    const file = join(dir, runtime, "data.mdb");
    const before = readFileSync(file);
    assert.match(
      invoke(runtime === "node" ? "native" : "node", 1),
      /Incompatible LMDB/,
    );
    assert.deepEqual(readFileSync(file), before);
    exercise(runtime);
  }
  const pkg = join(dir, "node_modules", "example-store");
  mkdirSync(join(pkg, "src"), { recursive: true });
  writeFileSync(
    join(pkg, "package.json"),
    JSON.stringify({
      name: "example-store",
      voyd: { storage: { abi: 1, native: "./Cargo.toml" } },
    }),
  );
  writeFileSync(
    join(pkg, "Cargo.toml"),
    `
    [package]
    name = "example-store"
    edition = "2024"
    version = "0.1.0"
    [dependencies]
    anyhow = "1"
    voyd-storage = {path = ${JSON.stringify(resolve("native/crates/storage"))}}
  `,
  );
  writeFileSync(
    join(pkg, "src/lib.rs"),
    `
    use std::{collections::BTreeMap, sync::Mutex, path::Path};
    use voyd_storage::{Batch, Database, Failure, Outcome, Visitor, check_revision};

    #[derive(Default)]
    struct Demo(Mutex<BTreeMap<Vec<u8>,Vec<u8>>>);
    impl Database for Demo {
      fn get(&self, key: &[u8]) -> Outcome<Option<Vec<u8>>> {
        Ok(self.0.lock().unwrap().get(key).cloned())
      }
      fn scan(&self, low: &[u8], high: &[u8], reverse: bool, visit: &mut Visitor<'_>) -> Outcome<()> {
        let data = self.0.lock().unwrap();
        let mut rows = data.range(low.to_vec()..high.to_vec());
        while let Some((k,v)) = if reverse {rows.next_back()} else {rows.next()} {
          if !visit(k,v)? { break; }
        }
        Ok(())
      }
      fn commit(&self, batch: Batch) -> Outcome<()> {
        let mut data = self.0.lock().unwrap();
        for (key, revision) in batch.checks {
          check_revision(data.get(&key).map(Vec::as_slice), &revision)?;
        }
        let mut next = data.clone();
        for change in batch.writes {
          if change.insert && next.contains_key(&change.key) {return Err(Failure::Conflict);}
          match change.data {
            Some(v) => { next.insert(change.key, v); }
            None => { next.remove(&change.key); }
          }
        }
        *data = next;
        Ok(())
      }
    }
    pub fn storage(path: Option<&Path>) -> anyhow::Result<Box<dyn Database>> {
      anyhow::ensure!(path.unwrap().is_absolute(), "expected an absolute path");
      Ok(Box::new(Demo::default()))
    }
  `,
  );
  select("package:example-store", "data");
  exercise("native");
  console.log("Storage edits, linked provider and LMDB file boundaries passed");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
