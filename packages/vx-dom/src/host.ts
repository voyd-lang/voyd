/** The managed VX host protocol. A host exchanges values with Voyd and
 * owns its own rendering, input collection and task scheduling barriers. */
import type { UiHandlers } from "./browser.generated.js";

export { Ui, type UiHandlers } from "./browser.generated.js";
export type Frame = Parameters<UiHandlers["present"]>[0];
export type Source = Frame["sources"][number];
export type Delivery = Awaited<ReturnType<UiHandlers["receive"]>>;
export type Control = Extract<Delivery["event"], { $variant: "Control" }>;
export type Snapshot = Control["data"];
