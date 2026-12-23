;; A panic can originate in a direct entry or a resumed computation.
(module
  (import "voyd" "$panicMessage" (func $message (result eqref)))
  (import "voyd" "$byteLen" (func $len (param eqref) (result i32)))
  (import "voyd" "$byte" (func $byte (param eqref i32) (result i32)))
  (global $text (mut eqref) (ref.null eq))
  (func (export "read") (result i32)
    (global.set $text (call $message))
    (call $len (global.get $text)))
  (func (export "byte") (param i32) (result i32)
    (call $byte (global.get $text) (local.get 0))))
