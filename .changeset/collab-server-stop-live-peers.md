---
'@ifc-lite/collab-server': patch
---

Fix `stop()` never resolving while a peer is connected. The `noServer` WebSocketServer's `close()` callback waits for every client to leave, and it was awaited before rooms were unloaded, which is the only thing that closes peer sockets. Shutdown now refuses new connections first, unloads rooms (final compaction, peers closed), then drains remaining sockets within a bounded grace period. `stop()` is idempotent, and the entrypoint's access-control flush now runs on SIGTERM with peers attached.
