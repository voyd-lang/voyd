// An actual signed authorization-code exchange over TLS on both CLI hosts.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { withAuthHost } from "../testing/auth-host.mjs";
import { withIssuer } from "../testing/oidc-issuer.mjs";

const path = "/login/company/return";
const source = resolve("tests/integration/fixtures/auth/oidc.voyd");
const binding = "__Host-company-oidc";
const backup = "__Host-backup-oidc";

await withIssuer(
  async ({ provider, register, counters, callbacks, loopbackCertificate }) => {
    const extra = (origin) => ({
      web: {
        navigationCookies: [binding, backup],
        credentialCookies: ["__Host-session"],
        redirects: true,
      },
      adapters: {
        providers: [
          { ...provider, redirectUri: origin + path },
          {
            ...provider,
            name: "backup",
            redirectUri: origin + "/login/backup/return",
          },
        ],
      },
      collections: ["pending_sso", "company_members", "gate"],
      operations: [
        "time.clock",
        "time.sleep",
        "storage.collection",
        "auth.lookup",
        "auth.random",
        "auth.oidc",
      ],
    });
    for (const runtime of process.argv.includes("--node-only")
      ? ["node"]
      : ["node", "native"]) {
      await withAuthHost(
        { runtime, source, extra },
        async ({ origin, request }) => {
          const start = async (options, previous = "", name = "company") => {
            const callback = "/login/" + name + "/return";
            const result = await request("/login/" + name, {
              headers: { cookie: previous },
            });
            assert.equal(result.status, 303, await result.text());
            const next = new URL(result.headers.get("location"));
            assert.equal(
              next.origin + next.pathname,
              provider.authorizationUrl,
            );
            const fields = next.searchParams;
            for (const [name, value] of Object.entries({
              response_type: "code",
              scope: "openid",
              client_id: provider.clientId,
              redirect_uri: origin + callback,
              max_age: "300",
              code_challenge_method: "S256",
            }))
              assert.deepEqual(fields.getAll(name), [value]);
            for (const name of ["code_challenge", "state", "nonce"])
              assert.match(fields.get(name), /^[\w-]{43}$/);
            assert.equal(
              new Set(
                ["code_challenge", "state", "nonce"].map((k) => fields.get(k)),
              ).size,
              3,
            );
            assert.ok(!next.href.includes(provider.clientSecret));
            assert.equal(result.headers.get("referrer-policy"), "no-referrer");
            assert.equal(
              result.headers.get("cache-control"),
              "private, no-store",
            );
            const [field] = result.headers.getSetCookie();
            assert.equal(field.split("=")[0], "__Host-" + name + "-oidc");
            assert.match(
              field,
              /^__Host-(?:company|backup)-oidc=[\w.-]+; Path=\/; Secure; HttpOnly; SameSite=Lax; Max-Age=300$/,
            );
            const cookie = field.split(";")[0];
            const { query, arrived } = register(next, options);
            const finish = (patch = {}) =>
              request((patch.path ?? callback) + "?" + (patch.query ?? query), {
                headers: { cookie: patch.cookie ?? cookie },
                ...(patch.signal && { signal: patch.signal }),
              });
            return { cookie, finish, query, arrived };
          };
          const deny = async (response, codes = [401]) => {
            assert.ok(
              codes.includes(response.status),
              "unexpected status " +
                response.status +
                " " +
                (await response.text()),
            );
            assert.deepEqual(response.headers.getSetCookie(), []);
            assert.equal(response.headers.get("location"), null);
          };
          for (const route of ["/fixture/wrong", "/fixture/unknown"])
            await deny(await request(route), [403]);
          const unlinked = await start();
          await deny(await unlinked.finish());
          const key = createHash("sha256")
            .update("voyd.auth.identity.v2\0")
            .update(provider.issuer)
            .update("\0employee")
            .digest("base64url");
          const fixture = (route, data) =>
            request("/fixture/" + route, {
              method: "POST",
              headers: {
                origin,
                "x-voyd-csrf": "1",
                "content-type": "application/json",
              },
              body: JSON.stringify(data),
            });
          assert.equal((await fixture("link", { key })).status, 200);
          await deny(await unlinked.finish());
          const flow = await start();
          const other = await start();
          const requests = counters.tokens;
          await deny(await flow.finish({ cookie: "" }));
          await deny(await flow.finish({ cookie: other.cookie }));
          await deny(
            await flow.finish({ cookie: flow.cookie + "; " + flow.cookie }),
          );
          await deny(await flow.finish({ path: "/fixture/forged" }));
          const wrong = new URLSearchParams(flow.query);
          wrong.set("iss", "https://elsewhere.invalid");
          await deny(await flow.finish({ query: wrong }));
          for (const name of ["state", "code", "iss"]) {
            const double = new URLSearchParams(flow.query);
            double.append(name, double.get(name));
            await deny(await flow.finish({ query: double }), [400, 401, 422]);
          }
          assert.equal(counters.tokens, requests);
          const outcomes = await Promise.all([flow.finish(), flow.finish()]);
          const success = outcomes.filter((r) => r.status === 303);
          assert.equal(
            success.length,
            1,
            "statuses " + outcomes.map((r) => r.status),
          );
          await deny(
            outcomes.find((r) => r.status !== 303),
            [401, 409],
          );
          assert.equal(counters.tokens, requests + 1);
          await deny(await flow.finish());
          assert.equal(counters.tokens, requests + 1);
          const [response] = success;
          assert.equal(response.headers.get("location"), "/inbox");
          const cookies = response.headers.getSetCookie();
          assert.ok(
            cookies.some(
              (s) => s.startsWith(binding + "=;") && s.endsWith("Max-Age=0"),
            ),
          );
          const session = cookies
            .find((s) => s.startsWith("__Host-session="))
            .split(";")[0];
          const current = await (
            await request("/inbox", { headers: { cookie: session } })
          ).json();
          assert.equal(current.$variant, "Some");
          assert.equal(current.value.member, "employee-47");
          assert.deepEqual(current.value.methods, ["pwd", "otp"]);
          assert.equal(current.value.context, "urn:test:2");
          assert.ok(
            Math.abs(Number(current.value.authenticated) - Date.now()) < 20000,
          );
          const failure = new URLSearchParams(other.query);
          failure.delete("code");
          failure.set("error", "access_denied");
          await deny(await other.finish({ query: failure }));
          await deny(await other.finish());
          assert.equal(counters.tokens, requests + 1);
          const postLogout = (cookie, csrf = "1") =>
            request("/logout", {
              method: "POST",
              headers: { origin, cookie, "x-voyd-csrf": csrf },
            });
          // An ambiguous or malformed binding is not an absent binding.
          // A rejected request cannot claim to have cancelled a pending flow.
          const ambiguous = await start();
          for (const cookie of [
            ambiguous.cookie + "; " + ambiguous.cookie,
            binding + "=",
            binding + '="invalid"',
          ]) {
            await deny(
              await request("/login/company", { headers: { cookie } }),
              [403],
            );
            await deny(await postLogout(cookie), [403]);
          }
          assert.equal((await postLogout(ambiguous.cookie)).status, 200);
          await deny(await ambiguous.finish());
          assert.equal((await postLogout("")).status, 200);
          // A single protected logout cancels each named provider, even
          // when the first provider has no pending cookie in this browser.
          const standalone = await start({}, "", "backup");
          assert.equal(await (await standalone.finish()).text(), key);
          await deny(await standalone.finish());
          for (const both of [false, true]) {
            const first = both ? await start() : undefined;
            const second = await start({}, "", "backup");
            const sent = [first?.cookie, second.cookie, session]
              .filter(Boolean)
              .join("; ");
            const before = counters.tokens;
            const logout = await postLogout(sent);
            assert.equal(logout.status, 200);
            for (const name of [binding, backup, "__Host-session"])
              assert.ok(
                logout.headers
                  .getSetCookie()
                  .some(
                    (s) => s.startsWith(name + "=;") && s.endsWith("Max-Age=0"),
                  ),
              );
            if (first) await deny(await first.finish());
            await deny(await second.finish());
            assert.equal(counters.tokens, before);
            const state = await request("/inbox", {
              headers: { cookie: session },
            });
            assert.equal((await state.json()).$variant, "None");
          }
          const before = await start();
          const replacement = await start({}, before.cookie);
          await deny(await before.finish());
          await deny(await postLogout(replacement.cookie, "0"), [403]);
          assert.equal((await replacement.finish()).status, 303);
          const stopped = await start();
          const logout = await postLogout(stopped.cookie);
          assert.equal(logout.status, 200);
          assert.ok(
            logout.headers
              .getSetCookie()
              .some(
                (s) => s.startsWith(binding + "=;") && s.endsWith("Max-Age=0"),
              ),
          );
          await deny(await stopped.finish());

          const gate = Promise.withResolvers();
          const exchanging = await start({ wait: gate.promise });
          const pending = exchanging.finish();
          try {
            await Promise.race([
              exchanging.arrived,
              pending.then(() => assert.fail("exchange never suspended")),
            ]);
            assert.equal((await postLogout(exchanging.cookie)).status, 200);
          } finally {
            gate.resolve();
          }
          await deny(await pending, [401, 409]);
          await deny(await exchanging.finish());

          // After a successful network exchange, logout or directory
          // revocation can still win the pending session transaction.
          for (const unlink of [false, true]) {
            const flow = await start({ claims: { acr: "urn:test:pause" } });
            const admission = flow.finish();
            let ready = false;
            for (let n = 0; n < 300; n++) {
              const observed = await (await request("/fixture/gate")).json();
              if (observed.value === "ready") {
                ready = true;
                break;
              }
              await delay(5);
            }
            assert.ok(ready, "admission never reached the barrier");
            if (!unlink)
              assert.equal((await postLogout(flow.cookie)).status, 200);
            assert.equal(
              (await fixture("release", { key, unlink })).status,
              200,
            );
            await deny(await admission, [409]);
            if (unlink)
              assert.equal((await fixture("link", { key })).status, 200);
            await deny(await flow.finish());
          }
          const release = Promise.withResolvers();
          const closed = Promise.withResolvers();
          const interrupt = await start({
            wait: release.promise,
            closed: closed.resolve,
          });
          const abort = new AbortController();
          const abandoned = interrupt.finish({ signal: abort.signal });
          const keys = counters.keys;
          try {
            await Promise.race([
              interrupt.arrived,
              abandoned.then(() => assert.fail("exchange never started")),
            ]);
            abort.abort();
            await assert.rejects(abandoned, { name: "AbortError" });
            const timeout = AbortSignal.timeout(3000);
            await Promise.race([
              closed.promise,
              new Promise((_, reject) => {
                timeout.addEventListener("abort", () =>
                  reject(new Error("Exchange outlived disconnected browser")),
                );
              }),
            ]);
          } finally {
            release.resolve();
          }
          assert.equal(counters.keys, keys);
          await deny(await interrupt.finish());

          // Rotation with other signing, encryption-only and legacy keys in the set.
          const rotated = await start({ kid: "two" });
          assert.equal((await rotated.finish()).status, 303);
          const future = Math.floor(Date.now() / 1000) + 3600;
          for (const options of [
            { tamper: true },
            { alg: "HS256" },
            { alg: "none" },
            { kid: "unknown" },
            { kid: "encryption" },
            { kid: "legacy" },
            { invalid: true },
            { oversized: true },
            { redirect: true },
            { outage: true },
            ...[
              { sub: "" },
              { sub: "unlinked" },
              { nonce: "reflected" },
              { iss: "https://elsewhere.invalid" },
              { aud: "other" },
              { aud: [provider.clientId, "other"], azp: provider.clientId },
              { azp: "other" },
              { exp: 1 },
              { iat: 1 },
              { iat: future },
              { nbf: future },
              { auth_time: 1 },
              { auth_time: undefined },
              { auth_time: future },
              { at_hash: "wrong" },
              { acr: 42 },
              { amr: ["otp", false] },
            ].map((claims) => ({ claims })),
          ]) {
            const attempt = await start(options);
            const count = counters.tokens;
            await deny(
              await attempt.finish(),
              options.oversized || options.redirect || options.outage
                ? [503]
                : [401],
            );
            await deny(await attempt.finish());
            assert.equal(counters.tokens, count + 1, JSON.stringify(options));
          }
          if (process.argv.includes("--browser")) {
            callbacks.add(origin + path);
            try {
              await browserRedirect({ origin, loopbackCertificate });
            } finally {
              callbacks.delete(origin + path);
            }
          }
          console.log(
            runtime +
              " OIDC identity, signatures, claims, binding and replay checks passed",
          );
        },
      );
    }
  },
);

// Only the authorization UI is simulated. Chromium follows both redirects,
// manages the binding and session cookies, and the server verifies a real JWS.
async function browserRedirect({ origin, loopbackCertificate }) {
  const { launchChromium } = await import("../testing/headless-chromium.mjs");
  const browser = await launchChromium({ loopbackCertificate });
  try {
    const page = await browser.newPage();
    const pageResult = await page.goto(origin + "/login/company");
    assert.equal(page.url(), origin + "/inbox");
    assert.equal((await pageResult.json()).value.member, "employee-47");
    const cookies = await page.context().cookies();
    assert.equal(cookies.length, 1);
    assert.equal(cookies[0].name, "__Host-session");
    assert.ok(cookies[0].httpOnly && cookies[0].secure);
    assert.equal(await page.evaluate(() => document.cookie), "");
    const read = await page.reload();
    assert.equal((await read.json()).value.member, "employee-47");
    console.log("Chromium OIDC navigation and secure cookie delivery passed");
  } finally {
    await browser.close();
  }
}
