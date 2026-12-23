export const createConformanceCompilerAdapter = () => ({
  async compile({ entryPath, optimize }) {
    const mode = optimize ? "optimized" : "debug";
    return {
      success: false,
      diagnostics: [{ code: "fixture", message: `${mode} ${entryPath}` }],
    };
  },
});
