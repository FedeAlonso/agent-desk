# Agent Desk

An open-source desktop workspace for managing AI agents and persistent sessions.

**Version 0.1.1 — early preview.** The current implementation integrates OpenCode as its only harness. Desktop integration is tested with OpenCode 2.3.0 on macOS Apple Silicon; other harnesses are not supported yet.

## Features

- **Markdown-defined agents.** Create an agent in the app, import a `.md` file, or link a context folder and choose its main instructions file.
- **Flexible project context.** Work across multiple local repositories, attach extra Markdown context to a session, and drag files into the message box to insert their original paths. Repositories are optional.
- **Persistent sessions.** Name conversations and return to their saved history, agent instructions, context, and model settings after reopening the app. Each session also remembers its reading position and expanded activity blocks.
- **Share between sessions.** Send a complete message or selected text to another session with an optional instruction and a link back to the source. Busy destinations receive it in their queue.
- **Independent forks.** Copy a session's history into a named fork and continue each conversation separately.
- **Model and mode controls.** Choose from configured providers and models, switch between Build and Plan, select model variants, run harness commands, and compact long conversations.
- **Configuration overrides.** Select a global OpenCode configuration, then override it for individual agents or sessions.
- **MCP and plugin visibility.** Inspect the effective integrations for a session, their configuration source, and available live status.
- **Approval controls.** Allow an action once, approve matching actions, reject it, or enable session-level auto-approval. Respond to agent questions in the conversation.
- **Follow-ups while working.** Queue messages without waiting for the agent to finish. Press **Esc twice** to interrupt the current turn and use queued messages with OpenCode 2.
- **Readable conversations.** Render Markdown, code blocks, tables, web links, and local file links. Separate Thoughts and Commands show previews and elapsed times, with message timestamps and a scrolling date indicator.
- **Session organization.** Search, rename, archive, and delete sessions; edit or delete agents. Sort either sidebar list by creation date or reorder it with drag and drop.
- **A workspace that fits.** Light and dark themes, green/blue/pink palettes, collapsible session context and agent options, automatic copy on selection, and a keep-awake toggle.

## Screenshots

One expandable preview for each feature above. Captured from the application UI using an isolated demo workspace. Conversations, paths, providers, and integration states are sample data; no personal sessions or credentials are shown.

<details>
<summary>Markdown-defined agents</summary>

Edit Markdown instructions, link a context folder, and choose the main instructions file.

![Agent editor showing Markdown instructions, a context folder, the main instructions file selector, and an optional repository](docs/screenshots/markdown-agents.png)

</details>

<details>
<summary>Flexible project context</summary>

Start a session with an existing or imported agent and attach extra Markdown context.

![New session dialog with agent import options and an additional requirements.md context file](docs/screenshots/new-session.png)

</details>

<details>
<summary>Persistent sessions</summary>

Return to a named conversation with its agent snapshot, model selection, repositories, and Markdown context. Reading positions and expanded blocks are also remembered.

![Named conversation with its saved agent instructions, model, working directory, repository, and extra context in the right sidebar](docs/screenshots/workspace-light.png)

</details>

<details>
<summary>Share between sessions</summary>

Send a whole message or selected text to another session, with an editable excerpt and optional instruction.

![Send to session dialog showing the recipient, shared answer, and optional follow-up instruction](docs/screenshots/session-sharing.png)

</details>

<details>
<summary>Independent forks</summary>

Choose a name for an independent conversation that starts with a copy of the original session’s history.

![Fork session dialog with the original session name followed by fork](docs/screenshots/session-fork.png)

</details>

<details>
<summary>Model and mode controls</summary>

Select Plan mode, a configured model, and a model variant. Commands, Fork, and Compact are available beside the selectors.

![Agent options with Plan mode, a configured demo model, a thorough variant, and commands and compaction controls](docs/screenshots/model-controls.png)

</details>

<details>
<summary>Configuration overrides</summary>

Choose a configuration file for one session. The dialog explains the session → agent → global → system priority.

