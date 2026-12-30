# Voyd language reference

Voyd is a statically typed language for WebAssembly. You can read the chapters in order or look up a particular task. If you haven't run a program yet, [try the Values example](/playground?example=values).

### How to run the examples

A source file contains declarations. Put executable statements inside a function or a `test` block. This complete file shows both places to write code.

<!-- example: square.voyd -->
```voyd
fn square(n: i32) -> i32
  n * n

pub fn main() -> i32
  let side = 5
  square(side)

test "area of a square"
  assert(square(5) == 25)
```

`fn` defines a function. `square` takes a signed 32-bit integer (`i32`) and returns one. The last expression in each indented block supplies its value. **Run** calls the public function `main` and displays `25`. **Run tests** checks the assertion separately. A file containing only tests needs no `main`.

Short examples are fragments. For a few lines of calculations, put them in a function body or a test. For a declaration such as `fn` or `obj`, start at the left margin. Examples in a section can reuse earlier definitions. A line marked `// error` demonstrates a rejected program.

### Find a topic

| Topic | Start here |
| --- | --- |
| Reading code | [Basics](#basics) · [Control flow](#control-flow) |
| Modeling data | [Types and values](#types-and-values) · [Unions and patterns](#unions-and-patterns) · [Narrowing](#narrowing-with-if) · [Optionals and errors](#optionals-and-errors) |
| Calling code | [Functions](#functions) · [Labels](#argument-labels) · [Defaults](#default-arguments) · [Closures](#closures) · [Methods](#methods) · [Dot calls](#uniform-function-call-syntax) · [Overloading](#overloading) |
| Managing state | [Mutation and sharing](#mutation-and-sharing) · [Mutable parameters](#mutable-parameters) · [Chaining](#chaining) · [Shared storage](#shared-storage) |
| Organizing code | [Modules and visibility](#modules-and-visibility) · [Traits](#traits) · [Generic implementations](#generic-implementations) · [Trait objects](#trait-objects) · [Equality and hashing](#equality-and-hashing) |
| Generating methods | [Declarative derivations](#declarative-derivations) · [Using Debug](#using-debug) · [Library attributes](#library-attributes) · [Generic bounds](#generic-bounds) |
| Supplying behavior | [Effects](#effects) · [Operation imports](#importing-operations) · [Effect inference](#effect-inference) · [Handlers](#handlers) · [Cleanup](#cleanup-with-finally) · [Suspension](#suspension) |
| Working with collections | [Collections](#collections) · [Updating two elements](#updating-two-elements) · [Iteration](#iteration) |
| Running a program | [Runtime and tests](#runtime-and-tests) · [Standard library](#standard-library) · [Data and host interop](#data-and-host-interop) · [Web routes](#web-routes) · [HTML and VX](#html-and-vx) · [JavaScript SDK](sdk.md) |

## Basics

A `.voyd` file defines a module, a group of names other files can import. Use `pub` to make a function available outside its module. Here is a complete program you can edit in the [playground](/playground?example=values).

<!-- example: area.voyd -->
```voyd
pub fn main() -> i32
  let width = 6
  let height = 7
  width * height
```

`main()` takes no arguments. The arrow introduces its result type. The final line multiplies the two numbers and returns `42`. The next examples show pieces of a function body.

### Binding a value

Write `let` to give a value a name. That name keeps its value for the rest of its scope. Voyd infers its type from the expression on the right. A line comment starts with `//`.

<!-- example: basics.voyd#bindings -->
```voyd
let width = 6
let height = 7
let area = width * height    // 42
```

To state a type explicitly, put it after the name and a colon. Here `i32` means a signed 32-bit integer. Use `var` when you want to change a local value. An assignment must keep its type.

<!-- example: basics.voyd#assignment -->
```voyd
var remaining: i32 = 10
remaining = remaining - 3    // 7
```

This choice also affects the fields of a value. See [Structural data](#structural-data) for fields and [Mutation and sharing](#mutation-and-sharing) for write access.

### Blocks and expressions

An expression produces a value. A block groups lines by indentation and takes its value from the last expression. Indent each level by two spaces. Return to the previous indentation to end a block.

The header determines how a body begins.

| Form | Rule | Examples |
| --- | --- | --- |
| Definition or assignment | Use `=` for a binding, assignment, parameter default, type alias or short function body. A short function body starts on the same line. | `let n = 1`, `type Id = i32`, `fn one() = 1` |
| Clause | End the head with `:` whether the body follows on that line or below it. This applies to conditions, loops, match arms, callbacks, handlers and cleanup. | `if ready:`, `else:`, `for n in items:`, `Some { value }:`, `do(n):`, `finally:` |
| Structural block | Indent directly after a function signature, test title, module, trait, implementation, union, `match`, `try` or `with` header. A standalone `if` also introduces a list of clauses this way. | `fn one() -> i32`, `test "addition"`, `match value`, `with Clock = clock` |

A colon also introduces a type, constraint, effect row or labeled value. For instance, in `fn read(): Clock -> i64` the colon declares the effect. The function body starts on the next line. A lambda uses `=>` before either an inline or an indented body.

<!-- example: basics.voyd#blocks -->
```voyd
let total =
  let subtotal = 20
  let shipping = 3
  subtotal + shipping

// total is 23. subtotal and shipping are local to the block.
```

A trailing operator continues an expression on the next line. For example, you can break the last line above after `+` and indent `shipping` on the following line. Parentheses group expressions, as in `(2 + 3) * 4`.

Write Markdown in `///` comments immediately above a declaration, member or parameter. A blank line breaks the attachment. Use `//!` for the enclosing file or [inline module](#paths-and-imports).

### Calling functions

Write `name(arguments)` to call a function. The standard library makes common functions available automatically. For example, `assert` checks a condition. The test runner reports a failure if it is false.

<!-- example: basics.voyd#conversion -->
```voyd
test "converting a number"
  let count: i32 = 42
  let wide = to_i64(count)
  assert(wide == 42i64)
```

A call such as `text.byte_len()` asks for the length of `text` in bytes. The value before the dot is the **receiver**. A label such as `bytes:` in `text.slice(bytes: 0, len: 2)` names an argument. See [Functions](#functions) for how to declare these operations.

To split a chain across lines, start each continuation with `.` or `?.` exactly two spaces deeper than the line where the expression starts. Align all the dots, even if you leave blank lines or `//` comments between calls. The chain has the same precedence and evaluation order as on one line. For example, `?.` still skips the call and its arguments when the receiver is `None`.

<!-- example: basics.voyd#chain -->
```voyd
let name = "Hello, Voyd"
  .slice(bytes: 7, len: 4)
  .to_string()
assert(name == "Voyd")
```

Returning to the original indentation ends the chain. Inside a nested block, such as a `do` callback, indent a new chain relative to its own expression. To resume the outer chain after the callback, align the next dot with the call that opened the callback.

### Scalar types

| Type | Example | Meaning |
| --- | --- | --- |
| `i32`, `i64` | `42`, `42i64` | Signed 32-bit and 64-bit integers |
| `u32`, `u64` | `0xffff_ffffu32`, `42u64` | Unsigned 32-bit and 64-bit integers |
| `f32`, `f64` | `1.5f32`, `1.5` | 32-bit and 64-bit floating-point numbers |
| `bool` | `true`, `false` | A truth value |
| `String` | `"Ada"` | UTF-8 text |

### Numeric literals

Integer literals default to `i32` and floating-point literals to `f64`. A suffix selects a type explicitly. An expected type can also select a type for a literal that fits, as in `let n: i64 = 42`. Before applying defaults, Voyd looks for a type from another operand, range bound, array entry, branch or return value. For example, `[[], [2147483648], [1i64]]` has type `Array<Array<i64>>`. A variable that already has a type needs an explicit conversion, as in `to_i64(count)` above. Use underscores to group digits, `0x` for hexadecimal and `0b` for binary.

Integer division truncates toward zero. For example, `7 / 3` is `2` and the remainder `7 % 3` is `1`. Integer overflow and integer division by zero cause a [panic](#panics) in both debug and release builds. This includes dividing the most negative signed integer by `-1`. For intentional wraparound, `wrapping_add`, `wrapping_sub` and `wrapping_mul` keep the low 32 or 64 bits.

Unsigned integers range from zero through 4,294,967,295 for `u32` and 18,446,744,073,709,551,615 for `u64`. A decimal, hexadecimal or binary literal outside its type's range is a compile error. Arithmetic and comparisons require operands of the same type. Unsigned comparison, division and remainder use the nonnegative magnitude. Subtracting below zero panics. Unsigned integers have no unary minus.

### Conversions and bit operations

Use `to_i32`, `to_i64`, `to_u32` or `to_u64` to convert a value. These operations panic if the result is out of range. For floating-point inputs, they truncate toward zero first and reject infinities and NaN. `to_f32` and `to_f64` round to the nearest representable value with ties to even. Use `bits_u32`, `bits_i32`, `bits_u64` or `bits_i64` to preserve the bits when switching signedness at the same width. For example, `bits_u32(-1)` is `4294967295u32`.

All four integer types support `bit_and`, `bit_or`, `bit_xor` and `bit_not`. The second argument to `shift_left`, `shift_right_logical` and `shift_right_arithmetic` is an `i32` distance modulo the word width. Shifting by the width leaves the value unchanged. A distance of `-1` shifts by 31 or 63. Left and logical right shifts fill with zeros. Arithmetic right shift copies the top bit, including for unsigned values. Shifted-out bits are discarded. `count_ones`, `leading_zeros` and `trailing_zeros` return an `i32`. For an all-zero word both zero counts return its width.

### Strings

Inside double quotes, `${...}` inserts the value of an expression. Escape the dollar sign to keep the text literally.

<!-- example: basics.voyd#interpolation -->
```voyd
let name = "Ada"
let greeting = "Hello, ${name}"       // Hello, Ada
let template = "Hello, \${name}"      // Hello, ${name}
```

Voyd stores text as UTF-8. A **rune** is one Unicode scalar value. It can occupy several bytes. In the string below the precomposed `é` occupies two. A visible character can also consist of several runes.

<!-- example: basics.voyd#slices -->
```voyd
let text = "café!"
let size = text.byte_len()                       // 6
let count = text.rune_len()                      // 5
let accent = text.slice(runes: 3, len: 1)         // "é"
let same = text.slice(bytes: 3, len: 2)           // "é"
```

Both forms start counting at zero. A byte slice must start and end on rune boundaries. A `StringSlice` keeps the source text alive. Call `accent.to_string()` to view the same bytes as a string or `accent.to_owned()` to keep just the selection.

Strings and slices support `contains`, `starts_with`, `ends_with` and `split(on: separator)`. `find` returns an [optional](#optionals-and-errors) byte offset measured from the start of the text you searched. Use `Bytes` for binary data.

## Control flow

### Conditions and clauses

An `if` expression chooses a branch by testing a Boolean (`bool`). Put a colon after the condition and write the body on the same line or in an indented block. Each condition and its body form a **clause**. Compare values with `==` and `!=` for equality and inequality, or with `<`, `<=`, `>` and `>=` for order.

<!-- example: basics.voyd#conditions -->
```voyd
let n = -7
let magnitude =
  if n < 0:
    -n
  else:
    n
```

Here `magnitude` is `7`. The short form is `if n < 0: -n else: n`. Combine conditions with `and`, `or` and `not`. Both `and` and `or` skip the right operand when the left operand determines the answer.

The [`is` test](#narrowing-with-if) can also tell Voyd which kind of value you have inside a branch.

For several conditions, put `if` on its own line and align the clauses beneath it. Tests run in order and only the first matching body runs.

<!-- example: basics.voyd#clauses -->
```voyd
let n = -7
let sign =
  if
    n < 0: -1
    n > 0: 1
    else: 0
```

When you use the result, the branches must have compatible types and a final `else` must supply a fallback. When you discard the result, branches can produce different types and `else` is optional.

### Loops

A `for` loop visits each value in a sequence. Here `0..5` counts from zero through four. A `while` loop tests its condition before each iteration. Use `break` to leave the loop and `continue` to skip the rest of the current iteration.

<!-- example: basics.voyd#loops -->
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

Choose a tuple for a fixed group of positions and an array for a varying number of elements. For named fields, decide whether any value with those fields should fit (a structural type) or whether the declared type itself matters (a nominal type).

### Tuples

A tuple groups a fixed number of values, each with its own type. Positions start at zero. Use a dot to select a position or a pattern on the left of `=` to name the parts.

<!-- example: basics.voyd#tuples -->
```voyd
let user: (i32, String) = (7, "Ada")
let id = user.0
let (number, name) = user
```

### Array literals

An array holds a sequence of values with a common element type. Write the elements inside brackets, as in `[10, 20, 30]`. Its type is `Array<i32>`. The angle brackets supply a **type argument**, here the type of each element. [Collections](#collections) covers lookup, slicing and updates.

### Structural data

Use braces to group named fields. Use a dot to read a field or use braces on the left of `=` to bind several fields. Spread a value with `...` to include its fields in a new value.

<!-- example: records.voyd#spread -->
```voyd
let coordinates = { x: 3, y: 4 }
let marker = { ...coordinates, name: "A" }
let height = marker.y              // 4
let { x, y } = coordinates
let copy = { x, y }               // shorthand for { x: x, y: y }
```

A **structural type** describes the fields a value must provide. A `type` declaration gives an existing type a name. Combine requirements with `&` when you need both.

<!-- example: records.voyd#structural -->
```voyd
type XY = { x: i32, y: i32 }
type Named = { name: String }
type Landmark = XY & Named

test "structural"
  let marker = { x: 3, y: 4, name: "A" }
  let place: Landmark = marker
  let location: XY = place
  assert(location.x == 3)
```

The assignment to `location` works because `place` has both required fields. Code using `location` can rely on `x` and `y`. Its declared type gives no access to `name`. Only visible fields count toward a structural requirement.

### Nominal objects

`obj` is short for **object**. It declares a nominal type, so its name is part of its identity. Put the type name before braces to construct a value of that type.

<!-- example: invalid-point.voyd#identity -->
```voyd
type XY = { x: i32, y: i32 }

obj Point {
  x: i32,
  y: i32
}

let point = Point { x: 3, y: 4 }
let position: XY = point
let coordinates = { x: 3, y: 4 }
let other: Point = coordinates    // error, a structural value has no Point identity
```

A `Point` satisfies `XY` wherever its fields are [visible](#visibility-and-exports). A second object declaration with the same fields defines a distinct type. An alias such as `type Pixel = Point` still denotes `Point`. Objects have no base class or universal `Object` supertype. Embed a value in a field to reuse its data. [Traits](#traits) let types share behavior.

### Type spread

Use `{ ...Page }` to describe the fields of a `Page` without requiring callers to construct one. In the parameter below, `...Page` copies field declarations. In the function body, `Page { ...page }` initializes the object directly from those fields.

<!-- example: records.voyd#type-spread -->
```voyd
obj Page { file: String, title: String, body: String }
type Draft = { ...Page, body?: String }

fn add_page({ ~to pages: Array<Page>, page: { ...Page } }) -> void
  pages.push(Page { ...page })

test "type spread"
  let draft: Draft = { file: "index.html", title: "Home" }
  var pages = Array<Page>()
  add_page(to: ~pages, page: { ...draft, body: "Welcome" })
  assert(pages.at(0).body == "Welcome")
```

A type spread copies the fields visible where you write it. You can spread an object, a structural type or an intersection of these types. For a generic object like `Parcel<String>`, the copied fields use the supplied type arguments. You can also define a reusable alias with `type Fields<T> = { ...T }` and write `Fields<Page>`.

The result is structural. Each field keeps its type and optionality, so a field whose type is another object still requires that object.

Read the entries from left to right. When a name occurs in a spread and another entry, the last entry supplies the field's type and optionality. Here `body?: String` makes the draft's body optional. Two explicitly written fields with the same name are still an error.

Use `&` when both requirements must hold. For example, `Page & { body?: String }` keeps the `Page` requirement and conflicts with its required `body` field. A spread can replace that field in a new structural type.

### Generic types

A **type parameter** stands for a type chosen when you use the declaration. Declare it in angle brackets after the name. The same parameter denotes the same type throughout that use.

<!-- example: records.voyd#generics -->
```voyd
obj Parcel<T> { value: T }
type Pair<T> = (T, T)

test "generics"
  let parcel = Parcel<i32> { value: 7 }
  let pair: Pair<String> = ("left", "right")
  assert(parcel.value == 7 and pair.1 == "right")
```

Here `parcel.value` holds an integer and both positions of `Pair<String>` hold strings. A declaration can have several type parameters, separated by commas.

Ranges are generic too. Voyd infers the type of the bounds. For example, `2i64..10i64` has type `Range<i64>` and `0.5..1.5` has type `Range<f64>`.

## Unions and patterns

Use a **union** when a value has one of several possible types. Each alternative is called a **variant**. A **pattern** checks which variant you have and can give names to the data inside it.

### Combining existing objects

If the [objects](#nominal-objects) already exist, join their types with `|`. Each object can also be used on its own.

<!-- example: unions.voyd#pets -->
```voyd
obj Cat { name: String, lives: i32 }
obj Dog { name: String, breed: String }

type Pet = Cat | Dog

test "pets"
  let milo = Cat { name: "Milo", lives: 9 }
  let pet: Pet = milo
  assert(pet is Cat)
```

`pet` still holds the same kind of value, a `Cat`. Assigning it to `Pet` adds no wrapper. Even if two alternatives have identical fields, their declared names distinguish them.

### Narrowing with if

Use `is` to ask which alternative you have. When the test succeeds, Voyd knows the more specific type of that value inside the branch. This is called **type narrowing**.

<!-- example: unions.voyd#narrowing -->
```voyd
let pet: Pet = Cat { name: "Milo", lives: 9 }
let summary =
  if pet is Cat:
    "${pet.name} has ${pet.lives} lives"
  else:
    "Another pet"
```

Here `pet.lives` is valid because the test established that `pet` is a `Cat`. Outside the branch, `pet` still has the declared type `Pet`. Use [pattern matching](#matching-a-value) to cover all alternatives at once.

### Declaring new variants together

When the objects belong together, `union` declares each member as a nominal object and names their union in one place. Use `::` to qualify a member by the union's name.

<!-- example: unions.voyd#shapes -->
```voyd
union Shape
  Circle { radius: f64 }
  Square { side: f64 }
  Empty

test "shapes"
  let square: Shape::Square = Shape::Square { side: 3.0 }
  let tile: Shape = square
  let blank = Shape::Empty {}
  assert(tile is Shape::Square)
```

`Shape::Square` is an object type in its own right. `Shape` means `Shape::Circle | Shape::Square | Shape::Empty`. A variant with no fields takes empty braces when constructed.

### Widening a union

Reuse those objects to describe a smaller set of possibilities.

<!-- example: unions.voyd#widening -->
```voyd
type Solid = Shape::Circle | Shape::Square

test "widening"
  let square = Shape::Square { side: 3.0 }
  let solid: Solid = square
  let shape: Shape = solid
  assert(shape is Shape::Square)
```

Every `Solid` is a `Shape`, so the second assignment is safe. This is **widening**. Voyd can also infer `Solid` from a choice between a circle and a square.

### Carrying structural data

A union's direct alternatives must be nominal. Here `XY` is the [structural type](#structural-data) with two integer coordinates. To carry a structural value, give it a field in a named variant.

<!-- example: unions.voyd#payload -->
```voyd
union Location
  Known { coordinates: XY }
  Unknown

test "payload"
  let here = Location::Known { coordinates: { x: 3, y: 4 } }
  assert(here.coordinates.x == 3)
```

### Recursive unions

A generic union can refer to itself. Each nonempty list contains an element and a list of the same element type.

<!-- example: unions.voyd#recursive -->
```voyd
union List<T>
  Cons { head: T, tail: List<T> }
  Empty
```

### Matching a value

Write `match x` or `x.match` to choose a clause based on the value of `x`. Both forms evaluate the value once, then run the first matching clause. The header takes neither parentheses nor a colon. Each pattern takes a colon. A field name in braces binds that part of the value inside the clause.

<!-- example: unions.voyd#match -->
```voyd
let tile: Shape = Shape::Square { side: 3.0 }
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

When the union is in scope, the matched type can identify its visible variants. Importing the union also enables this contextual lookup. Voyd can infer the type arguments when only one choice fits. For example, [`Parcel<T>`](#generic-types) with `T` set to `i32` is one **specialization** of `Parcel`. If two alternatives have the same generic name, supply the distinguishing type argument.

<!-- example: unions.voyd#reading -->
```voyd
type Reading = Parcel<i32> | Parcel<String>

test "reading"
  let reading: Reading = Parcel<i32> { value: 7 }
  let text =
    match reading
      Parcel<i32> { value }: "${value}"
      Parcel<String> { value }: value
  assert(text == "7")
```

## Optionals and errors

### Absence and recoverable failure

Two standard [unions](#unions-and-patterns) capture common outcomes. Their names and variants are available automatically. These aliases show their definitions for reference. `Some` and `Ok` carry a field named `value`. `Err` carries `error`. `None` has no fields.

<!-- example: aliases.voyd#aliases -->
```voyd
type Optional<T> = Some<T> | None
type Result<T, E> = Ok<T> | Err<E>
```

Use `Optional` when a value might be absent and `Result` when the caller needs a reason for failure. You can match either union like any other. Here the expected type lets Voyd infer `String` in `Some { value: "Ada" }`.

<!-- example: optional.voyd#greeting -->
```voyd
let name: Optional<String> = Some { value: "Ada" }
let greeting =
  name.match
    Some { value }: "Hello, ${value}"
    None: "Hello"
```

A `Result<T, E>` describes success with a value of type `T` or failure with an error of type `E`. The caller decides how to recover. This complete program returns `"out of range"`. Change `120` to `80` to take the success branch.

<!-- example: percentage.voyd -->
```voyd
fn percentage(n: i32) -> Result<i32, String>
  if n < 0 or n > 100:
    return Err { error: "out of range" }
  Ok { value: n }

pub fn main() -> String
  match percentage(120)
    Ok { value }: "${value}%"
    Err { error }: error
```

Here `return` exits the function early. To pass a failure back to your own caller, use [postfix `?`](#propagating-absence-and-errors).

### Optional fields

Put `?` after a field name to let callers omit it. Reading the field produces an optional.

<!-- example: optional.voyd#profile -->
```voyd
obj Profile { nickname?: String }

test "profile"
  let anonymous = Profile {}
  let nickname = anonymous.nickname    // None
  assert(nickname is None)
```

### Providing a fallback

Use `??` to supply a fallback for an `Optional<T>` or a `Result<T, E>`. Voyd evaluates the left operand once. `Some` and `Ok` yield their value. Only `None` and `Err` evaluate the right operand, which must supply a `T`.

<!-- example: optional.voyd#fallback -->
```voyd
let nickname = Profile {}.nickname
let shown = nickname ?? "guest"
```

For example, `percentage(120) ?? 0` gives `0` and discards the error. Use `match` if you need the reason for failure. With `use std::result::unwrap_or`, you can also write `percentage(120).unwrap_or(0)`. As with any function call, Voyd evaluates the argument even on success.

### Optional chaining

Use `?.` to access a member through an optional.

<!-- example: optional.voyd#chaining -->
```voyd
let profile: Optional<Profile> = Some { value: Profile {} }
let display = profile?.nickname ?? "guest"
```

Here the profile exists but its nickname is absent, so `display` is `"guest"`. An absent profile gives the same result.

`?.` evaluates the receiver once. On `None` it skips the access, including any arguments to a member function. On `Some` it wraps the result once if needed. An already optional result stays at one level.

### Which question mark to use

| Expression | Meaning |
| --- | --- |
| `nickname?: String` | The field or parameter can be omitted. |
| `profile?.nickname` | Read the field only if the profile exists. |
| `nickname ?? "guest"` | Supply a fallback if the nickname is absent. |
| `percentage(n) ?? 0` | Use the percentage on success or zero on failure. |
| `profile?` | Unwrap the profile or [return early](#propagating-absence-and-errors) with `None`. |

### Panics

A panic ends the current computation when an assumption fails, for example on integer overflow, a failed assertion or an invalid array write. Unwinding releases active write access. Earlier writes stand. Execution cannot resume at the failed instruction.

Recovery is limited to [task and host boundaries](#tasks). A panic can occur in any function and never appears in the list of operations a caller must supply. Use `Result` for failures the immediate caller should handle.

## Functions

Start with a declaration and a call. For specific questions, jump to [argument labels](#argument-labels), [defaults](#default-arguments), [callbacks](#function-values), [methods](#methods) or [overload selection](#selecting-an-overload).

### Declarations and calls

Declare a function with `fn`. List the inputs, called parameters, in parentheses. Write the result type after `->`. Indent the body directly beneath the signature. Its last expression supplies the result.

To call a function, follow its name with the values to pass in, called arguments. Use parentheses even for an empty argument list, as in `now()`. A [trailing `do` callback](#trailing-callbacks) can start a call on its own. The parameter below accepts any value with `x` and `y` coordinates. The test shows both a [nominal object and a structural value](#types-and-values).

<!-- example: functions.voyd#arguments -->
```voyd
type XY = { x: i32, y: i32 }
obj Point { x: i32, y: i32 }

fn squared_length(p: XY) -> i32
  p.x * p.x + p.y * p.y

test "both points have the same length"
  let point = Point { x: 3, y: 4 }
  let marker = { x: 3, y: 4, name: "A" }
  assert(squared_length(point) == 25)
  assert(squared_length(marker) == 25)
```

Both calls work because the parameter asks only for the two coordinates.

Later examples add two more pieces to a signature. A `~` before a parameter grants [write access](#mutable-parameters). A colon after the parameter list introduces [effects](#effects).

### Inferring the result type

Omit the result type when the body makes it clear. The multiplication below produces an `i32`, so the result type is `i32`.

<!-- example: functions.voyd#inference -->
```voyd
fn square(n: i32)
  n * n

test "inference"
  let area: i32 = square(5)
  assert(area == 25)
```

### Single expression bodies

For a short function, `=` puts the body on the same line. The expression still supplies the result.

<!-- example: functions.voyd#short -->
```voyd
fn double(n: i32) = n * 2
```

### Returning early

Use `return` to finish a function before reaching its last expression.

<!-- example: functions.voyd#return -->
```voyd
fn nonnegative_square(n: i32) -> i32
  if n < 0:
    return 0
  square(n)
```

### Functions without a result

Use `void` when there is no useful value to return. You can write `void` as an expression where there is nothing to do.

<!-- example: functions.voyd#void -->
```voyd
fn ignore(n: i32) -> void
  void
```

Inside a loop, `break` can also occupy a position that expects `void`.

### Recursion

A function can call itself. Each call has its own parameters and local bindings. Here recursion ends when `n` is less than two.

<!-- example: functions.voyd#recursion -->
```voyd
fn fib(n: i32) -> i32
  if n < 2:
    n
  else:
    fib(n - 1) + fib(n - 2)

test "the tenth Fibonacci number"
  assert(fib(10) == 55)
```

### Argument labels

Ordinary arguments bind by position. To ask callers to supply a label, put the parameters in braces. Each label may appear once. An all-labeled call accepts labels in any order.

<!-- example: functions.voyd#labels -->
```voyd
fn area({ width: i32, height: i32 }) -> i32
  width * height

test "labels identify the dimensions"
  assert(area(width: 3, height: 4) == 12)
  assert(area(height: 4, width: 3) == 12)
```

### Passing fields together

A structural value can supply a group of ordinary labeled arguments. The field names provide the labels. Extra fields are fine.

<!-- example: functions.voyd#group -->
```voyd
let dimensions = { width: 3, height: 4, color: "red" }
area(dimensions)    // 12
```

The function receives the values of `width` and `height`. To let it change one of the original fields, use a [mutable argument](#labeled-mutable-arguments).

### Renaming a parameter

Write the external label before the name used inside the function.

<!-- example: functions.voyd#renaming -->
```voyd
fn distance({ from start: i32, to end: i32 }) -> i32
  end - start

test "measure a distance"
  assert(distance(from: 4, to: 9) == 5)
```

### Optional parameters

Put `?` after the parameter name when the body needs to know whether the caller supplied it. Inside the function, `name` has type `Optional<String>`.

<!-- example: functions.voyd#optional -->
```voyd
fn greet(name?: String) -> String
  let who = name ?? "guest"
  "Hello, ${who}"

test "greeting with or without a name"
  assert(greet() == "Hello, guest")
  assert(greet("Ada") == "Hello, Ada")
```

A labeled parameter can also be optional.

<!-- example: functions.voyd#heading -->
```voyd
fn heading({ title?: String }) -> String
  title ?? "Untitled"

test "an optional label"
  assert(heading() == "Untitled")
  assert(heading(title: "Welcome") == "Welcome")
```

### Default arguments

Use `=` on a parameter when the body should always receive a value. Here `factor` is an `i32` in both calls.

<!-- example: functions.voyd#defaults -->
```voyd
fn scale(n: i32, factor: i32 = 2) -> i32
  n * factor

test "override the scale"
  assert(scale(3) == 6)
  assert(scale(3, 4) == 12)
```

A labeled parameter can have a default too. A default can read earlier parameters.

<!-- example: functions.voyd#padded -->
```voyd
fn padded(width: i32, { margin: i32 = width / 10 }) -> i32
  width + 2 * margin

test "derive the margin from the width"
  assert(padded(100) == 120)
  assert(padded(100, margin: 5) == 110)
```

Choose either `?` or a default for each parameter. A default can ask its caller for an operation, such as reading a clock. These requests are called [effects](#effects). A default cannot refer to later parameters or write through a [mutable parameter](#mutable-parameters) while preparing the call. Mutable parameters require caller storage and cannot have defaults.

### Evaluation order

1. For a [method call](#methods), evaluate the value on the left of the dot, called the receiver, once.
2. Evaluate supplied arguments in the order written, even when labels rearrange them.
3. Evaluate only the omitted defaults, once each, in parameter order.
4. Begin any temporary write access and enter the body.

See [effects in default arguments](#effects-in-default-arguments) for a default that reads a clock only when needed.

### Generic functions

Declare type parameters after the function name. A constraint after `:` states what each type must provide. The body can use those guarantees while preserving the caller's precise type.

<!-- example: functions.voyd#generic -->
```voyd
fn rightmost<T: XY>(a: T, b: T) -> T
  if a.x > b.x: a else: b

test "generic"
  let a = Point { x: 1, y: 4 }
  let b = Point { x: 3, y: 2 }
  let chosen = rightmost(a, b)           // Point { x: 3, y: 2 }
  let same = rightmost<Point>(a, b)
  assert(chosen == b and same == b)
```

The first call infers `T` as `Point`. The second supplies it explicitly. Taking two `XY` values and returning `XY` would lose the guarantee that the result is a `Point`.

### Function values

A function type describes the accepted arguments and the result. A named function such as [`square`](#inferring-the-result-type) can be used as a value when the compiler can identify a single signature. A function passed to another function is often called a **callback**.

<!-- example: functions.voyd#callback -->
```voyd
type Transform = fn(i32) -> i32

fn twice(n: i32, transform: Transform) -> i32
  transform(transform(n))

test "apply a function twice"
  let operation: Transform = square
  assert(twice(2, operation) == 16)
```

A callback type can include optional parameters.

<!-- example: functions.voyd#optional-callback -->
```voyd
fn use_default(work: fn(limit?: i32) -> i32) -> i32
  work()
```

Here the caller can invoke `work` with no argument. [Effect inference](#effect-inference) explains the meaning of an omitted effect annotation in a callback type.

### Closures

A lambda is an unnamed function. Write its parameters before `=>` and its body after it. A lambda can keep values from the surrounding scope, forming a closure.

<!-- example: functions.voyd#closures -->
```voyd
let step = 3
let advance = (n: i32) => n + step
twice(1, advance)              // 7
twice(1, (n) => n + 3)         // 7
```

In the second call the expected function type supplies the parameter type. Closures capture ordinary values when created. [Shared storage](#shared-storage) shows how to keep a changing value across calls.

### Lambda signatures

Put an explicit result type before `=>`. A callback can ignore trailing parameters when the expected type supplies the full signature.

<!-- example: functions.voyd#signatures -->
```voyd
let increment = (n: i32) -> i32 => n + 1
let first: fn(i32, String) -> i32 = (id) => id
let constant: fn(i32, String) -> i32 = () => 0
let second: fn(i32, String) -> String = (_id, name) => name
```

### Applying a lambda after a dot

A lambda after a dot receives the value on its left.

<!-- example: functions.voyd#lambda -->
```voyd
let three = 2.(x: i32) => x + 1
```

### Trailing callbacks

A `do` clause supplies the final callback. Write `do` on the same line as the callee or the closing parenthesis. Keep ordinary arguments in parentheses. With no callback parameters, write `do:`.

<!-- example: functions.voyd#trailing -->
```voyd
let result = twice(1) do(n):
  n + 3
// result is 7
```

When the callback is the only argument, `items.each do(n): visit(n)` and `items.each() do(n): visit(n)` mean the same thing. This works for functions and methods, including calls with explicit type arguments. A name alone still refers to a value.

<!-- example: functions.voyd#each -->
```voyd
let total = Ref(0)
[1, 2, 3].each do(n):
  total.update do(~sum): sum += n
assert(total.get() == 6)
```

### Labeled callbacks

Place labeled callback clauses beneath a call with explicit parentheses. Keep `()` even when all arguments are trailing labels, as in `request()` followed by `success(value):` and `failure(error):` clauses. Each head names a callback and lists its parameters. The receiving function decides which callbacks run.

<!-- example: functions.voyd#choose -->
```voyd
fn choose(flag: bool, { yes: fn() -> i32, no: fn() -> i32 }) -> i32
  if flag:
    yes()
  else:
    no()

test "choose one callback"
  let result = choose(true)
    yes(): 1
    no(): 0
  assert(result == 1)
```

This call evaluates to `1`. The `no` body never runs.

### Returning a function

A function can return a closure. Each argument list calls one function. Here the first call captures `a` and the second supplies `b`.

<!-- example: functions.voyd#returning -->
```voyd
let add = (a: i32) => (b: i32) => a + b
let plus_one = add(1)
plus_one(2)    // 3
add(1)(2)      // 3
```

The first call finishes before Voyd evaluates the arguments to the second.

### Propagating absence and errors

The [optional and result unions](#optionals-and-errors) represent absence and recoverable failure. Use postfix `?` when a failed operation should end the innermost function or closure. On `Some` or `Ok`, the expression produces the contained value. On `None` or `Err`, the enclosing function or closure immediately returns that outcome.

<!-- example: optional.voyd#propagation -->
```voyd
fn nickname(profile: Optional<Profile>) -> Optional<String>
  let found = profile?
  found.nickname
```

Here `Profile` is the object with an [optional nickname](#optional-fields). The same rule lets a function combine several fallible steps. Suppose `read_config` returns `Result<String, FileError>` and `parse_port` returns `Result<i32, ParseError>`, with both errors defined as nominal types.

<!-- example: failure.voyd#config -->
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

<!-- example: methods.voyd#read -->
```voyd
obj Counter { value: i32 }

impl Counter
  fn read(self) -> i32
    self.value

test "read a counter"
  let clicks = Counter { value: 3 }
  assert(clicks.read() == 3)
```

### Uniform function call syntax

A visible free function can take its first positional argument from the left of a dot. This is **uniform function call syntax** (UFCS).

<!-- example: methods.voyd#dot -->
```voyd
fn doubled(counter: Counter) -> i32
  counter.read() * 2

test "two ways to call a free function"
  let clicks = Counter { value: 3 }
  assert(doubled(clicks) == 6)
  assert(clicks.doubled() == 6)
```

The function has the same permissions in either spelling. Importing a free function gives it no new access to private fields.

### Static methods

A **static method** has no `self` and belongs to the type. Call a static method through `::`.

<!-- example: methods.voyd#origin -->
```voyd
impl Point
  fn origin() -> Point
    Point { x: 0, y: 0 }

test "origin"
  let center = Point::origin()
  assert(center.x == 0)
```

### Constructors

A static method named `init` defines a constructor that you can call through the type's name.

<!-- example: methods.voyd#constructor -->
```voyd
impl Point
  fn init(n: i32) -> Point
    Point { x: n, y: n }

type Pixel = Point

test "constructor"
  let diagonal = Point(4)
  let build: fn(i32) -> Pixel = Pixel::init
  let another = build(4)
  assert(another == diagonal)
```

Braces always initialize fields directly where visibility permits. With no declared `init`, the labeled call `Point(x: 3, y: 4)` also works. Once an `init` exists, parenthesized construction selects among the declared constructors. An alias retains the underlying type's constructors and static members.

### Generic methods

A generic implementation and an individual method can each introduce type parameters. Here `T` belongs to the [parcel](#generic-types) and `U` describes what the callback produces.

<!-- example: methods.voyd#map -->
```voyd
impl<T> Parcel<T>
  fn of(value: T) -> Parcel<T>
    Parcel<T> { value }

  fn map<U>(self, transform: fn(T) -> U) -> Parcel<U>
    Parcel<U> { value: transform(self.value) }

type IntParcel = Parcel<i32>

test "map"
  let answer = IntParcel::of(21).map((n) => n * 2)
  // answer.value is 42
  assert(answer.value == 42)
```

### Overloading

An overload is another function with the same name and a distinguishable argument list. Argument types, labels and arity (the number of arguments) can distinguish calls.

<!-- example: methods.voyd#overloads -->
```voyd
fn size(n: i32) -> i32
  n

fn size({ width: i32, height: i32 }) -> i32
  width * height

test "choose by argument list"
  assert(size(4) == 4)
  assert(size(height: 3, width: 4) == 12)
```

### Operator methods

Quote an operator name in its declaration. Operand count distinguishes prefix negation from subtraction.

<!-- example: methods.voyd#operators -->
```voyd
impl Point
  fn '-'(self) -> Point
    Point { x: -self.x, y: -self.y }

  fn '-'(self, other: Point) -> Point
    Point { x: self.x - other.x, y: self.y - other.y }

test "operators"
  let p = Point { x: 3, y: 4 }
  let reflected = -p         // Point { x: -3, y: -4 }
  let zero = p - p           // Point { x: 0, y: 0 }
  assert(zero.x == 0 and reflected.y == -4)
```

Quoted names also work in ordinary calls. For example, a function named `'..'` can be called as `'..'()`, and `'is'` can name a function independently of the `is` test.

### Resolving a call

A [trait](#traits) is a named set of operations a type can implement. It adds a second source of methods to the ones declared directly on a type.

For `value.f(args)`, search in order. Use the first group with an applicable argument list.

1. Methods defined directly on the type.
2. Methods provided by its traits.
3. Visible free functions through UFCS.

Public methods declared with a nominal type travel with the type. An `impl` in another module can extend that type. To use those extensions, import their module, an item it defines or its `all` namespace. Standard library methods are available on the corresponding built-in types. Lookup uses the module where the call is written, including inside a generic body. Adding a specialized `iter` to an application can affect that application's loops while leaving loops inside its dependencies unchanged.

Selecting a trait explicitly or calling through a declared bound keeps the selected requirement when specializing a generic function. The [equality and hashing traits](#equality-and-hashing) determine how dictionaries compare keys throughout the program.

The receiver and arguments must fit the parameter types, labels and arity, accounting for defaults. Here is another method on [`Counter`](#methods). A method with the right name can still leave room for a free function.

<!-- example: methods.voyd#resolution -->
```voyd
impl Counter
  fn pick(self, n: i32) -> i32
    self.value + n

fn pick(counter: Counter, enabled: bool) -> i32
  if enabled: counter.value else: 0

test "select an applicable call"
  let c = Counter { value: 20 }
  assert(c.pick(2) == 22)       // the method
  assert(c.pick(true) == 20)    // the free function
```

For a direct call such as `pick(c, true)`, start with the visible functions of that name. To select a particular trait, use [qualified dispatch](#choosing-a-receiver).

### Selecting an overload

Within the chosen group, prefer a more specific argument match. An exact concrete type wins over an unconstrained type parameter. Inside a generic function, a known `Array<T>` argument matches an `Array<T>` parameter more closely than a conversion to `Sequence<T>`, the [trait for iterable values](#iteration). A unique implementation of `Sequence<T>` can also supply the type of an element to a callback.

<!-- example: methods.voyd#selection -->
```voyd
fn kind<T>(item: T) -> String
  "other"

fn kind(item: i32) -> String
  "integer"

test "prefer the concrete type"
  assert(kind(7) == "integer")
  assert(kind("seven") == "other")
```

The candidate must accept the whole argument list in one call. A remaining tie is an error. Import order, expected result, effects and mutability cannot break it. Declarations cannot differ solely by result type, effects or mutability.

A structural argument with both `url` and `timeout` fits both `{ url: String }` and `{ url: String, timeout: i32 }`. A single function with a default timeout often expresses the intent more clearly.

### Checking the selected call

An expected result type can fill in missing generic arguments after selection.

<!-- example: methods.voyd#context -->
```voyd
let items: Array<String> = Array()
```

Here the annotation tells the array constructor to use `String`. The compiler also checks [write permission](#mutable-parameters) and [effects](#effects) on the selected call. A failed check ends the search. For example, a matching method that needs write access wins even on an immutable binding, where the call fails.

## Mutation and sharing

Use `var` to change your own value. Use `~` to let a function change it for the duration of a call. Use `Ref` when several parts of the program need to keep sharing changes. [Try a score update](/playground?example=values) to see the first two together.

### What a copy means

When you assign an ordinary value, you get an independent value. The same rule applies when passing an ordinary argument, returning a value, storing it in a field or capturing it in a closure.

<!-- example: mutation.voyd#copy -->
```voyd
obj Counter { value: i32 }

test "a closure keeps the original value"
  let original = Counter { value: 1 }
  var current = original
  let saved = () => current.value
  current.value = 8

  assert(original.value == 1)
  assert(saved() == 1)
  assert(current.value == 8)
```

The [closure](#closures) `() => current.value` takes no arguments. It captured the value of `current` when it was created. Reading the saved value again never repeats the expression that produced it. The compiler can share physical storage until a write requires the values to diverge. The observable results must stay the same.

| Where the value comes from | Read fields | Write fields | Replace the whole value |
| --- | --- | --- | --- |
| `let`, ordinary parameter or `self` | Yes | No | No |
| `var` | Yes | Yes | Yes |
| `~` parameter or `~self` | Yes | Yes, for the caller | Yes, for the caller |

Field visibility still applies. Use `var` for a writable local. A compound assignment such as `count += 1` reads the current value, adds one and writes it back. Likewise, `count -= 1` subtracts one. Tuple assignment evaluates the entire right side before writing either destination, so `(a, b) = (b, a)` swaps two writable values.

### Mutable parameters

A parameter `~x: T` gives the function exclusive access to the caller's storage for the duration of the call. Pass that storage with `~x`. A method spells a mutable receiver `~self`. This example reuses [`Counter`](#what-a-copy-means). Dot syntax supplies the receiver's `~` implicitly, including [free functions called with a dot](#uniform-function-call-syntax).

<!-- example: mutation.voyd#transfer -->
```voyd
fn transfer(~source: Counter, ~target: Counter, amount: i32) -> void
  source.value -= amount
  target.value += amount

test "transfer between separate counters"
  var a = Counter { value: 10 }
  var b = Counter { value: 0 }
  transfer(~a, ~b, 2)
  a.transfer(~b, 2)
  assert(a.value == 6 and b.value == 4)
  // a.transfer(~a, 2) would lend a twice.
```

The receiver is the only argument with an implicit marker. Like any other writable argument, it must come from writable storage. Inside a method taking `~self` and `~target`, forward both permissions with `transfer(~self, ~target, amount)`. You can forward the access during the call. You cannot store it, capture it in a closure or return it.

### Labeled mutable arguments

The label tells the function which parameter to fill. The `~` tells it exactly where to write.

<!-- example: mutation.voyd#increment -->
```voyd
fn increment({ ~value: i32 }) -> void
  value += 1

test "lend a field"
  var stats = { value: 3 }
  increment(value: ~stats.value)
  assert(stats.value == 4)
```

Compare that call with an ordinary labeled parameter.

<!-- example: mutation.voyd#next -->
```voyd
fn next({ value: i32 }) -> i32
  value + 1

test "pass a field by value"
  let stats = { value: 4 }
  assert(next(stats) == 5)
  assert(stats.value == 4)
```

`next(stats)` reads the field to fill the parameter. `increment(value: ~stats.value)` lends the field itself. Passing `stats` alone supplies its fields as values, so `increment(stats)` would leave the compiler without permission to change them.

### Exclusive access

Mutable access begins after [argument and default evaluation](#evaluation-order). This permits an argument to read the current receiver before the method changes it. During the call there must be no independent access to the same storage, including through a callback or handler.

Separate fields can be updated independently. After a mutable call returns, the caller can read or change the storage again. An assignment must preserve changes to sibling fields made while computing its right side.

<!-- example: mutation.voyd#exclusive -->
```voyd
fn compute(~right: i32) -> i32
  right = 7
  9

test "preserve both writes"
  var pair = { left: 0, right: 0 }
  pair.left = compute(~pair.right)
  assert(pair.left == 9 and pair.right == 7)
```

If only a collection can tell whether two indices are distinct, use its [`with_pair` method](#updating-two-elements).

### Matching writable storage

A mutable parameter requires the exact storage type after expanding aliases. Here `XY` is short for `{ x: i32, y: i32 }`. To see why, compare these functions.

<!-- example: mutation.voyd#reset -->
```voyd
type XY = { x: i32, y: i32 }

fn replace(~p: XY) -> void
  p = { x: 0, y: 0 }

fn reset<T: XY>(~p: T) -> void
  p.x = 0
  p.y = 0

test "preserve extra fields"
  var pin = { x: 3, y: 4, name: "A" }
  reset(~pin)
  assert(pin.name == "A")
  // replace(~pin) would allow a replacement without name.
```

An ordinary `XY` parameter can read `pin`. A `~XY` parameter could replace it with something that has no `name`. The generic version keeps the original type `T`. Each field write must still be valid for its actual field type. Permission to read a field as a wider type gives no permission to store every value of that wider type.

The same rule excludes passing a single variant as a writable union or a concrete object as a writable [trait object](#trait-objects).

### Chaining

A method taking `~self` can declare `-> ~self` to let the next call continue with the same receiver. Its body finishes like a `void` method. It cannot redirect the chain to another value or produce a mutable reference you can keep.

<!-- example: mutation.voyd#add -->
```voyd
impl Counter
  fn add(~self, n: i32) -> ~self
    self.value += n

test "update the same counter"
  var counter = Counter { value: 1 }
  counter.add(2).add(3)
  assert(counter.value == 6)
  counter.add(counter.value)
  assert(counter.value == 12)
```

The last call reads `6` before the write begins. A free function taking `~x` keeps its declared result even when called with a dot. Only a method taking `~self` can promise this chaining behavior.

A dictionary, `Dict<K, V>`, associates keys of type `K` with values of type `V`. Its `set` method inserts or replaces an entry. A chain can build a fresh temporary or update existing storage.

<!-- example: mutation.voyd#dictionary -->
```voyd
let scores = Dict<String, i32>().set("Ada", 3).set("Lin", 4)

var updated = scores
updated.set("Ada", 5).set("Sam", 1)
let snapshot = updated
updated.set("Ada", 8)
```

Ada's score is now 3 in `scores`, 5 in `snapshot` and 8 in `updated`. Chaining itself requires no intermediate dictionary copy. Preserving an earlier value that is still in use may require a copy on a later write.

### Capturing a changing local

A closure can read a snapshot of a `var`, as in the [counter example](#what-a-copy-means). To see later changes from the same closure, capture a `Ref`.

### Shared storage

Use `Ref<T>` when multiple holders should observe the same changes. Copying a `Ref` preserves the identity of its storage. Its binding can be a `let`. Call `get()` to read a value and `update()` to give a callback temporary access to the contents. The [`do` block](#trailing-callbacks) below is that callback. Its `~value` parameter lends it the stored integer.

<!-- example: mutation.voyd#shared -->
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

<!-- example: mutation.voyd#conflict -->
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

A **module** groups declarations under a path. A **package** chooses which names other packages can use. Most programs start with a file for `main` and add modules as they grow.

### Files and paths

A file's location determines its module path. With `src/main.voyd` and `src/geometry.voyd` side by side, the path from the source root to the second module is `src::geometry`. Starting at `self::` in `main.voyd` would look underneath `main`. For a first two-file program, save these files under the same `src` directory.

<!-- example: modules/geometry.voyd -->
```voyd
// src/geometry.voyd
pub fn area(width: i32, height: i32) -> i32
  width * height
```

<!-- example: modules/main.voyd -->
```voyd
// src/main.voyd
use src::geometry::area

pub fn main() -> i32
  area(6, 7)
```

Run `node apps/cli/bin/vt.js run src/main.voyd` from the repository root to get `42`. Removing `pub` from `area` makes the import fail. The playground accepts a single file, so use the CLI or [SDK](sdk.md#choosing-source-files) for multiple modules.

### Visibility and exports

Each file defines a module. Module declarations are private by default. Use `pub` to export a type, free function, constant or nested module. Use `use` to import a name and `pub use` to re-export it. A package exposes its public names through `pkg.voyd`.

Object fields and methods in `impl Type` inherit the type's visibility. This includes static methods and constructors. On a `pub obj`, mark a field `priv` or a method `priv fn` to keep it private to its declaring module. Separate field declarations with commas or put each on its own line.

<!-- example: visibility.voyd#person -->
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

<!-- example: visibility.voyd#handle -->
```voyd
obj Handle { priv id: i32, pub value: i32 }

impl Handle
  pub fn valid(self) -> bool = self.id > 0

pub fn open() -> Handle = Handle { id: 1, value: 42 }
```

Callers can read `open().value` and call `open().valid()`. They cannot import `Handle` or access `id`. Structural record fields are always public.

To turn a group of modules into a library, use `pub use` in `src/pkg.voyd` to choose which names a package exports. Here is a separate geometry library with two files.

<!-- example: library/geometry.voyd -->
```voyd
// src/geometry.voyd
pub obj Point { x: i32, y: i32 }

pub fn origin() -> Point
  Point { x: 0, y: 0 }

pub fn internal_scale() -> i32
  10
```

<!-- example: library/pkg.voyd -->
```voyd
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

<!-- example: visibility.voyd#limits -->
```voyd
mod limits
  pub let max_items = 100
```

## Traits

### Declaring a trait

A trait describes behavior that different types can provide. A function that only needs a description can accept any value that implements `Describe`. Write each required method signature under `trait`. The parameter `self` stands for the value that provides the method.

<!-- example: traits.voyd#describe -->
```voyd
trait Describe
  fn describe(self) -> String
```

### Implementing a trait

Use `impl Trait for Type` to supply the bodies. Here `self` is a `User`.

<!-- example: traits.voyd#user -->
```voyd
obj User { name: String }

impl Describe for User
  fn describe(self) -> String
    self.name

test "describe a user"
  let user = User { name: "Ada" }
  assert(user.describe() == "Ada")
```

The implementation promises the same kind of access to `self` as the trait. This one only reads the user. It also promises to need no extra operations from the caller. See [trait method effects](#trait-method-effects) for declaring such requirements.

### Trait objects

Use a trait as a parameter type when the function only needs the behavior it promises. A **trait object** packages a value with the implementation to call at runtime.

<!-- example: traits.voyd#team -->
```voyd
obj Team { title: String }

impl Describe for Team
  fn describe(self) -> String
    self.title

fn caption(item: Describe) -> String
  item.describe()

test "choose a description at runtime"
  let user = User { name: "Ada" }
  assert(caption(user) == "Ada")
  assert(caption(Team { title: "Research" }) == "Research")
```

Both calls enter the same function. The value stored in `item` selects which `describe` runs. This is **dynamic dispatch**.

### Constraining a type parameter

Use `T: Describe` to keep the concrete type. Here the first item in the returned pair has the same concrete type as the argument.

<!-- example: traits.voyd#tagged -->
```voyd
fn tagged<T: Describe>(item: T) -> (T, String)
  (item, item.describe())

test "keep the type of the author"
  let user = User { name: "Ada" }
  let (author, label) = tagged(user)
  assert(author.name == "Ada" and label == "Ada")
```

### Combining fields and behavior

A function may need both a method and a field. Join the two requirements with `&`.

<!-- example: traits.voyd#article -->
```voyd
obj Article { id: i32, title: String }

impl Describe for Article
  fn describe(self) -> String
    self.title

fn index_entry<T: Describe & { id: i32 }>(item: T) -> String
  "${item.id} / ${item.describe()}"

test "index an article"
  let article = Article { id: 7, title: "Voyd" }
  assert(index_entry(article) == "7 / Voyd")
```

`Describe` guarantees the call to `describe()`. The structural constraint guarantees access to `id`. A `User` satisfies only the first requirement.

### Trait dependencies

A trait can require another trait on the same receiver. Combine several dependencies with `&`.

<!-- example: traits.voyd#labeled -->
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

<!-- example: traits.voyd#greeting -->
```voyd
trait Greeting
  fn greet(self) -> String
    "Hello"

impl Greeting for User
  fn greet(self) -> String
    "Hello, ${self.name}"
```

### Static requirements

A method without `self` is called on a type. This example uses [`Point`](#nominal-objects). A generic function can use it through a constrained type parameter.

<!-- example: traits.voyd#origin -->
```voyd
trait Origin
  fn origin_value() -> Point

impl Origin for Point
  fn origin_value() -> Point
    Point { x: 0, y: 0 }

fn start<T: Origin>() -> Point
  T::origin_value()

test "start at the origin"
  assert(start<Point>() == Point { x: 0, y: 0 })
```

### Generic traits

A trait can take a type argument. In this example the argument determines what `unpack` returns.

<!-- example: traits.voyd#unpack -->
```voyd
trait Unpack<T>
  fn unpack(self) -> T
```

### Generic implementations

An implementation can cover a whole family of types. Declare its parameters immediately after `impl`.

<!-- example: traits.voyd#parcels -->
```voyd
impl<T> Unpack<T> for Parcel<T>
  fn unpack(self) -> T
    self.value

test "unpack two kinds of parcel"
  assert(Parcel<i32> { value: 7 }.unpack() == 7)
  assert(Parcel<String> { value: "Hi" }.unpack() == "Hi")
```

The receiver must be a [`Parcel`](#generic-types). Its type argument supplies `T`.

### Blanket implementations

A blanket implementation applies to every type satisfying a constraint. Here the receiver can be any type that implements `Describe`.

<!-- example: traits.voyd#blanket -->
```voyd
trait Quoted
  fn quoted(self) -> String

impl<T: Describe> Quoted for T
  fn quoted(self) -> String
    "[${self.describe()}]"

test "quote any description"
  let user = User { name: "Ada" }
  assert(user.quoted() == "[Ada]")
  assert(Team { title: "Research" }.quoted() == "[Research]")
```

Adding `Describe` to another type automatically makes `quoted` available to it.

### Overloaded trait methods

Trait methods follow the ordinary overload rules. The argument selects a signature, then the receiver supplies its implementation.

<!-- example: format.voyd#trait -->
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

test "pick an overload"
  let format: Format = Plain {}
  assert(format.show(7) == "#7")
  assert(format.show("seven") == "seven")
```

The same overloads are available as [contextual operations](#overloaded-operations).

### Mutating a trait object

A mutable method changes the value held by the receiving binding. A copy keeps its original value.

<!-- example: traits.voyd#resize -->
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

test "resize one copy"
  var tile: Resizable = Tile { width: 8 }
  let saved = tile
  tile.resize(16)
  assert(saved.size() == 8 and tile.size() == 16)
```

A parameter `~item: Resizable` could replace the whole value with a different implementation. It therefore requires storage declared as `Resizable`. A variable declared as `Tile` can call its own `resize` method directly.

### Implementation coherence

For any given trait and target, at most one implementation may apply. A package must own the trait or the nominal target, even for internal use. A transparent alias grants no new ownership. A package can implement its own trait for a tuple or a named union as well as for an object.

A type can have multiple extension blocks. The blanket implementation above already supplies `Quoted` for `User`. A second `impl Quoted for User` would overlap it.

### Equality and hashing

Equality determines when two values compare equal. A hash helps a dictionary or set find candidate matches quickly. Voyd can derive equality from the components of a value or use a custom implementation. It derives hashing separately. Records, tuples, unions, arrays and fixed arrays can derive it when their components support it. Dictionaries, sets and deques have no automatically derived hash.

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

<!-- example: traits.voyd#key -->
```voyd
obj AccountKey { id: i32, label: String }

impl Eq<AccountKey> for AccountKey
  fn eq(self, { other: AccountKey }) -> bool
    self.id == other.id

impl Hash<AccountKey> for AccountKey
  fn hash(self, { into: std::traits::Hasher }) -> void
    self.id.hash(into: into)
```

Two `AccountKey` values with the same `id` designate one dictionary entry even if their labels differ. For an existing byte representation, `into.write(bytes: data)` accepts `Bytes` or an array of `i32` values in the range 0 through 255.

For floating-point keys, `Dict` and `Set` treat `0.0` and `-0.0` as one key. All NaNs of the key type also designate one key. This rule applies to floating-point fields in derived keys. Ordinary floating-point comparison still gives `false` for `nan == nan`.

<!-- example: traits.voyd#nan -->
```voyd
let nan = 0.0 / 0.0
var readings = Dict<f64, i32>()
readings.set(0.0, 1).set(-0.0, 2)
readings.set(nan, 3).set(-nan, 4)
assert(readings.len() == 2)
assert((readings[nan] ?? 0) == 4)
```

## Declarative derivations

A derivation adds ordinary methods to a named object or nominal union. A library supplies a template, and you select it on the declaration with `@derive`. The compiler fills in the type, fields and variants before checking the implementations. No Voyd code runs during this step.

### Using Debug

Import `Debug` once to bring both the trait and its derivations into scope. Call the resulting method like any other.

<!-- example: derivations.voyd#use -->
```voyd
use std::debug::Debug

@derive(Debug)
obj Note { id: i32, title: String }

test "inspect a note"
  let note = Note { id: 42, title: "Hello" }
  assert(note.debug() == "Note { id: 42, title: \"Hello\" }")
```

`std::debug::Debug` includes implementations for signed and unsigned integers, floats, booleans, strings, string slices, arrays and optionals. It quotes strings, escapes quotes and backslashes and writes ASCII control bytes below 32 as `\u00xx`. Arrays use brackets, and optionals show `Some(value)` or `None`. A nested value uses its own `Debug` implementation. An object with no included fields prints just its name. A union prints the active variant and its included payload.

Debug skips fields explicitly marked `priv`. This includes the distinction between an unmarked field of a private object, which is shown, and a field explicitly marked `priv`, which is omitted. For secrets in other fields, implement `Debug` by hand and redact them. Debug produces text for people. Its layout can change. Recursive values are formatted at runtime, with no cycle detection or depth truncation. Write a bounded formatter for very deep or shared data.

Use one attribute with comma-separated names. Import names through `use`, rename with `as` and re-export with `pub use`. For instance, after `use std::debug::Debug as Show`, write `@derive(Show)`. A module can declare a trait and one derivation of the same name per target kind with matching visibility. A name in the attribute selects the matching template. In a trait position it selects the trait. The declarations can appear in either order.

### Writing a template

A `derive` declaration names the template, target kind and a local name for the complete target type. Use `pub derive` to share it. Its indented body contains one or more `impl` blocks for that target. An inherent implementation uses `impl T`. Each `each` repeats a block over a finite list in declaration order.

<!-- example: derivations.voyd#fields -->
```voyd
pub derive Names for obj T
  impl T
    fn names(self) -> String
      var parts = Array<String>()
      each field in T.exposed_fields:
        parts.push($field.name)
      $T.name + ": " + parts.join(separator: ", ")

@derive(Names, Debug)
obj Pair<A, B, Tag> { first: A, second: B, priv token: String }

test "declaration order and a phantom parameter"
  let pair = Pair<i32, bool, Note> { first: 1, second: true, token: "secret" }
  assert(pair.names() == "Pair: first, second")
  assert(pair.debug() == "Pair { first: 1, second: true }")
```

Here `$field.name` and `$T.name` become string literals. For `Pair` the compiler emits two `parts.push` calls. Only the calls and the join execute at runtime. Each repetition has its own local scope and can update a variable declared outside the repetition. An empty list generates nothing.

### Structural metadata and substitution

The names `T`, `V`, `field` and `P` below are local to the template. Choose different names freely. A nested repetition must introduce a fresh binding. Only the following structural queries are available. They expose the declaration as written, without traversing the types of its fields.

| Form | Result |
| --- | --- |
| `T.fields` | All fields of an object |
| `T.variants` | All variants of a nominal union |
| `V.fields` | Payload fields of a variant, possibly empty |
| `T.exposed_fields`, `V.exposed_fields` | The same fields excluding explicit `priv` declarations |
| `T.parameters` | Declared type parameters, including unused ones |
| `T` in a type position | The complete applied type with its own type arguments |
| `$V`, `T::$V` | The variant type in a pattern, type test or constructor |
| `$P`, `$P.type` | The corresponding type parameter |
| `$field.type` | The declared field type, with its original module and generic bindings |
| `$T.name`, `$V.name`, `$field.name`, `$P.name` | A string literal containing the declared name |
| `$field.optional` | A boolean literal for the `?` flag, separate from `$field.type` |
| `$field.visibility` | The effective visibility, `"pub"` or `"priv"` |
| `self.$field` | A selection of the corresponding field |
| `fn $field(...)` | A method with the field's name |
| `fn $snake_case(V.name)(...)` | A method with ASCII capitals lowercased and word boundaries separated by underscores, such as `HTTPError` to `http_error` |

Use an ordinary `if` on a substituted literal for a runtime condition. Both branches must type-check. Names generated for methods must be valid identifiers. Two different names in the same repetition cannot map to the same method name through `$snake_case`, even if their payload types differ. Arbitrary string operations cannot produce identifiers, types or code.

### Library attributes

A library can describe data for a derivation with `attribute`. Choose one target from `obj`, `union`, `variant` or `field`. Fields can belong to objects or union variants. Use `pub` to export the declaration. Put an application before the annotated name or declaration, including any visibility modifier. Always write parentheses, even for a marker like `@skip()`.

<!-- example: derivations.voyd#attributes -->
```voyd
pub attribute rename(name: String) on field
pub attribute skip() on field

pub derive Describe for obj T
  requires Debug
  impl T
    fn describe(self) -> String
      var parts = Array<String>()
      each field in T.exposed_fields where not field.has(skip):
        let name = $field.attr(rename)?.name ?? $field.name
        parts.push(name + ": " + self.$field.Debug::debug())
      parts.join(separator: ", ")

@derive(Describe)
pub obj Account<A, B> {
  @rename("user_id")
  id: A,
  name: String,
  @skip()
  internal: B
}

obj Secret {}

test "skip a field without Debug"
  let user = Account<i32, Secret> { id: 42, name: "Ada", internal: Secret {} }
  assert(user.describe() == "user_id: 42, name: \"Ada\"")
```

An attribute accepts positional and labeled parameters with literal defaults. Use `String`, `bool`, signed `i32` or one-dimensional `Array` of any one of these scalar types. An empty array gets its element type from the parameter. Omit a defaulted argument or supply a literal of the declared type. Expressions, interpolation, nested arrays and identifiers as values are errors. The compiler checks applications and defaults even when no template reads them. Unused attributes have no runtime effect. An attribute path can contain up to 1,024 UTF-8 bytes. The compiler accepts at most 64 parameters or arguments and 4,096 elements per array.

Import attributes with ordinary `use`, including qualification, aliases, wildcard imports and re-exports. For example, `use src::labels::{ Captions, caption as label }` lets you write `@label("Save")`. A template resolves names in its own module. Two aliases of one attribute count as the same declaration and cannot both annotate one item. Distinct declarations may have the same spelling. The compiler reserves `@voyd::` and its existing short names `derive`, `intrinsic`, `external`, `effect`, `capability`, `operation` and `text`. For example, `@voyd::derive(Describe)` and `@derive(Describe)` are equivalent.

| Template form | Result |
| --- | --- |
| `$field.has(skip)` | A boolean literal indicating presence |
| `$field.attr(rename).name` | The supplied argument or its default. Missing `@rename` is an error |
| `$field.attr(rename)?.name` | An `Optional<String>` containing the argument or default, or `None` when absent |
| `each field in T.fields where field.has(skip):` | Expand only for fields carrying `@skip()` |
| `each V in T.variants where not V.has(caption):` | Expand only for variants without `@caption` |

The same projections work on `$T`, `$V` and field bindings for attributes of the corresponding kind. Optional access still requires an existing declaration and parameter. Ordinary Voyd evaluates the fallback in `??`. Only `where` filters out syntax before checking. Use a single presence test on the current binding with an optional `not`. Filters preserve declaration order, never restore private fields to `exposed_fields`, and apply equally to repeated methods, statements and match arms. A filtered match must still cover every case.

A template can require an attribute on every member of a direct structural query. Missing metadata is reported at the offending declaration. You can combine these requirements with one generic requirement.

<!-- example: derivations.voyd#requirements -->
```voyd
pub attribute caption(text: String, { tags: Array<String> = [] }) on variant

pub derive Captions for union T
  requires V in T.variants: @caption
  impl T
    fn captions() -> Array<String>
      var labels = Array<String>()
      each V in T.variants:
        labels.push($V.attr(caption).text)
      labels

@derive(Captions)
union Action
  @caption("Save", tags: ["edit"])
  Save
  @caption("Close")
  Close

test "every action has a caption"
  assert(Action::captions() == ["Save", "Close"])
```

The compiler treats strings as opaque data. The library owns any meaning of a caption, a path, or a relationship between values. Check such conventions in ordinary code or tests.

### Deriving a trait implementation

Write `impl Trait for T`. This teaching example implements the standard equality trait explicitly. Qualifying `std::traits::Eq` distinguishes it from a standalone template named `Eq` in the current module.

<!-- example: derivations.voyd#eq -->
```voyd
pub derive Eq for obj T
  requires P: std::traits::Eq<P>
  impl std::traits::Eq<T> for T
    fn eq(self, { other: T }) -> bool
      each field in T.fields:
        if self.$field != other.$field:
          return false
      true
```

Most applications should keep Voyd's [automatic equality and hashing](#equality-and-hashing). A generated trait implementation counts as an explicit implementation. Its author is responsible for consistency with hashing. Custom equality without a compatible hash can degrade collection performance. In particular, do not substitute ordinary floating-point comparisons for the key policy used by collections.

#### Generic bounds

The implementation inherits the target's type parameters and bounds. Put one generic `requires` clause before the implementations to require an additional trait on the parameters used in declared field types. For example, `requires Debug` gives `Pair` the equivalent of `impl<A: Debug, B: Debug, Tag> Debug for Pair<A, B, Tag>`. The form `requires P: Trait<P>` binds `P` separately for each such parameter. It can express a trait like `Eq` whose argument is the parameter itself.

The check looks inside nested type arguments, including recursive uses, and across union payloads. If the template never requests `.fields`, parameters used only in explicit `priv` fields are skipped. Parameters absent from field types receive no extra bound. This rule is conservative. It can constrain a parameter used inside a wrapper even if the wrapper ignores that argument. It does not infer arbitrary constraints from method bodies. The actual operations on concrete fields, optional values and specialized generic types must still type-check.

With metadata filters the compiler takes the union of fields selected by all field queries, including forwarded parameter lists. A nested query sees only the selected variants. A template that filters variants without querying fields uses their exposed payloads. In the example above, `Describe` adds `Debug` to `A` alone. If another selected field used `Array<B>`, then `B` would need `Debug` too.

### Generating methods and forwarding payloads

Repeat entire methods in an `impl` to create one per variant. This library defines a `Post<M>` operation and generates associated functions that deliver a message.

<!-- example: derivations.voyd#messages -->
```voyd
pub trait Post<M>
  fn send(self, message: M) -> void

fn post<M>(message: M): Post<M> -> void
  Post<M>::send(message)

pub derive Messages for union T
  impl T
    each V in T.variants:
      fn $snake_case(V.name)($params(V.fields)): Post<T> -> void
        post<T>(T::$V { $args(V.fields) })
```

`$params(V.fields)` inserts labeled parameters with the fields' types and optional flags. `$args(V.fields)` forwards those same bindings by label inside a call or object literal. Both accept `T.fields` on an object. A fieldless variant gives an empty parameter list and an empty constructor. A forwarded list must have a matching parameter list in the same method. These two forms cover list repetition without introducing separators, arbitrary token insertion or new capture rules.

`post<T>` explicitly selects the whole union. For `Msg::edited(text: "Hello")` the generated body calls `post<Msg>(Msg::Edited { text })`. Its effect is `Post<Msg>`. The private helper comes from the template's module. A same-named function in the application module cannot replace it. Payload bindings are distinct from template locals even if their names coincide.

### Repeating match arms

Inside `match`, repeat a complete pattern and body. An outer variant binding remains available to a nested field repetition. Use `if other is $V` to narrow a second union in that arm.

<!-- example: derivations.voyd#arms -->
```voyd
pub derive Names for union T
  impl T
    fn names(self) -> String
      match self
        each V in T.variants:
          $V:
            var parts = Array<String>()
            each field in V.fields:
              parts.push($field.name)
            $V.name + "(" + parts.join(separator: ", ") + ")"
```

Combine these templates on a single union and handle the generated calls with an ordinary operation clause.

<!-- example: derivations.voyd#calls -->
```voyd
@derive(Messages, Names, Debug)
union Msg
  Delete
  Edited { text: String }
  ViewNote { note: Note }

test "deliver a message"
  let log = Ref(Array<String>())
  try
    Msg::delete()
    Msg::edited(text: "Hello")
    Msg::view_note(note: Note { id: 1, title: "A" })
  Post<Msg>::send(tail, message):
    log.update() do(~lines):
      lines.push(message.names() + " = " + message.debug())
    tail()
  assert(log.get().at(0) == "Delete() = Delete")
  assert(log.get().at(1) == "Edited(text) = Edited { text: \"Hello\" }")
  assert(log.get().at(2) == "ViewNote(note) = ViewNote { note: Note { id: 1, title: \"A\" } }")
```

### Inspecting and troubleshooting

Run `voyd expand src/main.voyd` to check a project and print expanded implementations with their originating modules and templates. The display makes substituted identifiers, labels and effect annotations visible. It is an inspection view. It does not reconstruct imports, comments or every possible source spelling. An empty result means no implementations were generated.

The editor follows attribute applications, requirements, filters and projections to their declarations. Rename an imported alias to update its local uses. Rename the declaration to keep independently chosen aliases. You can also complete a name inside `@derive(...)` or a method after `.` or `::`. Hover over a generated method for its signature and origin. Follow a call to the application or the field or variant that supplied its name, then follow the derivation name to its definition. Use Find References on a generated call. Edit the template or declaration to change the generated name.

Template syntax errors point into the definition. Substitution errors point to the application, and field operations can report errors on the corresponding field. For a missing implementation, check the field's concrete type and its trait implementations. A conflicting implementation or duplicate signature is an error. Remove one application or supply the implementation by hand. Type aliases, structural record aliases and union aliases cannot host applications.

### Limits and security

Only original applications expand. A template cannot declare another template, add an attribute or apply itself recursively. It cannot read files, invoke host services, call Voyd code or run handlers during expansion. Generated code is ordinary runtime code with normal visibility, type, access, effect and grant checks. Review libraries before using their generated methods. Like handwritten code in the annotated type's module, a method can access that type's private fields, including through `.fields`.

The compiler allows at most eight nested structural repetitions and checks expression nesting at depth 128. Each application has a budget of 16,384 syntax nodes and 100,000 work units. A linked project shares 1,000,000 work units and 2,048 generated methods. Work includes declaration extents, visits, substitutions, name and type bytes, and each nested iteration. Metadata lookups, required checks, rejected items, array elements and literal bytes count every time they are used. Attribute paths are limited to 1,024 UTF-8 bytes, signatures and applications to 64 parameters or arguments, and metadata arrays to 4,096 elements. These are compiler limits and can change. A limit violation produces a diagnostic. Split large declarations or reduce nested repetition. Embedders should also bound source sizes, compiler time and memory, and runtime resources.

## Effects

### Asking the caller for an operation

An **effect** is a request for an operation that another part of the program will supply. For example, a function might need the time. It can take a clock as an ordinary parameter, or it can ask the surrounding computation to supply the clock operation. One trait describes both uses.

<!-- example: clock.voyd#trait -->
```voyd
trait Clock
  fn now(self) -> i64

obj FixedClock { time: i64 }

impl Clock for FixedClock
  fn now(self) -> i64
    self.time

fn explicit_time(clock: Clock) -> i64
  clock.now()

test "pass a clock directly"
  let clock = FixedClock { time: 42i64 }
  assert(explicit_time(clock) == 42i64)
```

For the second form, put `: Clock` after the parameter list. This is an **effect row**, the set of operations the function can request from its caller. Call `Clock::now()` to request the operation. A trait listed here names a **capability**. A **handler** supplies the answer. The simplest handler installs an ordinary value with `with` for the duration of a block.

<!-- example: clock.voyd#install -->
```voyd
fn current_time(): Clock -> i64
  Clock::now()

test "supply a clock for a block"
  let clock = FixedClock { time: 42i64 }
  with Clock = clock
    assert(current_time() == 42i64)
```

In `current_time(): Clock -> i64`, read `()` as “no arguments”, `: Clock` as “needs a clock” and `-> i64` as “returns an integer”. The requirement travels through calls until a handler supplies it. Pass a value directly if only one function needs it. Use `with` to supply the same implementation across several layers of calls. For access to the outside world the [host](#choosing-a-host-service), the environment running your program, can supply an operation instead.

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

<!-- example: jobs.voyd#operations -->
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

<!-- example: format.voyd#overloads -->
```voyd
fn examples(): Format -> (String, String)
  (Format::show(7), Format::show("seven"))

test "format two inputs"
  with Format = Plain {}
    assert(examples() == ("#7", "seven"))
```

Importing `Format::show` brings the overload set into scope. [Handler clauses](#handling-overloaded-operations) can also distinguish the signatures.

### Installing a value

`with` evaluates the supplied value once and installs a scoped copy. Every call in the block uses that copy. Ordinary copy rules apply to its fields, including shared `Ref` values. A mutable operation excludes reentry into the same installed value until the operation finishes. [Iteration](#iteration) shows this with a stateful iterator.

Trait dependencies apply to the receiver. Installing a `Labeled` value gives its methods access to `self.describe()`. A separate contextual request to `Describe::describe()` still needs its own handler.

### Effect inference

Start with the operations a function requests. Add the requirements of the functions it calls. Remove the operations handled locally and include any requirements added by the handlers themselves. What remains is the inferred row.

<!-- example: clock.voyd#inference -->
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

### Naming a group of effects

Use `&` to combine traits in a type alias. In an effect row, the compiler
expands the alias into its individual traits. For example, `fs::Fs` already
combines `fs::Read` and `fs::Write`. Add diagnostics to name the requirements
shared by several publishing functions.

<!-- example: clock.voyd#groups -->
```voyd
use std::fs

type BuildEffects = fs::Fs & output::Stderr

pub fn publish(text: String): BuildEffects -> Result<Unit, fs::IoError>
  fs::create_dir("dist")?
  let title = fs::read_string("title.txt")?
  fs::write("dist/page.txt", title + text)?
  print("Published", to: stderr)
  Ok { value: Unit {} }
```

Here `: BuildEffects` means `: (fs::Read, fs::Write, output::Stderr)`.
Groups also work in callback types and open rows such as `: (BuildEffects, open)`.
Repeated traits count once. Distinct generic specializations stay separate.
Every member must be a trait. In a type declaration, `(A, B)` names a tuple.

Implement and install the individual traits with `impl` and `with`. An alias
adds no operation or host grant.

### Forwarding callback effects

In a callback parameter, `fn() -> T` lets the caller choose the callback's requirements. Calling the callback forwards those requirements. Consider the two calls to `run_once`.

<!-- example: clock.voyd#forwarding -->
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

<!-- example: clock.voyd#timestamp -->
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

<!-- example: clock.voyd#defaults -->
```voyd
fn recorded(at: i64 = Clock::now()): Clock -> i64
  at

test "override the timestamp"
  with Clock = FixedClock { time: 42i64 }
    assert(recorded() == 42i64)
    assert(recorded(7i64) == 7i64)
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

<!-- example: exports/pkg.voyd -->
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

Use [`with`](#installing-a-value) when a value already implements the trait. Use `try` to answer individual requests in place, forward some of them or stop the computation early. Both forms handle [effects](#effects). Ordinary failures returned as `Result` use [`match` or `?`](#optionals-and-errors).

### Continuing a computation

A handler can implement an operation directly. Put the computation under `try` and line up the handler clauses with `try`. A clause names the operation and receives a **continuation**, the remaining work at the point of the request. For an ordinary operation, call `tail` exactly once as the final action on every normal path.

<!-- example: handlers.voyd#tick -->
```voyd
trait Clock
  fn now(self) -> i64

fn current_time(): Clock -> i64
  Clock::now()

fn next_tick(): Clock -> i64
  current_time() + 1i64

fn fixed_tick(): () -> i64
  try
    next_tick()
  Clock::now(tail):
    tail(42i64)

test "the next tick"
  assert(fixed_tick() == 43i64)
```

The request travels from `current_time` through `next_tick` to the handler. `tail(42i64)` supplies the result of `now`. Execution continues with the addition, so `fixed_tick()` returns `43i64`. Work before the request runs once. [Run a similar clock handler](/playground?example=clock) and change the time passed to `tail`.

### Finishing early

Declare an operation with `resume fn` when its handler may choose to finish the entire computation early. The handler may call `resume` zero or one time. The argument to `resume` has the operation's result type. If the handler finishes early, its result must fit the whole `try` expression.

<!-- example: handlers.voyd#resume -->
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

Here the local clock counts seconds. The [standard library clock](#choosing-a-host-service) returns milliseconds since the Unix epoch. Translate between them in the handler, keeping the `Clock` and `current_time` declarations from above.

<!-- example: handlers.voyd#translate -->
```voyd
use std::time

fn system_time(): time::Clock -> i64
  try
    current_time()
  Clock::now(tail):
    tail(time::Clock::system_now() / 1000i64)
```

The caller must now supply `time::Clock`. On the CLI, `--grant time.system_now` gives access to just that operation.

### Handling overloaded operations

Operation arguments follow the continuation. Annotate their types to select each overload. This handler uses both signatures of [`Format::show`](#overloaded-trait-methods) and the [`examples` function](#overloaded-operations).

<!-- example: format.voyd#handler -->
```voyd
fn formatted(): () -> (String, String)
  try
    examples()
  Format::show(tail, value: i32):
    tail("number ${value}")
  Format::show(tail, value: String):
    tail("text ${value}")

test "handle each signature"
  assert(formatted() == ("number 7", "text seven"))
```

### Reusing a handler

To reuse a handler, take the computation as a callback. Here `at_time` supplies `Clock` and passes the callback's other requirements through.

<!-- example: handlers.voyd#reuse -->
```voyd
fn at_time<T>(time: i64, work: fn(): (Clock, open) -> T): (open) -> T
  try open
    work()
  Clock::now(tail):
    tail(time)

test "run at a fixed time"
  let instant = at_time(42i64) do:
    current_time()
  assert(instant == 42i64)
```

### Cleanup with finally

Use `finally:` to restore state or release a resource even when the body exits early. Align `finally:` with `try`, after any handler clauses. A `try` with cleanup needs no handlers. The body and the clauses share one cleanup. The cleanup can use enclosing handlers. The clauses on its own `try` are already out of scope.

<!-- example: handlers.voyd#cleanup -->
```voyd
fn scoped(~level: i32) -> i32
  let previous = level
  try
    level += 1
    level
  finally:
    level = previous
```

Given `var level = 41`, calling `scoped(~level)` produces 42 and restores the level to 41. The body saves its result before cleanup runs. The same rule preserves an explicit `Err`, a `return`, an outward `break` or `continue`, and propagation with `?`. These exits cannot leave the cleanup itself. A loop or function defined inside cleanup can still use its own exits.

#### Cleanup during cancellation

A pause keeps the scope open. When a handler finishes without resuming the body, the abandoned scopes run their finalizers from the inside out. Cooperative cancellation and a Voyd panic that the host can unwind follow the same order. Each cleanup starts once. It can suspend and pick up where it left off. Cancellation during cleanup waits until it finishes. Give I/O an explicit timeout so release cannot wait indefinitely. Killing a worker or process, dropping the host driver, or losing the engine can prevent cleanup.

#### Operations during cleanup

Cleanup contributes to effect inference and follows the usual exclusive access rules. A tail operation can wait and return a `Result`. Match a failed release locally and continue cleanup. A resumable operation needs a handler **inside** cleanup, possibly in a helper, so an early finish returns to cleanup. This applies through callbacks, trait implementations, forwarding and the handlers that supply tail operations. For example, if the handler for `Database::release` calls a resumable `Abort::stop` before `tail`, handle that stop inside the release implementation. An outer handler could otherwise discard the rest of cleanup. The compiler rejects a path it cannot establish is safe.

A panic during cleanup replaces an ordinary result. If a panic or cancellation is already pending, it stays primary and later failures are reported in order. Remaining outer finalizers still run where unwinding is possible. See the [SDK cancellation contract](sdk.md#cooperative-cancellation) for host behavior.

### Suspension

Suspension pauses a computation while other work can run. The choice between `tail` and `resume` governs how the computation continues. Either handler can wait for I/O.

A local, a field of an exclusively held value or a forwarded `~` parameter can remain writable across a wait if nobody else can reach the same storage independently. Neither a callback nor a handler may bypass that permission. Returning, abandoning a continuation, cancelling a task or unwinding a panic releases the affected accesses as their scopes end.

<!-- example: handlers.voyd#suspension -->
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

Choose `Array<T>` for ordered items and `Dict<K, V>` for lookup by key. Collections follow the same [copy and write rules](#mutation-and-sharing) as other values.

<!-- example: counts.voyd -->
```voyd
pub fn main() -> i32
  var counts = Dict<String, i32>()
  for word in ["red", "blue", "red"]:
    let previous = counts[word] ?? 0
    counts[word] = previous + 1
  counts["red"] ?? 0
```

The first lookup for each word returns `None`, so the count starts at zero. A write adds or replaces an entry. The program returns `2`. For a single lookup and an in-place change, see [updating a stored value](#updating-a-stored-value).

### Arrays and dictionaries

Use `Array<i32>(capacity: 100)` or `Dict<String, i32>(capacity: 100)` to reserve room for an estimated count. Both start empty and can grow. A `Set<T>` holds distinct elements. A `Deque<T>` supports adding and removing elements at either end. `FixedArray<T>` provides fixed-length storage for low-level code and supports indexed reads, copying ranges and iteration.

An array literal takes its element type from its entries or its context. An empty literal can use the array type of another `match` arm, `if` branch, return value or sibling array entry, in either order. For example, `[[], [1]]` has type `Array<Array<i32>>`. If every alternative is empty, supply a type such as `let names: Array<String> = []`. Structural entries with different fields need a common compatible shape. Supply it explicitly when inference cannot determine one.

Use brackets to read or write an element. Arrays start at index zero. An integer array read or dictionary lookup produces an optional. An out-of-bounds index or missing key gives `None`. An out-of-bounds array write panics before storing anything. A range selects an array, and an omitted bound extends to that end of the array.

<!-- example: collections.voyd#indices -->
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

#### Dictionary operations

Keys must support [equality and hashing](#equality-and-hashing). Dictionary lookup distinguishes a missing key from a stored `None`. `try_insert(key, value)` returns `false` and preserves the existing value on a duplicate. `try_insert_with(key, make)` calls the factory only for a new key. The factory may request effects. The dictionary remains exclusively lent until the operation finishes.

Dictionary iteration produces `DictEntry<K, V>` values. Order is unspecified. `keys()` and `values()` return aligned arrays if the dictionary stays unchanged. `Dict::from_entries` accepts a sequence of entries and requires an explicit `on_duplicate` choice from `std::dict::DuplicatePolicy`. `Reject` reports the repeated key. `KeepFirst` and `KeepLast` select the first or last value and keep the first key.

### Defining subscripts

A **subscript** is a bracketed access such as `scores["Ada"]`. Implement reads and writes independently with the standard subscript traits. The read implementation chooses its result type. The write implementation requires a writable receiver.

<!-- example: collections.voyd#subscript -->
```voyd
use std::subscript::{ SubscriptRead, SubscriptWrite }

obj Scores { entries: Dict<String, i32> }

impl SubscriptRead<String, i32> for Scores
  fn subscript_get(self, name: String): () -> i32
    self.entries[name] ?? 0

impl SubscriptWrite<String, i32> for Scores
  fn subscript_set(~self, name: String, score: i32): () -> void
    self.entries[name] = score

test "read a missing score"
  var scores = Scores { entries: Dict<String, i32>() }
  scores["Ada"] = 3
  assert(scores["Lin"] == 0)
```

The dictionary returns an optional, while `Scores` supplies zero for a missing player. Assigning through `scores["Ada"]` calls `subscript_set`.

### Updating a stored value

Array and dictionary `update` return `false` without running the callback if an index or key is missing. A hit lends one stored value to the callback and returns `true`. For a dictionary, `update_or_insert` calls the default once on a miss, then edits the value once in either case.

<!-- example: collections.voyd#update -->
```voyd
var groups = Dict<i32, Array<String>>()
for word in ["a", "by", "to"]:
  groups.update_or_insert(word.rune_len(), default: () => Array<String>()) do(~bucket):
    bucket.push(word)
// groups[2] is Some { value: ["by", "to"] }
```

The default factory and the edit callback must both run synchronously with exclusive access to the collection and require no operations from the caller (an [empty effect row](#what-an-empty-row-guarantees)). A locally handled suspension still fails. A panic can leave in-place changes to an existing element. Independent snapshots retain their values.

### Updating two elements

For two indices known only at runtime, use `with_pair`. It takes one mutable receiver, checks whether the positions are distinct and supplies two independent mutable values to a callback.

<!-- example: collections.voyd#move -->
```voyd
var points = [10, 0]
let moved = points.with_pair(0, 1) do(~from, ~to):
  from -= 3
  to += 3
// moved is true and points is [7, 3]
```

For arrays, equal or invalid indices return `false` without calling the callback. Valid distinct indices run it once. On normal return the array stores both results and returns `true`. To exchange positions, `swap(i, j)` accepts equal valid indices as a successful no-op.

This is an ordinary library method. A user-defined collection decides which keys designate distinct elements and how to handle missing ones. In a function type, `~i32` means a mutable integer parameter. The callback below has an empty effect row. It runs only if both players already exist, even though a subscript read would supply zero for a missing player.

<!-- example: collections.voyd#pair -->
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

A **sequence** can start a fresh traversal. An **iterator** remembers the current position in one traversal. A `for` loop calls `iter()` once on a sequence, then calls `next()` on the resulting iterator until it receives `None`. An iterator may generate values lazily. The required methods of the standard traits are shown below.

<!-- example: sequence.voyd#traits -->
```voyd
trait Sequence<T>
  fn iter(self): () -> Iterator<T>

trait Iterator<T>
  fn next(~self): () -> Optional<T>
```

Both traits provide `each`, `collect`, `find`, `position`, `any`, `all`, `filter_map` and `reduce_into`. `each` calls a `fn(T) -> void` callback once per item in traversal order, forwards its effects and returns `void`. Sequence operations start a fresh traversal. Iterator operations require a writable cursor and consume only as far as needed. `position` counts from the start of that operation. `reduce_into` lends one writable copy of the seed to each step and returns the final value.

`Array.extend` accepts any sequence. `enumerate`, `zip` and `chunk` produce arrays immediately. `lazy_enumerate`, `lazy_zip`, `lazy_chunk`, `Dict.lazy_keys` and `Dict.lazy_values` retain a snapshot and produce items on demand. Both forms of zip stop at the shorter input. Both forms of chunk keep a partial final group.

An ordinary collection is copied by value at loop entry. Here `push` appends one item. The loop visits only the two items present at the start.

<!-- example: collections.voyd#snapshot -->
```voyd
var items = [1, 2]
for item in items:
  items.push(item * 10)
// items is [1, 2, 10, 20]
```

The snapshot follows the usual copy rules, so any `Ref` elements still share their contents. A loop that suspends continues from its current position.

A generic trait also works as an effect. The row includes its type arguments. Here both calls to `consume` advance the same copy installed by `with`.

<!-- example: collections.voyd#iterator -->
```voyd
fn consume(): Iterator<i32> -> i32
  Iterator<i32>::next() ?? 0

test "share a cursor inside a block"
  var iterator = [1, 2, 3].iter()
  with Iterator<i32> = iterator
    assert(consume() == 1)
    assert(consume() == 2)

  assert((iterator.next() ?? 0) == 1)
```

When the `with` block ends, the original iterator is still at its first element. The final assertion advances it once.

## Runtime and tests

### A complete program

A **host** loads the WebAssembly module and calls one of its exported functions. The CLI uses `main` by default. The CLI displays a returned value automatically. To write text from the program, use `print` and grant access to output. Here `output::Output` declares that requirement and `void` means there is no return value to display.

<!-- example: output.voyd -->
```voyd
// src/main.voyd
fn square(n: i32) = n * n

pub fn main(): output::Output -> void
  let answer = square(6) + 6
  print("The answer is ${answer}")
```

After `npm ci` in a checkout, create a `src` directory if needed. Save the file as `src/main.voyd` and run it from the repository root.

```sh
node apps/cli/bin/vt.js check src/main.voyd
node apps/cli/bin/vt.js run --grant output src/main.voyd
```

The program prints `The answer is 42`. The first command checks the file without executing it. The second grants output for that run. Add `--opt` to compile with release optimizations. Try removing `--grant output`. The program still type checks, but the host refuses the write. The same capability declaration rule applies to a standalone entry and a `main` exported from `pkg.voyd`. The host may decline to run a program if it cannot provide the required capabilities.

Voyd targets WebAssembly with garbage collection. The JavaScript and native Wasmtime hosts run the same Wasm module. A standalone native executable embeds the module and its host. The compiler uses tail calls to run direct tail recursion in constant stack space. A call is tail-recursive when a function calls itself as its final action, with no work left to do after the call returns.

### Building and inspecting a program

Compile once and use the resulting module with the CLI. Inspection lists possible host requests without running the program. A compiled file stores the code. You choose the grants each time you run it.

```bash
node apps/cli/bin/vt.js build src/main.voyd --opt --out build/answer.wasm
node apps/cli/bin/vt.js inspect build/answer.wasm --entry main
node apps/cli/bin/vt.js run build/answer.wasm --grant output
```

Use `run --debug` for source locations on failures. Use `inspect src/main.voyd --costs --opt-level voyd` to locate possible copies and allocations before final WebAssembly optimization. The report describes compiler decisions. Use `run --measure` on source for runtime counts.

### Tests

Write `test` followed by a descriptive string. End the header at the closing quote and indent the body beneath it. A failed `assert` panics. With diagnostics enabled, the host can report the message and Voyd source location.

This test reuses `Clock`, `FixedClock` and `current_time` from [Effects](#effects). It supplies the time locally so that the test always sees the same value.

<!-- example: clock.voyd#test -->
```voyd
test "the installed clock supplies the time"
  with Clock = FixedClock { time: 42i64 }
    assert(current_time() == 42i64)
```

Run tests in one file or a directory with `node apps/cli/bin/vt.js test src --fail-empty-tests`. Add `--exact "the installed clock supplies the time"` to select this test by title. A file containing only tests needs no `main`.

### Editor support

To install the VS Code extension from this checkout, run these commands at the repository root after `npm ci`. The `code` command must be on your path. Open a `.voyd` file to see diagnostics, hover over a name for its type or jump to a definition.

```bash
npm run package --workspace voyd-vscode
code --install-extension apps/vscode/dist/voyd-vscode.vsix
code example.voyd
```

For another editor with a Language Server Protocol client, build the server with `npx turbo run build --filter=@voyd-lang/language-server...`. Configure the client to launch `node packages/language-server/dist/server.js --stdio` from the repository root.

### Tasks

Tasks cooperate on one event loop. A task can wait while other tasks run. `task::spawn` starts an attached child. Calling `await()` waits for its outcome, which can be a success, a failure or cancellation. Use postfix `.match` to inspect that outcome directly.

<!-- example: task.voyd#status -->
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

The host supplies `task::TaskRuntime` as part of the run. Starting a task gives it no additional grants. An unobserved failure in an attached child fails its owner. Cancelling an owner cancels its attached children. `task::detach` starts work owned by the run, and the runtime reports detached failures separately.

Use `task::cancel(child)` to request cancellation and `task::yield_now()` to give other tasks a turn. After `use std::time`, `time::sleep(250i64)` requires `time::Sleep` and suspends the caller for 250 milliseconds without creating a child.

## Standard library

The **prelude** is a set of automatic imports. Browse the [standard library API](/std/) for signatures and module paths. For example, you can use `Array`, `Dict`, `Optional`, `Result`, `Ref`, `print` and `assert` directly. Import other modules by their `std::` path. See [Paths and imports](#paths-and-imports) for selective imports and `#!no_prelude`.

### Reading a line

This complete program reads one line and prints a greeting. `read_line()` returns `None` at the end of input. A blank line is a present, empty string.

<!-- example: input.voyd -->
```voyd
use std::input

pub fn main(): (input::Input, output::Output) -> void
  let name = input::read_line() ?? "guest"
  print("Hello, ${name}")
```

Save the program as `hello.voyd`. Run `node apps/cli/bin/vt.js run --grant input --grant output hello.voyd` and enter your name.

### Writing text and exiting

`print("ready")` defaults to `stdout`. Add `to: stderr` to write a diagnostic or `to: buffer` to append to a `StringBuffer()` without host access. Both `String` and `StringSlice` work. `print` adds a line feed. Call `buffer.write(text)` for a raw chunk and `buffer.to_string()` for a snapshot. Copies share the buffer. A generic destination satisfying `Writer<R>` determines the effects and the write result `R`.

Import `use std::log` for structured logging. With `--grant log`, the CLI writes records to stderr. Set `--log-level` to `debug`, `info` (default), `warn` or `error` to choose the lowest severity to include. Direct stderr writes need their own `--grant stderr`.

With `--grant exit`, `exit(2)` ends the invocation with status 2. The function returns `never`. An exit from a child also cancels the rest of the run and waits for [cleanup](#cleanup-during-cancellation). Returning `2` from `main` prints the value and completes successfully.

### Choosing a host service

Importing a module makes its names visible. A local [implementation](#installing-a-value) or a [host grant](sdk.md#host-access) supplies the operation at runtime.

| Module | Capability | Example |
| --- | --- | --- |
| `std::input` | `Input` | `input::read_line()` |
| `std::output` | `Output` | `print("ready")` |
| `std::output` | `Stderr` | `print("invalid", to: stderr)` |
| `std::process` | `Exit` | `exit(2)` |
| `std::time` | `Clock` | `time::Instant::now()` |
| `std::time` | `Sleep` | `time::sleep(250i64)` |
| `std::fs` | `Read` | `fs::read_string("content/notes.txt")`, `fs::read_dir("content")` |
| `std::fs` | `Write` | `fs::create_dir("dist")`, `fs::write("dist/page.txt", "Hello")` |
| `std::env` | `Env` | `env::get("LANG")` |
| `std::log` | `Log` | `log::info("ready")` |

The CLI supplies `--grant input`, `--grant output` and `--grant time`. Use `--grant time.sleep` if only sleep is needed. Use `--grant fs.read_dir:content` to list immediate children and `--grant fs.read:content` to read files in that directory. Add `--grant fs.create_dir:dist --grant fs.write:dist` to create an output directory and write its files. Paths start at the working directory. For `Env` or a custom `Log`, supply a local implementation or bind a handler in the [SDK](sdk.md#answering-an-operation). The host chooses which files and environment names an implementation can see. For a test, install a local implementation with `with` to supply a reproducible answer.

## Data and host interop

When values cross a boundary, the recipient needs to know which fields to expect and how to interpret them. Start with [typed JSON](#typed-json) for a string, [MessagePack](#encoding-and-decoding) for bytes or the [SDK](sdk.md) for a direct JavaScript call. Each uses a description of the Voyd type called its **shape**.

### Inspecting a type

The compiler can turn a concrete data type into a description that code can inspect at runtime. Call `shape_of<T>()` to obtain this description. The metadata library calls its description type `Shape`. Its contents are constant for each concrete type, so the compiler can share it across calls.

<!-- example: data.voyd#shape -->
```voyd
use std::meta::{ shape_of, RecordShape }

type ProfileData = { id: i32, nickname?: String }

test "field order and optionality"
  match shape_of<ProfileData>().root
    RecordShape { fields }:
      assert((fields[0]?.name ?? "") == "id")
      assert((fields[1]?.name ?? "") == "nickname")
      assert(fields[1]?.optional ?? false)
    else: assert(false)
```

The shape lists `id` first and marks `nickname` optional. Fields and variants retain their names, declaration order and documentation. Type arguments are resolved for each specialization. Recursive references point back into the shape's definitions.

Supported data includes primitives, arrays, records, objects and named unions with public fields. A `priv` field prevents automatic conversion of the whole value. A nominal type can implement `std::data::CustomDto<T, Representation>` to choose a public representation. Its `write` method converts a `T` to that representation and `read` validates it on the way back. Codecs and typed host boundaries use that same representation.

Functions, trait values and private storage are outside the ordinary data model. Requesting an unsupported shape is a compile-time error. Use `try_shape_of<T>()` to receive `None` for an unsupported type. `shape_of<void>()` describes a unit result, meaning the call produces no useful value. Decoding requires a value-bearing type.

### Encoding and decoding

A codec translates between typed data and a transport representation. Both MessagePack operations below are fallible. A successful encoding supplies the bytes for decoding.

<!-- example: data.voyd#msgpack -->
```voyd
use std::msgpack::{ encode, decode, MsgPackError }

fn round_trip(profile: ProfileData) -> Result<ProfileData, MsgPackError>
  let bytes = encode<ProfileData>(profile)?
  decode<ProfileData>(bytes)
```

This uses `ProfileData` from the previous section. If encoding fails, [`?`](#propagating-absence-and-errors) returns the error immediately. Otherwise `decode` checks the bytes against the same type. For input already represented as a `DataValue`, `std::data::decode<T>` validates the data and constructs a `T`. A failure reports its category and a path such as `$.items[2].id`.

Decoding rejects unknown fields by default, even inside nested records. A decoder can opt into ignoring them. This policy governs external input. A typed value in Voyd can still satisfy a structural parameter with fewer fields.

### Typed JSON

Use `std::json` to decode a string directly into a declared type. In this complete example the missing `nickname` becomes `None`.

<!-- example: json.voyd -->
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

An **attribute** is a compiler-recognized annotation beginning with `@`. Use `@capability` on a public trait to give a host service a stable identity. A unique instance method such as `read` below gets the operation ID `example.counter.read`.

<!-- example: counter-service.voyd -->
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

The JavaScript SDK calls compatible exported functions with ordinary JavaScript values. It validates arguments and results at the WebAssembly boundary. A Voyd `i64` or `u64` result arrives as a JavaScript `bigint`, and `Bytes` arrives as a `Uint8Array`.

An external declaration has a signature and no Voyd body. Its `@external` identifier names an interface and major version. The host supplies the corresponding adapter.

<!-- example: external.voyd -->
```voyd
@external(id: "example:markdown/renderer@1")
pub fn render_html(source: String) -> String
```

The host grants access to an adapter separately from any operations the adapter may request. A portable component receives only the handlers delegated to its method. JavaScript and native providers run with their own process privileges. Load only trusted providers.

The compiler recognizes a fixed set of attributes for host interfaces and standard library intrinsics. Raw intrinsics are reserved for trusted compiler and standard library code. Control flow, union declarations and propagation operators are built into the language. Voyd has no user-defined macros.

## Web routes

A **route** pairs an HTTP method and a path with a function that handles matching requests. Run the server locally. The browser playground cannot open a listener.

The web package uses [trailing callbacks](#trailing-callbacks) to describe routes. `serve` supplies the `Routes` capability while the application registers handlers. `group` adds a path prefix. `get` registers a callback for GET requests. The callback returns the response, and `json` turns a value into a JSON response.

The path segment `:id` captures a value for the `id` field. This complete program defines a request type and a reusable group of routes. The entry requires `HttpServer` to open the listener.

<!-- example: routes.voyd -->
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

**At registration**, the framework inspects `UserRequest` once, checks that the path parameters match and prepares a decoder. A mismatched path fails before serving. Pass `--openapi` to serve a machine-readable description of the routes at `/openapi.json`.

**For each request**, the decoder turns `GET /api/users/42?verbose=true` into an integer `id` and a Boolean `verbose`. An omitted `verbose` defaults to `false` in the callback. Malformed input is rejected before the callback runs. Try `/api/users/abc`. The server returns HTTP 400 because `abc` cannot become an `i32`. Handling `Routes` covers registration alone. Each request needs its own grants.

## HTML and VX

HTML is an expression in an ordinary `.voyd` file. Braces embed Voyd expressions in text and attributes. The language parses the markup and checks the embedded expressions against the element and attribute definitions supplied by a library.

VX is the standard library for building views. A **model** holds the current state. A **message** describes an event, such as pressing a button. A **view** turns the model into HTML whose controls can send messages. The type `Html<Msg>` tells the compiler which messages are allowed.

### Components

A **component** is an ordinary module function with an UpperCamelCase name and a declared result of `Html<Msg>`. For example, `fn PageHeader({ title: String }) -> Html<i32>` lets you write `<PageHeader title={post.title} />` or call `PageHeader(title: post.title)`. The enclosing view can supply the message type of a generic component. A type alias for `Html<Msg>` also works.

Both the declaration and the name in scope must begin with an uppercase letter and contain no underscores. Use `pub` to export the function. An import such as `use src::parts::PageHeader as Heading` makes `<Heading />` available under the imported name. Methods and local variables cannot supply tags. The compiler must find one compatible declaration before checking arguments. Two visible component overloads are ambiguous even when their labels differ. An ordinary overload returning another type does not compete.

Attributes bind labeled arguments in source order. A hyphen in an attribute becomes an underscore in its label. A `children: Array<Html<Msg>>` label accepts nested content and receives an empty array for an empty tag. Omitting that label forbids children. Lowercase HTML tags select the corresponding visible standard builder, such as `HtmlArticle` for `<article>`.

### Run a counter

Open the [VX counter](/playground?example=counter) and choose **Run**. The playground looks for three public functions when there is no `main`.

<!-- example: counter.voyd -->
```voyd
use std::vx::all

pub union Msg
  Add
  Reset

pub fn init() -> i32 = 0

pub fn update(count: i32, message: Msg) -> i32
  message.match
    Add: count + 1
    Reset: 0

pub fn view(count: i32) -> Html<Msg>
  <section>
    <h2>Counter</h2>
    <p>{"Count: ${count}"}</p>
    <button on_click={Msg::Add {}}>Add one</button>
    <button disabled={count == 0} on_click={Msg::Reset {}}>Reset</button>
  </section>

test "reset returns to zero"
  let next = update(init(), Msg::Add {})
  assert(next == 1)
  assert(update(next, Msg::Reset {}) == 0)
```

1. `init()` supplies the initial model, the integer `0`.
2. `view(0)` shows the count and disables Reset. The button's `on_click` holds a message.
3. Clicking **Add one** sends `Msg::Add {}`. The host calls `update(0, message)` and gets `1`.
4. `view(1)` displays the new count and enables Reset.

Try changing the increment to `2`. The view follows the new count. The example's test still expects `1`, so **Run tests** shows which expectation needs updating.

### Render static HTML

With `use std::vx::all`, call `render_static(view(model))` in a function with the `VxRenderer` capability. Run it with `--grant vx`. The result is a `Result<String, String>` containing the escaped HTML fragment or a rendering error. The renderer omits event messages, scripts and hydration data. Wrap the fragment in a document when generating a complete page.

### Handle input and render pages

For text and checkbox events, add a third parameter of type `VxInput` to `update`. Read `event.value` or `event.checked` if you name it `event`. [Edit a wiki page](/wiki) and [open its source](/playground?example=wiki) to see how the model keeps an editable draft separate from the saved pages.

For an interactive browser project, start with the `vx-spa` template. Its JavaScript host supplies the initial model. A server can also render the view as HTML and a browser can attach event handlers to that existing HTML, a process called **hydration**. For pages that need no browser code, the `vx-static` starter renders views to HTML during the build.
