# Discussion rooms

Discussion rooms bring 2–8 existing sessions into a shared conversation. Each participant uses a private native fork of its source history and keeps its model and variant. The originals continue independently. Finish or stop a source session’s active turn before adding it.

## Start a room

1. Click **＋** beside **Discussion rooms** in the sidebar.
2. Name the room, select sessions and edit their nicks. Defaults include `alice`, `bob`, and `charlie`. Nicks are unique, start with a letter, and contain up to 32 letters, numbers or hyphens; `all` is reserved.
3. Click **Create room**. Participants appear as **nick - original session name**, each with a distinct color. The adjacent arrow opens the original session.

![Create a room with editable participant nicks](screenshots/discussion-create-room.png)

## Ask and discuss

Choose **Everyone** to hear one response from each participant, in the order shown. Later speakers see the earlier responses in that round. Follow up to compare their views, request a synthesis, or ask for another round. Participants do not start autonomous conversations or endless debates.

Type `@` to list participants. Filter by typing the nick; choose with the mouse, arrow keys and Enter/Tab. Escape dismisses the suggestions. `@alice` addresses only Alice; multiple mentions address those participants; `@all` addresses everyone. Unknown mentions produce an error instead of silently asking everyone. You can also choose one participant from the **Ask** dropdown.

![Participant suggestions while typing a mention](screenshots/discussion-mentions.png)

Each participant has its original native session history plus the recent shared discussion. Discussion replies use a one-step, text-only agent with all tool actions denied, rather than the original session’s execution permissions. God mode is not inherited. OpenCode 2.3 can still advertise the `skill` schema; loading a skill is explicitly denied and tested, as are the other actions. Participants can offer opinions from their context but cannot inspect new files or make changes from the room. Each reply consumes model tokens. These restrictions use OpenCode’s [agent steps and permissions](https://opencode.ai/docs/agents).

Use **Stop round**, or press Escape twice, to interrupt the current response and skip participants who have not started. A failed participant shows an error; the remaining participants still get their turns. Already written responses remain available. Running rounds continue when you switch views. Closing Agent Desk interrupts them; reopening preserves the history and shows the round as stopped.

![A shared discussion with participant colors and separate original sessions](screenshots/discussion-room.png)

<details>
<summary>Light theme</summary>

![Discussion room in the light theme](screenshots/discussion-room-light.png)

</details>

## Exchange context explicitly

**Send to original…** sends the discussion as a new message to a participant’s source session. Select message checkboxes first to share only those messages, or edit the preview to share an excerpt. Choose the destination, review the content and confirm. The original agent then runs with its usual settings; if busy, the message joins its existing queue. The shared message identifies the room, includes a link back, and distinguishes discussion proposals from confirmed decisions. Canceling the preview sends nothing.

![Preview selected discussion content before sending it to the original session](screenshots/discussion-send-context.png)

**Refresh context…** previews a recent snapshot of a participant’s original conversation. Edit it if needed and confirm to add it as a clearly labeled context message in the room. All participants can use it in later responses. Importing does not itself run a model. An answer already in progress keeps its prompt; subsequent answers use the added context. A snapshot can include text written so far in an active original session, but excludes queued messages, tool output and reasoning.

![Review updated original-session context before importing it into the room](screenshots/discussion-refresh-context.png)

Sync appends information; it never replaces or merges native histories. The room retains its original fork and incorporates refreshed text as additional context. This is not a live mirror: later changes remain separate until another explicit import or export. Participant links show the last import time in their tooltip.

## Storage and limits

Rooms, public messages, participant nicks, colors, sync times and private fork IDs are stored in the existing local `workspace.json`. Private participant sessions are not shown in the ordinary session list. Their full native histories remain in OpenCode’s storage. Room questions are limited to 12,000 characters; a shared excerpt can contain up to 90,000 characters. Each reply receives up to the most recent 60,000 characters of new room text since that participant’s previous turn, with an explicit omission marker when older text does not fit. Earlier shared turns remain in its native history, subject to OpenCode’s own compaction. Imports use the same recent-text limit. All saved room messages remain visible even if omitted from a particular prompt.

Deleting a room requires confirmation and deletes its private participant conversations. Original sessions and repository files remain. If an original session is deleted, its room participant can still discuss from the saved fork, but importing from or exporting to the missing original produces an error.

## Verify

`npm test` covers routing, nick validation, context selection, bounded rounds, failure isolation, stop behavior, persistence and recovery. The focused desktop check uses real OpenCode, a local mock model and isolated app data:

```sh
OPENCODE_DESK_TEST_ROOMS_ONLY=1 node test/desktop.mjs
```

The full `node test/desktop.mjs` suite includes the same room flows alongside existing session features. No paid inference is needed.
