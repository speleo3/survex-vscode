// Tests for the pure scanner (no VS Code needed): npm test
const test = require("node:test");
const assert = require("node:assert");
const path = require("path");
const {
  scanText,
  beginStackAt,
  wordAt,
  commandAt,
  resolveIncludePath,
  buildIncludeGraph,
  expandStations,
  COMMANDS,
  COMMAND_DOCS,
} = require("../scanner");

test("every command has hover docs with a matching signature", () => {
  for (const cmd of COMMANDS) {
    const doc = COMMAND_DOCS[cmd];
    assert.ok(doc, `COMMAND_DOCS missing for *${cmd}`);
    assert.ok(doc.signature.toLowerCase().startsWith("*" + cmd), `signature for *${cmd} should start with the command`);
    assert.ok(doc.doc && doc.doc.length > 10, `doc for *${cmd} too short`);
  }
});

test("stations are qualified with the enclosing *begin path", () => {
  const r = scanText("*begin 161\n*begin entrance\n*data normal from to tape compass clino\n0 1 6.42 3 219.2\n*end entrance\n*end 161\n");
  assert.ok(r.stations.has("161.entrance.0"));
  assert.ok(r.stations.has("161.entrance.1"));
  assert.ok(!r.stations.has("0"), "unqualified name must not be indexed");
  assert.deepStrictEqual(r.surveys.map((s) => s.name), ["161", "161.entrance"]);
});

test("names containing the separator are still prefixed inside *begin", () => {
  const r = scanText("*begin 161\n*equate entrance.12 main.0\n*end 161\n");
  assert.ok(r.stations.has("161.entrance.12"));
  assert.ok(r.stations.has("161.main.0"));
  assert.ok(!r.stations.has("entrance.12"));
});

test("top-level references are not prefixed", () => {
  const r = scanText("*equate p161 161.entrance.0\n");
  assert.ok(r.stations.has("p161"));
  assert.ok(r.stations.has("161.entrance.0"));
});

test("*fix: only arg 0 is a station; 'reference' and coordinates are not", () => {
  const r = scanText("*fix p2026-jl-ms-01 reference 409951 5283034 1620\n*fix 0 34339 80515 1595.0\n");
  assert.deepStrictEqual([...r.stations.keys()].sort(), ["0", "p2026-jl-ms-01"]);
  assert.ok(!r.stations.has("reference"));
});

test("numeric station names in *equate are kept", () => {
  const r = scanText("*equate 210311182 210311190\n");
  assert.ok(r.stations.has("210311182"));
  assert.ok(r.stations.has("210311190"));
});

test("*data ignore skips data lines until the next *data or the enclosing *end", () => {
  // ignore issued at top level: persists through nested *begin/*end, ends at next *data
  const r = scanText(
    "*data normal from to tape compass clino\n1 2 3.0 4 5\n*data ignore\n9 8 7.0 6 5\n*begin sub\n7 6 1.0 2 3\n*end sub\n5 4 1.0 2 3\n*data normal from to tape compass clino\n3 4 1.0 2 3\n"
  );
  const names = [...r.stations.keys()];
  assert.ok(names.includes("1") && names.includes("2"));
  assert.ok(names.includes("3") && names.includes("4"), "data resumes after next *data");
  for (const n of ["9", "8", "7", "6", "5"]) assert.ok(!names.includes(n), `${n} must be ignored`);

  // ignore issued inside *begin: ends at the matching *end
  const r2 = scanText(
    "*data normal from to tape compass clino\n1 2 3 4 5\n*begin sub\n*data ignore\n9 8 7 6 5\n*end sub\n3 4 1 2 3\n"
  );
  const names2 = [...r2.stations.keys()];
  assert.ok(names2.includes("1") && names2.includes("2"));
  assert.ok(names2.includes("3") && names2.includes("4"), "ignore ends at enclosing *end");
  assert.ok(!names2.includes("9") && !names2.includes("8"));
});

