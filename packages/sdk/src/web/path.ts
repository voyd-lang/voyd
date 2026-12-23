/** A path is matched one decoded segment at a time, never as an untrusted regexp. */
export function routePattern(path: string) {
  const names = new Set<string>();
  const parts = split(path).map((part) => {
    if (!part.startsWith(":")) {
      if (/[{}?#%\\\s]/.test(part) || part === "." || part === "..") {
        throw new Error("Invalid literal segment in route " + path);
      }
      return { literal: part };
    }
    const name = part.slice(1);
    if (!/^[A-Za-z_][A-Za-z_0-9]*$/.test(name) || names.has(name)) {
      throw new Error("Invalid or duplicate path parameter in route " + path);
    }
    names.add(name);
    return { name };
  });
  const pattern = "/" + parts.map((part) => part.literal ?? ":").join("/");
  const openapi =
    "/" + parts.map((part) => part.literal ?? "{" + part.name + "}").join("/");
  const match = (segments: string[]) => {
    if (segments.length !== parts.length) return;
    const values = new Map<string, string>();
    for (const [index, part] of parts.entries()) {
      const actual = segments[index];
      if (part.name) values.set(part.name, actual);
      else if (part.literal !== actual) return;
    }
    return values;
  };
  return { pattern, openapi, names, match };
}

export function joinRoute(prefix: string, path: string): string {
  if (!path.startsWith("/"))
    throw new Error("Route paths must start with '/': " + path);
  if (prefix === "/") return path;
  return path === "/" ? prefix : prefix + path;
}

export function parseTarget(target: string) {
  const index = target.indexOf("?");
  const path = index === -1 ? target : target.slice(0, index);
  const segments = split(path).map((segment) => {
    const value = decodeURIComponent(segment);
    if (/[\/\\\0]/.test(value) || value === "." || value === "..") {
      throw new URIError("Invalid path segment");
    }
    return value;
  });
  const query = new URLSearchParams();
  if (index !== -1) {
    // Form-style '+' and strict percent decoding. URLSearchParams alone forgives
    // malformed escapes and silently substitutes the replacement character.
    const decode = (value: string) =>
      decodeURIComponent(value.replaceAll("+", " "));
    for (const pair of target.slice(index + 1).split("&")) {
      if (!pair) continue;
      const delimiter = pair.indexOf("=");
      query.append(
        decode(delimiter === -1 ? pair : pair.slice(0, delimiter)),
        delimiter === -1 ? "" : decode(pair.slice(delimiter + 1)),
      );
    }
  }
  return { segments, query };
}

function split(path: string): string[] {
  if (path === "/") return [];
  if (!path.startsWith("/") || path.endsWith("/") || path.includes("//")) {
    throw new URIError(
      "Expected a rooted path with nonempty segments: " + path,
    );
  }
  return path.slice(1).split("/");
}
