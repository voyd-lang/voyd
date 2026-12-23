/** A first-class call takes a boxed argument vector and a return destination.
 * Direct calls keep their declared Wasm parameter types. */
export function transfer(count: number) {
  return `
    (type $Apply (func (param eqref eqref) (result eqref)))
    (table $targets ${count + 1} funcref)
    (func $call (param $id i32) (param $args eqref) (param $k eqref) (result eqref)
      (global.set $active (local.get $k))
      (return_call_indirect $targets (type $Apply)
        (local.get $args) (local.get $k) (local.get $id)))
    (func $apply (param $id i32) (param $args eqref) (result eqref)
      (return_call $call (local.get $id) (local.get $args) (ref.null eq)))

    (func $invoke (param $fn eqref) (param $a eqref) (param $k eqref) (result eqref)
      (return_call $call (call $target (local.get $fn))
        (call $join (call $captures (local.get $fn)) (local.get $a) (i32.const 0)) (local.get $k)))
    (func $control.invoke (param $s i32) (param $a eqref) (param $k eqref) (result eqref)
      (local $fn eqref)
      (local.set $fn (call $at (local.get $a) (i32.const 0)))
      (return_call $call (call $target (local.get $fn))
        (call $join (call $captures (local.get $fn)) (local.get $a) (i32.const 1)) (local.get $k)))
    (func $control.dispatch (param $s i32) (param $a eqref) (param $k eqref) (result eqref)
      (return_call $call (call $resolve (local.get $s) (local.get $a)) (local.get $a) (local.get $k)))
  `;
}
