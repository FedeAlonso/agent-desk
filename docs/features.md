# Feature tour

[← Back to the README](../README.md)

Expand a feature to see its description and screenshot. Screenshots use an isolated demo workspace with sample conversations, paths, providers, and integration states.

<details>
<summary>Markdown-defined agents</summary>

Create an agent in the app, import a `.md` file, or link a context folder and choose its main instructions file.

![Agent editor showing Markdown instructions, a context folder, the main instructions file selector, and an optional repository](screenshots/markdown-agents.png)

</details>

<details>
<summary>Flexible project context</summary>

Work across multiple local repositories, attach extra Markdown context to a session, and drag files into the message box to insert their original paths. Repositories are optional.

![New session dialog with agent import options and an additional requirements.md context file](screenshots/new-session.png)

</details>

<details>
<summary>Persistent sessions</summary>

Name conversations and return to their saved history, agent instructions, context, and model settings after reopening the app. Each session also remembers its reading position and expanded activity blocks.

![Named conversation with its saved agent instructions, model, working directory, repository, and extra context in the right sidebar](screenshots/workspace-light.png)

</details>

<details>
<summary>Share between sessions</summary>

Send a complete message or selected text to another session with an optional instruction and a link back to the source. Busy destinations receive it in their queue.

![Send to session dialog showing the recipient, shared answer, and optional follow-up instruction](screenshots/session-sharing.png)

</details>

<details>
<summary>Independent forks</summary>

Copy a session's history into a named fork and continue each conversation separately.

![Fork session dialog with the original session name followed by fork](screenshots/session-fork.png)

</details>

<details>
<summary>Model and mode controls</summary>

Choose from configured providers and models, switch between Build and Plan, select model variants, run harness commands, and compact long conversations.

![Agent options with Plan mode, a configured demo model, a thorough variant, and commands and compaction controls](screenshots/model-controls.png)

</details>

<details>
<summary>Configuration overrides</summary>

Select a global OpenCode configuration, then override it for individual agents or sessions.

![Session configuration dialog selecting a team configuration file and showing configuration inheritance priority](screenshots/configuration-overrides.png)

</details>

<details>
<summary>MCP and plugin visibility</summary>

Inspect the effective integrations for a session, their configuration source, and available live status.

![Integrations dialog with sample connected and disabled MCP servers and active and configured plugins](screenshots/integrations.png)

</details>

<details>
<summary>Approval controls</summary>

Allow an action once, approve matching actions, reject it, or enable session-level auto-approval. Respond to agent questions in the conversation.

![Conversation with an approval request and Allow once, Allow matching actions, and Reject buttons](screenshots/approval-controls.png)

</details>

<details>
<summary>Follow-ups while working</summary>

Queue messages without waiting for the agent to finish. Press **Esc twice** to interrupt the current turn and use queued messages with OpenCode 2.

![Working session with a running command, two queued messages, a draft follow-up, and Stop and Queue buttons](screenshots/queued-messages.png)

</details>

<details>
<summary>Readable conversations</summary>

Render Markdown, code blocks, tables, web links, and local file links. Separate Thoughts and Commands show previews and elapsed times, with message timestamps and a scrolling date indicator.

![Conversation showing a formatted Markdown table, an HTML code block, links, and timed Thought and Command previews](screenshots/conversation-markdown.png)

</details>

<details>
<summary>Session organization</summary>

Search, rename, archive, and delete sessions; edit or delete agents. Sort either sidebar list by creation date or reorder it with drag and drop.

![Manually ordered session list with creation date controls, search, archive filtering, and the Fork and Delete context menu](screenshots/session-organization.png)

</details>

<details>
<summary>A workspace that fits</summary>

Light and dark themes, green/blue/pink palettes, collapsible session context and agent options, automatic copy on selection, and a keep-awake toggle.

![Dark workspace with a pastel blue palette, the three-color palette picker, collapsed session context and agent options, and the keep-awake footer control](screenshots/workspace-appearance.png)

</details>
