<h1><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/orbit-dark.svg"><img src="docs/assets/orbit-light.svg" alt="Orbit mascot" width="48" height="48"></picture> Agent Desk</h1>

An open-source desktop workspace for managing AI agents and persistent sessions.

**Early preview · v0.1.1.** Currently integrates OpenCode; tested with OpenCode 2.3.0 on macOS Apple Silicon.

## Features

- Create agents from Markdown files or context folders.
- Connect multiple local repositories and add extra Markdown context.
- Keep named sessions, history, settings, and reading positions across restarts.
- Share messages or selected text between sessions.
- Fork conversations into independent sessions.
- Switch models, Build/Plan modes, variants, and harness commands.
- Override configuration globally, per agent, or per session.
- Inspect MCP servers and plugins with their available status.
- Approve actions manually or enable session-level auto-approval.
- Queue follow-ups while working; press Esc twice to interrupt.
- Read Markdown, file links, timed Thoughts, and Command previews.
- Search and archive sessions; sort, reorder, and delete sidebar entries.
- Choose light/dark themes and color palettes, collapse panels, and keep the computer awake.

[Explore features and screenshots →](docs/features.md)

## Install and run

Requires Git, Node.js **22.12+**, and [OpenCode](https://opencode.ai/docs/) configured with your provider.

```sh
git clone https://github.com/FedeAlonso/agent-desk.git
cd agent-desk
npm ci
npm start
```

Click **New session** to create or import an agent. Repository selection is optional.

Prebuilt installers will appear in [Releases](https://github.com/FedeAlonso/agent-desk/releases) when published. See the [setup guide](docs/guide.md#getting-started) or [build your own installer](docs/guide.md#installers).

## Documentation

- [User guide](docs/guide.md) — sessions, context, configuration, approvals, and troubleshooting.
- [Feature tour](docs/features.md) — screenshots and feature descriptions.

## Contributing

Fixes, documentation, and UI improvements are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) for setup, checks, and pull requests. Discuss larger changes in an issue first.

## Issues and feedback

[Open an issue](https://github.com/FedeAlonso/agent-desk/issues) with your OS, Agent Desk/OpenCode versions, reproduction steps, and expected behavior. Remove credentials and personal conversation content from logs or screenshots.

## FAQ

**Is this design yours?** A collaboration between a human and AI, with a surprising number of discussions about button placement. Orbit declined to comment.

**Did you use AI?** Yes. Agent Desk has been almost fully vibe-coded. A human supplies the ideas and strong opinions; AI does most of the typing. The tests still have to pass.

**Which harnesses work?** OpenCode is the only integrated harness today; other harnesses are not supported yet.

**Does it include model access?** No. Use your own configured provider and credentials; provider charges may apply.

**Are sessions saved?** Yes, locally. History survives closing the app; running operations are interrupted. See [storage and backups](docs/guide.md#persistence).

**Does it work on Windows and Linux?** Packaging targets exist, but native execution is not yet validated. macOS Apple Silicon is the tested platform.

## License

[MIT](LICENSE).
