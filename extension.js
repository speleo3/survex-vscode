// Survex language extension: syntax intelligence for .svx files.
// Plain JS — no build step required.
const vscode = require("vscode");
const path = require("path");
const fs = require("fs");
const {
  scanText,
  beginStackAt,
  wordAt,
  commandAt,
  resolveIncludePath,
  buildIncludeGraph,
  walkIncludeGraph,
  COMMANDS,
  COMMAND_DOCS,
} = require("./scanner");

// ─── Static data ────────────────────────────────────────────────

const DATA_STYLES = [
  ["normal", "Standard survey legs (from to tape compass clino)"],
  ["diving", "Diving survey legs"],
  ["passage", "Passage dimensions (LRUD)"],
  ["cartesian", "Cartesian coordinates (dx dy dz or easting northing altitude)"],
  ["cylpolar", "Cylindrical polar (horizontal tape)"],
  ["nosurvey", "Line of sight between stations, no measurements"],
  ["default", "Reset to default data format"],
];

const DATA_FIELDS = [
  "from", "to", "station", "newline",
  "tape", "length", "compass", "bearing", "clino", "gradient",
  "depth", "depthchange",
  "left", "right", "up", "down",
  "dx", "dy", "dz", "easting", "northing", "altitude",
  "backcompass", "backbearing", "backclino", "backtape",
  "ignore", "ignoreall", "noteall",
  "flags", "comment", "omit",
];

const TEAM_ROLES = [
  "compass", "clino", "tape", "notes", "instruments", "pda", "back",
];

// ─── Workspace index ────────────────────────────────────────────
// Scans all .svx files in the workspace and aggregates:
//   surveys    — Set of survey names (from *begin)
//   stations   — Map<stationName, Array<{uri, line}>>
//   quantities — Set of *sd quantity names
//   includes   — Map<documentUri, Array<{path, line}>>
// Invalidated on file create/change/delete.

class WorkspaceIndex {
  constructor() {
    this.docs = new Map();          // uri string -> { uri, result }
    this.surveys = new Map();       // name -> occurrence count
    this.quantities = new Map();    // name -> occurrence count
    this.stations = new Map();      // per-file qualified name -> Array<{uri, line}>
    this.stationNames = new Map();  // names users type (qualified + raw) -> count
    this.includesByDoc = new Map(); // uri string -> includes
    this.scanned = false;           // initial workspace scan done
    this.graphDirty = true;         // include graph needs rebuild
    this.graph = null;              // { forward, reverse, roots }
    this.absPrefixes = null;        // file key -> Set of absolute prefixes
  }

  /** Initial scan of all .svx files in the workspace (done once). */
  async ensureScanned() {
    if (this.scanned) return;
    this.scanned = true;
    // Prefer in-memory text for documents that are already open
    const openDocs = new Map(
      vscode.workspace.textDocuments
        .filter((d) => d.languageId === "survex")
        .map((d) => [d.uri.toString(), d])
    );
    const files = await vscode.workspace.findFiles("**/*.svx");
    for (const uri of files) {
      const key = uri.toString();
      const open = openDocs.get(key);
      if (open) {
        this.updateDocument(uri, open.getText());
        continue;
      }
      try {
        const buf = await vscode.workspace.fs.readFile(uri);
        this.updateDocument(uri, Buffer.from(buf).toString("utf8"));
      } catch (e) {
        // skip unreadable files
      }
    }
    this.graphDirty = true;
  }

  /** Rebuild the include graph and each file's absolute prefixes (cheap; no station materialization). */
  rebuildGraph() {
    const exists = (p) => {
      try {
        return fs.statSync(p).isFile();
      } catch (e) {
        return false;
      }
    };
    const roots = (vscode.workspace.workspaceFolders || []).map((f) => f.uri.fsPath);
    const resolve = (fromKey, rawPath) => {
      const doc = this.docs.get(fromKey);
      if (!doc) return null;
      const p = resolveIncludePath(doc.uri.fsPath, rawPath, { exists, roots });
      return p ? vscode.Uri.file(p).toString() : null;
    };
    this.graph = buildIncludeGraph(this.docs, resolve);
    this.absPrefixes = walkIncludeGraph(this.docs, this.graph);
    this.graphDirty = false;
  }

  ensureGraph() {
    if (this.graphDirty) this.rebuildGraph();
  }

