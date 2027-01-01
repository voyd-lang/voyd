import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const origin = "https://app.test";
export async function checkCredentials({ dir, bin, cli, check }) {
  const source = resolve("tests/integration/fixtures/web/credentials.voyd");
  const wasm = cli("build", source, "--target", "wasm", "-o").trim();
  const web = join(dir, "web-credentials.json");
  writeFileSync(
    web,
    JSON.stringify({
      origin,
      cookies: ["__Host-theme", "__Secure-test"],
      credentialCookies: ["__Host-id"],
      authorization: true,
      redirects: true,
      headers: ["x-view"],
    }),
  );
  for (const runtime of ["native", "node"]) {
    await check(
      process.execPath,
      [bin, "serve", wasm, "--runtime", runtime, "--web", web],
      process.env,
      undefined,
      exercise,
    );
  }
}

const ok = { $variant: "Ok", value: {} };
const denied = { $variant: "Err", error: { $variant: "Denied" } };
const invalid = { $variant: "Err", error: { $variant: "InvalidValue" } };
const seen = { $variant: "Ok", value: { $variant: "Some", value: "old" } };
async function exercise(request) {
  const cookie = "__Host-id=old";
  const auth = await request("/header", {
    headers: { authorization: "Bearer test" },
  });
  assert.deepEqual(await auth.json(), {
    header: "Bearer test",
    operation: "Bearer test",
  });
  assert.equal(auth.headers.get("cache-control"), "private, no-store");
  const read = await request("/cookies", { headers: { cookie } });
  assert.deepEqual(await read.json(), {
    host: ok,
    secure: ok,
    path: invalid,
    insecure: invalid,
    ordinary: "hidden",
    secret: seen,
    forged: denied,
  });
  assert.deepEqual(read.headers.getSetCookie(), [
    "__Host-theme=dark; Path=/; Secure; HttpOnly; SameSite=Lax",
    "__Secure-test=yes; Path=/; Secure; HttpOnly; SameSite=Lax",
  ]);
  const ambiguous = await request("/cookies", {
    headers: { cookie: cookie + "; __Host-id=other" },
  });
  assert.deepEqual((await ambiguous.json()).secret, denied);
  const headers = { cookie, origin, "x-voyd-csrf": "1" };
  const send = (path, fields = headers) =>
    request(path, { method: "POST", headers: fields });
  for (const fields of [
    { cookie },
    { cookie, origin },
    { ...headers, origin: "https://other.test" },
    { ...headers, "sec-fetch-site": "same-site" },
    { ...headers, "x-voyd-csrf": "0" },
  ]) {
    const rejected = await send("/write", fields);
    assert.deepEqual(await rejected.json(), {
      check: denied,
      old: denied,
      granted: denied,
      denied,
      changed: denied,
    });
    assert.deepEqual(rejected.headers.getSetCookie(), []);
  }
  const changed = await send("/write");
  assert.deepEqual(await changed.json(), {
    check: ok,
    old: seen,
    granted: ok,
    denied,
    changed: ok,
  });
  assert.deepEqual(changed.headers.getSetCookie(), [
    "__Host-id=new; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=100",
  ]);
  const failed = await send("/fail");
  assert.equal(failed.status, 403);
  assert.deepEqual(failed.headers.getSetCookie(), []);
  const clear = await send("/clear");
  assert.deepEqual(clear.headers.getSetCookie(), [
    "__Host-id=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0",
  ]);
}
