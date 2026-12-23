import { hydrateVxApp, readVoydHydrationRoot } from "@voyd-lang/vx-dom/browser";
import styles from "./style.css?inline";

export async function hydrateReadingRoom(page: Document) {
  page.title = "Reading Room";
  const icon = page.createElement("link");
  icon.rel = "icon";
  icon.href = "data:,";
  page.head.append(icon);
  const style = page.createElement("style");
  style.textContent = styles;
  page.head.append(style);

  const mounted = await hydrateVxApp({
    ...readVoydHydrationRoot("#voyd-app", page),
    async dispatch(message) {
      const response = await fetch(new URL("/api/view", page.baseURI), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(message),
      });
      if (!response.ok) throw new Error(await response.text());
      await mounted.render(await response.json());
    },
  });
  return mounted;
}

if (typeof document !== "undefined") await hydrateReadingRoom(document);
