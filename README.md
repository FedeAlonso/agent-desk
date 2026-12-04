<h1><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/orbit-dark.svg"><img src="docs/assets/orbit-light.svg" alt="Orbit mascot" width="48" height="48"></picture> Agent Desk</h1>

An open-source desktop workspace for managing AI agents and persistent sessions.

**Early preview · v0.1.1.** Currently integrates OpenCode; tested with OpenCode 2.3.0 on macOS Apple Silicon.

## Features

Expand a feature to see its description and screenshot. Screenshots use an isolated demo workspace with sample conversations, paths, providers, and integration states.

<details>
<summary>Markdown-defined agents</summary>

Create an agent in the app, import a `.md` file, or link a context folder and choose its main instructions file.

![Agent editor showing Markdown instructions, a context folder, the main instructions file selector, and an optional repository](docs/screenshots/markdown-agents.png)

</details>

<details>
<summary>Flexible project context</summary>

Work across multiple local repositories, attach extra Markdown context to a session, and drag files into the message box to insert their original paths. Repositories are optional.

![New session dialog with agent import options and an additional requirements.md context file](docs/screenshots/new-session.png)

</details>

<details>
<summary>Persistent sessions</summary>

Name conversations and return to their saved history, agent instructions, context, and model settings after reopening the app. Each session also remembers its reading position and expanded activity blocks.

![Named conversation with its saved agent instructions, model, working directory, repository, and extra context in the right sidebar](docs/screenshots/workspace-light.png)

</details>

<details>
<summary>Share between sessions</summary>

Send a complete message or selected text to another session with an optional instruction and a link back to the source. Busy destinations receive it in their queue.

![Send to session dialog showing the recipient, shared answer, and optional follow-up instruction](docs/screenshots/session-sharing.png)

</details>

<details>
<summary>Discussion rooms</summary>

Bring sessions together with colored participants and editable nicks. Ask everyone in parallel or use @ mentions, research current evidence with tools and participant-specific approvals, then review and share selected discussion context with the original sessions—or refresh the room from their latest conversations. [Room guide](docs/discussion-rooms.md).

![Discussion room with participant colors and nick-based responses](docs/screenshots/discussion-room.png)

</details>

<details>
<summary>Independent forks</summary>

Copy a session's history into a named fork and continue each conversation separately.

![Fork session dialog with the original session name followed by fork](docs/screenshots/session-fork.png)

</details>

<details>
<summary>Model and mode controls</summary>

Choose from configured providers and models, switch between Build and Plan, select model variants, run harness commands, and compact long conversations.

![Agent options with Plan mode, a configured demo model, a thorough variant, and commands and compaction controls](docs/screenshots/model-controls.png)

</details>

<details>
<summary>Configuration overrides</summary>

Select a global OpenCode configuration, then override it for individual agents or sessions.

![Session configuration dialog selecting a team configuration file and showing configuration inheritance priority](docs/screenshots/configuration-overrides.png)

</details>

<details>
<summary>MCP and plugin visibility</summary>

Inspect the effective integrations for a session, their configuration source, and available live status.

![Integrations dialog with sample connected and disabled MCP servers and active and configured plugins](docs/screenshots/integrations.png)

</details>

<details>
<summary>Approval controls</summary>

Allow an action once, approve matching actions, reject it, or enable session-level auto-approval. Respond to agent questions in the conversation.

![Conversation with an approval request and Allow once, Allow matching actions, and Reject buttons](docs/screenshots/approval-controls.png)

</details>

<details>
<summary>Follow-ups while working</summary>

Queue messages without waiting for the agent to finish. Press **Esc twice** to interrupt the current turn and use queued messages with OpenCode 2.

![Working session with a running command, two queued messages, a draft follow-up, and Stop and Queue buttons](docs/screenshots/queued-messages.png)

</details>

<details>
<summary>Readable conversations</summary>

Render Markdown, code blocks, tables, web links, and local file links. Separate Thoughts and Commands show previews and elapsed times, with message timestamps and a scrolling date indicator.

![Conversation showing a formatted Markdown table, an HTML code block, links, and timed Thought and Command previews](docs/screenshots/conversation-markdown.png)

</details>

<details>
<summary>Session organization</summary>

Search, rename, archive, and delete sessions; edit or delete agents. Sort either sidebar list by creation date or reorder it with drag and drop.

![Manually ordered session list with creation date controls, search, archive filtering, and the Fork and Delete context menu](docs/screenshots/session-organization.png)

</details>

<details>
<summary>A workspace that fits</summary>

Light and dark themes, green/blue/pink palettes, collapsible session context and agent options, automatic copy on selection, and a keep-awake toggle.

![Dark workspace with a pastel blue palette, the three-color palette picker, collapsed session context and agent options, and the keep-awake footer control](docs/screenshots/workspace-appearance.png)

</details>

## Install and run

Requires Git, Node.js **22.12+**, and [OpenCode](https://opencode.ai/docs/) configured with your provider.

```sh
git clone https://github.com/FedeAlonso/agent-desk.git
cd agent-desk
npm ci
npm start
```

Click **New session** to create or import an agent. Repository selection is optional.

Preview installers are available in [Releases](https://github.com/FedeAlonso/agent-desk/releases). Start with macOS Apple Silicon; the other platform builds are experimental. See the [setup guide](docs/guide.md#getting-started) or [build your own installer](docs/guide.md#installers).

## Documentation

- [User guide](docs/guide.md) — sessions, context, configuration, approvals, and troubleshooting.

## Contributing

Fixes, documentation, and UI improvements are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) for setup, checks, and pull requests. Discuss larger changes in an issue first.

## Issues and feedback

[Open an issue](https://github.com/FedeAlonso/agent-desk/issues) with your OS, Agent Desk/OpenCode versions, reproduction steps, and expected behavior. Remove credentials and personal conversation content from logs or screenshots.

## FAQ

**Which harnesses work?** OpenCode is the only integrated harness today; other harnesses are not supported yet.

**Does it include model access?** No. Use your own configured provider and credentials; provider charges may apply.

**Are sessions saved?** Yes, locally. History survives closing the app; running operations are interrupted. See [storage and backups](docs/guide.md#persistence).

**Does it work on Windows and Linux?** Packaging targets exist, but native execution is not yet validated. macOS Apple Silicon is the tested platform.

**Who is Orbit?** Orbit is Agent Desk’s pixel-art robot mascot—the little character in the app and at the top of this README.

**Is this design yours?** A collaboration between a human and AI, with a surprising number of discussions about button placement. Orbit declined to comment.

**Did you use AI?** Yes. Agent Desk has been almost fully vibe-coded. A human supplies the ideas and strong opinions; AI does most of the typing. The tests still have to pass.

## License

[MIT](LICENSE).
