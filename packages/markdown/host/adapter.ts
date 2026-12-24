import { createPortableVoydPackageAdapter } from "@voyd-lang/package-adapter";
import renderer from "#renderer";
import { contract } from "../generated/contract.js";
import {
  defineAdapter,
  type AdapterImplementation,
} from "../generated/voyd-adapter.js";

const id = "voyd:markdown/renderer@2";
type Renderer = AdapterImplementation[typeof id]["to_static"];
export type StaticHtml = ReturnType<Renderer>;

const provider = createPortableVoydPackageAdapter(renderer);
if (
  provider.contract.interfaces[0]?.fingerprint !==
  contract.interfaces[0].fingerprint
)
  throw new Error("Stale Markdown renderer. Regenerate the provider.");
const render = provider.implementation[id]!.to_static as Renderer;

/** Preserve the synchronous JS helper and its documented limit errors. */
export function parseMarkdown(source: string): StaticHtml {
  if (source.length > 1_000_000)
    throw new RangeError("Markdown input too long");
  try {
    return render.call({}, source);
  } catch (error) {
    if (
      error instanceof Error &&
      /^(Markdown output too large|Markdown nesting limit reached)$/.test(
        error.message,
      )
    )
      throw new RangeError(error.message, { cause: error });
    throw error;
  }
}

export default defineAdapter({ [id]: { to_static: parseMarkdown } });
