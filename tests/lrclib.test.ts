import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanTitle, Lrclib, pick, splitArtists } from "../electron/lrclib";
import { spread } from "../src/kinetic";

test("artists split on the separators VK and Yandex actually send", () => {
  assert.deepEqual(splitArtists("NEMIGA, Дорогой Дневник"), ["NEMIGA", "Дорогой Дневник"]);
  assert.deepEqual(splitArtists("Miyagi & Andy Panda"), ["Miyagi", "Andy Panda"]);
  assert.deepEqual(splitArtists("Artist feat. Other"), ["Artist", "Other"]);
  assert.deepEqual(splitArtists("A/B"), ["A", "B"]);
  assert.deepEqual(splitArtists(""), []);
});

test("titles lose the noise that makes LRCLIB miss", () => {
  assert.equal(cleanTitle("Песня (Official Video)"), "Песня");
  assert.equal(cleanTitle("Song [Lyrics]"), "Song");
  assert.equal(cleanTitle("Track - Remastered 2011"), "Track");
  assert.equal(cleanTitle("Live Forever"), "Live Forever"); // the word inside a name stays
  assert.equal(cleanTitle("  spaced   out  "), "spaced out");
  assert.equal(cleanTitle(""), "");
});

test("ranking prefers the right name and the right duration over an odd live version", () => {
  const entries = [
    { trackName: "Весь этот мир", artistName: "NEMIGA", duration: 146, syncedLyrics: "[00:01.00]a" },
    { trackName: "Весь этот мир (Live)", artistName: "NEMIGA", duration: 420, syncedLyrics: "[00:01.00]b" },
    { trackName: "Whole World", artistName: "Somebody", duration: 146, syncedLyrics: "[00:01.00]c" },
  ];
  assert.equal(pick(entries, "Весь этот мир", "NEMIGA", 146)?.trackName, "Весь этот мир");
  assert.equal(pick([], "x", "y"), undefined);
});

test("plain lyrics without timecodes are spread over the song instead of freezing on one line", () => {
  const plain = ["первая", "", "вторая", "третья"].join("\n");
  const lrc = spread(plain, 200)!;
  const times = [...lrc.matchAll(/\[(\d+):(\d{2})\.(\d{2})\]/g)].map(m => +m[1] * 60 + +m[2] + +m[3] / 100);
  assert.equal(times.length, 3, "blank lines are dropped");
  assert.ok(times[0] >= 0 && times[0] < 10, "starts after a short intro");
  assert.ok(times[2] > 100 && times[2] < 195, "the last line starts before the end and holds");
  assert.deepEqual([...times].sort((a, b) => a - b), times, "monotonic");
  assert.match(lrc, /pervy|первая/);
  assert.equal(spread("одна строка", 200), undefined, "a single line has nothing to spread");
  assert.equal(spread(plain, 5), undefined, "no usable duration");
});

test("spread stamps never produce a :60 second field", () => {
  const lrc = spread(Array.from({ length: 40 }, (_, i) => `строка ${i}`).join("\n"), 600)!;
  assert.equal(/\[\d{2}:6[0-9]\./.test(lrc), false);
});

test("a track LRCLIB only has as plain text comes back as plain (no fake times); spread is the caller's call", async () => {
  const entry = { id: 1, trackName: "Иордания", artistName: "HUNGRY PUNK", duration: 167, instrumental: false,
    syncedLyrics: null, plainLyrics: Array.from({ length: 24 }, (_, i) => `строка ${i}`).join("\n") };
  // /get answers with one entry, /search with a list — like the real API
  const fake = async (url: string) => ({ ok: true, json: async () => (url.includes("/search") ? [entry] : entry) }) as unknown as Response;
  const hit = await new Lrclib(fake).get("Иордания", "HUNGRY PUNK", 167);
  assert.equal(hit?.synced, undefined, "no timecodes in, none pretended out");
  assert.equal(hit!.plain?.split("\n").length, 24);
  const lrc = spread(hit!.plain!, 167)!; // what the wallpaper does only when the user asks for it
  const times = [...lrc.matchAll(/\[(\d+):(\d{2})\.(\d{2})\]/g)].map(m => +m[1] * 60 + +m[2] + +m[3] / 100);
  assert.equal(times.length, 24);
});
