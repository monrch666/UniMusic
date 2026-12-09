// UniMusic LRC -> the wallpaper's [{t, text}] lines. Untimed lyrics get t=0 everywhere: the engine then has no
// sync to fake (it still shows the words). [offset:n] follows the LRC convention: positive n = lyrics later.
const TAG = /\[(\d+):(\d+(?:[.:]\d+)?)\]/g;
const SCORE = /\[(?:ar|ti|al|by|offset|length|re|ve|tool):[^\]]*\]/gi;

export function parseLrc(text: string): { t: number; text: string }[] {
  const offset = Number(text.match(/\[offset:([+-]?\d+)\]/i)?.[1] ?? 0) / 1000;
  const timed: { t: number; text: string }[] = [];
  const plain: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const times = [...raw.matchAll(TAG)].map(m => Number(m[1]) * 60 + Number(m[2].replace(":", ".")));
    const body = raw.replace(TAG, "").replace(SCORE, "").replace(/<\d+:\d+(?:\.\d+)?>/g, "").trim();
    if (times.length) { if (body) for (const t of times) timed.push({ t: t + offset, text: body }); }
    else if (body) plain.push(body);
  }
  if (timed.length) return timed.sort((a, b) => a.t - b.t);
  return plain.map(line => ({ t: 0, text: line }));
}

// LRCLIB often has only plain text for a track. All lines at t=0 would freeze the wallpaper on one line, so spread
// them evenly over the song: not sung-accurate, but the text moves with the music instead of standing still.
export function spread(plain: string, duration: number): string | undefined {
  const lines = plain.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (lines.length < 2 || !(duration > 20)) return undefined;
  const start = Math.min(4, duration * 0.04); // most tracks open with an intro
  const end = duration * 0.96; // and close with an outro
  const step = (end - start) / lines.length;
  const stamp = (sec: number) => {
    const cs = Math.round(sec * 100);
    const pad = (n: number) => String(n).padStart(2, "0");
    return `[${pad(Math.floor(cs / 6000))}:${pad(Math.floor((cs % 6000) / 100))}.${pad(cs % 100)}]`;
  };
  return lines.map((text, i) => `${stamp(start + step * i)} ${text}`).join("\n");
}
