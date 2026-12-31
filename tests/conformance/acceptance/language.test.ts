/**
 * Voyd rewrite conformance. Put this file beside language.voyd.
 *
 * From the Voyd repo root: npx vitest run path/to/language.test.ts
 * Standalone: set VOYD_CONFORMANCE_ADAPTER to the path of a JS module
 * exporting createConformanceCompilerAdapter(), then use the same command.
 * To inspect the fixtures before the compiler exists, run Vitest with
 * -t "Fixture integrity". This checks the corpus only. No compiler pass implied.
 *
 * Add successful examples in language.voyd. Put isolated programs here when
 * a test needs a diagnostic, a panic, a package boundary or a host.
 * A string means src/main.voyd. For a package give a map relative to src/.
 * The helpers and the adapter contract live at the end of this file.
 */
import { readFileSync, mkdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve, relative } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { afterAll, describe, expect, it } from "vitest"

const source = readFileSync(fileURLToPath(new URL("./language.voyd", import.meta.url)), "utf8")
  .replace(/\r\n/g, "\n")
// During bring-up, limit the runtime program to the prefix ending at a named
// chapter. The original file still has a separate whole-file test.
const through = process.env.VOYD_THROUGH
const chapters = source.split(/(?=^\/\/ MARK: )/m)
const stop = chapters.findIndex(part => part.startsWith("// MARK: " + through + "\n"))
if (through && stop < 0) throw new Error("Unknown VOYD_THROUGH chapter: " + through)
const selected = through ? chapters.slice(0, stop + 1).join("") : source
const { tests, program } = exposeTests(selected)
const fixtures: Files[] = []
const temp = mkdtempSync(join(tmpdir(), "voyd-language-"))
afterAll(() => rmSync(temp, { recursive: true, force: true }))
const timeout = 120_000
let compiler: Promise<Adapter> | undefined
let serial = 0

// MARK: The native file and both compilation modes

it("Native syntax / the original test file parses and type checks", async () => {
  await build(source + "\npub fn main() -> i32\n  0\n")
}, timeout)

for (const optimize of [false, true]) {
  describe(optimize ? "Optimized" : "Debug", () => {
    // Compile once per mode. Each test calls a distinct zero-argument entry.
    let compiled: Promise<Compiled> | undefined
    for (const { title, entry, line } of tests) {
      it(title, async () => {
        const artifact = await (compiled ??= build(program, optimize))
        const run = await artifact.program.run({ entryName: entry })
        expect(run, `language.voyd line ${line}`).toMatchObject({
          success: true, value: 1, interactions: [],
        })
      }, timeout)
    }
  })
}

// MARK: Boundaries that cannot coexist with a valid Voyd file
// A rejection must mention the intended rule AND point to the marked line.
// The // error marker is an ordinary Voyd comment. Keep one per fixture.

describe("Syntax and types", () => {
  reject("blocks indent by two spaces", /indent|space|block/i, `
pub fn main() -> i32
   42 // error`)

  reject("ordinary calls require parentheses", /call|argument|parenthe|syntax|unexpected/i, `
fn double(n: i32) = n * 2
pub fn main() -> i32
  double 21 // error`)

  reject("integer values require explicit conversion", /i64|i32/i, `
pub fn main() -> i32
  let wide = 42i64
  let small: i32 = wide // error
  small`)

  reject("conditions require bool", /bool|condition/i, `
pub fn main() -> i32
  if 1: 42 else: 0 // error`)

  reject("an object needs its nominal identity", /Point|nominal/i, `
obj Point { x: i32 }
pub fn main() -> i32
  let p: Point = { x: 7 } // error
  p.x`)

  reject("a shape is not a direct union variant", /union|nominal|variant/i, `
type XY = { x: i32 }
obj End {}
type Route = XY | End // error
pub fn main() -> i32
  0`)

  reject("matching must cover every alternative", /exhaust|missing|cover|Empty/i, `
union Choice
  Full { n: i32 }
  Empty
fn read(c: Choice) -> i32
  match c // error
    Full { n }: n
pub fn main() -> i32
  read(Choice::Empty {})`)

  reject("narrowing ends at the branch boundary", /lives|field|member/i, `
obj Cat { lives: i32 }
obj Dog {}
fn read(p: Cat | Dog) -> i32
  if p is Cat:
    let n = p.lives
  p.lives // error
pub fn main() -> i32
  read(Dog {})`)

  reject("propagation requires a compatible return family", /propagat|Optional|return|Result/i, `
pub fn main() -> i32
  let missing: Optional<i32> = None {}
  missing? // error`)

  reject("empty array needs context", /infer|array|element/i, `
pub fn main() -> i32
  let xs = [] // error
  xs.len()`)

  reject("an unsupported shape is a type error", /shape|represent|Dict/i, `
use std::meta::shape_of
pub fn main() -> i32
  let metadata = shape_of<Dict<String, i32>>() // error
  0`)

  reject("raw intrinsics are reserved", /intrinsic|trusted|reserved/i, `
pub fn main() -> i32
  __dto_shape_of<i32>() // error
  0`)
})