  /** (Re)index a single document from its current text. Incremental. */
  updateDocument(uri, text) {
    const key = uri.toString();
    this.removeDocument(key);
    const result = scanText(text);
    this.docs.set(key, { uri, result });
    for (const s of result.surveys) this.surveys.set(s.name, (this.surveys.get(s.name) || 0) + 1);
    for (const q of result.quantities) this.quantities.set(q.name, (this.quantities.get(q.name) || 0) + 1);
    if (result.includes.length > 0) this.includesByDoc.set(key, result.includes);
    for (const [name, lines] of result.stations) {
      if (!this.stations.has(name)) this.stations.set(name, []);
      const arr = this.stations.get(name);
      for (const line of lines) arr.push({ uri, line });
    }
    const bump = (name) => this.stationNames.set(name, (this.stationNames.get(name) || 0) + 1);
    for (const name of result.stations.keys()) bump(name);
    for (const tok of result.stationTokens) bump(tok);
    this.graphDirty = true;
  }

  /** Remove a document's contributions from the index. */
  removeDocument(key) {
    const old = this.docs.get(key);
    if (!old) return;
    this.docs.delete(key);
    this.includesByDoc.delete(key);
    const dec = (map, name) => {
      const c = (map.get(name) || 1) - 1;
      if (c <= 0) map.delete(name);
      else map.set(name, c);
    };
    for (const s of old.result.surveys) dec(this.surveys, s.name);
    for (const q of old.result.quantities) dec(this.quantities, q.name);
    for (const [name] of old.result.stations) {
      const arr = this.stations.get(name);
      if (!arr) continue;
      const kept = arr.filter((e) => e.uri.toString() !== key);
      if (kept.length > 0) this.stations.set(name, kept);
      else this.stations.delete(name);
      dec(this.stationNames, name);
    }
    for (const tok of old.result.stationTokens) dec(this.stationNames, tok);
    this.graphDirty = true;
  }

  /**
   * Locations for an absolute (include-chain-qualified) station name, computed
   * on the fly: for each file and each of its absolute prefixes, strip the
   * prefix and look up the remainder in that file's local station map.
   * O(files × prefixes) hash lookups — no full-workspace scan per query.
   */
  getStationLocations(absName) {
    this.ensureGraph();
    const out = [];
    for (const [key, entry] of this.docs) {
      const prefixes = this.absPrefixes.get(key) || new Set([""]);
      for (const p of prefixes) {
        const local = p ? (absName.startsWith(p + ".") ? absName.slice(p.length + 1) : null) : absName;
        if (local == null) continue;
        const lines = entry.result.stations.get(local);
        if (lines) for (const line of lines) out.push({ uri: entry.uri, line });
      }
    }
    return out;
  }

  /** Iterate all absolute station names (for the last-resort suffix fallback). */
  *absoluteStationNames() {
    this.ensureGraph();
    for (const [key, entry] of this.docs) {
      const prefixes = this.absPrefixes.get(key) || new Set([""]);
      for (const [localName] of entry.result.stations) {
        for (const p of prefixes) yield p ? p + "." + localName : localName;
      }
    }
  }
}

// ─── Providers ──────────────────────────────────────────────────

/**
 * Compute the 0-based argument index at the cursor for a given command.
 * `*fix foo ` → 1 (one complete arg, cursor on next). `*fix fo` → 0 (partial).
 */
function argIndex(prefix, cmd) {
  const re = new RegExp("^\\s*\\*" + cmd + "\\s", "i");
  const m = prefix.match(re);
  if (!m) return -1;
  const after = prefix.slice(m[0].length);
  const tokens = after.split(/\s+/).filter(Boolean);
  if (/\s$/.test(after) || after === "") return tokens.length;
  return tokens.length > 0 ? tokens.length - 1 : 0;
}

