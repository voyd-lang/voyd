import { grant } from "@voyd-lang/sdk/grants";
// Run from the native integration test while Rust owns a live Web service.
// Replay each case on Node using exactly the same bytes and compare the wire.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { serveWebModule } from "@voyd-lang/sdk/web";

const [file, native] = process.argv.slice(2);
const fixture = basename(file).split(".")[0];
const app = await serveWebModule({
  wasm: readFileSync(file),
  port: 0,
  client: "export {};",
  exposeOpenApi: true,
  maxBodyBytes: 256,
  run: {
    grants: [
      grant.handler("voyd.test.startup.read", (control) =>
        control.tail("private"),
      ),
    ],
  },
  request: {
    grants: [
      grant.handler("voyd.test.user-reader.read", async (control, id) => {
        if (id === 300) throw new Error("child read failed");
        return control.tail(id);
      }),
    ],
  },
});

const raw = async (url, path, options) => {
  const response = await fetch(url + path, {
    ...options,
    signal: AbortSignal.timeout(4000),
  });
  const text = await response.text();
  return {
    status: response.status,
    type: response.headers.get("content-type"),
    sniff: response.headers.get("x-content-type-options"),
    allow: response.headers.get("allow"),
    text: path === "/openapi.json" ? JSON.parse(text) : text,
  };
};
let checks = 0;
async function compare(path, options) {
  const [a, b] = await Promise.all([
    raw(native, path, options),
    raw(app.url, path, options),
  ]);
  assert.deepEqual(a, b, fixture + " " + path + " " + (options?.body ?? ""));
  checks++;
}
const post = (path, body, type = "application/json") =>
  compare(path, { method: "POST", headers: { "content-type": type }, body });
try {
  await compare("/openapi.json");
  await compare("/__voyd/client.js");
  if (fixture === "reading") {
    for (const path of [
      "/",
      "/api/books/1",
      "/api/books/2?paris=true",
      "/api/books/99",
      "/api/books/2?paris=maybe",
    ])
      await compare(path);
    for (const branch of ["London", "Paris", "Atlantis"])
      await post("/api/view", JSON.stringify({ $variant: branch }));
  } else if (fixture === "views") {
    for (const mode of [0, 1, 2, 3, 4]) await compare("/preview/" + mode);
  } else if (fixture === "payload") {
    const data = JSON.stringify({
      sequence: "9223372036854775807",
      data: "AAH/",
      previous: { sequence: "1", data: "" },
    });
    for (const body of [
      data,
      '{"sequence":"1","data":"!"}',
      '{"sequence":"1","data":"","extra":3}',
      data.replace("9223372036854775807", "9223372036854775808"),
      '{"sequence":1,"data":"","\\u0064ata":"AAH/"}',
      "x".repeat(257),
      Buffer.from([0xc3, 0x21]),
    ])
      await post("/entries", body);
    await post("/entries", data, "application/example+json; charset=utf-8");
    await post("/entries", "{}", "text/plain");
    await compare("/entries");
    for (const path of [
      "/tags?tag=C%2B%2B&tag=Voyd+web",
      "/tags?tag=a&limit=10",
      "/recent?tag=two",
      "/tags?missing=3",
      "/tags?tag=a&limit=1&limit=2",
    ]) {
      await compare(path, { headers: { "x-user": "Ada" } });
    }
    await compare("/tags?tag=test");
  } else {
    for (const path of [
      "/health",
      "/missing",
      "/v%69sits",
      "/visits",
      "/private",
      "/api/users/import",
      "/api/users/42",
      "/api/users/7?verbose=true",
      "/api/users/2?verbose=42",
      "/remote/3",
      "/remote/2147483648",
      "/remote/-9",
      "/parallel",
      "/child_error",
      "/readings/1/2?enabled=true&status=202",
      "/readings/1/2?status=599&enabled=true",
      "/readings/3/4",
      "/readings/5/7",
      "/scale/2?amount=1.5",
      "/scale/2?amount=-0",
      "/scale/2?amount=1e-9",
      "/scale/3?amount=1e19",
      "/scale/0?amount=0",
      "/readings/%31/2?status=205&enabled=false",
      "/api/users/%FE",
    ])
      await compare(path);
    await compare("/health", { method: "HEAD" });
    await compare("/api/users/import", { method: "POST" });
    await compare("/readings/5/8", { method: "POST" });
    // Exercise a body-only layout with two arrays of different lengths.
    // Compare errors as well as successful reordered and escaped inputs.
    const scores =
      '{"rows":[{"n":1,"active":true},{"active":false,"n":2},{"n":3,"active":true},{"n":4,"active":true},{"n":5,"active":true}],"offsets":[1,2,3,4,5,6,7,8,9],"scale":1.25}';
    for (const body of [
      scores,
      "\ufeff" + scores,
      scores.replace('"n":1', '"\\u006e":1'),
      scores.replace('"n":1', '"n":1,"\\u006e":2'),
      scores.replace('"n":1', '"n":1,"n":2'),
      scores.replace('"n":1', '"n":1.0'),
      scores.replace('"n":5', '"n":2147483648'),
      scores.replace('"n":5', '"other":5'),
      scores.replace('"n":5,', ""),
      scores.replace("1.25", "1e100"),
      scores.replace("true", "1"),
      scores + "[]",
      '{"scale":0,"rows":[],"offsets":[]}',
    ])
      await post("/scores", body);
    const data =
      '{"offsets":[-2,5],"rows":[{"active":true,"data":{"n":7}},{"data":{"n":90},"active":false}],"base":1}';
    for (const body of [
      data,
      '{"base":1e2, "rows":[], "offsets":[-2.0,3]} ',
      data.replace('"n":7', '"n":7,"extra":1'),
      data.replace('"n":7', '"n":7,"\\u006e":8'),
      data.replace("true", "1"),
      data.replace('"n":7', ""),
      data.replace("-2,5", "-2,2147483648"),
      data.replace("[-2,5]", "{}"),
      "{",
      data + "{}",
    ])
      await post("/batch/42", body);
    await Promise.all(
      Array.from({ length: 20 }, (_, i) => compare("/remote/" + (i + 30))),
    );
    // Wait for the blocked operation to actually start before closing its
    // socket. The second barrier only resolves when the Rust future drops.
    const cancel = new AbortController();
    const waiting = fetch(native + "/remote/1001", {
      signal: cancel.signal,
    }).then(
      () => false,
      () => true,
    );
    assert.equal((await raw(native, "/remote/1002")).status, 202);
    cancel.abort();
    assert(await waiting);
    assert.equal((await raw(native, "/remote/1003")).status, 202);
    await compare("/health");
  }
  console.log(basename(file), checks, "matching HTTP exchanges");
} finally {
  await app.close();
}
