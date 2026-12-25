# Voyd quick reference

Use the [language overview](../voyd-rewrite/voyd-language-overview.md) for semantics and the [native tests](../voyd-rewrite/language.voyd) for complete runnable examples. The compiler, SDK, editor and playground use the same language. Check the [testing guide](testing/README.md) before changing coverage.

## Start with a file

Use two spaces for an indented block. Calls take parentheses. Blocks produce their last expression. Align clauses with their head and put a colon after each condition, pattern, test title or callback head.

```voyd
fn distance(a: i32, b: i32) -> i32
  if a > b then: a - b else: b - a

pub fn main() -> i32 = distance(8, 50)

test "distance is symmetric":
  assert(distance(4, 9) == distance(9, 4))
```

Run a standalone file with `node apps/cli/bin/vt.js --run path/to/main.voyd`. Run its tests with `node apps/cli/bin/vt.js test path/to/main.voyd --fail-empty-tests`. Use `--opt` for release and `--check` to inspect a source error without running the program.

Whole numbers default to `i32`, fractional literals to `f64`. A suffix or expected type can select a width for a literal. Use `to_i64`, `to_i32`, `to_f32` and `to_f64` for explicit conversions. Integer overflow panics in both builds. Use `wrapping_add`, `wrapping_sub` or `wrapping_mul` for deliberate wraparound. Boolean expressions use `and`, `or` and `not`. A half-open range uses `..` and an inclusive range uses `..=`.

## Values and permission

An `object` introduces a nominal type. A `type` is a transparent alias. A structural parameter accepts a wider value whose required fields are visible. Generic constraints can combine records and traits with `&`. A writable parameter must preserve the actual storage type. A `~` immediately before the argument lends that storage exclusively for one call.

```voyd
object Point { x: i32, y: i32 }
type XY = { x: i32, y: i32 }

fn reset<T: XY>(~point: T) -> void
  point.x = 0
  point.y = 0

pub fn main() -> i32
  var p = Point { x: 12, y: 30 }
  let saved = () => p.x + p.y
  reset(~p)
  saved()
```

Use `let` for an immutable binding, `var` for writable storage and `Ref(value)` for shared identity. Captures, ordinary arguments, field storage, iteration and returns preserve values. Read a shared cell with `get()` and call `update() do(~value):` for a synchronous edit. A callback inside an update may never suspend. The only implicit writable argument is the receiver in dot syntax. A method taking `~self` may declare `-> ~self` to keep a chain on that receiver.

Use `Array<i32>(capacity: n)` or `Dict<String, i32>(capacity: n)` to reserve space for a known count. Both start empty.

## Variants, absence and failure

```voyd
union Event
  Selected { id: i32 }
  Cancelled

fn selection(event: Event) -> Optional<i32>
  match event
    Selected { id }: Some { value: id }
    Cancelled: None {}

pub fn main() -> i32
  let event: Event = Event::Selected { id: 42 }
  selection(event) ?? 0
```

A union is identified by its set of nominal alternatives. Qualified members from two separately declared families are distinct. Match exhaustively, or add `else:`. An `is` test narrows a read. Use `?.` for optional fields or methods, `??` for a lazy fallback, and postfix `?` to return a compatible failure from the enclosing function. A `Result<T, E>` has `Ok { value }` and `Err { error }`. Reserve `panic` for unrecoverable failures.

## Calls and capabilities

```voyd
trait Clock
  fn now(self) -> i64

object Fixed { time: i64 }
impl Clock for Fixed
  fn now(self) -> i64 = self.time

fn read<T>(work: fn() -> T) -> T
  work()

fn later({ by seconds: i64 = 1i64 }): Clock -> i64
  read(() => Clock::now()) + seconds

pub fn main(): () -> i64
  with Clock = Fixed { time: 40i64 }
    later(by: 2i64)
```

- Parameters in braces take labels. An optional label uses `?`. A default may read earlier arguments. Evaluate supplied arguments in written order and omitted defaults in parameter order.
- Dot lookup checks inherent methods, trait methods, then visible free functions. The expected result can fill a missing type argument after selection. Function values use `fn(T) -> U`. A trailing `do(x):` supplies a callback.
- A trait value dispatches through its stored implementation. `Clock::now()` requests the operation from the surrounding context. `with` installs a scoped copy. Ordinary bodies infer effects. A trait requirement without a row promises `: ()`. An exported function names each concrete capability it adds. An omitted callback row forwards the caller's requirements.
- Under `try`, line up operation clauses with the `try` keyword. Each normal path of a tail clause ends in exactly one `tail(...)`. A `resume fn` clause may resume zero or one time. `try open` forwards uncovered operations outward. Both kinds can suspend.

## Modules and tools

A file is a module. Export declarations and fields with `pub`. Use `pub use self::geometry::{ Point, origin }` in `pkg.voyd` to expose a package API. Import a dependency with `use pkg::name::item`. [The prelude](../packages/std/src/prelude.voyd) supplies the common names. Other modules use explicit imports, for example `use std::msgpack::{ encode, decode }`. An external operation requires its adapter grant. For output use the `output::Output` capability and the CLI's `--allow-output` flag.

The [Reading Room application](../examples/reading-room/src/main.voyd) demonstrates typed routes and HTML. Standard HTML elements come from `use std::vx::all`. [The web guide](rewrite/web.md) covers registration and request effects. [The SDK guide](../packages/sdk/README.md) covers in-memory source, grants, data boundaries and cancellation.