describe("Function calls", () => {
  reject("each argument list invokes one callable", /arity|argument|parameter|call/i, `
pub fn main() -> i32
  let add = (a: i32) => (b: i32) => a + b
  add(1, 2) // error`)

  reject("unknown label", /label|width|depth/i, `
fn area({ width: i32 }) = width
pub fn main() -> i32
  area(depth: 4) // error`)

  reject("duplicate label", /label|duplicate|width/i, `
fn area({ width: i32 }) = width
pub fn main() -> i32
  area(width: 4, width: 3) // error`)

  reject("default reads only preceding parameters", /later|default|unknown|scope|before/i, `
fn f(n: i32 = later, later: i32 = 1) -> i32 // error
  n
pub fn main() -> i32
  f()`)

  reject("an optional parameter cannot also have a default", /optional|default/i, `
fn f(n?: i32 = 3) -> i32 // error
  1
pub fn main() -> i32
  f()`)

  reject("a mutable parameter needs caller storage", /mutable|default|storage/i, `
fn f(~n: i32 = 3) -> i32 // error
  n
pub fn main() -> i32
  f()`)

  reject("a default cannot write through pending access", /default|mutable|access/i, `
fn step(~n: i32) -> i32
  n += 1
  n
fn f(~n: i32, start: i32 = step(~n)) -> i32 // error
  start
pub fn main() -> i32
  var n = 1
  f(~n)`)

  reject("an expected result cannot break a tie", /ambig|overload|multiple/i, `
fn choose<T>(x: T, y: i32) -> i32
  1
fn choose<T>(x: i32, y: T) -> String
  "two"
pub fn main() -> i32
  let n: i32 = choose(1, 2) // error
  n`)

  reject("overloads cannot differ solely by return type", /overload|duplicate|return|signature/i, `
fn project(n: i32) -> i32
  n
fn project(n: i32) -> String // error
  "text"
pub fn main() -> i32
  0`)

  check("inherent beats trait and trait beats free function", `
obj Item {}
trait Named
  fn rank(self) -> i32
  fn extra(self) -> i32
impl Named for Item
  fn rank(self) -> i32
    2
  fn extra(self) -> i32
    3
impl Item
  fn rank(self) -> i32
    1
fn extra(item: Item) -> i32
  4
pub fn main() -> i32
  let v = Item {}
  v.rank() * 1000 + v.Named::rank() * 100 + v.extra() * 10 + extra(v)`, 1234)

  check("quoted operator names are ordinary callable names", `
fn '..'() -> i32
  7
fn 'is'({ left: i32, right: i32 }) -> bool
  left < right
pub fn main() -> i32
  if 'is'(left: 1, right: 2): '..'() else: 0`, 7)
})

describe("Write access", () => {
  const change = `
fn change(~n: i32) -> void
  n += 1
pub fn main() -> i32`

  reject("let is immutable", /immutable|mutable|writ|assign/i, change + `
  let n = 1
  change(~n) // error
  n`)

  reject("the marker is required for nonreceivers", /mutable|marker|argument|~/i, change + `
  var n = 1
  change(n) // error
  n`)

  reject("a labeled value group grants no write permission", /mutable|storage|argument|~/i, `
fn bump({ ~value: i32 }) -> void
  value += 1
pub fn main() -> i32
  var box = { value: 0 }
  bump(box) // error
  box.value`)

  reject("the same storage cannot be lent twice", /overlap|exclusive|alias|conflict/i, `
fn assign(~a: i32, ~b: i32) -> void
  a = 1
  b = 2
pub fn main() -> i32
  var n = 0
  assign(~n, ~n) // error
  n`)

  reject("a closure cannot capture a write permission", /capture|escape|mutable|borrow/i, `
fn escape(~n: i32) -> fn() -> i32
  () => n // error
pub fn main() -> i32
  var n = 1
  escape(~n)()`)

  reject("a structural replacement must preserve the actual type", /exact|mutable|storage|XY|invariant/i, `
type XY = { x: i32 }
fn replace(~p: XY) -> void
  p = { x: 0 }
pub fn main() -> i32
  var p = { x: 1, name: "Ada" }
  replace(~p) // error
  p.x`)

  reject("a variant cannot be lent as the full union", /mutable|union|exact|storage|Choice/i, `
obj A {}
obj B {}
type Choice = A | B
fn replace(~p: Choice) -> void
  p = B {}
pub fn main() -> i32
  var p = A {}
  replace(~p) // error
  0`)

  reject("a concrete variable cannot be replaced by a trait object", /mutable|storage|exact|Read/i, `
trait Read
  fn read(self) -> i32
obj A {}
impl Read for A
  fn read(self) -> i32
    1
fn reset(~x: Read, y: Read) -> void
  x = y
pub fn main() -> i32
  var x = A {}
  reset(~x, A {}) // error
  0`)

  reject("a method permission failure cannot fall back to UFCS", /mutable|writ|immutable/i, `
obj Item {}
impl Item
  fn act(~self) -> i32
    1
fn act(i: Item) -> i32
  2
pub fn main() -> i32
  let i = Item {}
  i.act() // error`)

  reject("receiver chaining belongs to mutable methods", /self|receiver|chain/i, `
fn reset(~n: i32) -> ~self // error
  n = 0
pub fn main() -> i32
  0`)

  reject("a chain cannot substitute another receiver", /self|receiver|chain|void|return/i, `
obj Item { n: i32 }
impl Item
  fn reset(~self) -> ~self
    return Item { n: 3 } // error
pub fn main() -> i32
  0`)
})

