import { runWasm } from "@voyd-lang/sdk/js-host";
import {
  createVoydVxAppRuntime,
  hydrateVxApp,
  mountVxProgram,
  readVoydHydrationRoot,
  type MountedVxApp,
  type MountedVxProgram,
  type VxService,
  type VoydVxAppHost,
} from "@voyd-lang/vx-dom/browser";

// Each browser page hydrates one tree using the original server module bytes.
// Record only calls crossing the public Wasm boundary after a real click.
let mounted: MountedVxApp;
const messages: unknown[] = [];

export async function start({
  code,
  initialModel,
  checkbox,
}: {
  code: string;
  initialModel: { title: string; saving: boolean };
  checkbox: boolean;
}) {
  const wasm = new WebAssembly.Module(
    Uint8Array.from(atob(code), (c) => c.charCodeAt(0)),
  );
  const host: VoydVxAppHost = {
    run({ entryName, args }) {
      if (entryName === "update" || entryName === "toggle")
        messages.push(args[1]);
      return runWasm({ wasm, entryName, args });
    },
  };
  const app = createVoydVxAppRuntime({
    host,
    initialModel,
    withEvent: checkbox,
    exports: checkbox ? { view: "checkbox", update: "toggle" } : undefined,
  });
  mounted = await hydrateVxApp({ ...readVoydHydrationRoot(), app });
}

export async function observe() {
  await mounted.idle();
  return { model: mounted.getSnapshot(), messages };
}

let managed: MountedVxProgram;

export async function mount({
  code,
  services,
}: {
  code: string;
  services: VxService[];
}) {
  managed = mountVxProgram({
    container: document.querySelector("#root")!,
    program: Uint8Array.from(atob(code), (c) => c.charCodeAt(0)),
    services,
  });
  await managed.ready;
}

export async function inspect() {
  await managed.idle();
  return managed.stats();
}

export async function dispose() {
  await managed.dispose();
  return managed.stats();
}
