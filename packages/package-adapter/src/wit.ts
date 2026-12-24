/** WIT and Jco identifiers are deterministic projections of the public names.
 * Escaping WIT keywords is a source concern only, never part of an export. */
export function witName(name: string): string {
  const id = name
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/[^a-zA-Z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .toLowerCase();
  if (!/^[a-z][a-z0-9]*(?:-[a-z][a-z0-9]*)*$/.test(id))
    throw new Error(
      `Cannot express ${JSON.stringify(name)} as a WIT identifier`,
    );
  return id;
}

export function witInterface(id: string) {
  const match =
    /^([a-zA-Z][\w-]*):([a-zA-Z][\w-]*)\/([a-zA-Z][\w-]*)@(0|[1-9]\d*)$/.exec(
      id,
    );
  if (!match)
    throw new Error(
      `Expected namespace:package/interface@version for WIT, found ${id}`,
    );
  const [, owner, pkg, name, version] = match;
  const namespace = witName(owner),
    packageName = witName(pkg),
    interfaceName = witName(name);
  const semver = version + ".0.0";
  return {
    namespace,
    packageName,
    interfaceName,
    semver,
    exportName: `${namespace}:${packageName}/${interfaceName}@${semver}`,
  };
}