// MARK: Traits, handlers and packages

const clock = `
pub trait Clock
  fn now(self) -> i32
`

describe("Trait contracts", () => {
  reject("a dependency must hold for the same receiver", /Base|depend|require/i, `
trait Base
  fn base(self) -> i32
trait Child: Base
  fn child(self) -> i32
obj One {}
impl Child for One // error
  fn child(self) -> i32
    1
pub fn main() -> i32
  0`)

  reject("blanket and concrete implementations must be disjoint", /overlap|conflict|duplicate|coher/i, `
trait Read
  fn read(self) -> i32
trait Show
  fn show(self) -> i32
obj Item {}
impl Read for Item
  fn read(self) -> i32
    1
impl<T: Read> Show for T
  fn show(self) -> i32
    self.read()
impl Show for Item // error
  fn show(self) -> i32
    2
pub fn main() -> i32
  0`)

  reject("aliasing a foreign type gives no ownership", /orphan|own|foreign|local|coher/i, `
type Foreign = (i32, i32)
impl Eq<Foreign> for Foreign // error
  fn eq(self, { other: Foreign }) -> bool
    true
pub fn main() -> i32
  0`)

  reject("omission in a trait promises the empty row", /effect|Clock|row/i, clock + `
trait Read
  fn read(self) -> i32
obj Live {}
impl Read for Live
  fn read(self) -> i32
    Clock::now() // error
pub fn main() -> i32
  0`)

  reject("forwarding cannot hide an effect in a closed caller", /effect|Clock|row/i, clock + `
fn run<T>(work: fn() -> T) -> T
  work()
pub fn main(): () -> i32
  run(() => Clock::now()) // error`)

  reject("an unused generic must honor a concrete callee's inferred effects", /effect|Clock|row/i, clock + `
fn read() -> i32
  Clock::now()
fn probe<T>(value: T): () -> i32
  read() // error
pub fn main() -> i32
  0`)

  reject("Ref updates cannot call outward operations", /effect|Clock|update/i, clock + `
pub fn main(): Clock -> i32
  let cell = Ref(0)
  cell.update() do(~n): // error
    n = Clock::now()
  cell.get()`)

})

describe("Handlers", () => {
  check("trait wildcard imports all instance operations", `
trait Async
  fn await(self, n: i32) -> i32
  fn poll(self, n: i32) -> i32
use Async::all
pub fn main(): () -> i32
  try
    await(2) + poll(1)
  Async::await(tail, n: i32):
    tail(n * 20)
  Async::poll(tail, n: i32):
    tail(n + 1)`, 42)

  check("a void handler continues after the call", `
trait Log
  fn write(self, line: String) -> void
pub fn main() -> i32
  try
    Log::write("ok")
    42
  Log::write(tail, line: String):
    tail()`, 42)

  reject("a closed handler covers every operation", /missing|incomplete|cover|second|exhaust/i, `
trait Both
  fn first(self) -> i32
  fn second(self) -> i32
pub fn main() -> i32
  try // error
    Both::first()
  Both::first(tail):
    tail(1)`)

  reject("tail must run on every normal path", /tail|continuation/i, clock + `
pub fn main() -> i32
  try
    Clock::now()
  Clock::now(tail): // error
    0`)

  reject("tail must be the final action", /tail|continuation/i, clock + `
pub fn main() -> i32
  try
    Clock::now()
  Clock::now(tail):
    tail(1) + 1 // error`)

  const resume = `
trait Read
  resume fn read(self) -> i32
pub fn main() -> i32
  try
    Read::read()
  Read::read(resume):`
  reject("a continuation is single-use", /resume|continuation|twice/i, resume + `
    let n = resume(1)
    resume(n) // error`)

  reject("a continuation cannot escape its clause", /resume|continuation|capture/i, resume + `
    let later = () => resume(1) // error
    later()`)

  for (const optimize of [false, true]) {
    it(`ordered host requests survive suspension exactly once (optimize=${optimize})`, async () => {
      const result = await build(`
@effect(id: "voyd.conformance.loop-probe")
pub trait LoopProbe
  resume fn await(self, value: i32) -> i32

pub fn main(): LoopProbe -> i32
  var total = 0
  for n in 1..=5:
    total += LoopProbe::await(n)
  total`, optimize)
      const label = "LoopProbe::await"
      const run = await result.program.run({
        entryName: "main", host: { effects: { [label]: { action: "resume", value: 1 } } },
      })
      expect(run).toEqual({
        success: true, value: 5,
        interactions: [1, 2, 3, 4, 5].map(n => ({ kind: "effect", label, args: [n] })),
      })
    }, timeout)
  }
})

