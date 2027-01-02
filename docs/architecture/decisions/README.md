# Engineering decisions

Start with the [language reference](../../../packages/reference/docs/language.md) for observable behavior and the [compiler boundary](../codegen-semantics-boundary.md) for the contract between semantics and emission.

| Decision | What it protects |
| --- | --- |
| [Standard library scope](std-scope.md) | Prelude, explicit imports, shared contracts and package boundaries |
| [Declarative implementation templates](derivations.md) | Structural queries, scope, bounded expansion and bootstrap compatibility |
| [Type checking and call resolution](typing.md) | Overload selection, generic specialization, snapshots and editor queries |
| [Effect inference and exclusive access](effects.md) | Callback requirements, handler paths, loans and child tasks |
| [WasmGC and continuations](runtime.md) | Direct calls, suspension, recovery and the host boundary |
| [Release optimization and HTTP requests](optimization.md) | Record layouts, prepared callbacks, cancellation and request order |
| [Native execution and package adapters](hosts.md) | Wasmtime ownership, generated bindings and portable components |
| [Distribution and reproducible measurements](distribution.md) | Source resolution, installed packages and comparable workloads |
