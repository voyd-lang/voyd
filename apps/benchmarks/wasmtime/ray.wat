(module
 (import "voyd" "render" (func $render (param i32 i32 i32) (result eqref)))
 (import "voyd" "$byteLen" (func $len (param eqref) (result i32)))
 (import "voyd" "$byte" (func $byte (param eqref i32) (result i32)))
 (global $pixels (mut eqref) (ref.null eq))
 (memory (export "memory") 3)
 (func (export "render") (param i32 i32 i32)
   (global.set $pixels (call $render (local.get 0) (local.get 1) (local.get 2))))
 ;; Outside the timed region, as for the Node host.
 (func (export "copy") (result i32) (local $n i32)
   (local.set $n (call $len (global.get $pixels)))
   (loop $pixels_loop
     (local.set $n (i32.sub (local.get $n) (i32.const 1)))
     (i32.store8 (local.get $n) (call $byte (global.get $pixels) (local.get $n)))
     (br_if $pixels_loop (local.get $n)))
   (call $len (global.get $pixels)))
)
