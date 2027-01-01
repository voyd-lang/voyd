// A test-only, randomly keyed loopback deployment. A fresh directory and
// process per case keep authority and data separate across runtimes.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";

const bin = resolve("apps/cli/bin/vt.js");
const fixture = resolve("tests/integration/fixtures/auth/http.voyd");

export async function withAuthHost(
  {
    runtime,
    provider = "memory",
    databasePath,
    denySessions = false,
    extra,
    source = fixture,
  },
  exercise,
) {
  const dir = mkdtempSync(join(tmpdir(), "voyd-credential-test-"));
  try {
    const port = await loopbackPort();
    const origin = "http://localhost:" + port;
    const config = (name, value) => {
      const path = join(dir, name + ".json");
      writeFileSync(path, JSON.stringify(value), { mode: 0o600 });
      return path;
    };
    const extension = extra?.(origin) ?? {};
    const web = config("web", {
      origin,
      authorization: source === fixture,
      credentialCookies: [
        "__Host-journal",
        "__Host-journal-passkey",
        "__Host-journal-step",
      ],
      ...extension.web,
    });
    const storage = config("storage", {
      provider,
      namespace: "test",
      ...(provider === "lmdb" && { path: databasePath ?? join(dir, "db") }),
      collections: [
        "members",
        "pending_invites",
        "totp",
        "exports",
        "setups",
        "writes",
        "registered_keys",
        "pending_assertions",
        "api_keys",
        "login_steps",
        "login_attempts",
        ...(denySessions ? [] : ["sessions"]),
        ...(extension.collections ?? []),
      ],
    });
    const adapters = config("adapters", {
      key: randomBytes(32).toString("base64url"),
      relyingParties: [{ name: "journal", origin }],
      ...extension.adapters,
    });
    const wasm = join(dir, "http.wasm");
    execFileSync(process.execPath, [bin, "build", source, "--out", wasm], {
      cwd: dir,
      timeout: 300000,
    });
    const grants = extension.operations ?? [
      "time",
      "storage.collection",
      "auth.token",
      "auth.password",
      "auth.totp",
      "auth.passkey",
      ...(extension.grants ?? []),
    ];
    const child = spawn(
      process.execPath,
      [
        bin,
        "serve",
        wasm,
        "--runtime",
        runtime,
        "--port",
        String(port),
        "--web",
        web,
        "--auth-adapters",
        adapters,
        "--storage",
        storage,
        ...grants.flatMap((g) => ["--request-grant", g]),
      ],
      {
        cwd: dir,
        env: { ...process.env, ...extension.env },
        stdio: ["ignore", "pipe", "inherit"],
      },
    );
    const done = once(child, "exit");
    const reader = createInterface({ input: child.stdout });
    const timeout = setTimeout(() => child.kill("SIGTERM"), 300000);
    try {
      const [line] = await Promise.race([once(reader, "line"), done]);
      assert.equal(line, "Listening on http://127.0.0.1:" + port);
      const request = (path, init = {}) =>
        fetch(origin + path, {
          signal: AbortSignal.timeout(15000),
          redirect: "manual",
          ...init,
        });
      assert.equal(await (await request("/health")).text(), "alive");
      await exercise({ request, origin });
    } finally {
      child.kill("SIGINT");
      const [code] = await done;
      clearTimeout(timeout);
      reader.close();
      if (process.platform !== "win32") assert.equal(code, 0);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function loopbackPort() {
  const probe = createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address();
  await new Promise((resolve, reject) => {
    probe.close((error) => (error ? reject(error) : resolve()));
  });
  return port;
}
