import type { EventOptions } from "../events.js";
import type { Snapshot } from "../host.js";
import type { Route } from "./frame.js";
import type { Queue } from "./queue.js";
import { browserWindow } from "./platform.js";

export function nativeEvents(
  queue: Queue,
): NonNullable<EventOptions<Route>["native"]> {
  return {
    options: (route) => route.options,
    pendingEdit: queue.pendingEdit,
    emit({ kind, options, frame, slot }, element, input, event) {
      const data: Snapshot = { input };
      if (kind === "input") {
        data.control_type = (element as HTMLInputElement).type;
        data.input_type = (event as InputEvent | undefined)?.inputType ?? "";
        data.composing =
          (event as InputEvent | undefined)?.isComposing ?? false;
      }
      if (event) {
        if (kind === "link" && !internalClick(event as MouseEvent, element))
          return;
        if (options.prevent_default || kind === "link") event.preventDefault();
        if (options.stop_propagation) event.stopPropagation();
        if (options.capture_pointer)
          element.setPointerCapture((event as PointerEvent).pointerId);
        switch (kind) {
          case "submit": {
            const win = browserWindow(element);
            const fields: { name: string; value: string }[] = [];
            const payload = new win.FormData(
              element as HTMLFormElement,
              (event as SubmitEvent).submitter,
            );
            payload.forEach((value, name) => {
              if (typeof value === "string") fields.push({ name, value });
            });
            data.submit = { fields };
            break;
          }
          case "keyboard":
            data.keyboard = keyboard(event as KeyboardEvent);
            break;
          case "link":
          case "pointer": {
            const e = event as PointerEvent;
            const rect = element.getBoundingClientRect();
            data.pointer = {
              x: e.clientX - rect.left,
              y: e.clientY - rect.top,
              client_x: e.clientX,
              client_y: e.clientY,
              pointer_id: e.pointerId ?? 0,
              pointer_type: e.pointerType || "mouse",
              pressure: e.pressure ?? 0,
              button: e.button,
              buttons: e.buttons,
              modifiers: modifiers(e),
            };
            break;
          }
          case "wheel": {
            const e = event as WheelEvent;
            data.wheel = {
              x: e.deltaX,
              y: e.deltaY,
              z: e.deltaZ,
              mode: e.deltaMode,
              modifiers: modifiers(e),
            };
            break;
          }
          case "scroll":
            data.scroll = { left: element.scrollLeft, top: element.scrollTop };
            break;
          case "drag": {
            const e = event as DragEvent;
            const rect = element.getBoundingClientRect();
            data.drag = {
              x: e.clientX - rect.left,
              y: e.clientY - rect.top,
              text: e.dataTransfer?.getData("text/plain") ?? "",
              modifiers: modifiers(e),
            };
            break;
          }
        }
      }
      const editing = input.event === "input" || input.event === "change";
      queue.control(
        { frame, slot, data },
        editing ? { edit: element } : undefined,
      );
    },
  };
}

export function keyboard(event: KeyboardEvent) {
  return {
    key: event.key,
    code: event.code,
    repeat: event.repeat,
    composing: event.isComposing,
    modifiers: modifiers(event),
  };
}

function modifiers(event: MouseEvent | KeyboardEvent) {
  return {
    alt: event.altKey,
    ctrl: event.ctrlKey,
    meta: event.metaKey,
    shift: event.shiftKey,
  };
}

function internalClick(event: MouseEvent, target: Element) {
  if (
    event.defaultPrevented ||
    event.button !== 0 ||
    Object.values(modifiers(event)).some(Boolean) ||
    target.localName !== "a" ||
    !target.hasAttribute("href") ||
    target.hasAttribute("download")
  )
    return false;
  const anchor = target as HTMLAnchorElement;
  // For root-relative links, leave URL normalization and fragment scrolling
  // to the browser. A different history spelling would trigger a second load.
  const href = target.getAttribute("href")!;
  if (href.startsWith("/") && href !== anchor.pathname + anchor.search)
    return false;
  const location = target.ownerDocument.location;
  return (
    !!location &&
    anchor.origin === location.origin &&
    (!anchor.target || anchor.target === "_self")
  );
}
