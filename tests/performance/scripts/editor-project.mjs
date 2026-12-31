// Keep the language server and SDK benchmarks on the same module graph.
export function editorProject({
  root = "",
  count = 500,
  functionsPerLeaf = 1,
  fields = false,
} = {}) {
  const modules = Array.from({ length: count }, (_, i) => "leaf_" + i);
  const source = [
    ...modules.map((name) => "use src::" + name + "::" + name),
    "pub fn main() -> i32",
    ...modules.map((name) => "  " + name + "()"),
  ].join("\n");
  const entryPath = root + "/src/main.voyd";
  const file = (name) => root + "/src/" + name + ".voyd";
  function leaf(name, revision) {
    const others = Array.from({ length: functionsPerLeaf - 1 }, (_, i) => {
      const head = "pub fn " + name + "_extra_" + i;
      return fields
        ? head + "(item: Item) -> i32\n  item.value + " + i + "\n"
        : head + "() -> i32\n  " + i + "\n";
    });
    return [
      ...(fields ? ["use src::model::Item"] : []),
      "/// revision " + revision,
      "pub fn " + name + "() -> i32 = " + revision,
      ...others,
    ].join("\n");
  }
  const openDocuments = new Map([[entryPath, source]]);
  if (fields) openDocuments.set(file("model"), "pub obj Item { value: i32 }");
  modules.forEach((name) => openDocuments.set(file(name), leaf(name, 0)));
  return { modules, source, entryPath, file, leaf, openDocuments };
}
