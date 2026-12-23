import { createRequire } from "node:module";
import { existsSync, lstatSync } from "node:fs";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { json } from "./files.js";
import { templates } from "./templates.js";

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
  const files: Record<string, string> = {
    "package.json": manifest(target, options),
    ".gitignore": "node_modules/\ndist/\napp.wasm\n",
    "README.md": `# ${basename(target)}

Install with \`npm install\`, run \`npm test\`, then start with \`npm run dev\`.
${starter.instructions}
`,
    ...starter.files,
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

const manifest = (
  target: string,
  { template, published }: Bootstrap,
): string => {
  const local = fileURLToPath(new URL("../../../", import.meta.url));
  const checkout =
    !published &&
    existsSync(join(local, "packages", "compiler", "package.json"));
  const { version } = createRequire(import.meta.url)("../package.json");
  const spec = (path: string) =>
    checkout ? pathToFileURL(join(local, path)).href : `^${version}`;
  const name = basename(target)
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-");
  return (
    json({
      name: name || "voyd-app",
      private: true,
      type: "module",
      scripts: {
        test: "voyd test src --fail-empty-tests",
        check: "voyd --check src",
        ...templates[template].scripts,
      },
      devDependencies: {
        "@voyd-lang/cli": spec("apps/cli"),
        ...(template === "vx-spa" && {
          "@voyd-lang/sdk": spec("packages/sdk"),
          "@voyd-lang/vx-dom": spec("packages/vx-dom"),
          vite: "^7.3.5",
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
