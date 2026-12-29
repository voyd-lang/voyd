import assert from "node:assert/strict";
import { createSdk } from "@voyd-lang/sdk";
import { mountVxProgram } from "@voyd-lang/vx-dom/browser";
import { Window } from "happy-dom";

export async function createWorkload() {
  const program = await compileWorkload({ portable: true });
  const win = new Window({ url: "https://vx.test/" });
  const container = win.document.body;
  const managed = (size) =>
    mountVxProgram({ program, container, args: [size] });
  return { program, win, container, managed };
}

export function distribution(samples) {
  samples.sort((a, b) => a - b);
  const percentile = (p) =>
    Number(samples[Math.ceil(samples.length * p) - 1].toFixed(2));
  return { p50: percentile(0.5), p95: percentile(0.95) };
}

// The portable adapter calls a data-only export. Generate the same rows
// for the managed program, where the handlers stay inside the instance.
export async function compileWorkload({ portable }) {
  const rows = (dataOnly) => {
    const tree = dataOnly ? "portable::Html<i32>" : "Html";
    const button = dataOnly
      ? 'portable::on<i32>(<button key={"${i}"}>Row {i}</button>, event: "click", message: i)'
      : '<button key={"${i}"} on_click={() => messages::post<i32>(i)}>Row {i}</button>';
    return `
${dataOnly ? "pub fn view" : "fn controls"}(count: i32) -> ${tree}
  let size = if count < 0 then: -count else: count
  var rows = Array<${tree}>()
  for index in 0..<size:
    let i = if count < 0 then: size - 1 - index else: index
    rows.push(${button})
  ${dataOnly ? "portable::node<i32>(<div />, [portable::Html::Fragment<i32> { children: rows }])" : "<div>{rows}</div>"}
`;
  };
  const source = `
use std::vx::all

${portable ? "pub " : ""}fn update(count: i32, message: i32) -> i32 = -count
${portable ? rows(true) : ""}
${rows(false)}
pub fn main(count: i32): (Ui, TaskRuntime) -> void
  run(init: () => count, update: update, view: controls)
`;
  const program = await createSdk().compile({ source, optimize: true });
  assert(program.success, JSON.stringify(program.diagnostics));
  return program;
}
