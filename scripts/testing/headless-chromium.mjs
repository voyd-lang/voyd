import { chromium } from "playwright-core";

/** Use an installed browser with an isolated profile. Callers close it in
 * finally. VOYD_BROWSER may point to a local Chromium or Chrome executable. */
export function launchChromium() {
  const executablePath = process.env.VOYD_BROWSER;
  return chromium.launch({
    ...(executablePath ? { executablePath } : { channel: "chrome" }),
    headless: true,
    chromiumSandbox: true,
  });
}
