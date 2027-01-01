import { afterEach, expect, it, vi } from "vitest";
import { createSdk } from "@voyd-lang/sdk";
import {
  browserAuth,
  stepUpError,
  type BrowserAuth,
  type BrowserAuthOptions,
  type EffectControl,
} from "@voyd-lang/sdk/browser";

const ok = (value: unknown) => ({ $variant: "Ok", value });
const err = (kind: string) => ({ $variant: "Err", error: { $variant: kind } });
const wire = (result: unknown) =>
  Response.json({ result: JSON.stringify(result) });
const session = () => ({
  user_id: "user-1",
  expires_at_ms: String(Date.now() + 5000),
});
const signedIn = () => ({ $variant: "SignedIn", session: session() });

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

class TestChannel {
  onmessage?: (event: { data: unknown }) => void;
  postMessage = vi.fn();
  close = vi.fn();
}

function setup(options?: BrowserAuthOptions) {
  const fetch = vi.fn<typeof globalThis.fetch>();
  const bus = new TestChannel();
  const location = Object.assign(new URL("https://app.example/home"), {
    assign: vi.fn(),
  });
  const win = Object.assign(new EventTarget(), {
    location,
    fetch,
    navigator: { credentials: { create: vi.fn(), get: vi.fn() } },
    BroadcastChannel: class {
      constructor() {
        return bus;
      }
    },
    setTimeout,
    clearTimeout,
  });
  vi.stubGlobal("window", win);
  return { client: browserAuth(options), fetch, bus, win };
}

function caller(client: BrowserAuth, signal = new AbortController().signal) {
  const control = {
    signal,
    tail: (value: string) => JSON.parse(value),
  } as EffectControl;
  return async (action: string, payload: unknown = {}) => {
    const [op] = client.grants;
    expect(op.contract?.id).toBe("voyd.auth.client.invoke");
    return op.handler(control, action, JSON.stringify(payload));
  };
}

it("resolves pkg::auth sessions and fresh proof through the public SDK grant", async () => {
  const program = await createSdk().compile({
    source: `use pkg::auth
pub fn main(): auth::AuthClient -> Result<Optional<auth::Session>, auth::AuthError>
  auth::current()
pub fn fresh(): auth::AuthClient -> Result<auth::SignIn, auth::AuthError>
  auth::reauthenticate()
`,
  });
  if (!program.success) throw new Error(JSON.stringify(program.diagnostics));
  const { client, fetch } = setup({
    promptReauthentication: async () => ({ password: "test-proof" }),
  });
  const value = session();
  fetch.mockResolvedValueOnce(wire(ok({ $variant: "Some", value })));
  expect(
    await program.run({ entryName: "main", grants: client.grants }),
  ).toEqual(
    ok({
      $variant: "Some",
      value: { ...value, expires_at_ms: BigInt(value.expires_at_ms) },
    }),
  );
  fetch.mockResolvedValueOnce(wire(err("InvalidCredentials")));
  expect(
    await program.run({ entryName: "fresh", grants: client.grants }),
  ).toEqual(err("InvalidCredentials"));
  expect(fetch.mock.calls[1][1]?.body).toBe(
    JSON.stringify({ payload: JSON.stringify({ password: "test-proof" }) }),
  );
  client.dispose();
});

