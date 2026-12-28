import {
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type Ref,
} from "react";
import { shikiToMonaco } from "@shikijs/monaco";
import type { editor } from "monaco-editor-core";
import EditorWorker from "monaco-editor-core/esm/vs/editor/editor.worker.js?worker";
import { highlighter } from "./CodeBlock";
import { entryPath, type Action, type Problem } from "../playground/protocol";

export type EditorHandle = { reveal(problem: Problem): void };
type Props = {
  ref: Ref<EditorHandle>;
  value: string;
  onChange(code: string): void;
  onRun(action: Action): void;
  problems: Problem[];
};

let loading: Promise<typeof import("monaco-editor-core")> | undefined;

function loadEditor() {
  Object.assign(globalThis, {
    MonacoEnvironment: { getWorker: () => new EditorWorker() },
  });
  return (loading ??= import("monaco-editor-core").then((monaco) => {
    monaco.languages.register({ id: "voyd" });
    monaco.languages.setLanguageConfiguration("voyd", {
      comments: { lineComment: "//" },
      brackets: [
        ["(", ")"],
        ["[", "]"],
        ["{", "}"],
      ],
      // Match VS Code when splitting a chain before its first member.
      onEnterRules: [
        {
          beforeText: /^(?!\s*\??\.)(?!.*\/\/).*[^.\s]$/,
          afterText: /^\??\.(?![.\d])/,
          action: { indentAction: monaco.languages.IndentAction.Indent },
        },
      ],
      indentationRules: {
        increaseIndentPattern:
          /(?:[:={]|=>|^\s*(?:pub )?(?:fn|impl|trait|union|match|with|try)\b[^=]*)\s*$/,
        decreaseIndentPattern: /^\s*(?:[}\]]|else:)/,
      },
    });
    shikiToMonaco(highlighter, monaco);
    return monaco;
  }));
}

export default function VoydEditor(props: Props) {
  const container = useRef<HTMLDivElement>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const instance = useRef<editor.IStandaloneCodeEditor | null>(null);
  const [monaco, setMonaco] = useState<typeof import("monaco-editor-core")>();
  const latest = useRef(props);
  latest.current = props;

  useEffect(() => {
    let disposed = false;
    void loadEditor()
      .then((api) => {
        if (!container.current || disposed) return;
        const editor = api.editor.create(container.current, {
          value: latest.current.value,
          ariaLabel: "Voyd source",
          language: "voyd",
          theme: "github-dark",
          automaticLayout: true,
          minimap: { enabled: false },
          padding: { top: 14, bottom: 14 },
          detectIndentation: false,
          tabSize: 2,
          insertSpaces: true,
          fontSize: 14,
          lineHeight: 22,
          scrollBeyondLastLine: false,
          wordWrap: "on",
        });
        editor.onDidChangeModelContent(() =>
          latest.current.onChange(editor.getValue()),
        );
        const shortcut = api.KeyMod.CtrlCmd | api.KeyCode.Enter;
        editor.addCommand(shortcut, () => latest.current.onRun("run"));
        editor.addCommand(shortcut | api.KeyMod.Shift, () =>
          latest.current.onRun("test"),
        );
        instance.current = editor;
        setMonaco(api);
      })
      .catch(() => {
        // The editable textarea also works when this browser cannot load Monaco.
        loading = undefined;
      });
    return () => {
      disposed = true;
      instance.current?.dispose();
      instance.current = null;
    };
  }, []);

  useEffect(() => {
    const model = instance.current?.getModel();
    if (!model || !monaco) return;
    if (model.getValue() !== props.value) model.setValue(props.value);
    const markers = props.problems.flatMap(({ span, message }) => {
      if (span?.file !== entryPath) return [];
      const start = model.getPositionAt(span.start);
      const end = model.getPositionAt(span.end);
      return [
        {
          message,
          severity: monaco.MarkerSeverity.Error,
          startLineNumber: start.lineNumber,
          startColumn: start.column,
          endLineNumber: end.lineNumber,
          endColumn: end.column,
        },
      ];
    });
    monaco.editor.setModelMarkers(model, "voyd", markers);
  }, [monaco, props.value, props.problems]);

  useImperativeHandle(props.ref, () => ({
    reveal({ line, column, span }) {
      if (!line || !column) return;
      if (textarea.current && span) {
        textarea.current.focus();
        textarea.current.setSelectionRange(span.start, span.end);
        return;
      }
      instance.current?.revealLineInCenter(line);
      instance.current?.setPosition({ lineNumber: line, column });
      instance.current?.focus();
    },
  }));

  return (
    <div className="voyd-editor">
      <div ref={container} className="size-full" />
      {!monaco && (
        <textarea
          ref={textarea}
          aria-label="Voyd source"
          spellCheck={false}
          value={props.value}
          onChange={(event) => props.onChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || !(event.ctrlKey || event.metaKey))
              return;
            event.preventDefault();
            props.onRun(event.shiftKey ? "test" : "run");
          }}
        />
      )}
    </div>
  );
}
