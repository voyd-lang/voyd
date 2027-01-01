import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

// Exercise the actual SDK pipe protocol before testing the HTTP listeners.
// An invalid JS string or deeply nested JSON must only fail its own request.
if (import.meta.main) {
  const { openAuthService } = await import("@voyd-lang/sdk");
  const { authBinary } = await import("../../apps/cli/src/auth-binary.ts");
  const binary = await authBinary();
  const config = {
    origin: "https://app.example.test",
    path: join(process.argv[2], "private-ipc"),
    secret: randomBytes(32).toString("base64"),
  };
  const service = openAuthService({ binary, config });
  const identity = {
    action: "user_id",
    method: "GET",
    path: "/me",
    payload: {},
  };
  const none = { $variant: "Ok", value: { $variant: "None" } };
  try {
    await service.ready;
    let nested = [];
    for (let i = 0; i < 140; i++) nested = [nested];
    const replies = await Promise.all([
      service.handle({
        ...identity,
        payload: { value: String.fromCharCode(0xd800) },
      }),
      service.handle(identity),
      service.handle({ ...identity, payload: { nested } }),
    ]);
    for (const i of [0, 2])
      assert.equal(replies[i].result.error.$variant, "Forbidden");
    assert.deepEqual(replies[1].result, none);
    assert.deepEqual((await service.handle(identity)).result, none);
  } finally {
    await service.close();
  }
  await assert.rejects(service.handle(identity), /unavailable/);
}

// Use the same guest and HTTP assertions on both hosts, with fresh private
// databases and an executable delivery hook confined to the test directory.
export async function checkAuth({ dir, bin, cli, check }) {
  const source = resolve("tests/integration/fixtures/web/auth.voyd");
  const wasm = cli("build", source, "--target", "wasm", "-o").trim();
  const mailer = join(dir, "deliver");
  writeFileSync(mailer, '#!/bin/sh\nexec /bin/cat > "$0.json"\n', {
    mode: 0o700,
  });
  function config(name, data) {
    const path = join(dir, name + ".json");
    writeFileSync(path, JSON.stringify(data), { mode: 0o600 });
    return path;
  }
  const web = config("web", {
    cookies: ["tag", "seen"],
    headers: ["x-account-tag"],
  });
  for (const runtime of ["native", "node"]) {
    const auth = config("auth", {
      origin,
      path: join(dir, runtime + "-accounts"),
      secret: randomBytes(32).toString("base64"),
      mailer,
      mfa: "optional",
      registration: "open",
    });
    const storage = config("storage", {
      provider: "lmdb",
      path: join(dir, runtime + "-notes"),
      namespace: "test",
      collections: ["notes"],
    });
    await check(
      process.execPath,
      [
        bin,
        "serve",
        wasm,
        "--runtime",
        runtime,
        "--auth",
        auth,
        "--web",
        web,
        "--storage",
        storage,
        "--request-grant",
        "time.sleep",
        "--request-grant",
        "storage.collection",
      ],
      process.env,
      undefined,
      (request) => exercise(request, mailer),
    );
  }
}

const origin = "https://app.example.test";
const headers = {
  origin,
  "x-voyd-csrf": "1",
  "content-type": "application/json",
};

// Node fetch has no cookie jar. Only forward the private cookies to this
// loopback listener, preserving the flow binding across authentication steps.
function device(request) {
  const cookies = new Map();
  const cookie = () => [...cookies.values()].join("; ");
  async function auth(action, payload = {}, expectedError) {
    const response = await request("/auth/" + action, {
      method: "POST",
      headers: { ...headers, cookie: cookie() },
      body: JSON.stringify({ payload: JSON.stringify(payload) }),
    });
    assert.equal(response.status, 200, action);
    assert.equal(response.headers.get("cache-control"), "no-store");
    for (const line of response.headers.getSetCookie()) {
      const [pair, ...attributes] = line.split("; ");
      const [name, value] = pair.split("=");
      assert(["__Host-voyd-session", "__Host-voyd-flow"].includes(name));
      for (const key of ["Path=/", "Secure", "HttpOnly", "SameSite=Lax"])
        assert(attributes.includes(key), key);
      if (value) cookies.set(name, pair);
      else cookies.delete(name);
    }
    const result = JSON.parse((await response.json()).result);
    assert.equal(result.error?.$variant, expectedError, action);
    assert.equal(result.$variant, expectedError ? "Err" : "Ok", action);
    return result.value;
  }
  return { auth, cookie };
}