![Session configuration dialog selecting a team configuration file and showing configuration inheritance priority](docs/screenshots/configuration-overrides.png)

</details>

<details>
<summary>MCP and plugin visibility</summary>

Inspect the effective MCP servers and plugins, their configuration sources, and the status available from the harness. These entries are demo fixtures.

![Integrations dialog with sample connected and disabled MCP servers and active and configured plugins](docs/screenshots/integrations.png)

</details>

<details>
<summary>Approval controls</summary>

Review a requested action, allow it once, approve matching actions, or reject it. Session-level auto-approval is available in Agent options.

![Conversation with an approval request and Allow once, Allow matching actions, and Reject buttons](docs/screenshots/approval-controls.png)

</details>

<details>
<summary>Follow-ups while working</summary>

Keep sending messages while the agent runs. Queued messages remain visible, and Stop or Esc twice interrupts the turn and uses the queue with OpenCode 2.

![Working session with a running command, two queued messages, a draft follow-up, and Stop and Queue buttons](docs/screenshots/queued-messages.png)

</details>

<details>
<summary>Readable conversations</summary>

Read Markdown tables, code blocks, links, Thoughts, and Commands with timestamps, previews, and elapsed durations.

![Conversation showing a formatted Markdown table, an HTML code block, links, and timed Thought and Command previews](docs/screenshots/conversation-markdown.png)

</details>

<details>
<summary>Session organization</summary>

Sort the sidebar by creation date or reorder it manually. Each session’s menu offers Fork and Delete; search and archive controls remain close by.

![Manually ordered session list with creation date controls, search, archive filtering, and the Fork and Delete context menu](docs/screenshots/session-organization.png)

</details>

<details>
<summary>A workspace that fits</summary>

Switch between light and dark themes and three palettes. Collapse session context and Agent options, copy selections automatically, or use the footer’s keep-awake toggle.

![Dark workspace with a pastel blue palette, the three-color palette picker, collapsed session context and agent options, and the keep-awake footer control](docs/screenshots/workspace-appearance.png)

</details>

## Getting started

### 1. Install the prerequisites

