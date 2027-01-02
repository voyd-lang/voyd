# Voyd quick reference

Each example runs as a standalone file with `node apps/cli/bin/vt.js run file.voyd`. Replace `run` with `test` or `check` as needed.

## Expressions and calls

```voyd
fn greet({ name?: String }) -> String
  let who = name ?? "world"
  "Hello, ${who}"

pub fn main() -> String = greet(name: "Ada")

test "omitted name"
  assert(greet() == "Hello, world")
```

- Indent two spaces. A block returns its last expression. Write `if n < 0: -n else: n` or use indented bodies after `if n < 0:` and `else:`. Use `and`, `or`, `not`.
- Use `=` for bindings, assignments, aliases, defaults and same-line function bodies. Indent directly after a function signature, `test "title"`, `mod`, `trait`, `impl`, `union`, `match`, `try` or `with`. Keep `:` on conditions, loops, match arms, trailing callbacks, handlers and `finally:` in both layouts.
- Calls start with `(` or a same-line `do`. Write `items.each do(n): visit(n)` or `items.each() do(n): visit(n)`. Keep parentheses before indented labeled callbacks, even when the argument list is empty.
- Braces declare labels. `name?: String` binds an `Optional<String>`, while `name: String = "world"` binds a `String`. Evaluate supplied arguments in written order, then defaults in parameter order.
- Literals default to `i32` or `f64`. Use `42i64` for a literal and `to_i64(n)` for a typed value. Integer overflow panics unless you use wrapping operations. `0..5` excludes 5 and `0..=5` includes it.
- Dot calls try inherent methods, trait methods, then visible free functions. Expected results can fill missing type arguments after selection but cannot break ties.
- Methods defined with a type travel with it. Import a separate module's extensions where you use them. Specializing a generic keeps the lookup scope of the original call.

## Values, loans and sharing

```voyd
obj Point { x: i32, y: i32 }
type XY = { x: i32, y: i32 }

fn reset<T: XY>(~point: T) -> void
  point.x = 0
  point.y = 0

pub fn main() -> i32
  var p = Point { x: 12, y: 30 }
  let saved = () => p.x + p.y
  reset(~p)
  saved()  // 42
```

- `obj` means **object** and declares a nominal type. `type` aliases an existing type. Structural reads accept extra visible fields. Writable storage must match exactly. `T: XY` preserves the caller’s type.
- `type Input = { ...Point }` copies the visible fields of `Point` into a structural type. In `{ ...Point, x: f64 }`, the later field wins. Use `Point { ...input }` to construct the object.
- `let` binds a value and `var` permits writes. Closures capture snapshots. Lend storage exclusively with `~` at declaration and call. Only a dot receiver gets an implicit `~`.
- With `let cell = Ref(0)`, copies share storage. Read with `cell.get()`. The callback in `cell.update do(~value):` must have an empty effect row and never suspend. A locally handled operation can still suspend.

## Collections

```voyd
pub fn main() -> i32
  let groups = (0..6).reduce_into(Dict<i32, Array<i32>>()) do(~acc, n):
    acc.update_or_insert(n % 2, default: () => Array<i32>()) do(~row):
      row.push(n)
  groups[1]?.len() ?? 0  // 3
```

