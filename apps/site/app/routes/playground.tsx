import { useRef, useState } from "react";
import { Link } from "react-router";
import { usePageQuery } from "../use-page-query";
import first from "../../../../packages/reference/examples/first.voyd?raw";
import counter from "../../../../packages/reference/examples/counter.voyd?raw";
import picker from "../../../../packages/reference/examples/picker.voyd?raw";
import notes from "../../../../packages/reference/examples/notes.voyd?raw";
import editors from "../../../../packages/reference/examples/editors.voyd?raw";
import canvas from "../../../../packages/reference/examples/canvas.voyd?raw";
import values from "../../../../packages/reference/examples/values.voyd?raw";
import clock from "../../examples/clock.voyd?raw";
import labels from "../../examples/labels.voyd?raw";
import wiki from "../../examples/wiki/wiki.voyd?raw";
import VoydEditor, { type EditorHandle } from "../components/VoydEditor";
import type { Action, Problem, Response } from "../playground/protocol";
import { useRunner } from "../playground/use-runner";
import "./playground.css";

export function meta() {
  return [
    { title: "Voyd playground" },
    {
      name: "description",
      content:
        "Compile, run and test Voyd examples and typed VX views in your browser.",
    },
  ];
}

const examples = [
  { id: "counter", title: "VX counter", code: counter },
  { id: "first", title: "First function", code: first },
  { id: "values", title: "Values", code: values },
  { id: "clock", title: "Clock handler", code: clock },
  { id: "labels", title: "Labels and output", code: labels },
  { id: "picker", title: "VX note picker", code: picker },
  { id: "notes", title: "VX debounced search", code: notes },
  { id: "editors", title: "VX keyed editors", code: editors },
  { id: "canvas", title: "VX drawing pad", code: canvas },
  { id: "wiki", title: "VX wiki", code: wiki },
].map((example) => ({
  ...example,
  code: example.code.replace(/^ *\/\/ #(?:end)?region.*\n/gm, ""),
}));

export default function Playground() {
  const [query, setQuery] = usePageQuery();
  const example =
    examples.find((item) => item.id === query?.get("example")) ?? examples[0];
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [optimize, setOptimize] = useState(false);
  const editor = useRef<EditorHandle>(null);
  const { current, host, run, stop } = useRunner();
  const source = drafts[example.id] ?? example.code;
  const busy = Boolean(current && !current.response);
  const changed = Boolean(
    current &&
    (source !== current.request.source ||
      optimize !== current.request.optimize),
  );
  const response = current?.response;
  const problems =
    response?.kind === "failure"
      ? response.problems
      : response?.kind === "tests"
        ? response.cases.flatMap((item) => item.failure ?? [])
        : [];
  const onRun = (action: Action) => {
    if (!busy) void run({ action, source, optimize });
  };

  return (
    <main className="playground">
      <header className="playground-heading">
        <h1>Playground</h1>
        <Link to="/docs/?p=language" className="underline">
          Language guide
        </Link>
      </header>
      <div className="playground-tools">
        <select
          aria-label="Example"
          value={example.id}
          onChange={(event) => {
            stop();
            setQuery({ example: event.target.value }, { replace: true });
          }}
        >
          {examples.map(({ id, title }) => (
            <option key={id} value={id}>
              {title}
            </option>
          ))}
        </select>
        <button
          type="button"
          disabled={source === example.code}
          onClick={() => {
            stop();
            setDrafts({ ...drafts, [example.id]: example.code });
          }}
        >
          Restore example
        </button>
        <label className="playground-switch">
          <input
            type="checkbox"
            checked={optimize}
            onChange={(event) => setOptimize(event.target.checked)}
          />
          Optimize
        </label>
        <button
          type="button"
          onClick={() => onRun("test")}
          disabled={busy}
          title="Ctrl or ⌘ + Shift + Enter"
        >
          Run tests
        </button>
        {busy ? (
          <button type="button" className="playground-run" onClick={stop}>
            Stop
          </button>
        ) : (
          <button
            type="button"
            className="playground-run"
            onClick={() => onRun("run")}
            title="Ctrl or ⌘ + Enter"
          >
            ▶ Run
          </button>
        )}
      </div>
      <div className="playground-panes">
        <VoydEditor
          key={example.id}
          ref={editor}
          value={source}
          onChange={(code) =>
            setDrafts((current) => ({ ...current, [example.id]: code }))
          }
          onRun={onRun}
          problems={changed ? [] : problems}
        />
        <section className="playground-output" aria-label="Program output">
          <header className="playground-status" role="status">
            <span>{status(current?.request.action, response)}</span>
            {changed && <span>Source or options changed</span>}
            {response?.kind === "view" && (
              <button
                type="button"
                onClick={stop}
                className="text-sm underline"
              >
                Stop preview
              </button>
            )}
          </header>
          {!current && (
            <p className="playground-note">
              Choose <strong>Run</strong> or press <kbd>Ctrl / ⌘</kbd> +{" "}
              <kbd>Enter</kbd> to execute the program. Use{" "}
              <strong>Run tests</strong> for named test blocks.
            </p>
          )}
          <div
            ref={host}
            className="playground-view"
            hidden={response?.kind !== "view"}
          />
          {response && (
            <Output
              response={response}
              onReveal={
                changed
                  ? undefined
                  : (problem) => editor.current?.reveal(problem)
              }
            />
          )}
        </section>
      </div>
      <footer className="playground-note">
        The playground allows text output. Run HTTP servers{" "}
        <Link to="/docs/?p=web-routes" className="underline">
          locally
        </Link>
        . Export <code>main()</code> for a return value or <code>init()</code>,{" "}
        <code>update()</code> and <code>view()</code> for an interactive{" "}
        <Link to="/docs/?p=html-and-vx" className="underline">
          VX view
        </Link>
        . Edits last until you reload or leave the playground.
      </footer>
    </main>
  );
}

function status(action?: Action, response?: Response) {
  if (!action) return "Output";
  if (!response)
    return action === "test" ? "Running tests…" : "Compiling and running…";
  if (response.kind === "failure") return "Error";
  if (response.kind === "view") return "Live preview";
  if (response.kind === "tests") {
    const passed = response.cases.filter((item) => !item.failure).length;
    return response.cases.length
      ? passed + " of " + response.cases.length + " tests passed"
      : "No tests found";
  }
  return "Result";
}

function Output({
  response,
  onReveal,
}: {
  response: Response;
  onReveal?: (problem: Problem) => void;
}) {
  if (response.kind === "view" && !response.output) return null;
  const problem = (issue: Problem) => {
    const location = issue.line
      ? "Line " + issue.line + ", column " + issue.column
      : issue.span?.file;
    return (
      <div className="playground-problem">
        {location &&
          (issue.line && onReveal ? (
            <button type="button" onClick={() => onReveal(issue)}>
              {location}
            </button>
          ) : (
            <strong>{location}</strong>
          ))}
        <pre>{issue.message}</pre>
      </div>
    );
  };
  return (
    <div className="playground-result">
      {response.output && <pre>{response.output}</pre>}
      {response.kind === "value" &&
        (response.value != null || !response.output) && (
          <pre>{formatValue(response.value)}</pre>
        )}
      {response.kind === "failure" &&
        response.problems.map((item, i) => <div key={i}>{problem(item)}</div>)}
      {response.kind === "tests" && (
        <ul className="space-y-4">
          {response.cases.map(({ title, failure }, i) => (
            <li key={i}>
              <strong>
                {failure ? "✕ " : "✓ "}
                {title}
              </strong>
              {failure && problem(failure)}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function formatValue(value: unknown) {
  if (value == null) return "void";
  if (typeof value !== "object") return String(value);
  return JSON.stringify(
    value,
    (_, item) => (typeof item === "bigint" ? String(item) : item),
    2,
  );
}
