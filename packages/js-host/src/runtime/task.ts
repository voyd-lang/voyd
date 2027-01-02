import {
  type Cancellation,
  checkCancelled,
  RequestCancellation,
  signalFor,
} from "./cancellation.js";
import {
  CancelledRunError,
  ExecutionLimitError,
  VoydExit,
  VoydPanic,
  suppress,
} from "./errors.js";
import type { Invocation } from "./machine.js";
import type { RequestGrants, RunStats } from "./options.js";
import { waitFor } from "./suspension.js";

export type TaskResult =
  | { kind: "ok"; value: unknown }
  | { kind: "error"; error: unknown }
  | { kind: "cancel"; reason: unknown; error?: CancelledRunError };

// A scheduled join and publication are separate turns, even when no
// children remain. Share the already resolved promise across these waits.
const nextTurn = Promise.resolve();
const encoder = new TextEncoder();

/** A run owns detached work even after the task that spawned it finishes. */
export class TaskGroup {
  readonly #controller?: AbortController;
  #ended?: { value: unknown };
  #done = false;
  #outputBytes = 0;
  #exceeded?: ExecutionLimitError;
  readonly cancellation: Cancellation;
  get signal() {
    return signalFor(this.cancellation);
  }
  #detached?: Set<Task>;
  #pending?: Set<() => number>;
  readonly failures: unknown[] = [];
  activeTasks = 0;
  spawnedTasks = 0;

  constructor(
    readonly grants: RequestGrants,
    request?: RequestCancellation,
  ) {
    if (request && !Object.keys(grants.policy?.limits ?? {}).length)
      this.cancellation = request;
    else {
      this.#controller = new AbortController();
      this.cancellation = combinedSignal(
        this.#controller.signal,
        request?.signal ?? grants.signal,
      );
    }
  }

  output(value: string | Uint8Array) {
    const maximum = this.grants.policy?.limits.maxOutputBytes;
    if (maximum === undefined) return;
    const remaining = maximum - this.#outputBytes;
    // Reject obviously oversized text before allocating its UTF-8 encoding.
    if (value.length > remaining) this.#exceed("maxOutputBytes", maximum);
    const bytes =
      typeof value === "string"
        ? encoder.encode(value).byteLength
        : value.byteLength;
    if (bytes > remaining) this.#exceed("maxOutputBytes", maximum);
    this.#outputBytes += bytes;
  }

  spawn() {
    const maximum = this.grants.policy?.limits.maxTasks;
    if (maximum !== undefined && this.spawnedTasks >= maximum)
      this.#exceed("maxTasks", maximum);
    this.spawnedTasks++;
  }

  // Exceeding a budget ends the whole run, even from an observed or detached task.
  #exceed(limit: "maxTasks" | "maxOutputBytes", maximum: number): never {
    this.#exceeded = new ExecutionLimitError(limit, maximum);
    this.cancel(this.#exceeded);
    throw this.#exceeded;
  }

