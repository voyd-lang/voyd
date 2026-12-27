;; The native binding passes i32 values to Python. The guest's own value
;; accessors handle all boxing. Install them after linking the guest, before
;; calling an entry, so neither side needs the other's concrete GC types.
(module
  (type $at (func (param eqref i32) (result eqref)))
  (type $unbox (func (param eqref) (result i32)))
  (type $box (func (param i32) (result eqref)))
  (import "host" "math" (func $math (param i32 i32) (result i32)))
  (table (export "accessors") 3 funcref)
  (func (export "external") (param $site i32) (param $args eqref) (result eqref)
    (call_indirect (type $box)
      (call $math (local.get $site)
        (call_indirect (type $unbox)
          (call_indirect (type $at) (local.get $args) (i32.const 0) (i32.const 0))
          (i32.const 1)))
      (i32.const 2))))
