# Build and test DiffTutor

[Home](../README.en.md) · [简体中文](README.md)

## Build a VSIX

Install Node.js 22 or later, npm, and Git. In the repository root, run the following commands.

```bash
npm ci
npm run package
```

Open the Extensions view in VS Code, choose **… → Install from VSIX**, and select the generated `git-diff-explainer-*.vsix` file. If you have the older local build, disable `local.git-diff-explainer` first to avoid duplicate commands. The two extension IDs have separate histories and saved keys.

## Develop

```bash
npm ci
npm test
npm run build
```

Unit tests use local fixtures and mock services. Press F5 to launch an Extension Development Host, then open a test repository in that window. Rebuild and reload after editing `ui/`. Manually requesting a walkthrough uses your configured model.

## Test the package

These commands target a macOS desktop with VS Code and unzip. They use a mock client and an isolated profile. No model sign-in is needed. To use a different VS Code installation, set `TEST_CODE_CLI` and `TEST_CODE_BINARY` to the CLI and application executable paths.

```bash
npm run package
OUT="$(mktemp -d)"
node scripts/audit.js "$OUT"
node scripts/offline.js "$OUT"
node scripts/desktop.js "$(mktemp -d)" "$OUT/desktop"
```

- `audit.js` checks the archive contents against the source and build outputs.
- `offline.js` uses a mock extension host and local Git repositories to exercise inline actions, sensitive content filtering, and input budgets.
- `desktop.js` installs the VSIX in an isolated VS Code profile and checks source navigation, follow-ups, exercises, and recovery after a restart. Screenshots and results are written to `$OUT/desktop`.

Packaging builds the UI and offline tokenizer. The extension details page uses `docs/marketplace.md` in all four languages. Repository screenshots stay out of the VSIX.
