import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { runtime } from "./build.mjs";
import { median } from "./stats.mjs";

// Both camera positions were independently rendered by all five programs.
// Hash the raw RGB bytes, so a single-target run has the same checks.
const expected = {
  "320x180": [
    "99215b2151c3415632665a6d595c0552ed48fb078b179aab0896f9842e899a63",
    "dcc96e1efa532fe3d393795269e73a78d63540a671e05825976b4d7de7e1da9a",
  ],
  "96x54": [
    "98b7eb9624a98b9c0a38e65a14542928b39ab9c7d618eb9ebaed5895677be716",
    "1f83168a5d3338659340e0c3d2605a6d27351f05b07522aeecf0a26d4637692d",
  ],
};

export function ray(target, { width, height, warmup, samples }, out) {
  const { name, command, args } = target;
  const frames = warmup + samples;
  const dir = mkdtempSync(join(out, "frames-"));
  const hashes = expected[width + "x" + height];
  try {
    const stdout = execFileSync(
      command,
      [...args, "ray", String(width), String(height), String(frames), dir],
      { ...runtime(name), encoding: "utf8", timeout: 120000 },
    );
    const times = stdout.trim().split(/\s+/).map(Number);
    assert.equal(times.length, frames);
    assert(
      times.every((ms) => Number.isFinite(ms) && ms > 0),
      stdout,
    );
    for (let i = 0; i < frames; i++) {
      const pixels = readFileSync(join(dir, i + ".rgb"));
      assert.equal(pixels.length, width * height * 3);
      const digest = createHash("sha256").update(pixels).digest("hex");
      assert.equal(
        digest,
        hashes[i % 2],
        `${name} produced different pixels on frame ${i}`,
      );
      if (i === 0)
        writeFileSync(join(out, name + ".png"), png(width, height, pixels));
    }
    const runsMs = times.slice(warmup);
    return {
      frameMs: median(runsMs),
      warmupMs: times.slice(0, warmup),
      runsMs,
      hashes,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// A small lossless preview without a platform-specific image dependency.
function png(width, height, rgb) {
  const chunk = (name, data) => {
    const bytes = Buffer.alloc(data.length + 12);
    bytes.writeUInt32BE(data.length);
    bytes.write(name, 4);
    data.copy(bytes, 8);
    bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
    return bytes;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const stride = width * 3;
  const rows = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    rgb.copy(rows, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
