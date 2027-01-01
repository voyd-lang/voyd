import {
  grant,
  systemClock,
  type RuntimeClock,
  type CapabilityGrant,
} from "@voyd-lang/js-host";
import {
  ApiRead,
  ApiWrite,
  Channels,
  ClipboardRead,
  ClipboardWrite,
  ExternalNavigation,
  LocationRead,
  Document,
  Navigation,
  StorageRead,
  StorageWrite,
} from "../browser.generated.js";
import {
  attempt,
  browserWindow,
  type BrowserWindow,
  failure,
  locationOf,
  resolveElement,
  status,
} from "./platform.js";
import { canvasDrawGrant, canvasMeasureGrant } from "./canvas.js";

type IndividualService =
  | "api.read"
  | "api.write"
  | "time.clock"
  | "time.sleep"
  | "timers"
  | "window"
  | "keyboard"
  | "navigation.location"
  | "navigation.history"
  | "navigation.external"
  | "document"
  | "storage.read"
  | "storage.write"
  | "clipboard.read"
  | "clipboard.write"
  | "channels"
  | "canvas.draw"
  | "canvas.measure";
const groups = {
  time: ["time.clock", "time.sleep"],
  routing: ["navigation.location", "navigation.history"],
  storage: ["storage.read", "storage.write"],
  clipboard: ["clipboard.read", "clipboard.write"],
  canvas: ["canvas.measure", "canvas.draw"],
} as const satisfies Record<string, readonly IndividualService[]>;

export type Service = IndividualService | keyof typeof groups;

export function expandServices(services: readonly Service[] = []) {
  const result = new Set<IndividualService>();
  for (const service of services) {
    if (Object.hasOwn(groups, service)) {
      for (const member of groups[service as keyof typeof groups])
        result.add(member);
    } else result.add(service as IndividualService);
  }
  return result;
}

export type ApiErrorHandlers = {
  /** Revalidate when an active api.read or api.write request returns HTTP 401. */
  onUnauthorized?: () => void;
  /** Validate 403 JSON and return a safe error string for the caller, or
   * undefined to keep the ordinary HTTP error. The request is never replayed. */
  onForbidden?: (body: unknown) => string | undefined;
};

type Context = ApiErrorHandlers & {
  container: Element;
  services: ReadonlySet<IndividualService>;
  changed: () => void;
  clock?: RuntimeClock;
};

/** A mount gets exactly the requested services. Optional browser facilities
 * can still fail at call time, for example after user activation expires. */
