# Voyd for VS Code

Use VS Code [1.88](https://code.visualstudio.com/updates/v1_88#_electron-28-update)
or newer for WebAssembly GC support. Open a `.voyd` file in a trusted workspace
to start the bundled language server. The extension includes the Voyd analyzer
and standard library sources.
Editing a file does not build or run your program. In Restricted Mode you
get syntax highlighting and indentation. The language server waits for
workspace trust before reading project dependencies.

```voyd
trait Clock
  fn now(self) -> i64

fn tick(): (Clock) -> i64
  Clock::now()
```

- Hover over `now` to read the operation signature. Use **Go to Definition**
  on `Clock` and `now` to navigate to the trait and operation separately.
- Delete `now()` and request a completion after `Clock::`. Type a period after
  a local variable to see visible fields and methods.
- Type `IoE` in a return type and select `IoError` to add
  `use std::io::IoError`. For a missing name, **Quick Fix…** also offers
  imports from bundled libraries and sibling modules.
- Remove `: (Clock)` from `tick`. With the cursor in the function, choose
  **Refactor… → Make inferred effects explicit** to put it back. The same
  action is a quick fix for an exported function missing its effect row.
- Change the row to `: ()`. On the underlined call or the function name,
  choose **Quick Fix… → Add missing effects to declaration** to extend the
  row with all missing effects.
- Use **Find All References** or **Rename Symbol** on a source identifier.
  Rename checks the edited project and preserves imported aliases.
  Bundled library sources open read-only.
- Use **Go to Symbol in Editor** to browse declarations, variants, fields,
  methods and native tests.

Syntax highlighting also works in Markdown fences marked `voyd`. The editor
uses two spaces per indentation level.

## Pasting code

Place the cursor on a blank line at the desired indentation and paste a block.
You can start copying at the first visible character. Within one VS Code window,
Voyd remembers the omitted spaces and shifts the rest of the block with it.
For text copied elsewhere, include the leading spaces on the first line.
Voyd leaves ambiguous indentation, tabs, inline pastes and multiple cursors
to the editor.

Use **Paste As** to choose plain text for one paste. To turn this off, set
`voyd.paste.adjustIndentation` to `false`. This feature uses VS Code's paste
provider API and requires `editor.pasteAs.enabled`.

## When the CLI and editor disagree

The extension ships its own analyzer. Updating the global CLI leaves the
installed extension unchanged. For example, version 0.3.0 can report that
`links` and `site` are immutable in a valid `vx-static` starter.

Check the installed Voyd Language version in **Extensions**. Update it to
match your CLI, then run **Developer: Reload Window**. For a local checkout,
use the steps below to install the analyzer from the same revision.

## Build from source

From the repository root, run `npm ci` and
`npm run package --workspace voyd-vscode`. In VS Code choose **Extensions:
Install from VSIX** and select `apps/vscode/dist/voyd-vscode.vsix`.
