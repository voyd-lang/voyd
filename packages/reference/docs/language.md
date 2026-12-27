# Voyd language reference

Voyd is a statically typed language for WebAssembly. Ordinary data has value semantics. A function can take a value, ask for permission to change it, or ask its caller to supply an operation such as reading a clock.

Read in order or jump to a topic below. Examples are fragments unless marked as complete programs. They reuse nearby declarations. Think of the first few examples as the body of a [function](#functions). A line marked `// error` shows a compile-time error.

| Topic | Start here |
| --- | --- |
| Reading code | [Basics](#basics) · [Control flow](#control-flow) |
| Modeling data | [Types and values](#types-and-values) · [Unions and patterns](#unions-and-patterns) · [Narrowing](#narrowing-with-if) · [Optionals and errors](#optionals-and-errors) |
| Calling code | [Functions](#functions) · [Labels](#argument-labels) · [Defaults](#default-arguments) · [Closures](#closures) · [Methods](#methods) · [UFCS](#uniform-function-call-syntax) · [Overloading](#overloading) |
| Managing state | [Mutation and sharing](#mutation-and-sharing) · [Mutable parameters](#mutable-parameters) · [Chaining](#chaining) · [Shared storage](#shared-storage) |
| Organizing code | [Modules and visibility](#modules-and-visibility) · [Traits](#traits) · [Generic implementations](#generic-implementations) · [Trait objects](#trait-objects) · [Equality and hashing](#equality-and-hashing) |
| Supplying behavior | [Effects](#effects) · [Operation imports](#importing-operations) · [Effect inference](#effect-inference) · [Handlers](#handlers) · [Cleanup](#cleanup-with-finally) · [Suspension](#suspension) |
| Working with collections | [Collections](#collections) · [Updating two elements](#updating-two-elements) · [Iteration](#iteration) |
| Running a program | [Runtime and tests](#runtime-and-tests) · [Standard library](#standard-library) · [Data and host interop](#data-and-host-interop) · [Web routes](#web-routes) · [HTML and VX](#html-and-vx) |

## Basics

### Binding a value

Write `let` to give a value a name. That name keeps its value for the rest of its scope. Voyd infers its type from the expression on the right. A line comment starts with `//`.

```voyd
let width = 6
let height = 7
let area = width * height    // 42
```

To state a type explicitly, put it after the name and a colon. Here `i32` means a signed 32-bit integer. Use `var` when you want to change a local value. An assignment must keep its type.

```voyd
var remaining: i32 = 10
remaining = remaining - 3    // 7
```

This choice also affects the fields of a value. See [Structural data](#structural-data) for fields and [Mutation and sharing](#mutation-and-sharing) for write access.

### Blocks and expressions

An expression produces a value. A block groups lines by indentation and takes its value from the last expression. Indent each level by two spaces. Return to the previous indentation to end a block.

```voyd
let total =
  let subtotal = 20
  let shipping = 3
  subtotal + shipping

// total is 23. subtotal and shipping are local to the block.
```

A trailing operator continues an expression on the next line. For example, you can break the last line above after `+` and indent `shipping` on the following line. Parentheses group expressions, as in `(2 + 3) * 4`.

Source files end in `.voyd`. Write Markdown in `///` comments immediately above a declaration, member or parameter. A blank line breaks the attachment. Use `//!` for the enclosing file or [inline module](#paths-and-imports).

### Scalar types

| Type | Example | Meaning |
| --- | --- | --- |
| `i32`, `i64` | `42`, `42i64` | Signed 32-bit and 64-bit integers |
| `u32`, `u64` | `0xffff_ffffu32`, `42u64` | Unsigned 32-bit and 64-bit integers |
| `f32`, `f64` | `1.5f32`, `1.5` | 32-bit and 64-bit floating-point numbers |
| `bool` | `true`, `false` | A truth value |
| `String` | `"Ada"` | UTF-8 text |

### Numeric literals

Integer literals default to `i32` and floating-point literals to `f64`. A suffix selects a type explicitly. An expected type can also select a type for a literal that fits, as in `let n: i64 = 42`. Converting a number that already has a type requires an explicit conversion.

Integer division truncates toward zero. For example, `7 / 3` is `2` and the remainder `7 % 3` is `1`. Integer overflow and integer division by zero cause a [panic](#panics) in both debug and release builds. This includes dividing the most negative signed integer by `-1`. For intentional wraparound, `wrapping_add`, `wrapping_sub` and `wrapping_mul` keep the low 32 or 64 bits.

Unsigned integers range from zero through 4,294,967,295 for `u32` and 18,446,744,073,709,551,615 for `u64`. A decimal, hexadecimal or binary literal outside its type's range is a compile error. Arithmetic and comparisons require operands of the same type. Unsigned comparison, division and remainder use the nonnegative magnitude. Subtracting below zero panics. Unsigned integers have no unary minus.

Use `to_i32`, `to_i64`, `to_u32` or `to_u64` to convert a value. These operations panic if the result is out of range. For floating-point inputs, they truncate toward zero first and reject infinities and NaN. `to_f32` and `to_f64` round to the nearest representable value with ties to even. Use `bits_u32`, `bits_i32`, `bits_u64` or `bits_i64` to preserve the bits when switching signedness at the same width. For example, `bits_u32(-1)` is `4294967295u32`.

All four integer types support `bit_and`, `bit_or`, `bit_xor` and `bit_not`. The second argument to `shift_left`, `shift_right_logical` and `shift_right_arithmetic` is an `i32` distance modulo the word width. Shifting by the width leaves the value unchanged. A distance of `-1` shifts by 31 or 63. Left and logical right shifts fill with zeros. Arithmetic right shift copies the top bit, including for unsigned values. Shifted-out bits are discarded. `count_ones`, `leading_zeros` and `trailing_zeros` return an `i32`. For an all-zero word both zero counts return its width.

### Strings

Inside double quotes, `${...}` inserts the value of an expression. Escape the dollar sign to keep the text literally.

```voyd
let name = "Ada"
let greeting = "Hello, ${name}"       // Hello, Ada
let template = "Hello, \${name}"      // Hello, ${name}
```

A `StringSlice` describes a stable span of text and keeps its source alive. `to_string()` returns a string view of the same bytes. Use `to_owned()` to keep just the selected text. Both strings and slices support `find`, `contains`, `starts_with`, `ends_with` and `split`. `find` reports UTF-8 byte offsets relative to the receiver. Rune positions count Unicode scalars. Use `Bytes` for binary data.

## Control flow

### Conditions and clauses

A **clause** pairs a head, such as a test, with a body. Write a colon after the head and put the body on the same line or in an indented block. An `if` tests a `bool` expression. Compare values with `==` and `!=` for equality and inequality, or with `<`, `<=`, `>` and `>=` for order.

```voyd
let n = -7
let magnitude =
  if n < 0:
    -n
  else:
    n
```

Here `magnitude` is `7`. The short form is `if n < 0 then: -n else: n`. Combine conditions with `and`, `or` and `not`. Both `and` and `or` skip the right operand when the left operand determines the answer.

The [`is` test](#narrowing-with-if) can also tell Voyd which kind of value you have inside a branch.

For several conditions, put `if` on its own line and align the clauses beneath it. Tests run in order and only the first matching body runs.

```voyd
let sign =
  if
    n < 0: -1
    n > 0: 1
    else: 0
```

When you use the result, the branches must have compatible types and a final `else` must supply a fallback. When you discard the result, branches can produce different types and `else` is optional.

### Loops

A `for` loop visits each value in a sequence. Here `0..5` counts from zero through four. A `while` loop tests its condition before each iteration. Use `break` to leave the loop and `continue` to skip the rest of the current iteration.

```voyd
var total = 0
for n in 0..5:
  if n == 3:
    break
  total = total + n

// total is 3 after adding 0, 1 and 2.
while total < 10:
  total = total + 1
```

### Ranges

Both `0..5` and `0..<5` exclude 5. Write `0..=5` to include it. For integer iteration, `5..2` and `3..3` are empty. The loop evaluates its source once. Range bounds run once from left to right. An inclusive range ending at the largest integer of its type stops after yielding that integer.

For an ordinary collection, the loop visits a snapshot taken at entry. [Iteration](#iteration) shows what happens if you append elements during a loop and how to define a sequence.

## Types and values

### Tuples

A tuple groups a fixed number of values, each with its own type. Positions start at zero. Use a dot to select a position or a pattern on the left of `=` to name the parts.

```voyd
let user: (i32, String) = (7, "Ada")
let id = user.0
let (number, name) = user
```

### Array literals

An array holds a sequence of values with a common element type. Write the elements inside brackets, as in `[10, 20, 30]`. Its type is `Array<i32>`. The angle brackets supply a **type argument**, here the type of each element. [Collections](#collections) covers lookup, slicing and updates.

### Structural data

Use braces to group named fields. Use a dot to read a field or use braces on the left of `=` to bind several fields. Spread a value with `...` to include its fields in a new value.

```voyd
let coordinates = { x: 3, y: 4 }
let marker = { ...coordinates, name: "A" }
let height = marker.y              // 4
let { x, y } = coordinates
let copy = { x, y }               // shorthand for { x: x, y: y }
```

A **structural type** describes the fields a value must provide. A `type` declaration gives an existing type a name. Combine requirements with `&` when you need both.

```voyd
type XY = { x: i32, y: i32 }
type Named = { name: String }
type Landmark = XY & Named

let place: Landmark = marker
let location: XY = place
```

The assignment to `location` works because `place` has both required fields. Code using `location` can rely on `x` and `y`. Its declared type gives no access to `name`. Only visible fields count toward a structural requirement.

### Nominal objects

`obj` is short for **object**. It declares a nominal type, so its name is part of its identity. Put the type name before braces to construct a value of that type.

```voyd
obj Point {
  x: i32,
  y: i32
}

let point = Point { x: 3, y: 4 }
let position: XY = point
let other: Point = coordinates    // error, a structural value has no Point identity
```

A `Point` satisfies `XY` wherever its fields are [visible](#visibility-and-exports). A second object declaration with the same fields defines a distinct type. An alias such as `type Pixel = Point` still denotes `Point`. Objects have no base class or universal `Object` supertype. Embed a value in a field to reuse its data. [Traits](#traits) let types share behavior.

### Generic types

A **type parameter** stands for a type chosen when you use the declaration. Declare it in angle brackets after the name. The same parameter denotes the same type throughout that use.

```voyd
obj Parcel<T> { value: T }
type Pair<T> = (T, T)

let parcel = Parcel<i32> { value: 7 }
let pair: Pair<String> = ("left", "right")
```

Here `parcel.value` holds an integer and both positions of `Pair<String>` hold strings. A declaration can have several type parameters, separated by commas.

Ranges are generic too. Voyd infers the type of the bounds. For example, `2i64..10i64` has type `Range<i64>` and `0.5..1.5` has type `Range<f64>`.

## Unions and patterns

### Combining existing objects

A union lets a value be any one of several nominal objects. Join their types with `|`. Each object can also be used on its own.

```voyd
obj Cat { name: String, lives: i32 }
obj Dog { name: String, breed: String }

type Pet = Cat | Dog

let milo = Cat { name: "Milo", lives: 9 }
let pet: Pet = milo
```

`pet` still holds the same kind of value, a `Cat`. Assigning it to `Pet` adds no wrapper. Even if two alternatives have identical fields, their declared names distinguish them.

### Narrowing with if

Use `is` to ask which alternative you have. When the test succeeds, Voyd knows the more specific type of that value inside the branch. This is called **type narrowing**.

```voyd
let summary =
  if pet is Cat:
    "${pet.name} has ${pet.lives} lives"
  else:
    "Another pet"
```

Here `pet.lives` is valid because the test established that `pet` is a `Cat`. Outside the branch, `pet` still has the declared type `Pet`. Use [pattern matching](#matching-a-value) to cover all alternatives at once.

### Declaring new variants together

When the objects belong together, `union` declares each member as a nominal object and names their union in one place. Use `::` to qualify a member by the union's name.

```voyd
union Shape
  Circle { radius: f64 }
  Square { side: f64 }
  Empty

let square: Shape::Square = Shape::Square { side: 3.0 }
let tile: Shape = square
let blank = Shape::Empty {}
```

`Shape::Square` is an object type in its own right. `Shape` means `Shape::Circle | Shape::Square | Shape::Empty`. A variant with no fields takes empty braces when constructed.

### Widening a union

Reuse those objects to describe a smaller set of possibilities.

```voyd
type Solid = Shape::Circle | Shape::Square

let solid: Solid = square
let shape: Shape = solid
```

Every `Solid` is a `Shape`, so the second assignment is safe. This is **widening**. Voyd can also infer `Solid` from a choice between a circle and a square.

### Carrying structural data

A union's direct alternatives must be nominal. To carry a structural value, give it a field in a named variant.

```voyd
union Location
  Known { coordinates: XY }
  Unknown

let here = Location::Known { coordinates: { x: 3, y: 4 } }
```

### Recursive unions

A generic union can refer to itself. Each nonempty list contains an element and a list of the same element type.

```voyd
union List<T>
  Cons { head: T, tail: List<T> }
  Empty
```

### Matching a value

Write `match x` or `x.match` to choose a clause based on the value of `x`. Both forms evaluate the value once, then run the first matching clause. The header takes neither parentheses nor a colon. Each pattern takes a colon. A field name in braces binds that part of the value inside the clause.

```voyd
let area =
  match tile
    Circle { radius }: 3.14159 * radius * radius
    Square { side }: side * side
    Empty: 0.0

let label =
  tile.match
    Circle: "circle"
    Square: "square"
    Empty: "empty"
```

For this tile, `area` is `9.0` and `label` is `"square"`. Every match must cover all possibilities. Use `else` to cover the remainder.

| Pattern or test | What it gives you |
| --- | --- |
| `Square { side: length }` | A local name `length` for the side |
| `Circle as c` | The entire circle bound to `c` |
| `(Square { side }, Empty)` | Nested patterns on a pair of shapes |

### Matching generic variants

When the union is in scope, the matched type can identify its visible variants. Importing the union also enables this contextual lookup. Generic arguments can be inferred when only one specialization fits. If two alternatives have the same generic name, supply the distinguishing type argument.

```voyd
type Reading = Parcel<i32> | Parcel<String>
let reading: Reading = Parcel<i32> { value: 7 }
let text =
  match reading
    Parcel<i32> { value }: "${value}"
    Parcel<String> { value }: value
```

## Optionals and errors

### Absence and recoverable failure

Two standard unions capture common outcomes. The following aliases show their definitions. `Some` and `Ok` carry a field named `value`. `Err` carries `error`. `None` has no fields.

```voyd
type Optional<T> = Some<T> | None
type Result<T, E> = Ok<T> | Err<E>
```

Use `Optional` when a value might be absent and `Result` when the caller needs a reason for failure. You can match either union like any other. Here the expected type lets Voyd infer `String` in `Some { value: "Ada" }`.

```voyd
let name: Optional<String> = Some { value: "Ada" }
let greeting =
  name.match
    Some { value }: "Hello, ${value}"
    None: "Hello"
```

### Optional fields

Put `?` after a field name to let callers omit it. Reading the field produces an optional.

```voyd
obj Profile { nickname?: String }

let anonymous = Profile {}
let nickname = anonymous.nickname    // None
```

### Providing a fallback

Use `??` to supply a value when the optional is empty. The right operand runs only for `None`.

```voyd
let shown = nickname ?? "guest"
```

### Optional chaining

Use `?.` to access a member through an optional.

```voyd
let profile: Optional<Profile> = Some { value: Profile {} }
let display = profile?.nickname ?? "guest"
```

Here the profile exists but its nickname is absent, so `display` is `"guest"`. An absent profile gives the same result.

`?.` evaluates the receiver once. On `None` it skips the access, including any arguments to a member function. On `Some` it wraps the result once if needed. An already optional result stays at one level.

Postfix `?` can return early from a [function or closure](#propagating-absence-and-errors). It needs a compatible return type.

### Panics

A panic ends the current computation when an assumption fails, for example on integer overflow, a failed assertion or an invalid array write. Unwinding releases active write access. Earlier writes stand. Execution cannot resume at the failed instruction.

Recovery is limited to [task and host boundaries](#tasks). A panic can occur in any function and never appears in the list of operations a caller must supply. Use `Result` for failures the immediate caller should handle.

## Functions

### Declarations and calls

Declare a function with `fn`. List the inputs, called parameters, in parentheses. Write the result type after `->`. Indent the body directly beneath the signature. Its last expression supplies the result.

To call a function, follow its name with the values to pass in, called arguments. Ordinary calls always have parentheses, even when the argument list is empty. This example reuses [`XY` and `Point`](#structural-data).

```voyd
fn squared_length(p: XY) -> i32
  p.x * p.x + p.y * p.y

squared_length(point)     // 25
squared_length(marker)    // 25
```

Both calls work because the parameter asks only for the two coordinates.

Later examples add two more pieces to a signature. A `~` before a parameter grants [write access](#mutable-parameters). A colon after the parameter list introduces [effects](#effects).

### Inferring the result type

Omit the result type when the body makes it clear. The multiplication below produces an `i32`, so the result type is `i32`.

```voyd
fn square(n: i32)
  n * n

let area: i32 = square(5)
```

### Single expression bodies

For a short function, `=` puts the body on the same line. The expression still supplies the result.

```voyd
fn double(n: i32) = n * 2
```

### Returning early

Use `return` to finish a function before reaching its last expression.

```voyd
fn nonnegative_square(n: i32) -> i32
  if n < 0:
    return 0
  square(n)
```

### Functions without a result

Use `void` when there is no useful value to return. You can write `void` as an expression where there is nothing to do.

```voyd
fn ignore(n: i32) -> void
  void
```

Inside a loop, `break` can also occupy a position that expects `void`.

### Recursion

A function can call itself. Each call has its own parameters and local bindings. Here recursion ends when `n` is less than two.

```voyd
fn fib(n: i32) -> i32
  if n < 2:
    n
  else:
    fib(n - 1) + fib(n - 2)

fib(10)    // 55
```

### Argument labels

Ordinary arguments bind by position. To ask callers to supply a label, put the parameters in braces. Each label may appear once. An all-labeled call accepts labels in any order.

```voyd
fn area({ width: i32, height: i32 }) -> i32
  width * height

area(width: 3, height: 4)    // 12
area(height: 4, width: 3)    // 12
```

### Passing fields together

A structural value can supply a group of ordinary labeled arguments. The field names provide the labels. Extra fields are fine.

```voyd
let dimensions = { width: 3, height: 4, color: "red" }
area(dimensions)    // 12
```

The function receives the values of `width` and `height`. To let it change one of the original fields, use a [mutable argument](#labeled-mutable-arguments).

### Renaming a parameter

Write the external label before the name used inside the function.

```voyd
fn distance({ from start: i32, to end: i32 }) -> i32
  end - start

distance(from: 4, to: 9)    // 5
```

### Optional parameters

Put `?` after the parameter name when the body needs to know whether the caller supplied it. Inside the function, `name` has type `Optional<String>`.

```voyd
fn greet(name?: String) -> String
  let who = name ?? "guest"
  "Hello, ${who}"

greet()         // "Hello, guest"
greet("Ada")    // "Hello, Ada"
```

A labeled parameter can also be optional.

```voyd
fn heading({ title?: String }) -> String
  title ?? "Untitled"

heading()                    // "Untitled"
heading(title: "Welcome")    // "Welcome"
```

### Default arguments

Use `=` on a parameter when the body should always receive a value. Here `factor` is an `i32` in both calls.

```voyd
fn scale(n: i32, factor: i32 = 2) -> i32
  n * factor

scale(3)       // 6
scale(3, 4)    // 12
```

A labeled parameter can have a default too. A default can read earlier parameters.

```voyd
fn padded(width: i32, { margin: i32 = width / 10 }) -> i32
  width + 2 * margin

padded(100)               // 120
padded(100, margin: 5)    // 110
```

Choose either `?` or a default for each parameter. A default may perform [effects](#effects). It cannot refer to later parameters or write through a [mutable parameter](#mutable-parameters) while preparing the call. Mutable parameters require caller storage and cannot have defaults.

### Evaluation order

1. For a [method call](#methods), evaluate the value on the left of the dot, called the receiver, once.
2. Evaluate supplied arguments in the order written, even when labels rearrange them.
3. Evaluate only the omitted defaults, once each, in parameter order.
4. Begin any temporary write access and enter the body.

See [effects in default arguments](#effects-in-default-arguments) for a default that reads a clock only when needed.

### Generic functions

Declare type parameters after the function name. A constraint after `:` states what each type must provide. The body can use those guarantees while preserving the caller's precise type.

```voyd
fn rightmost<T: XY>(a: T, b: T) -> T
  if a.x > b.x then: a else: b

let a = Point { x: 1, y: 4 }
let b = Point { x: 3, y: 2 }
let chosen = rightmost(a, b)           // Point { x: 3, y: 2 }
let same = rightmost<Point>(a, b)
```

The first call infers `T` as `Point`. The second supplies it explicitly. Taking two `XY` values and returning `XY` would lose the guarantee that the result is a `Point`.

### Function values

A function type describes the accepted arguments and the result. A named function can be used as a value when the compiler can identify a single signature. A function passed to another function is often called a **callback**.

```voyd
type Transform = fn(i32) -> i32

fn twice(n: i32, transform: Transform) -> i32
  transform(transform(n))

let operation: Transform = square
twice(2, operation)    // 16
```

A callback type can include optional parameters.

```voyd
fn use_default(work: fn(limit?: i32) -> i32) -> i32
  work()
```

Here the caller can invoke `work` with no argument. [Effect inference](#effect-inference) explains the meaning of an omitted effect annotation in a callback type.

### Closures

A lambda is an unnamed function. Write its parameters before `=>` and its body after it. A lambda can keep values from the surrounding scope, forming a closure.

```voyd
let step = 3
let advance = (n: i32) => n + step
twice(1, advance)              // 7
twice(1, (n) => n + 3)         // 7
```

In the second call the expected function type supplies the parameter type. Closures capture ordinary values when created. [Shared storage](#shared-storage) shows how to keep a changing value across calls.

### Lambda signatures

Put an explicit result type before `=>`. A callback can ignore trailing parameters when the expected type supplies the full signature.

```voyd
let increment = (n: i32) -> i32 => n + 1
let first: fn(i32, String) -> i32 = (id) => id
let constant: fn(i32, String) -> i32 = () => 0
let second: fn(i32, String) -> String = (_id, name) => name
```

### Applying a lambda after a dot

A lambda after a dot receives the value on its left.

```voyd
let three = 2.(x: i32) => x + 1
```

### Trailing callbacks

A `do` block supplies the final callback. Keep the ordinary arguments in parentheses. With no callback parameters, write `do:`.

```voyd
let result = twice(1) do(n):
  n + 3
// result is 7
```

### Labeled callbacks

For several labeled callbacks, place their clauses beneath the call. Each head names a callback and lists its parameters. The receiving function decides which callbacks run.

```voyd
fn choose(flag: bool, { yes: fn() -> i32, no: fn() -> i32 }) -> i32
  if flag:
    yes()
  else:
    no()

choose(true)
  yes(): 1
  no(): 0
```

This call evaluates to `1`. The `no` body never runs.

### Returning a function

A function can return a closure. Each argument list calls one function. Here the first call captures `a` and the second supplies `b`.

```voyd
let add = (a: i32) => (b: i32) => a + b
let plus_one = add(1)
plus_one(2)    // 3
add(1)(2)      // 3
```

The first call finishes before Voyd evaluates the arguments to the second.

### Propagating absence and errors

Use postfix `?` when a failed operation should end the innermost function or closure. On `Some` or `Ok`, the expression produces the contained value. On `None` or `Err`, the enclosing function or closure immediately returns that outcome.

```voyd
fn nickname(profile: Optional<Profile>) -> Optional<String>
  let found = profile?
  found.nickname
```

The same rule lets a function combine several fallible steps. Suppose `read_config` returns `Result<String, FileError>` and `parse_port` returns `Result<i32, ParseError>`, with both errors defined as nominal types.

```voyd
type ConfigError = FileError | ParseError

fn read_port(path: String) -> Result<i32, ConfigError>
  let text = read_config(path)?
  let port = parse_port(text)?
  Ok { value: port }
```

A file error skips parsing. Either error can widen to `ConfigError`. Propagation requires a compatible result in the same family. There is no implicit error conversion. To turn absence into an error, match the optional and choose an error explicitly. Any effects needed to read the file still apply.

### Methods

A **method** is a function associated with a type. Put it in an `impl` block. Its first parameter, `self`, receives the value to the left of the dot. A method inherits the type's [visibility](#visibility-and-exports). Use `priv fn` to keep a helper inside the module. A function declared outside such a block is a free function.

```voyd
obj Counter { value: i32 }

impl Counter
  fn read(self) -> i32
    self.value

let clicks = Counter { value: 3 }
clicks.read()     // 3
```

### Uniform function call syntax

A visible free function can take its first positional argument from the left of a dot. This is **uniform function call syntax** (UFCS).

```voyd
fn doubled(counter: Counter) -> i32
  counter.read() * 2

doubled(clicks)      // 6
clicks.doubled()     // 6
```

The function has the same permissions in either spelling. Importing a free function gives it no new access to private fields.

### Static methods

A **static method** has no `self` and belongs to the type. Call a static method through `::`.

```voyd
impl Point
  fn origin() -> Point
    Point { x: 0, y: 0 }

let center = Point::origin()
```

### Constructors

A static method named `init` defines a constructor that you can call through the type's name.

```voyd
impl Point
  fn init(n: i32) -> Point
    Point { x: n, y: n }

let diagonal = Point(4)
type Pixel = Point
let build: fn(i32) -> Pixel = Pixel::init
let another = build(4)
```

Braces always initialize fields directly where visibility permits. With no declared `init`, the labeled call `Point(x: 3, y: 4)` also works. Once an `init` exists, parenthesized construction selects among the declared constructors. An alias retains the underlying type's constructors and static members.

### Generic methods

A generic implementation and an individual method can each introduce type parameters. Here `T` belongs to the parcel and `U` describes what the callback produces.

```voyd
impl<T> Parcel<T>
  fn of(value: T) -> Parcel<T>
    Parcel<T> { value }

  fn map<U>(self, transform: fn(T) -> U) -> Parcel<U>
    Parcel<U> { value: transform(self.value) }

type IntParcel = Parcel<i32>
let answer = IntParcel::of(21).map((n) => n * 2)
// answer.value is 42
```

### Overloading

An overload is another function with the same name and a distinguishable argument list. Argument types, labels and arity can distinguish calls.

```voyd
fn size(n: i32) -> i32
  n

fn size({ width: i32, height: i32 }) -> i32
  width * height

size(4)                        // 4
size(height: 3, width: 4)      // 12
```

### Operator methods

Quote an operator name in its declaration. Operand count distinguishes prefix negation from subtraction.

```voyd
impl Point
  fn '-'(self) -> Point
    Point { x: -self.x, y: -self.y }

  fn '-'(self, other: Point) -> Point
    Point { x: self.x - other.x, y: self.y - other.y }

let p = Point { x: 3, y: 4 }
let reflected = -p         // Point { x: -3, y: -4 }
let zero = p - p           // Point { x: 0, y: 0 }
```

Quoted names also work in ordinary calls. For example, a function named `'..'` can be called as `'..'()`, and `'is'` can name a function independently of the `is` test.

### Resolving a call

A [trait](#traits) is a named set of operations a type can implement. It adds a second source of methods to the ones declared directly on a type.

For `value.f(args)`, search in order. Use the first group with an applicable argument list.

1. Methods defined directly on the type.
2. Methods provided by its traits.
3. Visible free functions through UFCS.

Public methods declared with a nominal type travel with the type. An `impl` in another module can extend that type. To use those extensions, import their module, an item it defines or its `all` namespace. Standard library methods are available on the corresponding built-in types. Lookup uses the module where the call is written, including inside a generic body. Adding a specialized `iter` to an application can affect that application's loops while leaving loops inside its dependencies unchanged.

Selecting a trait explicitly or calling through a declared bound keeps the selected requirement when specializing a generic function. Implementations of `Eq` and `Hash` determine the same key behavior throughout the program.

The receiver and arguments must fit the parameter types, labels and arity, accounting for defaults. A method with the right name can still leave room for a free function.

```voyd
impl Counter
  fn pick(self, n: i32) -> i32
    self.value + n

fn pick(counter: Counter, enabled: bool) -> i32
  if enabled then: counter.value else: 0

let c = Counter { value: 20 }
c.pick(2)        // 22, the method
c.pick(true)     // 20, the free function
```

For a direct call such as `pick(c, true)`, start with the visible functions of that name. To select a particular trait, use [qualified dispatch](#choosing-a-receiver).

### Selecting an overload

Within the chosen group, prefer a more specific argument match. An exact concrete type wins over an unconstrained type parameter. Inside a generic function, a known `Array<T>` argument matches an `Array<T>` parameter more closely than a conversion to `Sequence<T>`. A unique implementation of `Sequence<T>` can also supply the type of an element to a callback.

```voyd
fn kind<T>(item: T) -> String
  "other"

fn kind(item: i32) -> String
  "integer"

kind(7)         // "integer"
kind("seven")   // "other"
```

The candidate must accept the whole argument list in one call. A remaining tie is an error. Import order, expected result, effects and mutability cannot break it. Declarations cannot differ solely by result type, effects or mutability.

A structural argument with both `url` and `timeout` fits both `{ url: String }` and `{ url: String, timeout: i32 }`. A single function with a default timeout often expresses the intent more clearly.

### Checking the selected call

An expected result type can fill in missing generic arguments after selection.

```voyd
let items: Array<String> = Array()
```

Here the annotation tells the array constructor to use `String`. The compiler also checks [write permission](#mutable-parameters) and [effects](#effects) on the selected call. A failed check ends the search. For example, a matching method that needs write access wins even on an immutable binding, where the call fails.

## Mutation and sharing

### What a copy means

When you assign an ordinary value, you get an independent value. The same rule applies when passing an ordinary argument, returning a value, storing it in a field or capturing it in a closure.

```voyd
let original = Counter { value: 1 }
var current = original
let saved = () => current.value
current.value = 8

original.value    // 1
saved()           // 1
current.value     // 8
```

The closure captured the value of `current` when it was created. Reading the saved value again never repeats the expression that produced it. The compiler can share physical storage until a write requires the values to diverge. The observable results must stay the same.

| Where the value comes from | Read fields | Write fields | Replace the whole value |
| --- | --- | --- | --- |
| `let`, ordinary parameter or `self` | Yes | No | No |
| `var` | Yes | Yes | Yes |
| `~` parameter or `~self` | Yes | Yes, for the caller | Yes, for the caller |

Field visibility still applies. Use `var` for a writable local. A compound assignment such as `count += 1` reads the current value, adds one and writes it back. Likewise, `count -= 1` subtracts one. Tuple assignment evaluates the entire right side before writing either destination, so `(a, b) = (b, a)` swaps two writable values.

### Mutable parameters

A parameter `~x: T` gives the function exclusive access to the caller's storage for the duration of the call. Pass that storage with `~x`. A method spells a mutable receiver `~self`. Dot syntax supplies the receiver's `~` implicitly, including for UFCS.

```voyd
fn transfer(~source: Counter, ~target: Counter, amount: i32) -> void
  source.value -= amount
  target.value += amount

var a = Counter { value: 10 }
var b = Counter { value: 0 }

transfer(~a, ~b, 2)
a.transfer(~b, 2)            // a.value is 6 and b.value is 4
a.transfer(~a, 2)            // error, the writes overlap
```

The receiver is the only argument with an implicit marker. Like any other writable argument, it must come from writable storage. Inside a method taking `~self` and `~target`, forward both permissions with `transfer(~self, ~target, amount)`. You can forward the access during the call. You cannot store it, capture it in a closure or return it.

### Labeled mutable arguments

The label tells the function which parameter to fill. The `~` tells it exactly where to write.

```voyd
fn increment({ ~value: i32 }) -> void
  value += 1

var stats = { value: 3 }
increment(value: ~stats.value)
// stats.value is now 4
```

Compare that call with an ordinary labeled parameter.

```voyd
fn next({ value: i32 }) -> i32
  value + 1

let result = next(stats)    // result is 5, stats.value is still 4
```

`next(stats)` reads the field to fill the parameter. `increment(value: ~stats.value)` lends the field itself. Passing `stats` alone supplies its fields as values, so `increment(stats)` would leave the compiler without permission to change them.

### Exclusive access

Mutable access begins after [argument and default evaluation](#evaluation-order). This permits an argument to read the current receiver before the method changes it. During the call there must be no independent access to the same storage, including through a callback or handler.

Separate fields can be updated independently. After a mutable call returns, the caller can read or change the storage again. An assignment must preserve changes to sibling fields made while computing its right side.

```voyd
fn compute(~right: i32) -> i32
  right = 7
  9

var pair = { left: 0, right: 0 }
pair.left = compute(~pair.right)
// pair is { left: 9, right: 7 }
```

If only a collection can tell whether two indices are distinct, use its [`with_pair` method](#updating-two-elements).

### Matching writable storage

A mutable parameter requires the exact storage type after expanding aliases. To see why, compare these functions.

```voyd
fn replace(~p: XY) -> void
  p = { x: 0, y: 0 }

fn reset<T: XY>(~p: T) -> void
  p.x = 0
  p.y = 0

var pin = { x: 3, y: 4, name: "A" }
reset(~pin)           // keeps name
replace(~pin)         // error, replacement could discard name
```

An ordinary `XY` parameter can read `pin`. A `~XY` parameter could replace it with something that has no `name`. The generic version keeps the original type `T`. Each field write must still be valid for its actual field type. Permission to read a field as a wider type gives no permission to store every value of that wider type.

The same rule excludes passing a single variant as a writable union or a concrete object as a writable [trait object](#trait-objects).

### Chaining

A method taking `~self` can declare `-> ~self` to let the next call continue with the same receiver. Its body finishes like a `void` method. It cannot redirect the chain to another value or produce a mutable reference you can keep.

```voyd
impl Counter
  fn add(~self, n: i32) -> ~self
    self.value += n

var counter = Counter { value: 1 }
counter.add(2).add(3)          // counter.value is 6
counter.add(counter.value)     // reads 6 before the write, then stores 12
```

A free function taking `~x` keeps its declared result even through UFCS. Only a method taking `~self` can promise this chaining behavior.

A dictionary, `Dict<K, V>`, associates keys of type `K` with values of type `V`. Its `set` method inserts or replaces an entry. A chain can build a fresh temporary or update existing storage.

```voyd
let scores = Dict<String, i32>().set("Ada", 3).set("Lin", 4)

var updated = scores
updated.set("Ada", 5).set("Sam", 1)
let snapshot = updated
updated.set("Ada", 8)
```

Ada's score is now 3 in `scores`, 5 in `snapshot` and 8 in `updated`. Chaining itself requires no intermediate dictionary copy. Preserving an earlier value that is still in use may require a copy on a later write.

### Capturing a changing local

A closure remembers the value it captured, even when the local is writable.

```voyd
var count = 1
let read = () => count
count = 2
read()    // 1
```

### Shared storage

Use `Ref<T>` when multiple holders should observe the same changes. Copying a `Ref` preserves the identity of its storage. Its binding can be a `let`. Call `get()` to read a value and `update()` to give a callback temporary access to the contents.

```voyd
let count = Ref(0)
let read = () => count.get()
let other = count

other.update() do(~value):
  value += 1

read()    // 1
```

### Conflicting updates

A `Ref` stays on one thread. During an update, a second read or write through another handle to the same storage conflicts. An ordinary `get()` or `update()` panics on conflict. Use `try_update()` when the caller can handle the conflict.

```voyd
let cell = Ref(1)
let other = cell

cell.update() do(~value):
  let result = other.try_update() do(~second):
    second = 100
  match result
    Err:
      value += 1
    Ok:
      void

cell.get()    // 2
```

The nested call returns `Err` without running its callback. The outer callback still holds permission to change `value`.

An update callback must require no operations from its caller and must finish without suspending (pausing so other work can run). These are separate checks. Even an operation handled entirely inside the callback can suspend. Ordinary exclusive access can survive a wait if it stays exclusive. [Suspension](#suspension) compares both cases once handlers have been introduced.

## Modules and visibility

### Files and paths

A file's location determines its module path. With `src/main.voyd` and `src/geometry.voyd` side by side, the path from the source root to the second module is `src::geometry`. Starting at `self::` in `main.voyd` would look underneath `main`.

### Visibility and exports

Each file defines a module. Module declarations are private by default. Use `pub` to export a type, free function, constant or nested module. Use `use` to import a name and `pub use` to re-export it. A package exposes its public names through `pkg.voyd`.

Object fields and methods in `impl Type` inherit the type's visibility. This includes static methods and constructors. On a `pub obj`, mark a field `priv` or a method `priv fn` to keep it private to its declaring module. Separate field declarations with commas or put each on its own line.

```voyd
pub obj Person {
  priv id: i32
  name: String
}

impl Person
  fn init(id: i32, name: String) -> Person
    Person { id, name }

  fn label(self) -> String
    "${self.name} (${self.code()})"

  priv fn code(self) -> i32 = self.id
```

Another module that imports `Person` can write `let person = Person(7, "Ada")`, read `person.name` and call `person.label()`. Only code in the declaring module can read or initialize `id` or call `code()`. A free function in that module has the same access.

On a module-private `obj`, unmarked fields and methods stay private even when a public function returns an instance. Mark individual members `pub` to expose them without exporting the type name.

```voyd
obj Handle { priv id: i32, pub value: i32 }

impl Handle
  pub fn valid(self) -> bool = self.id > 0

pub fn open() -> Handle = Handle { id: 1, value: 42 }
```

Callers can read `open().value` and call `open().valid()`. They cannot import `Handle` or access `id`. Structural record fields are always public.

Use `pub use` to choose which names a package exports from a module.

```voyd
// src/geometry.voyd
pub obj Point { x: i32, y: i32 }

pub fn origin() -> Point
  Point { x: 0, y: 0 }

pub fn internal_scale() -> i32
  10

// src/pkg.voyd
pub use self::geometry::{ Point, origin }
```

A sibling can use `internal_scale` through `geometry`. An external package sees `Point` and `origin` through the package root. It can read `point.x` and `point.y` because public members travel with an exported type. A public method or field needs no separate re-export.

Union variants inherit the union's visibility. Their fields follow the same rules as object fields, including `priv`. An `impl` on a named alias inherits the alias's visibility. Methods on primitives such as `String` are public by default.

In `impl Trait for Type`, methods inherit the visibility of the [trait](#traits). An implementation must keep a public requirement public. For a private trait, `pub fn` exposes that method on the concrete type while the trait name stays private. Package exports also receive an [effect check](#package-exports).

### Paths and imports

| Form | Meaning |
| --- | --- |
| `self::`, `super::`, `src::` | Start at this module, its parent or the source root |
| `std::`, `pkg::` | Start in the standard library or a dependency |
| `use src::geometry::Point as Pixel` | Bind an imported name locally as `Pixel` |
| `use Shape::{ Circle, Square }` | Import selected variants |
| `use src::geometry::{ Point, '+' }` | Import a type and a top-level operator when both are exported |
| `use src::geometry::all` | Import one level of exports |

`::all` leaves child modules intact and does not import individual trait operations. The standard prelude makes common names available automatically. Put `#!no_prelude` at the beginning of the file to opt out.

A nested `pkg.voyd` creates another package boundary. Refer to `geometry/pkg.voyd` as `geometry`. Having both `geometry.voyd` and `geometry/pkg.voyd` is ambiguous and rejected.

Use `mod` for a module inside a file. A module-level `let` defines a constant. A `var` belongs in executable code. Modules may refer to each other's declarations, but initialization dependencies must be acyclic.

```voyd
mod limits
  pub let max_items = 100
```

## Traits

### Declaring a trait

A trait names a set of operations. Write each required signature under `trait`.

```voyd
trait Describe
  fn describe(self) -> String
```

### Implementing a trait

Use `impl Trait for Type` to supply the bodies. Here `self` is a `User`.

```voyd
obj User { name: String }

impl Describe for User
  fn describe(self) -> String
    self.name

let user = User { name: "Ada" }
user.describe()    // "Ada"
```

Implementations must respect the declared receiver access and [effect bound](#trait-method-effects).

### Trait objects

Use a trait as a parameter type when the function only needs the behavior it promises. A **trait object** packages a value with the implementation to call at runtime.

```voyd
obj Team { title: String }

impl Describe for Team
  fn describe(self) -> String
    self.title

fn caption(item: Describe) -> String
  item.describe()

caption(user)                         // "Ada"
caption(Team { title: "Research" })    // "Research"
```

Both calls enter the same function. The value stored in `item` selects which `describe` runs. This is **dynamic dispatch**.

### Constraining a type parameter

Use `T: Describe` to keep the concrete type. Here the first argument and the result have the same type.

```voyd
fn tagged<T: Describe>(item: T) -> (T, String)
  (item, item.describe())

let (author, label) = tagged(user)
author.name    // "Ada", because author is a User
```

### Combining fields and behavior

A function may need both a method and a field. Join the two requirements with `&`.

```voyd
obj Article { id: i32, title: String }

impl Describe for Article
  fn describe(self) -> String
    self.title

fn index_entry<T: Describe & { id: i32 }>(item: T) -> String
  "${item.id} / ${item.describe()}"

index_entry(Article { id: 7, title: "Voyd" })    // "7 / Voyd"
```

`Describe` guarantees the call to `describe()`. The structural constraint guarantees access to `id`. A `User` satisfies only the first requirement.

### Trait dependencies

A trait can require another trait on the same receiver. Combine several dependencies with `&`.

```voyd
trait Labeled: Describe
  fn number(self) -> i32

impl Labeled for Article
  fn number(self) -> i32
    self.id

fn label(item: Labeled) -> String
  "${item.number()} / ${item.describe()}"
```

The second call in `label` works because every `Labeled` value also implements `Describe`. The dependency applies to trait objects and generic constraints alike.

### Default methods

A method with a body supplies a default implementation. A type can use it as written or override it.

```voyd
trait Greeting
  fn greet(self) -> String
    "Hello"

impl Greeting for User
  fn greet(self) -> String
    "Hello, ${self.name}"
```

### Static requirements

A method without `self` is called on a type. A generic function can use it through a constrained type parameter.

```voyd
trait Origin
  fn origin_value() -> Point

impl Origin for Point
  fn origin_value() -> Point
    Point { x: 0, y: 0 }

fn start<T: Origin>() -> Point
  T::origin_value()

start<Point>()    // Point { x: 0, y: 0 }
```

### Generic traits

A trait can take a type argument. In this example the argument determines what `unpack` returns.

```voyd
trait Unpack<T>
  fn unpack(self) -> T
```

### Generic implementations

An implementation can cover a whole family of types. Declare its parameters immediately after `impl`.

```voyd
impl<T> Unpack<T> for Parcel<T>
  fn unpack(self) -> T
    self.value

Parcel<i32> { value: 7 }.unpack()        // 7
Parcel<String> { value: "Hi" }.unpack()  // "Hi"
```

The receiver must be a `Parcel`. Its type argument supplies `T`.

### Blanket implementations

A blanket implementation applies to every type satisfying a constraint. Here the receiver can be any type that implements `Describe`.

```voyd
trait Quoted
  fn quoted(self) -> String

impl<T: Describe> Quoted for T
  fn quoted(self) -> String
    "[${self.describe()}]"

user.quoted()                          // "[Ada]"
Team { title: "Research" }.quoted()    // "[Research]"
```

Adding `Describe` to another type automatically makes `quoted` available to it.

### Overloaded trait methods

Trait methods follow the ordinary overload rules. The argument selects a signature, then the receiver supplies its implementation.

```voyd
trait Format
  fn show(self, value: i32) -> String
  fn show(self, value: String) -> String

obj Plain {}

impl Format for Plain
  fn show(self, value: i32) -> String
    "#${value}"

  fn show(self, value: String) -> String
    value

let format: Format = Plain {}
format.show(7)          // "#7"
format.show("seven")    // "seven"
```

The same overloads are available as [contextual operations](#overloaded-operations).

### Mutating a trait object

A mutable method changes the value held by the receiving binding. A copy keeps its original value.

```voyd
trait Resizable
  fn resize(~self, size: i32) -> void
  fn size(self) -> i32

obj Tile { width: i32 }

impl Resizable for Tile
  fn resize(~self, size: i32) -> void
    self.width = size

  fn size(self) -> i32
    self.width

var tile: Resizable = Tile { width: 8 }
let saved = tile
tile.resize(16)
// saved.size() is 8 and tile.size() is 16
```

A parameter `~item: Resizable` could replace the whole value with a different implementation. It therefore requires storage declared as `Resizable`. A variable declared as `Tile` can call its own `resize` method directly.

### Implementation coherence

For any given trait and target, at most one implementation may apply. A package must own the trait or the nominal target, even for internal use. A transparent alias grants no new ownership. A package can implement its own trait for a tuple or a named union as well as for an object.

A type can have multiple extension blocks. The blanket implementation above already supplies `Quoted` for `User`. A second `impl Quoted for User` would overlap it.

### Equality and hashing

Voyd derives equality for data whose components support equality. Types can provide custom implementations. Hashing is a separate capability. Records, tuples, unions, arrays and fixed arrays can derive it when their components support it. Dictionaries, sets and deques have no automatically derived hash.

| Values | Default equality |
| --- | --- |
| Objects | Same nominal type and equal corresponding fields |
| Structural values | Equal fields of the same declared shape |
| Tuples, arrays, fixed arrays and deques | Equal length and equal elements in logical order |
| `Set<T>` | Same members, using key equality |
| `Dict<K, V>` | Same keys with equal corresponding values, when `V` supports equality |
| Unions | Same nominal variant and equal payload |
| `Ref<T>` | Same shared storage, regardless of its contents |
| Functions and trait objects | No automatic equality |

A dictionary key `K` must satisfy `Eq<K> & Hash<K>`. Equal keys must hash alike. Equality and hashing must be deterministic, have no observable side effects and stay stable while the key is stored. Hashing a `Ref` by identity keeps the key findable when its contents change. Custom implementations must uphold the same laws.

An explicit `Eq` or `Hash` implementation on a named union applies to the whole union, including comparisons between different variants. With derived equality, the variant is part of the key.

If a type defines `Eq` and relies on a derived hash, every value of that type gets the same hash. The compiler warns at a hash-dependent use, including when that type is part of a larger derived key. A table full of distinct keys with the same hash can take quadratic time to build. Implement `Hash` using the same identity fields as `Eq`.

```voyd
obj User { id: i32, label: String }

impl Eq<User> for User
  fn eq(self, { other: User }) -> bool
    self.id == other.id

impl Hash<User> for User
  fn hash(self, { into: std::traits::Hasher }) -> void
    self.id.hash(into: into)
```

For an existing byte representation, `into.write(bytes: data)` accepts `Bytes` or an array of `i32` values in the range 0 through 255.

For floating-point keys, `Dict` and `Set` treat `0.0` and `-0.0` as one key. All NaNs of the key type also designate one key. This rule applies to floating-point fields in derived keys. Ordinary floating-point comparison still gives `false` for `nan == nan`.

```voyd
let nan = 0.0 / 0.0
var readings = Dict<f64, i32>()
readings.set(0.0, 1).set(-0.0, 2)
readings.set(nan, 3).set(-nan, 4)
assert(readings.len() == 2)
assert((readings[nan] ?? 0) == 4)
```

## Effects

### Asking the caller for an operation

Suppose a function needs the time. It can take a clock as an ordinary parameter, or it can ask the surrounding computation to supply the clock operation. One trait describes both uses.

```voyd
trait Clock
  fn now(self) -> i64

obj FixedClock { time: i64 }

impl Clock for FixedClock
  fn now(self) -> i64
    self.time

fn explicit_time(clock: Clock) -> i64
  clock.now()

let clock = FixedClock { time: 42i64 }
explicit_time(clock)    // 42
```

For the second form, put `: Clock` after the parameter list. This is an **effect row**, the set of operations the function can request from its caller. Call `Clock::now()` to request the operation. A trait listed here names a **capability**. A **handler** supplies the answer. The simplest handler installs an ordinary value with `with` for the duration of a block.

```voyd
fn current_time(): Clock -> i64
  Clock::now()

with Clock = clock
  current_time()    // 42
```

There is no clock parameter in `current_time`. The requirement travels through calls until a handler supplies it. The call to `explicit_time` used the clock passed directly to it.

### Choosing a receiver

Every instance operation, including one taking `~self`, can be requested contextually. A static operation needs a concrete type or a constrained type parameter. For a logging trait `Logger` and a concrete type `FileLogger`, the receiver determines which meaning applies.

| Call | Which implementation runs |
| --- | --- |
| `logger.write("Hello")` | The method selected by ordinary dot lookup |
| `logger.Logger::write("Hello")` | The `Logger` implementation on that specific value |
| `Logger::write("Hello")` | The operation supplied by the enclosing handler |
| `FileLogger::open(path)` | A static method of the concrete type |

Use the second form when two traits supply the same name. `Logger::write` always requests the contextual operation. Same-named operations from different traits or modules remain distinct.

### Importing operations

To call an operation by its short name, import it from the trait. Here `Async` is an example trait, and `handle` is an integer identifying a job.

```voyd
trait Async
  fn await(self, handle: i32) -> i32
  fn cancel(self, handle: i32) -> void

use Async::{ await }

fn result(handle: i32): Async -> i32
  await(handle)
```

`await(handle)` and `Async::await(handle)` request the same operation. Both require `Async`. The import changes only the spelling.

| Import | Names introduced |
| --- | --- |
| `use src::jobs::Async` | The trait, with operations available through `Async::` |
| `use Async::{ await }` | Just `await` |
| `use Async::await as wait_for` | The operation under the name `wait_for` |
| `use Async::all` | Both `await` and `cancel` |

A module's `::all` selects its exports. A trait's `::all` selects the instance operations declared by that trait. Importing operations alone does not introduce the trait name.

### Overloaded operations

A contextual call selects an overload by its arguments, just as a call on an explicit receiver does. Here `Format` comes from [overloaded trait methods](#overloaded-trait-methods).

```voyd
fn examples(): Format -> (String, String)
  (Format::show(7), Format::show("seven"))

with Format = Plain {}
  examples()    // ("#7", "seven")
```

Importing `Format::show` brings the overload set into scope. [Handler clauses](#handling-overloaded-operations) can also distinguish the signatures.

### Installing a value

`with` evaluates the supplied value once and installs a scoped copy. Every call in the block uses that copy. Ordinary copy rules apply to its fields, including shared `Ref` values. A mutable operation excludes reentry into the same installed value until the operation finishes. [Iteration](#iteration) shows this with a stateful iterator.

Trait dependencies apply to the receiver. Installing a `Labeled` value gives its methods access to `self.describe()`. A separate contextual request to `Describe::describe()` still needs its own handler.

### Effect inference

Start with the operations a function requests. Add the requirements of the functions it calls. Remove the operations handled locally and include any requirements added by the handlers themselves. What remains is the inferred row.

```voyd
fn read_time() -> i64
  Clock::now()

fn next_second() -> i64
  read_time() + 1i64

fn sample() -> i64
  with Clock = FixedClock { time: 41i64 }
    next_second()
```

| Function | Inferred row | Why |
| --- | --- | --- |
| `read_time` | `: Clock` | Requests `Clock::now` directly |
| `next_second` | `: Clock` | Calls `read_time` |
| `sample` | `: ()` | Supplies the clock for the whole call |

All three functions return `i64`. Omitting the row here asks the compiler to infer a specific requirement. To promise a particular bound, write it explicitly.

### Closed and open rows

A closed row lists the capabilities the function may require. An open row permits additional requirements. Here `Log` is a second capability.

| Function type | Contract |
| --- | --- |
| `fn() -> Clock` | Returns a clock value |
| `fn(): () -> i64` | Requires no operations from the caller |
| `fn(): Clock -> i64` | May request a clock operation |
| `fn(): (Clock, Log) -> i64` | May request either capability, with both available |
| `fn(): (Clock, open) -> i64` | Includes `Clock` and allows additional requirements |
| `fn(): (open) -> i64` | Allows requirements determined by the particular use |

### Forwarding callback effects

In a callback parameter, `fn() -> T` lets the caller choose the callback's requirements. Calling the callback forwards those requirements. Consider the two calls to `run_once`.

```voyd
fn run_once<T>(work: fn() -> T) -> T
  work()

fn constant(): () -> i64
  run_once(() => 42i64)

fn now(): Clock -> i64
  run_once(() => Clock::now())
```

The first callback needs nothing. The second needs `Clock`. A caller promising `: ()` could use the second callback by installing a clock locally. To accept only callbacks with an empty row, declare `work: fn(): () -> T`.

### Trait method effects

In a trait declaration, omission promises `: ()`, including for a default method. This gives callers a stable contract before any implementation is chosen. An explicit row is an upper bound.

```voyd
trait Timestamp
  fn stamp(self): Clock -> i64

obj Live {}
obj Frozen {}

impl Timestamp for Live
  fn stamp(self) -> i64
    Clock::now()

impl Timestamp for Frozen
  fn stamp(self) -> i64
    42i64

fn read_stamp(source: Timestamp): Clock -> i64
  source.stamp()
```

Both implementations fit the bound. A call through `Timestamp` accounts for `Clock` even when the stored value happens to be `Frozen`. The compiler infers each implementation's requirements from its body and checks them against the declaration.

Installing an implementation with `with` supplies the receiver. Any capabilities its operations need must still be available. A [translating handler](#handling-and-forwarding) can supply a capability using a different one.

### Effects in default arguments

A default expression runs only when its argument is omitted. Here the first call reads the installed clock. The second already has the value it needs.

```voyd
fn recorded(at: i64 = Clock::now()): Clock -> i64
  at

with Clock = FixedClock { time: 42i64 }
  let a = recorded()        // 42, reads the clock
  let b = recorded(7i64)    // 7, skips the read
```

### Reading an omitted row

| Where the annotation is missing | Interpretation |
| --- | --- |
| Ordinary function or method implementation | Infer what this body leaves unhandled. |
| Trait method declaration | Promise an empty row for a direct call. |
| Callback parameter | Let the requirements vary with the supplied callback. |

### Package exports

Inference works the same way throughout a package. When a function enters the package API, the compiler checks that its signature names any concrete capabilities it adds. The check follows re-exports and includes public methods on exported types. A `pub` helper used only inside the package can rely on inference.

Suppose the package's `clock` module exports `Clock`. These functions illustrate the difference between forwarding a callback's requirements and adding one.

```voyd
// src/pkg.voyd
pub use self::clock::Clock

pub fn run<T>(work: fn() -> T) -> T
  work()

pub fn timestamp<T>(work: fn(): (open) -> T): (Clock, open) -> (i64, T)
  (Clock::now(), work())
```

`run` can omit its row. Passing it a callback requiring output makes the call require output, so a caller promising `: ()` would need to handle that operation. `timestamp` adds `Clock`, which must appear in its exported signature. A function with an empty row may omit `: ()` at the package boundary.

### What an empty row guarantees

An empty row means the caller can run the function without supplying any handlers. File access, network I/O and logging must go through capabilities. A handler that discards a log message can close the row. A handler that prints it still needs output. Foreign adapters must honor the same contract.

An empty row alone gives no guarantee of determinism or synchronous execution. A function can change a `~` parameter, update a `Ref`, handle operations locally or panic. This is why shared updates have an additional suspension rule and dictionary keys have separate stability laws.

## Handlers

### Continuing a computation

A handler can implement an operation directly. Put the computation under `try` and line up the handler clauses with `try`. A clause names the operation and receives a **continuation**, the remaining work at the point of the request. For an ordinary operation, call `tail` exactly once as the final action on every normal path.

```voyd
fn next_tick(): Clock -> i64
  current_time() + 1i64

fn fixed_tick(): () -> i64
  try
    next_tick()
  Clock::now(tail):
    tail(42i64)
```

The request travels from `current_time` through `next_tick` to the handler. `tail(42i64)` supplies the result of `now`. Execution continues with the addition, so `fixed_tick()` returns `43i64`. Work before the request runs once.

### Finishing early

Declare an operation with `resume fn` when its handler may choose to finish the entire computation early. The handler may call `resume` zero or one time. The argument to `resume` has the operation's result type. If the handler finishes early, its result must fit the whole `try` expression.

```voyd
trait Input
  resume fn read(self) -> String

fn confirmed(): Input -> bool
  Input::read() == "yes"

fn ask(answer: Optional<String>): () -> bool
  try
    confirmed()
  Input::read(resume):
    answer.match
      Some { value }: resume(value)
      None: false
```

Given `Some { value: "yes" }`, the handler resumes with a `String` and the comparison produces `true`. Given `None`, the handler supplies `false` for the whole expression. The comparison never runs.

The compiler checks continuation use on each control-flow path. Neither kind of continuation can escape its handler, be stored for later or be invoked twice. Both modes permit waiting for an operation to finish.

### Handling and forwarding

A regular `try` must cover every operation of each trait it takes on. Use `try open` to forward unhandled operations to an enclosing handler. Handled requirements leave the outward row. Requirements added by a handler still propagate. A clause can even request the same operation from an outer handler.

For example, suppose `SystemTime` provides an external `now` operation returning `i64`. This handler translates a request for `Clock` into a request for `SystemTime`.

```voyd
fn system_time(): SystemTime -> i64
  try
    current_time()
  Clock::now(tail):
    tail(SystemTime::now())
```

### Handling overloaded operations

Operation arguments follow the continuation. Annotate their types to select each overload. This handler uses both signatures of `Format::show`.

```voyd
fn formatted(): () -> (String, String)
  try
    examples()
  Format::show(tail, value: i32):
    tail("number ${value}")
  Format::show(tail, value: String):
    tail("text ${value}")

formatted()    // ("number 7", "text seven")
```

### Reusing a handler

To reuse a handler, take the computation as a callback. Here `at_time` supplies `Clock` and passes the callback's other requirements through.

```voyd
fn at_time<T>(time: i64, work: fn(): (Clock, open) -> T): (open) -> T
  try open
    work()
  Clock::now(tail):
    tail(time)

let instant = at_time(42i64) do:
  current_time()
// instant is 42
```

### Cleanup with finally

Align `finally:` with `try`, after any handler clauses. A `try` with cleanup needs no handlers. The body and the clauses share one cleanup. The cleanup can use enclosing handlers. The clauses on its own `try` are already out of scope.

```voyd
fn scoped(~level: i32) -> i32
  let previous = level
  try
    level += 1
    level
  finally:
    level = previous
```

Calling `scoped` with a level of 41 produces 42 and restores the level to 41. The body saves its result before cleanup runs. The same rule preserves an explicit `Err`, a `return`, an outward `break` or `continue`, and propagation with `?`. These exits cannot leave the cleanup itself. A loop or function defined inside cleanup can still use its own exits.

A pause keeps the scope open. When a handler finishes without resuming the body, the abandoned scopes run their finalizers from the inside out. Cooperative cancellation and a Voyd panic that the host can unwind follow the same order. Each cleanup starts once. It can suspend and pick up where it left off. Cancellation during cleanup waits until it finishes. Give I/O an explicit timeout so release cannot wait indefinitely. Killing a worker or process, dropping the host driver, or losing the engine can prevent cleanup.

Cleanup contributes to effect inference and follows the usual exclusive access rules. A tail operation can wait and return a `Result`. Match a failed release locally and continue cleanup. A resumable operation needs a handler **inside** cleanup, possibly in a helper, so an early finish returns to cleanup. This applies through callbacks, trait implementations, forwarding and the handlers that supply tail operations. For example, if the handler for `Database::release` calls a resumable `Abort::stop` before `tail`, handle that stop inside the release implementation. An outer handler could otherwise discard the rest of cleanup. The compiler rejects a path it cannot establish is safe.

A panic during cleanup replaces an ordinary result. If a panic or cancellation is already pending, it stays primary and later failures are reported in order. Remaining outer finalizers still run where unwinding is possible. See the [SDK cancellation contract](sdk.md#cooperative-cancellation) for host behavior.

### Suspension

Suspension pauses a computation while other work can run. The choice between `tail` and `resume` governs how the computation continues. Either handler can wait for I/O.

A local, a field of an exclusively held value or a forwarded `~` parameter can remain writable across a wait if nobody else can reach the same storage independently. Neither a callback nor a handler may bypass that permission. Returning, abandoning a continuation, cancelling a task or unwinding a panic releases the affected accesses as their scopes end.

```voyd
trait Database
  fn balance(self, id: i32) -> i64

obj Account { id: i32, balance: i64 }

fn refresh(~account: Account): Database -> void
  let amount = Database::balance(account.id)
  account.balance = amount

fn refresh_shared(account: Ref<Account>): Database -> void
  let amount = Database::balance(account.get().id)
  account.update() do(~value):
    value.balance = amount
```

In `refresh` the caller has already granted exclusive access. In `refresh_shared` other holders can use the account during the wait, so the database call must finish before `update` begins. The read and update are separate operations. If the account can change meanwhile, recheck its identity or version before applying the amount.

## Collections

### Arrays and dictionaries

`Array<T>` holds a sequence, `Dict<K, V>` maps keys to values and `Set<T>` holds distinct elements. A `Deque<T>` supports adding and removing elements at either end. `FixedArray<T>` provides fixed-length storage for low-level code and supports indexed reads, copying ranges and iteration.

An array literal takes its element type from its entries or its context. An empty literal needs a type, as in `let names: Array<String> = []`. Structural entries with different fields need a common compatible shape. Supply it explicitly when inference cannot determine one.

Use brackets to read or write an element. Arrays start at index zero. An integer array read or dictionary lookup produces an optional. An out-of-bounds index or missing key gives `None`. An out-of-bounds array write panics before storing anything. A range selects an array, and an omitted bound extends to that end of the array.

```voyd
var items = [10, 20, 30]
items[1] = 25
let second = items[1] ?? 0    // 25
let prefix = items[..2]       // [10, 25]
let suffix = items[1..]       // [25, 30]
let middle = items[1..=2]     // [25, 30]
let whole = items[..]         // [10, 25, 30]
let missing = items[8]        // None
```

`items.get(i)` is an optional read. `items.at(i)` panics on an invalid index. Slicing copies the selected elements. Add one to an inclusive upper endpoint before checking that the start and exclusive end satisfy `0 <= start <= end <= len`. This makes `items[0..=-1]` an empty array. Invalid bounds panic.

`insert(value, at: i)` and `split_off(at: i)` accept positions from zero through the length. The latter returns the suffix and leaves the prefix in the receiver. `remove(at: i)` removes one element in order and returns it as an optional. `truncate(to: n)` drops elements past the requested length and `clear()` removes them all. A deque offers optional `front()` and `back()` reads. A fixed array's `copy_range(from: src, from_index: i, to_index: j, count: n)` returns a new destination, preserving the original values even for overlapping ranges.

Dictionary lookup distinguishes a missing key from a stored `None`. `try_insert(key, value)` returns `false` and preserves the existing value on a duplicate. `try_insert_with(key, make)` calls the factory only for a new key. The factory may request effects. The dictionary remains exclusively lent until the operation finishes.

Dictionary iteration produces `DictEntry<K, V>` values. Order is unspecified. `keys()` and `values()` return aligned arrays if the dictionary stays unchanged. `Dict::from_entries` accepts a sequence of entries and requires an explicit `on_duplicate` choice from `std::dict::DuplicatePolicy`. `Reject` reports the repeated key. `KeepFirst` and `KeepLast` select the first or last value and keep the first key.

### Defining subscripts

Implement reads and writes independently with the standard subscript traits. The read implementation chooses its result type. The write implementation requires a writable receiver.

```voyd
use std::subscript::{ SubscriptRead, SubscriptWrite }

obj Scores { entries: Dict<String, i32> }

impl SubscriptRead<String, i32> for Scores
  fn subscript_get(self, name: String): () -> i32
    self.entries[name] ?? 0

impl SubscriptWrite<String, i32> for Scores
  fn subscript_set(~self, name: String, score: i32): () -> void
    self.entries[name] = score

var scores = Scores { entries: Dict<String, i32>() }
scores["Ada"] = 3
scores["Lin"]    // 0
```

The dictionary returns an optional, while `Scores` supplies zero for a missing player. Assigning through `scores["Ada"]` calls `subscript_set`.

### Updating a stored value

Array and dictionary `update` return `false` without running the callback if an index or key is missing. A hit lends one stored value to the callback and returns `true`. For a dictionary, `update_or_insert` calls the default once on a miss, then edits the value once in either case.

```voyd
var groups = Dict<i32, Array<String>>()
for word in ["a", "by", "to"]:
  groups.update_or_insert(word.rune_len(), default: () => Array<String>()) do(~bucket):
    bucket.push(word)
// groups[2] is Some { value: ["by", "to"] }
```

Both callbacks have an empty effect row and run synchronously with exclusive access to the collection. A locally handled suspension still fails. A panic can leave in-place changes to an existing element. Independent snapshots retain their values.

### Updating two elements

For two indices known only at runtime, use `with_pair`. It takes one mutable receiver, checks whether the positions are distinct and supplies two independent mutable values to a callback.

```voyd
var points = [10, 0]
let moved = points.with_pair(0, 1) do(~from, ~to):
  from -= 3
  to += 3
// moved is true and points is [7, 3]
```

For arrays, equal or invalid indices return `false` without calling the callback. Valid distinct indices run it once. On normal return the array stores both results and returns `true`. To exchange positions, `swap(i, j)` accepts equal valid indices as a successful no-op.

This is an ordinary library method. A user-defined collection decides which keys designate distinct elements and how to handle missing ones. In a function type, `~i32` means a mutable integer parameter. The callback below has an empty effect row. It runs only if both players already exist, even though a subscript read would supply zero for a missing player.

```voyd
impl Scores
  fn with_pair(~self, a: String, b: String, edit: fn(~i32, ~i32): () -> void) -> bool
    if a == b:
      return false

    match (self.entries[a], self.entries[b])
      (Some { value: first }, Some { value: second }):
        var left = first
        var right = second
        edit(~left, ~right)
        self.entries[a] = left
        self.entries[b] = right
        true
      else:
        false
```

A grid can use two `(row, column)` coordinates. Check each coordinate against both dimensions before computing its offset, then delegate to the backing array's `with_pair`. An invalid column could otherwise map into a different row. Voyd never synthesizes a read followed by a write for arbitrary mutable subscript arguments.

### Iteration

A `for` loop calls `iter()` once on a sequence, then calls `next()` on the resulting iterator until it receives `None`. An iterator may generate values lazily. The required methods of the standard traits are shown below.

```voyd
trait Sequence<T>
  fn iter(self): () -> Iterator<T>

trait Iterator<T>
  fn next(~self): () -> Optional<T>
```

Both traits provide `collect`, `find`, `position`, `any`, `all`, `filter_map` and `reduce_into`. Sequence operations start a fresh traversal. Iterator operations require a writable cursor and consume only as far as needed. `position` counts from the start of that operation. `reduce_into` lends one writable copy of the seed to each step and returns the final value.

`Array.extend` accepts any sequence. `enumerate`, `zip` and `chunk` produce arrays immediately. `lazy_enumerate`, `lazy_zip`, `lazy_chunk`, `Dict.lazy_keys` and `Dict.lazy_values` retain a snapshot and produce items on demand. Both forms of zip stop at the shorter input. Both forms of chunk keep a partial final group.

An ordinary collection is copied by value at loop entry. Here `push` appends one item. The loop visits only the two items present at the start.

```voyd
var items = [1, 2]
for item in items:
  items.push(item * 10)
// items is [1, 2, 10, 20]
```

The snapshot follows the usual copy rules, so any `Ref` elements still share their contents. A loop that suspends continues from its current position.

A generic trait also works as an effect. The row includes its type arguments. Here both calls to `consume` advance the same copy installed by `with`.

```voyd
fn consume(): Iterator<i32> -> i32
  Iterator<i32>::next() ?? 0

var iterator = [1, 2, 3].iter()
with Iterator<i32> = iterator
  let first = consume()     // 1
  let second = consume()    // 2

iterator.next()             // Some { value: 1 }
```

The original iterator is still at its first element when the block ends.

## Runtime and tests

### A complete program

The host starts a program by calling its exported `main` function. This complete file uses the prelude's `print` function to send a line of text to the host. Its signature names the required output capability.

```voyd
// src/main.voyd
fn square(n: i32) = n * n

pub fn main(): output::Output -> void
  let answer = square(6) + 6
  print("The answer is ${answer}")
```

In a checkout, save the file as `src/main.voyd` and run it from the repository root.

```sh
node apps/cli/bin/vt.js check src/main.voyd
node apps/cli/bin/vt.js run --grant output src/main.voyd
```

The program prints `The answer is 42`. The first command checks the file without executing it. The second grants output for that run. Add `--opt` to compile with release optimizations. The same capability declaration rule applies to a standalone entry and a `main` exported from `pkg.voyd`. The host may decline to run a program if it cannot provide the required capabilities.

Voyd targets WebAssembly with garbage collection. The JavaScript and native Wasmtime hosts run the same Wasm module. A standalone native executable embeds the module and its host. The compiler uses tail calls to run direct tail recursion in constant stack space. A call is tail-recursive when a function calls itself as its final action, with no work left to do after the call returns.

### Tests

Write `test` followed by a descriptive string and a colon. Put the test body beneath it. A failed `assert` panics. With diagnostics enabled, the host can report the message and Voyd source location.

This test reuses `Clock`, `FixedClock` and `current_time` from [Effects](#effects). It supplies the time locally so that the test always sees the same value.

```voyd
test "the installed clock supplies the time":
  with Clock = FixedClock { time: 42i64 }
    assert(current_time() == 42i64)
```

Run tests in one file or a directory with `node apps/cli/bin/vt.js test src --fail-empty-tests`. Add `--exact "the installed clock supplies the time"` to select this test by title. A file containing only tests needs no `main`.

### Tasks

Tasks cooperate on one event loop. A task can wait while other tasks run. `task::spawn` starts an attached child. Calling `await()` waits for its outcome, which can be a success, a failure or cancellation. Use postfix `.match` to inspect that outcome directly.

```voyd
use std::task
use std::async::types::Cancelled

fn status(): task::TaskRuntime -> String
  let child = task::spawn(() => "ready")
  child.await().match
    Ok { value }: value
    Err { error }: error.message
    Cancelled: "cancelled"
```

An unobserved failure in an attached child fails its owner. Cancelling an owner cancels its attached children. `task::detach` starts work owned by the run, and the runtime reports detached failures separately.

Use `task::cancel(child)` to request cancellation and `task::yield_now()` to give other tasks a turn. The time library's `time::sleep(250)` suspends the caller for 250 milliseconds without creating a child.

## Standard library

The prelude makes common names available in every module. For example, you can use `Array`, `Dict`, `Optional`, `Result`, `Ref`, `print` and `assert` directly. Import other modules by their `std::` path. See [Paths and imports](#paths-and-imports) for selective imports and `#!no_prelude`.

### Reading a line

This complete program reads one line and prints a greeting. `read_line()` returns `None` at the end of input. A blank line is a present, empty string.

```voyd
use std::input

pub fn main(): (input::Input, output::Output) -> void
  let name = input::read_line() ?? "guest"
  print("Hello, ${name}")
```

Save the program as `hello.voyd`. Run `node apps/cli/bin/vt.js run --grant input --grant output hello.voyd` and enter your name.

### Choosing a host service

Importing a module makes its names visible. A local [implementation](#installing-a-value) or a [host grant](sdk.md#host-access) supplies the operation at runtime.

| Module | Capability | Example |
| --- | --- | --- |
| `std::input` | `Input` | `input::read_line()` |
| `std::output` | `Output` | `print("ready")` |
| `std::time` | `Time` | `time::sleep(250i64)` |
| `std::fs` | `Fs` | `fs::read_string("notes.txt")` |
| `std::env` | `Env` | `env::get("LANG")` |
| `std::log` | `Log` | `log::info("ready")` |

The CLI offers `--grant time` for the system clock. The host chooses which files and environment names an implementation can see. For a test, install a local implementation with `with` to supply a reproducible answer.

## Data and host interop

### Inspecting a type

The compiler can turn a concrete data type into a description that code can inspect at runtime. Call `shape_of<T>()` to obtain this description. The metadata library calls its description type `Shape`. Its contents are constant for each concrete type, so the compiler can share it across calls.

```voyd
use std::meta::shape_of

type ProfileData = { id: i32, nickname?: String }
let shape = shape_of<ProfileData>()
```

The shape lists `id` first and marks `nickname` optional. Fields and variants retain their names, declaration order and documentation. Type arguments are resolved for each specialization. Recursive references point back into the shape's definitions.

Supported data includes primitives, arrays, records, objects and named unions with public fields. A `priv` field prevents automatic conversion of the whole value. A nominal type can provide a custom representation with `CustomDto<T, Representation>`. Codecs and typed host boundaries use that same representation.

Functions, trait values and private storage are outside the ordinary data model. Requesting an unsupported shape is a compile-time error. Use `try_shape_of<T>()` to receive `None` for an unsupported type. `shape_of<void>()` describes a unit result, meaning the call produces no useful value. Decoding requires a value-bearing type.

### Encoding and decoding

A codec translates between typed data and a transport representation. Both MessagePack operations below are fallible. A successful encoding supplies the bytes for decoding.

```voyd
use std::msgpack::{ encode, decode }

let encoded = encode<ProfileData>({ id: 7, nickname: "Ada" })
```

On success, call `decode<ProfileData>(bytes)` with the returned bytes. For input already represented as a `DataValue`, `std::data::decode<T>` validates the data and constructs a `T`. A failure reports its category and a path such as `$.items[2].id`.

Decoding rejects unknown fields by default, even inside nested records. A decoder can opt into ignoring them. This policy governs external input. A typed value in Voyd can still satisfy a structural parameter with fewer fields.

### Typed JSON

Use `std::json` to decode a string directly into a declared type. In this complete example the missing `nickname` becomes `None`.

```voyd
use std::json

type Profile = { id: i32, nickname?: String }

pub fn main() -> String
  match json::decode<Profile>("{\"id\":7}")
    Ok { value }: value.nickname ?? "guest"
    Err: "invalid profile"
```

A syntax error carries a UTF-8 byte offset. A valid document with the wrong shape produces a data error with a field path. Typed JSON writes `i64` and `u64` as decimal strings and `Bytes` as Base64. An omitted optional field is distinct from a field containing JSON `null`.

### Publishing host operations

Use `@capability` on a public trait to give a host service a stable identity. A unique instance method such as `read` below gets the operation ID `example.counter.read`.

```voyd
@capability(id: "example.counter")
pub trait Counter
  fn read(self) -> i32

pub fn main(): Counter -> i32
  Counter::read() + 1
```

A host that supplies `41` for `example.counter.read` gets `42` from `main`. Calling this entry without a handler fails when the request reaches the host. The [SDK guide](sdk.md#publishing-a-capability) shows how to generate and grant bindings.

Pin the ID with `@operation(id: ".read")` before renaming the method or adding overloads. The leading dot makes this ID relative to `example.counter`. An absolute ID stays independent of the capability name. Give each overload its own ID. Legacy `@effect` traits infer IDs from signatures, so changing the attribute alone can change the ID a host must grant.

### JavaScript and external packages

An **attribute** is a compiler-recognized annotation beginning with `@`. The JavaScript SDK calls compatible exported functions with ordinary JavaScript values. It validates arguments and results at the WebAssembly boundary. A Voyd `i64` or `u64` result arrives as a JavaScript `bigint`, and `Bytes` arrives as a `Uint8Array`.

An external declaration has a signature and no Voyd body. Its `@external` identifier names an interface and major version. The host supplies the corresponding adapter.

```voyd
@external(id: "example:markdown/renderer@1")
pub fn render_html(source: String) -> String
```

The host grants access to an adapter separately from any operations the adapter may request. A portable component receives only the handlers delegated to its method. JavaScript and native providers run with their own process privileges. Load only trusted providers.

The compiler recognizes a fixed set of attributes for host interfaces and standard library intrinsics. Raw intrinsics are reserved for trusted compiler and standard library code. Control flow, union declarations and propagation operators are built into the language. Voyd has no user-defined macros.

## Web routes

The web package uses ordinary trailing callbacks to describe routes. `serve` supplies the `Routes` capability while the application registers handlers. `group` adds a path prefix. `get` registers a callback for GET requests. The callback returns the response, and `json` turns a value into a JSON response.

The path segment `:id` captures a value for the `id` field. This complete program defines a request type and a reusable group of routes. The entry requires `HttpServer` to open the listener.

```voyd
use pkg::web::all

type UserRequest = {
  params: { id: i32 },
  query: { verbose?: bool }
}

fn user_routes(): Routes -> void
  get("/users/:id") do(req: UserRequest):
    json({ id: req.params.id, verbose: req.query.verbose ?? false })

pub fn main(): HttpServer -> void
  serve(port: 3000) do:
    get("/health") do:
      "ok"

    group("/api") do:
      user_routes()
```

Save this as `server.voyd` and run `node apps/cli/bin/vt.js serve server.voyd`. Open `http://127.0.0.1:3000/api/users/42` to see `{"id":42,"verbose":false}`. For a route that calls `time::sleep`, grant time to the request with `--request-grant time.sleep`. The startup grant `--grant time` applies only to the entry.

**At registration**, the framework inspects `UserRequest` once, checks that the path parameters match and prepares a decoder. A mismatched path fails before serving. The same shape can supply OpenAPI documentation.

**For each request**, the decoder turns `GET /api/users/42?verbose=true` into an integer `id` and a Boolean `verbose`. An omitted `verbose` defaults to `false` in the callback. Malformed input is rejected before the callback runs. The server must supply or expose any capabilities needed by that callback when it runs. Handling `Routes` covers registration alone.

## HTML and VX

HTML is an expression in an ordinary `.voyd` file. Braces embed Voyd expressions in text and attributes. The language parses the markup and checks the embedded expressions against the element and attribute definitions supplied by a library.

VX is one such library. Its `Html<Msg>` type describes a view whose controls can emit messages of type `Msg`. Here the union gives the view two possible messages.

```voyd
use std::vx::all

union Msg
  Save
  Cancel

fn controls(title: String, saving: bool) -> Html<Msg>
  <section>
    <h2>{title}</h2>
    <button disabled={saving} on_click={Msg::Save {}}>Save</button>
    <button on_click={Msg::Cancel {}}>Cancel</button>
  </section>
```

The first button reads a Boolean for `disabled` and emits `Msg::Save` on a click. Both buttons must produce messages compatible with the view's declared type.

VX handles rendering, events, state updates and hydration, the process of attaching interactive behavior to server-rendered HTML. The same view can render in a browser or on a server. Other libraries can supply their own rendering model using the same syntax and file extension.
