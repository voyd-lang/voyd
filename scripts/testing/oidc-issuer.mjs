// Minimal HTTPS test issuer with ephemeral CA and signing keys. Never
// disable certificate checks, accept a redirect, or contact a real IdP.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  createHash,
  generateKeyPairSync,
  randomBytes,
  sign,
} from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";

export async function withIssuer(exercise) {
  const tls = certificates();
  const codes = new Map();
  const signingKey = (kid, modulusLength = 2048) => {
    const { publicKey, privateKey } = generateKeyPairSync("rsa", {
      modulusLength,
    });
    return { jwk: { ...publicKey.export({ format: "jwk" }), kid }, privateKey };
  };
  const first = signingKey("one");
  const next = signingKey("two");
  const restricted = signingKey("encryption");
  const small = signingKey("legacy", 1024);
  const keys = [
    { ...first.jwk, use: "sig", alg: "RS256" },
    { ...restricted.jwk, key_ops: ["encrypt"] },
    { ...small.jwk, use: "sig", alg: "RS256" },
  ];
  const clientId = "journal";
  const clientSecret = randomBytes(32).toString("hex");
  const server = createServer(tls, (req, res) => {
    handle(req, res).catch((reason) => {
      res.destroy();
      failures.push(reason);
    });
  });
  let redirections = 0;
  const failures = [];
  const callbacks = new Set();
  const counters = { tokens: 0, keys: 0 };
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const issuer = "https://127.0.0.1:" + server.address().port;
  const provider = {
    name: "company",
    issuer,
    clientId,
    clientSecret,
    authorizationUrl: issuer + "/authorize",
    tokenUrl: issuer + "/token",
    jwksUrl: issuer + "/jwks",
    caPem: tls.ca,
  };
  function register(url, options = {}) {
    const code = randomBytes(32).toString("hex");
    const params = new URL(url).searchParams;
    const arrived = Promise.withResolvers();
    codes.set(code, { params, options, arrived });
    const query = new URLSearchParams({
      code,
      state: params.get("state"),
      iss: issuer,
    });
    return { query, arrived: arrived.promise };
  }
  async function handle(req, res) {
    res.setHeader("Content-Type", "application/json");
    if (req.url.startsWith("/authorize?")) {
      const url = new URL(req.url, issuer);
      const destination = url.searchParams.get("redirect_uri");
      if (
        !callbacks.has(destination) ||
        url.searchParams.get("client_id") !== clientId
      ) {
        res.statusCode = 400;
        return res.end("{}");
      }
      const { query } = register(url);
      res.writeHead(302, { location: destination + "?" + query });
      return res.end();
    }
    if (req.url === "/forbidden") {
      redirections++;
      return res.end("{}");
    }
    if (req.url === "/jwks") {
      counters.keys++;
      assert.equal(req.method, "GET");
      assert.equal(req.headers.authorization, undefined);
      return res.end(JSON.stringify({ keys }));
    }
    assert.equal(req.method, "POST");
    assert.equal(req.url, "/token");
    assert.equal(
      req.headers.authorization,
      "Basic " + Buffer.from(clientId + ":" + clientSecret).toString("base64"),
    );
    assert.match(
      req.headers["content-type"],
      /^application\/x-www-form-urlencoded/,
    );
    counters.tokens++;
    const body = [];
    for await (const chunk of req) body.push(chunk);
    const form = new URLSearchParams(Buffer.concat(body).toString());
    const code = form.get("code");
    const found = codes.get(code);
    if (!found) {
      res.statusCode = 400;
      return res.end(JSON.stringify({ error: "invalid_grant" }));
    }
    codes.delete(code);
    const { params, options, arrived } = found;
    assert.equal(form.get("grant_type"), "authorization_code");
    assert.equal(form.get("redirect_uri"), params.get("redirect_uri"));
    assert.match(form.get("code_verifier"), /^[\w-]{43}$/);
    assert.equal(hash(form.get("code_verifier")), params.get("code_challenge"));
    if (options.closed) res.once("close", options.closed);
    arrived.resolve();
    if (options.wait) await options.wait;
    if (options.outage) {
      res.statusCode = 503;
      return res.end("{}");
    }
    if (options.redirect) {
      res.writeHead(307, { location: issuer + "/forbidden" });
      return res.end();
    }
    if (options.oversized) return res.end(" ".repeat(1048577));
    if (options.invalid) return res.end("{}");
    const now = Math.floor(Date.now() / 1000);
    const claims = {
      iss: issuer,
      aud: clientId,
      sub: "employee",
      iat: now,
      exp: now + 300,
      auth_time: now,
      nonce: params.get("nonce"),
      acr: "urn:test:2",
      amr: ["pwd", "otp"],
      at_hash: createHash("sha256")
        .update("access")
        .digest()
        .subarray(0, 16)
        .toString("base64url"),
      ...options.claims,
    };
    const data =
      part({
        kid: options.kid ?? "one",
        typ: "JWT",
        alg: options.alg ?? "RS256",
      }) +
      "." +
      part(claims);
    const signer =
      [next, restricted, small].find((key) => key.jwk.kid === options.kid) ??
      first;
    if (signer === next && !keys.some((key) => key.kid === "two"))
      keys.push({ ...next.jwk, key_ops: ["verify"] });
    const signature = sign("RSA-SHA256", Buffer.from(data), signer.privateKey);
    if (options.tamper) signature[0] ^= 1;
    res.end(
      JSON.stringify({
        token_type: "Bearer",
        access_token: "access",
        id_token: data + "." + signature.toString("base64url"),
      }),
    );
  }
  try {
    await exercise({
      provider,
      register,
      counters,
      callbacks,
      loopbackCertificate: tls.cert,
    });
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => {
      server.close(resolve);
    });
  }
  assert.equal(
    redirections,
    0,
    "a provider redirect must never receive the request",
  );
  if (failures.length) throw failures[0];
}

function hash(text) {
  return createHash("sha256").update(text).digest("base64url");
}
function part(value) {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}
function certificates() {
  const dir = mkdtempSync(join(tmpdir(), "voyd-test-issuer-"));
  const run = (...args) =>
    execFileSync("openssl", args, { cwd: dir, stdio: "pipe" });
  const read = (name) => readFileSync(join(dir, name), "utf8");
  try {
    writeFileSync(
      join(dir, "test.cnf"),
      "[req]\ndistinguished_name=dn\n[dn]\n[ca]\nbasicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign,cRLSign\nsubjectKeyIdentifier=hash\n" +
        "[leaf]\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=IP:127.0.0.1\n",
    );
    const base = [
      "req",
      "-new",
      "-config",
      "test.cnf",
      "-nodes",
      "-newkey",
      "rsa:2048",
      "-sha256",
    ];
    run(
      ...base,
      "-keyout",
      "ca.key",
      "-x509",
      "-days",
      "1",
      "-subj",
      "/CN=Voyd test CA",
      "-extensions",
      "ca",
      "-out",
      "ca.crt",
    );
    run(
      ...base,
      "-keyout",
      "web.key",
      "-subj",
      "/CN=test issuer",
      "-out",
      "web.csr",
    );
    run(
      "x509",
      "-req",
      "-in",
      "web.csr",
      "-CA",
      "ca.crt",
      "-CAkey",
      "ca.key",
      "-set_serial",
      "1",
      "-days",
      "1",
      "-sha256",
      "-extfile",
      "test.cnf",
      "-extensions",
      "leaf",
      "-out",
      "web.crt",
    );
    return { ca: read("ca.crt"), cert: read("web.crt"), key: read("web.key") };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
