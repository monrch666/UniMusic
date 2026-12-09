import { test } from "node:test";
import assert from "node:assert/strict";
import { parseLrc } from "../src/kinetic";

test("LRC with timecodes becomes the wallpaper's sorted {t, text} lines", () => {
  const lines = parseLrc([
    "[ar:Artist]", "[ti:Song]", "plain intro line",
    "[00:12.50]second", "[00:05.00][00:20.25]first", "[00:30]outro",
    "[00:40.10]  spaced  ",
  ].join("\r\n"));
  assert.deepEqual(lines, [
    { t: 5, text: "first" }, { t: 12.5, text: "second" }, { t: 20.25, text: "first" },
    { t: 30, text: "outro" }, { t: 40.1, text: "spaced" },
  ]);
});

test("LRC offset shifts the lines (positive = later), word timings are dropped, text without timecodes stays untimed", () => {
  assert.deepEqual(parseLrc("[offset:+500]\n[00:10.00]<00:10.00>Hello <00:10.50>world"), [{ t: 10.5, text: "Hello world" }]);
  assert.deepEqual(parseLrc("[offset:-1000]\n[00:10.00]Hello"), [{ t: 9, text: "Hello" }]);
  assert.deepEqual(parseLrc("line one\n\nline two\n"), [{ t: 0, text: "line one" }, { t: 0, text: "line two" }]);
  assert.deepEqual(parseLrc(""), []);
});
