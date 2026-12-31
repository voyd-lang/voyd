import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHighlighter } from "shiki";

const syntaxFile = (name) =>
  JSON.parse(
    readFileSync(new URL(`../syntaxes/${name}.json`, import.meta.url), "utf8"),
  );

const highlighter = await createHighlighter({
  langs: [
    syntaxFile("voyd.tmLanguage"),
    { ...syntaxFile("voyd-markdown-injection"), name: "fences" },
  ],
  themes: ["github-dark"],
});

function tokenize(code, language = "voyd") {
  const grammar = highlighter.getLanguage(language);
  let state;
  const tokens = code.split("\n").flatMap((line) => {
    const { ruleStack, tokens } = grammar.tokenizeLine(line, state);
    state = ruleStack;
    return tokens.map(({ startIndex, endIndex, scopes }) => ({
      text: line.slice(startIndex, endIndex),
      scope: scopes.at(-1),
    }));
  });
  assert.equal(state.depth, 1, "syntax scopes leaked at end of source");
  return tokens;
}

function hasScope(tokens, text, scope) {
  assert.ok(
    tokens.some(
      (token) => token.text === text && token.scope === scope + ".voyd",
    ),
    `Expected ${JSON.stringify(text)} in ${scope}. Got ${JSON.stringify(tokens.filter((t) => t.text === text))}`,
  );
}

const code = [
  "#!no_prelude",
  "//! A tiny view.",
  "use std::vx::all",
  "/// Button state.",
  "pub attribute caption(name: String) on field",
  "@voyd::derive(Labels)",
  "each f in T.fields where f.has(src::labels::caption):",
  "  let note = $f.attr(caption)?.name",
  "pub obj Button { priv busy: bool }",
  "union Msg",
  "  Save",
  "  Reset",
  '@effect(id: "example.read")',
  "trait Input",
  "  resume fn read(self) -> String",
  "impl Button",
  "  fn render(~self): (Input, open) -> Html<Msg>",
  "    <section><p>Press<strong>here</strong></p>",
  "      <button disabled={self.busy} on_click={() => Msg::Save {}}>Save</button>",
  '      <h2>{"name: ${Input::read()} \\${literal}"}</h2>',
  "      <hr />",
  "    </section>",
  "fn '..'() = 7",
  'test "range"',
  "  items.each do(then): use_item(then)",
  "  let bits = (0b1010_1001, 0xCA_FEi64)",
  "  with Clock = Fixed {}",
  "    for café in 0..=1_234i64:",
  '      let next = profile?.nickname ?? "unknown"',
  "      next.match",
  "        Some { value }: value",
  "        None: void",
  "  // A comment can contain operators /= and names.",
].join("\n");
const tokens = tokenize(code);
hasScope(tokens, "#!no_prelude", "meta.preprocessor");
hasScope(tokens, "/// Button state.", "comment.line.documentation");
hasScope(tokens, "@effect", "entity.other.attribute-name");
for (const name of ["@voyd::derive", "src::labels::caption", "caption"])
  hasScope(tokens, name, "entity.other.attribute-name");
for (const keyword of ["attribute", "obj", "trait", "union", "test"])
  hasScope(tokens, keyword, "storage.type");
hasScope(tokens, "priv", "storage.modifier");
for (const keyword of ["match", "with", "resume"])
  hasScope(tokens, keyword, "keyword.control");
for (const operator of ["?.", "??", "~", "..=", "::"])
  hasScope(tokens, operator, "keyword.operator.access");
for (const tag of ["section", "strong", "button", "hr"])
  hasScope(tokens, tag, "entity.name.tag");
hasScope(tokens, "on_click", "entity.other.attribute-name");
hasScope(tokens, "Msg", "entity.name.type");
hasScope(tokens, "open", "keyword.other.effect-row");
hasScope(tokens, "read", "entity.name.function.call");
const chain = tokenize("input.then(parse).else(recover)");
hasScope(chain, "then", "entity.name.function.call");
hasScope(chain, "else", "entity.name.function.call");
hasScope(tokenize("if ready: 1 else: 0"), "else", "keyword.control");
hasScope(tokens, "each", "entity.name.function.call");
hasScope(tokenize("each f in T.fields:"), "each", "keyword.control");
hasScope(tokens, "then", "variable.other");
hasScope(tokens, "'..'", "entity.name.function");
hasScope(tokens, "café", "variable.other");
hasScope(tokens, "1_234i64", "constant.numeric");
hasScope(tokens, "0xCA_FEi64", "constant.numeric");
hasScope(tokens, "0b1010_1001", "constant.numeric");
hasScope(tokens, "\\$", "constant.character.escape");
assert.equal(
  tokens.filter(
    (token) => token.scope === "meta.interpolation.voyd" && token.text === "${",
  ).length,
  1,
);
const fences = tokenize(
  ["```voyd", "obj Entry {}", "```"].join("\n"),
  "fences",
);
hasScope(fences, "Entry", "entity.name.type");
highlighter.dispose();

const config = JSON.parse(
  readFileSync(
    new URL("../language-configuration.json", import.meta.url),
    "utf8",
  ),
);
function splitIndent(before, after) {
  return config.onEnterRules.find(
    ({ beforeText, afterText }) =>
      new RegExp(beforeText).test(before) && new RegExp(afterText).test(after),
  )?.action.indent;
}
assert.equal(splitIndent("  let title = post", ".title"), "indent");
assert.equal(splitIndent("  posts[0]", "?.title"), "indent");
assert.equal(splitIndent("    .slice()", ".to_string()"), undefined);
assert.equal(splitIndent("    ?.author", "?.name"), undefined);
assert.equal(splitIndent("  // post", ".title"), undefined);
assert.equal(splitIndent("  1", "..5"), undefined);
assert.equal(splitIndent("  1", ".5"), undefined);

const indents = new RegExp(config.indentationRules.increaseIndentPattern);
for (const header of [
  'test "range"',
  "fn count() -> i32",
  "  priv fn value(self) -> i32",
  "fn get(n: i32 = 0)",
  "union Msg",
  "impl Msg",
  "with Log = Sink {}",
  "msg.match",
  "if ok:",
  "try open",
]) {
  assert.ok(indents.test(header), header);
}
for (const line of [
  "let count = 2",
  "fn sum() -> i32 = left()",
  "fn twice(n: i32) = n * 2",
  "  // head:",
  "    .slice(bytes: 0, len: 2)",
  "    ?.title",
]) {
  assert.ok(!indents.test(line), line);
}
console.log("Voyd syntax and indentation checks passed");
