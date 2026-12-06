# Contributing

## Run in development host (no install)

1. Open this folder in VS Code
2. Press `F5` — a separate *Extension Development Host* window opens with the
   extension loaded directly from this folder (nothing is installed)
3. Open any `.svx` file in that window; after code changes, reload it with `Ctrl/Cmd+R`

## Tests

The scanner (`scanner.js`) is pure JS — no VS Code needed:

```sh
npm test
```

## Packaging / installing a .vsix

```sh
npm install -g @vscode/vsce
vsce package                                      # creates survey-vscode-0.1.0.vsix
code --install-extension survey-vscode-0.1.0.vsix
```

(or via the UI: Extensions view → `…` → "Install from VSIX…" → select the `.vsix`)

> Note: `code` must be the real VS Code CLI. On macOS a shell shim sometimes
> points at the app binary instead of `…/Visual Studio Code.app/Contents/Resources/app/bin/code`,
> in which case `code --install-extension` silently does nothing. Use the full
> CLI path, or the "Install from VSIX…" UI. After installing, reload the window
> (`Ctrl/Cmd+Shift+P` → "Developer: Reload Window") and reopen the `.svx` file.

## Publishing to the marketplace

```sh
vsce login speleo3     # PAT with Marketplace (Manage) scope from dev.azure.com
vsce publish           # or: vsce publish patch|minor|major
```

Before publishing: claim the `speleo3` publisher at
https://marketplace.visualstudio.com/manage, and replace the placeholder
`images/screenshot.png` with a real screenshot of the extension.

## Specification

The extension implements the format described in [SPEC.md](SPEC.md), collected
from the [official Survex manual](https://survex.com/docs/manual/datafile.htm).

## Future improvements

- Lazy/background workspace scanning: the initial index build reads all `.svx`
  files at once (~1.5 s for ~5k files). On huge workspaces this could be done
  incrementally in the background, indexing open/visible files first.
- Diagnostics (unbalanced `*begin`/`*end`, `*end` name mismatch, missing
  `*include` target), hover and rename providers.
- An LSP wrapper around `scanner.js` would make the language intelligence
  available in other editors (Neovim, Helix, Emacs, …); the TextMate grammar
  already works in Sublime Text / Zed / JetBrains.