describe("Modules and visibility", () => {
  const point = `
pub obj Point { x: i32, priv hidden: i32 }
pub fn origin(n: i32 = 42) -> Point
  Point { x: n, hidden: 7 }
pub fn internal_scale() -> i32
  2`
  const geo = {
    "geo/point.voyd": point,
    "geo/pkg.voyd": "pub use self::point::{ Point, origin }",
  }
  check("public field and imported default cross a nested root", {
    ...geo,
    "main.voyd": `
use src::geo::origin as zero
pub fn main() -> i32
  zero().x`,
  }, 42)

  reject("a public object keeps private members private", /private|visible|hidden|access/i, {
    ...geo,
    "main.voyd": `
use src::geo::origin
pub fn main() -> i32
  origin().hidden // error`,
  })

  reject("a sibling export stays behind a nested package boundary", /export|visible|resolv|internal_scale|private/i, {
    ...geo,
    "main.voyd": `
use src::geo::internal_scale // error
pub fn main() -> i32
  internal_scale()`,
  })

  reject("two files cannot define the same logical module", /ambig|conflict|module|duplicate/i, {
    ...geo, "geo.voyd": "pub let answer = 0",
    "main.voyd": `
use src::geo::origin // error
pub fn main() -> i32
  origin().x`,
  })

  check("a root may export a callback forwarder with an inferred row", {
    "helpers.voyd": `pub fn run<T>(work: fn() -> T) -> T
  work()`,
    "pkg.voyd": clock + `
pub use self::helpers::run
pub fn main(): () -> i32
  try
    run(() => Clock::now())
  Clock::now(tail):
    tail(42)`,
  }, 42)

  const helper = clock + `
pub fn read() -> i32
  Clock::now()`
  check("internal pub helpers infer a concrete requirement", {
    "helpers.voyd": helper,
    "pkg.voyd": `
use self::helpers::{ Clock, read }
pub fn main(): () -> i32
  try
    read()
  Clock::now(tail):
    tail(42)`,
  }, 42)

  reject("re-export requires the concrete effect in the signature", /Clock|effect|export/i, {
    "helpers.voyd": helper.replace("read() -> i32", "read() -> i32 // error"),
    "pkg.voyd": "pub use self::helpers::{ Clock, read }\npub fn main() -> i32\n  0",
  })

  reject("a public method travels with the exported type", /Clock|effect|export/i, {
    "helpers.voyd": clock + `
pub obj Watch {}
impl Watch
  fn read(self) -> i32 // error
    Clock::now()`,
    "pkg.voyd": "pub use self::helpers::{ Clock, Watch }\npub fn main() -> i32\n  0",
  })

  for (const root of ["pkg.voyd", "main.voyd"]) {
    reject(`${root} requires the entry capability`, /Clock|effect|export/i, {
      [root]: clock + "pub fn main() -> i32 // error\n  Clock::now()",
    })
    accepts(`${root} declares the entry capability`, {
      [root]: clock + "pub fn main(): Clock -> i32\n  Clock::now()",
    })
  }

  check("prelude opt-out leaves explicit imports and primitives", {
    "values.voyd": "pub let answer = 42",
    "main.voyd": "#!no_prelude\nuse src::values::answer\npub fn main() -> i32\n  answer",
  }, 42)

  check("source, parent and module wildcard paths", {
    "pkg.voyd": `
use self::calc::all
pub fn main() -> i32
  answer()`,
    "values.voyd": "pub let base = 40",
    "calc.voyd": "use super::values::base\npub fn answer() -> i32\n  base + 2",
  }, 42)
})

// MARK: Edge cases for independent builds