  /** Counting suspended local clauses may require traversing the whole
   * continuation. Do that only when a caller asks for a snapshot. */
  stats(): RunStats {
    let pendingContinuations = 0;
    for (const count of this.#pending ?? []) pendingContinuations += count();
    const { activeTasks, spawnedTasks } = this;
    return { activeTasks, spawnedTasks, pendingContinuations };
  }

  trackPending(count: () => number) {
    // Only managed runs expose a stats handle. No request group can be polled.
    if (this.cancellation instanceof RequestCancellation) return;
    const pending = (this.#pending ??= new Set());
    pending.add(count);
    return () => pending.delete(count);
  }

  cancel(reason?: unknown) {
    if (!this.#controller || this.#done || this.cancellation.aborted) return;
    this.#controller.abort(reason);
  }

  /** A host termination has a result, but abandons every pending stack in
   * this run. Waiting for the child results first could deadlock the owner. */
  end(value: unknown): never {
    checkCancelled(this.cancellation);
    this.#ended = { value };
    this.cancel("Host ended the computation");
    throw new CancelledRunError(this.signal.reason);
  }

  async run(work: (root: Task) => unknown) {
    const root = new Task(this, this.cancellation, true);
    const result = await root.start(work).result;
    if (result.kind !== "ok") this.#detached?.forEach((task) => task.cancel());
    while (this.#detached?.size) {
      await Promise.all([...this.#detached].map((task) => task.result));
    }
    this.#done = true;
    if (this.#exceeded) throw this.#exceeded;
    if (result.kind === "cancel" && result.error?.suppressed.length) {
      if (this.#ended) throw result.error.suppressed[0];
      throw result.error;
    }
    if (this.#ended?.value instanceof VoydExit) throw this.#ended.value;
    if (this.#ended) return this.#ended.value;
    checkCancelled(this.cancellation);
    if (result.kind === "error") throw result.error;
    if (result.kind === "cancel") throw new CancelledRunError(result.reason);
    return result.value;
  }

  detach(work: (task: Task) => unknown) {
    this.spawn();
    const child = new Task(this, this.signal);
    const detached = (this.#detached ??= new Set());
    detached.add(child);
    child.start(work);
    void child.result.then((result) => {
      detached.delete(child);
      if (result.kind !== "error") return;
      this.report(result.error);
    });
    return child;
  }

  // A cancelled child has no error payload in the language. Use the
  // same observation channel as other failures with no live recipient.
  report(error: unknown) {
    this.failures.push(error);
    try {
      this.grants.onDetachedFailure?.(error);
    } catch (observerError) {
      this.failures.push(observerError);
    }
  }
}

/** A task handle has identity within one group. Successes may be collected
 * immediately. Keep unobserved failures until the owner joins its children. */
export class Task {
  readonly cancellation: Cancellation;
  get signal() {
    return signalFor(this.cancellation);
  }
  readonly #controller?: AbortController;
  #children?: Set<Task>;
  #result?: Promise<TaskResult>;
  get result() {
    if (!this.#result) throw new Error("Task has not started");
    return this.#result;
  }
  #owner?: Task;
  #observed = false;
  #deliveries?: Set<Promise<TaskResult>>;
  #done = false;

  constructor(
    readonly group: TaskGroup,
    signal: Cancellation,
    private readonly root = false,
  ) {
    if (signal instanceof RequestCancellation) this.cancellation = signal;
    else {
      this.#controller = new AbortController();
      this.cancellation = combinedSignal(this.#controller.signal, signal);
    }
  }

  start(work: (task: Task) => unknown) {
    this.group.activeTasks++;
    this.#result = this.#run(work);
    return this;
  }

  child(work: (task: Task) => unknown) {
    this.group.spawn();
    const child = new Task(this.group, this.signal);
    child.#owner = this;
    (this.#children ??= new Set()).add(child);
    return child.start(work);
  }

  cancel(reason?: unknown): boolean {
    if (!this.#controller || this.cancellation.aborted || this.#done)
      return false;
    this.#controller.abort(reason);
    return true;
  }

  /** Only delivery observes a failure. Starting an await and then cancelling
   * that waiter must leave the child attached to its owner. */
  observe(ctx?: Invocation) {
    const delivery = ctx ? waitFor(ctx, this.result) : this.result;
    if (this.#observed) return delivery;
    const deliveries = (this.#deliveries ??= new Set());
    deliveries.add(delivery);
    void delivery.then(
      () => {
        this.#observed = true;
        this.#release();
        deliveries.delete(delivery);
      },
      () => deliveries.delete(delivery),
    );
    return delivery;
  }

  #release() {
    if (this.#owner) this.#owner.#children?.delete(this);
    this.#owner = undefined;
  }

  async #join() {
    const outcome = await this.result;
    if (outcome.kind !== "error" || this.#observed) return;
    // A sibling already awaiting this result gets its turn to accept it.
    // The result is settled, so these deliveries never depend on other work.
    if (this.#deliveries?.size) await Promise.allSettled(this.#deliveries);
    if (!this.#observed) throw outcome.error;
  }

  // Only a private request root which never spawned work is unobservable
  // to the scheduler. A child handle can be cancelled through its join.
  get #scheduled() {
    return !!this.#controller || this.group.spawnedTasks !== 0;
  }

  async #run(work: (task: Task) => unknown): Promise<TaskResult> {
    let outcome: TaskResult;
    try {
      checkCancelled(this.cancellation);
      const value = await work(this);
      // Fail promptly after the owner returns. An unrelated sibling may be
      // waiting on I/O that only stops when the owner cancels it.
      if (this.#children?.size)
        await Promise.all([...this.#children].map((child) => child.#join()));
      else if (this.#scheduled) await nextTurn;
      checkCancelled(this.cancellation);
      outcome = { kind: "ok", value };
    } catch (error) {
      if (this.#children?.size) {
        this.#children.forEach((child) => child.cancel(error));
        await Promise.all([...this.#children].map((child) => child.result));
      } else if (this.#scheduled) await nextTurn;
      if (this.cancellation.aborted) {
        const reason = this.cancellation.reason;
        const cancelled =
          error instanceof CancelledRunError
            ? error
            : new CancelledRunError(reason);
        if (error instanceof VoydPanic) suppress(cancelled, error);
        if (!this.root)
          for (const failure of cancelled.suppressed)
            this.group.report(failure);
        outcome = { kind: "cancel", reason, error: cancelled };
      } else outcome = { kind: "error", error };
    }

    if (this.#scheduled) await nextTurn;
    this.#done = true;
    this.group.activeTasks--;
    if (this.#children) {
      for (const child of this.#children) child.#owner = undefined;
      this.#children = undefined;
    }
    if (outcome.kind !== "error") this.#release();
    return outcome;
  }
}

export const combinedSignal = (owner: AbortSignal, child?: AbortSignal) =>
  child ? AbortSignal.any([owner, child]) : owner;
