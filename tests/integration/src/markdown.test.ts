import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { sdk } from "../../sdk.js";
import { grant, loadVoydPackageAdapters } from "@voyd-lang/sdk";
import { renderNodeToString } from "@voyd-lang/vx-dom";
import { expect, it } from "vitest";

const source = `
use pkg::markdown::{ StaticHtml, markdown, to_static, from_static }
use std::vx::all

pub fn view(source: String) -> Html<i32>
  <article><Markdown source={source} /></article>

pub fn render_nodes(nodes: StaticHtml) -> Html<i32>
  from_static<i32>(nodes)

pub fn count(source: String) -> i32
  to_static(source.as_slice()).len()
`;

it("loads an installed Markdown provider only with a grant and renders its typed data through VX", async () => {
  const startDir = await mkdtemp(join(tmpdir(), "voyd-markdown-"));
  try {
    const scope = join(startDir, "node_modules", "@voyd-lang");
    await mkdir(scope, { recursive: true });
    await symlink(
      fileURLToPath(new URL("../../../packages/markdown", import.meta.url)),
      join(scope, "markdown"),
      "junction",
    );
    const entryPath = join(startDir, "app.voyd");
    await writeFile(entryPath, source);
    const program = await sdk.compile({ entryPath, optimize: true });
    if (!program.success) throw new Error(JSON.stringify(program.diagnostics));
    const interfaceIds = ["voyd:markdown/renderer@2"];
    const { wasm } = program;
    const call = { entryName: "count", args: ["# Header"] };
    await expect(program.run(call)).rejects.toMatchObject({
      name: "UnhandledCapabilityError",
    });
    const adapters = await loadVoydPackageAdapters({
      startDir,
      wasm,
      interfaceIds,
    });
    expect(adapters[0]?.contract.functions).toEqual(program.external.functions);
    await expect(
      program.run({
        ...call,
        grants: [...adapters.map((provider) => grant.adapter(provider))],
      }),
    ).resolves.toBe(2);
    const invalid = {
      $variant: "Element",
      tag: "p",
      attrs: {},
      child_count: 1,
    };
    await expect(
      program.run({ entryName: "render_nodes", args: [[invalid]] }),
    ).rejects.toMatchObject({
      name: "VoydPanic",
      message: "Assertion failed: Invalid Markdown child count",
    });
    const render = async (source: string) =>
      renderNodeToString(
        await program.run({
          entryName: "view",
          args: [source],
          grants: [...adapters.map((provider) => grant.adapter(provider))],
        }),
      );
    await expect(render("# A & B\n\n<script>hi</script>")).resolves.toBe(
      "<article><h1>A &amp; B</h1>&lt;script&gt;hi&lt;/script&gt;</article>",
    );
    await expect(render("| Name |\n| ---: |\n| ~~old~~ |")).resolves.toBe(
      '<article><table><thead><tr><th align="right">Name</th></tr></thead><tbody><tr><td align="right"><del>old</del></td></tr></tbody></table></article>',
    );
  } finally {
    await rm(startDir, { recursive: true, force: true });
  }
});
