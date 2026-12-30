# Changes

## Unreleased

- Align multiline pastes with the cursor on blank lines by default. Disable
  this with `voyd.paste.adjustIndentation`.

- Add missing effects to an existing declaration from the underlined call
  or the function name.
- Make a function's inferred effects explicit from the Refactor menu or a
  quick fix on a missing export annotation.
- Analyze open Voyd files and their imports with the redesigned compiler.
- Follow module aliases, union variants and trait operations to their declarations.
- Offer completions while a member expression is unfinished.
- Check rename edits and suggested sibling imports against the project.
- Open bundled library declarations in read-only documents.
- Highlight effect rows, optional access, interpolation and markup in Voyd files
  and Markdown code blocks.
