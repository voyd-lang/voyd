/** A path is matched one decoded segment at a time, never as an untrusted regexp. */
export function routePattern(path: string) {
  const positions = new Map<string, number>();
  const parts = split(path).map((part, index) => {
    if (!part.startsWith(":")) {
      if (/[{}?#%\\\s]/.test(part) || part === "." || part === "..") {
        throw new Error("Invalid literal segment in route " + path);
      }
      return { literal: part };
    }
    const name = part.slice(1);
    if (!/^[A-Za-z_][A-Za-z_0-9]*$/.test(name) || positions.has(name)) {
      throw new Error("Invalid or duplicate path parameter in route " + path);
    }
    positions.set(name, index);
    return { name };
  });
  const key = "/" + parts.map((part) => part.literal ?? ":").join("/");
  const openapi =
    "/" + parts.map((part) => part.literal ?? "{" + part.name + "}").join("/");
  const names = new Set(positions.keys());
  const matches = (segments: string[]) => {
    if (segments.length !== parts.length) return false;
    for (let i = 0; i < parts.length; i++) {
      const literal = parts[i].literal;
      if (literal !== undefined && literal !== segments[i]) return false;
    }
    return true;
  };
  const params = (segments: string[]) => {
    const values = new Map<string, string>();
    for (const [name, index] of positions) values.set(name, segments[index]);
    return values;
  };
  const match = (segments: string[]) =>
    matches(segments) ? params(segments) : undefined;
  return {
    key,
    openapi,
    depth: parts.length,
    names,
    positions,
    matches,
    params,
    match,
  };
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

/** A miss here goes through strict decoding, including escaped literal paths. */
export function plainSegments(path: string): string[] | undefined {
  if (/[\\%\0]|(?:^|\/)\.{1,2}(?:\/|$)/.test(path)) return;
  return segmentsOf(path);
}

function segmentsOf(path: string) {
  if (path === "/") return [];
  if (path[0] !== "/") return;
  // Split and reject empty segments in the same pass.
  const parts: string[] = [];
  let start = 1;
  for (;;) {
    const slash = path.indexOf("/", start);
    const end = slash === -1 ? path.length : slash;
    if (end === start) return;
    parts.push(path.slice(start, end));
    if (slash === -1) return parts;
    start = slash + 1;
  }
}

function split(path: string): string[] {
  const segments = segmentsOf(path);
  if (segments) return segments;
  throw new URIError("Expected a rooted path with nonempty segments: " + path);
}
