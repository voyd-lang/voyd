import { sdk } from "../../sdk.js";
import { Window } from "happy-dom";
import { expect, it } from "vitest";
import { hydrateReadingRoom } from "../../../examples/reading-room/client.js";
import { serveReadingRoom } from "../../../examples/reading-room/server.js";

// Compile the full application once. The API, HTML and event all share a live
// listener and exercise the same route registrations the example starts.
it("runs the Reading Room API and hydrates its live loan preview", async () => {
  const server = await serveReadingRoom({ port: 0, optimize: true }, sdk);
  const get = (path: string) => fetch(new URL(path, server.url));
  try {
    expect(await (await get("/api/books/2")).json()).toEqual({
      loan: { title: "The Orchard", available: 1, remaining: 0 },
    });
    expect(await (await get("/api/books/2?paris=true")).json()).toEqual({
      loan: { title: "Le Verger", available: 3, remaining: 2 },
    });
    const missing = await get("/api/books/99");
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: "Unknown book 99" });

    const callbacks = server.stats.callbacks;
    expect((await get("/api/books/2?paris=maybe")).status).toBe(400);
    const invalidSelection = await fetch(new URL("/api/view", server.url), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ $variant: "Atlantis" }),
    });
    expect(invalidSelection.status).toBe(400);
    expect(server.stats.callbacks).toBe(callbacks);
    const api = await (await get("/openapi.json")).json();
    expect(api.paths["/api/books/{id}"].get.parameters).toMatchObject([
      { in: "path", name: "id", schema: { type: "integer" } },
      {
        in: "query",
        name: "paris",
        required: false,
        schema: { type: "boolean" },
      },
    ]);
    expect(api.paths["/api/view"].post.requestBody).toMatchObject({
      required: true,
      content: {
        "application/json": {
          schema: { $ref: "#/components/schemas/Selection" },
        },
      },
    });
    const choices = api.components.schemas.Selection.oneOf;
    expect(choices).toHaveLength(2);
    for (const branch of ["London", "Paris"]) {
      expect(choices).toContainEqual(
        expect.objectContaining({
          properties: { $variant: { const: branch } },
        }),
      );
    }
    const page = await (await get("/")).text();
    expect(page).toContain("Café &amp; Company");
    expect(page).toContain('src="/__voyd/client.js"');
    expect((await get("/__voyd/client.js")).status).toBe(200);
    await checkSelection(server, page);
  } finally {
    await server.close();
  }
});

async function checkSelection(
  server: Awaited<ReturnType<typeof serveReadingRoom>>,
  html: string,
) {
  const window = new Window({
    url: server.url,
    settings: {
      disableJavaScriptEvaluation: true,
      disableJavaScriptFileLoading: true,
    },
  });
  try {
    const page = window.document as unknown as Document;
    page.write(html);
    page.close();
    const [london, paris] = page.querySelectorAll("button");
    const mounted = await hydrateReadingRoom(page);
    try {
      expect(page.querySelectorAll("button")[1]).toBe(paris);
      expect(london.disabled).toBe(true);
      const before = server.stats.callbacks;
      paris.click();
      await mounted.idle();
      expect(server.stats.callbacks).toBe(before + 1);
      expect(page.querySelector("h1")?.textContent).toBe("Café & Compagnie");
      expect(
        [...page.querySelectorAll("strong")].map((el) => el.textContent),
      ).toEqual(["7", "6"]);
      expect(paris.disabled).toBe(true);
      expect(london.disabled).toBe(false);
    } finally {
      mounted.dispose();
    }
  } finally {
    await window.happyDOM.close();
  }
}
