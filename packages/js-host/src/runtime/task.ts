import {
  type Cancellation,
  checkCancelled,
  RequestCancellation,
  signalFor,
} from "./cancellation.js";
import { CancelledRunError } from "./errors.js";
import type { Invocation } from "./machine.js";
import type { RequestGrants, RunStats } from "./options.js";
import { waitFor } from "./suspension.js";

export type TaskResult =
  | { kind: "ok"; value: unknown }
  | { kind: "error"; error: unknown }
  | { kind: "cancel"; reason: unknown };

// Joining even an empty set gives the owner a turn to cancel a child
// before it commits its outcome. Share the already resolved promise.
const noChildren = Promise.resolve();

/** A run owns detached work even after the task that spawned it finishes. */
export class TaskGroup {
  readonly #controller?: AbortController;
  #ended?: { value: unknown };
  #done = false;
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
    if (request) this.cancellation = request;
    else {
      this.#controller = new AbortController();
      this.cancellation = combinedSignal(
        this.#controller.signal,
        grants.signal,
      );
    }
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
    const root = new Task(this, this.cancellation);
    const result = await root.start(work).result;
    if (result.kind !== "ok") this.#detached?.forEach((task) => task.cancel());
    while (this.#detached?.size) {
      await Promise.all([...this.#detached].map((task) => task.result));
    }
    this.#done = true;
    if (this.#ended) return this.#ended.value;
    checkCancelled(this.cancellation);
    if (result.kind === "error") throw result.error;
    if (result.kind === "cancel") throw new CancelledRunError(result.reason);
    return result.value;
  }

  detach(work: (task: Task) => unknown) {
    const child = new Task(this, this.signal);
    this.spawnedTasks++;
    const detached = (this.#detached ??= new Set());
    detached.add(child);
    child.start(work);
    void child.result.then((result) => {
      detached.delete(child);
      if (result.kind !== "error") return;
      this.failures.push(result.error);
      try {
        this.grants.onDetachedFailure?.(result.error);
      } catch (observerError) {
        this.failures.push(observerError);
      }
    });
    return child;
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
  ) {
    if (signal instanceof RequestCancellation) this.cancellation = signal;
    else {
      this.#controller = new AbortController();
      this.cancellation = combinedSignal(this.#controller.signal, signal);
    }
  }

  start(work: (task: Task) => unknown) {
    this.group.activeTasks++;
    // Publish completion on its own turn. A handle remains cancellable
    // through the join, including for immediately returning or failing work.
    this.#result = this.#run(work).then((outcome) => {
      this.#done = true;
      this.group.activeTasks--;
      if (this.#children) {
        for (const child of this.#children) child.#owner = undefined;
        this.#children = undefined;
      }
      if (outcome.kind !== "error") this.#release();
      return outcome;
    });
    return this;
  }

  child(work: (task: Task) => unknown) {
    const child = new Task(this.group, this.signal);
    this.group.spawnedTasks++;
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

  async #run(work: (task: Task) => unknown): Promise<TaskResult> {
    try {
      checkCancelled(this.cancellation);
      const value = await work(this);
      // Fail promptly after the owner returns. An unrelated sibling may be
      // waiting on I/O that only stops when the owner cancels it.
      await (this.#children?.size
        ? Promise.all([...this.#children].map((child) => child.#join()))
        : noChildren);
      checkCancelled(this.cancellation);
      return { kind: "ok", value };
    } catch (error) {
      this.#children?.forEach((child) => child.cancel(error));
      await (this.#children?.size
        ? Promise.all([...this.#children].map((child) => child.result))
        : noChildren);
      return this.cancellation.aborted
        ? { kind: "cancel", reason: this.cancellation.reason }
        : { kind: "error", error };
    }
  }
}

export const combinedSignal = (owner: AbortSignal, child?: AbortSignal) =>
  child ? AbortSignal.any([owner, child]) : owner;