describe("More than one module", () => {
  check("a public method and an operator use the exported receiver", {
    "helpers.voyd": `
pub obj Item { n: i32 }
impl Item
  fn read(self) -> i32
    self.n
pub fn '+'(a: Item, b: Item) -> i32
  a.read() + b.read()`,
    "main.voyd": `
use src::helpers::{ Item, '+' }
pub fn main() -> i32
  let a = Item { n: 21 }
  a + a`,
  }, 42)

  check("variants can be imported, then inferred in a pattern", {
    "state.voyd": `
pub union Status
  Ready { n: i32 }
  Waiting`,
    "main.voyd": `
use src::state::Status
use Status::{ Ready }
fn value(status: Status) -> i32
  status.match
    Ready { n }: n
    Waiting: 0
pub fn main() -> i32
  value(Ready { n: 42 })`,
  }, 42)

  check("two modules can use each other's declarations", {
    "a.voyd": `
use src::b::finish
pub fn start() -> i32
  finish()
pub fn base() -> i32
  42`,
    "b.voyd": "use src::a::base\npub fn finish() -> i32\n  base()",
    "main.voyd": "use src::a::start\npub fn main() -> i32\n  start()",
  }, 42)

  check("explicit annotation makes a concrete re-export valid", {
    "helpers.voyd": clock + "pub fn read(): Clock -> i32\n  Clock::now()",
    "pkg.voyd": `
pub use self::helpers::{ Clock, read }
pub fn main(): () -> i32
  try
    read()
  Clock::now(tail):
    tail(42)`,
  }, 42)

  check("an operation import does not erase the capability", {
    "jobs.voyd": `
pub trait Async
  fn await(self, handle: i32) -> i32`,
    "main.voyd": `
use src::jobs::Async
use Async::{ await }
fn lookup(): Async -> i32
  await(2)
pub fn main(): () -> i32
  try
    lookup()
  Async::await(tail, handle: i32):
    tail(40 + handle)`,
  }, 42)

  reject("a module wildcard does not flatten operations", /unknown|await|scope|resolve|defined/i, {
    "jobs.voyd": "pub trait Async\n  fn await(self, handle: i32) -> i32",
    "main.voyd": "use src::jobs::all\npub fn main(): Async -> i32\n  await(1) // error",
  })

  reject("a private field cannot satisfy a public shape outside its module", /field|private|visible|shape|hidden/i, {
    "secrets.voyd": `
pub obj Boxed { priv hidden: i32 }
pub fn make() -> Boxed
  Boxed { hidden: 7 }`,
    "main.voyd": `
use src::secrets::make
fn reveal(x: { hidden: i32 }) -> i32
  x.hidden
pub fn main() -> i32
  reveal(make()) // error`,
  })
})

describe("Behavior across calls", () => {
  check("a tail operation preserves exclusive access until it returns", clock + `
fn refresh(~n: i32): Clock -> void
  let value = Clock::now()
  n = value
pub fn main() -> i32
  var n = 0
  try
    refresh(~n)
  Clock::now(tail):
    tail(42)
  n`, 42)

  check("separate calls can both request the same operation", clock + `
pub fn main() -> i32
  try
    let add = (x: i32) => (y: i32) => x + y
    add(Clock::now())(Clock::now())
  Clock::now(tail):
    tail(21)`, 42)

  check("an open handler can cover one operation and forward its sibling", `
trait Both
  fn first(self) -> i32
  fn second(self) -> i32
fn part(): Both -> i32
  try open
    Both::first() + Both::second()
  Both::first(tail):
    tail(40)
pub fn main() -> i32
  try
    part()
  Both::first(tail):
    tail(0)
  Both::second(tail):
    tail(2)`, 42)

  check("a handler can translate one capability into another", clock + `
trait System
  fn read(self) -> i32
fn local(): System -> i32
  try
    Clock::now()
  Clock::now(tail):
    tail(System::read())
pub fn main() -> i32
  try
    local()
  System::read(tail):
    tail(42)`, 42)

  check("a constrained trait method can override its default", `
trait Price
  fn cost(self) -> i32
    1
obj Item {}
impl Price for Item
  fn cost(self) -> i32
    42
fn get<T: Price>(item: T) -> i32
  item.cost()
pub fn main() -> i32
  get(Item {})`, 42)

  check("two coordinates identify a pair, even in different rows", `
obj Grid { cells: Array<i32> }
type Coord = (i32, i32)
fn valid(p: Coord) -> bool
  p.0 >= 0 and p.0 < 2 and p.1 >= 0 and p.1 < 2
impl Grid
  fn with_pair(~self, a: Coord, b: Coord, edit: fn(~i32, ~i32): () -> void) -> bool
    if not valid(a) or not valid(b):
      return false
    self.cells.with_pair(a.0 * 2 + a.1, b.0 * 2 + b.1, edit)
pub fn main() -> i32
  var grid = Grid { cells: [3, 0, 3, 0] }
  let ok = grid.with_pair((0, 0), (1, 0)) do(~a, ~b):
    a += 1
    b -= 1
  let bad = grid.with_pair((0, 2), (1, 1)) do(~a, ~b):
    a = 9
  if ok and not bad:
    (grid.cells[0] ?? 0) * 10 + (grid.cells[2] ?? 0)
  else:
    -1`, 42)
})

// MARK: Runtime and integration surfaces

describe("Panics", () => {
  panicCase("integer overflow", /overflow/i, `
fn plus_one(n: i32) -> i32
  n + 1
pub fn main() -> i32
  plus_one(2147483647)`)
  panicCase("division by zero", /zero|division/i, `
fn divide(n: i32) -> i32
  42 / n
pub fn main() -> i32
  divide(0)`)
  panicCase("signed division overflow", /overflow|division/i, `
fn divide(n: i32) -> i32
  n / -1
pub fn main() -> i32
  divide(-2147483647 - 1)`)
  panicCase("invalid writes", /bounds|index/i, `
pub fn main() -> i32
  var items = [7]
  items[1] = 8
  0`)
  panicCase("failed assertion", /assert/i, `
pub fn main() -> i32
  assert(false)
  0`)
  for (const action of ["cell.get()", "cell.update() do(~other):\n      other = 2"]) {
    panicCase(`nested Ref access through ${action.split("(")[0]}`, /access|conflict|borrow|update|exclusive/i, `
pub fn main() -> i32
  let cell = Ref(0)
  cell.update() do(~n):
    ${action}
    n += 1
  cell.get()`)
  }
})

