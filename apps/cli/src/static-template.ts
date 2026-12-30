import { readFileSync } from "node:fs";

/** The walkthrough and the shipped starter use the same Voyd source. */
export const staticFiles = {
  "grants.json":
    JSON.stringify(
      {
        profiles: {
          dev: { grants: publish(".voyd-dev") },
          build: { grants: ["fs.read_dir:public", ...publish("dist")] },
          test: { grants: [] },
        },
      },
      null,
      2,
    ) + "\n",
  get "src/main.voyd"() {
    return source("main");
  },
  get "src/lib/site.voyd"() {
    return source("lib/site");
  },
  get "src/journal.voyd"() {
    return source("journal");
  },
};

function source(name: string) {
  const path = new URL(
    "../templates/vx-static/src/" + name + ".voyd",
    import.meta.url,
  );
  return readFileSync(path, "utf8").replace(
    /^\/\/ #(?:end)?region.*\r?\n/gm,
    "",
  );
}

// The publisher stages a file before replacing a page or its ownership list.
function publish(root: string) {
  const temp = root + "/.voyd-next";
  const pages = root + "/*.html";
  const manifest = root + "/.voyd-pages";
  return [
    "fs.create_dir:" + root,
    "fs.read_file:" + temp,
    "fs.read_file:" + manifest,
    "fs.read_file:" + pages,
    "fs.write_file:" + temp,
    "fs.rename:" + temp,
    "fs.rename:" + manifest,
    "fs.rename:" + pages,
    "fs.remove_file:" + temp,
    "fs.remove_file:" + pages,
  ];
}

export function staticScripts(cli: string) {
  return {
    test: cli + " test src --fail-empty-tests --grants grants.json#test",
    compile: cli + " build src --opt --out app.wasm",
    pages:
      cli + " run src --opt-level voyd --entry dev --grants grants.json#dev",
    dev: "npm run pages && vite",
    build:
      cli +
      " run src --opt-level voyd --grants grants.json#build && vite build",
    preview: "vite preview",
  };
}
