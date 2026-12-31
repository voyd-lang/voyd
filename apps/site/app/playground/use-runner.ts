import { useCallback, useEffect, useRef, useState } from "react";
import { createClient, type Client } from "./client";
import { renderPreview, previewProblem } from "./preview";
import {
  outputLimit,
  type Action,
  type Problem,
  type Response,
} from "./protocol";
import styles from "./view.css?inline";

type Request = { source: string; optimize: boolean; action: Action };
type Current = { request: Request; response?: Response };

export function useRunner() {
  const host = useRef<HTMLDivElement>(null);
  const client = useRef<Client | null>(null);
  const preview = useRef<{ dispose(): void } | null>(null);
  const revision = useRef(0);
  const [current, setCurrent] = useState<Current>();

  const clear = useCallback(() => {
    revision.current++;
    preview.current?.dispose();
    preview.current = null;
    host.current?.shadowRoot?.replaceChildren();
  }, []);

  const stop = useCallback(() => {
    clear();
    client.current?.stop();
    client.current = null;
    setCurrent(undefined);
  }, [clear]);

  useEffect(() => stop, [stop]);

  const run = useCallback(
    async (request: Request) => {
      clear();
      const active = revision.current;
      setCurrent({ request });
      let output = "";
      const report = (problem: Problem) => {
        if (active !== revision.current) return;
        stop();
        setCurrent({
          request,
          response: { kind: "failure", problems: [problem], output },
        });
      };

      try {
        const worker = (client.current ??= createClient());
        const response = await worker.send(request);
        if (active !== revision.current) return;
        if (response.kind !== "view" || !host.current) {
          setCurrent({ request, response });
          return;
        }
        output = response.output;
        const publish = () =>
          setCurrent({ request, response: { ...response, output } });
        const write = (text: string) => {
          if (active !== revision.current) return;
          output = (output + text).slice(-outputLimit);
          if (preview.current) publish();
        };
        const container = createContainer(host.current);
        const renderer = await renderPreview({
          container,
          client: worker,
          preview: response,
          report,
          write,
        });
        if (active !== revision.current) {
          renderer.dispose();
          return;
        }
        preview.current = renderer;
        publish();
      } catch (error) {
        report(previewProblem(error));
      }
    },
    [clear, stop],
  );

  return { host, current, stop, run };
}

// Keep user-supplied class names, styling and navigation local to the preview.
function createContainer(host: HTMLElement) {
  const root = host.shadowRoot ?? host.attachShadow({ mode: "open" });
  const style = document.createElement("style");
  style.textContent = styles;
  const container = document.createElement("div");
  const suppressLink = (event: Event) => {
    if (event.target instanceof Element && event.target.closest("a"))
      event.preventDefault();
  };
  container.addEventListener("click", suppressLink, true);
  container.addEventListener("auxclick", suppressLink, true);
  container.addEventListener("submit", (event) => event.preventDefault(), true);
  root.replaceChildren(style, container);
  return container;
}
