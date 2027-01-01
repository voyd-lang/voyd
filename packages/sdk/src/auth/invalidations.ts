/** Cross-tab messages are hints to check the server. They never carry user
 * identities, deadlines or credentials, and are never forwarded again. */
export function authInvalidations(endpoint: string) {
  const channelName = "voyd.auth:" + endpoint;
  const listeners = new Set<() => void>();
  let channel: BroadcastChannel | undefined;
  let timer: number | undefined;
  let expiresAt: number | undefined;
  let disposed = false;
  let version = 0;

  function open() {
    try {
      return new window.BroadcastChannel(channelName);
    } catch {
      // Private contexts can block BroadcastChannel. Focus, expiry and
      // explicit rejection by the server still invalidate the view.
      return undefined;
    }
  }

  function notify() {
    for (const listener of listeners) {
      // A subscriber's exception must not change a completed auth operation.
      queueMicrotask(() => {
        if (listeners.has(listener)) listener();
      });
    }
  }

  function expiry(deadline: number | undefined) {
    if (timer !== undefined) window.clearTimeout(timer);
    timer = undefined;
    expiresAt = deadline;
    if (deadline === undefined || !listeners.size) return;
    const delay = deadline - Date.now();
    // Avoid a revalidation loop when the client clock is ahead of the server.
    if (delay <= 0) return;
    timer = window.setTimeout(
      () => {
        if (deadline > Date.now()) expiry(deadline);
        else received();
      },
      Math.min(delay, 0x7fffffff),
    );
  }

  function received() {
    version++;
    expiry(undefined);
    notify();
  }

  function publish() {
    const sender = channel ?? open();
    try {
      sender?.postMessage("invalidate");
    } catch {
      // A blocked cross-tab notification cannot undo a completed sign-in.
    } finally {
      if (sender !== channel) sender?.close();
    }
  }

  function restored(event: PageTransitionEvent) {
    if (event.persisted) received();
  }

  function detach() {
    window.removeEventListener("focus", notify);
    window.removeEventListener("pageshow", restored);
    channel?.close();
    channel = undefined;
    expiry(expiresAt);
  }

  return {
    get version() {
      return version;
    },
    expiry,
    subscribe(listener: () => void) {
      if (disposed) throw new Error("Authentication client disposed");
      const emit = () => listener();
      listeners.add(emit);
      if (listeners.size === 1) {
        window.addEventListener("focus", notify);
        window.addEventListener("pageshow", restored);
        channel = open();
        if (channel)
          channel.onmessage = (event) => {
            if (event.data === "invalidate") received();
          };
        expiry(expiresAt);
      }
      return () => {
        if (listeners.delete(emit) && !listeners.size) detach();
      };
    },
    invalidate() {
      if (disposed) return;
      received();
      publish();
    },
    signedIn(deadline: number, resumed: boolean) {
      if (disposed) return;
      version++;
      expiry(deadline);
      if (!resumed) notify();
      publish();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      listeners.clear();
      detach();
    },
  };
}
