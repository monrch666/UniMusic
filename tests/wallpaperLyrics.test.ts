import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// The engine is a 180 KB untyped port: pull the hand-off snippets out of it and run them against a mock bridge, so the
// rule "title set once per track, lyrics swapped by array reference" is checked where it is written.
const src = readFileSync(new URL("../src/wallpaper/engine.ts", import.meta.url), "utf8");
function grab(start: RegExp, end: RegExp) {
  const at = src.search(start); assert.ok(at >= 0, `engine.ts snippet not found: ${start}`);
  const from = at + src.slice(at).match(start)![0].length;
  const rest = src.slice(from); const stop = rest.search(end); assert.ok(stop >= 0, `engine.ts snippet not closed: ${end}`);
  return src.slice(at, from + stop);
}
const newline = String.fromCharCode(10);
const setTitleBranch = grab(/if\(\(v\.title\|\|v\.artist\)&&/, /\n\s+if\(v\.position!=null/); // both branches: __uniTitle or __uniSync
const pair = grab(/function __uniTitle\(dur,title,artist\)\{/, /\n\$\(.?sync.?\)\.addEventListener/); // __uniTitle, umiReload, __uniSync
const fetchHead = grab(/async function fetchLyrics\(\)\{/, /\n  if\(window\.__uniBridge\)return;/);

type Line = { t: number; text: string };
function boot() {
  const S = { title: "", artist: "", lines: [] as Line[], idx: -99, noneAt: 0, reqId: 0 };
  const state = { titles: 0, resets: 0, reloads: 0, fetched: 0 };
  const umi: any = { title: "Song", artist: "Artist", duration: 200, lyrics: { lines: [] as Line[] }, reload: () => state.reloads++ };
  const win = { __uniBridge: umi };
  const setTrack = (t: string, a: string) => { state.titles++; S.title = t; S.artist = a; };
  const noop = () => {};
  const { fetchLyrics } = new Function("window", "S", "state", fetchHead + newline + "}" + newline + "return { fetchLyrics }")(win, S, state);
  const { __uniTitle, __uniSync } = new Function(
    "window", "S", "setTrack", "resetSync", "$", "softBg", "accentFromImage", "setEcho",
    pair + newline + "return { __uniTitle, __uniSync };", // `pair` ends where the trailing newline begins
  )(win, S, setTrack, () => state.resets++, () => ({ src: "" }), noop, noop, noop);
  const set = (title: string, artist: string) => { // one frame of Adapter.set(): the title arrives in v, not via the bridge
    new Function("v", "dur", "S", "__uniTitle", "__uniSync", setTitleBranch)({ title, artist }, 200, S, __uniTitle, __uniSync);
  };
  return { S, umi, state, set, fetchLyrics };
}

test("Kinetic hand-off: while the lyrics are in flight the title is set once, not on every frame", () => {
  const { S, umi, state, set } = boot();
  for (let f = 0; f < 120; f++) set("Song", "Artist");
  assert.equal(state.titles, 1);
  assert.equal(S.title, "Song", "the title comes from set(v): reading it off the bridge leaves the wallpaper blank");
  assert.equal(S.artist, "Artist");
  umi.lyrics.lines = [{ t: 0, text: "first" }]; // api.lyrics answered: React swaps the array
  set("Song", "Artist");
  assert.equal(S.lines, umi.lyrics.lines);
  for (let f = 0; f < 60; f++) set("Song", "Artist");
  assert.equal(state.titles, 1);
});

test("Kinetic hand-off: a new array is swapped; the previous track's, a stale empty and an untagged one are not", () => {
  const { S, umi, set } = boot();
  umi.lyrics.lines = [{ t: 0, text: "old song" }]; // answered before the title was known
  set("Song", "Artist");
  assert.equal(S.lines, umi.lyrics.lines);
  const old = umi.lyrics.lines;
  set("Next", "Artist");
  assert.equal(S.lines, old, "the previous track's lines stay until its replacement arrives");
  set("Next", "Artist");
  assert.equal(S.lines, old, "same track, same array: nothing is cleared");
  umi.lyrics.lines = []; // "loading" for the new track: empty and not stamped
  set("Next", "Artist");
  assert.equal(S.lines, old);
  umi.lyrics.lines = []; umi.lyrics.forTrack = "Song|Artist"; // answered: no lyrics for the old track
  set("Song", "Artist");
  assert.deepEqual(S.lines, []);
  set("Next", "Artist"); // the new track, before its answer
  assert.deepEqual(S.lines, []);
  umi.lyrics.lines = [{ t: 0, text: "next song" }]; umi.lyrics.forTrack = undefined;
  set("Next", "Artist");
  assert.equal(S.lines, umi.lyrics.lines);
});

test("Kinetic hand-off: fetchLyrics() never clears UniMusic's lines (it returns before its own reset)", () => {
  const { S, umi, state, fetchLyrics } = boot();
  umi.lyrics.lines = [{ t: 0, text: "kept" }]; S.lines = umi.lyrics.lines;
  void fetchLyrics();
  assert.equal(S.lines.length, 1);
  assert.equal(state.fetched, 0);
});
