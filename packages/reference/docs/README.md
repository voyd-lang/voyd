# Getting started

Voyd compiles to WebAssembly. Start in the [playground](/playground) with the
**Values** example, or run this complete program in a local checkout.

## A program and a test

Save the following as `src/main.voyd`. Each block is indented by two spaces.

```voyd
obj Score { priv points: i32 }

fn award(~score: Score, points: i32) -> void
  score.points += points

pub fn main() -> i32
  var score = Score { points: 35 }
  let saved = score
  award(~score, 7)
  assert(saved.points == 35)
  score.points

test "adding points":
  assert(main() == 42)
```

`obj` means **object**. Fields and methods inherit the type's visibility by
default. Here `priv` makes the privacy of `points` explicit, so the field stays
private even if you export `Score`. The `pub` on `main` exports the entry point.
The `~` on `award` gives the function temporary write access to `score`.
The copy in `saved` retains its original value.

## Run it locally

Use Node 26 and npm 11. From the repository root, install the locked
dependencies, then run the source CLI. The emitted module uses WebAssembly
GC and tail calls. The CLI supplies the host services granted to a run.

```bash
npm ci
node apps/cli/bin/vt.js run src/main.voyd
node apps/cli/bin/vt.js test src/main.voyd
```

The first program prints `42` as its return value. Change `35` to `36` only
in the constructor and run the test again. The failing assertion points to the
line that checked the saved score.

## Next steps

Use the [language reference](language.md) to explore value semantics, traits,
effects, collections and HTML. Open the [wiki](/wiki) to edit a page, then
follow its source link to see how VX turns input events into typed messages. The
[SDK guide](sdk.md) shows how to call a Voyd function from JavaScript.
