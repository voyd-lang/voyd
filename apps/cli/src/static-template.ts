import { readFileSync } from "node:fs";

/** The walkthrough and the shipped starter use the same Voyd source. */
export const staticFiles = {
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

export function staticScripts(cli: string) {
  const grants = (root: string) =>
    ["create_dir", "read", "write", "rename", "remove_file"]
      .map((op) => "--grant fs." + op + ":" + root)
      .join(" ");
  return {
    compile: cli + " build src --opt --out app.wasm",
    pages: cli + " run src --opt-level voyd --entry dev " + grants(".voyd-dev"),
    dev: "npm run pages && vite",
    build:
      cli +
      " run src --opt-level voyd --grant fs.read_dir:public " +
      grants("dist") +
      " && vite build",
    preview: "vite preview",
  };
}
