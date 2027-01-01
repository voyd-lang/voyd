import { createRequire } from "node:module";
import { existsSync, lstatSync } from "node:fs";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { json } from "./files.js";
import { checkoutFiles, templates } from "./templates.js";
import { vxFiles } from "./vx-template.js";

type Bootstrap = {
  template: keyof typeof templates;
  force?: boolean;
  dryRun?: boolean;
  published?: boolean;
};

export const bootstrap = async (directory: string, options: Bootstrap) => {
  const target = resolve(directory);
  const { template, dryRun, force } = options;
  const starter = templates[template];
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const checkout =
    !options.published &&
    existsSync(join(root, "packages", "sdk", "package.json"))
      ? root
      : undefined;
  // A private install:global bundle can have the same version as a different
  // registry release. Its Wasm compiler and browser adapter must agree on
  // the presentation protocol, even outside the installing Git worktree.
  const pkg = createRequire(import.meta.url)("../package.json");
  const snapshot =
    !checkout &&
    !options.published &&
    pkg.voydGitDir &&
    template.startsWith("vx-")
      ? fileURLToPath(new URL("../", import.meta.url))
      : undefined;
  const setup = checkout
    ? "This starter links to the local Voyd checkout. Run `npm ci` there first and keep the checkout available.\n\n"
    : snapshot
      ? "This starter links to the Voyd installation from `npm run install:global`. Reinstalling the snapshot updates the linked packages. Use `--published` to create a starter for the registry packages.\n\n"
      : "";
  const files: Record<string, string> = {
    "package.json": manifest({
      target,
      template,
      checkout,
      snapshot,
      version: pkg.version,
    }),
    ".gitignore": [
      "node_modules/",
      "dist/",
      "app.wasm",
      ...(template === "vx-ssr" ? ["client/generated/", ".data/"] : []),
      ...(template === "vx-static" ? [".voyd-dev/"] : []),
      ".env",
      ".env.*",
      "!.env.example",
      "*.local",
      ".DS_Store",
      "npm-debug.log*",
      "",
    ].join("\n"),
    "README.md": `# ${basename(target)}

${setup}Install with \`npm install\`, run \`npm test\`, then start with \`npm run dev\`.
${starter.instructions}
`,
    ...starter.files,
    ...((template === "vx-spa" || template === "vx-static") &&
      vxFiles({ staticSite: template === "vx-static", checkout: !!checkout })),
    ...((checkout || snapshot) && checkoutFiles),
  };

  if (!dryRun) {
    if (!force && existsSync(target) && (await readdir(target)).length) {
      throw new Error(
        `Directory ${target} is not empty. Use --force to replace starter files.`,
      );
    }
    const paths = Object.keys(files);
    for (const file of paths) verifyDestination(target, file);
    for (const file of paths) {
      const path = join(target, file);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, files[file]!, { flag: force ? "w" : "wx" });
    }
  }
  console.log(
    `${dryRun ? "Would create" : "Created"} ${template} project in ${target}`,
  );
  for (const file of Object.keys(files)) console.log(`  ${file}`);
  if (!dryRun)
    console.log(
      "Run npm install, npm test and npm run dev in the project directory.",
    );
};

const manifest = ({
  target,
  template,
  checkout,
  snapshot,
  version,
}: {
  target: string;
  template: Bootstrap["template"];
  checkout?: string;
  snapshot?: string;
  version: string;
}): string => {
  const spec = (name: string) => {
    const root = checkout ?? snapshot;
    if (!root) return `^${version}`;
    const directory = checkout
      ? join(checkout, name === "cli" ? "apps" : "packages", name)
      : name === "cli"
        ? root
        : join(root, "node_modules", "@voyd-lang", name);
    // npm encodes file paths itself. A pre-escaped space becomes a literal
    // "%20" in the symlink target, e.g. under macOS Application Support.
    return `file:${directory.split(sep).join("/")}`;
  };
  const cli = checkout ? "vt" : "voyd";
  const name = basename(target)
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-");
  return (
    json({
      name: name || "voyd-app",
      private: true,
      type: "module",
      scripts: {
        test: `${cli} test src --fail-empty-tests`,
        check: `${cli} check src`,
        ...templates[template].scripts(cli),
      },
      devDependencies: {
        "@voyd-lang/cli": spec("cli"),
        ...((template === "vx-spa" || template === "vx-ssr") && {
          "@voyd-lang/sdk": spec("sdk"),
          "@voyd-lang/vx-dom": spec("vx-dom"),
        }),
        ...(template === "vx-ssr" && {
          "@voyd-lang/auth": spec("auth"),
          "@voyd-lang/storage-lmdb": spec("storage-lmdb"),
        }),
        ...(template.startsWith("vx-") && {
          vite: "^7.3.8",
          tailwindcss: "^4.3.1",
          "@tailwindcss/vite": "^4.3.1",
          "@tailwindcss/typography": "^0.5.16",
        }),
      },
    }) + "\n"
  );
};

const verifyDestination = (root: string, file: string): void => {
  let path = root;
  for (const segment of ["", ...file.split("/")]) {
    path = join(path, segment);
    const info = lstatSync(path, { throwIfNoEntry: false });
    if (!info) return;
    if (
      info.isSymbolicLink() ||
      (segment === basename(file) ? !info.isFile() : !info.isDirectory())
    ) {
      throw new Error(`Cannot create a starter file at ${path}`);
    }
  }
};
