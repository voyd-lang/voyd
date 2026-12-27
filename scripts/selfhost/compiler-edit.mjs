import assert from "node:assert/strict";

export function compilerVersions(request) {
  const { entryPath, files } = compilerProject(request);
  // Reverse an equivalent comparison in the last function of a dependency.
  // Its generated code changes, its callable behavior stays the same.
  const path = "/src/source.voyd";
  const edit = files[path].replace(
    "a.len() < b.len()\n",
    "b.len() > a.len()\n",
  );
  assert.notEqual(edit, files[path]);
  return [
    { entryPath, files },
    { entryPath, files: { ...files, [path]: edit } },
  ];
}

export function compilerProject(request) {
  return {
    entryPath: request.entry,
    files: Object.fromEntries(request.files.map((f) => [f.file, f.source])),
  };
}
