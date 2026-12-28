import { useEffect } from "react";
import { Link } from "react-router";
import source from "../../examples/wiki/wiki.voyd?raw";
import { useRunner } from "../playground/use-runner";

export function meta() {
  return [
    { title: "VX wiki · Voyd" },
    {
      name: "description",
      content:
        "Edit a collection of in-memory pages with a typed Voyd model and VX controls.",
    },
  ];
}

export default function Wiki() {
  const { current, host, run } = useRunner();
  useEffect(() => {
    void run({ action: "run", source, optimize: false });
  }, [run]);

  return (
    <main className="mx-auto w-full max-w-6xl space-y-8 px-4 py-12">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="text-4xl font-bold">VX wiki</h1>
        <Link to="/playground/?example=wiki" className="underline">
          Open the source in the playground
        </Link>
      </header>
      <p>
        Try editing a page, then choose Cancel to restore it. Saved drafts stay
        in memory until you leave or reload this page.{" "}
        <Link to="/docs/?p=html-and-vx" className="underline">
          How VX handles input
        </Link>
      </p>
      {!current?.response && <p role="status">Compiling the wiki…</p>}
      {current?.response?.kind === "failure" && (
        <p role="alert">{current.response.problems[0]?.message}</p>
      )}
      <div ref={host} style={{ containerType: "inline-size" }} />
    </main>
  );
}
