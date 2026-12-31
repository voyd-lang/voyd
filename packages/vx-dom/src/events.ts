import type { Dispatch, VxEvent, VxInput } from "./types.js";

export type EventOptions<Msg> = {
  dispatch?: Dispatch<Msg>;
  onError?: (error: unknown) => void;
  /** The managed adapter needs native capture and pointer semantics. */
  native?: {
    options(message: Msg): { capture: boolean; passive: boolean };
    pendingEdit?(element: Element): boolean;
    emit(message: Msg, target: Element, input: VxInput, event?: Event): void;
  };
};

type Registration<Msg> = {
  message: Msg;
  capture: boolean;
  passive: boolean;
  listen: EventListener;
};

/** Keep real listeners for non-bubbling events and native capture. Reuse them
 * when only the slot changes, and release removed elements on each commit. */
export function createEvents<Msg>(
  container: Element,
  options: EventOptions<Msg>,
) {
  const bindings = new Map<Element, Map<string, Registration<Msg>>>();
  const seen = new Set<Element>();
  const emit = (element: Element, name: string, event?: Event) => {
    const entry = bindings.get(element)?.get(name);
    if (
      !entry ||
      element.hasAttribute("disabled") ||
      !container.contains(element)
    )
      return false;
    try {
      const input = readInput(element, name);
      if (options.native)
        options.native.emit(entry.message, element, input, event);
      else {
        // Portable frames have always routed to the first enabled match.
        // Managed bindings choose propagation explicitly per listener.
        if (event) {
          for (const node of event.composedPath()) {
            if (node === element) break;
            if (
              bindings.get(node as Element)?.has(name) &&
              !(node as Element).hasAttribute("disabled")
            )
              return false;
          }
        }
        if (name === "click" || name === "submit") event?.preventDefault();
        const pending = options.dispatch?.(entry.message, input);
        if (pending) pending.catch(options.onError ?? reportError);
      }
    } catch (error) {
      (options.onError ?? reportError)(error);
    }
    return true;
  };
  const unbind = (element: Element) => {
    for (const [name, entry] of bindings.get(element) ?? [])
      element.removeEventListener(name, entry.listen, entry.capture);
    bindings.delete(element);
  };
  const submit = (event: Event) => event.preventDefault();
  return {
    attach() {
      if (!options.native) container.addEventListener("submit", submit);
      for (const element of bindings.keys())
        if (!seen.has(element)) unbind(element);
      seen.clear();
    },
    detach() {
      container.removeEventListener("submit", submit);
      for (const element of bindings.keys()) unbind(element);
      seen.clear();
    },
    bind(element: Element, events: VxEvent[]) {
      if (!events.length) return;
      seen.add(element);
      const entries =
        bindings.get(element) ?? new Map<string, Registration<Msg>>();
      bindings.set(element, entries);
      for (const [name, entry] of entries) {
        if (!events.some((item) => item.event === name)) {
          element.removeEventListener(name, entry.listen, entry.capture);
          entries.delete(name);
        }
      }
      for (const item of events) {
        const name = item.event;
        const message = item.message as Msg;
        const { capture, passive } = options.native?.options(message) ?? {
          capture: false,
          passive: false,
        };
        const previous = entries.get(name);
        if (
          previous &&
          previous.capture === capture &&
          previous.passive === passive
        ) {
          previous.message = message;
          continue;
        }
        if (previous)
          element.removeEventListener(name, previous.listen, previous.capture);
        const listen = (event: Event) => emit(element, name, event);
        entries.set(name, { listen, message, capture, passive });
        element.addEventListener(name, listen, { capture, passive });
      }
    },
    reconcile(element: Element) {
      if (!emit(element, "input")) emit(element, "change");
    },
    size: () =>
      Array.from(bindings.values()).reduce(
        (sum, entries) => sum + entries.size,
        0,
      ),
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
