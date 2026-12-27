// Vite subtracts its JS wrapper length from first-line columns, including
// Wasm byte offsets. Capture the stack in Node's own format in this test worker.
export async function captureWasmFailure(run: () => Promise<unknown>) {
  const formatter = Error.prepareStackTrace;
  try {
    Reflect.deleteProperty(Error, "prepareStackTrace");
    await run();
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    // V8 formats the stack lazily, so read it before restoring Vite's hook.
    void error.stack;
    return error;
  } finally {
    Error.prepareStackTrace = formatter;
  }
  throw new Error("Expected the Wasm call to fail");
}
