# Low Tide

A fictional coastal journal with four stories, an archive and an About page. Open `examples/low-tide/dist/index.html` after building, or serve the contents of `dist/` on any static host. Links work from disk and under a subdirectory. No JavaScript or Wasm ships to readers.

## Run from the repository root

Use Node 26 and npm 11. On a fresh checkout, run `npm ci` at the root first. Then run the example's own install and checks.

```sh
npm --prefix examples/low-tide ci
npm --prefix examples/low-tide run check
npm --prefix examples/low-tide test
npm --prefix examples/low-tide run build
npm --prefix examples/low-tide run preview
```

Open the URL printed by Vite. Try the featured story, follow **Read next** through the four stories, then visit the archive. Stop the preview with Ctrl+C. Run the build again after edits. `npm --prefix examples/low-tide run dev` combines a single build and preview.

## How the build works

The starting point was `node apps/cli/bin/vt.js bootstrap examples/low-tide --template vx-spa`. The stock starter mounts a counter in the browser. This example keeps its checkout links (made relative), CLI checks and optimized Wasm compile step. It replaces the browser entry with [render.mjs](render.mjs).

[main.voyd](src/main.voyd) exports `pages()`, which returns a filename, title and typed VX tree for each page. The build runs that function once with the SDK's JavaScript host. The VX server renderer escapes text and attributes and writes each view into the [HTML shell](index.html). Vite only serves the resulting files.

To add an entry, insert a story in [stories.voyd](src/stories.voyd) and give it a unique lowercase slug. The first story is featured. Add a matching WebP illustration to [public](public/) and a background rule in [journal.css](public/journal.css). The archive and next links follow the story order.

The illustrations were generated for the journal. Newsreader and its license are copied from the local Fontsource package at build time.
