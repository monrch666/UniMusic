import { useEffect, useRef, useState } from "react";
import body from "./wallpaper/body.html?raw";
import type { AudioLevels } from "./audioLevels";
import { parseLrc, spread } from "./kinetic";
import type { KineticSettings } from "./kineticSettings";
import type { MusicApi, Result, Track } from "./shared";
import { kineticStart, kineticStop } from "./wallpaper/boot";
import "./wallpaper/engine.css";

type Line = { t: number; text: string };

// Kinetic Lyrics as the "Текст песни" mode: the bundled wallpaper engine replaces the Orbs, UniMusic feeds it the
// track, the clock and the audio. The lines come from LRCLIB by title + artist alone — the account is irrelevant,
// so the mode works with no session, no VK lyrics id and no Yandex lyrics.
export default function KineticWallpaper({ track, api, playing, duration, position, readAudio, settings, onClose }: {
  track: Track | null;
  onClose: () => void;
  api?: MusicApi;
  playing: boolean;
  duration: number;
  position: number;
  readAudio: () => AudioLevels;
  settings: KineticSettings;
}) {
  const layer = useRef<HTMLDivElement>(null);
  const live = useRef({ playing, position, duration, title: track?.title || "", artist: track?.artist || "", stale: false });
  const lines = useRef<Line[]>([]);
  // holder the engine keeps: a new `lines` array is new lyrics, a refilled one is not
  const lyrics = useRef<{ lines: Line[]; forTrack?: string; reload?: () => void }>({ lines: lines.current });
  const load = useRef<(t: Track) => void>(() => {});
  const trackRef = useRef<Track | null>(null);
  trackRef.current = track;
  lyrics.current.reload = () => { const t = trackRef.current; lyrics.current.lines = []; if (t) load.current(t); };
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const [none, setNone] = useState(false); // no timed lyrics for this track: show the title, not an empty screen
  live.current = { ...live.current, playing, position, duration, title: track?.title || "", artist: track?.artist || "" };
  const title = live.current.title;

  useEffect(() => { layer.current?.focus({ preventScroll: true }); }, []);

  useEffect(() => {
    const audio = { level: 0, bass: 0, mids: 0, treble: 0 } as AudioLevels;
    let raf = 0;
    let mounted = true;
    void kineticStart({ layer: layer.current!, cover: track?.cover, lyrics: lyrics.current, clock: () => live.current.position, stale: () => live.current.stale }).then(engine => {
      if (!mounted || !engine) return;
      setReady(true);
      const step = () => {
        raf = requestAnimationFrame(step);
        const now = live.current;
        try { Object.assign(audio, readAudio()); } catch { /* one silent frame beats a dead loop */ }
        engine.set({ title: now.title, artist: now.artist, duration: now.duration, playing: now.playing, position: now.position, audio });
      };
      raf = requestAnimationFrame(step);
    }, (e: unknown) => { setFailed(true); console.warn("Kinetic engine did not start:", e); });
    return () => { mounted = false; cancelAnimationFrame(raf); kineticStop(); setReady(false); };
    // once: the engine lives longer than any single prop, and the cover is refreshed by the effect below
  }, []);

  useEffect(() => {
    const engine = window.__uniEngine;
    if (engine && track?.cover) engine.update?.({ cover: track.cover });
  }, [track?.cover]);

  // manual shift of the words (Kinetic settings): positive = later
  useEffect(() => { window.__uniEngine?.update?.({ offsetMs: settings.offsetMs }); }, [settings.offsetMs, ready]);

  useEffect(() => {
    live.current.stale = false;
    setNone(false);
    load.current = t => { // stamped with its track: the engine ignores an answer that belongs to another song
      lyrics.current.lines = []; lyrics.current.forTrack = undefined;
      let alive = true;
      const key = t.title + "|" + t.artist;
      const timer = setTimeout(() => { if (alive) live.current.stale = true; }, 15000);
      const done = (result: Result<{ synced?: string; plain?: string } | null> | undefined) => {
        if (!alive) return;
        const data = result && "data" in result ? result.data : null;
        // only real timecodes count: text without them runs out of step, so spreading it is opt-in
        const timed = data?.synced ? parseLrc(data.synced) : [];
        const spreadOut = !timed.length && settings.plain && data?.plain ? parseLrc(spread(data.plain, t.duration) ?? "") : [];
        const next = timed.length ? timed : spreadOut;
        lyrics.current.lines = next;
        lyrics.current.forTrack = key;
        live.current.stale = false;
        setNone(next.length === 0);
      };
      if (api?.lrclib) void api.lrclib({ title: t.title, artist: t.artist, duration: t.duration }).then(done, () => done(undefined));
      else if (api) void api.lyrics(t).then(r => done(r.ok && r.data ? { ok: true, data: { plain: r.data } } : undefined), () => done(undefined));
      else done(undefined);
      return () => { alive = false; clearTimeout(timer); };
    };
    // nothing playing: never leave the old answer's stamp behind
    if (!track) { lyrics.current.lines = []; lyrics.current.forTrack = undefined; setNone(false); return; }
    return load.current(track);
  }, [track?.id, track?.ownerId, track?.source, track?.title, track?.artist, api, settings.plain]);

  return <div ref={layer} className="kinetic-layer" role="group" aria-label="Текст песни Kinetic" tabIndex={-1} data-ready={ready || undefined} data-idle={none || undefined}
    onKeyDown={event => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      onClose();
      document.querySelector<HTMLButtonElement>('.player-options [aria-label="Текст песни"]')?.focus();
    }}>
    <div className="kinetic-markup" dangerouslySetInnerHTML={{ __html: body }} />
    {ready && settings.showTitle && track && (none || !title) && <div className="kinetic-idle">
      <strong>{track.title}</strong>
      {track.artist && <span>{track.artist}</span>}
      {none && <small>нет синхронизированного текста</small>}
    </div>}
    {failed && <p className="kinetic-note" role="status">Текст песни не запустился</p>}
  </div>;
}
