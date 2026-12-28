import assert from "node:assert/strict";
import { createSdk } from "@voyd-lang/sdk";
import { mountVxProgram } from "@voyd-lang/vx-dom/browser";
import { Window } from "happy-dom";

export async function createWorkload() {
  const program = await createSdk().compile({ source, optimize: true });
  assert(program.success, JSON.stringify(program.diagnostics));
  const win = new Window({ url: "https://vx.test/" });
  const container = win.document.body;
  const managed = (size) =>
    mountVxProgram({ program, container, args: [size] });
  return { program, win, container, managed };
}

// Exercise the same view and update in both modes. The large view moves every
// keyed control and keeps its listener. Compilation is outside all timings.
const source = `
use std::task::TaskRuntime
use std::vx::all
use std::vx::app::{ run, Ui }

pub fn update(count: i32, message: i32) -> i32 = -count

pub fn view(count: i32) -> Html<i32>
  let size = if count < 0 then: -count else: count
  var rows = Array<Html<i32>>()
  for index in 0..<size:
    let i = if count < 0 then: size - 1 - index else: index
    rows.push(<button key={"\${i}"} on_click={i}>Row {i}</button>)
  <div>{fragment(rows)}</div>

pub fn main(count: i32): (Ui, TaskRuntime) -> void
  run(init: () => count, update: update, view: view)
`;
