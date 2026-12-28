export type BrowserWindow = Window & typeof globalThis;
export function locationOf(win: BrowserWindow) {
  const { href, pathname, search, hash } = win.location;
  return { href, path: pathname, query: search, hash };
}

export function browserWindow(container: Element): BrowserWindow {
  const win = container.ownerDocument.defaultView;
  if (!win) throw new Error("VX requires a browser window");
  return win;
}

export function resolveElement(container: Element, id: string): HTMLElement {
  // Avoid CSS selector interpretation, and never escape the mount.
  const matches = Array.from(
    container.querySelectorAll<HTMLElement>("[id]"),
  ).filter((node) => node.id === id);
  if (!id || matches.length !== 1)
    throw new Error("Expected one VX element with ID " + id);
  return matches[0];
}

export function failure(error: unknown) {
  return {
    $variant: "Err" as const,
    error: error instanceof Error ? error.message : String(error),
  };
}

export function attempt<T>(read: () => T) {
  try {
    return { $variant: "Ok" as const, value: read() };
  } catch (error) {
    return failure(error);
  }
}

export function status(work: () => void) {
  return attempt(() => {
    work();
    return {};
  });
}
