import assert from "node:assert/strict";
import { access } from "node:fs/promises";
import { preview } from "vite";
import { launchChromium } from "../../../scripts/testing/headless-chromium.mjs";

// Serve the actual prerendered assets without starting the development server.
const prefix = process.env.GITHUB_PAGES_BASE_PATH?.trim().replace(
  /^\/|\/$/g,
  "",
);
const base = prefix ? `/${prefix}/` : "/";
await access(`build/client${base}playground/index.html`);
const server = await preview({
  configFile: false,
  appType: "mpa",
  build: { outDir: "build/client" },
  preview: { host: "127.0.0.1", port: 0 },
});

try {
  const browser = await launchChromium();
  try {
    const url = new URL(base, server.resolvedUrls.local[0]);
    const page = await browser.newPage({ baseURL: url.href });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
    // Keep the check independent of external fonts.
    await page.route("https://fonts.googleapis.com/**", (route) =>
      route.fulfill({ contentType: "text/css", body: "" }),
    );
    await checkPlayground(page);
    await checkWiki(page);
    await checkReference(page);
    await checkVxGuide(page);
    assert.deepEqual(errors, []);
    console.log(
      "Browser checks passed for the editor, compiler, VX, docs and standard library.",
    );
  } finally {
    await browser.close();
  }
} finally {
  await server.close();
}

// A new tab or a click before hydration goes directly to the static host.
// The client router can mask a broken link once it starts handling clicks.
async function checkStaticLink(page, link) {
  const href = await link.evaluate((anchor) => anchor.href);
  const response = await page.request.get(href);
  assert.equal(response.status(), 200, `Cannot open ${href} directly`);
}

async function checkVxGuide(page) {
  await page.goto("docs/?p=html-and-vx");
  const article = page.getByRole("article");
  const applications = article.getByRole("link", {
    name: "VX applications",
    exact: true,
  });
  await checkStaticLink(page, applications);
  await applications.click();
  await article.getByRole("heading", { name: "Debounced search" }).waitFor();
  await article
    .getByRole("link", { name: "subscription sources", exact: true })
    .click();
  await article
    .getByRole("heading", { name: "Subscription sources" })
    .waitFor();
  await page.waitForURL("**#subscription-sources");
  await page.setViewportSize({ width: 390, height: 844 });
  await page
    .getByRole("combobox", { name: "On this page" })
    .selectOption("controls-and-events");
  await page.waitForURL("**#controls-and-events");
  await article.getByText("on_pointerdown", { exact: true }).first().waitFor();
  assert(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  );
  await page
    .getByLabel("Chapter", { exact: true })
    .selectOption("vx-browser-services");
  await article.getByRole("link", { name: "drawing pad" }).click();
  await page.locator(".monaco-editor").waitFor();
  assert.equal(
    await page.getByRole("combobox", { name: "Example" }).inputValue(),
    "canvas",
  );
  await button(page, "▶ Run").click();
  await page.getByText("Press and drag to move the dot.").waitFor();
  await button(page, "Stop preview").click();
}

async function checkPlayground(page) {
  await page.goto("playground/");
  await page.locator(".monaco-editor").waitFor();
  await button(page, "▶ Run").click();
  await button(page, "Add one").click();
  await page.getByText("Count: 1", { exact: true }).waitFor();
  await button(page, "Run tests").click();
  await page.getByText("1 of 1 tests passed").waitFor();
  await page.getByRole("combobox", { name: "Example" }).selectOption("notes");
  await button(page, "▶ Run").click();
  await page.getByRole("searchbox", { name: "Find a note" }).fill("ferry");
  await page.getByText("First ferry", { exact: true }).waitFor();
  await button(page, "Clear").click();
  await page.getByText("Try ferry or Garden", { exact: true }).waitFor();
  await page.getByRole("combobox", { name: "Example" }).selectOption("labels");
  await page.getByLabel("Optimize").check();
  await button(page, "▶ Run").click();
  await page.getByText("Distance: 42 miles", { exact: true }).waitFor();
  await page.locator(".monaco-editor .view-lines").click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText("pub fn main() -> i32 = missing()");
  await page.keyboard.press("ControlOrMeta+Enter");
  await button(page, "Line 1, column 24").click();
  await page.locator(".monaco-editor .squiggly-error").first().waitFor();
}