describe("Runtime", () => {
  check("an attached task returns a value", `
use std::task
use std::async::types::Cancelled
pub fn main(): task::TaskRuntime -> i32
  let child = task::spawn(() => 42)
  task::yield_now()
  child.await().match
    Ok { value }: value
    Err: -1
    Cancelled: -2`, 42)

  accepts("cancelling, detaching and yielding are explicit task operations", `
use std::task
pub fn main(): task::TaskRuntime -> i32
  let child = task::spawn(() => 1)
  task::cancel(child)
  task::detach(() => 2)
  task::yield_now()
  0`)

  accepts("time is a required capability", `
use std::time
pub fn main(): time::Sleep -> i32
  time::sleep(1i64)
  0`)

  accepts("external adapters have stable versioned IDs", `
@external(id: "example:markdown/renderer@1")
pub fn render_html(source: String) -> String
pub fn main() -> i32
  0`)

  accepts("host IDs distinguish two overloads", `
@effect(id: "example.format")
pub trait Format
  @operation(id: "example.format.int")
  fn show(self, n: i32) -> String
  @operation(id: "example.format.text")
  fn show(self, n: String) -> String
pub fn main(): Format -> i32
  Format::show(7)
  Format::show("seven")
  1`)

  accepts("VX handlers can post messages from a pure view", `
use std::vx::all
union Msg
  Save
  Cancel
fn controls(saving: bool, title: String) -> Html
  <section>
    <h2>{title}</h2>
    <button disabled={saving} on_click={() => messages::post<Msg>(Msg::Save {})}>Save</button>
    <button on_click={() => messages::post<Msg>(Msg::Cancel {})}>Cancel</button>
  </section>
pub fn main() -> i32
  let node = controls(false, "Edit")
  0`)

  reject("the view cannot post during construction", /Post|effect/i, `
use std::vx::all
fn view(n: i32): () -> Html
  messages::post<i32>(n) // error
  <span>{n}</span>
pub fn main() -> i32
  let tree = view(1)
  0`)

  reject("a VX callback must accept the event payload", /PointerEvent/, `
use std::vx::all
union Msg
  Save
fn view() -> Html
  <button on_click={(e: bool) => void}>Save</button> // error
pub fn main() -> i32
  0`)

  accepts("route registration uses a typed request and a trailing block", `
use pkg::web::all
type UserRequest = { params: { id: i32 }, query: { verbose?: bool } }
fn routes(): Routes -> void
  group("/api") do:
    get("/users/:id") do(req: UserRequest):
      json({ id: req.params.id, verbose: req.query.verbose ?? false })
pub fn main() -> i32
  0`)
})

describe("Type spread", () => {
  reject("a scalar has no fields to spread", /spread.*object|structural type/i, `
type Invalid = { ...i32 } // error
pub fn main() -> i32 = 0`)

  reject("a projection has no nominal identity", /Point|nominal/i, `
obj Point { x: i32 }
fn copy(fields: { ...Point }) -> Point
  fields // error
pub fn main() -> i32 = 0`)

  reject("a spread cannot depend on its own unfinished layout", /recursive.*spread/i, `
obj Loop { fields: { ...Loop } } // error
fn use_fields(value: { ...Loop }) -> i32 = 0
pub fn main() -> i32 = 0`)
})

// MARK: Optimizer regression checks
// Success proves this workload finishes. It cannot establish asymptotic cost.
// Runtime input prevents a compiler from precomputing the whole recursion.

it("Optimization / a million tail calls preserve the accumulator", async () => {
  const artifact = await build(`
pub trait Input
  fn depth(self) -> i32
fn count_down(n: i32, sum: i32) -> i32
  if n == 0:
    sum
  else:
    count_down(n - 1, sum + 1)
pub fn main(): Input -> i32
  count_down(Input::depth(), 0)`, true)
  const label = "Input::depth"
  const run = await artifact.program.run({
    entryName: "main", host: { effects: { [label]: { action: "resume", value: 1_000_000 } } },
  })
  expect(run).toEqual({
    success: true, value: 1_000_000, interactions: [{ kind: "effect", label, args: [] }],
  })
}, timeout)

it("Wasm / the executable contains a callable main export", async () => {
  const artifact = await build("pub fn main() -> i32\n  42")
  const module = await WebAssembly.compile(Uint8Array.from(artifact.wasm))
  expect(WebAssembly.Module.exports(module)).toContainEqual({ name: "main", kind: "function" })
  expect(await artifact.program.run({ entryName: "main" })).toMatchObject({ success: true, value: 42 })
}, timeout)