export function browserGrants({
  container,
  services,
  changed,
  onUnauthorized,
  onForbidden,
  clock,
}: Context): CapabilityGrant[] {
  const win = browserWindow(container);
  const doc = container.ownerDocument;
  const grants: CapabilityGrant[] = [];
  const element = (target: { id: string }) =>
    resolveElement(container, target.id);
  if (services.has("api.read"))
    grants.push({
      kind: "capability",
      id: ApiRead.id,
      operations: [
        grant.handler(ApiRead.get, async (control, path) =>
          control.resume(
            await apiRequest(win, path, {
              signal: control.signal,
              onUnauthorized,
              onForbidden,
            }),
          ),
        ),
      ],
    });
  if (services.has("api.write"))
    grants.push({
      kind: "capability",
      id: ApiWrite.id,
      operations: [
        grant.handler(ApiWrite.post, async (control, path, body) =>
          control.resume(
            await apiRequest(win, path, {
              signal: control.signal,
              body,
              onUnauthorized,
              onForbidden,
            }),
          ),
        ),
      ],
    });
  if (services.has("time.clock"))
    grants.push(grant.clock(clock ?? systemClock));
  if (services.has("time.sleep"))
    grants.push(grant.sleep(clock ?? systemClock));
  if (services.has("document"))
    grants.push(
      grant.capability(Document, {
        title: (value) =>
          status(() => {
            doc.title = value;
          }),
        focus: (target) =>
          status(() => {
            const node = element(target);
            node.focus();
            if (
              (node.getRootNode() as Document | ShadowRoot).activeElement !==
              node
            )
              throw new Error("VX element could not receive focus");
          }),
        blur: (target) => status(() => element(target).blur()),
        select: (target, start, end) =>
          status(() => {
            const node = element(target);
            if (
              !(
                node instanceof win.HTMLInputElement ||
                node instanceof win.HTMLTextAreaElement
              ) ||
              start < 0 ||
              end < start
            )
              throw new TypeError("Invalid VX text selection");
            node.setSelectionRange(start, end);
          }),
        scroll: (target, left, top) =>
          status(() => {
            checkScroll(left, top);
            element(target).scrollTo(left, top);
          }),
        scrollIntoView: (target) =>
          status(() => element(target).scrollIntoView()),
        scrollWindowTo: (left, top) =>
          status(() => {
            checkScroll(left, top);
            win.scrollTo(left, top);
          }),
        scrollWindowBy: (dx, dy) =>
          status(() => {
            checkScroll(dx, dy);
            win.scrollBy(dx, dy);
          }),
      }),
    );
  if (services.has("navigation.location"))
    grants.push(
      grant.capability(LocationRead, { location: () => locationOf(win) }),
    );
  if (services.has("navigation.history")) {
    const navigate = (url: string, replace: boolean) =>
      status(() => {
        const next = address(win, url);
        if (next.origin !== win.location.origin)
          throw new Error("Expected a same-origin VX route");
        if (replace) win.history.replaceState(null, "", next);
        else win.history.pushState(null, "", next);
        changed();
      });
    grants.push(
      grant.capability(Navigation, {
        push: (url) => navigate(url, false),
        replace: (url) => navigate(url, true),
        hash: (fragment) => navigate("#" + fragment.replace(/^#/, ""), false),
        go: (steps) =>
          status(() => {
            if (!steps)
              throw new RangeError("Expected a nonzero history offset");
            win.history.go(steps);
          }),
      }),
    );
  }
  if (services.has("navigation.external"))
    grants.push(
      grant.capability(ExternalNavigation, {
        external: (url) =>
          status(() => win.location.assign(address(win, url).href)),
      }),
    );
  const store = (area: { $variant: "Local" | "Session" }) =>
    area.$variant === "Local" ? win.localStorage : win.sessionStorage;
  if (services.has("storage.read"))
    grants.push(
      grant.capability(StorageRead, {
        read: (area, key) =>
          attempt(() => {
            const value = store(area).getItem(key);
            return value === null
              ? { $variant: "None" as const }
              : { $variant: "Some" as const, value };
          }),
      }),
    );
  if (services.has("storage.write"))
    grants.push(
      grant.capability(StorageWrite, {
        write: (area, key, value) =>
          status(() => store(area).setItem(key, value)),
        remove: (area, key) => status(() => store(area).removeItem(key)),
        clear: (area) => status(() => store(area).clear()),
      }),
    );
  if (services.has("clipboard.read"))
    grants.push(
      grant.capability(ClipboardRead, {
        async read() {
          try {
            return {
              $variant: "Ok",
              value: await win.navigator.clipboard.readText(),
            };
          } catch (error) {
            return failure(error);
          }
        },
      }),
    );
  if (services.has("clipboard.write"))
    grants.push(
      grant.capability(ClipboardWrite, {
        async write(value) {
          try {
            await win.navigator.clipboard.writeText(value);
            return { $variant: "Ok", value: {} };
          } catch (error) {
            return failure(error);
          }
        },
      }),
    );
  if (services.has("channels"))
    grants.push(
      grant.capability(Channels, {
        publish: (channel, text) =>
          status(() => {
            const target = new win.BroadcastChannel(channel);
            try {
              target.postMessage(text);
            } finally {
              target.close();
            }
          }),
      }),
    );
  if (services.has("canvas.draw")) grants.push(canvasDrawGrant(container));
  if (services.has("canvas.measure")) grants.push(canvasMeasureGrant(doc));
  return grants;
}

async function apiRequest(
  win: BrowserWindow,
  path: string,
  {
    signal,
    body,
    onUnauthorized,
    onForbidden,
  }: ApiErrorHandlers & {
    signal: AbortSignal;
    body?: string;
  },
) {
  try {
    const url = address(win, path);
    if (url.origin !== win.location.origin || !url.pathname.startsWith("/api/"))
      throw new Error("Expected a same-origin /api/ path");
    const response = await win.fetch(url.href, {
      method: body === undefined ? "GET" : "POST",
      mode: "same-origin",
      credentials: "same-origin",
      // A viewer read after an account switch must reach the server again.
      cache: "no-store",
      redirect: "error",
      signal,
      headers: {
        Accept: "application/json",
        ...(body === undefined
          ? {}
          : { "Content-Type": "application/json", "X-Voyd-CSRF": "1" }),
      },
      body,
    });
    if (response.status === 401 && !signal.aborted) {
      try {
        onUnauthorized?.();
      } catch {
        // Never expose a host callback's exception to the guest.
        throw new Error("VX unauthorized handler failed");
      }
    }
    if (
      response.status === 403 &&
      onForbidden &&
      !signal.aborted &&
      !response.redirected &&
      response.headers
        .get("content-type")
        ?.split(";")[0]
        .trim()
        .toLowerCase() === "application/json"
    ) {
      try {
        const json: unknown = await response.json();
        if (!signal.aborted) {
          const error = onForbidden(json);
          if (typeof error === "string")
            return { $variant: "Err" as const, error };
        }
      } catch {
        // Keep the standard 403 on malformed JSON or a host validation failure.
      }
    }
    if (!response.ok)
      throw new Error("API request failed (" + response.status + ")");
    return { $variant: "Ok" as const, value: await response.text() };
  } catch (error) {
    return failure(error);
  }
}

function checkScroll(left: number, top: number) {
  if (!Number.isFinite(left) || !Number.isFinite(top))
    throw new RangeError("Invalid VX scroll position");
}

function address(win: BrowserWindow, url: string) {
  const next = new URL(url, win.location.href);
  if (next.protocol !== "https:" && next.protocol !== "http:")
    throw new TypeError("Unsupported VX navigation protocol");
  return next;
}
