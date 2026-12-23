import { describe, expect, it } from "vitest";
import type { Analysis } from "../../api.js";
import { World } from "../check.js";
import { link } from "../linker/index.js";

describe("callback input provenance", () => {
  const options = {
    entryPath: "pkg.voyd",
    source: `#!no_prelude
trait Clock
  fn now(self) -> i32
type Read = fn(): Clock -> i32
fn choose(flag: bool, a: Read, b: Read) -> Read
  if flag then: a else: b
fn repeat(flag: bool, read: Read) -> Read
  let first = choose(flag, read, read)
  let second = if flag then: first else: first
  choose(flag, first, second)
fn select(flag: bool, pair: { left: Read, right: Read }) -> Read
  choose(flag, pair.left, pair.right)
fn captured(flag: bool, read: Read) -> Read
  () => choose(flag, read, read)()
fn independent(flag: bool, read: Read) -> Read
  () => if flag then: read() else: Clock::now()`,
  };
  const analysis: Analysis = {
    modules: {},
    definitions: [],
    references: [],
    diagnostics: [],
  };
  const world = new World({
    options,
    analysis,
    program: link(options, analysis),
  });
  world.build();
  function paths(name: string) {
    const fn = world.functions.find(
      ({ view }) => view.debugName === "src::" + name,
    )!;
    const origins = fn.resultInput?.effects?.get("src::Clock") ?? [];
    return [...origins]
      .map(({ parameter, path }) => [parameter.name, ...path].join("."))
      .sort();
  }

  it("keeps a single origin through joins and repeated argument substitution", () => {
    expect(paths("repeat")).toEqual(["read"]);
    expect(paths("captured")).toEqual(["read"]);
  });

  it("retains different parameters and field paths with the same effect", () => {
    expect(paths("choose")).toEqual(["a", "b"]);
    expect(paths("select")).toEqual(["pair.left", "pair.right"]);
  });

  it("drops forwarded provenance if an independent operation can supply the effect", () => {
    expect(paths("independent")).toEqual([]);
  });
});
