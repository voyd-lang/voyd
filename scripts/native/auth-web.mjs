// Black-box HTTP regressions shared by genuine CLI listeners. The fixture
// owns every member, route, invitation and authorization transaction.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { URI } from "otpauth";
import { withAuthHost } from "../testing/auth-host.mjs";

const password = "temporary fixture only";
const login = { member_id: "Ada", password };
for (const runtime of ["node", "native"]) {
  for (const provider of ["memory", "lmdb"]) {
    await withAuthHost({ runtime, provider }, exercise);
    console.log(
      runtime +
        " " +
        provider +
        " HTTP authentication and concurrency checks passed",
    );
  }
  await checkSharedDatabase(runtime);
  await withAuthHost({ runtime, denySessions: true }, async (host) => {
    const { post, view } = device(host);
    const invitation = await (
      await post("/fixture/invite", { id: "Ada" })
    ).json();
    assert.equal(
      (await post("/api/join", { invitation, password })).status,
      200,
    );
    const result = await post("/api/login", login);
    assert.equal(result.status, 503);
    assert.deepEqual(result.headers.getSetCookie(), []);
    assert.equal((await view("__Host-journal=" + invitation)).status, 503);
  });
}

// Exercise independent writers against a new, runtime-specific directory.
// Keep the adapter key through process restarts, just as a deployment must.
async function checkSharedDatabase(runtime) {
  const dir = mkdtempSync(join(tmpdir(), "voyd-shared-auth-"));
  const key = randomBytes(32).toString("base64url");
  const serve = (exercise) =>
    withAuthHost(
      {
        runtime,
        provider: "lmdb",
        databasePath: join(dir, "db"),
        extra: () => ({ adapters: { key } }),
      },
      (host) => exercise(device(host)),
    );
  const state = async (client, cookie) =>
    (await (await client.view(cookie)).json()).$variant;
  try {
    let old, current, invitation, proof;
    await serve(async (a) => {
      await serve(async (b) => {
        invitation = await (
          await a.post("/fixture/invite", { id: login.member_id })
        ).json();
        const join = (client) =>
          client.post("/api/join", { invitation, password });
        const results = sorted(await Promise.all([join(a), join(b)]));
        assert.equal(results[0], 200);
        assert.ok([401, 409].includes(results[1]));
        old = credential(await b.post("/api/login", login));
        assert.equal(await state(a, old), "Some");
        current = credential(await a.post("/api/login", login, old));
        assert.equal(await state(b, old), "None");
        const setup = URI.parse(
          await (await b.post("/api/totp/start", {}, current)).json(),
        );
        assert.equal(
          (
            await a.post(
              "/api/totp/finish",
              { code: setup.generate() },
              current,
            )
          ).status,
          200,
        );
        proof = { code: setup.generate({ timestamp: Date.now() + 30000 }) };
        const submit = (client) => client.post("/api/export", proof, current);
        const approvals = sorted(await Promise.all([submit(a), submit(b)]));
        assert.equal(approvals[0], 200);
        assert.ok([401, 409].includes(approvals[1]));
      });
    });
    await serve(async (c) => {
      assert.equal(
        (await c.post("/api/join", { invitation, password })).status,
        401,
      );
      assert.equal(await state(c, old), "None");
      assert.equal(await state(c, current), "Some");
      assert.equal((await c.post("/api/export", proof, current)).status, 401);
      // A burst of incorrect passwords may exhaust worker slots but must
      // never take a session read or a logout down with it.
      const burst = Array.from({ length: 16 }, () =>
        c.post("/api/login", { ...login, password: "different" }),
      );
      assert.equal(await state(c, current), "Some");
      assert.equal((await c.post("/api/logout", {}, current)).status, 200);
      for (const reply of await Promise.all(burst)) {
        assert.ok([401, 429].includes(reply.status));
        assert.deepEqual(reply.headers.getSetCookie(), []);
      }
    });
    await serve(async (d) => {
      assert.equal(await state(d, current), "None");
      assert.equal(await state(d, old), "None");
      assert.equal(
        await state(d, credential(await d.post("/api/login", login))),
        "Some",
      );
    });
    console.log(
      runtime + " shared LMDB, worker capacity and restart checks passed",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function device({ request, origin }) {
  const post = (path, data = {}, cookie = "", extra = {}, signal) =>
    request(path, {
      ...(signal && { signal }),
      method: "POST",
      body: JSON.stringify(data),
      headers: {
        cookie,
        origin,
        "x-voyd-csrf": "1",
        "content-type": "application/json",
        ...extra,
      },
    });
  const view = (cookie = "") => request("/api/me", { headers: { cookie } });
  return { post, view };
}
function credential(reply) {
  assert.equal(reply.status, 200);
  assert.equal(reply.headers.get("cache-control"), "private, no-store");
  const [field] = reply.headers.getSetCookie();
  assert.match(
    field,
    /^__Host-journal=[\w-]{43}; Path=\/; Secure; HttpOnly; SameSite=Lax; Max-Age=\d+$/,
  );
  return field.split(";")[0];
}
function sorted(replies) {
  return replies.map((r) => r.status).sort();
}
async function exercise(host) {
  const { post, view } = device(host);
  const invite = async (id) => (await post("/fixture/invite", { id })).json();
  const invitation = await invite("Ada");
  const join = () => post("/api/join", { invitation, password });
  const results = await Promise.all([join(), join()]);
  assert.ok([200, 401, 409].includes(results[0].status));
  assert.equal(sorted(results)[0], 200);
  assert.ok([401, 409].includes(sorted(results)[1]));
  assert.equal((await join()).status, 401);
  const duplicate = await invite("Ada");
  for (let i = 0; i < 2; i++)
    assert.equal(
      (await post("/api/join", { invitation: duplicate, password })).status,
      409,
      "failed transaction keeps the invite",
    );
  for (const input of [
    { ...login, password: "wrong" },
    { ...login, member_id: "missing" },
  ]) {
    const denial = await post("/api/login", input);
    assert.equal(denial.status, 401);
    assert.equal(await denial.text(), "Authentication required");
    assert.deepEqual(denial.headers.getSetCookie(), []);
  }
  for (const headers of [
    { origin: "https://other.invalid" },
    { "x-voyd-csrf": "0" },
    { "sec-fetch-site": "cross-site" },
  ]) {
    const blocked = await post("/api/login", login, "", headers);
    assert.equal(blocked.status, 403);
    assert.deepEqual(blocked.headers.getSetCookie(), []);
  }
  const signed = await post("/api/login", login);
  const initial = credential(signed);
  assert.deepEqual(await signed.json(), { name: "Member Ada" });
  const rotated = credential(await post("/api/login", login, initial));
  assert.notEqual(initial, rotated);
  const second = credential(await post("/api/login", login));
  const state = async (cookie) => {
    const reply = await view(cookie);
    assert.equal(reply.status, 200);
    assert.equal(reply.headers.get("cache-control"), "private, no-store");
    return (await reply.json()).$variant;
  };
  assert.deepEqual(
    await Promise.all([state(rotated), state(initial), state(), state(second)]),
    ["Some", "None", "None", "Some"],
  );
  assert.equal((await view(rotated + "; " + second)).status, 403);
  const issued = await post("/api/key/issue", {}, rotated);
  assert.equal(issued.status, 200);
  assert.equal(issued.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(issued.headers.getSetCookie(), []);
  const bearer = await issued.json();
  const access = (authorization) =>
    host.request("/client/viewer", {
      headers: { authorization, cookie: rotated },
    });
  assert.deepEqual(await (await access("bEaReR " + bearer)).json(), {
    name: "Member Ada",
  });
  for (const malformed of [
    "Basic " + bearer,
    "Bearer  " + bearer,
    "Bearer " + bearer + ", Bearer " + bearer,
    "Bearer " + rotated.split("=")[1],
  ])
    assert.equal((await access(malformed)).status, 401);
  assert.equal(await state("__Host-journal=" + bearer), "None");
  const revoked = await host.request("/client/revoke", {
    method: "POST",
    headers: { authorization: "Bearer " + bearer },
  });
  assert.equal(revoked.status, 200);
  assert.equal((await access("Bearer " + bearer)).status, 401);
  assert.equal(await state(rotated), "Some");
  const setup = URI.parse(
    await (await post("/api/totp/start", {}, rotated)).json(),
  );
  const code = setup.generate();
  assert.equal((await post("/api/totp/finish", { code }, second)).status, 401);
  assert.equal((await post("/api/totp/finish", { code }, rotated)).status, 200);
  assert.equal((await post("/api/totp/finish", { code }, rotated)).status, 401);
  assert.equal((await post("/api/export", { code }, rotated)).status, 401);
  const fresh = setup.generate({ timestamp: Date.now() + 30000 });
  const submit = () => post("/api/export", { code: fresh }, rotated);
  const statuses = sorted(await Promise.all([submit(), submit()]));
  assert.equal(statuses[0], 200);
  assert.ok([401, 409].includes(statuses[1]));
  assert.equal((await submit()).status, 401);

  const read = async (key) =>
    (await host.request("/fixture/writes/" + key)).json();
  async function started(key) {
    for (let i = 0; i < 120; i++) {
      if ((await read("started")).value === key) return;
      await delay(5);
    }
    throw new Error("Write never suspended");
  }
  const abort = new AbortController();
  const cancelled = post(
    "/fixture/write",
    { key: "cancelled" },
    rotated,
    {},
    abort.signal,
  );
  await started("cancelled");
  abort.abort();
  await assert.rejects(cancelled, { name: "AbortError" });
  await delay(320);
  assert.equal((await read("cancelled")).$variant, "None");
  await multifactorLogin({ post, state, invite });
  const write = post("/fixture/write", { key: "logout" }, rotated);
  await started("logout");
  const ended = await post("/api/logout", {}, rotated);
  assert.equal(ended.status, 200);
  assert.match(
    ended.headers.get("set-cookie"),
    /^__Host-journal=; .*Max-Age=0$/,
  );
  assert.equal((await write).status, 409);
  assert.equal((await read("logout")).$variant, "None");
  assert.equal((await post("/api/logout", {}, rotated)).status, 200);
  assert.equal(await state(rotated), "None");
  assert.equal(await state(second), "Some");
  const stale = post("/fixture/write", { key: "disabled" }, second);
  await started("disabled");
  assert.equal((await post("/fixture/disable", {}, second)).status, 200);
  assert.equal((await stale).status, 409);
  assert.equal((await read("disabled")).$variant, "None");
  assert.equal(await state(second), "None");
  assert.equal((await post("/api/login", login)).status, 401);
}

// Prove password acceptance by itself grants no session and the two
// final concurrent submissions can commit only one factor, ticket and login.
async function multifactorLogin({ post, state, invite }) {
  const user = { member_id: "Grace", password };
  const invitation = await invite(user.member_id);
  assert.equal((await post("/api/join", { invitation, password })).status, 200);
  const active = credential(await post("/api/login", user));
  const otp = URI.parse(
    await (await post("/api/totp/start", {}, active)).json(),
  );
  const enrolled = otp.generate();
  assert.equal(
    (await post("/api/totp/finish", { code: enrolled }, active)).status,
    200,
  );
  assert.equal((await post("/fixture/require-mfa", {}, active)).status, 200);
  assert.equal(await state(active), "None");
  assert.equal((await post("/api/login", user)).status, 401);
  const start = async () => {
    const response = await post("/api/password", user);
    assert.equal(response.status, 200);
    const fields = response.headers.getSetCookie();
    assert.equal(fields.length, 1);
    assert.match(
      fields[0],
      /^__Host-journal-step=[\w-]{43}; Path=\/; Secure; HttpOnly; SameSite=Lax;/,
    );
    return fields[0].split(";")[0];
  };
  const abandoned = await start();
  assert.equal((await post("/api/logout", {}, abandoned)).status, 200);
  const ticket = await start();
  assert.equal(await state(ticket), "None");
  assert.equal(await state(ticket.replace("-step=", "=")), "None");
  const finish = (cookie, code) => post("/api/factor", { code }, cookie);
  const code = otp.generate({ timestamp: Date.now() + 30000 });
  assert.equal((await finish("", code)).status, 401);
  assert.equal((await finish(abandoned, code)).status, 401);
  assert.equal((await finish(ticket, enrolled)).status, 401);
  assert.equal((await finish(ticket, "wrong")).status, 401);
  const results = await Promise.all([
    finish(ticket, code),
    finish(ticket, code),
  ]);
  assert.equal(sorted(results)[0], 200);
  assert.ok([401, 409].includes(sorted(results)[1]));
  const winner = results.find((r) => r.status === 200);
  const loser = results.find((r) => r.status !== 200);
  assert.deepEqual(loser.headers.getSetCookie(), []);
  assert.equal(await state(credential(winner)), "Some");
  assert.ok(
    winner.headers
      .getSetCookie()
      .some(
        (field) =>
          field.startsWith("__Host-journal-step=;") &&
          field.endsWith("Max-Age=0"),
      ),
  );
  assert.equal((await finish(ticket, code)).status, 401);
  assert.equal(
    (await post("/api/password", { ...user, password: "wrong" })).status,
    401,
  );
  assert.equal(
    (await post("/api/password", { ...user, password: "wrong" })).status,
    401,
  );
  const throttled = await post("/api/password", user);
  assert.equal(throttled.status, 429);
  assert.deepEqual(throttled.headers.getSetCookie(), []);
}
