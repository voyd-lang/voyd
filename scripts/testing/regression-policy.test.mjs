import { expect, it } from "vitest";
import { decisions } from "../selfhost/regression-policy.mjs";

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
