import type { Dispatch, VxEvent, VxInput } from "./types.js";

export type EventOptions<Msg> = {
  dispatch?: Dispatch<Msg>;
  onError?: (error: unknown) => void;
};

/** Delegate once per root. Reconciliation only replaces an element's messages.
 * Removed descendants immediately lose their route to the application. */
export function createEvents<Msg>(
  container: Element,
  options: EventOptions<Msg>,
) {
  const bindings = new WeakMap<Element, VxEvent[]>();
  const names = ["click", "input", "submit"];
  const emit = (element: Element, name: string): boolean => {
    const entry = bindings.get(element)?.find((item) => item.event === name);
    if (!entry || element.hasAttribute("disabled")) return false;
    try {
      const pending = options.dispatch?.(
        entry.message as Msg,
        readInput(element, name),
      );
      if (pending) pending.catch(options.onError ?? reportError);
    } catch (error) {
      (options.onError ?? reportError)(error);
    }
    return true;
  };
  const listener = (event: Event) => {
    if (event.type === "submit") event.preventDefault();
    for (const current of event.composedPath()) {
      if (current === container) return;
      if (emit(current as Element, event.type)) {
        if (event.type === "click") event.preventDefault();
        return;
      }
    }
  };
  return {
    attach: () =>
      names.forEach((name) => container.addEventListener(name, listener)),
    detach: () =>
      names.forEach((name) => container.removeEventListener(name, listener)),
    bind: (element: Element, events: VxEvent[]) =>
      bindings.set(element, events),
    reconcile: (element: Element) => emit(element, "input"),
  };
}

function readInput(element: Element, event: string): VxInput {
  const target = element as HTMLInputElement;
  return {
    event,
    value: typeof target.value === "string" ? target.value : "",
    checked: target.checked === true,
  };
}

function reportError(error: unknown): void {
  queueMicrotask(() => {
    throw error;
  });
}
