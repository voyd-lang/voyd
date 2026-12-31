import { createRequire } from "node:module";
import { launchChromium } from "../../../scripts/testing/headless-chromium.mjs";
import { compileWorkload, distribution } from "./vx-workload.mjs";

const sdk = new URL("../../../packages/sdk/package.json", import.meta.url);
const { build } = createRequire(sdk)("esbuild");
const program = await compileWorkload({ portable: false });
const { outputFiles } = await build({
  stdin: {
    resolveDir: import.meta.dirname,
    contents: `import { mountVxProgram } from "@voyd-lang/vx-dom/browser";
      window.mountVxProgram = mountVxProgram;`,
  },
  bundle: true,
  write: false,
  conditions: ["voyd-source"],
});
const browser = await launchChromium();
try {
  const page = await browser.newPage();
  await page.setContent("<!doctype html><main></main>");
  await page.addScriptTag({ content: outputFiles[0].text });
  const samples = await page.evaluate(async (bytes) => {
    const program = await WebAssembly.compile(new Uint8Array(bytes));
    const container = document.querySelector("main");
    const size = 1000;
    const update = [];
    const layout = [];
    const combined = [];
    for (let mount = 0; mount < 6; mount++) {
      const app = window.mountVxProgram({ container, program, args: [size] });
      try {
        await app.idle();
        const first = container.querySelector("button");
        if (first.textContent !== "Row 0") throw Error("Unexpected first row");
        void container.offsetHeight;
        for (let i = 0; i < 50; i++) {
          const start = performance.now();
          first.click();
          await app.idle();
          const idle = performance.now();
          // Force style and layout after the timed VX commit. The two
          // timestamps exclude identity checks, paint and compositing.
          void container.offsetHeight;
          const end = performance.now();
          const list = container.firstElementChild;
          const moved = i % 2 ? list.firstElementChild : list.lastElementChild;
          if (moved !== first || list.children.length !== size)
            throw Error("Expected a complete keyed reversal");
          if (i < 10) continue;
          update.push(idle - start);
          layout.push(end - idle);
          combined.push(end - start);
        }
        const { listeners, retainedFrames } = app.stats();
        if (listeners !== size || retainedFrames !== 1)
          throw Error("Unexpected retained VX state");
      } finally {
        await app.dispose();
      }
      if (container.firstChild) throw Error("Mount did not release the DOM");
    }
    return { update, layout, combined };
  }, Array.from(program.wasm));
  console.log(
    JSON.stringify(
      {
        browser: browser.version(),
        updates: samples.update.length,
        updateMs: distribution(samples.update),
        layoutMs: distribution(samples.layout),
        combinedMs: distribution(samples.combined),
      },
      null,
      2,
    ),
  );
} finally {
  await browser.close();
}