// Optional measurements require an instrumented compiler adapter. No timing
// thresholds. See the implementation notes for exactly what to count.
type Measurement = {
  value: number
  peakLiveFrames: number
  fullTableCopies: number
}
type Instrumented = Adapter & {
  measure(request: { source: string; entryName: "probe"; args: number[]; optimize: true }): Promise<Measurement>
}

async function measure(source: string, ...args: number[]) {
  const adapter = (await (compiler ??= loadAdapter())) as Instrumented
  if (typeof adapter.measure !== "function") throw new Error("Adapter needs measure() for VOYD_MEASURE=1")
  const report = await adapter.measure({ source, entryName: "probe", args, optimize: true })
  for (const n of [report.peakLiveFrames, report.fullTableCopies]) {
    expect(Number.isSafeInteger(n) && n >= 0).toBe(true)
  }
  return report
}

describe.skipIf(process.env.VOYD_MEASURE !== "1")("Implementation budgets", () => {
  it("live frames stay bounded as tail recursion grows", async () => {
    const src = `
fn loop(n: i32, acc: i32) -> i32
  if n == 0:
    acc
  else:
    loop(n - 1, acc + 1)
pub fn probe(n: i32) -> i32
  loop(n, 0)`
    const small = await measure(src, 1024)
    const large = await measure(src, 1_000_000)
    expect(small.value).toBe(1024)
    expect(large.value).toBe(1_000_000)
    expect(small.peakLiveFrames).toBeGreaterThan(0)
    expect(large.peakLiveFrames).toBeGreaterThan(0)
    expect(large.peakLiveFrames).toBeLessThanOrEqual(small.peakLiveFrames + 1)
  }, timeout)

  for (const snapshot of [false, true]) {
    it(`dictionary replacements stay bounded (snapshot=${snapshot})`, async () => {
      const src = `
pub fn probe(n: i32) -> i32
  var d = Dict<i32, i32>()
  for key in 0..128:
    d.set(key, key)
  ${snapshot ? "let saved = d" : "let initial = d[7] ?? -1"}
  for i in 0..n:
    d.set(7, i).set(9, i)
  let prior = ${snapshot ? "saved[7] ?? -1" : "initial"}
  prior + (d[7] ?? -1) + (d[9] ?? -1)`
      for (const n of [128, 8192]) {
        const report = await measure(src, n)
        expect(report.value).toBe(7 + 2 * (n - 1))
        expect(report.fullTableCopies).toBeLessThanOrEqual(snapshot ? 1 : 0)
      }
    }, timeout)
  }
})

// MARK: Small harness. Nothing below here defines Voyd syntax.

type Files = Record<string, string>
type Input = string | Files
type Diagnostic = { code: string; message: string; span?: { file: string; start: number; end: number } }
type Interaction = { kind: "effect"; label: string; args: unknown[] }
type Run =
  | { success: true; value: unknown; interactions: Interaction[] }
  | { success: false; trap: { name: string; message: string }; interactions: Interaction[] }
type Compiled = {
  success: true
  wasm: Uint8Array
  program: {
    run(options: {
      entryName: string
      host?: { effects: Record<string, { action: "resume" | "end"; value?: unknown }> }
    }): Promise<Run>
  }
}
type Adapter = {
  compile(request: { entryPath: string; optimize: boolean }): Promise<
    Compiled | { success: false; diagnostics: Diagnostic[] }
  >
}

// Use the repository's existing adapter interface. An adapter error is always
// a test failure, even in tests that intentionally compile bad code.
async function loadAdapter(): Promise<Adapter> {
  const override = process.env.VOYD_CONFORMANCE_ADAPTER
  const file = resolve(override || "tests/conformance/src/load-compiler-adapter.ts")
  const module = await import(/* @vite-ignore */ pathToFileURL(file).href)
  const factory = override ? module.createConformanceCompilerAdapter : module.loadCompilerAdapter
  if (typeof factory !== "function") throw new Error(`No compiler adapter factory in ${file}`)
  return await factory()
}

function asFiles(input: Input): Files {
  return typeof input === "string" ? { "main.voyd": input } : input
}

// All examples use one-line test headers. Preserve the bodies, including
// indentation. Append a success value so the ordinary export adapter can
// distinguish a completed body from an early exit, panic or missing call.
function exposeTests(text: string) {
  const tests: Array<{ title: string; entry: string; line: number }> = []
  const lines = text.split("\n")
  const output: string[] = []
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const header = /^test "([^"]+)"$/.exec(line)
    if (!header) {
      if (/^\s*test\s/.test(line)) throw new Error(`Unsupported test header on line ${i + 1}`)
      output.push(line)
      continue
    }
    const entry = "example_" + (tests.length + 1)
    tests.push({ title: header[1], entry, line: i + 1 })
    output.push(`pub fn ${entry}(): () -> i32`)
    const body: string[] = []
    while (i + 1 < lines.length && /^(?:  |$)/.test(lines[i + 1])) body.push(lines[++i])
    if (!body.some(row => /\bassert\(/.test(row.split("//")[0]))) {
      throw new Error(`Missing assertion in ${header[1]}`)
    }
    output.push(...body, "  1", "")
  }
  return { tests, program: output.join("\n") }
}

