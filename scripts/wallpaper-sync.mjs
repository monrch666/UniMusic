// End-to-end timing check: the real app, a faked <audio> clock that advances in real time, and the line the wallpaper
// actually shows. Catches "lyrics jump to the last line / freeze" regressions in the adapter's clock watchdog.
//   node scripts/wallpaper-sync.mjs [--headful]
import { chromium } from "playwright";
import { readFile, readdir, writeFile, mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import { resolve, extname } from "node:path";

const root = resolve("out/renderer");
if (!(await readdir(root)).includes("index.html")) throw new Error("run `npm run build` first");
const MIME = { ".js": "text/javascript", ".css": "text/css", ".html": "text/html", ".png": "image/png", ".woff2": "font/woff2" };
const server = createServer(async (req, res) => {
  try {
    const file = resolve(root, "." + decodeURIComponent(req.url.split("?")[0] || "/index.html"));
    if (!file.startsWith(root)) { res.writeHead(403); return res.end(); }
    res.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream" });
    res.end(await readFile(file));
  } catch { res.writeHead(404); res.end(); }
});
await new Promise(r => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;

const DURATION = 60;
const STEP = 2; // one line every 2 s
const PHRASES = ["надоело за двоих тянуть спасать", "и я не знаю где ты ищешь свет", "мы разбиваем всё что было до", "первый раз я вижу этот сон"];
const LINES = Array.from({ length: 20 }, (_, i) => ({ t: (i + 1) * STEP, text: PHRASES[i % PHRASES.length] + " " + (i + 1) }));
const SYNCED = LINES.map(l => `[${String(Math.floor(l.t / 60)).padStart(2, "0")}:${String(l.t % 60).padStart(2, "0")}.00]${l.text}`).join("\n");
const track = { id: 2, ownerId: 1, title: "Тайминг", artist: "Тест", duration: DURATION, url: "https://example.invalid/a.mp3", restricted: false, source: "vk",
  // a real cover changes the wallpaper's palette and layout: use an inline image so the probe stays offline
  cover: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==" };

const stub = ({ track, SYNCED, LINES }) => {
  const ok = d => Promise.resolve({ ok: true, data: d });
  const api = {
    session: () => ok(null), auth: () => Promise.resolve({ ok: true, data: null }), logout: () => ok(null),
    preferences: v => ok({ autoUpdates: false, preferDownloads: false, autoCache: false, ...(v || {}) }),
    playback: () => ok({ queue: [track], currentKey: `${track.ownerId}_${track.id}`, position: 0, shuffle: false, repeat: "off", order: [], loaded: 1, total: 1 }),
    tracks: () => ok({ items: [], count: 0 }), search: () => ok({ items: [], count: 0 }), playlists: () => ok({ items: [], count: 0 }),
    resolveTrack: () => ok(track), prepareTrack: () => ok(null), reportPlaybackError: () => ok(null),
    browse: () => ok({ items: [], count: 0, title: "" }), library: () => ok({}),
    lyrics: () => Promise.resolve({ ok: false, error: "no account" }),
    lrclib: () => ok({ synced: SYNCED, plain: LINES.map(l => l.text).join("\n"), title: track.title, artist: track.artist }),
    offline: () => ok({ tracks: [] }), trackInfo: () => ok({ format: "MP3" }), copyTrack: () => ok(null), copyText: () => ok(null),
    played: () => ok(null), updates: () => ok(null), yandexSession: () => ok(null), yandexAuth: () => Promise.resolve({ ok: true, data: null }),
    unified: () => ok(null), waveFeedback: () => ok(null), linkTrack: () => ok(null),
  };
  window.unimusic = api;
  // The player reads <audio>.currentTime on timeupdate. Drive it ourselves: 1 s of song per 1 s of wall clock.
  // the player builds `new Audio()` and never puts it in the DOM: keep a handle on it
  const NativeAudio = window.Audio;
  window.Audio = function (...args) { const el = new NativeAudio(...args); window.__audio = el; return el; };
  window.Audio.prototype = NativeAudio.prototype;
  window.__fakeStart = 0;
  window.__installClock = () => {
    const audio = window.__audio;
    if (!audio) return false;
    let t = 0;
    Object.defineProperty(audio, "currentTime", { configurable: true, get: () => t, set: v => { t = Number(v) || 0; } });
    Object.defineProperty(audio, "duration", { configurable: true, get: () => track.duration });
    Object.defineProperty(audio, "paused", { configurable: true, get: () => false });
    Object.defineProperty(audio, "ended", { configurable: true, get: () => false });
    audio.play = () => { audio.dispatchEvent(new Event("play")); audio.dispatchEvent(new Event("playing")); return Promise.resolve(); };
    audio.pause = () => {};
    Object.defineProperty(audio, "readyState", { configurable: true, get: () => 4 });
    window.__fakeStart = performance.now();
    setInterval(() => {
      t = (performance.now() - window.__fakeStart) / 1000;
      audio.dispatchEvent(new Event("timeupdate"));
    }, 100);
    return true;
  };
};

const browser = await chromium.launch({ headless: !process.argv.includes("--headful"), args: ["--autoplay-policy=no-user-gesture-required", "--mute-audio"] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const logs = [];
page.on("pageerror", e => logs.push("pageerror: " + e.message.slice(0, 200)));
await page.addInitScript(stub, { track, SYNCED, LINES });
await page.goto(`${base}/index.html`, { waitUntil: "domcontentloaded" });
await page.waitForSelector(".visualizer", { timeout: 20_000 });
await page.evaluate(() => { window.__installClock(); window.__audio.dispatchEvent(new Event("play")); window.__audio.dispatchEvent(new Event("playing")); });
await page.locator('.player-options [aria-label="Текст песни"]').click();
await page.waitForTimeout(1200);

const expected = sec => { const hit = LINES.filter(l => l.t <= sec + 0.15); return hit.length ? hit[hit.length - 1].text : ""; };
const samples = [];
for (let i = 0; i < 14; i++) {
  const s = await page.evaluate(() => {
    const stage = document.getElementById("stage");
    const groups = stage ? [...stage.querySelectorAll(".grp")] : [];
    const shown = groups.length ? (groups[groups.length - 1].textContent || "").trim().slice(0, 60) : "";
    return { pos: window.__fakeStart ? (performance.now() - window.__fakeStart) / 1000 : 0, audio: +(window.__audio?.currentTime ?? -1).toFixed(2), shown, clock: window.__uniClock ? window.__uniClock() : null };
  });
  samples.push({ pos: +s.pos.toFixed(2), audio: s.audio, shown: s.shown, want: expected(s.pos), clock: s.clock });
  await page.waitForTimeout(700);
}
await page.screenshot({ path: "test-results/wallpaper-sync.png" });
await mkdir("test-results", { recursive: true });
await writeFile("test-results/wallpaper-sync.json", JSON.stringify({ samples, logs }, null, 2));

let ok = 0, late = 0, stuck = 0;
const lastLine = LINES[LINES.length - 1].text;
for (const s of samples) {
  const flat = x => x.replace(/\s+/g, "");
  if (!s.want) { ok++; continue; }
  if (flat(s.shown).includes(flat(s.want))) ok++;
  else if (flat(s.shown).includes(flat(lastLine)) && s.want !== lastLine) stuck++; // the old bug: yanked to the end
  else late++;
}
console.log(JSON.stringify({ ok, late, stuck, total: samples.length }, null, 0));
console.log("geometry:", JSON.stringify(samples[3]?.clock && { W: samples[3].clock.W, H: samples[3].clock.H, RW: samples[3].clock.RW, style: samples[3].clock.style, scene: samples[3].clock.scene }));
for (const s of samples) console.log(`audio ${String(s.audio).padStart(5)}  engine ${String(s.clock?.pos).padStart(5)}  Δ ${(s.clock ? (s.clock.pos - s.audio).toFixed(2) : "?").padStart(5)}  sent ${s.clock?.sent}  idx ${s.clock?.idx}  drift ${(s.clock?.drift ?? 0).toFixed(1)}  ${s.clock?.rule}`);
if (logs.length) console.log("errors:", logs.slice(0, 5));
await browser.close();
server.close();
