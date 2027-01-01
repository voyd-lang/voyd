// CLI interoperability, including material issued on one platform and
// consumed on the other. Only freshly generated test credentials are used.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { URI } from "otpauth";

const cli = resolve("apps/cli/bin/vt.js");
const dir = mkdtempSync(join(tmpdir(), "voyd-auth-primitives-"));
const adapters = join(dir, "adapters.json");
const db = join(dir, "db.json");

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
function compile(name) {
  const wasm = join(dir, name + ".wasm");
  run([
    "build",
    resolve("tests/integration/fixtures/auth", name + ".voyd"),
    "--out",
    wasm,
  ]);
  return wasm;
}

const ok = (value) => ({ $variant: "Ok", value });
const err = (code) => ({ $variant: "Err", error: { $variant: code } });
const key = randomBytes(32).toString("base64url");
const selected = ["--auth-adapters", adapters];
const input = "synthétic 🐈 test\0with embedded zero";
const token = randomBytes(32).toString("base64url");
const at = 1893456000000;
const credentials = new Map();

try {
  const repository = compile("repository");
  const wasm = compile("primitives");
  const image = join(dir, process.platform === "win32" ? "proof.exe" : "proof");
  run([
    "build",
    resolve("tests/integration/fixtures/auth/primitives.voyd"),
    "--target",
    "native",
    "--out",
    image,
  ]);
  const standalone = (...args) =>
    spawnSync(
      image,
      ["--entry", "hash", "--args", JSON.stringify([input]), ...args],
      { cwd: dir, encoding: "utf8", timeout: 30000 },
    );
  const denied = standalone();
  assert.notEqual(denied.status, 0);
  assert.match(denied.stderr, /voyd.auth.password.hash/);
  const granted = standalone("--grant", "auth.password.hash");
  assert.equal(granted.status, 0, granted.stderr);
  assert.equal(JSON.parse(granted.stdout).$variant, "Ok");
  const invoke = (runtime, entry, grant, ...args) =>
    JSON.parse(
      run([
        "run",
        wasm,
        "--entry",
        entry,
        "--runtime",
        runtime,
        "--grant",
        grant,
        ...(/auth\.(codes|totp)/.test(grant) ? selected : []),
        "--args",
        JSON.stringify(args),
      ]),
    );
  for (const runtime of ["node", "native"]) {
    writeFileSync(adapters, JSON.stringify({ key }), { mode: 0o600 });
    assert.equal(
      run([
        "run",
        repository,
        "--runtime",
        runtime,
        "--grant",
        "time.clock",
        "--grant",
        "auth.token",
      ]).trim(),
      "true",
    );
    const encoded = invoke(runtime, "hash", "auth.password.hash", input);
    assert.equal(encoded.$variant, "Ok");
    assert.match(encoded.value, /^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    const lookup = invoke(runtime, "lookup", "auth.lookup", token);
    assert.equal(lookup.$variant, "Ok");
    assert.notEqual(lookup.value, token);
    assert.deepEqual(
      invoke(runtime, "lookup", "auth.lookup", "123456"),
      err("Rejected"),
    );
    const otp = invoke(runtime, "enroll", "auth.totp.enroll");
    assert.equal(otp.$variant, "Ok");
    const { uri, sealed } = otp.value;
    assert.ok(uri.startsWith("otpauth://totp/"));
    const code = URI.parse(uri).generate({ timestamp: at });
    const challenge = invoke(
      runtime,
      "code",
      "auth.codes.generate",
      lookup.value,
    );
    assert.match(challenge.value.value, /^[0-9]{6}$/);
    credentials.set(runtime, {
      lookup,
      encoded: encoded.value,
      sealed,
      code,
      challenge: challenge.value,
    });
    for (const provider of ["memory", "lmdb"]) {
      writeFileSync(
        db,
        JSON.stringify({
          provider,
          namespace: "test",
          collections: ["challenges", "recovery", "attempts", "work"],
          ...(provider === "lmdb" && { path: join(dir, runtime + "-db") }),
        }),
      );
      const result = JSON.parse(
        run([
          "run",
          wasm,
          "--runtime",
          runtime,
          "--grant",
          "storage.collection",
          "--storage",
          db,
          "--grant",
          "auth.token",
          "--grant",
          "auth.codes",
          "--grant",
          "time.clock",
          ...selected,
        ]),
      );
      assert.deepEqual(result, ok(true));
    }
    const invalid = join(dir, "invalid.json");
    writeFileSync(invalid, '{"key":"PRIVATE","key":"PRIVATE"}', {
      mode: 0o600,
    });
    const stderr = run(
      [
        "run",
        wasm,
        "--runtime",
        runtime,
        "--entry",
        "enroll",
        "--grant",
        "auth.totp",
        "--auth-adapters",
        invalid,
        "--debug",
      ],
      1,
    );
    assert.match(stderr, /Invalid auth adapter configuration/);
    assert.doesNotMatch(stderr, /PRIVATE/);
    const company = {
      name: "company",
      issuer: "https://issuer.test",
      clientId: "application",
      clientSecret: "PRIVATE",
      authorizationUrl: "https://issuer.test/authorize",
      tokenUrl: "https://issuer.test/token",
      jwksUrl: "https://issuer.test/keys",
      redirectUri: "https://app.test/callback",
    };
    for (const providers of [
      [{ ...company, tokenUrl: "http://issuer.test/token" }],
      [{ ...company, issuer: "https://user@issuer.test" }],
      [{ ...company, authorizationUrl: "https://issuer.test/login#fragment" }],
      [
        {
          ...company,
          jwksUrl: "https://issuer.test/keys?redirect=https://other.test",
        },
      ],
      [{ ...company, redirectUri: "https://app.test/a/../b" }],
      [{ ...company, redirectUri: "https://app.test/return/" }],
      [company, { ...company, name: "other" }],
      [company, { ...company, redirectUri: "https://app.test/other" }],
    ]) {
      writeFileSync(invalid, JSON.stringify({ key, providers }), {
        mode: 0o600,
      });
      const diagnostic = run(
        [
          "run",
          wasm,
          "--runtime",
          runtime,
          "--entry",
          "enroll",
          "--grant",
          "auth.totp",
          "--auth-adapters",
          invalid,
          "--debug",
        ],
        1,
      );
      assert.match(diagnostic, /Invalid auth adapter configuration/);
      assert.doesNotMatch(diagnostic, /PRIVATE/);
      assert.ok(!diagnostic.includes(key));
    }
    assert.match(
      run(
        ["run", wasm, "--runtime", runtime, "--entry", "enroll", ...selected],
        1,
      ),
      /voyd.auth.totp.enroll/,
    );
  }
  assert.deepEqual(
    credentials.get("node").lookup,
    credentials.get("native").lookup,
  );
  assert.notEqual(
    credentials.get("node").encoded,
    credentials.get("native").encoded,
  );
  for (const [
    source,
    { lookup, encoded, sealed, code, challenge },
  ] of credentials) {
    const runtime = source === "node" ? "native" : "node";
    const verify = (candidate, phc) =>
      invoke(runtime, "verify", "auth.password.verify", candidate, phc);
    assert.deepEqual(verify(input, encoded), ok(true));
    assert.deepEqual(verify(input + "x", encoded), ok(false));
    assert.deepEqual(
      verify(input, encoded.replace("19456", "999999999")),
      err("InvalidRecord"),
    );
    assert.deepEqual(
      invoke(runtime, "upgrade", "auth.password.needs_rehash", encoded),
      ok(false),
    );
    assert.deepEqual(
      invoke(
        runtime,
        "upgrade",
        "auth.password.needs_rehash",
        encoded.replace("19456", "8192"),
      ),
      ok(true),
    );
    const match = (proof, binding, instant) =>
      invoke(
        runtime,
        "match_code",
        "auth.totp.match_step",
        proof,
        binding,
        code,
        String(instant),
      );
    assert.deepEqual(match(sealed, "subject/17", at), ok(String(at / 30000)));
    assert.deepEqual(
      match(sealed, "subject/17", at + 30000),
      ok(String(at / 30000)),
    );
    assert.deepEqual(match(sealed, "other", at), err("InvalidRecord"));
    assert.deepEqual(
      match(sealed + "a", "subject/17", at),
      err("InvalidRecord"),
    );
    const check = (id) =>
      invoke(
        runtime,
        "valid_code",
        "auth.codes.verify",
        id,
        challenge.verifier,
        challenge.value,
      );
    assert.deepEqual(check(lookup.value), ok(true));
    assert.deepEqual(check(token), ok(false));
  }
  console.log(
    "Password, token, repository, OTP, recovery, challenge and rate-limit checks passed on both hosts.",
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
}
