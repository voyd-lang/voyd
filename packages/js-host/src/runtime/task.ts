import { CancelledRunError } from "./errors.js";
import type { RequestGrants, RunStats } from "./options.js";

export type TaskResult =
  | { kind: "ok"; value: unknown }
  | { kind: "error"; error: unknown }
  | { kind: "cancel"; reason: unknown };

/** A run owns detached work even after the task that spawned it finishes. */
export class TaskGroup {
  readonly #controller = new AbortController();
  #ended?: { value: unknown };
  #done = false;
  readonly signal: AbortSignal;
  readonly #detached = new Set<Task>();
  readonly failures: unknown[] = [];
  readonly stats: RunStats = {
    activeTasks: 0,
    spawnedTasks: 0,
    pendingContinuations: 0,
  };

  constructor(readonly grants: RequestGrants) {
    this.signal = combinedSignal(this.#controller.signal, grants.signal);
  }

  cancel(reason?: unknown) {
    if (this.#done || this.signal.aborted) return;
    this.#controller.abort(reason);
  }

  /** A host termination has a result, but abandons every pending stack in
   * this run. Waiting for the child results first could deadlock the owner. */
  end(value: unknown): never {
    checkCancelled(this.signal);
    this.#ended = { value };
    this.cancel("Host ended the computation");
    throw new CancelledRunError(this.signal.reason);
  }

  async run(work: (root: Task) => unknown) {
    const root = new Task(this, this.signal);
    const result = await root.start(work).result;
    if (result.kind !== "ok") this.#detached.forEach((task) => task.cancel());
    while (this.#detached.size) {
      await Promise.all([...this.#detached].map((task) => task.result));
    }
    this.#done = true;
    if (this.#ended) return this.#ended.value;
    checkCancelled(this.signal);
    if (result.kind === "error") throw result.error;
    if (result.kind === "cancel") throw new CancelledRunError(result.reason);
    return result.value;
  }

  detach(work: (task: Task) => unknown) {
    const child = new Task(this, this.signal);
    this.stats.spawnedTasks++;
    this.#detached.add(child);
    void child.result.then((result) => {
      this.#detached.delete(child);
      if (result.kind !== "error") return;
      this.failures.push(result.error);
      try {
        this.grants.onDetachedFailure?.(result.error);
      } catch (observerError) {
        this.failures.push(observerError);
      }
    });
    return child.start(work);
  }
}

/** A task handle has identity within one group. Successes may be collected
 * immediately. Keep unobserved failures until the owner joins its children. */
export class Task {
  readonly signal: AbortSignal;
  readonly #controller = new AbortController();
  readonly #children = new Set<Task>();
  readonly #finished = Promise.withResolvers<TaskResult>();
  readonly result = this.#finished.promise;
  #observed = false;
  #done = false;

  constructor(
    readonly group: TaskGroup,
    signal: AbortSignal,
  ) {
    this.signal = combinedSignal(this.#controller.signal, signal);
  }

  start(work: (task: Task) => unknown) {
    this.group.stats.activeTasks++;
    void this.#run(work).then((outcome) => {
      this.#done = true;
      this.group.stats.activeTasks--;
      this.#children.clear();
      this.#finished.resolve(outcome);
    });
    return this;
  }

  child(work: (task: Task) => unknown) {
    const child = new Task(this.group, this.signal);
    this.group.stats.spawnedTasks++;
    this.#children.add(child);
    void child.result.then((result) => {
      if (result.kind !== "error" || child.#observed)
        this.#children.delete(child);
    });
    return child.start(work);
  }

  cancel(reason?: unknown): boolean {
    if (this.signal.aborted || this.#done) return false;
    this.#controller.abort(reason);
    return true;
  }

  observe() {
    this.#observed = true;
    return this.result;
  }

  async #run(work: (task: Task) => unknown): Promise<TaskResult> {
    try {
      checkCancelled(this.signal);
      const value = await work(this);
      const children = [...this.#children];
      const outcomes = await Promise.all(children.map((child) => child.result));
      checkCancelled(this.signal);
      const failure = outcomes.find(
        (result, index) =>
          result.kind === "error" && !children[index].#observed,
      );
      return failure ?? { kind: "ok", value };
    } catch (error) {
      this.#children.forEach((child) => child.cancel(error));
      await Promise.all([...this.#children].map((child) => child.result));
      return this.signal.aborted
        ? { kind: "cancel", reason: this.signal.reason }
        : { kind: "error", error };
    }
  }
}

export function checkCancelled(signal: AbortSignal) {
  if (signal.aborted) throw new CancelledRunError(signal.reason);
}

export const combinedSignal = (owner: AbortSignal, child?: AbortSignal) =>
  child ? AbortSignal.any([owner, child]) : owner;
