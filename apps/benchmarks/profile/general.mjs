// Isolated control. Keep the same optimized code, listener and response
// policy while routing an eligible GET through a full request task.
import { Router } from "../../../packages/sdk/dist/web/router.js";
Router.prototype.tryRespondSync = () => undefined;