test("interleaved *data with newline continues on the next line", () => {
  const r = scanText(
    "*begin gps\n*data cartesian station newline easting northing altitude\n0\n0 0 3.79\n1\n0 -2 2.9\n\n2\n0 0 0\n*end gps\n"
  );
  const names = [...r.stations.keys()];
  assert.deepStrictEqual(names.sort(), ["gps.0", "gps.1", "gps.2"]);
});

test("blank line ends an interleaved traverse", () => {
  // format: station newline tape compass — after a blank line the pointer resets
  const r = scanText("*data normal station newline tape compass clino\n1\n9.45 311\n\n2\n8.0 100\n");
  assert.ok(r.stations.has("1") && r.stations.has("2"));
});

test("omit marker and anonymous stations are not stations; -7.2 is a number", () => {
  const r = scanText("*data normal from to tape compass clino\n- 2 -7.2 180 0.00\n.. ... . 1.2.3 1623/33/33\n");
  const names = [...r.stations.keys()];
  assert.deepStrictEqual(names, ["2"]);
});

test("*set separator changes qualification and anonymous-station detection", () => {
  const r = scanText("*set separator :\n*begin a\n*data normal from to tape compass clino\n1 2 3 4 5\n:: 3 1 2 3\n*end a\n");
  assert.ok(r.stations.has("a:1") && r.stations.has("a:2") && r.stations.has("a:3"));
  assert.ok(!r.stations.has("::"), "anonymous station with custom separator");
});

test("quoted fields with spaces stay one token", () => {
  const r = scanText('*data normal from to tape compass clino noteall\n1 2 3.0 4 5 "Big chamber"\n*equate "a b" c\n');
  assert.ok(r.stations.has("1") && r.stations.has("2"));
  assert.ok(r.stations.has("a b"), "quoted station name with space");
  assert.ok(r.stations.has("c"));
});

test("beginStackAt excludes the cursor line", () => {
  const text = "*begin a\n*begin b\n*end b\n*end a\n"; // lines 0..3
  assert.deepStrictEqual(beginStackAt(text, 2), ["a", "b"]); // before line 2 (*end b)
  assert.deepStrictEqual(beginStackAt(text, 3), ["a"]); // before line 3 (*end a)
  assert.deepStrictEqual(beginStackAt(text, 4), []);
});

test("wordAt: fields, quotes, comments, whitespace", () => {
  const line = '*include "my file.svx" ; comment'; // " at 9, token 9..21, ; at 23
  assert.deepStrictEqual(wordAt(line, 10), { word: '"my file.svx"', start: 9, end: 22 });
  assert.deepStrictEqual(wordAt(line, 22), { word: '"my file.svx"', start: 9, end: 22 }); // cursor at end of token
  assert.strictEqual(wordAt(line, 23), null); // on the comment character
  assert.strictEqual(wordAt(line, 30), null); // inside comment
  assert.deepStrictEqual(wordAt("0\t1\t6.42", 0), { word: "0", start: 0, end: 1 });
});

test("commandAt", () => {
  assert.deepStrictEqual(commandAt("*fix foo 1 2 3", 6), { cmd: "fix" });
  assert.strictEqual(commandAt("1 2 3", 0), null);
  assert.deepStrictEqual(commandAt("*fix foo ; x", 12), { cmd: "fix" }); // comment stripped
});

// ─── Include graph + absolute qualification ───

/** Build a fake workspace: key = file name, resolve = same-directory lookup. */
function fakeWorkspace(files) {
  const entries = new Map();
  for (const [name, text] of Object.entries(files)) {
    entries.set(name, { uri: name, result: scanText(text) });
  }
  const resolve = (fromKey, rawPath) => (entries.has(rawPath + ".svx") ? rawPath + ".svx" : null);
  const graph = buildIncludeGraph(entries, resolve);
  const abs = expandStations(entries, graph);
  return { entries, graph, abs };
}

test("*include records the *begin prefix in force at the include line", () => {
  const r = scanText("*begin 161\n*include entrance\n*end 161\n*include top\n");
  assert.deepStrictEqual(r.includes, [
    { path: "entrance", line: 1, prefix: "161" },
    { path: "top", line: 3, prefix: "" },
  ]);
});

