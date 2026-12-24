import binaryen from "binaryen";

// The GC argument pack uses reference types. Checked i32 arithmetic can
// optimize to sign extension, and calls in final position use return_call.
export const VOYD_BINARYEN_FEATURES =
  binaryen.Features.GC |
  binaryen.Features.BulkMemory |
  binaryen.Features.BulkMemoryOpt |
  binaryen.Features.ReferenceTypes |
  binaryen.Features.Multivalue |
  binaryen.Features.TailCall |
  binaryen.Features.SignExt;