- Use `Array<i32>(capacity: n)` or `Dict<String, i32>(capacity: n)` to reserve space for a known count. Both start empty.
- Array and dictionary `get` and integer or key subscripts return optionals. Use `items.at(i)` for a checked array read, `items.insert(x, at: i)`, `items.remove(at: i)` and `items.split_off(at: i)` to edit in order.
- Use `update(key, edit)` to lend an existing element. It returns false on a miss. Edits and `update_or_insert` defaults must finish synchronously. `try_insert_with(key, make)` accepts an effectful factory that runs only on a miss.
- Sequence methods start fresh. Iterator methods consume from the current position. Use `each`, `find`, `any`, `all`, `position`, `map`, `filter`, `filter_map`, `reduce`, `reduce_into` and `collect` on either. A `Dict` yields `DictEntry` values. See [collections](../packages/std/README.md#collections) for costs and conversions.
- Pair custom `Eq` with `Hash` on the same identity fields. `self.id.hash(into: into)` delegates to the field's hash. `Hasher.write(bytes: data)` accepts `Bytes` or checked byte integers.

## Variants and failure

```voyd
union Event
  Selected { id: i32 }
  Cancelled

fn selection(event: Event) -> Optional<i32>
  match event
    Selected { id }: Some { value: id }
    Cancelled: None {}

pub fn main() -> i32
  selection(Event::Selected { id: 42 }) ?? 0
```

Use `type Pet = Cat | Dog` for existing nominal alternatives. `union` declares new ones. Match exhaustively or add `else:`. Use `is` to narrow a read and `?.` to chain through an optional. Both `??` and postfix `?` unwrap `Some` or `Ok`. On `None` or `Err`, `??` evaluates its fallback and `?` exits the innermost function or closure, whose return type must be compatible. Construct results with `Ok { value: x }` or `Err { error: e }`.

Use [inherent methods](../packages/reference/docs/language.md#transforming-results-and-optionals) on `Result` and `Optional`. Use `.map(f)` for a plain value, `.then(f)` for another result or optional, and `.else(f)` for lazy recovery. Results also have `.map_error(f)` and optionals have `.filter(f)`. Give a standalone variant a union type before calling its methods. Keep the dot on the same line as its receiver.

## Derivations

Import `use std::debug::Debug` and put `@derive(Debug)` on a named `obj` or `union` to call `value.debug()`. Explicit `priv` fields are omitted. List several templates in one attribute. Keep automatic equality and hashing for collection keys. Inspect expansions with `node apps/cli/bin/vt.js expand src/main.voyd`.

A [template](../packages/reference/docs/language.md#writing-a-template) such as `pub derive Names for obj T` contains only implementations for `T`, optionally preceded by `requires Debug`. Repeat methods, statements or match arms with `each f in T.fields:` or `each V in T.variants:`. Read a field with `self.$f`, its type with `$f.type` and its string name with `$f.name`. Pair `$params(V.fields)` with `$args(V.fields)` for labeled payloads. See the [tested examples](../packages/reference/examples/derivations.voyd).

## Traits and effects

```voyd
trait Clock
  fn now(self) -> i64

obj Fixed { time: i64 }
impl Clock for Fixed
  fn now(self) -> i64 = self.time

fn read<T>(work: fn() -> T) -> T = work()

pub fn main(): () -> i64
  with Clock = Fixed { time: 42i64 }
    read(() => Clock::now())
```

- `clock.now()` uses a receiver. `Clock::now()` requests an operation. `with` installs a scoped implementation.
- Without an effect row, ordinary bodies infer effects and trait requirements promise `: ()`. A callback parameter like `fn() -> T` forwards the supplied callback’s requirements when called. Package exports must name concrete capabilities they add.
- [Group effects](../packages/reference/docs/language.md#naming-a-group-of-effects) with `type BuildEffects = fs::Fs & output::Stderr`. Prefer `fs::Read` or `fs::Write` when only one is needed. Use `time::Clock` for readings, `time::Sleep` for delays and `time::Time` for both. Install individual traits with `with`.
- Align handler clauses with `try`. Each normal path in `Clock::now(tail):` ends in one `tail(...)`. A `resume fn` operation allows zero or one resumption. `try open` forwards unhandled operations.
- Align [`finally:`](../packages/reference/docs/language.md#cleanup-with-finally) with `try`, after any handlers. Cleanup may wait. Handle resumable operations and ordinary errors inside cleanup. An outward `return`, `break`, `continue` or `?` there is an error.

## Standard library imports

- Consult the [migration table](../packages/std/README.md#updating-existing-code). Import `std::deque::Deque`, `std::fixed_array::FixedArray`, bit and wrapping helpers from `std::number` and `std::process` for `process::exit(code)`.
- Strings and slices accept `parse_i32`, `parse_i64`, `parse_u32`, `parse_u64`, `parse_f32` and `parse_f64`. All return `Result`. Use `text.runes()` for scalars and `text.rune_indices()` for `(byte_offset, scalar)`. Import `std::order::Ordering` for `a.compare(b) is Less`.
- Import `std::math` for numeric algorithms. Use radians. Import `std::io` for `io::IoError` and `io::copy`. Copy from `fs::Reader(path)` with `fs::ReadAt` or into `fs::Appender(path)` with `fs::Append`.
- Mark new public contracts `/// Unstable.` and explain edge cases. See [library scope](architecture/decisions/std-scope.md).

## HTML and VX

- Use `pkg::vx::static::all` for pure HTML. Import `pkg::vx::all` for the full [VX API](../packages/reference/docs/language.md#vx-reference). Return `Html` from static and interactive views. Embed `Array<Html>` directly as a child. A component such as `<Article />` calls an uppercase function.
- Use `@derive(Messages)` on the union. In handlers call `Msg::edited(text: e.value)` or `messages::post<Msg>(value)`. Tasks and subscriptions return message values such as `Msg::Edited { text }`.
- Start a managed app with `run(init: init, update: update, view: view)`. Use `event::options` for listeners, `sub::every` for timers and `css::classes` for styles. Static rendering uses `render_static` or `render_document`.

## Modules and public APIs

- Module declarations need `pub` to be exported. Fields and `impl` methods inherit the type’s visibility, including constructors and static methods. In `pub obj Person { priv id: i32, name: String }`, callers can read `name`. Only the declaring module can access `id`. Use `priv fn` for private methods. On a private type, `pub` exposes an individual field or method while keeping the type name private. See [visibility and exports](../packages/reference/docs/language.md#visibility-and-exports) for variants and traits.
- `src::` starts at the source root, `self::` at the current module and `pkg::` at a dependency. Re-export with `pub use self::geometry::{ Point, origin }` in `pkg.voyd`. See the [prelude](../packages/std/src/prelude.voyd) for automatic imports.
- Use `snake_case` for functions and operations and `UpperCamelCase` for types. Prefer labels for ambiguous arguments and calls with more than two non-receiver arguments. Pair public `StringSlice` parameters with forwarding `String` overloads.
- Publish host contracts with `@capability(id: "owner.package.name")` on a public trait. Pin overloads with distinct `@operation` IDs. Switching from legacy `@effect` can change inferred IDs. See [host bindings](../packages/reference/docs/sdk.md#publishing-a-capability). For `print`, declare `output::Output` on the entry and grant `--grant output`.
