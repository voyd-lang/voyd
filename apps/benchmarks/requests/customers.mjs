import { open } from "node:fs/promises";
import { Agent, get } from "node:http";

export const rates = /* @__PURE__ */ Uint8Array.from(
  { length: 4096 },
  (_, id) => (id * 7 + 3) % 13,
);

// Identical host work in both processes. The separately hosted HTTP service
// returns JSON, while a positional file read uses the OS page cache.
export async function customers({ path, port, concurrency }) {
  const file = await open(path, "r");
  const agent = new Agent({ keepAlive: true, maxSockets: concurrency });
  const reads = { memory: 0, file: 0, remote: 0 };
  return {
    reads,
    memory(id) {
      reads.memory++;
      return rates[id];
    },
    async file(id) {
      const result = await file.read(Buffer.allocUnsafe(1), 0, 1, id);
      if (result.bytesRead !== 1) throw Error("Missing account");
      reads.file++;
      return result.buffer[0];
    },
    async remote(id) {
      const body = await new Promise((resolve, reject) => {
        const req = get(
          {
            host: "127.0.0.1",
            port,
            agent,
            path: "/accounts/" + id,
            timeout: 5000,
          },
          (res) => {
            let data = "";
            res.setEncoding("utf8");
            res.on("data", (chunk) => {
              data += chunk;
            });
            res.on("end", () => resolve(data));
            res.on("error", reject);
          },
        );
        req.on("timeout", () =>
          req.destroy(Error("Account request timed out")),
        );
        req.on("error", reject);
      });
      const account = JSON.parse(body);
      if (account.id !== id || !Number.isInteger(account.rate))
        throw Error("Incorrect account response");
      reads.remote++;
      return account.rate;
    },
  };
}
