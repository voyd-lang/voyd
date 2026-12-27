import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";

// Keep the user's profile, extensions, workspace and running editor out of
// the test. The development extension is an empty test driver. The Voyd
// client is installed from exactly the VSIX users receive.
const code = process.env.VOYD_VSCODE || "code";
const base = mkdtempSync(join(tmpdir(), "voyd-editor-test-"));
const project = join(base, "workspace");
const driver = join(base, "driver");
const report = join(base, "checks.json");
const env = { ...process.env };
delete env.VSCODE_IPC_HOOK_CLI;
delete env.ELECTRON_RUN_AS_NODE;

function run(args) {
  execFileSync(
    code,
    [
      "--user-data-dir",
      join(base, "profile"),
      "--extensions-dir",
      join(base, "extensions"),
      "--disable-telemetry",
      "--disable-updates",
      ...args,
    ],
    { stdio: "inherit", env, timeout: 90000 },
  );
}

try {
  mkdirSync(join(project, "src"), { recursive: true });
  mkdirSync(driver);
  copyFileSync(
    join(import.meta.dirname, "editor-host.cjs"),
    join(driver, "editor-host.cjs"),
  );
  writeFileSync(
    join(driver, "package.json"),
    JSON.stringify({
      name: "editor-check",
      publisher: "voyd-lang",
      version: "1.0.0",
      engines: JSON.parse(
        readFileSync(join(import.meta.dirname, "../package.json"), "utf8"),
      ).engines,
    }),
  );
  writeFileSync(
    join(project, "src", "clock.voyd"),
    `pub trait Clock
  fn now(self) -> i32
`,
  );
  writeFileSync(
    join(project, "src", "main.voyd"),
    `use src::clock::Clock
pub fn main(): Clock -> i32
  let n: Optional<i32> = Some { value: Clock::now() }
  n ?? false

obj Ticket { title: String }
fn keep<T>(item: T) -> T = item
fn label(ticket: Ticket) -> String = keep(ticket).title
`,
  );
  run([
    "--install-extension",
    resolve(import.meta.dirname, "../dist/voyd-vscode.vsix"),
  ]);
  for (const trusted of [false, true]) {
    rmSync(report, { force: true });
    run([
      "--new-window",
      "--wait",
      // Only the generated workspace and VSIX use this disposable profile.
      ...(trusted ? ["--disable-workspace-trust"] : []),
      "--skip-welcome",
      "--skip-release-notes",
      "--extensionDevelopmentPath=" + driver,
      "--extensionTestsPath=" + join(driver, "editor-host.cjs"),
      project,
    ]);
    const result = JSON.parse(readFileSync(report, "utf8"));
    assert.equal(result.passed, true, result.error);
    assert.equal(
      result.trusted,
      trusted,
      "Unexpected test workspace trust state",
    );
    const scope = trusted ? "language server" : "Restricted Mode";
    console.log(
      "Installed Voyd VSIX passed " +
        scope +
        " checks in VS Code " +
        result.version,
    );
  }
} finally {
  rmSync(base, { force: true, recursive: true });
}
