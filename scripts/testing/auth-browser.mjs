// Real Chromium cookies, reloads, VX requests and WebAuthn. A virtual CTAP2
// authenticator exercises the native browser API without physical hardware.
import assert from "node:assert/strict";
import { build } from "esbuild";
import {
  decodeAttestationObject,
  isoCBOR,
  parseAuthenticatorData,
} from "@simplewebauthn/server/helpers";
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
        await checkBrowserProfile(page, {
          create: await post("/api/key/register"),
          get: await post("/api/key/start"),
        });
        // Anonymous registration is unsigned. Even a valid enrollment
        // must be rejected if it was embedded on a different top-level site.
        for (const invalid of [
          "embedded",
          "attestation",
          "missing",
          "oversized",
          "curve",
          "point",
        ]) {
          const options = await post("/api/key/register");
          const creation = JSON.parse(options.public_key);
          // Use a known, offered curve for the structural negative cases.
          creation.pubKeyCredParams = creation.pubKeyCredParams.filter(
            (p) => p.alg === -7,
          );
          assert.equal(creation.pubKeyCredParams.length, 1);
          const attempt = await run("create_key", {
            public_key: JSON.stringify(creation),
          });
          if (invalid === "embedded") {
            const client = JSON.parse(
              Buffer.from(attempt.client_data_json, "base64url"),
            );
            client.crossOrigin = true;
            client.topOrigin = "https://different.invalid";
            attempt.client_data_json = Buffer.from(
              JSON.stringify(client),
            ).toString("base64url");
          } else {
            const object = decodeAttestationObject(
              Buffer.from(attempt.attestation_object, "base64url"),
            );
            if (invalid === "attestation") object.set("fmt", "packed");
            else {
              // Keep the browser's actual challenge, RP and flags intact.
              const data = Buffer.from(object.get("authData"));
              const { credentialPublicKey } = parseAuthenticatorData(
                Uint8Array.from(data),
              );
              const offset = data.indexOf(credentialPublicKey);
              assert.ok(offset > 0);
              const key = isoCBOR.decodeFirst(credentialPublicKey);
              assert.equal(key.get(1), 2); // Chrome's virtual authenticator uses EC2.
              if (invalid === "missing") key.delete(-2);
              if (invalid === "oversized") key.set(-2, new Uint8Array(8193));
              if (invalid === "curve") key.set(3, key.get(3) === -7 ? -35 : -7);
              if (invalid === "point") {
                key.set(-2, new Uint8Array(key.get(-2).length));
                key.set(-3, new Uint8Array(key.get(-3).length));
              }
              object.set(
                "authData",
                Uint8Array.from(
                  Buffer.concat([
                    data.subarray(0, offset),
                    isoCBOR.encode(key),
                    data.subarray(offset + credentialPublicKey.length),
                  ]),
                ),
              );
            }
            attempt.attestation_object = Buffer.from(
              isoCBOR.encode(object),
            ).toString("base64url");
          }
          await post("/api/key/enroll", attempt, 401);
        }
        // Logout cancels a pending enrollment. Even without cancellation,
        // a different live session cannot authorize the old enrollment.
        const abandoned = await run(
          "create_key",
          await post("/api/key/register"),
        );
        await run("sign_out");
        await run("sign_in", login);
        await post("/api/key/enroll", abandoned, 401);
        const oldSession = await run(
          "create_key",
          await post("/api/key/register"),
        );
        await run("sign_in", login);
        await post("/api/key/enroll", oldSession, 403);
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
        for (const flag of ["isBadUV", "isBadUP"]) {
          await cdp.send("WebAuthn.setResponseOverrideBits", {
            authenticatorId,
            [flag]: true,
          });
          try {
            const invalid = await sign();
            const flags = Buffer.from(
              invalid.authenticator_data,
              "base64url",
            )[32];
            assert.equal(flags & (flag === "isBadUV" ? 4 : 1), 0);
            await post("/api/key/finish", invalid, 401);
          } finally {
            await cdp.send("WebAuthn.setResponseOverrideBits", {
              authenticatorId,
            });
          }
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
        // Chrome generates and signs both assertions. Only the synthetic
        // authenticator's counter goes backwards between them.
        const selector = {
          authenticatorId,
          credentialId: Buffer.from(id, "base64url").toString("base64"),
        };
        const { credential } = await cdp.send(
          "WebAuthn.getCredential",
          selector,
        );
        assert.ok(credential.signCount > 1);
        const restore = async (signCount) => {
          await cdp.send("WebAuthn.removeCredential", selector);
          await cdp.send("WebAuthn.addCredential", {
            authenticatorId,
            credential: { ...credential, signCount },
          });
        };
        await restore(0);
        try {
          await post("/api/key/finish", await sign(), 401);
          assert.equal((await run("viewer")).$variant, "None");
        } finally {
          await restore(credential.signCount);
        }
        assert.deepEqual(await run("sign_in_with_key"), viewer);
        // Neither logout nor revocation may race a verified assertion
        // into a fresh session before the admission transaction commits.
        const duringAdmission = async (interrupt) => {
          const paused = post("/fixture/key/paused", await sign(), 409);
          await page.waitForFunction(
            async () =>
              (await (await fetch("/fixture/writes/started")).json()).value ===
              "passkey",
            undefined,
            { timeout: 5000 },
          );
          await interrupt();
          await paused;
        };
        await duringAdmission(() => run("sign_out"));
        assert.equal((await run("viewer")).$variant, "None");
        assert.deepEqual(await run("sign_in_with_key"), viewer);
        await duringAdmission(() => post("/api/key/revoke", { id }));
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

// Do not ask even the virtual authenticator to process extension requests.
// The real compiled browser client must refuse before navigator.credentials.
async function checkBrowserProfile(page, options) {
  const calls = await page.evaluate(async ({ get, create }) => {
    const api = navigator.credentials;
    let count = 0;
    for (const name of ["get", "create"])
      Object.defineProperty(api, name, {
        configurable: true,
        value: async () => {
          count++;
          return null;
        },
      });
    try {
      for (const [entry, input, patch] of [
        ["get_key", get, { extensions: { largeBlob: { write: "AQI" } } }],
        ["get_key", get, { extensions: { appid: "https://other.invalid" } }],
        [
          "get_key",
          get,
          { allowCredentials: [{ id: "AQI", type: "public-key" }] },
        ],
        ["create_key", create, { extensions: { prf: {} } }],
        [
          "create_key",
          create,
          {
            extensions: {
              credentialProtectionPolicy: "userVerificationOptional",
            },
          },
        ],
        ["create_key", create, { attestation: "direct" }],
      ]) {
        const request = { ...JSON.parse(input.public_key), ...patch };
        const result = await AuthTest.run(entry, [
          { public_key: JSON.stringify(request) },
        ]);
        if (result.$variant !== "Err")
          throw new Error("Unsupported ceremony accepted");
      }
      return count;
    } finally {
      delete api.get;
      delete api.create;
    }
  }, options);
  assert.equal(calls, 0);
}
