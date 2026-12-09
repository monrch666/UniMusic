// LRCLIB lookup for the Kinetic Lyrics wallpaper: the wallpaper needs synced lines for whatever is playing,
// independent of whether the account can give lyrics. No API key, plain public JSON.

const BASE = "https://lrclib.net/api";
const UA = "UniMusic/0.9.0 (https://github.com/monrch666/UniMusic)";

type Entry = { trackName: string; artistName: string; duration?: number; instrumental?: boolean; syncedLyrics?: string | null; plainLyrics?: string | null };
export type LyricsHit = { synced?: string; plain?: string; title: string; artist: string };

// "NEMIGA, Дорогой Дневник" -> ["NEMIGA", "Дорогой Дневник"]: VK/Yandex send several artists in one string.
export function splitArtists(artist: string): string[] {
  return artist.split(/\s*(?:,|&|\bfeat\.?|\bft\.?|\bx\b|\+|\/)\s*/i).map(s => s.trim()).filter(Boolean);
}

// "Song (Official Video)", "Song - Remastered 2011" -> "Song": LRCLIB is strict about the name.
export function cleanTitle(title: string): string {
  return title
    .replace(/[\(\[]\s*(official|lyrics?|lyric video|audio|music video|video|visuali[sz]er|m\/?v|hd|hq|4k|remaster(ed)?(\s*\d{4})?|deluxe(\s*edition)?)\b[^\)\]]*[\)\]]/gi, "")
    .replace(/\s+[-–—]\s+(remaster(ed)?(\s*\d{4})?|live|acoustic)\s*$/i, "")
    .replace(/\s+/g, " ").trim() || title;
}

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

// The best entry by name match first, then duration (a live version of the same song must not win).
export function pick(entries: Entry[], title: string, artist: string, duration?: number): Entry | undefined {
  const want = norm(cleanTitle(title));
  const who = splitArtists(artist).map(norm);
  const score = (e: Entry) => {
    const t = norm(e.trackName), a = norm(e.artistName ?? "");
    return (t === want ? 4 : t.includes(want) || want.includes(t) ? 3 : 0)
      + (who.includes(a) ? 2 : who.some(w => a.includes(w) || w.includes(a)) ? 1 : 0)
      + (e.syncedLyrics ? 1 : 0)
      - (duration && e.duration ? Math.min(2, Math.abs(e.duration - duration) / 10) : 0);
  };
  return [...entries].sort((x, y) => score(y) - score(x))[0];
}

export class Lrclib {
  constructor(private fetcher: (input: string, init: RequestInit) => Promise<Response>) {}

  async get(title: string, artist: string, duration?: number): Promise<LyricsHit | null> {
    if (!title.trim()) return null;
    const clean = cleanTitle(title);
    const names = splitArtists(artist);
    const signal = AbortSignal.timeout(8_000);
    const head = { headers: { "User-Agent": UA, Accept: "application/json" }, signal, redirect: "error" as RequestRedirect };

    // a hit without timecodes is kept as a fallback: better plain lyrics than an empty screen, and only the
    // caller's settings decide whether to show them
    let fallback: LyricsHit | null = null;
    const keep = (hit: LyricsHit | null) => {
      if (!hit) return false;
      if (hit.synced) return true;
      fallback ??= hit;
      return false;
    };
    // 1. the exact endpoint: no ranking needed when the name and the duration line up
    for (const name of names.length ? names : [""]) {
      const url = `${BASE}/get?${new URLSearchParams({ track_name: clean, artist_name: name, ...(duration ? { duration: String(Math.round(duration)) } : {}) })}`;
      const hit = this.hit(await this.json(url, head), title, artist);
      if (keep(hit)) return hit;
    }
    // 2. free search, ranked locally
    for (const query of [`${artist} ${clean}`, `${clean} ${artist}`, clean]) {
      const url = `${BASE}/search?${new URLSearchParams({ q: query })}`;
      const list = await this.json(url, head);
      if (!Array.isArray(list)) continue;
      const hit = this.hit(pick(list as Entry[], title, artist, duration), title, artist);
      if (keep(hit)) return hit;
    }
    return fallback;
  }

  private async json(url: string, init: RequestInit): Promise<unknown> {
    try {
      const response = await this.fetcher(url, { ...init, method: "GET" });
      if (!response.ok) return null;
      return await response.json();
    } catch { return null; } // offline / timeout / bad JSON: the wallpaper shows the title alone
  }

  private hit(entry: unknown, title: string, artist: string): LyricsHit | null {
    const e = entry as Entry | null;
    if (!e || typeof e !== "object" || e.instrumental) return null;
    const timed = typeof e.syncedLyrics === "string" && /\[\d+:\d+/.test(e.syncedLyrics) ? e.syncedLyrics : undefined;
    const plain = typeof e.plainLyrics === "string" && e.plainLyrics.trim() ? e.plainLyrics : undefined;
    // no timecodes from LRCLIB: only the plain text. Spreading it is the renderer's choice (Kinetic setting).
    if (!timed && !plain) return null;
    return { synced: timed, plain, title: e.trackName || title, artist: e.artistName || artist };
  }
}