it("sends same-origin JSON and keeps challenges and proof out of invalidations", async () => {
  const { client, fetch, bus } = setup({ basePath: "/account/auth/" });
  const invoke = caller(client);
  const invalidated = vi.fn();
  client.subscribe(invalidated);
  const pending = { $variant: "VerifyFactor", challenge: { id: "flow" } };
  fetch.mockResolvedValueOnce(wire(ok(pending)));
  const signup = { challenge_id: "id", code: "123456", password: "test-only" };
  expect(await invoke("complete_sign_up", signup)).toEqual(ok(pending));
  expect(fetch).toHaveBeenCalledWith(
    "https://app.example/account/auth/signup/complete",
    expect.objectContaining({
      method: "POST",
      credentials: "same-origin",
      mode: "same-origin",
      redirect: "error",
      cache: "no-store",
      headers: { "Content-Type": "application/json", "X-Voyd-CSRF": "1" },
      body: JSON.stringify({ payload: JSON.stringify(signup) }),
    }),
  );
  expect(invalidated.mock.calls).toEqual([[]]);
  expect(bus.postMessage.mock.calls).toEqual([["invalidate"]]);
  const verified = signedIn();
  fetch.mockResolvedValueOnce(wire(ok(verified)));
  expect(
    await invoke("verify_totp", { challenge_id: "flow", code: "012345" }),
  ).toEqual(ok(verified));
  expect(invalidated.mock.calls).toEqual([[], []]);
  expect(bus.postMessage.mock.calls).toEqual([["invalidate"], ["invalidate"]]);
  client.dispose();
});

it("rejects unsafe routes and hides platform and server errors", async () => {
  const { client, fetch, win } = setup();
  const invoke = caller(client);
  for (const basePath of [
    "https://other.example/auth",
    "//example",
    "/../admin",
    "/a/%2e%2e/b",
    "/auth?x",
    "/auth#fragment",
    "/a\\b",
  ])
    expect(() => browserAuth({ basePath })).toThrow();
  for (const action of [
    "../other",
    "sign_in?evil",
    "passkey_start",
    "oidc_callback",
    "constructor",
  ])
    expect(await invoke(action)).toEqual(err("Unsupported"));
  expect(await invoke("sign_in", [])).toEqual(err("Forbidden"));
  expect(fetch).not.toHaveBeenCalled();
  fetch
    .mockRejectedValueOnce(Error("private diagnostic"))
    .mockResolvedValueOnce(new Response("private error", { status: 500 }))
    .mockResolvedValueOnce(Response.json({ secret: "wrong envelope" }))
    .mockResolvedValueOnce(wire(err("InvalidCredentials")));
  for (let i = 0; i < 3; i++)
    expect(await invoke("sign_in")).toEqual(err("Unavailable"));
  expect(await invoke("sign_in")).toEqual(err("InvalidCredentials"));
  win.location.protocol = "http:";
  expect(() => browserAuth()).toThrow("HTTPS");
  client.dispose();
});

it("passes only the public challenge from a step-up denial to the caller", () => {
  const methods = [{ $variant: "Totp" }, { $variant: "Passkey" }];
  const challenge = {
    id: "challenge-1",
    expires_at_ms: "1800000000000",
    methods,
  };
  const error = { $variant: "StepUpRequired", challenge };
  const value = stepUpError({
    ...error,
    debug: "secret",
    challenge: {
      ...challenge,
      token: "secret",
      methods: methods.map((method) => ({ ...method, secret: true })),
    },
  });
  expect(JSON.parse(value!)).toEqual(error);
  for (const invalid of [
    { id: "\r\n" },
    { id: "x".repeat(129) },
    { expires_at_ms: 1800000000000 },
    { expires_at_ms: "9999999999999999" },
    { methods: [] },
    { methods: [methods[0], methods[0]] },
    { methods: [{ $variant: "RecoveryCode" }] },
    { methods: [{ $variant: "Unsupported" }] },
  ]) {
    expect(
      stepUpError({ ...error, challenge: { ...challenge, ...invalid } }),
    ).toBeUndefined();
  }
  expect(stepUpError({ ...error, $variant: "Forbidden" })).toBeUndefined();
  expect(stepUpError("Internal error")).toBeUndefined();
});