function makeCompletionProvider(index) {
  return vscode.languages.registerCompletionItemProvider(
    "survex",
    {
      async provideCompletionItems(document, position) {
        const line = document.lineAt(position.line).text;
        const prefix = line.slice(0, position.character);

        // After `*` at start of line → all commands
        if (/^\s*\*\w*$/i.test(prefix)) {
          const starIdx = prefix.lastIndexOf("*");
          const range = new vscode.Range(position.line, starIdx + 1, position.line, position.character);
          return COMMANDS.map((cmd) => {
            const item = new vscode.CompletionItem(cmd, vscode.CompletionItemKind.Keyword);
            item.insertText = cmd;
            item.detail = "Survex command";
            item.range = range;
            item.filterText = cmd;
            return item;
          });
        }

        // Command-specific completions: match `*<cmd><whitespace>` in the prefix
        const cmdMatch = prefix.match(/^\s*\*([a-zA-Z]+)\s/i);
        if (!cmdMatch) return undefined;
        const cmd = cmdMatch[1].toLowerCase();

        switch (cmd) {
          case "data": {
            const items = [];
            for (const [style, desc] of DATA_STYLES) {
              const item = new vscode.CompletionItem(style, vscode.CompletionItemKind.EnumMember);
              item.detail = "data style";
              item.documentation = desc;
              items.push(item);
            }
            for (const field of DATA_FIELDS) {
              const item = new vscode.CompletionItem(field, vscode.CompletionItemKind.Field);
              item.detail = "data field";
              items.push(item);
            }
            return items;
          }

          case "team":
            return TEAM_ROLES.map((role) => {
              const item = new vscode.CompletionItem(role, vscode.CompletionItemKind.Value);
              item.detail = "team role";
              return item;
            });

          case "end": {
            // Only suggest the survey name of the matching (innermost open) *begin
            const stack = beginStackAt(document.getText(), position.line);
            if (stack.length === 0) return undefined;
            const top = stack[stack.length - 1];
            const item = new vscode.CompletionItem(top, vscode.CompletionItemKind.Module);
            item.detail = "matching *begin survey";
            return [item];
          }

          case "equate":
          case "export": {
            // Both accept two or more station names: *equate a.1 b.2 c.3 ...
            await index.ensureScanned();
            return [...index.stationNames.keys()].map((name) => {
              const item = new vscode.CompletionItem(name, vscode.CompletionItemKind.Variable);
              item.detail = "station";
              return item;
            });
          }

          case "fix": {
            // *fix <station> [reference] <easting> <northing> <altitude>
            const ai = argIndex(prefix, "fix");
            if (ai === 0) {
              await index.ensureScanned();
              return [...index.stationNames.keys()].map((name) => {
                const item = new vscode.CompletionItem(name, vscode.CompletionItemKind.Variable);
                item.detail = "station";
                return item;
              });
            }
            if (ai === 1) {
              const item = new vscode.CompletionItem("reference", vscode.CompletionItemKind.Keyword);
              item.detail = "optional keyword: lat/long reference point";
              return [item];
            }
            return undefined; // coordinates — no completions
          }

          case "entrance": {
            // Single station argument
            const ai = argIndex(prefix, "entrance");
            if (ai !== 0) return undefined;
            await index.ensureScanned();
            return [...index.stationNames.keys()].map((name) => {
              const item = new vscode.CompletionItem(name, vscode.CompletionItemKind.Variable);
              item.detail = "station";
              return item;
            });
          }

          case "include": {
            // Partial path token at the cursor (empty when starting a new arg)
            let token = "";
            if (position.character > 0 && !/\s/.test(line[position.character - 1])) {
              const w = wordAt(line, position.character);
              if (w) token = w.word;
            }
            return await listIncludeFiles(document, token);
          }

          case "sd":
            await index.ensureScanned();
            return [...index.quantities.keys()].map((name) => {
              const item = new vscode.CompletionItem(name, vscode.CompletionItemKind.Constant);
              item.detail = "named quantity (*sd)";
              return item;
            });

          default:
            return undefined;
        }
      },
    },
    "*", " "
  );
}

/**
 * List include targets relative to the current document's directory.
 * `token` is the partial path at the cursor (may contain `/` for subdirectories,
 * e.g. `1623/9`); labels are full paths relative to the document, with the .svx
 * extension stripped (Survex appends it implicitly).
 */
async function listIncludeFiles(document, token) {
  const docDir = path.dirname(document.uri.fsPath);
  const slash = token.lastIndexOf("/");
  const subDir = slash >= 0 ? token.slice(0, slash) : "";
  const baseDir = subDir ? path.resolve(docDir, subDir) : docDir;
  const items = [];
  try {
    const entries = fs.readdirSync(baseDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      let label = subDir ? subDir + "/" + entry.name : entry.name;
      let kind;
      if (entry.isDirectory()) {
        label += "/";
        kind = vscode.CompletionItemKind.Folder;
      } else if (entry.name.endsWith(".svx")) {
        label = label.slice(0, -4); // Survex includes omit the .svx extension
        kind = vscode.CompletionItemKind.File;
      } else {
        continue;
      }
      const item = new vscode.CompletionItem(label, kind);
      item.detail = entry.isDirectory() ? "directory" : "Survex file";
      items.push(item);
    }
  } catch (e) {
    // directory not readable
  }
  return items;
}

