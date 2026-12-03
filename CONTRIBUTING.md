# Contributing to Agent Desk

Bug fixes, documentation, accessibility improvements, and focused UI changes are welcome. For larger features or architectural changes, open an [issue](https://github.com/FedeAlonso/agent-desk/issues) first so we can agree on the approach.

## Set up

1. Fork the repository and clone your fork.
2. Install Node.js 22.12 or newer (Node.js 24 LTS is recommended), Git, and a configured OpenCode installation.
3. Run `npm ci`, then `npm start` from the repository root.
4. Create a feature branch for your change, using `feat/<short-name>` (for example, `feat/unread_tip`). Keep `main` unchanged until the change has been validated and approved for merging.

See the [user guide](docs/guide.md#getting-started) for provider configuration and troubleshooting. Your own provider may charge for model usage.

## Make a change

- Keep the change focused and follow the existing JavaScript ES module style.
- Add or update checks when behavior changes; documentation-only edits do not need application tests.
- Preserve the main/renderer boundary: filesystem, process, and privileged operations belong in the main process and use validated IPC. Rendered conversation content must remain sanitized.
- Never commit credentials, personal conversation data, dependencies, or generated installers.

## Check your work

Run from the repository root:

```sh
npm run check
npm test
```

For changes to the harness, session persistence, or desktop interactions, run the relevant [integration and desktop checks](docs/guide.md#verify). The desktop suite uses a local mock provider and isolated temporary data, without paid model inference. It opens temporary app windows.

For documentation changes, check local links and image paths. For interface changes, include a screenshot using sample data.

## Open a pull request

Explain the problem, what changes for the user, and how you checked it. Link the related issue when there is one. Mention any platform behavior you could not verify. Include screenshots of the functionality in the PR description, using sample data; show before and after when it helps explain the change.

The desktop integration is currently tested on macOS Apple Silicon with OpenCode 2.3.0. Other platform contributions are welcome; distinguish building a package from verifying it on the target operating system.
