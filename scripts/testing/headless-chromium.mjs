import { createHash, X509Certificate } from "node:crypto";
import { chromium } from "playwright-core";

/** Use an installed browser with an isolated profile. Callers close it in
 * finally. VOYD_BROWSER may point to a local Chromium or Chrome executable. */
export function launchChromium({ loopbackCertificate } = {}) {
  const args = [];
  if (loopbackCertificate) {
    const cert = new X509Certificate(loopbackCertificate);
    if (!cert.checkIP("127.0.0.1") || cert.ca)
      throw new TypeError("Expected a loopback test certificate");
    const pin = createHash("sha256")
      .update(cert.publicKey.export({ type: "spki", format: "der" }))
      .digest("base64");
    // One ephemeral leaf key, scoped to this disposable browser profile.
    args.push("--ignore-certificate-errors-spki-list=" + pin);
  }
  const executablePath = process.env.VOYD_BROWSER;
  return chromium.launch({
    ...(executablePath ? { executablePath } : { channel: "chrome" }),
    args,
    headless: true,
    chromiumSandbox: true,
  });
}
