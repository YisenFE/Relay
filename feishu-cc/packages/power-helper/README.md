# power-helper

A small Swift program that tells the bridge about the Mac's power events: going to sleep, waking fully, and dark wakes
(the brief wakes macOS makes while the lid stays closed). The bridge uses them to reconnect to Feishu right after a
wake and to catch up on messages that arrived while the Mac slept.

It is not written yet: M10's first part does without it (docs/spec.md §13.6). It is not an npm workspace: it builds with the Swift toolchain, not
with Node.