/**
 * Candidate absolute index names for a station word at a position in
 * `document`: the word qualified by the enclosing *begin path, that name
 * prefixed with each of the file's include-chain prefixes (from the include
 * graph), and the raw word.
 */
function stationNameCandidates(index, document, line, word) {
  const out = [];
  const push = (n) => {
    if (n && !out.includes(n)) out.push(n);
  };
  const stack = beginStackAt(document.getText(), line).filter(Boolean);
  const localQualified = stack.length > 0 ? stack.join(".") + "." + word : word;
  push(localQualified);
  push(word);
  const docKey = document.uri.toString();
  const prefixes = (index.absPrefixes && index.absPrefixes.get(docKey)) || new Set([""]);
  for (const p of prefixes) {
    push(p ? p + "." + localQualified : localQualified);
  }
  return out;
}

/**
 * Find all indexed locations for the station word at `position`.
 * Exact matches on absolute (include-chain-qualified) names first — e.g.
 * `161.entrance.6` referenced from 161.svx resolves to the same point as
 * `entrance.6` defined in the included entrance.svx — then a suffix match
 * over all absolute names as a last-resort fallback.
 */
function findStationLocations(index, document, position) {
  const line = document.lineAt(position.line).text;
  const word = wordAt(line, position.character);
  if (!word || word.word.startsWith("*")) return null;
  index.ensureGraph();
  const candidates = stationNameCandidates(index, document, position.line, word.word);
  const seen = new Set();
  const locations = [];
  const addName = (name) => {
    for (const loc of index.getStationLocations(name)) {
      const key = loc.uri.toString() + ":" + loc.line;
      if (!seen.has(key)) {
        seen.add(key);
        locations.push(loc);
      }
    }
  };
  for (const c of candidates) addName(c);
  if (locations.length === 0) {
    // last-resort fallback: suffix match over all absolute station names
    for (const name of index.absoluteStationNames()) {
      for (const c of candidates) {
        if (name !== c && (name.endsWith("." + c) || c.endsWith("." + name))) {
          addName(name);
          break;
        }
      }
    }
  }
  return { word: word.word, locations };
}

