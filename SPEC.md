# Survex `.svx` Data File Format — Specification

Collected from the [official Survex manual](https://survex.com/docs/manual/datafile.htm)
and validated against real-world files. This document drives the VS Code extension
in this repository (grammar + language intelligence).

---

## 1. Lexical structure

### 1.1 Lines
- Files are plain text, UTF-8 or ASCII. CRLF and LF line endings both occur.
- The last line need not be terminated by a newline.
- **Blank lines** (only whitespace) are ignored, except in interleaved data where
  a blank line ends the current traverse.

### 1.2 Fields
- All fields on a line are separated by at least one **BLANK** character
  (space or tab — configurable via `*set blank`).
- A field is any run of non-BLANK characters.
- **Any character** may appear in a field — including quotes, slashes, asterisks —
  except:
  - `;` starts a comment (see below), so it cannot be part of a field.
  - A leading `*` at the start of a line marks a command (see below).
- The valid character set for *station names* specifically is configurable via
  `*set names` (default: alphanumerics plus `_` and `-`), and the hierarchical
  separator via `*set separator` (default: `.`).

### 1.3 Comments
- `;` anywhere on a line starts a comment that runs to end of line.
- Full-line comments start with `;` as the first non-whitespace character.

### 1.4 Commands
- A line whose first non-whitespace character is `*` is a command.
- Syntax: `*<keyword> <args...>` — keyword is case-insensitive (`*begin`, `*BEGIN`, `*Begin`).
- A `*` appearing mid-line (not at line start) is an ordinary character.

### 1.5 Quoted strings
- Double quotes delimit strings that may contain spaces: `*title "Example Cave"`,
  `*cs custom "+proj=tmerc ..."`.
- Inside data lines, quoted tokens are just fields that happen to contain quotes.

### 1.6 Anonymous stations
- With the default separator `.`, the tokens `.`, `..`, `...` are anonymous stations.
  Each occurrence is a **distinct unnamed point**:
  - `..` = anonymous wall point at the end of an implicit splay.
  - `.` = anonymous non-wall splay point.
  - `...` = third type of anonymous station.
- `*alias station - ..` maps the omit character `-` to `..`, so `-` in a station
  position also means an anonymous splay.

### 1.7 Omit marker
- `-` as a standalone field means "omitted" (default; configurable via `*set omit`).
- Distinct from anonymous stations unless aliased.

### 1.8 Numbers
- Integer or decimal, optional sign: `1825`, `-7.2`, `+180`, `0.00`, `2.90432`.
- Dates use `YYYY.MM.DD`, `YYYY-MM-DD`, or ranges `YYYY.MM.DD-YYYY.MM.DD`.

---

## 2. Commands

All commands are case-insensitive. Arguments are whitespace-separated fields.

### 2.1 Survey structure

| Command | Syntax | Notes |
|---|---|---|
| `*begin` | `*begin <survey-name>` | Opens a named survey block; stations inside are hierarchically qualified (`survey.station`). May nest. |
| `*end` | `*end <survey-name>` | Closes the matching `*begin`. The name should match the innermost open `*begin`. |

### 2.2 File inclusion

| Command | Syntax | Notes |
|---|---|---|
| `*include` | `*include <path>` | Path relative to the including file's directory. `.svx` extension is implicit (append if missing). May reference directories or files without extension. |

### 2.3 Data declaration

| Command | Syntax | Notes |
|---|---|---|
| `*data` | `*data <style> <field1> <field2> ...` | Declares the format of subsequent data lines. |
| `*data` | `*data` (no args) | Restart current format (e.g. new passage tube). |
| `*data` | `*data default` | Reset to default format. |
| `*data` | `*data ignore` | Ignore subsequent data lines. |

**Styles:** `normal` (alias `topofil`), `diving`, `cartesian`, `cylpolar`, `nosurvey`, `passage`.

**Fields** (ordering is user-defined per `*data`):
`from`, `to`, `station`, `newline`, `tape`, `length`, `compass`, `bearing`,
`clino`, `gradient`, `depth`, `depthchange`, `left`, `right`, `up`, `down`,
`dx`, `dy`, `dz`, `easting`, `northing`, `altitude`,
`backcompass`, `backbearing`, `backclino`, `backtape`,
`ignore`, `ignoreall`, `noteall`, `flags`, `comment`, `omit`.

**Station fields** are only `from`, `to`, `station`. All other fields (tape,
compass, depth, LRUD, coordinates) are measurements, not stations.

**`newline`** is a marker that consumes no value: when the field pointer reaches
it, the remaining fields continue on the next line (interleaved format). A blank
line ends the traverse and resets the field pointer to 0.

Example interleaved formats:
```
*data diving station depth newline tape compass
1 -13.3          <- station=1, depth=-13.3; newline -> next line continues
 9.45 311       <- tape=9.45, compass=311 (no station here)
2 -19.0
```

### 2.4 Station commands

| Command | Syntax | Notes |
|---|---|---|
| `*equate` | `*equate <station> <station> [<station> ...]` | Two or more stations; all are the same point. |
| `*fix` | `*fix <station> [reference] <easting> <northing> <altitude>` | Fixes a station at coordinates. `reference` = lat/long reference point. Only arg 0 is a station. |
| `*export` | `*export <station> [<station> ...]` | Exports one or more stations from the current survey. |
| `*entrance` | `*entrance <station>` | Marks a single station as a cave entrance. |

### 2.5 Metadata

| Command | Syntax | Notes |
|---|---|---|
| `*title` | `*title "<text>"` | Survey title. |
| `*copyright` | `*copyright <text>` | Copyright notice. |
| `*date` | `*date YYYY.MM.DD[-YYYY.MM.DD]` | Survey date or date range. |
| `*team` | `*team "<name>" <role> ...` | Team member with role(s). Roles: `compass`, `clino`, `tape`, `notes`, `instruments`, `pda`, `back`, etc. |
| `*instrument` | `*instrument "<desc>"` | Instrument description. |
| `*ref` | `*ref <logbook-ref>` | Logbook reference, e.g. `*ref 2015#36`. |
| `*declination` | `*declination <value> degrees` or `*declination auto <lon> <lat> <alt>` | Magnetic declination. |
| `*require` | `*require <version>` | Minimum Survex version, e.g. `*require 1.4.13`. |

### 2.6 Units and calibration

| Command | Syntax | Notes |
|---|---|---|
| `*units` | `*units <quantity> <unit>` | e.g. `*units tape meters`, `*units compass degrees`. Quantities: `tape`, `compass`, `clino`, `bearing`, `gradient`, `length`, `depth`, etc. Units: `meters`, `metres`, `feet`, `yards`, `degrees`, `gradians`, `gon`, `percent`, etc. |
| `*calibrate` | `*calibrate <instrument> <correction>` | e.g. `*calibrate compass -1.39`, `*calibrate tape +0.10`, `*calibrate clino 0`. Instruments: `compass`, `clino`, `tape`, `declination`. |
| `*sd` | `*sd <quantity> [<sub>] <value> <unit>` | Standard deviation, e.g. `*sd compass backcompass 1.5 degrees`. |

### 2.7 Coordinate systems

| Command | Syntax | Notes |
|---|---|---|
| `*cs` | `*cs <system>` | Input coordinate system. |
| `*cs out` | `*cs out <system>` | Output coordinate system. |

Systems: `EPSG:<code>`, `UTM<zone>[N|S]`, `long-lat`, `custom "<proj string>"`,
`file "<prj file>"`, named systems like `UTM33N`.

### 2.8 Flags

| Command | Syntax | Notes |
|---|---|---|
| `*flags` | `*flags [not] <flag>` | Flags: `duplicate`, `approximate`, `surface`, `spread`, `continued`, `rough`. |

### 2.9 Configuration

| Command | Syntax | Notes |
|---|---|---|
| `*set names` | `*set names <chars>` | Allowed extra characters in station names (replaces previous set). |
| `*set separator` | `*set separator <char>` | Hierarchical separator (default `.`). |
| `*set decimal` | `*set decimal <char>` | Decimal point character (default `.`). |
| `*set blank` | `*set blank <chars>` | Field separator characters. |
| `*set omit` | `*set omit <char>` | Omit character (default `-`). |
| `*case` | `*case preserve` / `*case uppercase` / `*case lowercase` | Case handling for names. |
| `*alias` | `*alias station - ..` | Alias `-` to anonymous station `..`. Scoped to `*begin`/`*end`. |
| `*prefix` | `*prefix <name>` | Prefix for station names. |
| `*infer` | `*infer exports on` / `*infer exports off` | Auto-infer exports. |

---

## 3. Station naming

- Hierarchical: `survey.subsurvey.station` using the separator (default `.`).
- Example: station `6` in survey `entrance` of cave `161` → `161.entrance.6`.
- Station names may contain any non-BLANK, non-`;` character; the default allowed
  extra characters beyond alphanumerics are `_` and `-` (configurable via `*set names`).
- Names may be any length; `*truncate` can limit significance.
- `*case` can force upper/lowercase.

---

## 4. Data lines

- Non-command, non-blank, non-comment lines are data lines.
- Fields are consumed according to the most recent `*data` declaration (see 2.3).
- Only `from`/`to`/`station` fields are station names; everything else is a
  measurement or flag.
- `..` / `.` / `...` in a station field = anonymous splay point.
- `-` as a standalone field = omitted value.

---

## 5. Extension implementation notes

These rules are what the VS Code extension's grammar (`syntaxes/survex.tmLanguage.json`)
and providers (`extension.js`, `scanner.js`) implement:

- Grammar field token: `[^\s;]+` (any non-whitespace, non-comment character).
- Leading `*` = command; `;` anywhere = comment.
- Anonymous stations: `...`, `..`, standalone `.` with word-boundary lookarounds.
- Omit: standalone `-` with lookarounds (so `-7.2` is a negative number, not omit).
- Numbers: `[+-]?\d+(\.\d+)?` anchored to field boundaries (followed by whitespace,
  `;`, or EOL) so `1623/33/33` is one token, and `1.2.3` is a station, not `1.2`+`.3`.
- Scanner is `*data`-format-aware: tracks the field list and a field pointer;
  `newline` consumes no value; only `from`/`to`/`station` positions yield stations.
- Station names are qualified with the enclosing `*begin` path, joined by the
  current `*set separator` (default `.`) — names containing the separator are
  prefixed too (e.g. `entrance.6` inside `*begin 161` is `161.entrance.6`).
- `*set separator` / `*set blank` / `*set omit` are tracked; together with the
  `*data` format they are scoped by `*begin`/`*end` (snapshot/restore).
- `*data ignore` skips data lines until the next `*data` or the end of the
  enclosing `*begin`/`*end` block.
- `*fix` parses only arg 0 as a station — `reference` and coordinates are not
  stations. `*equate`/`*export`/`*entrance` treat every argument as a station
  (numeric station names are legal).
- Fields may be double-quoted to contain blanks (`*equate "a b" c`).
- `*end` completion uses the `*begin`/`*end` stack computed from lines strictly
  *before* the cursor line.
- Cross-file references are resolved through the `*include` graph: every
  `*include` is resolved to an absolute path (relative to the includer,
  `.svx` appended, then workspace roots), the graph is walked down from each
  root file (files nothing includes), carrying the `*begin` prefix in force at
  each include line. Stations then have absolute, cavern-style names (e.g.
  `entrance.6` in `entrance.svx` = `161.entrance.6` when included from
  `*begin 161` in `161.svx`); a file on several include chains gets one name
  per chain, all unioned at lookup. Include cycles are cut; diamonds allowed.
- Definition/reference lookup tries exact absolute names (current file's
  prefixes × `*begin`-qualified word, plus the raw word), with a suffix match
  over all absolute names only as a last-resort fallback.
- Limitation: settings carried across `*include` boundaries (`*set`, `*data`
  state) are not simulated — each file is scanned with its own settings.
- Completion argument-index logic: `*fix` arg 0 = stations, arg 1 = `reference`,
  arg 2+ = nothing; `*equate`/`*export` = stations at any position;
  `*entrance` = station at arg 0 only.
- `*include` completion is path-aware: a partial token with `/` lists the
  referenced subdirectory; labels are relative to the current file with the
  `.svx` extension stripped.
