import assert from "node:assert/strict";
import { launchChromium } from "../../scripts/testing/headless-chromium.mjs";
import { serveReadingRoom } from "./server.ts";

// Use an isolated profile with the locally installed browser. The page loads
// the app's actual server-rendered HTML, hydration payload and client module.
const browser = await launchChromium();
try {
  console.log("Chromium", browser.version());
  for (const optimize of [false, true]) {
    const server = await serveReadingRoom({ port: 0, optimize });
    try {
      await checkPage(server, { width: 1280, height: 840 });
      await checkPage(server, { width: 390, height: 844 });
      console.log(optimize ? "Release passed" : "Debug passed");
    } finally {
      await server.close();
    }
  }
} finally {
  await browser.close();
}

async function checkPage(server, viewport) {
  const mobile = viewport.width < 600;
  const page = await browser.newPage({
    viewport,
    isMobile: mobile,
    hasTouch: mobile,
  });
  const messages = [];
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  page.on("request", (request) => {
    if (
      request.method() === "POST" &&
      request.url() === server.url + "/api/view"
    ) {
      messages.push(request.postDataJSON());
    }
  });
  try {
    const response = await page.goto(server.url);
    assert.equal(response.status(), 200);
    assert.match(await response.text(), /Café &amp; Company/);
    assert.equal(await page.title(), "Reading Room");
    assert(await page.getByRole("navigation", { name: "Library" }).isVisible());
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    );
    const london = page.getByRole("button", { name: "London" });
    const paris = page.getByRole("button", { name: "Paris" });
    assert(await london.isDisabled());
    const before = server.stats.callbacks;
    if (mobile) await paris.tap();
    else await paris.click();
    await page.getByRole("heading", { name: "Café & Compagnie" }).waitFor();
    assert(await paris.isDisabled());
    assert.deepEqual(await page.locator("strong").allTextContents(), [
      "7",
      "6",
    ]);
    assert.equal(server.stats.callbacks, before + 1);

    await london.click();
    await page.getByRole("heading", { name: "Café & Company" }).waitFor();
    assert(await london.isDisabled());
    assert.deepEqual(await page.locator("strong").allTextContents(), [
      "4",
      "3",
    ]);
    assert.equal(server.stats.callbacks, before + 2);
    assert.deepEqual(messages, [{ $variant: "Paris" }, { $variant: "London" }]);
    assert.deepEqual(errors, []);
    console.log(viewport.width, messages);
  } finally {
    await page.close();
  }
}
