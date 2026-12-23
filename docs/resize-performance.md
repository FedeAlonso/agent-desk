# Conversation rendering during resize

Long working sessions used to rebuild their entire conversation on every message update, including hidden thought and command output bodies. This could block renderer painting while resizing the window.

The renderer now retains unchanged message nodes and group headings, renders activity bodies on first expansion, and uses a binary search for the visible date/scroll anchor. Changed messages still update normally, with expanded activities and scroll position retained.

## Reproducing the check

```sh
npm run check
npm test
OPENCODE_DESK_TEST_RESIZE_ONLY=1 node test/desktop.mjs
node test/desktop.mjs
```

The focused check launches an isolated Electron app with 850 synthetic messages and a local mock provider. It measures three updates to the final message, then alternates the viewport between 1100×720 and 1460×1000 during 12 updates. It also checks node reuse, lazy expansion, text selection, scroll anchors, following the bottom, reordering and session isolation. No real session content is used.

Example macOS results on the same machine (timings vary):

| Measurement | Before | After |
| --- | --- | --- |
| Final-message update, three samples | 507–546 ms | 54–85 ms |
| Largest animation-frame gap during resize | 549 ms | 146 ms |
| Renderer task time during resize burst | 9.32 s | 2.50 s |

This reduces streaming-induced stalls; initial loading and width-dependent layout still scale with conversation size. It does not virtualize history or establish GPU/monitor-specific behaviour.

![Resized conversation containing 850 synthetic messages](screenshots/resize-large-history.png)
