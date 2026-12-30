import {
  grant,
  systemClock,
  type RuntimeClock,
  type Grant,
} from "@voyd-lang/js-host";
import {
  Channels,
  Clipboard,
  Document,
  Navigation,
  Storage,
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
import { canvasGrant } from "./canvas.js";

export type Service =
  | "time"
  | "window"
  | "keyboard"
  | "navigation"
  | "document"
  | "storage"
  | "clipboard"
  | "channels"
  | "canvas";
type Context = {
  container: Element;
  services: ReadonlySet<Service>;
  changed: () => void;
  clock?: RuntimeClock;
};

/** A mount gets exactly the requested services. Optional browser facilities
 * can still fail at call time, for example after user activation expires. */
export function browserGrants({
  container,
  services,
  changed,
  clock,
}: Context): Grant[] {
  const win = browserWindow(container);
  const doc = container.ownerDocument;
  const grants: Grant[] = [];
  const element = (target: { id: string }) =>
    resolveElement(container, target.id);
  if (services.has("time")) grants.push(...grant.time(clock ?? systemClock));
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
  if (services.has("navigation")) {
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
        location: () => locationOf(win),
        push: (url) => navigate(url, false),
        replace: (url) => navigate(url, true),
        hash: (fragment) => navigate("#" + fragment.replace(/^#/, ""), false),
        go: (steps) =>
          status(() => {
            if (!steps)
              throw new RangeError("Expected a nonzero history offset");
            win.history.go(steps);
          }),
        external: (url) =>
          status(() => win.location.assign(address(win, url).href)),
      }),
    );
  }
  if (services.has("storage")) {
    const store = (area: { $variant: "Local" | "Session" }) =>
      area.$variant === "Local" ? win.localStorage : win.sessionStorage;
    grants.push(
      grant.capability(Storage, {
        read: (area, key) =>
          attempt(() => {
            const value = store(area).getItem(key);
            return value === null
              ? { $variant: "None" as const }
              : { $variant: "Some" as const, value };
          }),
        write: (area, key, value) =>
          status(() => store(area).setItem(key, value)),
        remove: (area, key) => status(() => store(area).removeItem(key)),
        clear: (area) => status(() => store(area).clear()),
      }),
    );
  }
  if (services.has("clipboard"))
    grants.push(
      grant.capability(Clipboard, {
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
  if (services.has("canvas")) grants.push(canvasGrant(container));
  return grants;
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
