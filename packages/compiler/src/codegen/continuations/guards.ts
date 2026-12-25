import { Frame } from "./frames.js";

export const Scope = { Sync: 1, Update: 2, Edit: 4 } as const;

/** A guarded transfer links its cleanup to the enclosing computation but
 * masks the caller's handlers. Nested calls retain every scope restriction. */
export function guards() {
  return `
    (func $guard (param $code i32) (param $pc i32) (param $env eqref) (param $scopeBit i32) (result eqref)
      (struct.new $Frame (global.get $active) (local.get $code) (local.get $pc)
        (local.get $env) (ref.null eq) (i32.or (call $scope (global.get $active)) (local.get $scopeBit))))
    (func $sync (param $id i32) (param $args eqref) (result eqref)
      (return_call $call (local.get $id) (local.get $args)
        (call $guard (i32.const ${Frame.Sync}) (i32.const 0) (ref.null eq) (i32.const ${Scope.Sync}))))
    (func $guardedUpdate (param $s i32) (param $r eqref) (param $fn eqref) (param $place eqref) (result eqref)
      (return_call $invoke (local.get $fn) (array.new_fixed $Vec 1 (local.get $place))
        (call $guard (i32.const ${Frame.Update}) (local.get $s) (local.get $r) (i32.const ${Scope.Update}))))
    (func $guardedEdit (param $fn eqref) (param $args eqref) (result eqref)
      (return_call $invoke (local.get $fn) (local.get $args)
        (call $guard (i32.const ${Frame.Sync}) (i32.const 0) (ref.null eq) (i32.const ${Scope.Edit}))))
    (func $guardedInitializer (param $id i32) (param $args eqref) (result eqref)
      (return_call $call (local.get $id) (local.get $args)
        (call $guard (i32.const ${Frame.Constant}) (local.get $id) (ref.null eq) (i32.const ${Scope.Sync}))))
  `;
}
