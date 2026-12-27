import type { IncomingMessage } from "node:http";

export type BodyInput = {
  request: IncomingMessage;
  maxBodyBytes: number;
  /** Present only when a prepared reader fell back after JSON.parse. */
  parsedBody?: unknown;
};
export type RequestInput = BodyInput & {
  params: Map<string, string>;
  query: URLSearchParams;
};

export class Rejection extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const utf8 = new TextDecoder("utf-8", { fatal: true });

export async function readJsonText(input: BodyInput, optional = false) {
  const { request, maxBodyBytes } = input;
  if (Number(request.headers["content-length"]) > maxBodyBytes)
    throw tooLarge();
  const chunks = await readChunks(input);
  if (!chunks.length && optional) return;
  const header = request.headers["content-type"];
  if (header !== "application/json") {
    const media = header?.split(";")[0].trim().toLowerCase();
    if (media !== "application/json" && !media?.endsWith("+json"))
      throw new Rejection(415, "Expected a JSON request body");
  }
  try {
    return utf8.decode(chunks.length === 1 ? chunks[0] : Buffer.concat(chunks));
  } catch {
    throw new Rejection(400, "Invalid JSON at $.body");
  }
}

export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new Rejection(400, "Invalid JSON at $.body");
  }
}

const tooLarge = () =>
  new Rejection(413, "Request body exceeds the configured limit");

/** One wait for the entire body. Do not destroy an oversized stream before
 * the listener has sent 413, or interpret a partial upload as complete. */
function readChunks({ request, maxBodyBytes }: BodyInput) {
  return new Promise<Buffer[]>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let bytes = 0;
    function data(chunk: Buffer) {
      bytes += chunk.length;
      if (bytes > maxBodyBytes) return fail(tooLarge());
      if (chunk.length) chunks.push(chunk);
    }
    function end() {
      clear();
      resolve(chunks);
    }
    function fail(error: unknown) {
      clear();
      reject(error);
    }
    function close() {
      fail(new Error("Request closed before the end of the body"));
    }
    function clear() {
      request.off("data", data);
      request.off("end", end);
      request.off("error", fail);
      request.off("close", close);
    }
    if (request.readableEnded) {
      end();
      return;
    }
    if (request.destroyed) {
      close();
      return;
    }
    request.on("error", fail);
    request.on("close", close);
    request.on("end", end);
    request.on("data", data);
  });
}

export function checkKeys(text: string) {
  // JSON.parse silently replaces repeated keys. Scan only valid JSON, honoring
  // quoted strings and escapes so "id" and "\u0069d" collide in the same object.
  const objects: Set<string>[] = [];
  for (const [token] of text.matchAll(/[{}]|"(?:\\.|[^"\\])*"(?:\s*:)?/g)) {
    if (token === "{") {
      if (objects.length >= 128)
        throw new Rejection(400, "JSON nesting limit exceeded at $.body");
      objects.push(new Set());
    } else if (token === "}") {
      objects.pop();
    } else if (token.endsWith(":")) {
      const fields = objects.at(-1)!;
      const key: string = JSON.parse(token.slice(0, -1));
      if (fields.has(key))
        throw new Rejection(400, "Duplicate field in $.body");
      fields.add(key);
    }
  }
}
