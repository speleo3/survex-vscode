# Survex Language Support

Syntax highlighting and language intelligence for [Survex](https://survex.com/) cave survey data files (`.svx`).

![Survex .svx highlighting in VS Code](images/screenshot.png)

## Features

- Full syntax highlighting for all Survex commands (`*begin`, `*end`, `*data`, `*include`, `*equate`, `*fix`, `*units`, `*cs`, `*calibrate`, `*team`, `*date`, `*flags`, …), data lines (station names, numbers, anonymous splay points `..`/`...`, omit marker `-`), quoted strings and `;` comments
- `;` line-comment toggle; `*begin`/`*end` survey blocks as a nested tree in the Outline view
- Workspace-wide auto-completion, indexed live from all `.svx` files in the workspace:
  - all commands after `*`
  - `*data` styles (`normal`, `diving`, `passage`, …) and field orderings (`from`, `to`, `tape`, `compass`, `clino`, …)
  - `*end` → the matching open `*begin` survey name
  - station names after `*equate` / `*fix` / `*export` / `*entrance`
  - `*include` → files and subdirectories relative to the current file, path-aware (`1623/9` → `1623/96`, …)
  - `*team` roles and `*sd` quantities
- Hover over a command (e.g. `*fix`) → signature and description
- Ctrl+Click on an `*include` path → opens the referenced file; on a station name → jumps to its first definition/usage
- Find All References (Shift+F12) on a station name → all occurrences across the workspace

## Getting started

Open any `.svx` file — highlighting applies automatically. For cross-file station navigation and `*include` completion, open your Survex data directory as the **workspace folder**.

```svx
*begin demo
*title "Example Cave"
*data normal from to tape compass clino
0  1  6.42  219.2  +3.0
1  2  5.65  154.5  -0.8   ; passage continues
*equate entrance.6 2
*include entrance
*end demo
```

## Requirements

VS Code 1.75 or later.

## Known limitations

- The initial workspace index reads all `.svx` files once (about 1.0 s for ~3,000 files); after that it updates incrementally as you type.
- Cross-file station references are resolved exactly through the `*include` graph: each file's stations are qualified down the include chain, so `entrance.6` in `entrance.svx` and `demo.entrance.6` in `demo.svx` are recognized as the same point (name-suffix matching is only a fallback). One limitation remains: settings carried across `*include` boundaries (`*set`, `*data` state) are not simulated — each file is scanned with its own settings.

## Links

- [Repository](https://github.com/speleo3/survex-vscode)
- [Survex manual — data file format](https://survex.com/docs/manual/datafile.htm)
- [Changelog](CHANGELOG.md)

## License

[MIT](LICENSE)

## Development

Development setup (F5 dev host, `vsce package`, running tests) is described in [CONTRIBUTING.md](CONTRIBUTING.md).