- Git, to clone the repository.
- [Node.js](https://nodejs.org/) 22.12 or newer, with npm. Node.js 24 LTS is recommended (`nvm use` if you use nvm).
- OpenCode **2.x**, configured with your own AI provider. The desktop integration is tested with **2.3.0**. OpenCode **1.x** is also supported through the original adapter (previously tested with **1.19.5**).

If OpenCode is already installed and configured, keep that installation. Otherwise follow the [official installation and setup instructions](https://opencode.ai/docs/). Check the installed version:

```sh
opencode --version
```

Agent Desk detects the major version and uses the matching API and agent configuration. Model usage is billed according to your provider; Agent Desk does not supply API credentials or model access. Export provider environment variables before launching the app; desktop processes do not automatically load your interactive shell configuration.

### 2. Run the desktop app

Clone the repository and install its dependencies:

```sh
git clone https://github.com/FedeAlonso/agent-desk.git
cd agent-desk
npm ci
npm start
```

These commands work in macOS/Linux shells and Windows PowerShell. `npm ci` installs the locked dependencies and downloads Electron, so the initial setup needs internet access. You do not need Python or the original build analyzer repository. No project `.env` file is required.

### 3. Start your first session

1. Click **New session → Import agent (.md)** and select the included `examples/agent.md`.
2. Choose **Only this file**, or **Include folder** if you want its sibling files available as context.
3. Review the agent name and instructions. Leave repositories empty; they are optional.
4. Optionally set `provider/model`, or leave it blank to use your OpenCode default. To inspect available model IDs, run `opencode models`.
5. Click **Save and start session**, then send a message such as “Explain what you can help me with.”

You can also choose **Import context folder** to link a directory containing Markdown instructions and supporting files, or **Create agent** to write instructions directly. The context folder takes precedence as the working directory, followed by the first selected repository. Sessions without either receive a persistent workspace of their own.

Imported instructions become the agent prompt. Frontmatter in an OpenCode agent file is preserved as text rather than interpreted as configuration. Set the model and MCP servers in the profile fields. Your existing OpenCode MCPs and plugins are inherited; inspect them using **MCPs & plugins** in a session. Any external tools required by those integrations must be installed separately.

### Troubleshooting

- **Deletion waits or unsupported OpenCode:** Agent Desk checks the executable version before starting a server. OpenCode 1.x and 2.x are supported; unknown major versions fail promptly with a recoverable error, keeping session data intact. Check `OPENCODE_BINARY` if the wrong executable is selected. After successful deletion, restoring another session does not keep the deletion dialog blocked.
- **OpenCode not found:** the app searches common installation folders and PATH. Override discovery when necessary:

  macOS/Linux:

  ```sh
  OPENCODE_BINARY=/absolute/path/to/opencode npm start
  ```

  Windows PowerShell:

  ```powershell
  $env:OPENCODE_BINARY = 'C:\absolute\path\to\opencode.exe'
  npm start
  ```

- **Provider or model error:** run `opencode auth login`, check `opencode models`, and select a model available to your account.
- **Old interface or “Add at least one repository”:** fully quit the running app and run `npm start` again. Opening another instance reuses the existing process. The current version is visible in the sidebar and includes optional repositories and context folders. Development mode does not hot-reload the main process.
- **Operating systems:** the desktop flow has been tested on macOS Apple Silicon. macOS Intel, Windows x64, and Linux x64 packages are generated, but native Windows/Linux execution is not yet validated. Linux requires a graphical desktop and Electron's system libraries.

## Session names and autosave

**New session** has an optional **Session name** field. Enter up to 120 characters, or leave it blank to receive a random name such as `Session a7c92e1b`. The name is preserved when messages are sent. Use **Rename** in the session header to change it later; the new name is saved in both Desk and OpenCode.

Session names, agent snapshots, attached Markdown context and model/mode choices are saved locally. OpenCode automatically stores the conversation and tool history. Desk also updates the session's last-activity timestamp as messages arrive. Reopen the app and select the named session in the sidebar to continue. Stable internal IDs keep repeated names and renaming from overwriting another conversation or moving its workspace.

A session name is also carried through importing or creating an agent from **New session**. New session drafts start with an empty name. Closing or crashing the app preserves saved data; interrupted operations are not automatically resumed and text that was never sent is not part of the saved conversation.

## Persistence

Profiles, Markdown files, and session metadata are saved under `workspace/` in Electron's `userData` directory (on macOS, usually `~/Library/Application Support/OpenCode Desk/`). The legacy `OpenCode Desk` data folder is retained so existing agents and sessions remain available after the rename. The application identifier is also retained for installer compatibility. The information button in the sidebar shows the exact path.

Each session stores a snapshot of its agent profile and its native conversation ID. Profile changes only affect new sessions. Messages and tool results are stored in OpenCode's native storage, usually `~/.local/share/opencode/`, depending on your XDG configuration. Back up **both directories**. Credentials included in MCP JSON are stored locally; reference environment variables where possible.

Closing the app stops its servers and running operations. Saved history remains available. Restarting does not automatically resume interrupted tools or recover messages that had not reached OpenCode. Archiving hides a session without deleting its conversation.

## Integration and permissions

Opening a session starts its own OpenCode server on a random local port with a random password. Servers inherit provider credentials and the app environment, along with user and project OpenCode configuration. Repository configuration files are not modified.

**Approval choices:** use **Allow once** for a single action, or **Allow matching actions** to approve OpenCode’s suggested patterns. OpenCode 2 saves these approvals for the project, including after a restart; OpenCode 1 remembers them for the current OpenCode session. Expand the pattern details before choosing; patterns may cover a whole command prefix or tool scope. New patterns still ask. The approval details indicate the scope for the running harness version. **Reject** refuses the request.

The `desk` agent uses its profile instructions, allows ordinary reads, and asks for approval for other tools and sensitive environment files. Configured repositories and the context folder are allowed as external directories. Other paths require approval, allowing repositories mentioned in instructions or provided later to be accessed without preconfiguring them. These rules are OpenCode permissions, **not operating-system isolation**. Approved commands and MCP servers run with your user permissions. Only use trusted plugins and MCP configurations.

The main process manages the filesystem and OpenCode. The interface has no Node.js or network access and uses a limited IPC API. Chat Markdown is sanitized before rendering; scripts and raw HTML are not executed.

## Verify

```sh
npm run check
npm test
node test/integration.mjs
node test/desktop.mjs
node test/desktop.mjs --unsupported
```

The integration check creates isolated temporary data, loads an agent, saves a message using `noReply`, stops OpenCode, and verifies that a new process recovers the conversation. It does not request model inference. This does not simulate a physical computer restart.

The desktop check opens Electron with isolated data, creates an agent and a native session, and uses a mock OpenAI-compatible provider on localhost to test message submission, approval, a temporary file write, and the response. It restarts the app and verifies history recovery. Screenshots are saved in its temporary directory. No external model API is used.

## Current scope

Includes profiles with Markdown/model/MCP configuration, multiple repositories, sessions, chat with periodic updates, tool details, approvals, questions, stopping, search, renaming, and archiving. Chat supports Markdown, including tables, code blocks, and links. Commercially signed/notarized installers, automatic updates, provider credential management in the interface, are not included yet.

## MCP and plugin visibility

Open a session and click **MCPs & plugins** to inspect its effective integrations. MCP servers show live OpenCode states: connected, disabled, failed, authentication required, or client registration required. Unknown means status could not be verified. The panel refreshes every five seconds and has a manual refresh button.

Each MCP entry indicates whether it is inherited from OpenCode or overridden by the saved agent profile. Only names, connection types, states, and connection errors are returned to the interface; MCP environment variables, headers, and plugin options are not included in the panel data.

OpenCode 2 supplies live plugin status, including built-in plugins: **Active** or **Failed**. Entries found in configuration but absent from the live registry are shown as **Configured** with an explanation that loading is unverified. V1 plugins need migration to the V2 plugin API; Desk does not rewrite them. OpenCode 1 has no plugin health API, so its plugins remain **Configured** and built-in plugins are not exposed. Startup failures appear as errors.

## Context folders

**New session → Import context folder** links an existing folder containing instructions and supporting files. The app prefers `AGENTS.md`, then `agent.md`, then `README.md`, then the first available Markdown file in alphabetical order as the initial instructions. Use **Main instructions file** to choose a different Markdown file, including files in subfolders (excluding `.git`, `node_modules`, `.venv`, and `venv`). Selecting a file loads its contents into the editor. The selected path and edited instructions are saved with the agent and new sessions; reopening the editor preserves your saved text. Choose **Custom instructions** to keep text without linking a main file. Source files are never rewritten. Review and edit those instructions before saving. If no Markdown file exists, a default prompt tells the agent to use the supporting files and ask what to work on.

When importing an individual `.md` file, the app asks whether to **Include folder**, use **Only this file**, or **Cancel**. Including the folder makes its other files and subdirectories available as context. The same choice appears when importing instructions into an existing profile. You can change or remove the linked folder in the agent editor.

Context folders stay in their original location; files are not copied or combined into a huge prompt. Instructions are saved with the profile and session snapshot, while supporting files are read from the linked folder as needed. Keep that folder available when reopening sessions. No repository selection is required for any import or session.

## Installers

Build artifacts are written outside the repository, to `../builds/agent-desk/` (`~/repos/builds/agent-desk/` with the current checkout):

```sh
npm ci
npm run dist:mac    # macOS arm64 and Intel DMG files; requires macOS
npm run dist:win    # Windows x64 NSIS installer
npm run dist:linux  # Linux x64 Debian package
```

Use the provided GitHub Actions workflow to build on native macOS, Windows, and Ubuntu runners. It runs manually or when a version tag is pushed and uploads artifacts without publishing a release. Download build artifacts from the workflow run. Installers belong in GitHub Releases rather than the Git history.

The installers include Electron and the application, so users do not need Node.js or npm. **OpenCode 1.x or 2.x must still be installed and configured separately.** The app searches standard user installation folders, Homebrew locations on macOS, Scoop and npm native-binary locations on Windows, and PATH. `OPENCODE_BINARY` can override discovery.

macOS builds use an ad-hoc signature and are not Apple-notarized. Windows installers are unsigned. Distribution with verified publisher identity requires signing certificates and, for macOS, notarization credentials. Session data is kept outside the application and preserved when replacing the installed app; the Windows uninstaller also preserves it.

Published versions and their installers will be available from [GitHub Releases](https://github.com/FedeAlonso/agent-desk/releases).

## Session models, modes and commands

The controls above the message box show the model selected for the **next message**, the OpenCode mode, and any variants exposed by that model. Models are listed from your configured OpenCode providers. Click refresh after changing provider configuration. Each assistant reply also shows the actual provider/model and agent reported by OpenCode.

Choices are saved per session and survive closing the app. They do not change the saved agent profile or other sessions. Switching modes or models does not clear the conversation. Stop an active turn before changing controls.

- **Build · your agent** uses the imported agent instructions.
- **Plan** uses OpenCode's native planning agent, carries the profile instructions into regular messages, and denies file edits and delegated tasks. Shell and MCP actions still require approval; Plan is not an operating-system sandbox.
- Other visible primary agents configured in OpenCode are selectable too. Native Build retains action approvals in Desk.
- **Commands /** lists the configured OpenCode commands and skills. Supply arguments and run one, or type `/name arguments` into the message box. Commands use the harness's own templates; this is not a shell terminal. Terminal-interface-only commands are not automatically available through the server API.
- **Fork** creates a separate conversation with copied history and the same working directory. Files are shared; a fork does not create a Git worktree.
- **Compact** asks OpenCode to summarize the context using the selected model. It uses model inference and can incur provider charges.

No new installers are built automatically when changing source. Fully quit and restart the app to load updated code; the sidebar displays the running version.

## Configuration inheritance

Use **Global OpenCode config** in the sidebar to choose a default `.json` or `.jsonc` file. Common OpenCode configuration locations are listed automatically; **Browse…** selects another file. Custom providers retain their configured provider and model display names. The file is read by OpenCode itself, so credentials stay in that file instead of being copied into Desk settings.

Each agent has an **OpenCode configuration** field. Leave **Inherit global default** selected or choose a different source. **Config…** above a session's message box provides an additional override for that session. The priority is **session → agent → global → system**. Selecting **OpenCode system default** explicitly bypasses higher-level custom files at that scope and uses the configuration inherited from the process environment.

The agent configuration is captured in the session profile snapshot. Editing an agent affects new sessions; use the session override to change an existing session. A global change refreshes existing sessions that inherit it. Active turns must be stopped first. Applying a configuration resets affected model/variant choices to the new configuration's default while preserving conversation history and mode. Configuration paths and overrides survive app restarts.

## Delete agents and sessions

Right-click an agent in the left sidebar to open **Edit agent** and **Delete agent…**. Keyboard users can focus an agent and press **Shift+F10** or the context-menu key; use arrow keys to navigate and Escape to dismiss. Clicking elsewhere also dismisses the menu. Agent rows show only their names, with long names truncated instead of causing horizontal scrolling. You can also open the editor and choose **Delete agent**. You can delete every agent, including the last one, leaving the agent list empty. Existing sessions remain available with their instruction snapshots. For sessions, use **Delete** in the header or the **⋮** menu in the session list. Each action asks for confirmation.

Deleting an agent removes its saved Desk profile and managed Markdown copy. Existing sessions retain their instruction snapshots and remain usable. The original imported Markdown file, linked context folders and repositories are kept.

Deleting a session removes its native OpenCode conversation history and Desk record. Files in repositories, context folders and session workspaces are kept. Stop running turns before deleting. OpenCode recursively deletes internal child conversations; Independent forks remain available. If OpenCode reports another tracked Desk session as a child, delete that child first so it is not silently removed. Use **Archive** to hide a conversation while retaining its history.


## OpenCode 2 compatibility

The V2 adapter uses authenticated `/api/` routes, native agent and ordered permission configuration, queued prompts, session agent/model switching, paginated history, forms, durable permission replies, MCP runtime overrides, and live plugin status. Conversation instructions are retained when switching to Plan using a session instruction entry. Existing OpenCode configuration files are read by the harness and are not rewritten.

Sessions keep their native IDs; Desk does not delete or relocate OpenCode storage during an upgrade. Keep the same XDG data directory used to create the original conversations. A history stored in another directory must be accessed with its original environment or imported with OpenCode's own tools.

The automated desktop check uses a local mock model and isolated temporary storage. It validates the integration without spending provider credits. Native Windows/Linux execution and a physical machine reboot have not been validated.


## Extra Markdown context per session

In **New session**, choose **Add extra context from md files** to select multiple Markdown files. Expand a filename to preview its contents, or remove it before starting. Up to 16 files are supported, with a 64 KB limit per file and 256 KB total. Re-adding the same path does not duplicate it.

The content is snapshotted when you start the session and supplied alongside the agent instructions, including in Plan mode. This applies only to the new session; the saved agent profile is unchanged. The snapshot survives app restarts and is retained by forks. Later changes to the source files do not change existing session context. The session sidebar shows the attached documents and their saved content. Starting another session begins with an empty attachment list. Extra context also carries through importing or creating an agent within the New session flow.


## Auto-approval and session status

**New session** includes an optional **Auto-approve actions (God mode)** checkbox, off by default. You can also change it from the controls of an existing session, including while a tool is waiting for approval. The choice is saved per session and inherited by forks. It automatically answers permission requests once; it does not save broad project allow rules or rewrite OpenCode configuration. Turning it off leaves future permission requests manual. Explicit denies and policy blocks, including Plan's edit/subagent restrictions, remain enforced. Agent questions still require your answer. Only enable it for sessions where you want tools to act without confirmation, including file edits and external service calls.

Session rows show an accessible status marker: yellow warning for permission requests or questions, spinning indicator while working, green check for completion, red cross for errors, a neutral pause for interruption, or a neutral dot before work starts. Live running sessions are monitored even when another session is selected. Completed/error markers are saved; previously active sessions are shown as stopped when the app restarts. Historical sessions are not automatically started just to inspect their status; opening them refreshes their live state.


## Conversation layout

Consecutive assistant messages from the same agent, provider and model share one response block and one attribution header. Each tool action remains individually expandable, with its own inputs, output, status and errors. A user message or a change of agent/model starts a new block. Unattributed error messages remain attached to the preceding response when available.

Conversation links open web pages in your default browser and local files in their default application (including HTML reports in your browser). Relative paths resolve from the session working directory. Markdown links, URLs and file paths are clickable, including Command/Ctrl-click; executable files and non-web URL schemes are blocked. The session context panel can be hidden or shown, and remembers your choice. Selecting text with the mouse or Shift + keyboard copies it to the clipboard automatically.

Switch between **Dark** and **Light** with the sun/moon **Theme** button at the bottom of the sidebar. Your choice applies throughout the application and is restored before the interface loads after restarting.

The palette dropdown next to the sun/moon button chooses **Green**, **Pastel blue**, or **Pastel pink**. Palettes work in both light and dark modes and are saved independently. Pastel buttons use darker text for readability; success, warning and error indicators keep their usual green, yellow and red meaning.

Conversation activity distinguishes **Command** blocks (tool calls, with a short command or input preview) from collapsible **Thought** blocks (reasoning supplied by the model, with the first line previewed while collapsed). Each response shows command/thought counts. Durations use OpenCode's recorded timestamps; executing actions update their elapsed time while the session is active. Missing timing data is left blank. Expanded activity blocks stay open while new content arrives.

Agent responses and expanded thoughts render Markdown, including headings, emphasis, lists, task lists, quotes, fenced code and tables. Links to web pages and local files retain desktop opening behavior. Embedded HTML is displayed as text, and image references appear as links rather than loading external content automatically.

Press **Esc twice** within 800 ms to stop the active session's current turn, just like the **Stop** button. Holding Esc does not count as two presses. Esc still dismisses open dialogs and menus normally. The conversation is retained; send another message to continue.


Drag local files into an open conversation, or use **＋ Files**, to insert their absolute paths into the message at the cursor. Paths are enclosed in Markdown backticks, including names with spaces. Edit the surrounding message and press **Send** when ready; the agent can read the referenced originals using its normal tools and permissions.

Send follow-up messages while the agent is working. They appear as **Queued** until OpenCode reads them at its next turn boundary. With OpenCode 2, **Esc twice** or **Stop** interrupts the current turn and resumes pending steering messages; with none pending it simply stops. Follow-ups use OpenCode's durable inbox, so closing the app preserves them. After reopening, **Continue** on a queued message wakes that existing input without sending a duplicate. Slash commands and model/configuration changes still require an idle session.

Web URLs and local file references are highlighted as links while composing a message. **Cmd-click** (macOS) or **Ctrl-click** (Windows/Linux) opens them; normal clicks continue editing. The message remains plain text, including Markdown syntax.

Conversation messages show their recorded date and local time beside each user message and AI update. A floating date label follows the visible portion of the conversation as you scroll. Hover over a timestamp for the full date, time and time zone. Older entries without recorded timestamps remain unlabeled.

The coffee-cup **Keep awake** footer button requests that the OS prevent automatic display and system sleep while Agent Desk is open. It starts **Off** each launch and releases the request when switched off or the app exits. It does not change system settings or override manual locks, lid-close sleep, shutdown, or enforced lock policies.

Each session has a vertical **⋮** menu with **Fork** and **Delete**. Fork asks for a session name, prefilled with the original name plus “(fork)”, then copies its recorded conversation and saved agent/session configuration into the new session and opens it. Subsequent conversation messages are independent; repositories and linked context files remain shared. Forking requires the source session to be idle. Delete retains its existing confirmation dialog.

Use **Creation Date ↑/↓** in either sidebar heading to sort agents or sessions by creation time. Drag a row above or below another to switch that list to manual ordering; **Alt + Up/Down** also moves a focused row. Each list remembers its own ordering across restarts. Searching and hiding archived sessions do not discard hidden entries or their relative order. Existing agents recover their creation date from the saved agent file’s creation time when available, otherwise the earliest stored timestamp.

Each session remembers its reading position and expanded activity blocks locally across session switches and app restarts. Sessions without a saved position open directly at the newest messages. Conversation scrolling is immediate; updates keep the current reading position, or follow new messages when already at the bottom.

## Send to session

Hover over a conversation message and open **⋮**, or right-click inside it. Choose **Send message to session…** to forward its answer text, or select an excerpt first and choose **Send selected text to session…**. Whole-message sharing excludes hidden reasoning and tool output; explicitly selected text can be shared from those blocks too.

Choose another active session, review or edit the shared text, and optionally tell the recipient what to do with it. Click **Send to session**. The destination uses its own model, mode, permissions, and context. If it is already working, the message joins its normal queue. The source session continues without a new agent turn. Archived destinations must be restored first.

The delivered message includes the source session name, working directory, and an **Open original message** link. The link opens and highlights that message inside Agent Desk, including after a restart. Renaming a session does not break the link; deleting the original session leaves the shared text available but makes the link unavailable. History, files, and permissions are not copied to the recipient. Relative file paths are not rewritten; use the recorded source working directory to locate them.
