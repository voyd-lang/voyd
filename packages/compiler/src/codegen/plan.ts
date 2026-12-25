import {
  visitTargets,
  visitWitnesses,
} from "../semantics/codegen-view/index.js";
import { runtimeExports } from "@voyd-lang/lib/wasm-exports.js";
import type { Signature } from "@voyd-lang/lib/abi.js";
import { fail } from "../source.js";
import type {
  Artifact,
  FunctionView,
  IR,
  ProgramCodegenView,
  Span,
} from "../semantics/codegen-view/index.js";
import { analyzeSuspension } from "./continuations/analysis.js";
import { planAggregates, type AggregatePlan } from "./aggregates.js";
import type { ContinuationBackend, EmitBody } from "./continuations/backend.js";
import { emitFunction } from "./function.js";
import { mapChildren } from "./ir-children.js";
import { promoteCells } from "./promote-cells.js";
import { planCallbacks, type ScalarEntries } from "./scalar-entry.js";
import type { Names } from "./wasm/contract.js";
import { RecordLayouts } from "./wasm/record-layouts.js";

type PlannedFunction = { fn: FunctionView; emit: EmitBody };

/** Give code and the module's immutable metadata one index space. Interned
 * function ids occupy the first N nonzero tokens, in dispatch-table order. */
export class Program implements Names {
  static readonly sourcePrefix = "fn.";
  readonly strings = [""];
  readonly literals = new Map<string, number>();
  readonly artifact: Artifact;
  readonly bodies: PlannedFunction[];
  readonly optimize: boolean;
  readonly layouts: RecordLayouts;
  readonly aggregates?: AggregatePlan;
  readonly scalarEntries: ScalarEntries;
  readonly instrument: boolean;
  readonly indirect = new Set<string>();
  private readonly indices = new Map([["", 0]]);
  private readonly symbols = new Map<string, string>();
  private readonly sites = new WeakMap<IR, number>();

  constructor(
    view: ProgramCodegenView,
    options: { instrument?: boolean; optimize?: boolean },
    readonly backend: ContinuationBackend,
  ) {
    this.instrument = !!options.instrument;
    this.optimize = !!options.optimize;
    const functions = view.functions.map(promoteCells);
    for (const fn of functions) {
      if (!fn.id || fn.id.includes("\0") || this.symbols.has(fn.id))
        fail(
          fn.span,
          `Invalid or duplicate function id ${fn.id}`,
          "emit.target",
        );
      const label = (fn.debugName ?? fn.exportNames[0] ?? fn.id).replaceAll(
        "\0",
        "_",
      );
      this.symbols.set(
        fn.id,
        `${Program.sourcePrefix}${this.id(fn.id) - 1}.${label}`,
      );
    }
    const { resumable, suspends } = analyzeSuspension(
      functions,
      this.optimize ? view.types : undefined,
    );
    const signature = (fn: FunctionView): Signature => ({
      params: fn.params,
      result: fn.result,
      effects: fn.effects,
      span: fn.span,
      ...(resumable.has(fn.id) && { suspending: true }),
    });
    this.artifact = {
      types: view.types,
      sites: [],
      strings: this.strings,
      functions: Object.fromEntries(
        functions.map((fn) => [fn.id, signature(fn)]),
      ),
      exports: planExports(functions, signature),
      requirements: view.requirements,
      tests: view.tests,
      instrument: this.instrument,
    };
    visitWitnesses(view.types, (id) => this.indirect.add(id));
    this.bodies = functions.map((fn) => {
      if (resumable.has(fn.id)) {
        const emit = backend.prepare({ fn, suspends, register: this.register });
        return { fn, emit };
      }
      this.register(fn.body);
      return {
        fn,
        emit: (runtime, locations) => emitFunction(runtime, fn, locations),
      };
    });
    const callbacks = this.optimize ? planCallbacks(this.artifact) : undefined;
    this.scalarEntries = callbacks?.entries ?? new Map();
    this.layouts = new RecordLayouts(
      this.artifact,
      this.optimize,
      callbacks?.records,
    );
    if (this.optimize)
      this.aggregates = planAggregates({
        functions,
        types: view.types,
        resumable,
        indirect: this.indirect,
        instrument: this.instrument,
      });
  }

  exportNames(fn: FunctionView): string[] {
    return fn.exportNames.map(
      (name) => this.artifact.exports[name]!.wasmName ?? name,
    );
  }

  id(value: string): number {
    const existing = this.indices.get(value);
    if (existing !== undefined) return existing;
    const index = this.strings.push(value) - 1;
    this.indices.set(value, index);
    return index;
  }

  site(node: IR): number {
    const index = this.sites.get(node);
    if (index === undefined)
      throw new Error("Operation missing from Wasm site table");
    return index;
  }

  symbol(id: string, span: Span) {
    const symbol = this.symbols.get(id);
    if (!symbol) fail(span, `Missing resolved function ${id}`, "emit.target");
    return symbol;
  }

  private register = (node: IR): IR => {
    if (node.kind === "runtime" && !this.sites.has(node)) {
      visitTargets(node.op, node.data, (id) => this.indirect.add(id));
      const index =
        this.artifact.sites.push({
          ...node.data,
          op: node.op,
          span: node.span,
          type: node.type,
          inputs: node.args.map((a) => a.type),
        }) - 1;
      this.sites.set(node, index);
    }
    if (node.kind === "literal" && typeof node.value === "string") {
      this.id(node.value);
      if (this.optimize && !this.literals.has(node.value))
        this.literals.set(node.value, this.literals.size);
    }
    return mapChildren(node, this.register);
  };
}

// Quoted identifiers can have the same spelling as runtime helpers.
// Preserve the source-level name in metadata and give just that entry a
// distinct wire name. Keep it stable when instrumenting or optimizing.
function planExports(
  functions: FunctionView[],
  signature: (fn: FunctionView) => Signature,
) {
  const used = new Set(Object.keys(runtimeExports));
  const result = new Map<string, Signature>();
  const reserved = (name: string) =>
    used.has(name) || name.startsWith("$metric.");
  const check = (name: string, span: Span, duplicate: boolean) => {
    if (!name || name.includes("\0"))
      fail(span, "Invalid Wasm export name", "emit.export");
    if (duplicate)
      fail(span, `Duplicate Wasm export name ${name}`, "emit.export");
  };
  const names = new Set(functions.flatMap((fn) => fn.exportNames));
  let serial = 0;
  for (const fn of functions) {
    for (const name of fn.exportNames) {
      check(name, fn.span, result.has(name));
      const entry = signature(fn);
      if (reserved(name)) {
        let fresh: string;
        do {
          fresh = `$entry.${serial++}`;
        } while (used.has(fresh) || names.has(fresh));
        entry.wasmName = fresh;
        used.add(fresh);
      }
      result.set(name, entry);
    }
  }
  return Object.fromEntries(result);
}
