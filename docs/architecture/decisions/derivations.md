# Declarative implementation templates

This proposal defines the first implementation of [declarative derivations](../../../packages/reference/docs/language.md#declarative-derivations). The goal is to let a library author express a family of methods over the shape of a type. An embedder must be able to check the library without granting it compile-time execution privileges. The [executable library](../../../tests/conformance/cases/derivations/library.voyd) implements effectful factories, equality and metadata queries. [Debug](../../../packages/std/src/debug.voyd) is an ordinary opt-in library import.

## Language boundary

An application selects one visible template per name and target kind. Only a named object or nominal union owns a declaration and a stable list of fields or alternatives. Structural aliases may share a shape across modules. A union alias can refer to independently owned members. Neither has an unambiguous owner for generated methods and neither accepts applications. We can revisit alias support separately if a use case justifies coherence rules.

Each template has one type binder, an optional trait requirement and a sequence of implementations of that type. Repetition binds a single field, variant or generic parameter. Lists are immutable projections in source order. There is no reflection on methods, inferred types, unrelated declarations, compiled bodies or transitive field shapes. Nested loops can use an enclosing variant's fields. Body repetitions create distinct lexical blocks. Match repetitions insert whole pattern and body pairs.

The two list helpers pair labeled parameters and forwarded values by field identity. A general separator-aware repetition notation could cover both forms but would expose distinctions between syntactic fragments and permit many malformed combinations. Keep the two common operations until a third requires generalization. The only identifier transformation splits ASCII capitals with acronym boundaries and lowercases them. The result must be an identifier. Substitution of a string literal creates a literal node even if it contains punctuation.

Type parameters and existing bounds travel with the target. A requirement adds an intersection bound on parameters occurring syntactically in fields. When no full field list is used, explicit private fields are excluded. This avoids constraining phantom parameters and handles nested type arguments without probing method selection during expansion. A wrapper can implement a trait independently of its arguments, so this rule can be too strong. A future field-type predicate could use the ordinary witness solver once it can defer arbitrary predicates on generic implementations. Avoid speculative calls to the solver from expansion.

## Compiler stages and ownership

1. The [parser](../../../packages/compiler/src/parser.voyd) stores templates as structured implementation and method declarations. Expressions, patterns, signatures and types follow ordinary syntax. Only template context accepts holes and repetition. The parser rejects attributes on templates or generated members and any implementation targeting another type. It records each application name's span.
2. [Modules](../../../packages/compiler/src/modules.voyd) collect original application indices and bind ordinary imports and re-exports. A trait and up to two templates can share one path, provided visibility agrees. A type lookup selects the trait. The application lookup filters by declaration kind. Forward references work across source order.
3. [Expansion](../../../packages/compiler/src/derivations.voyd) reads direct fields and resolves the original variant declarations. It clones syntax nodes, substitutes type keys and inserts complete methods in a staging array. It charges work on every visit, including empty nested lists. After every application succeeds, the compiler publishes those declarations once. There is no work queue for generated applications and no source renderer in this path.
4. A generated method has a private scope recording the defining module, target module, template and application. Free references and extension lookups use the library's environment. Target type leaves and copied field types resolve in the target module. The target's type variables and forwarded parameter bindings have distinct internal spellings. Ordinary local names retain lexical block scope. Access and ownership checks use the target module. A typo in a free helper cannot capture a function at the application site. Generated methods may use private helpers in the library and inspect private fields of the target. Applying a library to a type deliberately entrusts it with that access.
5. The ordinary declaration checks validate signatures, overlapping implementations and effects. Generated inherent methods also check for an existing signature on the same resolved owner across synthetic scopes. Type checking, specialization, reachability, handlers, grants and emission are unchanged downstream. No template expression enters the program view or runtime. The operation in a generated factory remains an ordinary effectful call. The host ABI and operation identities are unchanged.
6. Application, variant and field spans give generated definitions a physical anchor. Editor records distinguish generated symbols sharing a range with other symbols. Diagnostics use the application or substituted field and retain the derivation context. The [inspection renderer](../../../packages/compiler/src/expanded_syntax.voyd) prints readable implementations and disambiguates parameter aliases. It cannot reproduce definition-site imports or preserve all original spelling. Only inspection needs the full rendering.

Template bodies participate in module reference collection and declaration comparison. A change to the template or target shape invalidates the old semantic graph. A project containing applications transfers a complete declaration index, since parser splice offsets refer only to original syntax. The SDK also declines to splice from that index after removal of the last application. This favors correctness over the smallest possible warm transfer. A future optimization could store generated definitions as separate per-application slices keyed by template, target and import revisions.

The self-hosted compiler uses the same path in Node, Wasmtime and the browser. The [v2 seed](../../../packages/compiler/seed/README.md#provenance-of-v2) was built from a bridge revision written in v1 syntax. The pin precedes use of the new grammar in bundled standard sources. The bootstrap probe exercises structural substitution with both ordinary and instrumented runtimes.

## Security and resource accounting

Assume both template and application source may be adversarial. Expansion has no interpreter, dynamic code loader, external calls, effects, handlers, or filesystem, clock, random, environment or network operations. Normal module loading is still mediated by the compiler's source provider. Source from a dependency gets no new host grant. Runtime behavior remains subject to the application's trust decisions. A generated method can disclose private data or consume resources when called, just as a handwritten one can. Review derivations that format or transmit data. The standard formatter skips explicit private fields but has no general sensitivity or cycle analysis.

| Scope | Bound | Charged work |
| --- | ---: | --- |
| Repetition path | 8 | Nested member, statement and arm repetitions together |
| Expression path | 128 | Nested generated expression traversal |
| Application | 16,384 nodes | Generated headers, members, expressions and expanded list entries |
| Application | 100,000 units | Source extents, visits, type and name bytes, list cardinality, copies and substitutions |
| Linked graph | 1,000,000 units | Shared across modules and applications, including unsuccessful work |
| Linked graph | 2,048 methods | All generated functions before specialization |

These are deterministic accounting units. The counters charge multiplicative nested work and repeated use of large substituted types. On exhaustion expansion reports an error at the current application, abandons staged declarations and stops. Remaining attack surfaces include ordinary parsing, source loading, semantic analysis of large types and overload sets, generic specialization and malformed untrusted inputs. Expansion counters cannot bound process memory or elapsed compilation time. Embedders should restrict source providers, limit input and output sizes, isolate compilation under CPU and memory limits and apply runtime budgets independently.

## Alternatives and compatibility

- Executing arbitrary Voyd during compilation would require sandboxing another program and making build inputs and effects explicit. A closed set of structural queries meets the current use cases with a smaller trust boundary.
- Source-string generation would lose lexical provenance, complicate diagnostics and introduce quoting and parsing hazards. Constructing checked IR directly would duplicate semantic decisions and couple the feature to the backend. Structured syntax before semantic registration lets ordinary language checks own those decisions.
- Compiler-provided factories or formatters would couple the language to library policy. The examples use only ordinary calls, labels, traits, narrowing and effects. They need no changes to VX.
- Keep automatic equality and hashing in [key resolution](../../../packages/compiler/src/keys.voyd). It handles structural and collection types, recursive witnesses, reference identity, custom witnesses and hashing across nested keys. Collections unify signed zero and treat all NaNs of a key type as one key. A simple field comparison has different NaN behavior. An explicit equality implementation without a matching hash can trigger the constant-hash fallback and linear lookup. Moving nominal cases into the library would first require paired key-aware witnesses, coverage of these cases and measurements of collection throughput. The example is opt-in and makes no change to automatic keys.

## Reproducing measurements

Save a baseline bootstrap directory including both runtime files before changing sources. Run `npm run bootstrap:selfhost` again, then compare in the candidate checkout.

```sh
node --conditions=voyd-source --import tsx scripts/selfhost/derivations.mjs /tmp/baseline/stage3.wasm build/selfhost/stage3.wasm
```

The script rotates baseline handwritten, candidate handwritten and candidate template programs. It reports median public SDK compilation times after three warmups, plus total module bytes including metadata. It executes the generated Wasm outside the timed interval. The last two rows alternate edits in a memory-cached session. The implementation edit changes all 64 handwritten methods or the shared template. The field edit changes one declaration and its caller, plus the handwritten reference where applicable. These small synthetic workloads measure compiler overhead and output size. They do not estimate production application throughput.