function rootFile(files: Files) {
  const roots = Object.keys(files).filter(file => ["main.voyd", "pkg.voyd"].includes(file))
  if (roots.length !== 1) throw new Error("A fixture needs one root file")
  return roots[0]
}

async function compile(input: Input, optimize = false) {
  const files = asFiles(input)
  const dir = join(temp, String(++serial), "src")
  for (const [name, contents] of Object.entries(files)) {
    if (!/^(?:[\w-]+\/)*[\w-]+\.voyd$/.test(name)) throw new Error(`Bad fixture path: ${name}`)
    const target = join(dir, name)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, contents)
  }
  const adapter = await (compiler ??= loadAdapter())
  const entryPath = join(dir, rootFile(files))
  const result = await adapter.compile({ entryPath, optimize })
  return { result, dir }
}

async function build(input: Input, optimize = false) {
  const { result } = await compile(input, optimize)
  if (!result.success) throw new Error(result.diagnostics.map(d =>
    `${d.span?.file ?? "source"}@${d.span?.start ?? "?"} ${d.code} ${d.message}`
  ).join("\n"))
  return result
}

function check(title: string, input: Input, expected: number) {
  fixtures.push(asFiles(input))
  it(title, async () => {
    const artifact = await build(input)
    expect(await artifact.program.run({ entryName: "main" })).toMatchObject({
      success: true, value: expected, interactions: [],
    })
  }, timeout)
}

function accepts(title: string, input: Input) {
  fixtures.push(asFiles(input))
  it("compile only / " + title, async () => {
    await build(input)
  }, timeout)
}

function targetLine(files: Files) {
  const markers = Object.entries(files).flatMap(([file, text]) =>
    [...text.matchAll(/\/\/ error\b/g)].map(m => ({ file, text, offset: m.index! })))
  if (markers.length !== 1) throw new Error("Expected one // error marker")
  const { file, text, offset } = markers[0]
  const start = text.lastIndexOf("\n", offset) + 1
  return { file, start, end: offset, line: text.slice(start, offset).trim() }
}

function reject(title: string, message: RegExp, input: Input) {
  const files = asFiles(input)
  fixtures.push(files)
  const target = targetLine(files)
  it("reject / " + title, async () => {
    const { result, dir } = await compile(files)
    if (result.success) throw new Error(`Unexpected acceptance: ${target.line}`)
    const matching = result.diagnostics.filter(({ message: detail, span }) => {
      if (!span || !message.test(detail)) return false
      const path = relative(dir, resolve(dir, span.file)).replaceAll("\\", "/")
      return path === target.file && span.start < target.end && (span.end > target.start || span.start === target.start)
    })
    expect(matching, JSON.stringify({ target, diagnostics: result.diagnostics })).not.toHaveLength(0)
  }, timeout)
}

function panicCase(title: string, reason: RegExp, input: string) {
  fixtures.push(asFiles(input))
  for (const optimize of [false, true]) {
    it(`${title} (optimize=${optimize})`, async () => {
      const artifact = await build(input, optimize)
      const run = await artifact.program.run({ entryName: "main" })
      if (run.success) throw new Error("Expected a Voyd panic")
      expect(run.trap.name).toMatch(/panic/i)
      expect(run.trap.message).toMatch(reason)
    }, timeout)
  }
}

describe("Fixture integrity", () => {
  it("every native test has a unique name and an exported counterpart", () => {
    expect(tests.length).toBeGreaterThan(0)
    expect(new Set(tests.map(t => t.title)).size).toBe(tests.length)
    expect(tests.length).toBe(selected.match(/^test /gm)?.length)
    expect(program.match(/^pub fn example_\d+/gm)).toHaveLength(tests.length)
    expect(program).not.toMatch(/^test /m)
  })
  it("all fixture paths are local and have a single root", () => {
    expect(fixtures.length).toBeGreaterThan(0)
    for (const files of fixtures) {
      rootFile(files)
      for (const [name, contents] of Object.entries(files)) {
        expect(name).toMatch(/^(?:[\w-]+\/)*[\w-]+\.voyd$/)
        expect(contents.trim().length).toBeGreaterThan(0)
      }
    }
  })
  it("generated functions preserve the native body and return a success value", () => {
    const original = 'test "small"\n  let n = 42\n  assert(n == 42)'
    const exposed = exposeTests(original)
    expect(exposed.tests).toEqual([{ title: "small", line: 1, entry: "example_1" }])
    expect(exposed.program.trim()).toBe(
      "pub fn example_1(): () -> i32\n  let n = 42\n  assert(n == 42)\n  1",
    )
  })
  it("an empty example cannot silently pass", () => {
    expect(() => exposeTests('test "empty"\n  void')).toThrow(/assertion/)
  })
})

