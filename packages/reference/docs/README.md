# Getting started

Voyd is a statically typed language that compiles to WebAssembly. You can
run a program and its tests in the browser without installing anything.

## Run your first function

Open [First function in the playground](/playground/?example=first)
and choose **Run**. Start with the two functions at the top of the file.

<!-- example: first.voyd -->
```voyd
fn award(points: i32, bonus: i32) -> i32
  points + bonus

pub fn main() -> i32
  award(35, 7)

test "adding points"
  assert(award(35, 7) == 42)
```

The result is `42`. Start reading at `main`. The playground calls it with
no arguments. `pub` makes the function available outside the file.
Inside `main`, the program calls `award`
with two signed 32-bit integers (`i32`). The type after `->` tells you
what each function returns.

Indent the body by two spaces. Its last expression supplies the answer.
The playground displays that value for you. The program itself hasn't
written any text.

## Check a change

The last block in the example is a test. Choose **Run tests** to run it.

The test passes when the two sides of `==` are equal. Change `+` to `-`
in `award` and run the test again. Select the failure location to jump
to the assertion. **Run** now returns `28`.

## Update a value

Switch to [Values in the playground](/playground/?example=values).
This version keeps the points in a `Score` object. Before running it,
predict what will happen to `saved` when `award` changes `score`.

<!-- example: values.voyd -->
```voyd
obj Score { points: i32 }

fn award(~score: Score, points: i32) -> void
  score.points += points

pub fn main() -> i32
  var score = Score { points: 35 }
  let saved = score
  award(~score, 7)
  assert(saved.points == 35)
  score.points

test "adding points"
  assert(main() == 42)
```

- `obj` defines a type with one field. `score.points` reads that field.
- `var` makes `score` writable. `let saved = score` keeps a snapshot.
- `~` on the parameter and the argument gives `award` temporary permission
  to change the caller's score. `+=` adds to the field. The function
  returns `void` because its work is the update.

The assertion succeeds. The saved score still holds `35` and `main`
returns `42`. Remove `~` from the call to see how the compiler catches
a missing permission.

## Run it locally

Use Node 26 and npm 11. From the root of a [Voyd checkout](https://github.com/voyd-lang/voyd),
install the dependencies once and try the included example.

```bash
npm ci
node apps/cli/bin/vt.js run example.voyd
```

The first run builds the compiler if needed. The command prints `42`.
Save the complete score program above as `score.voyd` at the repository
root. Check the types, run the entry point and run the test separately.

```bash
node apps/cli/bin/vt.js check score.voyd
node apps/cli/bin/vt.js run score.voyd
node apps/cli/bin/vt.js test score.voyd
```

These commands use your checkout. After `npm run install:global`, you can
use `vt run score.voyd` from this checkout or any of its Git worktrees.
`voyd run score.voyd` always uses the installed snapshot.

## Start a project

To create a console app in a new directory, run these commands from the
same checkout. The generated project links to this checkout.

```bash
node apps/cli/bin/vt.js bootstrap hello --template console
npm --prefix hello install
npm --prefix hello test
npm --prefix hello run dev
```

Edit `hello/src/main.voyd`. The starter prints a greeting. Its `dev`
command grants the program [permission to write text](language.md#a-complete-program). For a web project,
choose `web-ssr` for an HTTP server, `vx-ssr` for [interactive server-rendered pages](language.md#serve-interactive-pages), `vx-spa` for an interactive browser app or
`vx-static` to [build a static blog](language.md#build-a-static-blog) with typed HTML and scoped file operations.

## Next steps

- [Read the language reference](language.md) for syntax, examples and rules.
- [Compare copies and shared storage](language.md#mutation-and-sharing) to decide when to use `var`, `~` or `Ref`.
- [Try labels and output](/playground/?example=labels) to see how a function names arguments and prints text.
- [Build a page or a counter](language.md#html-and-vx) with VX, then [add search and timers](language.md#vx-applications).
- [Look up VX functions and events](language.md#vx-reference) or [connect to browser services](language.md#vx-browser-services).
- [Call Voyd from JavaScript](sdk.md) to compile a program and supply host operations.
