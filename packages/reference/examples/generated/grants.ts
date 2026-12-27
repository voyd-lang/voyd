// Generated from Voyd declarations. Do not edit.
import { defineCapability, defineOperation, type CapabilityImplementation } from "@voyd-lang/sdk/grants";

export const Database = defineCapability("example.database", {
  ["lookupByKey"]: defineOperation<[key: string], string>({"id":"example.database.by_key","effect":"example.database","mode":"tail","params":[{"kind":"string"}],"result":{"kind":"string"}}),
  ["lookupById"]: defineOperation<[id: bigint], string>({"id":"example.database.by_id","effect":"example.database","mode":"tail","params":[{"kind":"i64"}],"result":{"kind":"string"}}),
});
export type DatabaseHandlers = CapabilityImplementation<typeof Database.operations>;
