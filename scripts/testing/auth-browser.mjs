// Real Chromium cookies, reloads, VX requests and WebAuthn. A virtual CTAP2
// authenticator exercises the native browser API without physical hardware.
import assert from "node:assert/strict";
import { build } from "esbuild";
import { createSdk } from "@voyd-lang/sdk";
import { launchChromium } from "./headless-chromium.mjs";
import { withAuthHost } from "./auth-host.mjs";

const client = await createSdk().compile({
  entryPath: "tests/integration/fixtures/auth/client.voyd",
});
if (!client.success) throw new Error(JSON.stringify(client.diagnostics));
const { outputFiles } = await build({
  stdin: {
    contents: `
    import {runWasm} from "@voyd-lang/js-host";
    import {browserAuthenticator} from "@voyd-lang/sdk/auth/browser";
    import {browserGrants} from "./packages/vx-dom/src/managed/services.ts";
    const grants=[browserAuthenticator(), ...browserGrants({
      container:document.body, services:new Set(["api.read","api.write"]),
      api:{cache:"no-store",writeHeaders:{"X-Voyd-CSRF":"1"}},changed:()=>{}
    })];
    export async function run(entryName,args){
      return runWasm({wasm:Uint8Array.from(window.clientWasm),entryName,args,grants});
    }
  `,
    resolveDir: process.cwd(),
  },
  platform: "browser",
  write: false,
  bundle: true,
  format: "iife",
  globalName: "AuthTest",
  conditions: ["voyd-source"],
});
const browser = await launchChromium();
try {
  for (const runtime of process.argv.includes("--native")
    ? ["node", "native"]
    : ["node"])
    await withAuthHost({ runtime }, async ({ origin }) => {
      const page = await browser.newPage();
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("WebAuthn.enable");
      const { authenticatorId } = await cdp.send(
        "WebAuthn.addVirtualAuthenticator",
        {
          options: {
            protocol: "ctap2",
            transport: "internal",
            hasResidentKey: true,
            hasUserVerification: true,
            isUserVerified: true,
            automaticPresenceSimulation: true,
          },
        },
      );
      const reload = async () => {
        await page.goto(origin + "/");
        await page.addScriptTag({ content: outputFiles[0].text });
        await page.evaluate((bytes) => {
          window.clientWasm = bytes;
        }, Array.from(client.wasm));
      };
      const run = async (entry, ...args) => {
        const result = await page.evaluate(
          ([name, inputs]) => AuthTest.run(name, inputs),
          [entry, args],
        );
        assert.equal(
          result.$variant,
          "Ok",
          entry + " " + (result.error ?? "failed"),
        );
        return result.value;
      };
      const post = (path, data = {}, expected = 200) =>
        page.evaluate(
          async ({ path, data, expected }) => {
            const reply = await fetch(path, {
              method: "POST",
              headers: {
                "content-type": "application/json",
                "x-voyd-csrf": "1",
              },
              body: JSON.stringify(data),
            });
            if (reply.status !== expected)
              throw new Error(
                path +
                  " returned " +
                  reply.status +
                  " (expected " +
                  expected +
                  ")",
              );
            if (reply.ok) return reply.json();
          },
          { path, data, expected },
        );
      try {
        await reload();
        const login = {
          member_id: "browser",
          password: "generated fixture secret",
        };
        const viewer = { name: "Member browser" };
        const invitation = await post("/fixture/invite", {
          id: login.member_id,
        });
        await run("accept_invite", { invitation, password: login.password });
        assert.deepEqual(await run("sign_in", login), viewer);
        assert.equal(await page.evaluate(() => document.cookie), "");
        const [cookie] = await page.context().cookies();
        assert.equal(cookie.name, "__Host-journal");
        assert.ok(
          cookie.httpOnly && cookie.secure && cookie.sameSite === "Lax",
        );
        await reload();
        assert.deepEqual(await run("viewer"), {
          $variant: "Some",
          value: viewer,
        });
        // The original live session must still authorize enrollment.
        const abandoned = await run(
          "create_key",
          await post("/api/key/register"),
        );
        await run("sign_out");
        await run("sign_in", login);
        await post("/api/key/enroll", abandoned, 403);
        const options = await post("/api/key/register");
        const proof = await run("create_key", options);
        const id = await post("/api/key/enroll", proof);
        assert.equal(id, proof.id);
        await post("/api/key/enroll", proof, 401);
        await run("sign_out");
        assert.equal((await run("viewer")).$variant, "None");
        const sign = async () => run("get_key", await post("/api/key/start"));
        const tamper = (value) =>
          (value.startsWith("A") ? "B" : "A") + value.slice(1);
        for (const field of [
          "signature",
          "user_handle",
          "authenticator_data",
        ]) {
          const valid = await sign();
          await post(
            "/api/key/finish",
            { ...valid, [field]: tamper(valid[field]) },
            401,
          );
          await post("/api/key/finish", valid, 401);
        }
        const earlier = await sign();
        await post("/api/key/start");
        await post("/api/key/finish", earlier, 401);
        const assertion = await sign();
        const other = await browser.newPage();
        try {
          await other.goto(origin + "/");
          assert.equal(
            await other.evaluate(
              async (proof) =>
                (
                  await fetch("/api/key/finish", {
                    method: "POST",
                    headers: {
                      "content-type": "application/json",
                      "x-voyd-csrf": "1",
                    },
                    body: JSON.stringify(proof),
                  })
                ).status,
              assertion,
            ),
            401,
          );
        } finally {
          await other.close();
        }
        assert.deepEqual(await post("/api/key/finish", assertion), viewer);
        await post("/api/key/finish", assertion, 401);
        await run("sign_out");
        assert.deepEqual(await run("sign_in_with_key"), viewer);
        // Revocation after signature verification must still prevent
        // issuing a session. The original session remains independently valid.
        const paused = post("/fixture/key/paused", await sign(), 409);
        await page.waitForFunction(
          async () =>
            (await (await fetch("/fixture/writes/started")).json()).value ===
            "passkey",
          undefined,
          { timeout: 5000 },
        );
        await post("/api/key/revoke", { id });
        await paused;
        assert.equal((await run("viewer")).$variant, "Some");
        await run("sign_out");
        const revoked = await run("get_key", await post("/api/key/start"));
        await post("/api/key/finish", revoked, 401);
        await reload();
        assert.equal((await run("viewer")).$variant, "None");
        console.log(
          runtime +
            " Chromium password, reload, protected enrollment, WebAuthn sign-in, cross-browser isolation, revocation and logout passed",
        );
      } finally {
        await cdp.send("WebAuthn.removeVirtualAuthenticator", {
          authenticatorId,
        });
        await page.close();
      }
    });
} finally {
  await browser.close();
}
