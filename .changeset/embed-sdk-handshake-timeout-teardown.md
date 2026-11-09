---
"@ifc-lite/embed-sdk": patch
---

`IFCLiteEmbed.create()` now destroys the instance it built when the handshake fails (including timeout): the iframe is removed, the window `message` listener is detached, and a READY arriving late no longer posts the configured token into the abandoned iframe. Host retries no longer stack iframes in the container.
