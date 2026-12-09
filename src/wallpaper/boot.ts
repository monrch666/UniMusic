// UniMusic adapter for the bundled Kinetic Lyrics engine. The wallpaper's page order is kept: markup (React), then
// the CSS (imported by KineticWallpaper), then sync.js, then the engine body. The body is its own chunk: it is
// imported here, installs its inner adapter and __uniBoot, and __uniBoot starts the frame loop.
import type { AudioLevels } from "../audioLevels";
import "./sync.js";
import type { KineticEngine } from "./engine";

export type KineticBridge = {
  layer: HTMLElement;
  cover?: string;
  lyrics: { lines: { t: number; text: string }[]; forTrack?: string }; // holder: a new `lines` array is new lyrics; `forTrack` = the track its answer belongs to
  reload?: () => void; // ⟳ in the engine's HUD: fetch the current track's lyrics again
  clock: () => number;
  stale: () => boolean;
};
type KineticSet = { title: string; artist: string; duration: number; playing: boolean; position?: number; audio: AudioLevels };
type KineticApi = { set(v: KineticSet): void; update?(v: { cover?: string; offsetMs?: number }): void };
export type KineticWindow = { __uniBridge?: KineticBridge; __uniEngine?: KineticApi; __uniBoot?: () => void; __stopKinetic?: () => void };
declare global { interface Window extends KineticWindow {} }
const w = window as Window;

// whether an engine exists to stop: /engine is imported once and boots at import, so after the first start __uniBoot is
// always there and __uniEngine is the only proof a setup succeeded (and carries a stage). While the chunk is still
// loading, kineticStop only bumps the generation; the start that lands later stops itself.
export const kineticActive = () => !!w.__uniEngine;
export const kineticStop = () => { generation++; w.__stopKinetic?.(); delete w.__stopKinetic; delete w.__uniEngine; delete w.__uniBridge; };

export async function kineticStart(bridge: KineticBridge): Promise<KineticEngine | null> {
  kineticStop(); // a previous session's engine must not keep drawing into the layer React is about to replace
  const gen = ++generation; // taken AFTER the stop above: a stop here would otherwise invalidate this very start
  const live = () => gen === generation && w.__uniBridge === bridge; // the caller unmounted while we loaded
  w.__uniBridge = bridge;
  const { default: body } = await import("./engine"); // the chunk installs the body; nothing runs until the call below
  if (!live()) return null;
  body(); // boots the page: the inner setup reads the markup, installs the adapter and returns the engine
  if (!w.__uniBoot) throw new Error("kinetic wallpaper: the engine body has not run");
  w.__uniBoot(); // starts the frame loop
  if (!live()) { kineticStop(); return null; } // the body always runs the loop, so a late start has to stop its own
  return w.__uniEngine as KineticEngine; // the object __uniSetup built: set()/update() live on it
}
let generation = 0;
