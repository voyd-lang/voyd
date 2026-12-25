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

async function checkPlayground(page) {
  await page.goto("playground/");
  await page.locator(".monaco-editor").waitFor();
  await button(page, "▶ Run").click();
  await button(page, "Add one").click();
  await page.getByText("Count: 1", { exact: true }).waitFor();
  await button(page, "Run tests").click();
  await page.getByText("1 of 1 tests passed").waitFor();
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
  await page.goto("docs/?p=language");
  await page
    .getByRole("link", { name: "Mutable parameters", exact: true })
    .click();
  await page
    .getByRole("heading", { name: "Mutable parameters", exact: true })
    .waitFor();
  await page.goto("docs/?p=language");
  const article = page.getByRole("article");
  await article.getByRole("link", { name: "Standard library" }).click();
  await article.getByRole("link", { name: "host grant" }).click();
  await article.getByRole("heading", { name: "Host access" }).waitFor();
  await page.getByRole("link", { name: "Std Docs" }).click();
  await page.getByText("std::vx", { exact: true }).first().waitFor();
}

function button(page, name) {
  return page.getByRole("button", { name, exact: true });
}
