import { describe, expect, it } from "vitest";
import {
  defineVoydPackageAdapter,
  isVoydPackageAdapter,
  restrictVoydPackageAdapter,
  voydInterfaceFingerprint,
  type VoydDtoSchema,
} from "./index.js";

const contract = {
  abiVersion: 1 as const,
  packageName: "example",
  functions: [
    {
      kind: "sync" as const,
      interfaceId: "example:math/ops@1",
      functionName: "double",
      capabilities: [],
      params: [{ kind: "i32" as const }],
      result: { kind: "i32" as const },
    },
  ],
};

describe("defineVoydPackageAdapter", () => {
  it("freezes nested schema and implementation data once per provider", () => {
    const adapter = defineVoydPackageAdapter(contract, {
      "example:math/ops@1": { double: (value: number) => value * 2 },
    });

    expect(isVoydPackageAdapter(adapter)).toBe(true);
    const { params, interfaceId } = adapter.contract.functions[0]!;
    expect(Object.isFrozen(params[0])).toBe(true);
    expect(Object.isFrozen(adapter.implementation[interfaceId])).toBe(true);
    expect(Object.isFrozen(adapter.contract.interfaces[0])).toBe(true);
  });

  it("requires exactly one implementation for each declared function", () => {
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
    expect(() =>
      defineVoydPackageAdapter(
        {
          ...contract,
          functions: [...contract.functions, ...contract.functions],
        },
        {},
      ),
    ).toThrow(/duplicate external functions/);
  });

  it("rejects unsupported or recursive nested schemas from JavaScript providers", () => {
    const cyclic: VoydDtoSchema = { kind: "record", fields: [] };
    cyclic.fields = [{ name: "child", schema: cyclic }];
    const build = (result: VoydDtoSchema) =>
      defineVoydPackageAdapter(
        {
          ...contract,
          functions: [{ ...contract.functions[0]!, result }],
        },
        { "example:math/ops@1": { double: () => 1 } },
      );
    expect(() => build(cyclic)).toThrow(/Recursive adapter schema/);
    const malformed = JSON.parse(
      '{"kind":"array","element":{"kind":"function"}}',
    );
    expect(() => build(malformed)).toThrow(/Unsupported adapter schema/);
    const field = { name: "n", schema: { kind: "i32" as const } };
    expect(() => build({ kind: "record", fields: [field, field] })).toThrow(
      /unique adapter field/,
    );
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

  it("binds each function's capability set to the interface fingerprint", () => {
    const fn = { ...contract.functions[0]!, kind: "async" as const };
    const restricted = {
      ...fn,
      capabilities: ["example.write", "example.read"],
    };
    const reordered = {
      ...fn,
      capabilities: ["example.read", "example.write"],
    };
    const changed = { ...fn, capabilities: ["example.read", "example.delete"] };
    const implementation = { [fn.interfaceId]: { double: () => 2 } };
    const adapter = defineVoydPackageAdapter(
      { ...contract, functions: [restricted] },
      implementation,
    );
    expect(adapter.contract.functions[0]).toEqual(reordered);
    expect(Object.isFrozen(adapter.contract.functions[0]!.capabilities)).toBe(
      true,
    );
    expect(voydInterfaceFingerprint([restricted])).toBe(
      voydInterfaceFingerprint([reordered]),
    );
    expect(voydInterfaceFingerprint([restricted])).not.toBe(
      voydInterfaceFingerprint([changed]),
    );
    const stale = { ...adapter.contract, functions: [changed] };
    expect(() => defineVoydPackageAdapter(stale, implementation)).toThrow(
      /fingerprint/,
    );
    expect(isVoydPackageAdapter({ ...adapter, contract: stale })).toBe(false);
  });

  it("requires explicit capability lists with valid IDs from JavaScript providers", () => {
    const fn = contract.functions[0]!;
    const implementation = { [fn.interfaceId]: { double: () => 2 } };
    for (const capabilities of [undefined, "example.read", [" "], [false]]) {
      const functions = JSON.parse(JSON.stringify([{ ...fn, capabilities }]));
      expect(() =>
        defineVoydPackageAdapter({ ...contract, functions }, implementation),
      ).toThrow(/capabilit/);
    }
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
