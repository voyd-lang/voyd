import { createSdk } from "@voyd-lang/sdk/browser";

const sdk = createSdk();
const result = await sdk.compile({
  source: "pub fn double(n: i32) -> i32 = n * 2",
});

if (!result.success) {
  throw new Error(result.diagnostics.map((d) => d.message).join("\n"));
}

export const answer = await result.run({
  entryName: "double",
  args: [21],
});
