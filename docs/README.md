# Voyd documentation

Start with the [language reference](../packages/reference/docs/language.md), [quick reference](agent-voyd-quick-reference.md), [SDK guide](../packages/reference/docs/sdk.md) or [Reading Room](../examples/reading-room/README.md).

| Topic | Guides |
| --- | --- |
| Editor and playground | [Language server and VS Code](editor.md), [site](../apps/site/README.md) |
| Standard library and applications | [Library](../packages/std/README.md), [scope](architecture/decisions/std-scope.md), [designing public effects](../packages/std/README.md#designing-public-effects), [web](../packages/web/README.md), [VX](../packages/vx/README.md), [DOM adapter](../packages/vx-dom/README.md), [Static blog](../packages/reference/docs/language.md#build-a-static-blog), [Markdown](../packages/markdown/README.md) |
| Persistence and identity | [Storage and authentication](architecture/storage-and-auth.md), [auth API](../packages/auth/API.md), [LMDB](../packages/storage-lmdb/README.md) |
| Package boundaries | [SDK](../packages/sdk/README.md), [data and codecs](architecture/data-interop.md), [package adapters](architecture/external-package-adapters.md) |
| Implementation | [Self-hosted compiler](../packages/compiler/IMPLEMENTATION.md), [compiler interface](../packages/compiler/README.md), [typed backend boundary](architecture/codegen-semantics-boundary.md), [host ABI](architecture/wasm-abi.md), [storage and measurements](architecture/runtime-values.md) |
| Hosts and execution | [CLI and grants](../apps/cli/README.md), [JavaScript](../packages/js-host/README.md), [native Wasmtime](../native/README.md), [grants and isolation](../packages/sdk/README.md#host-grants-and-isolation) |
| Engineering | [Decisions](architecture/decisions/README.md), [benchmarks](../apps/benchmarks/README.md), [recorded results](../apps/benchmarks/results/README.md) |
| Proposals | [Restore VX as an Elm-inspired application framework](proposals/restore-vx.md) |
| Verification | [Tests](testing/README.md), [reference coverage](testing/language-coverage.md), [release checks](release/publishing.md) |
