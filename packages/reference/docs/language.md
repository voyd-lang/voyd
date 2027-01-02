# Voyd language reference

Voyd is a statically typed language for WebAssembly. You can read the chapters in order or look up a particular task. If you haven't run a program yet, [try the Values example](/playground/?example=values).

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
| Running a program | [Runtime and tests](#runtime-and-tests) · [Standard library](#standard-library) · [Data and host interop](#data-and-host-interop) · [Web routes](#web-routes) · [JavaScript SDK](sdk.md) |
| Building user interfaces | [Markup providers](#markup-providers) · [HTML and VX](#html-and-vx) · [Static blog](#build-a-static-blog) · [VX applications](#vx-applications) · [VX browser services](#vx-browser-services) · [VX reference](#vx-reference) |

## Basics

A `.voyd` file defines a module, a group of names other files can import. Use `pub` to make a function available outside its module. Here is a complete program you can edit in the [playground](/playground/?example=values).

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

Integer division truncates toward zero. For example, `7 / 3` is `2` and the remainder `7 % 3` is `1`. Integer overflow and integer division by zero cause a [panic](#panics) in both debug and release builds. This includes dividing the most negative signed integer by `-1`. For intentional wraparound, import `wrapping_add`, `wrapping_sub` or `wrapping_mul` from `std::number`. These keep the low 32 or 64 bits.

Unsigned integers range from zero through 4,294,967,295 for `u32` and 18,446,744,073,709,551,615 for `u64`. A decimal, hexadecimal or binary literal outside its type's range is a compile error. Arithmetic and comparisons require operands of the same type. Unsigned comparison, division and remainder use the nonnegative magnitude. Subtracting below zero panics. Unsigned integers have no unary minus.

### Conversions and bit operations

Use `to_i32`, `to_i64`, `to_u32` or `to_u64` to convert a value. These operations panic if the result is out of range. For floating-point inputs, they truncate toward zero first and reject infinities and NaN. `to_f32` and `to_f64` round to the nearest representable value with ties to even. Import bit operations with `use std::number::all` or select just the functions you need. Use `bits_u32`, `bits_i32`, `bits_u64` or `bits_i64` to preserve the bits when switching signedness at the same width. For example, `bits_u32(-1)` is `4294967295u32`.

All four integer types support `bit_and`, `bit_or`, `bit_xor` and `bit_not`. The second argument to `shift_left`, `shift_right_logical` and `shift_right_arithmetic` is an `i32` distance modulo the word width. Shifting by the width leaves the value unchanged. A distance of `-1` shifts by 31 or 63. Left and logical right shifts fill with zeros. Arithmetic right shift copies the top bit, including for unsigned values. Shifted-out bits are discarded. `count_ones`, `leading_zeros` and `trailing_zeros` return an `i32`. For an all-zero word both zero counts return its width.

The **unstable** floating-point overloads preserve the IEEE 754 representation. For example, `bits_u32(-0.0f32)` gives `0x80000000u32`. Use `bits_f32(word)` or `bits_f64(word)` to interpret an unsigned word of the same width as a float.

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

### Runes and byte order

The following APIs are **unstable**. Use `runes()` when you only need the scalar values. Use `rune_indices()` to get each rune’s starting byte offset as well. Both return sequences and work on strings and slices. The first rune in a slice starts at zero.

<!-- example: basics.voyd#runes -->
```voyd
test "positions within a slice"
  let word = "a café".slice(runes: 2, len: 4)
  let accents = word.rune_indices().filter((pair) => pair.1 > 127)
  assert(accents == [(3, 233)])
  var bytes = ByteBuffer()
  for rune in word.runes():
    assert(bytes.push_rune(rune) is Ok)
  assert(bytes.as_bytes() == word.to_bytes())
```

`push_rune` appends the UTF-8 encoding of a scalar. A surrogate or an integer outside 0 through `0x10ffff` gives `Err` with the rejected value and leaves the buffer unchanged.

Strings, slices and `Bytes` have a `compare` method. Its result is `Less`, `Equal` or `Greater`. Text comparison uses unsigned UTF-8 bytes, with a shorter prefix first. It does no normalization or locale-specific sorting.

<!-- example: basics.voyd#ordering -->
```voyd
use std::order::Ordering

test "sort names by their encoded bytes"
  let names = ["é", "z", "A", "élan"]
  let sorted = names.sorted(by: (a, b) => a.compare(b) is Less)
  assert(sorted == ["A", "z", "é", "élan"])
```

### Parsing numbers

On a string or slice, use `parse_i32` or `parse_i64` for signed integers. The unsigned and floating-point parsers and the shared `std::string::ParseNumberError` are **unstable**. Each parser consumes the whole input. Call `trimmed()` first to discard surrounding ASCII whitespace.

<!-- example: basics.voyd#parsing -->
```voyd
test "read a port and a duration"
  let port = "1F90".parse_u32(radix: 16) ?? 0u32
  let seconds = " 2.5e-3 ".trimmed().parse_f64() ?? 0.0
  assert(port == 8080u32 and seconds == 0.0025)
  match "12ms".parse_u64()
    Err { error }: assert(error.index == 2)
    Ok: panic("Unexpected unit")
```

Integer bases run from 2 through 36 and default to 10. A leading `+` is allowed. Only signed parsers accept `-`. Omit base prefixes and digit separators. `parse_f32` and `parse_f64` accept decimal digits with an optional sign, point and exponent. Both `.5` and `1.` work. An exponent needs digits. Overflow and nonfinite inputs are errors. The error index is a UTF-8 byte offset within the supplied text. It can equal the input length.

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

### Transforming results and optionals

Use `map` when a function returns an ordinary value. Use `then` when the next step can itself fail or return nothing. These methods are available directly on `Result` and `Optional` without an import.

Suppose loading a post returns `Result<Post, LoadError>`. A view needs the title on success and a readable message on failure.

<!-- example: optional.voyd#titles -->
```voyd
obj Post { title: String }
obj LoadError { message: String }

fn title(input: Result<Post, LoadError>) -> Result<String, String>
  input.map((post) => post.title).map_error((error) => error.message)
```

The first call changes `Result<Post, LoadError>` to `Result<String, LoadError>`. The second changes it to `Result<String, String>`. Even when both types are strings, `Ok` and `Err` tell the caller which one it received. Only one of the two callbacks runs for any given input.

For an optional, consider looking up the [nickname](#optional-fields) of a user who might be absent. The nickname itself is optional. Using `map` would give `Optional<Optional<String>>`. Using `then` gives a single `Optional<String>`. If the nickname is empty or missing, try the username, then fall back to `"guest"`.

<!-- example: optional.voyd#display -->
```voyd
fn display(user: Optional<Profile>, { username?: String }) -> String
  let name = user.then((profile) => profile.nickname)
  let nickname = name.filter((text) => not text.is_empty())
  nickname.else(() => username) ?? "guest"
```

The callback in `else` runs only on `None` and returns another `Optional<String>`. The [`??` operator](#providing-a-fallback) unwraps that optional, giving the caller a `String`.

On a result, `else` receives the error and returns another result. In `load(id).then(parse).else(recover)`, `recover` handles an error from either `load` or `parse`. If both succeed, the parsed value passes through unchanged.

| Method | On `Result<T, E>` | On `Optional<T>` |
| --- | --- | --- |
| `map(f)` | Run `f(T) -> U` on `Ok`. Returns `Result<U, E>`. | Run `f(T) -> U` on `Some`. Returns `Optional<U>`. |
| `then(f)` | Run `f(T) -> Result<U, E>` on `Ok`. The first error passes through. | Run `f(T) -> Optional<U>` on `Some`. Absence passes through. |
| `map_error(f)` | Run `f(E) -> F` on `Err`. Returns `Result<T, F>`. | — |
| `filter(keep)` | — | Keep `Some` when `keep(T)` is true. Otherwise return `None`. |
| `else(f)` | On `Err`, run `f(E) -> Result<T, F>`. Returns `Result<T, F>`. | On `None`, run `f() -> Optional<T>`. Returns `Optional<T>`. |

Callbacks can perform effects. For example, the [static blog](#build-a-static-blog) calls `rename` only after a successful write. If two steps use different error types, use `map_error` to give them a common error type before chaining them.

These methods belong to the union. When constructing a value directly, give it the full type, such as `let count: Result<i32, String> = Ok { value: 3 }`. Without that context the inferred type is `Ok<i32>`. The module functions in `std::result` and `std::optional` remain available, including `and_then` for the same operation as `.then(...)`.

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

Use `var` to change your own value. Use `~` to let a function change it for the duration of a call. Use `Ref` when several parts of the program need to keep sharing changes. [Try a score update](/playground/?example=values) to see the first two together.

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

Import attributes with ordinary `use`, including qualification, aliases, wildcard imports and re-exports. For example, `use src::labels::{ Captions, caption as label }` lets you write `@label("Save")`. A template resolves names in its own module. Two aliases of one attribute count as the same declaration and cannot both annotate one item. Distinct declarations may have the same spelling. The compiler reserves `@voyd::` and its existing short names `derive`, `intrinsic`, `external`, `effect`, `capability`, `operation` and `markup`. For example, `@voyd::derive(Describe)` and `@derive(Describe)` are equivalent.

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
expands the alias into its individual traits. For example, `fs::Fs` combines
`fs::Read`, `fs::Write`, `fs::ReadAt` and `fs::Append`. Add diagnostics to
name the requirements shared by several publishing functions.

<!-- example: clock.voyd#groups -->
```voyd
use std::fs
use std::io

type BuildEffects = fs::Fs & output::Stderr

pub fn publish(text: String): BuildEffects -> Result<Unit, io::IoError>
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

When storing callbacks in an array, give the element type an explicit row. Use `Array<fn(): Clock -> i64>` for readers that may need a clock, or `Array<fn(): (open) -> i64>` to forward the requirements of the readers you store. Pushing a reader into the array does no clock work. Calling a reader you take out requires the effects of any reader that could be in the array. The compiler tracks these requirements across the whole array, so choosing a particular index does not narrow them.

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

The request travels from `current_time` through `next_tick` to the handler. `tail(42i64)` supplies the result of `now`. Execution continues with the addition, so `fixed_tick()` returns `43i64`. Work before the request runs once. [Run a similar clock handler](/playground/?example=clock) and change the time passed to `tail`.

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

Use `Array<i32>(capacity: 100)` or `Dict<String, i32>(capacity: 100)` to reserve room for an estimated count. Both start empty and can grow. A `Set<T>` holds distinct elements. Import `std::deque::Deque` to add and remove elements at either end. Import `std::fixed_array::FixedArray` for fixed-length storage with indexed reads, range copies and iteration.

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

Both traits provide `each`, `collect`, `find`, `position`, `any`, `all`, `filter_map` and `reduce_into`. The **unstable** defaults for `map` and `filter` return arrays immediately. `reduce(seed, combine)` folds from left to right and returns the seed for empty input. `each` calls a `fn(T) -> void` callback once per item in traversal order, forwards its effects and returns `void`. Sequence operations start a fresh traversal. Iterator operations require a writable cursor and consume only as far as needed. `position` counts from the start of that operation. `reduce_into` lends one writable copy of the seed to each step and returns the final value.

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
use std::async::Cancelled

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

The **prelude** is a set of automatic imports. Browse the [standard library API](/api/) for signatures and module paths. For example, you can use `Array`, `Dict`, `Optional`, `Result`, `Ref`, `print` and `assert` directly. Import other modules by their `std::` path. See [Paths and imports](#paths-and-imports) for selective imports and `#!no_prelude`.

### Mathematics

Import `std::math` for arithmetic helpers. `min`, `max` and `clamp` work at all six numeric widths. `gcd` accepts each integer type. The unsigned overloads, new `gcd` widths, `tau`, `is_infinite`, `f32` interpolation and elementary functions are **unstable**. An unstable API may change between releases.

<!-- example: basics.voyd#math -->
```voyd
use std::math

test "measure a vector"
  let x = 3.0
  let y = 4.0
  let radius = math::hypot(x, y)
  let angle = math::atan2(y, x)
  assert(radius == 5.0)
  assert(math::abs(radius * math::sin(angle) - y) < 1e-12)
  assert(math::clamp(300u32, min: 0u32, max: 255u32) == 255u32)
```

Angles are in radians. `sin`, `cos`, `tan`, `asin`, `acos`, `atan`, `atan2`, `hypot`, `pow`, `exp`, `exp2`, `ln`, `log2`, `log10` and `log(value, base: b)` accept `f32` or `f64` and return the same type. Compare approximate results with a tolerance. Check `math::is_finite(value)` when a domain error or overflow matters.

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

After `use std::process` and with `--grant process.exit`, `process::exit(2)` ends the invocation with status 2. The function returns `never`. An exit from a child also cancels the rest of the run and waits for [cleanup](#cleanup-during-cancellation). Returning `2` from `main` prints the value and completes successfully.

### Streaming bytes

The **unstable** `std::io` module connects byte readers to byte writers. Read in chunks to limit how much data you hold at once. Here `header` reads exactly eight bytes from a file. The test copies a prefix into a buffer without touching the filesystem.

<!-- example: basics.voyd#stream -->
```voyd
use std::fs
use std::io
use std::io::ByteReader

fn header(path: String): fs::ReadAt -> Result<Bytes, io::IoError>
  fs::Reader(path).read_exact(8)

test "copy one record at a time"
  let source = io::Cursor("one-two".to_bytes())
  let dest = io::Buffer()
  let count = io::copy(source, to: dest, limit: 3i64) ?? 0i64
  assert(count == 3i64 and dest.as_bytes() == "one".to_bytes())
  assert((source.read_exact(4) ?? panic("Short input")) == "-two".to_bytes())
```

`read(max: n)` returns a nonempty chunk or `None` at EOF. `read_exact(n)` fails with code `"EOF"` if it runs out of input. For a custom destination implement `io::ByteWriter`. Its `write_all(bytes)` method retries partial writes. `io::copy` returns the number of bytes copied or the first I/O error. A prefix may already have been written.

For a binary pipeline, `io::copy(io::stdin, to: stdout)` needs `io::Stdio` and the two grants `input.bytes` and `output.bytes`. A `void` entry avoids printing an extra return value. `fs::Appender(path)` writes at the end of a file. Each file operation checks the path again. Concurrent changes can affect later reads.

### Choosing a host service

Importing a module makes its names visible. A local [implementation](#installing-a-value) or a [host grant](sdk.md#host-access) supplies the operation at runtime.

| Module | Capability | Example |
| --- | --- | --- |
| `std::io` | `ReadStdin` | `io::stdin.read(max: 1024)` |
| `std::io` | `WriteStdout` | `stdout.write_all(bytes)` |
| `std::fs` | `ReadAt` | `fs::read_at("data.bin", offset: 0i64, max: 128)` |
| `std::fs` | `Append` | `fs::append("events.log", text)` |
| `std::input` | `Input` | `input::read_line()` |
| `std::output` | `Output` | `print("ready")` |
| `std::output` | `Stderr` | `print("invalid", to: stderr)` |
| `std::process` | `Exit` | `process::exit(2)` |
| `std::time` | `Clock` | `time::Instant::now()` |
| `std::time` | `Sleep` | `time::sleep(250i64)` |
| `std::fs` | `Read` | `fs::read_string("content/notes.txt")`, `fs::read_dir("content")` |
| `std::fs` | `Write` | `fs::create_dir("dist")`, `fs::write("dist/page.txt", "Hello")`, `fs::rename("dist/index.tmp", to: "dist/index.html")` |
| `std::env` | `Env` | `env::get("LANG")` |
| `std::log` | `Log` | `log::info("ready")` |

Run `voyd inspect src --entry main` to see which host operations the program might call. Use `--grant input` or `--grant output` for standard streams. Choose `time.sleep` for delays, `time.clock` for both readings or `time` for all three operations. A local implementation installed with `with` can supply reproducible answers during tests. For custom operations, bind a handler in the [SDK](sdk.md#answering-an-operation).

#### Filesystem permissions

A signature such as `fs::Read` says what the code may ask for. The host decides which calls to allow. Suppose a generator needs to discover Markdown files but should leave other files alone.

```sh
voyd run src --grant fs.read_dir:articles --grant 'fs.read_file:articles/*.md'
```

The first grant lists all immediate entries. The second permits reading matching files. If every file in the directory is fair game, `--grant fs.read:articles` covers listing and reading together. To read a known file without listing anything, use `--grant fs.read_file:config.json`.

| Grant | Scope |
| --- | --- |
| `fs.read_at:data.bin` | Read bounded ranges of this file |
| `fs.append:events.log` | Append to this file or create it |
| `fs.read:articles/**` | List directories and read files throughout the tree |
| `fs.create_dir:dist` | Create the output directory in an existing parent |
| `fs.write_file:dist/*.html` | Create or overwrite direct HTML files |
| `fs.rename:dist/*` | Rename regular files within this directory, including replacement |
| `fs.remove_file:dist/*.html` | Delete matching regular files |
| `fs.remove_dir:dist/cache` | Remove the named directory if empty |
| `fs.write:dist` | Create `dist` and change its direct children, including removal and rename |
| `fs:dist/**` | Read and write throughout the output tree |

Paths start at the working directory. Quote shell globs. `*` stays within a path component, `?` matches one Unicode scalar and a whole `**` component spans zero or more directory levels. Patterns include hidden names. Repeat selectors for additional paths. Both sides of a rename must match and share a parent. A missing operation stops execution. With an operation granted, an out-of-scope path returns `Err` with code `"EACCES"`. Check `error.code` for `"ENOENT"` (missing) or `"ENOTEMPTY"` (children remain).

#### Named grant profiles

Give each command its own policy in `grants.json`. For example, tests might only need a fixture, while the generator needs to publish pages.

```json
{
  "profiles": {
    "test": { "grants": ["fs.read_file:fixtures/sample.md"] },
    "build": { "grants": ["fs.read:articles", "fs:dist"] }
  }
}
```

Run `voyd test src --grants grants.json#test` or `voyd run src --grants grants.json#build`. The selected profile supplies all grants and limits. Profiles never inherit from one another. Use `voyd inspect src --entry main --grants grants.json#build` to compare the policy with possible calls. The host checks actual paths at runtime.

### Directory entries

Use `fs::read_dir` to list a directory. Each `fs::DirEntry` remembers its parent, so you can read a file directly from the entry. This program writes an HTML page for each Markdown file in `content`. Its renderer just reports the size of the source.

<!-- example: static-files/main.voyd -->
```voyd
use std::fs
use std::io

pub fn main(): fs::Fs -> Result<i32, io::IoError>
  let entries = fs::read_dir("content")?
  fs::create_dir("dist")?
  var pages = 0
  for entry in entries:
    if entry.is_file and entry.extension() == ".md":
      let source = entry.read_string()?
      fs::write("dist/" + entry.stem() + ".html", render(source))?
      pages += 1
  Ok { value: pages }

fn render(source: String) -> String
  "<!doctype html><p>Read ${source.byte_len()} bytes of Markdown.</p>\n"
```

Save the program as `main.voyd`, create `content/notes.md` with a line of Markdown and run

```sh
voyd run main.voyd --grant fs.read_dir:content --grant 'fs.read_file:content/*.md' \
  --grant fs.create_dir:dist --grant 'fs.write_file:dist/*.html'
```

Open `dist/notes.html` to see the result. Listing a directory and reading a file both use `fs::Read`. The CLI grants each operation separately. The `?` after each call returns the first `io::IoError` to the caller.

| For `content/notes.md` | Value or result type |
| --- | --- |
| `entry.parent` | `"content"`, the normalized directory passed to `read_dir` |
| `entry.name` | `"notes.md"` |
| `entry.path()` | `"content/notes.md"`, relative when the listed directory was relative |
| `entry.stem()` | `"notes"` |
| `entry.extension()` | `".md"` |
| `entry.is_file`, `entry.is_dir` | `true`, `false` |
| `entry.read_string()` | `Result<String, io::IoError>`, with an error for invalid UTF-8 |
| `entry.read_bytes()` | `Result<Bytes, io::IoError>` |

The CLI lists immediate children in UTF-8 byte order. It includes hidden files and excludes `.` and `..`. Both flags are false for symlinks and special files. The host checks access again on each read.

### Working with file paths

Import `std::path` to work with slash-separated strings. These functions require no grants and never look up a file. Normalization collapses repeated separators and `.` components and resolves `..` where possible. Leading `..` components survive on relative paths. The root of an absolute path is `/`.

| Expression | Result |
| --- | --- |
| `path::is_absolute("/notes")` | `true` |
| `path::normalize("a//b/../post.md")` | `"a/post.md"` |
| `path::join("a", "post.md")` | `"a/post.md"` |
| `path::join("a", "/post.md")` | `"/post.md"` |
| `path::dirname("a/post.md")` | `"a"` |
| `path::basename("a/post.md")` | `"post.md"` |
| `path::stem("a/post.en.md")` | `"post.en"` |
| `path::extension("a/post.en.md")` | `".md"` |
| `path::without_extension("a/post.en.md")` | `"a/post.en"` |
| `path::with_extension("a/post.md", ".html")` | `"a/post.html"` |
| `path::relative("content", "dist/post.html")` | `"../dist/post.html"` |

Use `path::parse("a/post.md")` when you need several parts at once. Its `path::PathParts` has five `String` fields. Here `root` is `""`, `parent` is `"a"`, `name` is `"post.md"`, `stem` is `"post"` and `extension` is `".md"`. An absolute path has root `"/"`. A bare filename has parent `"."`.

Only the last dot in the filename starts an extension, and a leading dot alone does not count. `.env` has no extension (`""`), `.env.local` has `".local"` and `file.` has `"."`. `with_extension` accepts `"html"` or `".html"`. Pass `""` to remove the last extension. Root, `.` and `..` stay unchanged.

`relative(base, target)` treats `base` as a directory and returns `"."` for equal paths. If one path is absolute and the other relative, or if the base has more unresolved leading `..` components than the target, the relationship depends on the current directory. In those cases it returns the normalized target.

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

## Markup providers

Markup is an expression. A library chooses what the tags construct and how it combines children. This program groups a sequence of digits.

<!-- example: markup.voyd -->
```voyd
mod digits
  pub obj Mark { symbol: String }

  @markup()
  pub mod notation
    use super::Mark

    pub fn child(value: String) -> Mark = Mark { symbol: value }

    pub fn child(marks: Array<Mark>) -> Mark
      Mark { symbol: "(" + line(children: marks).symbol + ")" }

    pub fn line({ children: Array<Mark> }) -> Mark
      Mark { symbol: children.map((m) => m.symbol).join(separator: "") }

    pub fn digit({ count: i32 }) -> Mark = Mark { symbol: "${count}" }

use self::digits::all

fn Pair() = <line><digit count={1} /><digit count={2} /></line>

pub fn main() -> String
  let counts = [3, 4]
  let result = <line>Start <Pair />{counts.map((n) => <digit count={n} />)}</line>
  result.symbol
```

The result is `Start 12(34)`. The array goes to `child` once, so the library can put parentheses around the group. Calling `Pair()` produces the same value as `<Pair />`.

### Selecting a provider

Mark one module with `@markup()`. It provides markup in the enclosing module and in modules that import it. In the example, `use self::digits::notation` would also work. Normal [visibility and re-exports](#visibility-and-exports) apply. An alias still identifies the same provider. Importing just a function from inside the provider does not select it. Using markup with no provider or with two distinct providers in scope is an error.

Export one `child(String)` function with an explicit result type. Its result defines the node type. Other `child` overloads each take one positional value and return the same node type. A generic result such as `Tree<T>` can also describe a family of nodes. The surrounding expression can supply `T` when the constructor needs it.

### Resolving tags and children

- A lowercase tag like `<digit count={1} />` looks up the provider's public function of that name. A provider can rename a function with `pub use`. The name `child` is reserved for conversions. If the provider exports several constructors for a tag, the supplied labels and content must fit. The matching signature with the fewest parameters wins. A tie is ambiguous.
- An uppercase tag like `<Pair />` looks up a visible module function by its local name, including an import alias. Use an uppercase initial and no underscores. The function must return the provider's node type. Two eligible components with the same name are ambiguous even if their labels differ.
- Attributes become labeled arguments. A hyphen in an attribute maps to an underscore in the label. A bare attribute supplies `true`. Parameters give expressions and callbacks their ordinary types.
- A labeled `children: Array<T>` parameter receives the children in order. A self-closing tag supplies an empty array. Omit the parameter to forbid children. Supply content between the tags instead of writing a `children` attribute.
- Text supplies a string. An embedded expression already compatible with `T` passes through directly. Otherwise the provider must export a matching `child` overload. A unique array input can give `[]` or a mapped expression its element type. The library decides what an array means. In [VX](#html-and-vx), an array becomes a fragment.
- Attributes and children evaluate once in source order. Constructors and conversions have the same effects and scope rules as function calls.

## HTML and VX

VX turns data into web pages. Start with a function that describes what a reader should see. For a static site, render its result to HTML. For an interactive app, give the page a model and decide how each action changes it.

| I want to… | Start here |
| --- | --- |
| Generate a blog or a documentation site | [Render a page](#render-a-page) |
| Serve HTML on each request and navigate in the browser | [Serve interactive pages](#serve-interactive-pages) |
| Learn the Elm architecture by changing a running example | [Run a counter](#run-a-counter) |
| Handle input, debounce a search or compose editors | [VX applications](#vx-applications) |
| Use the URL, browser storage or a canvas | [VX browser services](#vx-browser-services) |
| Find a tag, event, function or host option | [VX reference](#vx-reference) |

### Render a page

A **view** is a function that turns data into a tree of elements and text. Save the next two blocks together as `article.voyd`.

<!-- example: article.voyd#page -->
```voyd
use pkg::vx::static::all

obj Post { title: String, text: String }

fn Article({ post: Post })
  <article>
    <a href="index.html">← All notes</a>
    <h1>{post.title}</h1>
    <p>{post.text}</p>
  </article>

fn page() -> Html
  let post = Post { title: "Salt & Pine", text: "The first ferry." }
  <main><Article post={post} /></main>
```

`use pkg::vx::static::all` brings the tags and renderers into scope without loading the application runtime. Inside a tag, literal text becomes a text node. Braces embed a Voyd expression. Here `post.title` supplies text and `<Article post={post} />` calls a function with the labeled argument `post`. A component is an ordinary function, so the same article can appear on a page of its own or inside a longer list.

`Html` is the result of building markup. Pass it to `render_static` to validate the tree and escape text and attribute values. Match the `Result` to handle rendering errors.

<!-- example: article.voyd#render -->
```voyd
pub fn main(): () -> String
  match render_static(page())
    Ok { value }: value
    Err { error }: panic(error)
```

With the CLI installed, run the file. Rendering needs no grants.

```sh
voyd run article.voyd > article.html
```

Open `article.html`. The heading reads **Salt & Pine**. The file contains `Salt &amp; Pine`. Supplying a string that contains markup also displays it as text. Build elements with tags when you want structure.

For a full site, [build a static blog](#build-a-static-blog). Edit `generate_site()` in `src/journal.voyd` to choose the output filenames and views. The starter renders complete documents and writes the pages to `dist/`. Readers need no JavaScript or Wasm.

```sh
voyd bootstrap journal --template vx-static
cd journal
npm install
npm run build
npm run dev
```

### Run a counter

Open the [counter in the playground](/playground/?example=counter) and choose **Run**. Click **Add one** twice, then **Reset**. Notice that Reset becomes disabled at zero. Both the count and the disabled state come from the same value.

<!-- example: counter.voyd -->
```voyd
use pkg::vx::all

@derive(Messages)
union Msg
  Add
  Reset

fn init() -> i32 = 0

fn update(count: i32, message: Msg) -> i32
  message.match
    Add: count + 1
    Reset: 0

fn view(count: i32) -> Html
  <section>
    <h2>Counter</h2>
    <p>{"Count: ${count}"}</p>
    <button on_click={() => Msg::add()}>Add one</button>
    <button disabled={count == 0} on_click={() => Msg::reset()}>Reset</button>
  </section>

pub fn main(): AppRuntime -> void
  run(init: init, update: update, view: view)

test "reset returns to zero"
  let next = update(init(), Msg::Add {})
  assert(next == 1)
  assert(update(next, Msg::Reset {}) == 0)
```

The counter uses the model–view–update pattern from Elm. `Msg` lists the actions the counter understands. `@derive(Messages)` gives each action a method that a handler can call. For example, `Msg::add()` sends the value `Msg::Add {}`.

1. `init` returns the first **model**, the state the application remembers. An integer is enough for this app.
2. `view` builds an `Html` tree. The buttons store functions for later. Nothing is posted while the tree is built.
3. Clicking **Add one** calls `Msg::add()`. VX passes the message and the current count to `update`, then renders the new count.
4. `main` connects these functions with `run`. VX repeats the cycle until the host stops the app. `AppRuntime` combines the two effects the mount supplies. `Ui` displays the view and reports input. `TaskRuntime` manages work for this run.

The counter ignores the details of each click. A search field needs the text the user types. Both use [event handlers](#handle-events).

Choose **Run tests**. The test calls `update` with ordinary values. Try adding a `Subtract` message, handling it in the match and placing a third button in the view. Then write a test that decides what happens at zero.

### Start a browser project

```sh
voyd bootstrap counter --template vx-spa
cd counter
npm install
npm run dev
```

Edit `src/main.voyd`. Saving recompiles the program and reloads the page, so the model starts over. Run `npm test` for Voyd tests and `npm run build` for the deployable app. The starter's `client.js` loads the compiled module and calls [`mountVxProgram`](#browser-runtime). You can change the model, messages and view entirely in Voyd.

The playground supplies time and canvas access. In a local project, choose the [browser services](#vx-browser-services) your app needs in `client.js`. The counter needs only the default mount. [Debounced search](#debounced-search) also needs permission to sleep.

### Compose markup

Importing `pkg::vx::all` brings the VX [markup provider](#markup-providers) into scope. Attribute names correspond to argument labels. Write a literal string in quotes, or put an expression such as `disabled={count == 0}` in braces. Use `{"Count: ${count}"}` to format a number as text. Use `{" "}` for an explicit space between adjacent elements.

Use an uppercase function name for a component. A parameter labeled `children` receives an array of child nodes. A component without that parameter accepts no children. A self-closing tag passes an empty array when the constructor takes children.

An array can appear alongside individual children. For example, `<ul>{posts.map((post) => <li>{post.title}</li>)}</ul>` puts each title in a list item. VX groups the array in a fragment without adding a wrapper to the HTML.

A component can omit its result annotation when Voyd can infer `Html` from its body. You can use the same component in a document or a running application.

Let's build a note picker. The model remembers the current filter and the selected title. Filtering leaves the selection alone. Picking a row leaves the filter alone.

<!-- example: picker.voyd#picker -->
```voyd
use pkg::vx::all

obj Model { query: String, selected: String }

@derive(Messages)
union Msg
  Search { text: String }
  Pick { title: String }

fn init() -> Model
  Model { query: "", selected: "None" }

fn update(model: Model, msg: Msg) -> Model
  match msg
    Search { text }: Model { query: text, selected: model.selected }
    Pick { title }: Model { query: model.query, selected: title }
```

The parent decides what it means to choose a note. The `Choice` component accepts a function named `on_choose` and calls it when the user activates the button. Each row captures its own `title`. The parent supplies the callback, so `Choice` can be reused with different message types.

<!-- example: picker.voyd#list -->
```voyd
fn Choice({ on_choose: fn(): (open) -> void, children: Array<Html> }) -> Html
  <button on_click={() => on_choose()}>{children}</button>

fn view(model: Model) -> Html
  var rows = Array<Html>()
  for title in ["Ferry", "Forest", "Harbor"]:
    if title.starts_with(model.query):
      let row: Html = <li key={title}>
        <Choice on_choose={() => Msg::pick(title: title)}>{title}</Choice>
      </li>
      rows.push(row)
  <section>
    <label>Find a note
      <input value={model.query} on_input={(e) => Msg::search(text: e.value)} />
    </label>
    <ul>{rows}</ul>
    <p>Selected: {model.selected}</p>
  </section>
```

In `<ul>{rows}</ul>` each entry in `rows` becomes a sibling. Give each row a stable string `key` unique among its siblings. A database ID works well. Positions change when a list is sorted, and editable titles can collide. The key lets VX move the existing element when the order changes.

Connect the picker to `run`. Try selecting **Harbor** and then typing `Fo`. Only **Forest** remains in the list, and the selected title is still **Harbor**.

<!-- example: picker.voyd#start -->
```voyd
pub fn main(): AppRuntime -> void
  run(init: init, update: update, view: view)
```

### Compute attributes

Use `css::classes` to join conditional class names, `css::styles` to assemble declarations, and `markup::attributes` to change an element after construction. Its callback gets mutable access to a copy of the attributes. The original tree keeps its value.

<!-- example: vx-helpers.voyd#style -->
```voyd
fn Badge({ active: bool }) -> Html
  let state = if active: "active" else: ""
  let color = if active: "#075985" else: "#475569"
  let style = css::styles([css::Style { name: "color", value: color }])
  let badge: Html = <span class={css::classes(["badge", state])} style={style}>Notes</span>
  markup::attributes(badge) do(~attrs):
    if active:
      attrs.aria_current = Some { value: "page" }
```

`aria_current` becomes `aria-current` in the DOM. The [attribute table](#elements-and-attributes) lists the labels and types accepted by each element. Styles use a restricted set of properties and values. A stylesheet and class names are the simplest way to apply a more elaborate design.

## Build a static blog

Salt & Pine is a journal with a home page and two articles. A reader can open any page directly from disk, follow links and read the whole site with JavaScript disabled. Voyd builds the HTML. Vite compiles the stylesheet, copies assets and serves a local preview.

### Start the journal

With Node 26, npm 11 and the Voyd CLI installed, create a new project.

```sh
voyd bootstrap journal --template vx-static
cd journal
npm install
npm test
npm run dev
```

Open the URL Vite prints and follow **The first ferry**. Keep the server running while you edit. Saving a Voyd file regenerates `.voyd-dev/` and reloads the current URL. Changing CSS updates styles in place.

The starter has three source files. To change the journal, start with `src/journal.voyd`. To change where and how files are written, open `src/lib/site.voyd`. The two entry points in `src/main.voyd` connect them.

<!-- example: vx-static/main.voyd -->
```voyd
use src::journal::generate_site
use src::lib::site
use std::fs

pub fn main(): fs::Fs -> void
  site::build(generate_site())

pub fn dev(): fs::Fs -> void
  site::build_dev(generate_site())
```

`npm run build` calls `main` to publish into `dist/`. During development, `npm run pages` calls `dev` to refresh `.voyd-dev/`. Both use the same application code. You can add configuration or supply different content at these entry points.

### Define posts and routes

The journal builds a `Site` in memory. Each call to `site.add` pairs an output filename with a complete HTML document. Register the home page once, then add one article per post. Use the same `post.file()` method for output filenames and links so they stay in sync.

<!-- example: vx-static/journal.voyd#routes -->
```voyd
use src::lib::site::Site
use pkg::vx::static::all

obj Post { slug: String, title: String, date: String, text: String }

impl Post
  fn file(self) = "${self.slug}.html"

pub fn generate_site() -> Site
  let entries = posts()
  var site = Site()
  site.add("index.html", <Home posts={entries} />)
  for post in entries:
    site.add(post.file(), <Article post={post} />)
  site
```

The sample content lives at the bottom of the file. Add a post with a unique slug, save and follow the new link from the home page.

<!-- example: vx-static/journal.voyd#posts -->
```voyd
fn posts() -> Array<Post>
  [
    Post {
      slug: "first-ferry",
      title: "The first ferry",
      date: "October 18",
      text: "At six the ferry took a single passenger across the bay. By the time it came back, every gull in the harbor had joined the queue."
    },
    Post {
      slug: "driftwood",
      title: "A bench for two",
      date: "October 11",
      text: "We found the plank on the beach after a storm. Two stumps and four nails later, we had a place to sit and watch the next one roll in."
    }
  ]
```

### Share one document layout

`Document` supplies the metadata, stylesheet and common layout. It accepts a title and the children between its tags. The renderer escapes the title, including the ampersand in “Salt & Pine”. Relative links work when the site is hosted in a subdirectory.

<!-- example: vx-static/journal.voyd#layout -->
```voyd
fn Document({ title: String, children: Array<Html> })
  <html lang="en">
    <head>
      <meta charset="utf-8" />
      <meta name="viewport" content="width=device-width,initial-scale=1" />
      <link rel="icon" href="data:," />
      <link rel="stylesheet" href="style.css" />
      <title>{title}</title>
    </head>
    <body class="bg-amber-50">
      <main class="prose prose-lg mx-auto my-24 px-6 font-serif prose-a:text-teal-900">
        {children}
      </main>
    </body>
  </html>
```

Each view chooses its own layout. `Home` maps the posts to an array of list items directly inside `<ul>`. `Article` passes one post’s title and content to the same layout.

<!-- example: vx-static/journal.voyd#views -->
```voyd
fn Home({ posts: Array<Post> })
  let title = "Salt & Pine"
  <Document title={title}>
    <small class="font-sans font-semibold text-orange-800">A coastal journal</small>
    <h1>{title}</h1>
    <ul class="list-none pl-0">{
      posts.map do(post):
        <li class="flex flex-wrap items-baseline justify-between gap-2 border-t py-4">
          <a href={post.file()}>{post.title}</a>
          <small class="font-sans font-semibold text-orange-800">{post.date}</small>
        </li>
    }</ul>
  </Document>

fn Article({ post: Post })
  <Document title={post.title}>
    <a href="index.html">← All notes</a>
    <article class="mt-12">
      <small class="font-sans font-semibold text-orange-800">{post.date}</small>
      <h1>{post.title}</h1>
      <p>{post.text}</p>
    </article>
  </Document>
```

To add a social title, put `<meta property="og:title" content={title} />` in the head. For a page with a different layout, pass another complete document to `site.add`. See [document elements](#document-elements) for supported metadata and links.

### Render before writing

The starter includes a small publishing library in `src/lib/site.voyd`. Import `Site` with `use src::lib::site::Site` or the module with `use src::lib::site`. Its public API works with any application that produces [complete documents](#document-elements).

| Call | Behavior |
| --- | --- |
| `var site = Site()` | Start an empty collection. |
| `site.add(file, document)` | Register a `String` filename and an `Html` document. This mutates the collection. Duplicate names remain visible until validation. |
| `site.render()` | Return `Result<Dict<String, String>, String>` containing HTML by filename or the first error. This pure operation leaves the site available for reuse. |
| `site::build(site)` | Check public asset names and publish to `dist/`. |
| `site::build_dev(site)` | Publish to `.voyd-dev/`. Vite serves the public assets separately. |

A site must include `index.html`. Each name has a slug of 1 to 200 lowercase ASCII letters, digits or hyphens followed by `.html`. Subdirectories, relative paths and reserved device names are rejected. Each document must satisfy [`render_document`](#html-trees), which adds `<!doctype html>`. An invalid page or duplicate filename stops the build before it changes any output.

### Test the generator

Run `npm test`. The journal test calls `render()` without filesystem grants, then checks both sides of each route. The file must exist in the rendered output and the home page must link to it.

<!-- example: vx-static/journal.voyd#tests -->
```voyd
test "the home page links to a rendered page for each post"
  match generate_site().render()
    Err { error }: panic(error)
    Ok { value: pages }:
      let home = pages.get("index.html") ?? panic("Missing index.html")
      assert(pages.len() == posts().len() + 1)
      for post in posts():
        assert(pages.contains(post.file()))
        assert(home.contains("href=\"" + post.file() + "\""))
```

To try the failure path, give both posts the same slug and save. The development server reports a duplicate filename and keeps the previous pages on disk. Restore a unique slug. Remove one post, save again and check that its link and old HTML file disappear.

### Publish changed pages and retire old ones

The publisher checks every destination before writing. It skips unchanged files, writes each changed page through a temporary sibling and renames it into place. Production also checks that top-level files in `public/` cannot overwrite HTML, `style.css` or `.voyd-*` files, even on a case-insensitive filesystem.

Keep `.voyd-pages` between builds. This manifest records which files belong to the generator. It records new names before publication and retires obsolete names only after successful writes. A missing manifest starts a new site. A malformed manifest or a collision with an unowned file stops publication.

Run one build at a time per output directory. Each rename is atomic. A disk or permission failure partway through publication can leave a mix of old and new pages. Fix the error and rerun. If `.voyd-next` remains after an interruption, inspect it and move it out of the directory before retrying.

### Grant access and deploy

The static starter keeps [named grant profiles](#named-grant-profiles) in `grants.json`. The `dev` profile publishes into `.voyd-dev`. Only `build` checks `public/` and publishes into `dist`. The `test` profile starts empty. Run the production generator without Vite from the project directory.

```sh
voyd run src --opt-level voyd --grants grants.json#build
```

| Operation | Allowed paths in `build` |
| --- | --- |
| `fs.read_dir` | `public` to check for asset collisions |
| `fs.create_dir` | `dist` |
| `fs.read_file` | `dist/.voyd-next`, `dist/.voyd-pages` and `dist/*.html` to detect interrupted writes, check ownership and skip unchanged pages |
| `fs.write_file` | `dist/.voyd-next` to stage a page or manifest |
| `fs.rename` | The staging file, manifest and HTML pages to publish a complete file |
| `fs.remove_file` | The staging file and obsolete HTML pages |

To load posts from disk, add `"fs.read_dir:articles"` and `"fs.read_file:articles/*.md"` to the `grants` arrays in `dev` and `build`. Add them to `test` if tests load posts. Loop over the [directory entries](#directory-entries) from `fs::read_dir("articles")`. For files with `entry.extension() == ".md"`, read the text with `entry.read_string()` and use `entry.stem()` as the starting point for a slug. Check the slug against the site’s filename rules. Declare `fs::Read` on an exported generator that performs these operations.

Rendering itself requires no grant. The grants apply to the Voyd program. As with any build tool, run Vite only in a trusted project.

For the finished site, stop the dev server and run the full build. The build uses Voyd optimizations for a one-time generator run and then compiles `style.css` with Tailwind. Put images and other static assets under `public/`.

```sh
npm run check
npm test
npm run build
npm run preview
```

Check the home page, open a direct article link and follow **All notes** back. Deploy the HTML, CSS and public assets from `dist/` to any static host. Exclude the local manifest and any unrelated files. Keep the manifest in your build directory. No Wasm file, Node server or client script is needed in production.

### Migrate an earlier static starter

Bootstrap a sibling project and keep your previous build as a backup. Copy your content and views into `src/journal.voyd`. Keep the new `src/main.voyd` and `src/lib/site.voyd` together.

If your old `pages()` returned records with `file`, `title` and `body`, move the loop into `generate_site()`. Create a `Site()` and register each record with `site.add(page.file, document(page))` if your existing `document` function already returns a complete page. Return the site after the loop.

If your starter used `render.mjs`, move the metadata and layout from `index.html` into `Document` and keep the new npm scripts and Vite configuration. Build into fresh output directories first. HTML from the old generator lacks an ownership manifest and can trigger a collision. Compare the results before retiring the old shell and script.

## VX applications

An application has one current model. A message can come from a control, a task that finished, or a source the app subscribes to. In each case the same `update` function decides what changes. This chapter builds on the [counter](#run-a-counter).

### Handle events

Each `on_` attribute stores a callback. When a user interacts with a control, the callback can send a message using one of the methods generated by `@derive(Messages)`. It can use values from the view, the event, or both.

| Handler | What reaches `update` |
| --- | --- |
| `on_click={() => Msg::clear()}` | The same `Clear` action on each click. The empty parameter list ignores the event. |
| `on_click={() => Msg::pick(title: title)}` | A `Pick` carrying the title captured when the row was built. |
| `on_input={(e) => Msg::edited(text: e.value)}` | An `Edited` carrying the text at the time of the edit. |

The attribute determines the type of `e`. On a text field, `on_input` supplies an `event::InputEvent`. On a checkbox, `on_change` supplies the same type and you can read `e.checked`. A [keyboard handler](#event-handlers) can read `e.key`. Each event is a snapshot you can use without querying the control again.

Use `Msg::clear()` in a handler to post a message. Use `Msg::Clear {}` in a test, task or subscription that needs the value itself. Handlers return `void`, so building a message there without posting it has no effect.

The generated methods use snake case and take the fields of each variant as labeled arguments. For instance, `EditTitle { text: String }` gives you `Msg::edit_title(text: "Harbor")`. You can also send an existing value with `messages::post<Msg>(message)`. This works for other message types too. A counter with an `i32` message can use `on_click={() => messages::post<i32>(1)}`.

A callback can post nothing, for example when a key press is irrelevant. If it posts several messages, VX applies `update` to each in order, passing the new model to the next call. Only then does it render once. An empty batch skips rendering.

### Debounced search

Open [debounced search](/playground/?example=notes) and choose **Run**. Type `f`, then quickly type `erry`. The field updates on each edit. The list appears after you pause for 300 milliseconds. Clear the field during the wait and no results should appear.

The model stores the text, the last set of matches and whether a search is in progress. The messages describe three events. The user edited the field, the user cleared it or a search finished.

<!-- example: notes.voyd#app -->
```voyd
use std::time
use pkg::vx::all

obj Model { query: String, results: Array<String>, pending: bool }

@derive(Messages)
union Msg
  Edited { text: String }
  Clear
  Found { titles: Array<String> }

fn init() -> Model
  Model { query: "", results: [], pending: false }

fn search(query: String) -> Array<String>
  let notes = ["First ferry", "Garden notes", "Coffee on the dock"]
  notes.filter((title) => title.contains(query))

fn edit(text: String) -> Model
  let query = text.trimmed().to_string()
  if query.is_empty():
    cancel_latest("notes.search")
    return init()
  perform_latest<Msg>("notes.search") do:
    time::sleep(300i64)
    Msg::Found { titles: search(query) }
  Model { query: text, results: [], pending: true }

fn update(model: Model, msg: Msg) -> Model
  match msg
    Edited { text }: edit(text)
    Clear: edit("")
    Found { titles }:
      Model { query: model.query, results: titles, pending: false }

fn view(model: Model) -> Html
  let status = if
    model.pending: "Searching…"
    model.query.is_empty(): "Try ferry or Garden"
    model.results.is_empty(): "No matches"
    else: model.results.join(separator: ", ")
  <section>
    <label>Find a note
      <input type="search" value={model.query}
        on_input={(event) => Msg::edited(text: event.value)} />
    </label>
    <button on_click={() => Msg::clear()} disabled={model.query.is_empty()}>Clear</button>
    <p aria_live="polite">{status}</p>
  </section>

pub fn main(): (AppRuntime, time::Sleep) -> void
  run(init: init, update: update, view: view)
```

**Follow one edit through the app.**

1. The `on_input` handler copies `event.value` into `Edited`. Typing `ferry` delivers `Msg::Edited { text: "ferry" }` on the last edit.
2. `edit` returns a model with the user's original text. The `value` attribute keeps the field synchronized with the model. The trimmed text goes to the search.
3. `perform_latest` registers one task under `"notes.search"`. VX commits the view showing **Searching…** before starting the task. While it sleeps, other messages can reach `update`.
4. A new edit supersedes the previous task. Clearing the field calls `cancel_latest` without starting a replacement. VX ignores an obsolete answer even if the provider finishes after cancellation.
5. `Found` carries the matches back to `update`. It clears the pending flag. The task never writes the model directly.

`<Msg>` on `perform_latest` selects the complete message union. A single constructor such as `Msg::Found` can otherwise give a generic call the narrower type of just that variant.

For local use, paste the example into the [browser starter](#start-a-browser-project) and add `services: ["time.sleep"]` in `client.js`. The `time.sleep` service lets `time::sleep` suspend without granting access to clock readings. The value `300i64` is a duration in milliseconds.

### Choose how work runs

| When the app needs to… | Use |
| --- | --- |
| Filter a small in-memory list immediately | Calculate the result in `update`. |
| Queue another transition | `dispatch<Msg>(message)` |
| Send a message once after a delay | `delay<Msg>(500i64, message)` |
| Start an independent operation | `perform<Msg>() do: …` |
| Keep only the latest answer for a search or preview | `perform_latest<Msg>(key) do: …` |
| Stop caring about an answer | `cancel_latest(key)` |
| Focus a newly visible input without sending a message | `after_render() do: …` |
| Listen for as long as the model requests it | [A subscription](#subscriptions-and-timers) |

Call these scheduling functions inside `init` or `update`, including functions they call. Both return a model. Views and subscription descriptions are pure. An event handler posts to the current queue. Use `dispatch` in `update` for a separate turn. Keep each task's inputs in local values. Voyd closures capture snapshots, so editing the field again cannot change the query a task already holds.

Schedule multiple independent tasks in one transition by calling `perform` several times. VX starts them after the view commits. Their messages arrive in completion order. Put dependent operations in a single task. Calling a service directly in `update` makes that transition wait for the answer and the operation can run before the view is committed.

For a fallible operation, put its `Result` in a message and handle both cases in `update`. A panic ends the run. Cancellation is cooperative. It can stop a wait and suppress a stale result, but a save already accepted by a server can still take effect. Sequence writes or give the server a request identifier when ordering matters.

### Supply application services

The search above is an ordinary function. When several features need a replaceable source of notes, describe it with a [trait](#traits) and choose a provider with [`with`](#handlers). Try the next two blocks together in a fresh `src/main.voyd`. The first defines the search operation and tests it with a small in-memory notebook.

<!-- example: notebook.voyd#provider -->
```voyd
use pkg::vx::all

trait Notes
  fn search(self, text: String) -> Array<String>

obj Notebook { titles: Array<String> }

impl Notes for Notebook
  fn search(self, text: String) -> Array<String>
    self.titles.filter((title) => title.contains(text))

fn lookup(query: String): Notes -> Array<String>
  Notes::search(query)

test "use a small notebook"
  with Notes = Notebook { titles: ["Harbor", "Hill"] }
    assert(lookup("Har") == ["Harbor"])
```

Install the provider around `run`. The task started by `init` inherits this provider. The first view shows **Loading**. When the task returns an array of titles, `update` replaces the empty model and the view shows **Harbor**.

<!-- example: notebook.voyd#service -->
```voyd
fn init() -> Array<String>
  perform<Array<String>>(() => lookup("Har"))
  []

fn update(model: Array<String>, titles: Array<String>) -> Array<String>
  titles

fn view(titles: Array<String>) -> Html
  let status = if titles.is_empty(): "Loading" else: titles.join(separator: ", ")
  <p>{status}</p>

pub fn main(): AppRuntime -> void
  with Notes = Notebook { titles: ["Harbor", "Hill"] }
    run(init: init, update: update, view: view)
```

VX supplies the scheduling scope. Your program supplies `Notes`. Only services implemented across the host boundary need [published capabilities](sdk.md#publishing-a-capability). If a later notebook uses HTTP, declare the network effect it uses and supply its grant in the browser.

### Subscriptions and timers

A subscription describes a source of future messages for the **current** model. A timer only needs a clock while it is running. Give it a key that stays the same across ticks.

<!-- example: timer.voyd#tick -->
```voyd
use pkg::vx::all
use pkg::vx::browser::{ Document, element_ref }

obj Model { running: bool, ticks: i32 }

@derive(Messages)
union Msg
  Start
  Pause
  Tick

fn init() -> Model = Model { running: false, ticks: 0 }

fn update(model: Model, msg: Msg) -> Model
  var state = model
  match msg
    Start: state.running = true
    Pause:
      state.running = false
      after_render() do:
        Document::focus(element_ref("start"))
        void
    Tick:
      if state.running:
        state.ticks += 1
  state

fn subscriptions(model: Model) -> Sub<Msg>
  if model.running:
    return sub::every<Msg>(key: "clock", millis: 1000, value: Msg::Tick {})
  sub::none()
```

The model has `running: bool` and `ticks: i32`. The messages are `Start`, `Pause` and `Tick`. A tick already queued when the user presses Pause is harmless because `update` checks `running`. The pause branch asks for focus after the new view enables the Start button.

<!-- example: timer.voyd#controls -->
```voyd
fn view(model: Model) -> Html
  <section>
    <p>{"Ticks: ${model.ticks}"}</p>
    <button id="start" disabled={model.running} on_click={() => Msg::start()}>Start</button>
    <button disabled={not model.running} on_click={() => Msg::pause()}>Pause</button>
  </section>

pub fn main(): (AppRuntime, Document) -> void
  run(init: init, update: update, view: view, subscriptions: subscriptions)
```

Mount this example with `services: ["timers", "document"]`. VX compares each subscription's key and configuration with the previous frame. Keeping `"clock"` and the duration unchanged preserves the running interval. Changing the duration replaces it. Returning `sub::none()` releases it.

Use `sub::batch([…])` for several sources. Keys must be unique within a scope. Different children may reuse local keys. See [subscription sources](#subscription-sources) for keyboard, location, storage and animation events.

### Keyed child state

Open [keyed editors](/playground/?example=editors). Type into A and B before the first preview appears. Reverse their order. Each preview follows its editor. Toggle A off and on. B keeps its draft and A starts empty.

Each editor owns a `Draft` and emits `Edit` messages. It uses the same local task key for every preview.

<!-- example: editors.voyd#child -->
```voyd
use std::time
use pkg::vx::all

obj Draft { text: String, preview: String }

@derive(Messages)
union Edit
  Type { text: String }
  Preview { text: String }

fn empty(id: String) -> Draft = Draft { text: "", preview: "" }

fn edit(draft: Draft, msg: Edit) -> Draft
  match msg
    Type { text }:
      perform_latest<Edit>("preview") do:
        time::sleep(200i64)
        Edit::Preview { text }
      Draft { text, preview: draft.preview }
    Preview { text }: Draft { text: draft.text, preview: text }

fn editor(id: String, draft: Draft) -> Html
  <section key={id}>
    <label>{id}
      <input value={draft.text}
        on_input={(e) => Edit::type(text: e.value)} />
    </label>
    <p>{draft.preview}</p>
  </section>
```

The parent chooses the visible IDs and stores one draft per ID. It translates each child message to `Msg::Editor`, preserving the ID that produced it.

<!-- example: editors.voyd#parent -->
```voyd
obj Model { ids: Array<String>, drafts: Component<Draft> }

@derive(Messages)
union Msg
  Editor { id: String, message: Edit }
  Reverse
  Toggle

fn init() -> Model
  let ids = ["A", "B"]
  var drafts = Component<Draft>()
  drafts.retain(ids, empty)
  Model { ids, drafts }

fn update(model: Model, msg: Msg) -> Model
  var next = model
  match msg
    Editor { id, message }:
      match model.drafts.get(id)
        Some { value }:
          let wrap = (event: Edit) => Msg::Editor { id, message: event }
          let changed = scoped<Edit, Msg, Draft>(id, wrap) do:
            edit(value, message)
          next.drafts.replace(id, changed)
          void
        None: void
    Reverse:
      if model.ids.len() == 2:
        next.ids = [model.ids.at(1), model.ids.at(0)]
    Toggle:
      next.ids = if model.ids.len() == 2: ["B"] else: ["A", "B"]
      next.drafts.retain(next.ids, empty)
  next

fn view(model: Model) -> Html
  var children = Array<Html>()
  for id in model.ids:
    let draft = model.drafts.get(id) ?? empty(id)
    children.push(map_view<Edit, Msg>(editor(id, draft),
      (event) => Msg::Editor { id, message: event }, scope: id))
  <main>
    <button on_click={() => Msg::reverse()}>Reverse</button>
    <button on_click={() => Msg::toggle()}>Toggle A</button>
    {children}
  </main>

pub fn main(): (AppRuntime, time::Sleep) -> void
  run(init: init, update: update, view: view)
```

The same ID has three jobs.

- `key={id}` identifies a DOM element among its siblings. Reordering preserves the node.
- `drafts.retain(ids, empty)` initializes new state and drops removed state. `get` reads a snapshot. `replace` stores the next child state if the ID still exists.
- `map_view(..., scope: id)` routes controls, and `scoped(id, wrap)` routes task answers. They give each editor its own `"preview"` key. On removal, VX cancels that scope's work and ignores messages from its old lifetime.

Map a child's subscriptions with `sub::map(sub, wrap, scope: id)`. If a child needs to keep work alive while it has no event bindings or sources, include `sub::keep_alive(id)` in the parent's subscriptions. A DOM key by itself carries no scheduling information.

### Split an app into modules

Keep a feature's state, messages, update and view together. For the [two editors](#keyed-child-state), move the child definitions to `src/editor.voyd`. Export `Draft`, `Edit`, `empty`, `edit` and `editor` with `pub`. Keep the parent's `Model`, `Msg` and entry point in `src/main.voyd`. Import the five names there with `use src::editor::{ Draft, Edit, empty, edit, editor }`. Each file needs its own imports for the standard library names it uses. See [modules and visibility](#modules-and-visibility).

The parent decides which editors exist and how to route their messages. Each child knows how to edit one draft. If both editors need a common list of tags, store it once in the parent and pass it to each view. If both need to look up tags on demand, install a shared [provider](#supply-application-services) around `run`.

### Test a transition

The [counter](#run-a-counter) tests an update directly. Use the same approach for a completion message. A test can supply the result without advancing time or rendering a page.

<!-- example: notes.voyd#test -->
```voyd
test "a completed search keeps the original query"
  let pending = Model { query: "ferry", results: [], pending: true }
  let next = update(pending, Msg::Found { titles: search("ferry") })
  assert(next.query == "ferry" and not next.pending)
  assert(next.results == ["First ferry"])
```

For a task that suspends, exercise a mounted app with a controllable `clock`. Start a search, edit again, finish the second wait first and verify that the old result cannot replace it. Await `app.idle()` to drain queued work. It does not advance time or wait for sleeping tasks. Always `await app.dispose()` in cleanup.

For a larger example, try [the VX wiki](/playground/?example=wiki). Its model separates saved pages from the current draft so Cancel can restore the original text.

## VX browser services

A browser mount connects a Voyd program to a DOM container. The app declares which effects it calls. The page hosting the app chooses which services to supply.

### Mount an application

Start with the [browser starter](#start-a-browser-project) and put the [notes example](#debounced-search) in `src/main.voyd`. In `client.js`, replace the line beginning `const app = mountVxProgram` with this call. The starter already imports `mountVxProgram` from `@voyd-lang/vx-dom/browser` and compiles the Wasm module.

<!-- example: vx.ts#mount -->
```typescript
const app = mountVxProgram({
  container,
  program,
  services: ["time.sleep"],
});
```

Keep the returned handle. Await `app.ready` for the first render. The starter awaits `app.outcome` to report an unexpected failure and calls `app.dispose()` during hot reload. If your page removes the app itself, await disposal before reusing its container.

Choose services separately for reading, changing and observing data. For example, an app that copies a link can call `ClipboardWrite::write(url)` with just `services: ["clipboard.write"]`. Reading the clipboard needs its own grant.

| Mount service | Voyd effect or subscription |
| --- | --- |
| `api.read` | `ApiRead` for same-origin GET requests under `/api/` |
| `api.write` | `ApiWrite` for same-origin JSON POST requests under `/api/` |
| `time.sleep`, `time.clock` | `time::Sleep` for delays, `time::Clock` for clock readings |
| `timers` | `sub::every` and `sub::animation_frames` |
| `time` | `time.sleep` and `time.clock`. Request `timers` separately for subscriptions. |
| `navigation.location` | `LocationRead` and `sub::location_changes` |
| `navigation.history` | `Navigation` for same-origin routes and history |
| `navigation.external` | `ExternalNavigation` for loading another page |
| `storage.read`, `storage.write` | `storage.read` enables `StorageRead` and `sub::storage_changes`. `storage.write` enables `StorageWrite` to write, remove or clear keys. |
| `clipboard.read`, `clipboard.write` | `ClipboardRead` and `ClipboardWrite` respectively |
| `canvas.measure`, `canvas.draw` | `CanvasMeasure` for text metrics, `CanvasDraw` for painting |
| `document` | `Document` for title, selection, focus and scrolling |
| `channels` | `Channels` and `sub::broadcasts` |
| `keyboard`, `window` | [Keyboard and window subscriptions](#subscription-sources) |

Use `Routing` for `LocationRead & Navigation`, `Storage` for `StorageRead & StorageWrite`, `Clipboard` for `ClipboardRead & ClipboardWrite` and `Canvas` for `CanvasDraw & CanvasMeasure`. The corresponding mount groups are `routing`, `storage`, `clipboard` and `canvas`. Each includes the two services for that [alias](#naming-a-group-of-effects). Leaving the current origin always requires `navigation.external`.

A missing grant prevents a required operation from running. Even with a grant, a browser can still deny a request. For example, writing to storage can fail when the user's quota is full. The next app shows how to present that failure in the view.

### Navigation and forms

Build a small notes filter that follows the URL, remembers a preference and resets on Escape. Use the next four blocks together as `src/main.voyd`. Mount it with `services: ["routing", "storage", "document", "keyboard"]`. When serving the app, make both `/notes` and `/archive` load the same HTML shell so a refresh works on either page.

<!-- example: browser.voyd#model -->
```voyd
use pkg::vx::all
use pkg::vx::browser::{ LocationRead, Navigation, Routing, Document,
  StorageRead, StorageWrite, Storage, Area, Status, element_ref }

obj Model { path: String, filter: String, status: String }

@derive(Messages)
union Msg
  Visit { path: String }
  Arrived { location: browser::Location }
  Choose { filter: String }
  Save { filter: String }
  Key { key: String }
  Done { status: String }

fn complete(result: Status) -> Msg
  match result
    Ok: Msg::Done { status: "Saved" }
    Err { error }: Msg::Done { status: error }
```

Read the location and saved preference once in `init`. Subscribe to changes so the Back and Forward buttons update the model. Keep a real `href` for links. On an `<a>` with `on_click`, `internal={true}` handles ordinary same-origin clicks and leaves modified clicks, downloads and external links to the browser.

<!-- example: browser.voyd#route -->
```voyd
fn init() -> Model
  let path = LocationRead::location().path
  let saved = StorageRead::read(Area::Local {}, "notes.filter")
  match saved
    Ok { value }: Model { path, filter: value ?? "all", status: "" }
    Err { error }: Model { path, filter: "all", status: error }

fn subscriptions(model: Model) -> Sub<Msg>
  sub::batch([
    sub::location_changes("url", (location) => Msg::Arrived { location }),
    sub::key_down("shortcuts", (event) => Msg::Key { key: event.key })
  ])

fn link(path: String, title: String) -> Html
  <a href={path} internal={true} on_click={() => Msg::visit(path: path)}>{title}</a>
```

A request to visit a page and the resulting location change are separate messages. Update the route only on `Arrived` so typing a URL, following a link and traversing history have one path through the view. The storage task turns both success and failure into a status the reader can see.

<!-- example: browser.voyd#update -->
```voyd
fn update(model: Model, msg: Msg) -> Model
  var next = model
  match msg
    Visit { path }:
      match Navigation::push(path)
        Ok: void
        Err { error }: next.status = error
    Arrived { location }:
      next.path = location.path
      after_render() do:
        Document::title(location.path)
        Document::focus(element_ref("heading"))
        void
    Choose { filter }: next.filter = filter
    Save { filter }:
      perform<Msg>() do:
        complete(StorageWrite::write(Area::Local {}, "notes.filter", filter))
    Key { key }:
      if key == "Escape":
        next.filter = "all"
    Done { status }: next.status = status
  next
```

The select is controlled. Its `value` comes from the model and `on_change` reports a new string. On submit, `form.get("filter")` reads the field named `filter`. The `id` connects its label and the `name` includes it in the form. `prevent_default` cancels the browser's native form submission immediately. A decision made later in `update` would arrive too late.

<!-- example: browser.voyd#form -->
```voyd
fn view(model: Model) -> Html
  <main>
    <nav>{link("/notes", "Notes")} {link("/archive", "Archive")}</nav>
    <h1 id="heading" tabindex={-1}>{model.path}</h1>
    <form on_submit={(form) => Msg::save(filter: form.get("filter") ?? "all")}
      submit_options={event::options(prevent_default: true)}>
      <label html_for="filter">Show</label>
      <select id="filter" name="filter" value={model.filter}
        on_change={(e) => Msg::choose(filter: e.value)}>
        <option value="all">All notes</option>
        <option value="starred">Starred notes</option>
      </select>
      <button type="submit">Save filter</button>
    </form>
    <output aria_live="polite">{model.status}</output>
  </main>

pub fn main(): (AppRuntime, Routing, Storage, Document) -> void
  run(init: init, update: update, view: view, subscriptions: subscriptions)
```

Choose **Starred notes**, save and reload. The preference survives. Press **Escape**. The visible choice returns to **All notes** without changing the saved preference until you save again.

### Document operations

An `ElementRef` identifies one element inside the mount. Use `element_ref("heading")` and the same string for its `id`. In a repeated child, create `element_ref("title", scope: id)` and use the returned `.id` in markup so each editor has its own target. A missing or ambiguous target returns `Err`.

Call `after_render` to focus, scroll or select text in a newly created node. Use `perform` instead when the result should change the model. The browser service operations below return `Status`, an alias for `Result<Unit, String>`, unless another result is shown.

| Operation in `pkg::vx::browser` | Effect |
| --- | --- |
| `Document::title(text)` | Change the page title. |
| `Document::focus(target)`, `Document::blur(target)` | Move focus to or away from an element. Use `tabindex={-1}` to focus a heading from code. |
| `Document::select(target, start, end)` | Set a text selection with `i32` offsets in browser UTF-16 units. The end is exclusive. |
| `Document::scroll(target, left, top)` | Set the element's scroll position in CSS pixels, both `f64`. |
| `Document::scroll_into_view(target)` | Ask the browser to reveal the element. |
| `Document::scroll_window_to(left, top)`, `Document::scroll_window_by(dx, dy)` | Move the window to a position or by a distance in CSS pixels, using finite `f64` values. |
| `LocationRead::location() -> browser::Location` | Read `href`, `path`, `query` and `hash` as strings. Nonempty query and hash include `?` and `#`. |
| `Navigation::push(url)`, `Navigation::replace(url)` | Add or replace a same-origin HTTP or HTTPS history entry. |
| `Navigation::hash(fragment)` | Push a fragment, with or without the leading `#`. |
| `Navigation::go(steps)`, `back()`, `forward()` | Request history traversal. The offset is a nonzero `i32`. Observe the destination through `sub::location_changes`. |
| `ExternalNavigation::external(url)` | Navigate the browser to an HTTP or HTTPS URL. This can unload the app. |

### Stored and shared data

Use `Area::Local {}` for local storage and `Area::Session {}` for session storage. Keys, values, channel names and clipboard contents are strings. Choose a prefix for keys shared by apps on the same origin.

| Operation in `pkg::vx::browser` | Result |
| --- | --- |
| `StorageRead::read(area, key)` | `Result<Optional<String>, String>`. `Ok` with `None` means the key was absent. |
| `StorageWrite::write(area, key, value)`, `StorageWrite::remove(area, key)` | `Status`. Also update the local model. Browsers send storage events to other documents. |
| `StorageWrite::clear(area)` | `Status`. Removes every key in the storage area, including keys used by other apps on this origin. Use `remove` for a single preference. |
| `Channels::publish(channel, text)` | `Status`. Use `sub::broadcasts` to receive strings from a named BroadcastChannel. Validate incoming data before using it. |
| `ClipboardRead::read()`, `ClipboardWrite::write(text)` | `Result<String, String>` and `Status` respectively. A secure context, permission and recent user action may be required. Give the user a manual alternative on failure. |

### Draw on a canvas

Try the [drawing pad](/playground/?example=canvas). Press and drag. The pointer positions, circle radius and frame size use CSS pixels. The browser scales the backing bitmap for the display. A local mount needs `services: ["canvas.draw"]`.

A canvas frame is a complete list of drawing operations. Schedule it after the view commits so the target exists. The first frame places the dot in the center. A rejected frame leaves the previous drawing visible.

<!-- example: canvas.voyd#draw -->
```voyd
use pkg::vx::all
use pkg::vx::browser::element_ref
use pkg::vx::canvas::{ CanvasDraw, Draw, draw }

obj Point { x: f64, y: f64 }
obj Model { dot: Point, held?: i32, error: String }

@derive(Messages)
union Msg
  Press { event: event::PointerEvent }
  Move { event: event::PointerEvent }
  Release { id: i32 }
  Painted { error: String }

fn paint(dot: Point) -> Msg
  let commands: Array<Draw> = [
    Draw::FillStyle { color: "#e0f2fe" },
    Draw::FillRect { x: 0.0, y: 0.0, width: 280.0, height: 160.0 },
    Draw::FillStyle { color: "#0369a1" },
    Draw::Begin {},
    Draw::Arc { x: dot.x, y: dot.y, radius: 12.0, start: 0.0, end: 6.284, anticlockwise: false },
    Draw::Fill {}
  ]
  match draw(element_ref("pad"), width: 280, height: 160, commands: commands)
    Ok: Msg::Painted { error: "" }
    Err { error }: Msg::Painted { error }

fn init() -> Model
  let dot = Point { x: 140.0, y: 80.0 }
  perform_latest<Msg>("paint", () => paint(dot))
  Model { dot, error: "" }
```

Track the pointer that started the drag. Replace older requests under the same paint key. Receiving `Painted` updates the error display without requesting another drawing.

<!-- example: canvas.voyd#move -->
```voyd
fn move(event: event::PointerEvent) -> Model
  let dot = Point { x: event.x, y: event.y }
  perform_latest<Msg>("paint", () => paint(dot))
  Model { dot, held: event.pointer_id, error: "" }

fn update(model: Model, msg: Msg) -> Model
  var next = model
  match msg
    Press { event }: return move(event)
    Move { event }:
      if model.held == Some { value: event.pointer_id }:
        return move(event)
    Release { id }:
      if model.held == Some { value: id }:
        next.held = None {}
    Painted { error }: next.error = error
  next
```

Request capture during `pointerdown`. The canvas keeps receiving movement if the pointer crosses its boundary. Handle release, cancellation and lost capture so a drag cannot remain active indefinitely.

<!-- example: canvas.voyd#pad -->
```voyd
fn view(model: Model) -> Html
  let release = (e: event::PointerEvent) => Msg::release(id: e.pointer_id)
  <section>
    <p>Press and drag to move the dot.</p>
    <canvas id="pad" width={280} height={160} style="touch-action:none"
      on_pointerdown={(e) => Msg::press(event: e)}
      pointerdown_options={event::options(capture_pointer: true)}
      on_pointermove={(e) => Msg::move(event: e)}
      on_pointerup={release} on_pointercancel={release}
      on_lostpointercapture={release}>A blue dot on a light background.</canvas>
    <p aria_live="polite">{model.error}</p>
  </section>

pub fn main(): (AppRuntime, CanvasDraw) -> void
  run(init: init, update: update, view: view)
```

For continuous motion, subscribe to `sub::animation_frames` only while the model is animating. Compute elapsed time from consecutive timestamps so the speed is independent of the display's refresh rate. See [drawing commands](#drawing-commands) for paths, transforms, text and compositing.

### Serve interactive pages

A profile should open at its own URL, show its contents before JavaScript loads and let the visitor edit a draft. Use `vx-ssr` when the data comes from a server at request time. Use [static pages](#build-a-static-blog) when a build can produce all the HTML in advance, or a [browser app](#start-a-browser-project) when the first screen can wait for the client.

```sh
voyd bootstrap pages --template vx-ssr
cd pages
npm install
npm run dev
```

Open `/people/ada` and look for the bio in the HTML source. Type a draft, choose **Posts**, then **Oldest first**. Both the profile and its child render again. The draft stays put. Choose **Home**, then go Back. The draft starts empty because the profile left the screen.

#### Define a route once

Open `src/routes.voyd`. Both programs import the same route family.

<!-- example: vx-ssr/routes.voyd -->
```voyd
use pkg::vx::routing::{ Routes, route }

@derive(Routes)
pub union Route
  @route("/")
  Home
  @route("/people/:user")
  Profile { user: String }
  @route("/people/:user/posts")
  Posts { user: String }

// Widen a variant to its route family before calling the derived method.
pub fn path(route: Route) -> String = route.url()
```

`Route::parse("/people/ada")` returns a `Some` containing the profile variant with `user` set to `"ada"`. Use `path(Route::Profile { user: "ada" })` to produce the same URL for a link. A missing match returns `None`, which the starter turns into HTTP 404.

Use absolute pathnames. Each capture names one `String` field. For example, `/people/:user/posts/:id` expects both `user` and `id`. Values must be nonempty ASCII letters, digits, underscores or hyphens. Validate user input before building a URL. Invalid parameters can panic during generation. Fixed paths win over captures, then declaration order breaks ties. Query strings, fragments and percent decoding are outside this parser.

#### Give each page its own data

A page receives the part of the URL that matched it and the public data its loader returned. Start with `src/pages/posts.voyd`. The posts have no local state, so `ssr::read_only` needs only a view.

<!-- example: vx-ssr/pages/posts.voyd -->
```voyd
use pkg::vx::all
use src::routes::{ Route, path }

pub obj Data { titles: Array<String> }

pub fn page() -> ssr::ReadOnly<Route::Posts, Data>
  ssr::read_only(view)

fn view(route: Route::Posts, data: Data): ssr::CurrentLocation -> Html
  let oldest = (ssr::current().get("sort") ?? "") == "oldest"
  let target = path(route) + (if oldest: "" else: "?sort=oldest")
  <article class="prose prose-slate mt-8">
    <h2>{"Posts by @" + route.user}</h2>
    {ssr::link(if oldest: "Newest first" else: "Oldest first", target)}
    <ol>{data.titles.map((title) => <li>{title}</li>)}</ol>
  </article>
```

The loader lives beside the page in `src/pages/posts/server/load.voyd`. It reads the same sort order as the view. Opening the sorted URL directly produces the right order in the first HTML response.

<!-- example: vx-ssr/pages/posts/server/load.voyd -->
```voyd
use pkg::vx::ssr
use src::pages::posts::Data
use src::routes::Route

pub fn load(route: Route::Posts): ssr::CurrentLocation -> Data
  if (ssr::current().get("sort") ?? "") == "oldest":
    return Data { titles: ["Morning walk", "In the garden"] }
  Data { titles: ["In the garden", "Morning walk"] }
```

#### Keep a parent's state while changing children

The profile owns an editable draft. Its `Page` arguments are the route variant, public data, local model and message type, in that order. `init` runs when the page enters the screen. `update` handles its messages. `view` places the active child in the `outlet`. On the profile's own URL that outlet is empty.

<!-- example: vx-ssr/pages/profile.voyd -->
```voyd
use pkg::vx::all
use src::routes::{ Route, path }

pub obj Data { bio: String }

@derive(Messages)
union Msg
  Edit { text: String }

pub fn page() -> ssr::Page<Route::Profile, Data, String, Msg>
  ssr::Page { init: (data) => "", update, view }

fn update(draft: String, msg: Msg) -> String
  match msg
    Edit { text }: text

fn view(route: Route::Profile, data: Data, draft: String, outlet: Html): ssr::CurrentLocation -> Html
  <section>
    <article class="prose prose-slate">
      <h1>{"@" + route.user}</h1>
      <p>{data.bio}</p>
    </article>
    <label class="mt-8 block font-semibold">Private draft
      <input class="mt-2 block w-full rounded-xl border border-slate-300 bg-white p-3 font-normal"
        placeholder="Write a note…" value={draft} on_input={(e) => Msg::edit(text: e.value)} />
    </label>
    <p class="mt-3 text-sm text-slate-600">Opening Posts keeps this draft. Going Home clears it.</p>
    <nav aria_label="Profile" class="mt-6 flex gap-6 border-b border-slate-200 pb-2 text-sm font-semibold text-teal-800">
      {ssr::link("Overview", path(route), active_class: "underline")}
      {ssr::link("Posts", path(Route::Posts { user: route.user }), active_class: "underline")}
    </nav>
    {outlet}
  </section>
```

The loader returns only the bio. The user name is already in the route. The browser owns the draft.

<!-- example: vx-ssr/pages/profile/server/load.voyd -->
```voyd
use src::pages::profile::Data
use src::routes::Route

pub fn load(route: Route::Profile) -> Data
  let bio = if route.user == "ada": "Photographer, gardener and weekend walker." else: "New here."
  Data { bio }
```

#### Compose the screen

List the public records in a flat union. Put the hierarchy in the site builder. Both programs import this function from `src/site.voyd`.

<!-- example: vx-ssr/site.voyd#tree -->
```voyd
pub type PageData = home::Data | profile::Data | posts::Data

pub fn site(): () -> ssr::Site<Route, PageData>
  let pages = ssr::pages<Route, PageData>()
  pages
    .add(home::page())
    .add(profile::page(), children: pages.add(posts::page()))
    .layout(shell, status: status)
```

`ssr::pages<Route, PageData>()` starts an empty tree. Each `.add` returns a new builder, so you can reuse the empty one for each group of children. The route type supplies the parser. `@derive(Routes)` implements `pkg::vx::routing::RouteParser<Route>` with a static `parse(path: String) -> Optional<Route>` method. VX selects that method when you call `.layout`. A custom route family can implement the same trait directly.

For `/people/ada/posts`, VX matches the profile at `/people/ada` and Posts at the full pathname. It renders Posts first, passes that result to Profile and passes the composed profile to `shell(outlet)`. The shell renders the navigation shared by all pages. Add further levels with `children: pages.add(...)`. Each parent must match a complete URL prefix. Register each route once. A duplicate matching sibling or loader is a configuration error detected when that route is used.

Use the constructor that matches the page's needs.

| Page definition | View arguments | Child placement |
| --- | --- | --- |
| `ssr::read_only(view)` returning `ssr::ReadOnly<R, D>` | `route, data` | After the view |
| `ssr::simple(init: init, update: update, view: view)` | `data, model` | After the view |
| `ssr::Page { init, update, view }` | `route, data, model, outlet` | Place `{outlet}` once in the view |

Use `.add(media::page(), layout: gallery)` for a reusable wrapper. VX calls `gallery(route, body)` with the page's own route and its already composed view. This works at every level, including leaves. A parent that already positions its children needs no extra layout. The outer `.layout(shell, status: status)` completes the site. The optional `status` function receives `ssr::LoadState` with `Idle`, `Pending { path }` or `Failed { path, error }`. The default shows an alert on failure.

#### Read the current location

While viewing `/people/ada/posts?sort=oldest`, the profile still receives `Route::Profile { user: "ada" }`. Use it to build links for that user. To inspect the whole visit, declare `ssr::CurrentLocation` on a loader, view, layout or helper. VX supplies this effect locally during loading and rendering. It needs no browser grant.

| Expression | Value on this visit |
| --- | --- |
| `ssr::current().path` | `"/people/ada/posts"` |
| `ssr::current().query` | `"?sort=oldest"`, or `""` without a query |
| `ssr::current().url()` | `"/people/ada/posts?sort=oldest"` |
| `ssr::current().get("sort")` | The first decoded value as an `Optional<String>` |
| `ssr::current().get_all("tag")` | All decoded values in order, here an empty array |
| `ssr::current().params` | An ordered array of `{ name, value }` records |

A query change reloads data while retaining models at matching pathnames. Changing `ada` to another user starts a fresh profile. Fragments stay in the browser. For a live browser URL including its hash, use [browser navigation](#document-operations) outside server rendering.

`ssr::link(label, path, class: normal, active_class: active)` renders an anchor. Both classes are optional. The active style applies to exact and descendant paths. Only the exact page gets `aria-current="page"`. Include a query in the target if it should participate in exact matching. Use an encoded, root-relative URL for in-app navigation. The browser handles links with fragments, such as `#details`, and links that need URL normalization.

#### Register server loaders

In `src/server.voyd`, pair each page with a function accepting its route variant and returning its data. The compiler checks each pair. The shared hierarchy decides which functions run, in order from parent to child.

<!-- example: vx-ssr/server.voyd#loaders -->
```voyd
pub fn request(location: ssr::PageLocation) -> Optional<ssr::PageDocument<PageData>>
  let loads = ssr::loader(home::page(), welcome::load)
    .add(profile::page(), people::load)
    .add(posts::page(), notes::load)
  site().resolve(location, (route) => loads.run(route))
```

The SDK passes a `PageLocation` to `request`. A missing route produces `None` and an HTTP 404. A successful `PageDocument<PageData>` carries the location and one record per matched page in `entries`. VX checks the number and types of those records before using a response. To use a database, declare the loader's effects on `request` and supply their grants in `vxSsr({ loaders: [...] })`.

Return only fields the visitor may see. Anyone can inspect the document embedded in the HTML and request it again at `/__vx/seed?path=/people/ada`. Keep credentials and private records in server code. The SDK rejects browser imports through `server/` or `server.voyd`, including indirect imports. Run `npm run build` to check that boundary.

#### Hydrate and navigate

The server calls `site().snapshot(doc)` to produce the initial tree without listeners. The browser rebuilds the same view with handlers in `src/browser.voyd`.

<!-- example: vx-ssr/browser.voyd -->
```voyd
use pkg::vx::ssr
use src::site::{ PageData, site }

@capability(id: "app.pages")
pub trait Pages
  fn fetch(self, path: String) -> Result<ssr::PageDocument<PageData>, String>

pub fn restore(doc: ssr::PageDocument<PageData>): (ssr::Runtime, Pages) -> void
  let app = site()
  app.hydrate(doc, (path) => Pages::fetch(path))
```

Hydration uses the embedded document without an extra request. In `client/main.js`, `pageRequests(Pages.fetch)` connects the generated operation to the page endpoint. It checks each response against the generated public data types before passing it to Voyd. Each visit runs as a task. You can keep typing while the request is pending. A newer visit cancels the previous task and VX ignores late answers. When data arrives, retained children keep their latest edits. Children leaving the screen lose their tasks and state.

- `ssr::link(label, path)` produces a real link. After hydration an ordinary click loads the document and pushes a changed path only on success.
- Back and Forward change the address first. Returning to the still visible page cancels the pending visit.
- `ssr::SiteMsg::refresh()` reloads the address without pushing history. If Back fails, the old page stays usable and refresh retries the address. The starter also offers a **Retry** link for the failed path.

In tests, wait for the expected content after a visit. `app.idle()` can resolve while a task is waiting for the network.

#### Call an API from a page

Choose **Get a tip** on Home. This interaction needs a small response without replacing the whole page. The application registers its JSON routes in `src/server/api.voyd` with the same HTTP library used by `web-ssr`.

<!-- example: vx-ssr/server/api.voyd -->
```voyd
use pkg::web::all
use src::pages::home::{ Tip, Save }

type TipRequest = { params: { id: i32 } }

pub fn routes(): Routes -> void
  // A single shared demo record. Restarting the server resets it.
  let tip = Ref(Tip { text: "Open the profile, type a draft, then refresh the data.", saved: false })
  get("/api/status") do:
    json({ ready: true })
  get("/api/tips/:id") do(req: TipRequest):
    if req.params.id == 1:
      json(tip.get())
    else:
      json(Tip { text: "Unknown tip", saved: false }, status: 404)
  post("/api/tips/:id") do(req: { params: { id: i32 }, body: Save }):
    if check_write() is Err:
      return json(Tip { text: "Forbidden", saved: false }, status: 403)
    if req.params.id == 1:
      tip.update() do(~item):
        item.saved = req.body.saved
      json(tip.get())
    else:
      json(Tip { text: "Unknown tip", saved: false }, status: 404)
```

Follow `Ask` in `src/pages/home.voyd`. `ssr::revalidate<Tip, Msg>("/api/tips/1", key: "tip", reply: (result) => Msg::Answer { result })` schedules a scoped `ssr::get<Tip>`. **Recheck tip** runs the same read again. Only the tip changes. Use `ssr::SiteMsg::refresh()` when all active pages need fresh data.

**Save tip** shows the proposed value immediately and runs `ssr::post<Save, Tip>("/api/tips/1", Save { saved })` inside `perform_latest`. Reusing the key `"tip"` supersedes an older read. The page allows one save at a time. A successful response replaces the tip with the server's value. A network error, unsuccessful HTTP status or invalid response gives an `Err` and the page shows the last confirmed value again. Cancelling a task cannot undo a server write. Recheck the tip if the outcome is uncertain.

The starter enables `api.read` and `api.write` with same-origin credentials under `/api/`, disables caching and refuses redirects. On JSON POSTs the client sends `X-Voyd-CSRF: 1`. The server checks that header and the exact browser origin with `check_write()`. Use the localhost URL printed by Vite. The demo shares a single in-memory tip. For private data, also authenticate the caller and authorize the operation in the handler.

To add a page, start with a new route variant. Define a page and loader, include its `Data` in `PageData`, register the page under its parent and pair it with the loader in `request`. Add a link in the parent or shell. Test a direct visit, an internal click and Back. Run `npm test`, `npm run check`, `npm run build` and `npm run preview` to try the optimized build locally. Keep `dist/server.wasm` private. Serving `dist/client` alone omits the server.

### Hydrate a server-rendered view

Hydration connects a running app to HTML that is already on the page. For the notes app, choose the public fields the browser needs and restore from them on both sides. Append these definitions to [debounced search](#debounced-search).

<!-- example: notes.voyd#hydrate -->
```voyd
pub obj Seed { query: String, results: Array<String> }

fn restored(seed: Seed) -> Model
  Model { query: seed.query, results: seed.results, pending: false }

pub fn page(seed: Seed) -> tree::Html<void>
  portable::snapshot(view(restored(seed)))

pub fn restore(seed: Seed): (AppRuntime, time::Sleep) -> void
  run(init: () => restored(seed), update: update, view: view)
```

On the server, call the plain `page` entry. `portable::snapshot` copies the tree into data without any functions. The browser will create its own. `renderVxPage` escapes the tree and encodes a versioned seed safe for the text of a non-executable JSON script.

<!-- example: vx.ts#server -->
```typescript
import { renderVxPage } from "@voyd-lang/vx-dom/server";
import type { CompileSuccessResult } from "@voyd-lang/sdk";

export async function page(program: CompileSuccessResult<unknown>) {
  const value = { query: "ferry", results: ["First ferry"] };
  const tree = await program.run({ entryName: "page", args: [value] });
  const { html, seedData } = renderVxPage({
    tree,
    seed: { version: 1, value },
  });
  return `<main id="notes">${html}</main>
    <script id="initial" type="application/json">${seedData}</script>`;
}
```

Serve the returned markup and load the browser bundle. In that bundle, call `restore(document, program)` with the compiled Wasm module. The browser uses the `restore` entry instead of repeating startup work in `main`.

<!-- example: vx.ts#client -->
```typescript
import { hydrateVxProgram } from "@voyd-lang/vx-dom/browser";

export function restore(document: Document, program: WebAssembly.Module) {
  return hydrateVxProgram({
    container: document.querySelector("#notes")!,
    program,
    services: ["time.sleep"],
    version: 1,
    seed: document.querySelector("#initial")!.textContent!,
    onHydrationMismatch: (change) => console.warn(change),
  });
}
```

The version belongs to your seed schema. Change it when an old client cannot read a new seed. An incompatible version fails before the program starts. Matching DOM nodes are reused. VX reports and repairs mismatches and forwards early form edits to their input or change bindings. Keep the first server and browser views deterministic and render semantic HTML, including explicit `tbody` elements in tables.

Anyone who loads the page can read or modify the seed. Keep credentials and private state on the server. Validate data sent back by the browser. For a server that continues to own the model, see [portable frames](#portable-frames).

### Ship a browser application

Run `npm run check`, `npm test` and `npm run build` in the starter. Use `npm run preview` to exercise the files in `dist/`. Open a deep link, refresh, move back and forward, and try the controls using only the keyboard. Test an unavailable service or a denied permission as well as the successful path.

Deploy the contents of `dist/` together. Serve `.wasm` files as `application/wasm` for the starter's streaming compiler. Route application paths to `index.html` and keep asset requests pointed at real files. An HTML fallback for a missing Wasm file will fail to compile. A [static site](#render-a-page) serves each generated HTML file directly.

## VX reference

Use [HTML and VX](#html-and-vx) for the first page and counter, [VX applications](#vx-applications) for the update cycle and [VX browser services](#vx-browser-services) for complete browser examples.

`use pkg::vx::all` imports the names below. The module names let you reach related operations, such as `sub::every`, without importing each function. For a static page with explicit imports, `use pkg::vx::static::{ Html, markup, render_document }` supplies the tree type, the [markup provider](#markup-providers) and the document renderer.

| Area | Names in scope |
| --- | --- |
| [Trees and rendering](#html-trees) | `Html`, `fragment`, `render_static`, `render_document` |
| [Application](#run-an-application) | `run`, `AppRuntime`, `Ui`, `TaskRuntime`, `Messages` |
| [Scheduling](#scheduling-messages) | `perform`, `perform_latest`, `cancel_latest`, `after_render`, `dispatch`, `delay` |
| [Composition](#component-lifetime) and [subscriptions](#subscription-sources) | `Component`, `map_view`, `scoped`, `Sub` |

| Module | Use it for |
| --- | --- |
| `static` | HTML, event types, CSS helpers and pure rendering. |
| `tree` | Serializable trees with a message type chosen by the caller. |
| `markup` | [Tags and attributes](#elements-and-attributes), [document elements](#document-elements), child conversions and tree helpers |
| `routing`, `ssr` | [Routes, pages, loaders, API calls and hydration](#serve-interactive-pages) |
| `css` | [Classes and inline styles](#compute-attributes) |
| `event` | [Control labels](#controls-and-events), [handler arguments](#event-handlers) and [options](#event-options) |
| `messages` | [Posting values and handling delivery](#event-handlers) |
| `sub` | [Subscription sources](#subscription-sources) and [composition](#component-lifetime) |
| `schedule` | [Effects for transition helpers](#scheduling-messages) |
| `browser` | [Document and navigation](#document-operations), [storage, channels and clipboard](#stored-and-shared-data) |
| `canvas` | [Drawing commands](#drawing-commands) |
| `portable` | [Data trees and external dispatch](#portable-frames) |

| JavaScript package entry | Use it for |
| --- | --- |
| `@voyd-lang/vx-dom/browser` | [Browser runtime](#browser-runtime), [portable frames](#portable-frames) |
| `@voyd-lang/vx-dom/host` | [Implement a UI host](#implement-a-ui-host) |
| `@voyd-lang/vx-dom/server` | [Server output](#server-output) |

The [VX API index](/api/index.pkg.vx.html) has full declarations. The `static` and `tree` modules are **unstable**. The tables use `M` for a message type, `A` and `B` for two different message types, and `T` for an arbitrary result. An optional label may be omitted.

### HTML trees

| Type or call | Contract |
| --- | --- |
| `Html` | The result of markup. Match `Html::Text`, `Html::Fragment` or `Html::Element`. Handlers are stored with the element and run only on delivery. |
| `markup::Attrs` | Optional fields from the attribute table below. Tag constructors restrict which fields can be supplied. Only document elements can use the optional `document` field. |
| `markup::DocumentAttrs` | Fields specific to [document elements](#document-elements). Markup accepts them directly, as in `<html lang="en">`. |
| `markup::child(value) -> Html` | Convert a `String`, `bool`, `i32`, `i64`, `u32`, `u64`, `f32` or `f64` to text. An `Array<Html>` becomes a fragment. Markup calls this automatically. |
| `fragment(children: Array<Html>) -> Html` | Group siblings without adding a wrapper element. An empty array renders nothing. |
| `portable::snapshot(tree) -> tree::Html<void>` | Produce a data-only copy for an external renderer or hydration. |
| `markup::static_html(tree) -> Optional<markup::StaticTree>` | Return `None` if any listener exists. A handler that posts nothing still counts. |
| `content.embed() -> Html` | Reuse a checked `markup::StaticTree` in another view. |
| `markup::without_events(tree) -> Html` | Explicitly discard all listeners, including live bindings, for a static projection. |
| `markup::attributes(tree, edit)` | Return an element with attributes edited by `fn(~markup::Attrs) -> void`. Panics on text or fragments. |
| `css::classes(names: Array<String>) -> String` | Join nonempty entries with spaces. |
| `css::styles(items: Array<css::Style>) -> String` | Join `css::Style { name: String, value: String }` declarations. Reject embedded declaration separators. |
| `render_static(tree: Html): () -> Result<String, String>` | Validate and escape a fragment. A live view works directly. Listeners are checked but never invoked or serialized. |
| `render_document(tree: Html): () -> Result<String, String>` | Validate a [complete document](#document-elements) and prepend `<!doctype html>`. |

**Type inference.** Tags, text and components share the same `Html` result. The second parameter of `update` determines the message type handled by `run`. A callback that posts to a different destination needs a matching handler, such as [`map_view`](#component-lifetime).

### Elements and attributes

Use tag syntax to construct elements. For example, `<button />` selects the shorter constructor and `<button on_click={() => Msg::clear()} />` selects the one with listeners. This [selection rule](#resolving-tags-and-children) applies to markup. An ordinary call such as `markup::button(children: [])` can match both overloads and is ambiguous.

The provider defines each lowercase tag in `markup`. User components start with an uppercase letter, have no underscores and take labeled arguments. Use the `children` parameter for nested content. Attributes can use markup's hyphenated spelling or the corresponding Voyd label, such as `aria-label` and `aria_label`. Use `html_for` for HTML's `for`.

<!-- vx: elements -->

| Purpose | Supported elements |
| --- | --- |
| Page structure | `main`, `header`, `nav`, `section`, `article`, `aside`, `footer`, `address`, `div`, `h1`, `h2`, `h3`, `h4`, `h5`, `h6` |
| Text | `p`, `a`, `span`, `strong`, `em`, `small`, `b`, `i`, `s`, `del`, `mark`, `sub`, `sup`, `time`, `br`, `hr`, `abbr`, `cite`, `q`, `blockquote` |
| Code | `pre`, `code`, `kbd`, `samp` |
| Lists | `ol`, `ul`, `li`, `dl`, `dt`, `dd` |
| Tables | `table`, `caption`, `thead`, `tbody`, `tfoot`, `tr`, `th`, `td` |
| Media | `figure`, `figcaption`, `img`, `canvas` |
| Controls | `details`, `summary`, `form`, `fieldset`, `legend`, `label`, `input`, `textarea`, `select`, `optgroup`, `option`, `button`, `progress`, `output` |

The void elements `input`, `br`, `hr`, `img` accept no children. Every tag accepts an optional string `key` and these common attributes.

| Value type | Common attributes |
| --- | --- |
| `String` | `id`, `class`, `title`, `aria_label`, `data_id`, `role`, `aria_hidden`, `aria_live`, `aria_expanded`, `aria_controls`, `aria_describedby`, `aria_labelledby`, `aria_current`, `aria_pressed`, `style` |
| `i32` | `tabindex` |
| `bool` | `hidden`, `draggable` |

| Element | Additional attributes |
| --- | --- |
| `a` | `href: String`, `download: String` |
| `button` | `disabled: bool`, `type: String`, `name: String`, `value: String` |
| `canvas` | `width: i32`, `height: i32` |
| `details` | `open: bool` |
| `fieldset` | `disabled: bool`, `name: String` |
| `img` | `src: String`, `alt: String`, `width: i32`, `height: i32`, `loading: String` |
| `input` | `disabled: bool`, `type: String`, `name: String`, `value: String`, `placeholder: String`, `checked: bool`, `autocomplete: String`, `readonly: bool`, `required: bool`, `min: String`, `max: String`, `step: String`, `maxlength: i32` |
| `label` | `html_for: String` |
| `ol` | `start: i32` |
| `optgroup` | `label: String`, `disabled: bool` |
| `option` | `value: String`, `selected: bool`, `disabled: bool`, `label: String` |
| `progress` | `value: String`, `max: String` |
| `select` | `disabled: bool`, `name: String`, `value: String`, `required: bool`, `autocomplete: String` |
| `td` | `align: String`, `colspan: i32`, `rowspan: i32` |
| `textarea` | `disabled: bool`, `name: String`, `value: String`, `placeholder: String`, `autocomplete: String`, `readonly: bool`, `required: bool`, `maxlength: i32`, `rows: i32`, `cols: i32` |
| `th` | `align: String`, `colspan: i32`, `rowspan: i32`, `scope: String` |
| `time` | `datetime: String` |

For `button`, `type` accepts `button`, `submit`, `reset`.

For `input`, `type` accepts `button`, `submit`, `reset`, `text`, `search`, `email`, `password`, `number`, `checkbox`, `radio`, `date`, `time`, `tel`, `url`, `range`, `color`, `datetime-local`, `month`, `week`, `hidden`.

Allowed style properties are `align-items`, `background-color`, `border`, `border-color`, `border-radius`, `border-style`, `border-width`, `box-sizing`, `color`, `cursor`, `display`, `flex`, `flex-direction`, `flex-wrap`, `font-family`, `font-size`, `font-style`, `font-weight`, `gap`, `grid-column`, `grid-row`, `grid-template-columns`, `height`, `justify-content`, `line-height`, `margin`, `margin-bottom`, `margin-left`, `margin-right`, `margin-top`, `max-height`, `max-width`, `min-height`, `min-width`, `object-fit`, `opacity`, `overflow`, `overflow-x`, `overflow-y`, `padding`, `padding-bottom`, `padding-left`, `padding-right`, `padding-top`, `text-align`, `text-decoration`, `touch-action`, `user-select`, `visibility`, `white-space`, `width`.

<!-- /vx -->

**Validation rules**

- `href` accepts relative links and HTTP, HTTPS, `mailto` or `tel` URLs. `src` accepts relative, HTTP or HTTPS image URLs. `loading` is `lazy` or `eager`. Cell `align` is `left`, `center` or `right`.
- A false Boolean attribute is omitted except for `draggable`, which renders as `"true"` or `"false"`. ARIA values are strings. `textarea` accepts text only. A supplied `value` must agree with its content. A controlled `select` derives the selected option from its value.
- Inline styles use `property:value` declarations separated by semicolons. Values allow ASCII letters and digits, spaces, dots, commas, `#`, `%`, `+`, `/` and `-`. Use a class for CSS functions, variables or URLs.
- Keep sibling keys unique, including across fragments. Avoid nested forms and form field names or IDs that shadow DOM methods. Text and attributes cannot contain a null character. The renderer rejects unsupported data before patching the DOM.

### Document elements

Use these constructors inside a `Html` layout. The root must be one `html` containing `head` followed by `body`. The head accepts metadata, links and exactly one text-only title. The body accepts [ordinary elements](#elements-and-attributes). The constructors also accept common attributes and `key`. These tags are reserved for `render_document`.

<!-- vx: documents -->

| Document element | Additional string attributes |
| --- | --- |
| `html` | `lang`, `dir` |
| `head` | None |
| `meta` | `charset`, `name`, `property`, `content`, `media` |
| `link` | `rel`, `href`, `type`, `sizes`, `media`, `hreflang`, `crossorigin`, `integrity`, `referrerpolicy` |
| `title` | None |
| `body` | `lang`, `dir` |

The void elements `meta`, `link` accept no children. For `link`, `rel` accepts `stylesheet`, `canonical`, `icon`, `apple-touch-icon`, `manifest`, `alternate`, `author`, `license`, `prev`, `next`, `help`, `search`, `preconnect`, `dns-prefetch`.

<!-- /vx -->

Use `charset="utf-8"` at most once. Other `meta` tags need `content` and one of `name` or `property`. For example, use `name="description"` for a page summary and `property="og:image"` for a social preview. There is no raw HTML, executable script or HTTP refresh tag. Use `dir="ltr"`, `dir="rtl"` or `dir="auto"` to set text direction.

Supply one relationship and a nonempty `href` on a `link`. Images and document links accept relative or HTTP(S) URLs. Only the exact empty icon `<link rel="icon" href="data:," />` can use a data URL. Ordinary anchors also accept `mailto:` and `tel:`. Choose trusted stylesheet URLs. Escaping a URL cannot establish trust in a remote resource.

Both renderers are pure. They flatten fragments, preserve text whitespace and reject invalid attributes, null characters, duplicate sibling keys, unsupported events and trees deeper than 256 levels below the root. An error returns no partial HTML.

### Controls and events

Use an `on_` attribute once per event on a managed element. Omit it to leave the event unbound.

For a controlled text field, set `value` from the model and handle `on_input` on every edit. Keep the user's original text in the model and normalize a separate copy for searching. A managed mount delivers edits in order and leaves a field alone while a newer edit is queued. Replacing its value with transformed text can still move the caret. Use a stable key when moving an editor in a list.

<!-- vx: events -->

These bindings are available on `button`, `a`, `input`, `textarea`, `select`, `summary`, `div`, `span`, `li`, `canvas`, `section`, `img`.

| Event family | Labels |
| --- | --- |
| Keyboard | `on_keydown`, `on_keyup` |
| Focus | `on_focus`, `on_blur` |
| Mouse and wheel | `on_dblclick`, `on_contextmenu`, `on_mousedown`, `on_mouseup`, `on_mousemove`, `on_mouseenter`, `on_mouseleave`, `on_wheel` |
| Pointer | `on_pointerdown`, `on_pointerup`, `on_pointermove`, `on_pointercancel`, `on_pointerenter`, `on_pointerleave`, `on_lostpointercapture` |
| Drag and drop | `on_dragstart`, `on_dragend`, `on_dragover`, `on_dragenter`, `on_dragleave`, `on_drop` |

The following events have their own element lists.

| Event labels | Elements |
| --- | --- |
| `on_click` | `button`, `a`, `summary`, `div`, `span`, `li`, `canvas` |
| `on_input`, `on_change` | `input`, `textarea`, `select` |
| `on_submit`, `on_reset` | `form` |
| `on_scroll` | `div`, `section`, `main`, `ul`, `textarea` |

<!-- /vx -->

### Event handlers

A handler has type `fn(Event): (open) -> void`. A lambda may omit its parameter when it ignores the event. The callback runs under the `messages::Post<M>` handler installed by `run`. Voyd can infer this effect on private methods. An exported method that posts a message declares it explicitly, as in `fn clear(): messages::Post<Msg> -> void`. Import `pkg::vx::messages::Post` to use the short name. Other effects must be handled locally or declared by the entry point. Schedule work from `update`.

| Operation | When to use it |
| --- | --- |
| `@derive(Messages)` | Apply to a union to generate one method per variant. `Msg::edited(text: value)` posts `Msg::Edited { text: value }`. See [derivations](#declarative-derivations). |
| `messages::post<M>(message: M): messages::Post<M> -> void` | Append a message during this event. `update` starts after the callback finishes. |
| `messages::Post<M>::send(message)` | The effect operation behind `messages::post`. A custom handler can intercept posted values. |
| `dispatch<M>(message)` | Schedule a later message from `init` or `update`. See [scheduling](#scheduling-messages). |

| Parameter type | Events and snapshot fields |
| --- | --- |
| `String` | `on_reset` and focus or blur outside `input`, `textarea` and `select`. The value is the event name, such as `"focus"`. |
| `event::InputEvent` | Input, change, focus or blur on `input`, `textarea` or `select`. `event::InputEvent` has strings `event`, `value`, `input_type` (editing operation, or empty), `control_type` (such as `search`) and booleans `checked` and `composing`. Numeric controls also return strings. |
| `event::SubmitEvent` | Form submission. `event::SubmitEvent.fields` contains named `event::FormField { name: String, value: String }` entries in order. Use `get(name) -> Optional<String>` for the first entry and `values(name) -> Array<String>` for all entries. Disabled controls and unchecked checkboxes are omitted. |
| `event::KeyEvent` | Key down or up. `event::KeyEvent` has `key` and `code` strings, `repeat` and `composing` booleans, and `modifiers`. |
| `event::PointerEvent` | Pointer and mouse events, click, double click and context menu. `event::PointerEvent` has local `x` and `y`, viewport `client_x` and `client_y`, and `pressure` as `f64`. `button`, `buttons` and `pointer_id` are `i32`. Also includes `pointer_type: String` and `modifiers`. |
| `event::WheelEvent` | Wheel. `event::WheelEvent` has `x`, `y`, `z` deltas as `f64`, `mode: i32` and `modifiers`. Modes 0, 1 and 2 denote pixels, lines and pages. |
| `event::ScrollEvent` | Scroll. `event::ScrollEvent` has `left` and `top` as `f64`. |
| `event::DragEvent` | Drag and drop. `event::DragEvent` has local `x` and `y` as `f64`, `text: String` from the plain text payload, and `modifiers`. |

`event::Modifiers` has Boolean fields `alt`, `ctrl`, `meta` and `shift`. Pointer positions are relative to the bound element in CSS pixels. Event data is a snapshot. DOM nodes and native event objects stay in the browser.

### Event options

Use a separate `<event>_options` attribute for each handler. For example, `submit_options={event::options(prevent_default: true)}` beside `on_submit` lets the app save a [form](#vx-browser-services) without navigating away. `click_options={options(stop_propagation: true)}` affects only `on_click` on that element. A drawing surface can request `pointerdown_options={options(capture_pointer: true)}` while handling movement separately.

The adapter applies these decisions while the native event is in progress. Waiting for `update` would be too late. Supplying options without the matching handler fails when the view is built. `event::options` returns `event::EventOptions`. All five labels are Boolean and default to `false`.

| Label | Behavior during the native event |
| --- | --- |
| `prevent_default` | Prevent the default action on a cancelable event. Useful for form submission and drag over. |
| `stop_propagation` | Stop propagation at this element. |
| `capture` | Listen in the capture phase. |
| `passive` | Promise to leave the default action alone. Incompatible with `prevent_default`. |
| `capture_pointer` | Take pointer capture. Valid only for `pointerdown`. |

On an `<a href={path}>`, pair `internal={true}` with `on_click` to handle ordinary same-origin navigation in Voyd. The browser keeps modified clicks, downloads and external links. This mode prevents the normal navigation and is incompatible with `passive`.

### Run an application

Call `run(init: init, update: update, view: view)` from the entry function. Add `subscriptions: subscriptions` for [ongoing sources](#subscription-sources). The [counter](#run-a-counter) and [search](#debounced-search) use the same function.

| Argument | Signature | When VX calls it |
| --- | --- | --- |
| `init` | `fn() -> Model` | Once at startup. May schedule work. |
| `update` | `fn(Model, M) -> Model` | Once per delivered message. May schedule work. |
| `view` | `fn(Model): () -> Html` | After initialization and each nonempty batch. Pure. |
| `subscriptions` | `fn(Model): () -> Sub<M>` | Alongside the view. Pure. Defaults to no subscriptions. |

`run` returns `void` when the host stops the application. It requires `AppRuntime`, an alias for `Ui & TaskRuntime`. Additional effects of `init`, `update`, event handlers and scheduled work propagate to the entry. VX supplies `schedule::Scope` and `schedule::Schedule<M>` during each transition. A [static page](#render-a-page) needs no application loop.

### Scheduling messages

These functions are available during a transition. Work begins after a successful presentation. Calls are staged in source order. An invalid view starts none of its staged work.

Private helpers can infer their effects. For an exported helper, choose the smallest signature that describes its work.

| Helper calls | Required effects |
| --- | --- |
| `cancel_latest` | `schedule::Scope` for the current transition |
| `after_render` | `schedule::Work`, which combines `schedule::Scope & AppRuntime` |
| `dispatch<Msg>`, `perform<Msg>`, `perform_latest<Msg>` | `schedule::Task<Msg>`, which adds `schedule::Schedule<Msg>` to `schedule::Work` |
| `delay<Msg>` | `(schedule::Task<Msg>, time::Sleep)` |

Add the effects of any callback. A forwarding helper can accept `work: fn(): (open) -> Msg` and declare `(schedule::Task<Msg>, open)`. The scope tracks which component owns the work and the schedule routes results to its queue. The application entry declares only the effects that remain after `run` handles the transition.

| Call | Delivery |
| --- | --- |
| `dispatch<M>(message)` | Queue a message for a later transition. |
| `delay<M>(millis: i64, message)` | Sleep once with `time::Sleep`, then deliver the message. |
| `perform<M>(work)` | Call `fn() -> M` independently and enqueue its answer. |
| `perform_latest<M>(key, work)` | Replace pending work at this nonempty string key. Suppress older answers in the same scope. |
| `cancel_latest(key)` | Invalidate the current task and any queued answer under that key. A missing key is harmless. |
| `after_render(work)` | Call `fn() -> void` after commit. No follow-up message. |
| `scoped<A, B, T>(key, wrap, work) -> T` | Run the child transition now. Map future `A` messages to `B` through `wrap`. |

The app handles one message at a time. A queued control uses the handler from the frame where the event happened. Two rapid clicks run their handlers separately, even if the first click redraws the button. A removed child cannot receive input from its previous lifetime.

### Subscription sources

Each source returns `Sub<M>`. The first positional argument is a stable string key unless shown as a label. `decode` turns the indicated value into a message. Opt in with the service shown in the last column.

| Source | Value delivered | Service |
| --- | --- | --- |
| `sub::every(key:, millis:, value:)` | A fixed message every positive `i32` milliseconds | `timers` |
| `sub::animation_frames(key, decode)` | `f64` timestamp in milliseconds. A newer frame can replace one still queued. | `timers` |
| `sub::key_down(key, decode)`, `sub::key_up(key, decode)` | Window-level `event::KeyEvent` | `keyboard` |
| `sub::visibility(key, decode)` | `true` when the document becomes visible | `window` |
| `sub::connectivity(key, decode)` | Browser online flag. This does not guarantee a particular server is reachable. | `window` |
| `sub::window_focus(key, decode)` | `true` on focus and `false` on blur | `window` |
| `sub::resize(key, decode)` | `event::WindowSize { width: i32, height: i32 }` | `window` |
| `sub::media_query(key, query, decode)` | Whether the media query now matches | `window` |
| `sub::location_changes(key, decode)` | `browser::Location` when the URL changes through navigation or history | `navigation.location` |
| `sub::storage_changes(key, decode)` | `browser::StorageChange { area: String, key?: String, previous?: String, value?: String }` | `storage.read` |
| `sub::invalidations(key, decode)` | `true` once after installation, then `false` when the host asks for fresh data | `invalidations[key]` on the mount |
| `sub::broadcasts(key, channel, decode)` | A string received on the named channel | `channels` |

Return `sub::none<M>()` for an empty set or `sub::batch(groups)` to combine an array of subscriptions. Each key must be nonempty and unique per scope. The source kind, configuration and interval determine whether a resource can be retained. A new handler alone does not restart it. Read initial browser values separately. A named invalidation source sends its first signal after rendering or hydration. Read the data through a separately granted effect.

### Component lifetime

| Call | Purpose |
| --- | --- |
| `Component<State>()` | Create an empty keyed store. Keep it in the parent model. |
| `store.retain(keys, init)` | Keep listed states, drop the rest and call `init(key)` once per new key. Requires a mutable receiver and unique nonempty string keys. |
| `store.get(key) -> Optional<State>` | Read a child state. |
| `store.replace(key, state) -> bool` | Update a retained key with a mutable receiver. Return `false` if absent. |
| `map_view<A, B>(tree, wrap, scope?: key)` | Handle each child `messages::Post<A>` by posting `wrap(message)` to `messages::Post<B>` in order. Preserve other effects and event options. |
| `sub::map<A, B>(sub, wrap, scope?: key)` | Adapt subscription messages and optionally give sources a child scope. |
| `sub::keep_alive<M>(key)` | Retain a child's scope without a listener or active source. |

Use the same key in `scoped` and the mapping functions. Omitting `scope` maps messages in the current scope. See [keyed child state](#keyed-child-state) for a complete app.

For a child whose button posts a string, wrap the identifier in the parent’s `Action` when the user clicks.

<!-- example: vx-helpers.voyd#map -->
```voyd
union Action
  Open { id: String }

fn row(id: String) -> Html
  <button key={id} on_click={() => messages::post<String>(id)}>Open</button>

fn list_item(id: String) -> Html
  map_view<String, Action>(row(id), (key) => Action::Open { id: key })
```

### Drawing commands

Import `pkg::vx::canvas`. Grant `canvas.draw` to draw and `canvas.measure` to measure text. `draw(target, width:, height:, commands:)` calls `CanvasDraw::paint(target, frame)` with a version 1 `Drawing` and returns `Status`. Use an `ElementRef` identifying one canvas, positive `i32` dimensions in CSS pixels and an `Array<Draw>`. `CanvasMeasure::measure(font, text)` returns `Result<Metrics, String>` with `width`, `ascent` and `descent` as `f64`.

Each entry below names a `Draw` variant followed by its fields. Use `Draw::Save {}` for a variant with no fields. Numbers are finite `f64` values. Angles are in radians. Text, color, cap, join, mode, font, align and baseline are strings.

| Group | Variants and fields |
| --- | --- |
| State | `Save`, `Restore`, `Alpha { value }` from 0 to 1, `Composite { mode }` |
| Paths | `Begin`, `Close`, `Move { x, y }`, `Line { x, y }`, `Rect { x, y, width, height }`, `Arc { x, y, radius, start, end, anticlockwise: bool }` |
| Curves | `Quadratic { x1, y1, x, y }`, `Curve { x1, y1, x2, y2, x, y }` |
| Tangents and ellipses | `ArcTo { x1, y1, x2, y2, radius }`, `Ellipse { x, y, radius_x, radius_y, rotation, start, end, anticlockwise: bool }` |
| Paint | `FillStyle { color }`, `StrokeStyle { color }`, `Fill`, `Stroke`, `Clip` |
| Rectangles | `FillRect`, `StrokeRect` and `Clear` each take `{ x, y, width, height }` |
| Lines | `LineWidth { width }`, `LineCap { cap }`, `LineJoin { join }`, `Dash { segments: Array<f64> }` |
| Coordinates | `Translate { x, y }`, `Rotate { radians }`, `Scale { x, y }`, `Transform { a, b, c, d, e, f }`, `ResetTransform` |
| Text | `Font { font }`, `Align { align, baseline }`, `Text { text, x, y }`, `StrokeText { text, x, y }` |

The browser uses Canvas 2D style names. Each frame starts with fresh state. Balance every save with a restore. Limit nesting to 256 levels and a frame to 100,000 commands. The scaled surface may use at most 16,384 pixels per side and 16,777,216 pixels in total. A successful draw owns the bitmap and displayed dimensions until the next draw or removal.

### Browser runtime

`mountVxProgram(options)` starts one managed run and returns a handle immediately. Each mount owns a distinct container. The model, message values, tasks and handlers stay inside Voyd. The browser receives presentation data and returns event snapshots.

| Option | Meaning |
| --- | --- |
| `container`, `program` | Required DOM element and SDK compilation result, `WebAssembly.Module` or Wasm `Uint8Array`. |
| `entryName`, `args`, `argsFormat` | Defaults to `main`, no arguments and host values. Use `"json"` for SDK JSON arguments. |
| `services` | Choose [browser services](#mount-an-application) individually. None are enabled by default. The core UI bridge and task runtime are supplied by the mount. |
| `grants`, `clock` | Additional SDK grants and an optional `RuntimeClock` for sleep and clock readings. Browser intervals and animation subscriptions use the window's timers. |
| `invalidations` | Named sources for `sub::invalidations`. Each source implements `subscribe(listener: () => void): () => void`. VX calls the returned function on removal or disposal. |
| `onUnauthorized` | Optional callback when an active `api.read` or `api.write` request returns HTTP 401. |
| `onForbidden` | Optional validator for HTTP 403 JSON. Return a safe error string for the caller or `undefined` to keep the general HTTP error. Use `stepUpError` from `@voyd-lang/sdk/browser` to pass a validated MFA challenge to Voyd. |
| `capacity` | Positive queue capacity, default 1,024. Overflow ends the run with an error. |
| `allowImages` | Set to `false` to reject image sources in a preview. |
| `signal`, `limits`, `isolation` | SDK cancellation signal and execution limits. Use an SDK result for `isolation: "worker"`. A hard timeout requires a worker. |
| `onError`, `onDetachedFailure` | Report a failed run or a detached SDK task failure. |

`hydrateVxProgram(options)` takes the same options except `args`. Supply `version` and `seed` as an encoded string or `{ version, value }`. The entry defaults to `restore` and receives the decoded value. `onHydrationMismatch` observes repairs. See [hydration](#hydrate-a-server-rendered-view).

| Handle member | Behavior |
| --- | --- |
| `ready` | Promise for the first successful DOM commit. Rejects on startup failure or disposal before startup. |
| `idle()` | Wait for queued messages to drain. Future events and sleeping tasks can still change the app. |
| `outcome` | Promise for termination. Normal disposal resolves it. An unexpected failure rejects it. |
| `stats()` | Read `frame`, `queued`, `highWaterMark`, `retainedFrames`, `listeners`, `subscriptions`, `pendingContinuations`, `spawnedTasks` and `activeTasks`. |
| `dispose()` | Stop intake, cancel the run and release resources. Safe to call again. Await the returned promise to observe cleanup and any failure. |

A presentation contains at most 100,000 nodes and 1,024 sources, with a maximum nesting depth of 256 below the root. Invalid data fails the mount. A browser operation that fails partway through DOM mutation can leave a partially changed page. Handle the error and mount a fresh app if recovery is appropriate.

### Server output

Import the server functions from `@voyd-lang/vx-dom/server`. Pass a tree returned by a Voyd entry, with messages that can cross the [data boundary](#data-and-host-interop).

| Function | Output |
| --- | --- |
| `renderNodeToString(tree)` | Escaped HTML only. |
| `renderVxPage({ tree, seed })` | `{ html, seedData }` for a managed app with an explicit public seed. |
| `await renderVxToString({ tree })` or `{ frame }` | `{ html, hydrationData }` carrying a portable version 1 frame with messages. |

### Implement a UI host

A managed application can run anywhere a host implements `Ui` and supplies its required effects. The browser adapter is one implementation. A host for another toolkit can translate a button to a native control, turn a text edit into an input snapshot and let Voyd call the same handlers. The standard tags and attributes still use HTML vocabulary. Decide which elements, accessibility semantics and options your host supports, and reject unsupported requirements explicitly.

Import `Ui` and the types `UiHandlers`, `Frame`, `Source`, `Delivery`, `Control` and `Snapshot` from `@voyd-lang/vx-dom/host`. The module has no DOM dependency. Supply handlers as grants when running the compiled entry.

1. `Ui.present` receives a version 2 frame. Walk `nodes` in preorder using each container's child count. Render the controls, register their listener slots and reconcile `sources`. Return the IDs of older frames with no queued events.
2. `Ui.receive` delivers a queued event. For a control, return its original `frame` and `slot` with the snapshot for the listener kind. Set `last` on the last queued event of a retired frame. For example, a search edit carries `data.input` with `event`, `value` and `checked`. Voyd looks up the handler, collects its posts and calls `update` once per message.
3. For scheduled work, hold `Ui.wait(frame)` until `Ui.release(frame)` after a successful presentation. `Ui.ready(token)` queues a `Ready` delivery. Deliver `Stop` to end the run.

Keep platform services separate. For example, a picker that emits `Pick` and `Search` needs only the core runtime. An app that calls `Document::focus` also needs a provider for that browser service.

### Portable frames

Use a portable frame for a server-driven UI or an existing JavaScript-owned model. It contains `{ version: 1, root }` with a tree of data. The browser can dispatch messages to the server or call separate exported Voyd functions. Each export call has its own run. Use a [managed mount](#browser-runtime) when tasks or closures need to survive a redraw.

For a JavaScript-owned model, export `tree::Html<M>` with serializable messages. Use `portable::plain<M>(tree)` for inert markup, `portable::on<M>(tree, event: "click", message: value)` for a data listener and `portable::node<M>(emptyElement, children)` to assemble the tree. The unstable `view.map_messages(transform)` converts each message immediately. Use `view.filter_map_messages(convert)` to return `Some` for a new payload or `None` to drop that listener. Each `tree::Listener<M>` holds an event name and a message. Use `portable::snapshot(tree)` to strip all handlers when only static content is needed.


With `withEvent: true` the JavaScript adapter calls an exported `update(model, msg, input: portable::Input)`. The third argument contains `event: String`, `value: String` and `checked: bool`. Missing values default to `""` and `false`. The managed `run` API always passes two arguments to `update`.

| Browser API | Contract |
| --- | --- |
| `createVoydVxAppRuntime({ host, initialModel, withEvent, exports })` | Keep a JavaScript model. The host provides `run({ entryName, args })`. `withEvent: true` supplies `portable::Input`. Override `view` and `update` names through `exports`. |
| `await mountVxApp({ container, app })` | Mount a local runtime. Alternatively pass `frame` and `dispatch(message, input)` for external updates. Supply `onError` for dispatch failures. |
| `await hydrateVxApp({ container, hydrationData, app })` | Reuse server markup and attach handlers. The model comes from `app`. An external dispatcher can take its place. |
| `readVoydHydrationRoot(selector, scope)` | Read one matching container and JSON script. Defaults to `#voyd-app` and `document`. |
| `decodeHydrationData(text)`, `decodeVxSeed(input)` | Decode a portable frame or a managed seed respectively. |
| `await mounted.dispatch(message, input)` | Queue a model update and render it. Omit `input` for an empty snapshot. |
| `await mounted.render(tree)` | Supply a fresh tree. Omit it to ask a local app for its view. |
| `mounted.getSnapshot()`, `await mounted.idle()`, `mounted.dispose()` | Read the local model or external frame, drain queued updates, or remove the app. |
| `createVxDomRenderer(container, options)`, `renderVxNode(tree, container, options)` | Manage a DOM tree directly. The renderer exposes `render`, `hydrate`, `getSnapshot`, `listenerCount`, `detach` and `dispose`. |

Portable mounts prevent native submission and handled click defaults. To supply a frame yourself, put `html` inside `<div id="voyd-app">` and `hydrationData` inside `<script type="application/json" data-voyd-hydration="#voyd-app">`. Validate every client message on the server. See [Reading Room](https://github.com/voyd-lang/voyd/tree/main/examples/reading-room) for server-driven updates.
