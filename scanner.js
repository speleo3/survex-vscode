// Scanner: parse Survex .svx file text into structured data.
// Pure functions — no vscode dependency, easy to test.

const path = require("path");

const DEFAULT_FIELDS = ["from", "to", "tape", "compass", "clino"];

/** All Survex commands (lowercase), used for completion and hover docs. */
const COMMANDS = [
  "begin", "end", "data", "include", "equate", "fix",
  "cs", "date", "team", "title", "units", "calibrate",
  "declination", "flags", "export", "entrance", "infer",
  "require", "sd", "set", "case", "alias", "prefix",
  "ref", "copyright", "instrument",
];

/**
 * Hover documentation per command (from SPEC.md section 2).
 * signature is shown in a code block; doc is Markdown.
 */
const COMMAND_DOCS = {
  begin: { signature: "*begin <survey-name>", doc: "Opens a named survey block; stations inside are hierarchically qualified (`survey.station`). May nest." },
  end: { signature: "*end <survey-name>", doc: "Closes the matching `*begin`." },
  data: { signature: "*data <style> <field1> <field2> ...", doc: "Declares the format of subsequent data lines. Styles: `normal`, `diving`, `passage`, `cartesian`, `cylpolar`, `nosurvey`. Bare `*data` restarts the current format, `*data default` resets to the default, `*data ignore` skips data lines. Fields: `from`, `to`, `station`, `newline`, `tape`, `length`, `compass`, `bearing`, `clino`, `gradient`, `depth`, `depthchange`, `left`, `right`, `up`, `down`, `dx`, `dy`, `dz`, `easting`, `northing`, `altitude`, `backcompass`, `backbearing`, `backclino`, `backtape`, `ignore`, `ignoreall`, `noteall`, `flags`, `comment`, `omit`." },
  include: { signature: "*include <path>", doc: "Includes another file. Path is relative to this file's directory; `.svx` is appended if missing." },
  equate: { signature: "*equate <station> <station> [<station> ...]", doc: "All listed stations are the same point." },
  fix: { signature: "*fix <station> [reference] <easting> <northing> <altitude>", doc: "Fixes a station at coordinates. `reference` marks a lat/long reference point." },
  export: { signature: "*export <station> [<station> ...]", doc: "Exports stations from the current survey." },
  entrance: { signature: "*entrance <station>", doc: "Marks a station as a cave entrance." },
  title: { signature: '*title "<text>"', doc: "Survey title." },
  copyright: { signature: "*copyright <text>", doc: "Copyright notice." },
  date: { signature: "*date YYYY.MM.DD[-YYYY.MM.DD]", doc: "Survey date or date range (ISO `YYYY-MM-DD` also accepted)." },
  team: { signature: '*team "<name>" <role> ...', doc: "Team member with role(s): `compass`, `clino`, `tape`, `notes`, `instruments`, `pda`, `back`, ..." },
  instrument: { signature: '*instrument "<desc>"', doc: "Instrument description." },
  ref: { signature: "*ref <logbook-ref>", doc: "Logbook reference, e.g. `*ref 2015#36`." },
  declination: { signature: "*declination <value> degrees | *declination auto <lon> <lat> <alt>", doc: "Magnetic declination." },
  require: { signature: "*require <version>", doc: "Minimum Survex version, e.g. `*require 1.4.13`." },
  units: { signature: "*units <quantity> <unit>", doc: "e.g. `*units tape meters`. Quantities: `tape`, `compass`, `clino`, `bearing`, `gradient`, `length`, `depth`, ... Units: `meters`, `metres`, `feet`, `yards`, `degrees`, `gradians`, `percent`, ..." },
  calibrate: { signature: "*calibrate <instrument> <correction>", doc: "e.g. `*calibrate compass -1.39`, `*calibrate tape +0.10`. Instruments: `compass`, `clino`, `tape`, `declination`." },
  sd: { signature: "*sd <quantity> [<sub>] <value> <unit>", doc: "Standard deviation, e.g. `*sd compass backcompass 1.5 degrees`." },
  cs: { signature: "*cs <system> | *cs out <system>", doc: "Input / output coordinate system: `EPSG:<code>`, `UTM<zone>[N|S]`, `long-lat`, `custom \"<proj string>\"`, `file \"<prj file>\"`." },
  flags: { signature: "*flags [not] <flag>", doc: "Flags: `duplicate`, `approximate`, `surface`, `spread`, `continued`, `rough`." },
  set: { signature: "*set names|separator|decimal|blank|omit <chars>", doc: "Configures allowed name characters, the hierarchy separator (default `.`), the decimal point, field blank characters, and the omit character (default `-`)." },
  case: { signature: "*case preserve|uppercase|lowercase", doc: "Case handling for station names." },
  alias: { signature: "*alias station - ..", doc: "Maps `-` to the anonymous station `..`. Scoped to `*begin`/`*end`." },
  prefix: { signature: "*prefix <name>", doc: "Prefix for station names (deprecated — use `*begin`)." },
  infer: { signature: "*infer exports on|off", doc: "Auto-infer exports." },
};

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Strip surrounding quotes from a token. */
function unquote(tok) {
  return tok.replace(/^["']|["']$/g, "");
}

/**
 * Split a line into fields. A field is a run of non-BLANK characters; double
 * quotes group blanks into a single field (quote characters stay on the token
 * and are stripped by consumers via `unquote`).
 * @param {string} s
 * @param {Set<string>} blanks - the current BLANK characters (*set blank)
 */
function splitFields(s, blanks) {
  const out = [];
  let cur = "";
  let inQuote = false;
  for (const ch of s) {
    if (ch === '"') {
      inQuote = !inQuote;
      cur += ch;
    } else if (!inQuote && blanks.has(ch)) {
      if (cur) {
        out.push(cur);
        cur = "";
      }
    } else {
      cur += ch;
    }
  }
  if (cur) out.push(cur);
  return out;
}

/**
 * Scan a single document's text.
 *
 * Data-format aware: tracks the current *data field list and only extracts
 * station names from `from`/`to`/`station` positions, respecting `newline`.
 * Station names are qualified with the enclosing *begin path (joined by the
 * current *set separator). *set separator/blank/omit and the *data format are
 * scoped by *begin/*end (snapshot/restore).
 *
 * @param {string} text - raw file content
 * @returns {{
 *   surveys:   Array<{name: string, line: number}>,
 *   stations:  Map<string, number[]>,  // *begin-qualified name -> 0-based line numbers
 *   stationTokens: Set<string>,        // raw station tokens as written (for completion)
 *   includes:  Array<{path: string, line: number, prefix: string}>,
 *   quantities: Array<{name: string, line: number}>,
 *   dataBlocks: Array<{line: number, style: string}>,
 * }}
 */
function scanText(text) {
  const lines = text.split(/\r?\n/);
  const surveys = [];
  const stations = new Map();
  const stationTokens = new Set();
  const includes = [];
  const quantities = [];
  const dataBlocks = [];

  const beginStack = [];    // open *begin names ("" for an unnamed *begin)
  const settingsStack = []; // per-*begin snapshot of settings + data format
  let separator = ".";                  // *set separator
  let omit = "-";                       // *set omit
  let blanks = new Set([" ", "\t"]);    // *set blank

  let currentFields = DEFAULT_FIELDS.slice();
  let fieldPtr = 0;         // position within currentFields for the next data value
  let dataIgnored = false;  // *data ignore

  // A token made solely of separator chars (., .., ... with the default
  // separator) is an anonymous station, not a name.
  const isAnonymous = (tok) => new RegExp("^" + escapeRe(separator) + "+$").test(tok);

  /** Qualify a station/survey name with the current *begin path. */
  function qualified(name) {
    const prefix = beginStack.filter(Boolean).join(separator);
    return prefix ? prefix + separator + name : name;
  }

  function addStation(name, line) {
    const clean = unquote(name);
    if (!clean || clean === omit || isAnonymous(clean)) return;
    stationTokens.add(clean);
    const q = qualified(clean);
    if (!stations.has(q)) stations.set(q, []);
    stations.get(q).push(line);
  }

  function snapshotSettings() {
    return {
      separator,
      omit,
      blanks: new Set(blanks),
      currentFields: currentFields.slice(),
      fieldPtr,
      dataIgnored,
    };
  }

  function restoreSettings(s) {
    separator = s.separator;
    omit = s.omit;
    blanks = s.blanks;
    currentFields = s.currentFields;
    fieldPtr = s.fieldPtr;
    dataIgnored = s.dataIgnored;
  }

  function setDataFormat(fieldNames) {
    currentFields = fieldNames;
    fieldPtr = 0;
    dataIgnored = false;
  }

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const commentIdx = raw.indexOf(";");
    const line = commentIdx >= 0 ? raw.slice(0, commentIdx) : raw;
    const trimmed = line.trim();

    const cmdMatch = trimmed.match(/^\*([a-zA-Z]+)\s*(.*)$/i);
    if (cmdMatch) {
      const cmd = cmdMatch[1].toLowerCase();
      const fields = splitFields(cmdMatch[2], blanks);

      switch (cmd) {
        case "begin": {
          const name = fields.length > 0 ? unquote(fields[0]) : "";
          if (name) surveys.push({ name: qualified(name), line: i });
          settingsStack.push(snapshotSettings());
          beginStack.push(name);
          break;
        }
        case "end": {
          beginStack.pop();
          const s = settingsStack.pop();
          if (s) restoreSettings(s);
          break;
        }
        case "include": {
          if (fields.length > 0) {
            // prefix = the *begin path in force at the include line, so the
            // include graph can qualify the included file's stations absolutely
            includes.push({
              path: unquote(fields[0]),
              line: i,
              prefix: beginStack.filter(Boolean).join(separator),
            });
          }
          break;
        }
        case "equate":
        case "export":
        case "entrance": {
          // Every argument is a station (numeric station names are legal).
          for (const p of fields) addStation(p, i);
          break;
        }
        case "fix": {
          // *fix <station> [reference] <easting> <northing> <altitude>
          // Only arg 0 is a station; "reference" and coordinates are not.
          if (fields.length > 0) addStation(fields[0], i);
          break;
        }
        case "sd": {
          if (fields.length > 0) quantities.push({ name: unquote(fields[0]), line: i });
          break;
        }
        case "set": {
          const what = (fields[0] || "").toLowerCase();
          if (what === "separator" && fields[1]) separator = unquote(fields[1]);
          else if (what === "omit" && fields[1]) omit = unquote(fields[1]);
          else if (what === "blank") {
            const v = unquote(fields.slice(1).join(""));
            if (v) blanks = new Set([...v]);
          }
          // *set names / *set decimal: not needed for scanning
          break;
        }
        case "data": {
          if (fields.length === 0) {
            fieldPtr = 0; // *data — restart current format
            dataIgnored = false;
            break;
          }
          const style = unquote(fields[0]).toLowerCase();
          dataBlocks.push({ line: i, style });
          if (style === "default") {
            setDataFormat(DEFAULT_FIELDS.slice());
          } else if (style === "ignore") {
            // Ignore survey data until the next *data or the enclosing *end
            // (the latter via the settings snapshot/restore above).
            dataIgnored = true;
            fieldPtr = 0;
          } else if (fields.length > 1) {
            setDataFormat(fields.slice(1).map((f) => unquote(f).toLowerCase()));
          } else {
            fieldPtr = 0; // style only — keep previous ordering
            dataIgnored = false;
          }
          break;
        }
      }
    } else if (trimmed.length === 0) {
      // Blank line ends the current interleaved traverse
      fieldPtr = 0;
    } else if (dataIgnored) {
      // *data ignore — survey data lines are skipped
    } else {
      // Data line: consume values according to the current *data format.
      // `newline` consumes no value — remaining fields continue on the next line.
      const values = splitFields(trimmed, blanks);
      let vi = 0;
      while (fieldPtr < currentFields.length) {
        const fieldName = currentFields[fieldPtr];
        if (fieldName === "newline") {
          fieldPtr++;
          break;
        }
        if (vi >= values.length) break;
        if (fieldName === "from" || fieldName === "to" || fieldName === "station") {
          addStation(values[vi], i);
        }
        vi++;
        fieldPtr++;
      }
      if (fieldPtr >= currentFields.length) fieldPtr = 0;
    }
  }

  return { surveys, stations, stationTokens, includes, quantities, dataBlocks };
}

/**
 * Compute the *begin/*end stack state *before* a given line (0-based).
 * I.e. which survey blocks are open when the given line starts.
 * Used for *end auto-completion: the cursor's own *end must not pop the stack.
 * @param {string} text
 * @param {number} lineNumber
 * @returns {string[]}
 */
function beginStackAt(text, lineNumber) {
  const lines = text.split(/\r?\n/);
  const stack = [];
  const upto = Math.min(lineNumber, lines.length);
  for (let i = 0; i < upto; i++) {
    const raw = lines[i];
    const cidx = raw.indexOf(";");
    const line = (cidx >= 0 ? raw.slice(0, cidx) : raw).trim();
    const m = line.match(/^\*([a-zA-Z]+)\s*(.*)$/i);
    if (!m) continue;
    const cmd = m[1].toLowerCase();
    if (cmd === "begin") {
      const name = m[2].trim().split(/\s+/)[0] || "";
      stack.push(name);
    } else if (cmd === "end") {
      stack.pop();
    }
  }
  return stack;
}

/**
 * Find the field at a given character position in a line.
 * Fields are runs of non-whitespace, non-';' characters; double quotes group
 * blanks into one field. Returns null when the cursor is on whitespace, in a
 * comment, or past end of line.
 */
function wordAt(lineText, character) {
  if (character > lineText.length) character = lineText.length;
  const commentIdx = lineText.indexOf(";");
  const limit = commentIdx >= 0 ? commentIdx : lineText.length;
  if (character > limit) return null;
  const fields = [];
  let cur = "";
  let start = 0;
  let inQuote = false;
  for (let i = 0; i < limit; i++) {
    const ch = lineText[i];
    if (ch === '"') {
      inQuote = !inQuote;
      if (!cur) start = i;
      cur += ch;
    } else if (!inQuote && /\s/.test(ch)) {
      if (cur) {
        fields.push({ word: cur, start, end: i });
        cur = "";
      }
    } else {
      if (!cur) start = i;
      cur += ch;
    }
  }
  if (cur) fields.push({ word: cur, start, end: limit });
  for (const f of fields) {
    if (character >= f.start && character <= f.end) return f;
  }
  return null;
}

/**
 * Get the command context at a position (null when the line is not a command).
 */
function commandAt(lineText, character) {
  const commentIdx = lineText.indexOf(";");
  const line = commentIdx >= 0 ? lineText.slice(0, commentIdx) : lineText;
  const trimmed = line.trimStart();
  if (!trimmed.startsWith("*")) return null;
  const m = trimmed.match(/^\*([a-zA-Z]+)\s*(.*)$/i);
  if (!m) return null;
  const cmd = m[1].toLowerCase();
  return { cmd };
}

/**
 * Resolve a Survex *include path to an absolute file path.
 * Rules: relative to the including file's directory; `.svx` is appended if
 * missing; falls back to the workspace roots. `opts.exists` is injected so
 * this stays pure/testable.
 * @returns {string|null} absolute path, or null if nothing matches
 */
function resolveIncludePath(fromFile, rawPath, opts = {}) {
  const dir = path.dirname(fromFile);
  const candidates = [
    path.resolve(dir, rawPath + ".svx"),
    path.resolve(dir, rawPath),
  ];
  for (const root of opts.roots || []) {
    candidates.push(path.resolve(root, rawPath + ".svx"));
    candidates.push(path.resolve(root, rawPath));
  }
  for (const c of candidates) {
    try {
      if (opts.exists && opts.exists(c)) return c;
    } catch (e) {}
  }
  return null;
}

/**
 * Build the include graph from scanned entries.
 * @param {Map<string, {uri: any, result: object}>} entries - key = uri string
 * @param {(fromKey: string, rawPath: string) => string|null} resolve - maps an
 *   include path to an entry key (or null when unresolvable)
 * @returns {{forward: Map<string, Array<{to: string, prefix: string}>>,
 *            reverse: Map<string, Set<string>>, roots: string[]}}
 *   roots = files that no other file includes ("scanning up" for free).
 */
function buildIncludeGraph(entries, resolve) {
  const forward = new Map();
  const reverse = new Map();
  for (const [key, entry] of entries) {
    const edges = [];
    for (const inc of entry.result.includes) {
      const to = resolve(key, inc.path);
      if (to && to !== key && entries.has(to)) {
        edges.push({ to, prefix: inc.prefix || "" });
        if (!reverse.has(to)) reverse.set(to, new Set());
        reverse.get(to).add(key);
      }
    }
    forward.set(key, edges);
  }
  const roots = [];
  for (const key of entries.keys()) {
    if (!reverse.has(key) || reverse.get(key).size === 0) roots.push(key);
  }
  return { forward, reverse, roots };
}

/**
 * Walk the include graph down from each root ("scanning down"), carrying the
 * *begin prefix along each include edge. Returns the absolute prefix(es) of
 * every file: a file reachable via several chains (diamond includes) gets one
 * prefix per chain. Cycles are cut with a per-path visited set. Settings
 * carried across include boundaries are NOT simulated (each file is scanned
 * with its own settings) — full fidelity is future work.
 *
 * @param opts.visit(key, prefix, entry) optional callback per visited file
 * @returns {Map<string, Set<string>>} file key -> absolute prefixes
 */
function walkIncludeGraph(entries, graph, opts = {}) {
  const maxExpansions = opts.maxExpansions || 100000;
  const absPrefixes = new Map();
  let expansions = 0;

  function walk(key, prefix, pathVisited) {
    if (++expansions > maxExpansions) return;
    if (pathVisited.has(key)) return; // include cycle
    pathVisited.add(key);
    if (!absPrefixes.has(key)) absPrefixes.set(key, new Set());
    absPrefixes.get(key).add(prefix);
    if (opts.visit) opts.visit(key, prefix, entries.get(key));
    for (const edge of graph.forward.get(key) || []) {
      const childPrefix = prefix
        ? edge.prefix
          ? prefix + "." + edge.prefix
          : prefix
        : edge.prefix;
      walk(edge.to, childPrefix, pathVisited);
    }
    pathVisited.delete(key);
  }

  for (const root of graph.roots) walk(root, "", new Set());
  // files only reachable through cycles (no root) — treat each as its own root
  for (const key of entries.keys()) {
    if (!absPrefixes.has(key)) walk(key, "", new Set());
  }
  return absPrefixes;
}

/**
 * Materialize the absolute station map: every station qualified with the full
 * include-chain prefix — the same fully-qualified name Survex/cavern uses.
 * (For large workspaces prefer walkIncludeGraph + on-the-fly lookup.)
 * @returns {{absPrefixes: Map<string, Set<string>>,
 *            stations: Map<string, Array<{uri: any, line: number}>>}}
 */
function expandStations(entries, graph, opts = {}) {
  const stations = new Map();
  const absPrefixes = walkIncludeGraph(entries, graph, {
    maxExpansions: opts.maxExpansions,
    visit: (key, prefix, entry) => {
      if (!entry) return;
      for (const [localName, lines] of entry.result.stations) {
        const abs = prefix ? prefix + "." + localName : localName;
        if (!stations.has(abs)) stations.set(abs, []);
        for (const line of lines) stations.get(abs).push({ uri: entry.uri, line });
      }
    },
  });
  return { absPrefixes, stations };
}

module.exports = {
  scanText,
  beginStackAt,
  wordAt,
  commandAt,
  splitFields,
  unquote,
  DEFAULT_FIELDS,
  COMMANDS,
  COMMAND_DOCS,
  resolveIncludePath,
  buildIncludeGraph,
  walkIncludeGraph,
  expandStations,
};