async function exercise(request, mailer) {
  const password = randomBytes(24).toString("base64url");
  const write = (user, note, { name = "home", ...extraHeaders } = {}) =>
    request("/note", {
      method: "POST",
      headers: { ...headers, cookie: user.cookie(), ...extraHeaders },
      body: JSON.stringify({ name, note }),
    });
  async function register(name, note) {
    const client = device(request);
    const email = name + "@example.test";
    const { id } = await client.auth("signup", { email });
    const message = JSON.parse(readFileSync(mailer + ".json", "utf8"));
    assert.equal(message.event, "signup");
    assert.equal(message.to, email);
    const login = await client.auth("signup/complete", {
      challenge_id: id,
      code: message.code,
      password,
    });
    assert.equal(login.$variant, "SignedIn");
    assert.equal((await write(client, note)).status, 204);
    return { ...client, email, user_id: login.session.user_id, note };
  }
  assert.equal((await request("/me")).status, 401);
  const alice = await register("alice", "à bientôt");
  const bob = await register("bob", "おはよう");
  assert.notEqual(alice.user_id, bob.user_id);
  assert.equal(
    (await write(alice, "replaced", { origin: "https://elsewhere.test" }))
      .status,
    403,
  );
  assert.equal(
    (await write(alice, "replaced", { "x-voyd-csrf": "" })).status,
    403,
  );
  await Promise.all(
    [alice, bob, bob, alice].map(async ({ cookie, user_id, note }, index) => {
      const tag = "request-" + index;
      const response = await request("/me", {
        headers: { cookie: cookie() + "; tag=" + tag },
      });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("cache-control"), "no-store");
      assert.equal(response.headers.get("x-account-tag"), tag);
      assert.deepEqual(response.headers.getSetCookie(), [
        "seen=" + tag + "; Path=/; Secure; HttpOnly; SameSite=Lax",
      ]);
      assert.deepEqual(await response.json(), { user_id, note });
    }),
  );

  // A continuation remains bound to the owner prefix chosen by the guard.
  const page = (user, after) =>
    request("/notes" + (after ? "?after=" + encodeURIComponent(after) : ""), {
      headers: { cookie: user.cookie() },
    });
  assert.equal((await write(alice, "second", { name: "é" })).status, 204);
  const first = await (await page(alice)).json();
  assert.deepEqual(first.entries, [
    { key: alice.user_id + "/é", value: "second" },
  ]);
  assert(first.next);
  assert.equal((await page(bob, first.next)).status, 400);
  const last = await (await page(alice, first.next)).json();
  assert.deepEqual(last.entries, [
    { key: alice.user_id + "/home", value: alice.note },
  ]);
  assert.equal(last.next, undefined);

  const other = device(request);
  const login = await other.auth("sign_in", {
    identifier: alice.email,
    password,
  });
  assert.equal(login.session.user_id, alice.user_id);
  const { setup_id } = await alice.auth("begin_totp");
  const proof = { setup_id, code: "invalid" };
  await other.auth("confirm_totp", proof, "ExpiredChallenge");
  await alice.auth("confirm_totp", proof, "InvalidCode");
  assert.deepEqual(await alice.auth("factors"), []);

  const sessions = await alice.auth("sessions");
  assert.equal(sessions.length, 2);
  const lost = sessions.find((session) => !session.current);
  await alice.auth("revoke_session", { id: lost.id });
  assert.equal((await write(other, "revoked")).status, 401);
  assert.equal((await write(alice, "owner")).status, 204);
}
