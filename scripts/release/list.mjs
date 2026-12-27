import {
  assertReleaseTargetCoverage,
  getTarget,
  orderedTargetNames,
  readTargetPackageJson,
} from "./manifest.mjs";

assertReleaseTargetCoverage();
for (const name of orderedTargetNames) {
  const pkg = readTargetPackageJson(name);
  console.log(
    name + "@" + pkg.version,
    getTarget(name).cwd,
    pkg.description ?? "",
  );
}
