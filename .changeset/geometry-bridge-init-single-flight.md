---
"@ifc-lite/geometry": patch
---

`IfcLiteBridge.init()` (and so `GeometryProcessor.init()` on the WASM path) is now single-flight and dispose-aware: overlapping `init()` calls share one attempt and build one `IfcAPI` handle instead of leaking the first; `dispose()` during an in-flight `init()` makes that `init()` reject instead of resurrecting the bridge; and `init()` after `dispose()` rejects. A failed `init()` stays retryable, and recovery after a WASM trap (#1898) still rebuilds the handle on the next `init()`.
