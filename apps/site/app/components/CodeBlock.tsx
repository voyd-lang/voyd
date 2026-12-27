import { useState } from "react";
import voydGrammar from "@voyd-lang/lib/voyd.tmLanguage.json";
import { createHighlighterCore } from "shiki/core";
import { createOnigurumaEngine } from "shiki/engine/oniguruma";
import bash from "shiki/langs/bash.mjs";
import typescript from "shiki/langs/typescript.mjs";
import githubDark from "shiki/themes/github-dark.mjs";

export const highlighter = await createHighlighterCore({
  engine: createOnigurumaEngine(import("shiki/wasm")),
  themes: [githubDark],
  langs: [bash, typescript, voydGrammar],
});

export default function CodeBlock({
  code,
  lang = "voyd",
  showLanguage = false,
}: {
  code: string;
  lang?: string;
  showLanguage?: boolean;
}) {
  const [copyLabel, setCopyLabel] = useState("Copy");
  const html = highlighter.codeToHtml(code, {
    lang: highlighter.getLoadedLanguages().includes(lang) ? lang : "text",
    theme: "github-dark",
    transformers: [
      {
        pre(node) {
          this.addClassToHast(
            node,
            "not-prose size-full max-w-full rounded p-4 overflow-x-auto",
          );
        },
      },
    ],
  });

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopyLabel("Copied");
    } catch {
      setCopyLabel("Select text to copy");
    }
    window.setTimeout(() => setCopyLabel("Copy"), 2000);
  };

  return (
    <div className="relative w-full">
      {showLanguage && (
        <div className="rounded-t bg-[#1c2127] px-4 py-3 font-mono text-xs text-[#c9d1d9]">
          {lang === "sh" || lang === "bash"
            ? "Shell"
            : lang === "typescript"
              ? "TypeScript"
              : "Voyd"}
        </div>
      )}
      <div dangerouslySetInnerHTML={{ __html: html }} />
      <button
        type="button"
        onClick={copy}
        className="absolute top-2 right-2 text-xs px-2 py-1 rounded bg-[#21262d] text-[#c9d1d9] hover:bg-[#30363d]"
      >
        {copyLabel}
      </button>
    </div>
  );
}
