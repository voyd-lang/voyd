import { describe, expect, it } from "vitest";
import {
  defineVoydPackageAdapter,
  isVoydPackageAdapter,
  restrictVoydPackageAdapter,
  voydInterfaceFingerprint,
} from "./index.js";

const contract = {
  abiVersion: 1 as const,
  packageName: "example",
  functions: [
    {
      kind: "sync" as const,
      interfaceId: "example:math/ops@1",
      functionName: "double",
      params: [{ kind: "i32" as const }],
      result: { kind: "i32" as const },
    },
  ],
};

describe("defineVoydPackageAdapter", () => {
  it("defines an immutable descriptor for a complete implementation", () => {
    const adapter = defineVoydPackageAdapter(contract, {
      "example:math/ops@1": { double: (value: number) => value * 2 },
    });

    expect(adapter.kind).toBe("voyd-package-adapter");
    expect(adapter.contract).toMatchObject(contract);
    expect(adapter.contract.interfaces).toHaveLength(1);
    expect(Object.isFrozen(adapter)).toBe(true);
  });

  it("rejects missing and unknown functions", () => {
    expect(() => defineVoydPackageAdapter(contract, {})).toThrow(
      /missing external functions/,
    );
    expect(() =>
      defineVoydPackageAdapter(contract, {
        "example:math/ops@1": {
          double: (value: number) => value * 2,
          triple: (value: number) => value * 3,
        },
      }),
    ).toThrow(/unknown external function/);
  });

  it("checks the complete contract of descriptors imported across module boundaries", () => {
    const interfaceId = contract.functions[0]!.interfaceId;
    const adapter = defineVoydPackageAdapter(contract, {
      [interfaceId]: { double: (value: number) => value * 2 },
    });
    const copied = { ...adapter, contract: structuredClone(adapter.contract) };
    expect(isVoydPackageAdapter(copied)).toBe(true);
    expect(isVoydPackageAdapter({ ...copied, implementation: {} })).toBe(false);
    copied.contract.interfaces[0]!.fingerprint = "wrong";
    expect(isVoydPackageAdapter(copied)).toBe(false);
    expect(() => restrictVoydPackageAdapter(copied, [interfaceId])).toThrow(
      /fingerprint/,
    );
    const unversioned = {
      ...contract.functions[0]!,
      interfaceId: "example:math/ops",
    };
    expect(() =>
      defineVoydPackageAdapter({ ...contract, functions: [unversioned] }, {}),
    ).toThrow(/versioned/);
  });

  it("preserves field order independently of JavaScript property order", () => {
    const original = contract.functions[0]!;
    const a = { name: "a", schema: { kind: "bool" as const } };
    const b = { name: "b", schema: { kind: "i32" as const } };
    const first = {
      ...original,
      result: { kind: "record" as const, fields: [a, b] },
    };
    const same = {
      ...original,
      result: {
        fields: [{ schema: a.schema, name: a.name }, b],
        kind: "record" as const,
      },
    };
    const different = {
      ...original,
      result: { kind: "record" as const, fields: [b, a] },
    };
    expect(voydInterfaceFingerprint([first])).toBe(
      voydInterfaceFingerprint([same]),
    );
    expect(voydInterfaceFingerprint([first])).not.toBe(
      voydInterfaceFingerprint([different]),
    );
  });
});

it("restricts both metadata and implementations to the supplied grants", () => {
  const allowed = contract.functions[0]!.interfaceId;
  const denied = "example:other/ops@1";
  const functions = [
    ...contract.functions,
    { ...contract.functions[0]!, interfaceId: denied },
  ];
  const adapter = defineVoydPackageAdapter(
    { ...contract, functions },
    {
      [allowed]: { double: (value: number) => value * 2 },
      [denied]: { double: () => 0 },
    },
  );
  const restricted = restrictVoydPackageAdapter(adapter, [allowed]);
  expect(restricted.contract.functions).toEqual(contract.functions);
  expect(
    restricted.contract.interfaces.map((item) => item.interfaceId),
  ).toEqual([allowed]);
  expect(Object.keys(restricted.implementation)).toEqual([allowed]);
  expect(Object.keys(adapter.implementation)).toEqual([allowed, denied]);
  expect(restrictVoydPackageAdapter(adapter, []).contract.functions).toEqual(
    [],
  );
});
