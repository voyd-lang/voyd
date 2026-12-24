const response = await fetch(new URL("./renderer.wasm", import.meta.url));
if (!response.ok) throw new Error("Unable to load the Markdown renderer");

export default await WebAssembly.compile(await response.arrayBuffer());
