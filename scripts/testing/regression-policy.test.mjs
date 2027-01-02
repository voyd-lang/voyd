import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { fingerprint } from "../selfhost/inputs.mjs";
import { compare, decisions } from "../selfhost/regression-policy.mjs";

const time = (value, mad = 0) => ({ value, mad, kind: "ms" });
const count = (value) => ({ value, kind: "count" });
const check = (base, head, opts = {}) =>
  decisions({
    base: { edit: base },
    head: { edit: head },
    matched: true,
    rounds: 3,
    ...opts,
  })[0];

it("requests two fresh processes for a noisy timing before failing", () => {
  expect(check(time(100), time(110), { rounds: 1 }).verdict).toBe("repeat");
  expect(check(time(100), time(110))).toMatchObject({
    delta: 10,
    relative: 0.1,
    margin: 8,
    verdict: "fail",
  });
  expect(check(time(100), time(101)).verdict).toBe("pass");
});

it("respects absolute resolution and the baseline's measured variation", () => {
  expect(check(time(0.05), time(0.09)).verdict).toBe("pass");
  expect(check(time(100, 5), time(114)).verdict).toBe("pass");
  expect(check(time(100), time(114, 20)).verdict).toBe("fail");
});

it("gates stable counts across hosts and reports unmatched timings", () => {
  expect(check(time(12), time(24), { matched: false }).verdict).toBe("report");
  expect(
    check(count(100), count(103), { matched: false, rounds: 1 }).verdict,
  ).toBe("fail");
  expect(check(count(0), count(1)).verdict).toBe("fail");
});

it("compares cumulative slowdown to the original reference", () => {
  const reference = time(100);
  expect([103, 106, 109].map((n) => check(reference, time(n)).verdict)).toEqual(
    ["pass", "pass", "fail"],
  );
});

it("rejects missing or invalid observations", () => {
  expect(() => decisions({ base: { edit: time(5) }, head: {} })).toThrow(
    /Missing/,
  );
  for (const value of [NaN, -1, Infinity])
    expect(() => check(time(50), time(value))).toThrow();
});

it("pins the migrated compiler and application inputs to the original producer and limits", () => {
  const read = (name) =>
    JSON.parse(
      readFileSync(
        new URL(
          `../../apps/benchmarks/results/selfhost-regression/${name}.json`,
          import.meta.url,
        ),
      ),
    );
  const reference = read("baseline");
  const control = read("clauses");
  const candidate = {
    ...structuredClone(control),
    originalSource: reference.source,
  };
  const check = () => compare(reference, candidate, { control });
  const limits = (rows) =>
    rows.map(({ name, base, margin }) => ({ name, base, margin }));
  expect(limits(check())).toEqual(limits(compare(reference, reference)));
  expect(() => compare(reference, candidate)).toThrow(
    /Different compiler input/,
  );
  candidate.source = "changed";
  expect(check).toThrow(/Different compiler input/);
  candidate.source = control.source;
  const program = readFileSync(
    new URL("../../apps/benchmarks/selfhost/compiler.voyd", import.meta.url),
    "utf8",
  );
  const original = program.replace(
    "use std::number::{ wrapping_add, wrapping_sub, wrapping_mul }\n\n",
    "",
  );
  expect(fingerprint(original)).toBe(
    control.rounds[0].apps.artifacts.compiler.source,
  );
  const { compiler, ray } = candidate.rounds[0].apps.artifacts;
  compiler.source = fingerprint(program);
  expect(limits(check())).toEqual(limits(compare(reference, reference)));
  compiler.source = fingerprint(program + " ");
  expect(check).toThrow(/compiler/);
  compiler.source = fingerprint(program);
  ray.source = "changed";
  expect(check).toThrow(/ray/);
  control.producer.compiler = "different";
  expect(check).toThrow(/compiler/);
});
