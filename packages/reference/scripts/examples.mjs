import { globSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

export const directory = resolve(import.meta.dirname, "../examples");
export const files = () =>
  globSync("**/*.{ts,voyd}", { cwd: directory })
    .map((file) => file.replaceAll("\\", "/"))
    .sort();

// The CLI exercises this whole project, including the generated npm scripts.
// Read the shipped source for the tutorial without running its files in isolation.
export function exampleSources() {
  const paths = new Map(
    files().map((file) => [file, resolve(directory, file)]),
  );
  const starter = resolve(
    import.meta.dirname,
    "../../../apps/cli/templates/vx-static/src",
  );
  for (const file of ["main.voyd", "journal.voyd"])
    paths.set("vx-static/" + file, resolve(starter, file));
  const pages = resolve(starter, "../../vx-ssr/src");
  for (const file of [
    "routes.voyd",
    "site.voyd",
    "server.voyd",
    "pages/profile.voyd",
    "pages/posts.voyd",
    "pages/posts/server/load.voyd",
    "pages/profile/server/load.voyd",
    "server/api.voyd",
    "browser.voyd",
  ])
    paths.set("vx-ssr/" + file, resolve(pages, file));
  // The CLI and native suites run this program with scoped file grants.
  paths.set(
    "static-files/main.voyd",
    resolve(import.meta.dirname, "../../../examples/static-files/main.voyd"),
  );
  return paths;
}

// Only publish regions from real source files. Test setup, checks and helper
// declarations can surround a region without becoming part of the lesson.
export function loadExamples() {
  const examples = new Map();
  for (const [file, path] of exampleSources()) {
    const source = readFileSync(path, "utf8").replaceAll("\r\n", "\n");
    const lines = source.split("\n");
    let start;
    for (const [index, line] of lines.entries()) {
      const marker = /^( *)\/\/ #(region|endregion)(?: ([\w-]+))?$/.exec(line);
      if (!marker) continue;
      const [, indent, kind, name] = marker;
      if (kind === "region") {
        if (start || !name)
          throw Error("Invalid region in " + file + ":" + (index + 1));
        start = { key: file + "#" + name, index: index + 1, indent };
        continue;
      }
      if (!start || indent !== start.indent || name)
        throw Error("Unexpected endregion in " + file + ":" + (index + 1));
      const body = lines
        .slice(start.index, index)
        .map((line) => {
          if (line && !line.startsWith(indent))
            throw Error("Bad indentation in " + start.key);
          return line.slice(indent.length);
        })
        .join("\n");
      if (!body.trim() || examples.has(start.key))
        throw Error("Empty or repeated example " + start.key);
      examples.set(start.key, body);
      start = undefined;
    }
    if (start) throw Error("Unclosed example " + start.key);
    examples.set(file, source.trimEnd());
  }
  return examples;
}

// Keep GitHub-readable fences in the Markdown. Site builds always render
// from the fixtures, even while a writer is editing a file in watch mode.
export function renderExamples(markdown, examples, path) {
  const lines = markdown.split("\n");
  const output = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const location = path + ":" + (i + 1);
    const marker = /^<!-- example: ([\w./#-]+) -->$/.exec(line);
    if (!marker) {
      if (/^\s*```(?:voyd|typescript|ts)\b/.test(line))
        throw Error("Missing example marker in " + location);
      if (line.startsWith("<!-- example:"))
        throw Error("Invalid example marker in " + location);
      output.push(line);
      continue;
    }

    const key = marker[1];
    const source = examples.get(key);
    if (!source) throw Error("Unknown example " + key + " in " + location);
    const language = key.split("#")[0].endsWith(".ts") ? "typescript" : "voyd";
    const fence = "```" + language;
    if (lines[++i] !== fence)
      throw Error("Expected " + fence + " after " + location);
    while (++i < lines.length && !lines[i].startsWith("```")) {
      if (lines[i].startsWith("<!-- example:")) break;
    }
    if (lines[i] !== "```") throw Error("Unclosed example at " + location);
    output.push(line, fence, source, "```");
  }
  return output.join("\n");
}
