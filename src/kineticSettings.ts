export interface KineticSettings {
  /** tracks LRCLIB has only as plain text: spread it over the song instead of showing nothing */
  plain: boolean;
  /** no timed lyrics at all: show the song title on screen instead of an empty wallpaper */
  showTitle: boolean;
  /** manual shift of the words, ms: positive = later */
  offsetMs: number;
}

export const DEFAULT_KINETIC_SETTINGS: Readonly<KineticSettings> = { plain: false, showTitle: true, offsetMs: 0 };
export const KINETIC_OFFSET_BOUNDS = [-2000, 2000] as const;

export function validKineticSettings(value: unknown): KineticSettings {
  const input = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const result = { ...DEFAULT_KINETIC_SETTINGS };
  for (const key of ["plain", "showTitle"] as const) if (typeof input[key] === "boolean") result[key] = input[key] as boolean;
  if (typeof input.offsetMs === "number" && Number.isFinite(input.offsetMs))
    result.offsetMs = Math.round(Math.min(KINETIC_OFFSET_BOUNDS[1], Math.max(KINETIC_OFFSET_BOUNDS[0], input.offsetMs)));
  return result;
}