async function checkWiki(page) {
  await page.goto("wiki/");
  const title = page.getByRole("textbox", { name: "Title", exact: true });
  await title.fill("New title");
  await page.getByText("Unsaved changes").waitFor();
  await button(page, "Cancel").click();
  await page.getByText("Draft restored").waitFor();
  assert.equal(await title.inputValue(), "Getting started");
}

async function checkReference(page) {
  await page.goto("docs/");
  const article = page.getByRole("article");
  const playground = article.getByRole("link", {
    name: "First function in the playground",
  });
  await checkStaticLink(page, playground);
  await playground.click();
  const example = page.getByRole("combobox", { name: "Example" });
  await page.locator(".monaco-editor").waitFor();
  assert.equal(await example.inputValue(), "first");
  await button(page, "▶ Run").click();
  await page
    .getByLabel("Program output")
    .getByText("42", { exact: true })
    .waitFor();
  await button(page, "Run tests").click();
  await page.getByText("1 of 1 tests passed").waitFor();

  await page.goto("docs/?p=language");
  await page
    .getByRole("link", { name: "Mutable parameters", exact: true })
    .click();
  await page
    .getByRole("heading", { name: "Mutable parameters", exact: true })
    .waitFor();
  await page.goto("docs/?p=language");
  await article.getByRole("link", { name: "Standard library" }).click();
  await article.getByRole("link", { name: "host grant" }).click();
  await article.getByRole("heading", { name: "Host access" }).waitFor();
  await article.getByRole("link", { name: "effect", exact: true }).click();
  await article
    .getByRole("heading", { name: "Effects", exact: true })
    .waitFor();

  await page.setViewportSize({ width: 390, height: 844 });
  await page
    .getByRole("combobox", { name: "On this page" })
    .selectOption("effect-inference");
  await page.waitForURL("**#effect-inference");
  await page
    .getByLabel("Chapter", { exact: true })
    .selectOption("standard-library");
  await article.getByRole("link", { name: "standard library API" }).click();
  const modules = page.getByRole("navigation", { name: "Modules" });
  await button(page, "Modules").click();
  assert.equal(
    await modules.getByRole("link", { name: "vx", exact: true }).count(),
    0,
  );
  await modules.getByRole("link", { name: "pkg::vx", exact: true }).click();
  await page.getByRole("heading", { name: "pkg::vx", exact: true }).waitFor();
  await button(page, "On this page").click();
  const contents = page.getByRole("navigation", { name: "On this page" });
  await contents.getByRole("link", { name: "Functions", exact: true }).click();
  await page.waitForURL("**#fn");
  assert.equal(await contents.getByRole("link").count(), 0);
  const signature = page.locator("#fn-render_static pre");
  await signature.getByRole("link", { name: "Html" }).first().click();
  await page.waitForURL("**/index.pkg.vx.static.html#alias-Html");
  await page.getByRole("heading", { name: "Html", exact: true }).waitFor();
  await signature.getByRole("link", { name: "Result" }).click();
  await page.waitForURL("**/index.result.html#alias-Result");
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto("docs/");
  await page.getByRole("link", { name: "API", exact: true }).click();
  await modules.getByRole("link", { name: "math", exact: true }).click();
  await page
    .locator("#fn-sin")
    .getByText("Unstable.", { exact: false })
    .first()
    .waitFor();
  await modules.getByRole("link", { name: "pkg::web", exact: true }).click();
  await page.getByRole("heading", { name: "pkg::web", exact: true }).waitFor();
  const array = modules.getByRole("link", { name: "array", exact: true });
  assert.equal(await array.count(), 0);
  await modules.getByRole("link", { name: "std", exact: true }).click();
  await array.click();
  await page
    .getByRole("heading", { name: "std::array", exact: true })
    .waitFor();
  await page
    .getByRole("heading", { name: "partition", exact: true })
    .evaluate((heading) => heading.scrollIntoView());
  const active = contents.locator('a[aria-current="location"]', {
    hasText: "partition",
  });
  await active.waitFor();
  const bounds = await active.boundingBox();
  assert.ok(bounds && bounds.y >= 0 && bounds.y + bounds.height <= 720);
}

function button(page, name) {
  return page.getByRole("button", { name, exact: true });
}
