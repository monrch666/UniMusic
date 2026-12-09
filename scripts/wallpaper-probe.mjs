// Live probe of the REAL app in Chromium: stubs window.unimusic, restores a queue with one track, opens the
// wallpaper mode through the same button the user presses, and reports what the wallpaper actually painted.
//   node scripts/wallpaper-probe.mjs [--headful]
import { chromium } from "playwright";
import { readFile, readdir, writeFile, mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import { resolve, extname } from "node:path";

const root = resolve("out/renderer");
if (!(await readdir(root)).includes("index.html")) throw new Error("out/renderer/index.html missing — run `npm run build`");
const MIME = { ".js": "text/javascript", ".css": "text/css", ".html": "text/html", ".png": "image/png", ".svg": "image/svg+xml", ".woff2": "font/woff2" };
const server = createServer(async (req, res) => {
  try {
    const file = resolve(root, "." + decodeURIComponent(req.url.split("?")[0] || "/index.html"));
    if (!file.startsWith(root)) { res.writeHead(403); return res.end(); }
    res.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream" });
    res.end(await readFile(file));
  } catch { res.writeHead(404); res.end("nope"); }
});
await new Promise(r => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;

const track = { id: 40166438, ownerId: 2000000001, title: "Весь этот мир", artist: "NEMIGA, Дорогой Дневник", duration: 146,
  url: "https://example.invalid/a.mp3", cover: "https://picsum.photos/300", restricted: false, source: "vk" };
const SYNced = "[00:05.00]первая строка\n[00:09.50]вторая строка\n[00:14.00]третья строка";
const plain = "первая строка\nвторая строка\nтретья строка";

const stub = ({ track, SYNced, plain }) => {
  const ok = data => Promise.resolve({ ok: true, data });
  const nothing = Promise.resolve({ ok: true, data: null });
  const calls = [];
  window.__calls = calls;
  const api = {
    version: "probe",
    session: () => ok(null),
    auth: () => nothing, logout: () => ok(null),
    preferences: (v) => ok({ autoUpdates: false, preferDownloads: false, autoCache: false, legacyAudio: false, closeToTray: false,
      mediaShortcuts: false, shortcuts: { toggle: "", next: "", previous: "" }, broadcast: false, listeningEvents: false,
      downloadDirectory: "/tmp", proxyMode: "system", proxyAddress: "", equalizer: [0, 0, 0, 0, 0], ...(v || {}) }),
    playback: () => ok({ queue: [track], currentKey: `${track.ownerId}_${track.id}`, position: 6, shuffle: false, repeat: "off", order: [], loaded: 1, total: 1 }),
    tracks: () => ok({ items: [], count: 0 }), search: () => ok({ items: [], count: 0 }), playlists: () => ok({ items: [], count: 0 }),
    resolveTrack: () => ok(track), prepareTrack: () => ok(null), reportPlaybackError: () => ok(null),
    browse: () => ok({ items: [], count: 0, title: "" }), library: () => ok({}),
    lyrics: () => { calls.push("lyrics"); return Promise.resolve({ ok: false, error: "probe: no account" }); },
    lrclib: (query) => { calls.push("lrclib:" + query.title); return ok({ synced: SYNced, plain, title: query.title, artist: query.artist }); },
    offline: () => ok({ tracks: [] }), trackInfo: () => ok({ format: "MP3" }), copyTrack: () => ok(null), copyText: () => ok(null),
    played: () => ok(null), updates: () => ok({ status: "current", currentVersion: "0.9.0" }), onUpdate: () => () => {}, yandexSession: () => ok(null), yandexAuth: () => nothing, unified: () => ok(null),
    waveFeedback: () => ok(null), linkTrack: () => ok(null),
  };
  window.unimusic = api;
};

const browser = await chromium.launch({ headless: !process.argv.includes("--headful"), args: ["--autoplay-policy=no-user-gesture-required", "--mute-audio"] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
const logs = [];
page.on("console", m => logs.push(`${m.type()}: ${m.text().slice(0, 300)}`));
page.on("pageerror", e => logs.push(`pageerror: ${e.message.slice(0, 300)}`));
await page.addInitScript(stub, { track, SYNced, plain });
await page.goto(`${base}/index.html`, { waitUntil: "domcontentloaded" });

const state = () => page.evaluate(() => {
  const q = id => document.getElementById(id);
  const t = el => el ? (el.textContent || "").trim() : null;
  const layer = document.querySelector(".kinetic-layer");
  return {
    view: document.querySelector(".visualizer") ? "visualizer" : document.body.className,
    layerMounted: !!layer, layerRect: layer ? layer.getBoundingClientRect().toJSON() : null,
    kineticCss: layer ? getComputedStyle(layer).position + "/" + getComputedStyle(layer).zIndex : null,
    etitle: t(q("etitle")), eartist: t(q("eartist")), enext: t(q("enext")),
    hudTitle: t(q("t")), hudArtist: t(q("a")), ticker: (t(q("ticker")) || "").slice(0, 40),
    status: t(q("status")), stageChildren: q("stage") ? q("stage").children.length : -1,
    stageText: (t(q("stage")) || "").slice(0, 200),
    lines: window.__uniBridge ? window.__uniBridge.lyrics.lines.length : -1,
    bridgeTitle: window.__uniBridge ? (window.__uniBridge.title ?? null) : null,
    hasEngine: !!window.__uniEngine, calls: window.__calls,
    buttonLabel: document.querySelector('.player-options [aria-label="Текст песни"]')?.getAttribute("aria-pressed"),
    buttonDisabled: document.querySelector('.player-options [aria-label="Текст песни"]')?.disabled,
    hud: { hud: q("hud") ? getComputedStyle(q("hud")).display : "absent", ticker: q("tickbox") ? getComputedStyle(q("tickbox")).display : "absent", echo: q("rEcho") ? getComputedStyle(q("rEcho")).display : "absent", bar: q("bar") ? getComputedStyle(q("bar")).display : "absent", sync: q("sync") ? getComputedStyle(q("sync")).display : "absent", info: q("info") ? getComputedStyle(q("info")).display : "absent" },
  };
});

const out = {};
await page.waitForSelector(".visualizer", { timeout: 20_000 }).catch(() => {});
out.beforeClick = await state();

// the user's path: click «Текст песни»
const btn = page.locator('.player-options [aria-label="Текст песни"]');
await btn.click({ timeout: 10_000 }).catch(e => logs.push("click failed: " + e.message.slice(0, 200)));
await page.waitForTimeout(2500);
out.afterClick = await state();

// open → close → open: the generation guard is exactly the part that breaks on the second mount
out.cycles = [];
for (let i = 0; i < 3; i++) {
  await page.keyboard.press("Escape");
  await page.waitForTimeout(600);
  await btn.click({ timeout: 5_000 }).catch(e => logs.push("reopen failed: " + e.message.slice(0, 160)));
  await page.waitForTimeout(1800);
  const s = await state();
  out.cycles.push({ open: s.layerMounted, engine: s.hasEngine, lines: s.stageChildren, title: s.hudTitle, status: s.status });
}
// a track LRCLIB has only as plain text: with the default settings the wallpaper must state the song, not fake a timeline
await page.keyboard.press("Escape");
await page.waitForTimeout(500);
await page.evaluate(() => { window.unimusic.lrclib = () => Promise.resolve({ ok: true, data: { plain: "строка один\nстрока два\nстрока три" } }); });
await btn.click({ timeout: 5_000 }).catch(() => {});
await page.waitForTimeout(2500);
out.plainOnly = await page.evaluate(() => {
  const idle = document.querySelector(".kinetic-idle");
  return { idle: !!idle, title: idle?.querySelector("strong")?.textContent, note: idle?.querySelector("small")?.textContent,
    stage: document.getElementById("stage")?.children.length ?? -1 };
});
await page.screenshot({ path: "test-results/wallpaper-no-lyrics.png" });
await page.keyboard.press("Escape");
await page.waitForTimeout(400);

// the settings screen carries the new «Обои Kinetic» card
await page.locator('button[aria-label="Настройки"]').first().click({ timeout: 5_000 }).catch(e => logs.push("settings click: " + e.message.slice(0, 120)));
await page.waitForTimeout(900);
out.settings = await page.evaluate(() => {
  const card = [...document.querySelectorAll(".settings-card h2")].map(h => h.textContent.trim());
  const toggles = [...document.querySelectorAll(".kinetic-settings-body .setting-toggle span")].map(s => s.textContent.trim());
  const offset = document.querySelector("#kinetic-offset")?.getAttribute("aria-valuetext") ?? null;
  return { cards: card, toggles, offset };
});
await page.evaluate(() => document.querySelector("#kinetic-settings-title")?.scrollIntoView({ block: "center" }));
await page.waitForTimeout(300);
await page.screenshot({ path: "test-results/settings-kinetic.png", fullPage: false });
await mkdir("test-results", { recursive: true });
await page.screenshot({ path: "test-results/wallpaper-probe.png" });
await page.waitForTimeout(2500);
out.afterWait = await state();
await page.screenshot({ path: "test-results/wallpaper-probe-2.png" });
await writeFile("test-results/wallpaper-probe.json", JSON.stringify({ out, logs }, null, 2));

console.log(JSON.stringify(out, null, 2));
console.log("--- console ---");
for (const l of logs.slice(0, 30)) console.log(l);
await browser.close();
server.close();