it("allows trusted OIDC redirects only for explicit provider operations", async () => {
  const { client, fetch, win } = setup({
    authorizationOrigins: ["https://accounts.example"],
  });
  const invoke = caller(client);
  const redirect = (location: string) =>
    wire(ok({ $variant: "Redirecting", location }));
  const trusted = "https://accounts.example/start?state=x";
  for (const url of [
    "javascript:alert(1)",
    "https://accounts.example.evil",
    "https://id@accounts.example",
    "http://accounts.example",
    trusted + "#token",
  ]) {
    fetch.mockResolvedValueOnce(redirect(url));
    expect(await invoke("sign_in_with", { provider: "google" })).toEqual(
      err("Forbidden"),
    );
  }
  fetch.mockResolvedValueOnce(redirect(trusted));
  expect(await invoke("current")).toEqual(err("Forbidden"));
  expect(win.location.assign).not.toHaveBeenCalled();
  fetch.mockResolvedValueOnce(redirect(trusted));
  await invoke("sign_in_with", { provider: "google" });
  expect(win.location.assign).toHaveBeenCalledWith(trusted);
  client.dispose();
});

it("requests fresh proof via the host and cancels without posting on disposal", async () => {
  const promptReauthentication = vi
    .fn<NonNullable<BrowserAuthOptions["promptReauthentication"]>>()
    .mockResolvedValueOnce(null)
    .mockResolvedValue({ password: "ephemeral" });
  const { client, fetch } = setup({ promptReauthentication });
  const invoke = caller(client);
  expect(await invoke("reauthenticate")).toEqual(err("Cancelled"));
  expect(fetch).not.toHaveBeenCalled();
  fetch.mockResolvedValueOnce(wire(ok(signedIn())));
  await invoke("reauthenticate");
  const body = JSON.parse(String(fetch.mock.calls[0][1]?.body));
  expect(JSON.parse(body.payload)).toEqual({ password: "ephemeral" });
  const pending = invoke("reauthenticate");
  client.dispose();
  expect(await pending).toEqual(err("Cancelled"));
  expect(promptReauthentication.mock.calls[2][0].aborted).toBe(true);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it("revalidates on focus, peer changes and expiry without feedback loops", async () => {
  vi.useFakeTimers();
  const { client, fetch, bus, win } = setup();
  const notify = vi.fn();
  const unsubscribe = client.subscribe(notify);
  const invoke = caller(client);
  fetch
    .mockResolvedValueOnce(wire(ok({ $variant: "Some", value: signedIn() })))
    .mockResolvedValueOnce(wire(ok({ $variant: "Some", value: session() })));
  await invoke("resume");
  await invoke("current");
  expect(notify).not.toHaveBeenCalled();
  expect(bus.postMessage).toHaveBeenCalledTimes(1);
  win.dispatchEvent(new Event("focus"));
  await vi.advanceTimersByTimeAsync(5_000);
  expect(notify).toHaveBeenCalledTimes(2);
  bus.onmessage?.({ data: "invalidate" });
  await Promise.resolve();
  expect(notify).toHaveBeenCalledTimes(3);
  expect(bus.postMessage).toHaveBeenCalledTimes(1);
  unsubscribe();
  expect(bus.close).toHaveBeenCalledTimes(1);
  win.dispatchEvent(new Event("focus"));
  await Promise.resolve();
  expect(notify).toHaveBeenCalledTimes(3);
  client.dispose();
});

const enroll = { $variant: "EnrollFactor", challenge: { id: "setup" } };
const verify = { $variant: "VerifyFactor", challenge: { id: "mfa" } };

it.each([
  ["sign_out", ok({})],
  ["regenerate_recovery_codes", ok(["one-time-code"])],
  ["sign_in", ok(enroll)],
  ["sign_in", ok(verify)],
  ["resume", ok({ $variant: "Some", value: enroll })],
  ["resume", ok({ $variant: "Some", value: verify })],
  ["resume", err("ExpiredChallenge")],
] as const)(
  "invalidates peers and ignores pre-switch current() on %s %#",
  async (action, reply) => {
    const { client, fetch, bus } = setup();
    const notify = vi.fn();
    client.subscribe(notify);
    const invoke = caller(client);
    const old = Promise.withResolvers<Response>();
    fetch.mockReturnValueOnce(old.promise).mockResolvedValueOnce(wire(reply));
    const pending = invoke("current");
    expect(await invoke(action)).toEqual(reply);
    old.resolve(wire(ok({ $variant: "Some", value: session() })));
    expect(await pending).toEqual(err("Cancelled"));
    expect(notify.mock.calls).toEqual([[]]);
    expect(bus.postMessage.mock.calls).toEqual([["invalidate"]]);
    client.dispose();
  },
);

it("rejects a stale proof and handles blocked cross-tab notifications locally", async () => {
  const prompt = Promise.withResolvers<{ password: string }>();
  const { client, fetch, bus } = setup({
    promptReauthentication: () => prompt.promise,
  });
  const invoke = caller(client);
  const notify = vi.fn();
  client.subscribe(notify);
  bus.postMessage.mockImplementation(() => {
    throw new DOMException("Private context", "SecurityError");
  });
  const pending = invoke("reauthenticate");
  fetch
    .mockResolvedValueOnce(new Response(null, { status: 401 }))
    .mockResolvedValueOnce(wire(ok(signedIn())));
  expect(await invoke("factors")).toEqual(err("SessionExpired"));
  prompt.resolve({ password: "old account secret" });
  expect(await pending).toEqual(err("Cancelled"));
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(await invoke("current")).toEqual(err("Unavailable"));
  expect(notify).toHaveBeenCalledTimes(1);
  client.dispose();
});

it("runs native passkey enrollment and verification with the server's challenge", async () => {
  const { client, fetch, win } = setup();
  const invoke = caller(client);
  expect(await invoke("sign_in_with_passkey")).toEqual(err("Unsupported"));
  expect(fetch).not.toHaveBeenCalled();
  class PublicKey {
    static parseCreationOptionsFromJSON = vi.fn(() => ({
      challenge: new Uint8Array([1]),
    }));
    static parseRequestOptionsFromJSON = vi.fn(() => ({
      challenge: new Uint8Array([2]),
    }));
    toJSON() {
      return { id: "credential-id" };
    }
  }
  Object.assign(win, { PublicKeyCredential: PublicKey });
  const { create, get } = win.navigator.credentials;
  create.mockResolvedValue(new PublicKey());
  get
    .mockResolvedValueOnce(new PublicKey())
    .mockRejectedValueOnce(new DOMException("", "NotAllowedError"));
  const challenge = () =>
    wire(ok({ ceremony_id: "id", publicKey: { challenge: "AQ" } }));
  const login = signedIn();
  fetch
    .mockResolvedValueOnce(challenge())
    .mockResolvedValueOnce(wire(ok({ next: login, recovery_codes: [] })))
    .mockResolvedValueOnce(challenge())
    .mockResolvedValueOnce(wire(ok(login)))
    .mockResolvedValueOnce(challenge());
  await invoke("enroll_passkey", { label: "Primary" });
  expect(await invoke("verify_passkey", { challenge_id: "flow" })).toEqual(
    ok(login),
  );
  expect(await invoke("sign_in_with_passkey")).toEqual(err("Cancelled"));
  expect(PublicKey.parseCreationOptionsFromJSON).toHaveBeenCalledWith({
    challenge: "AQ",
  });
  expect(PublicKey.parseRequestOptionsFromJSON).toHaveBeenCalledWith({
    challenge: "AQ",
  });
  const calls = fetch.mock.calls.map(([url, init]) => [
    String(url).split("/").at(-1),
    JSON.parse(JSON.parse(String(init?.body)).payload),
  ]);
  const proof = { ceremony_id: "id", credential: { id: "credential-id" } };
  expect(calls).toEqual([
    ["passkey_start", { purpose: "enroll_passkey", label: "Primary" }],
    ["enroll_passkey", proof],
    ["passkey_start", { purpose: "verify_passkey", challenge_id: "flow" }],
    ["verify_passkey", proof],
    ["passkey_start", { purpose: "sign_in_with_passkey" }],
  ]);
  client.dispose();
});