test("stations are qualified down the include chain from the root", () => {
  const { graph, abs } = fakeWorkspace({
    "161.svx": "*begin 161\n*equate entrance.6 2\n*include entrance\n*end 161\n",
    "entrance.svx": "*begin entrance\n*data normal from to tape compass clino\n6 7 1.0 2 3\n*end entrance\n",
  });
  assert.deepStrictEqual(graph.roots, ["161.svx"]);
  // station 6 in entrance.svx is 161.entrance.6 when included from 161.svx
  assert.ok(abs.stations.has("161.entrance.6"));
  assert.ok(abs.stations.has("161.entrance.7"));
  assert.ok(abs.stations.has("161.2")); // the equate arg inside *begin 161
  assert.deepStrictEqual([...abs.absPrefixes.get("entrance.svx")], ["161"]);
  // locations point at the right file/line: the *equate reference in 161.svx
  // and the data-line definition in entrance.svx
  assert.deepStrictEqual(abs.stations.get("161.entrance.6"), [
    { uri: "161.svx", line: 1 },
    { uri: "entrance.svx", line: 2 },
  ]);
});

test("diamond includes give a file one absolute name per chain", () => {
  const { abs } = fakeWorkspace({
    "root.svx": "*begin x\n*include a\n*end x\n*begin y\n*include b\n*end y\n",
    "a.svx": "*include c\n",
    "b.svx": "*include c\n",
    "c.svx": "*begin c\n*data normal from to tape compass clino\n1 2 1.0 2 3\n*end c\n",
  });
  assert.ok(abs.stations.has("x.c.1"), "via a");
  assert.ok(abs.stations.has("y.c.1"), "via b");
  assert.deepStrictEqual([...abs.absPrefixes.get("c.svx")].sort(), ["x", "y"]);
});

test("include cycles terminate", () => {
  const { abs } = fakeWorkspace({
    "a.svx": "*include b\n*begin a\n*data normal from to tape compass clino\n1 2 1 2 3\n*end a\n",
    "b.svx": "*include a\n*begin b\n*data normal from to tape compass clino\n3 4 1 2 3\n*end b\n",
  });
  assert.ok(abs.stations.has("a.1") && abs.stations.has("b.3"));
});

test("resolveIncludePath: .svx appended, relative to includer, then roots", () => {
  const dir = "/ws/cave";
  const exists = (p) => p === "/ws/cave/entrance.svx" || p === "/ws/other.svx";
  assert.strictEqual(resolveIncludePath(dir + "/161.svx", "entrance", { exists }), "/ws/cave/entrance.svx");
  assert.strictEqual(resolveIncludePath(dir + "/161.svx", "entrance.svx", { exists }), "/ws/cave/entrance.svx");
  assert.strictEqual(resolveIncludePath(dir + "/161.svx", "other", { exists, roots: ["/ws"] }), "/ws/other.svx");
  assert.strictEqual(resolveIncludePath(dir + "/161.svx", "missing", { exists }), null);
  assert.strictEqual(
    resolveIncludePath(dir + "/161.svx", "sub/dir/entrance", { exists: (p) => p === "/ws/cave/sub/dir/entrance.svx" }),
    path.resolve("/ws/cave/sub/dir/entrance.svx")
  );
});

// ─── Integration-style synthetic fixture ───

test("synthetic survey file end to end", () => {
  const text = [
    "; Example cave 161",
    "*equate p161 161.entrance.0",
    "*begin 161",
    '*title "Example Cave"',
    "*date 2024.05.11",
    "*data normal from to tape compass clino",
    "entrance.0  entrance.1  6.42  219.2  +3.0",
    "*include entrance",
    "*end 161",
    "",
  ].join("\n");
  const r = scanText(text);
  assert.deepStrictEqual(r.surveys.map((s) => s.name), ["161"]);
  assert.deepStrictEqual(r.includes, [{ path: "entrance", line: 7, prefix: "161" }]);
  assert.ok(r.stations.has("p161"));
  assert.ok(r.stations.has("161.entrance.0")); // from *equate at top level and inside *begin
  assert.ok(r.stations.has("161.entrance.1"));
  assert.ok(!r.stations.has("entrance.0"), "inside *begin the name must be qualified");
});
