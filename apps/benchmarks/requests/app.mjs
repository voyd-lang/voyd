import { fileURLToPath } from "node:url";
import { startNode, startVoyd } from "./start.mjs";

const [language, settings] = process.argv.slice(2);
if (language === "javascript") {
  const { serve } = await import("../javascript/requests.mjs");
  await startNode(serve, settings);
} else {
  const { createSdk } = await import("@voyd-lang/sdk");
  const sdk = createSdk();
  await startVoyd(
    (options) =>
      sdk.serveWebApp({
        entryPath: fileURLToPath(
          new URL("../voyd/requests.voyd", import.meta.url),
        ),
        optimize: true,
        ...options,
      }),
    settings,
  );
}