function makeDefinitionProvider(index) {
  return vscode.languages.registerDefinitionProvider("survex", {
    async provideDefinition(document, position) {
      const line = document.lineAt(position.line).text;
      const ctx = commandAt(line, position.character);
      const word = wordAt(line, position.character);
      if (!word) return null;

      // Ctrl+Click on *include path → open the referenced file
      if (ctx && ctx.cmd === "include") {
        const target = resolveInclude(document.uri.fsPath, word.word.replace(/^["']|["']$/g, ""));
        if (target) {
          return new vscode.Location(vscode.Uri.file(target), new vscode.Position(0, 0));
        }
        return null;
      }

      // Ctrl+Click on a station name → go to its first definition/usage
      await index.ensureScanned();
      const found = findStationLocations(index, document, position);
      if (found && found.locations.length > 0) {
        const first = found.locations[0];
        return new vscode.Location(first.uri, new vscode.Range(first.line, 0, first.line, 0));
      }
      return null;
    },
  });
}

/** Resolve a Survex *include path to an actual file on disk. */
function resolveInclude(fromFile, includePath) {
  const exists = (p) => {
    try {
      return fs.statSync(p).isFile();
    } catch (e) {
      return false;
    }
  };
  const roots = (vscode.workspace.workspaceFolders || []).map((f) => f.uri.fsPath);
  return resolveIncludePath(fromFile, includePath, { exists, roots });
}

function makeReferenceProvider(index) {
  return vscode.languages.registerReferenceProvider("survex", {
    async provideReferences(document, position, context) {
      await index.ensureScanned();
      const found = findStationLocations(index, document, position);
      if (!found) return null;
      return found.locations.map(
        (loc) => new vscode.Location(loc.uri, new vscode.Range(loc.line, 0, loc.line, 0))
      );
    },
  });
}

/**
 * Hover on a command keyword (e.g. `*fix`) shows its signature and a short
 * description, from COMMAND_DOCS (SPEC.md section 2).
 */
function makeHoverProvider() {
  return vscode.languages.registerHoverProvider("survex", {
    provideHover(document, position) {
      const line = document.lineAt(position.line).text;
      const ctx = commandAt(line, position.character);
      if (!ctx) return null;
      const word = wordAt(line, position.character);
      // only when hovering the command keyword itself, not its arguments
      if (!word || word.word.toLowerCase() !== "*" + ctx.cmd) return null;
      const doc = COMMAND_DOCS[ctx.cmd];
      if (!doc) return null;
      const md = new vscode.MarkdownString();
      md.appendMarkdown("```\n" + doc.signature + "\n```\n\n" + doc.doc + "\n");
      return new vscode.Hover(md, new vscode.Range(position.line, word.start, position.line, word.end));
    },
  });
}

function makeSymbolProvider() {
  return vscode.languages.registerDocumentSymbolProvider("survex", {
    provideDocumentSymbols(document) {
      const result = scanText(document.getText());
      const symbols = [];
      const beginStack = [];
      // Re-scan to build a symbol tree matching *begin/*end nesting
      const lines = document.getText().split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        const raw = lines[i];
        const cidx = raw.indexOf(";");
        const line = (cidx >= 0 ? raw.slice(0, cidx) : raw).trim();
        const m = line.match(/^\*([a-zA-Z]+)\s*(.*)$/i);
        if (!m) continue;
        const cmd = m[1].toLowerCase();
        if (cmd === "begin") {
          const name = m[2].trim().split(/\s+/)[0] || "(unnamed)";
          const range = new vscode.Range(i, 0, i, raw.length);
          const sym = new vscode.DocumentSymbol(
            name,
            "survey",
            vscode.SymbolKind.Namespace,
            range,
            range
          );
          if (beginStack.length > 0) {
            beginStack[beginStack.length - 1].children.push(sym);
          } else {
            symbols.push(sym);
          }
          beginStack.push(sym);
        } else if (cmd === "end") {
          const sym = beginStack.pop();
          if (sym) {
            // Extend range to the *end line
            sym.range = new vscode.Range(sym.range.start.line, 0, i, raw.length);
          }
        }
      }
      return symbols;
    },
  });
}

// ─── Activation ─────────────────────────────────────────────────

function activate(context) {
  const index = new WorkspaceIndex();

  context.subscriptions.push(makeCompletionProvider(index));
  context.subscriptions.push(makeDefinitionProvider(index));
  context.subscriptions.push(makeReferenceProvider(index));
  context.subscriptions.push(makeSymbolProvider());
  context.subscriptions.push(makeHoverProvider());

  // Live re-index of open documents (debounced) — no save needed
  const pending = new Map(); // uri string -> timeout id
  context.subscriptions.push(
    vscode.workspace.onDidChangeTextDocument((e) => {
      if (e.document.languageId !== "survex") return;
      const key = e.document.uri.toString();
      clearTimeout(pending.get(key));
      pending.set(
        key,
        setTimeout(() => {
          pending.delete(key);
          index.updateDocument(e.document.uri, e.document.getText());
        }, 250)
      );
    })
  );

  // Re-index on save (picks up the on-disk state)
  context.subscriptions.push(
    vscode.workspace.onDidSaveTextDocument((doc) => {
      if (doc.languageId === "survex") index.updateDocument(doc.uri, doc.getText());
    })
  );

  // Index files created/changed/deleted on disk that are not open in an editor
  // (open documents are handled by the text-document listeners above).
  const isOpen = (uri) =>
    vscode.workspace.textDocuments.some((d) => d.uri.toString() === uri.toString());
  const reindexFile = async (uri) => {
    if (isOpen(uri)) return;
    try {
      const buf = await vscode.workspace.fs.readFile(uri);
      index.updateDocument(uri, Buffer.from(buf).toString("utf8"));
    } catch (e) {
      // unreadable — ignore
    }
  };
  const watcher = vscode.workspace.createFileSystemWatcher("**/*.svx");
  context.subscriptions.push(watcher);
  watcher.onDidCreate(reindexFile);
  watcher.onDidChange(reindexFile);
  watcher.onDidDelete((uri) => index.removeDocument(uri.toString()));

  // Initial scan (async, non-blocking)
  index.ensureScanned();
}

function deactivate() {}

module.exports = { activate, deactivate };
