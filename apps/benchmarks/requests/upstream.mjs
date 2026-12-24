import { createServer } from "node:http";
import { parentPort, workerData as delay } from "node:worker_threads";
import { rates } from "./customers.mjs";

const server = createServer((req, res) => {
  const id = Number(req.url.slice("/accounts/".length));
  const body = JSON.stringify({ id, rate: rates[id] });
  res.writeHead(200, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(body),
  });
  if (delay) setTimeout(() => res.end(body), delay);
  else res.end(body);
});
server.listen(0, "127.0.0.1", () =>
  parentPort.postMessage(server.address().port),
);
