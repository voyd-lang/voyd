import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { sdk } from "../../sdk.js";
import { grant, loadVoydPackageAdapters } from "@voyd-lang/sdk";
import { renderNodeToString } from "@voyd-lang/vx-dom";
import { beforeAll, expect, it } from "vitest";

const source = `
use src::post as article
use pkg::markdown::{ StaticHtml, Markdown, to_static, from_static, Frontmatter, FrontmatterFailure, parse_frontmatter }
use std::data::{ DecodeOptions, IgnoreUnknownFields }
use pkg::vx::all

pub fn page(source: String) -> Result<portable::Html<void>, FrontmatterFailure>
  article::main(source)

pub type Details = { title: String, author?: { active: bool, score: f64, count: i32 } }

pub fn details(source: String) -> Result<Frontmatter<Details>, FrontmatterFailure>
  let options = DecodeOptions { unknown_fields: IgnoreUnknownFields {} }
  parse_frontmatter<Details>(source.as_slice(), options: options)

pub fn view(source: String) -> portable::Html<void>
  portable::snapshot(<article><Markdown source={source} /></article>)

pub fn render_nodes(nodes: StaticHtml) -> portable::Html<void>
  portable::snapshot(from_static(nodes))

pub fn count(source: String) -> i32
  to_static(source.as_slice()).len()
`;

const example = new URL("../../../examples/flog-frontmatter/", import.meta.url);
let fixture: Awaited<ReturnType<typeof loadMarkdown>>;

beforeAll(async () => {
  fixture = await loadMarkdown();
});

async function loadMarkdown() {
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
    await copyFile(new URL("main.voyd", example), join(startDir, "post.voyd"));
    await writeFile(entryPath, source);
    const program = await sdk.compile({ entryPath, optimize: true });
    if (!program.success) throw new Error(JSON.stringify(program.diagnostics));
    const interfaceIds = [
      "voyd:markdown/renderer@2",
      "voyd:markdown/frontmatter@1",
    ];
    const { wasm } = program;
    const adapters = await loadVoydPackageAdapters({
      startDir,
      wasm,
      interfaceIds,
    });
    expect(adapters).toHaveLength(1);
    const adapter = adapters[0]!;
    return { program, adapter, grants: [grant.adapter(adapter)] };
  } finally {
    await rm(startDir, { recursive: true, force: true });
  }
}

it("loads the installed provider and renders typed Markdown through VX", async () => {
  const { program, adapter, grants } = fixture;
  expect(adapter.contract.functions).toEqual(program.external.functions);
  const call = { entryName: "count", args: ["# Header"] };
  await expect(program.run(call)).rejects.toMatchObject({
    name: "UnhandledCapabilityError",
  });
  await expect(program.run({ ...call, grants })).resolves.toBe(2);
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
        grants,
      }),
    );
  await expect(render("---\ntitle: Hello\n---")).resolves.toBe(
    "<article><hr><h2>title: Hello</h2></article>",
  );
  await expect(render("# A & B\n\n<script>hi</script>")).resolves.toBe(
    "<article><h1>A &amp; B</h1>&lt;script&gt;hi&lt;/script&gt;</article>",
  );
  await expect(render("| Name |\n| ---: |\n| ~~old~~ |")).resolves.toBe(
    '<article><table><thead><tr><th align="right">Name</th></tr></thead><tbody><tr><td align="right"><del>old</del></td></tr></tbody></table></article>',
  );
});

it("requires separate grants for parsing and rendering the flog example", async () => {
  const { program, adapter, grants } = fixture;
  const index = await readFile(new URL("content/index.md", example), "utf8");
  const page = { entryName: "page", args: [index] };
  for (const name of ["to_static", "split_frontmatter"]) {
    await expect(
      program.run({
        ...page,
        grants: [grant.adapter(adapter, { functions: [name] })],
      }),
    ).rejects.toMatchObject({ name: "UnhandledCapabilityError" });
  }
  const result = await program.run<{ $variant: string; value: unknown }>({
    ...page,
    grants,
  });
  expect(result.$variant).toBe("Ok");
  expect(renderNodeToString(result.value)).toBe(
    '<article><h1>Flog: field notes</h1><p>2026-12-27</p><ul><li>voyd</li><li>writing</li></ul><p>Welcome to <strong>flog</strong>. Read <a href="about.html">about this site</a>.</p></article>',
  );
});

const parse = (header: string, entryName = "page") =>
  fixture.program.run({
    entryName,
    args: [
      `---\r\n${header.replaceAll("\n", "\r\n")}\r\n---\r\n\r\n# Body\r\n---\r\n`,
    ],
    grants: fixture.grants,
  });
const body = "\r\n# Body\r\n---\r\n";

it("decodes nested optional records and preserves the body after CRLF fences", async () => {
  await expect(
    parse("title: |-\n  first\n  ---\n  last\nextra: 1", "details"),
  ).resolves.toEqual({
    $variant: "Ok",
    value: { metadata: { title: "first\n---\nlast" }, body },
  });
  await expect(
    parse(
      "title: >-\n  one\n  two\nauthor: { active: true, score: 1.5, count: -3 }",
      "details",
    ),
  ).resolves.toEqual({
    $variant: "Ok",
    value: {
      metadata: {
        title: "one two",
        author: { active: true, score: 1.5, count: -3 },
      },
      body,
    },
  });
  await expect(parse("title: 'true' # a string", "details")).resolves.toEqual({
    $variant: "Ok",
    value: { metadata: { title: "true" }, body },
  });
});

it("distinguishes schema paths from YAML source locations", async () => {
  for (const [header, category, path] of [
    ["title: Hello\ntags: []", "MissingField", "$.date"],
    ["title: Hello\ndate: today\ntags: [a, 1]", "TypeMismatch", "$.tags[1]"],
    ["title: Hello\ndate: today\ntags: []\nx: 1", "UnknownField", "$.x"],
  ] as const) {
    await expect(parse(header)).resolves.toMatchObject({
      $variant: "Err",
      error: { $variant: "DecodeError", category, path },
    });
  }
  await expect(parse("title: bad: data")).resolves.toMatchObject({
    $variant: "Err",
    error: {
      $variant: "FrontmatterError",
      code: "yaml",
      line: 2,
      column: 11,
    },
  });
});
