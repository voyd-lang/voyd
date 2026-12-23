import { readdir, readFile, stat } from "node:fs/promises";
import type { Shard } from "./commands.js";
import { existsSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { encodeJson } from "@voyd-lang/sdk/js-host";

export const entryFile = (path: string, preferPackage = false): string => {
  const target = resolve(path);
  if (statSync(target).isFile()) return target;
  const names = preferPackage
    ? ["pkg.voyd", "main.voyd"]
    : ["main.voyd", "pkg.voyd"];
  for (const dir of [target, join(target, "src")]) {
    const candidate = names
      .map((name) => join(dir, name))
      .find((file) => existsSync(file) && statSync(file).isFile());
    if (candidate) return candidate;
  }
  throw new Error(
    `No main.voyd or pkg.voyd found in ${target} or its src directory`,
  );
};

export const json = (value: unknown): string =>
  JSON.stringify(
    value,
    (_key, item) => {
      if (typeof item === "bigint") return `${item}n`;
      if (item instanceof Uint8Array) return [...item];
      return item;
    },
    2,
  );

export const printValue = (value: unknown): void => {
  if (value === null || value === undefined) return;
  // Objects use the same encoding as std::json and --args. A standalone
  // scalar is convenient to consume as plain text in a shell pipeline.
  console.log(typeof value === "object" ? encodeJson(value) : String(value));
};

/** A lexical prefilter skips unrelated programs, including negative examples.
 * Only the compiler creates and names test cases; no source is rewritten. */
export const discoverTests = async (
  root: string,
  shard?: Shard,
): Promise<string[]> => {
  const info = await stat(root);
  const files = info.isDirectory() ? await scan(root) : fileTargets(root);
  const candidates: string[] = [];
  for (const file of files.sort()) {
    if (/^[ \t]*test\b/m.test(await readFile(file, "utf8")))
      candidates.push(file);
  }
  if (!shard) return candidates;
  return candidates.filter((_, index) => index % shard.count === shard.index);
};

const fileTargets = (file: string): string[] => {
  if (!file.endsWith(".voyd")) return [];
  if (file.endsWith(".test.voyd")) return [file];
  const companion = file.replace(/\.voyd$/, ".test.voyd");
  return existsSync(companion) ? [file, companion] : [file];
};

const ignored = new Set([
  "node_modules",
  "dist",
  "build",
  "target",
  "coverage",
]);
const scan = async (directory: string): Promise<string[]> => {
  const files: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || ignored.has(entry.name)) continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...(await scan(path)));
    if (entry.isFile() && entry.name.endsWith(".voyd")) files.push(path);
  }
  return files;
};
