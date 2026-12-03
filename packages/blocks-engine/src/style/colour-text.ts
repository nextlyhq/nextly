/**
 * Reading a color written as text: a value alone (`#FFFBE0`, `rgb(30 64
 * 175)`, `hsl(330 80% 60%)`), or a line holding a name and a value, as
 * people paste them from a style sheet, a design tool or a spreadsheet.
 *
 * The one reader for both a pasted line and a color an imported file states
 * as a string, so a value one accepts the other accepts. Each value is
 * stored in the clean form the color picker stores: lower-case hex, six
 * digits, or eight when the color is not opaque. A value that can't be read
 * comes back with the reason, in words an author can act on.
 *
 * Pure and free of the CSS parser, so it runs wherever a line is typed.
 *
 * @module style/colour-text
 */

/** A value read, in its clean form, or why it couldn't be. */
export type ColourValue =
  | { readonly ok: true; readonly value: string }
  | { readonly ok: false; readonly reason: string };

/** One pasted line read: its name as written (when it has one) and value. */
export type ColourLine =
  | {
      readonly ok: true;
      readonly raw: string;
      readonly name?: string;
      readonly value: string;
    }
  | { readonly ok: false; readonly raw: string; readonly reason: string };

const HEX_DIGITS = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const FUNCTION = /^(rgba?|hsla?)\(\s*([^()]*?)\s*\)$/i;
const FUNCTION_START = /^(rgba?|hsla?)\(/i;
/** A CSS number with an optional unit after it: `50%`, `120deg`, `0.5`. */
const NUMBER_AND_UNIT =
  /^([+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?)(%|[a-z]*)$/i;

/** Degrees in one of each angle unit CSS takes for a hue. */
const DEGREES: Readonly<Record<string, number>> = {
  "": 1,
  deg: 1,
  grad: 360 / 400,
  rad: 180 / Math.PI,
  turn: 360,
};

/**
 * A color value written as text, in its clean form, or why it isn't one.
 *
 * Hex in 3, 4, 6 or 8 digits; `rgb()`/`rgba()` and `hsl()`/`hsla()` in the
 * comma or the space syntax, which are never mixed, as a browser never mixes
 * them. A component out of its range is refused rather than clamped: it is
 * almost always a typing slip, and a clamped color is one nobody wrote.
 */
export function readColourValue(text: string): ColourValue {
  const value = text.trim();
  if (value === "") return refused("No color value.");
  if (value.startsWith("#")) {
    return HEX_DIGITS.test(value)
      ? read(hexChannels(value))
      : refused(`${value} isn't a color: use 3, 4, 6 or 8 hex digits.`);
  }
  const [, name = "", body = ""] = FUNCTION.exec(value) ?? [];
  if (name !== "") return read(functionChannels(value, name, body));
  const start = FUNCTION_START.exec(value)?.[1];
  if (start !== undefined) return refused(shapeReason(value, start));
  return refused(`${value} isn't a color.`);
}

/** A color value that sits at a line's end, after a space, `:` or `=`. */
const VALUE_AT_END =
  /(?:^|(?<=[\s:=]))(#[0-9a-z]*|(?:rgba?|hsla?)\([^()]*\))\s*$/i;

/**
 * One pasted line: `Yellow 50 #FFFBE0`, `Yellow 50: #FFFBE0`,
 * `--yellow-50: #fffbe0;`, `yellow-50 = rgb(255 251 224)`, or a value
 * alone. `undefined` for a blank line, which a paste may hold anywhere.
 *
 * The name is kept as written, capitals and spaces too; a leading `--` and a
 * trailing `;` are a style sheet's, not the author's, so they are dropped.
 */
export function readColourLine(line: string): ColourLine | undefined {
  const text = line.trim().replace(/;\s*$/, "").trim();
  if (text === "") return undefined;
  const match = VALUE_AT_END.exec(text);
  if (match === null || match[1] === undefined) {
    return { ok: false, raw: line, reason: "No color value on this line." };
  }
  const read = readColourValue(match[1]);
  if (!read.ok) return { ok: false, raw: line, reason: read.reason };
  const name = text
    .slice(0, match.index)
    .trim()
    .replace(/\s*[:=]$/, "")
    .replace(/^--/, "")
    .trim();
  return name === ""
    ? { ok: true, raw: line, value: read.value }
    : { ok: true, raw: line, name, value: read.value };
}

/**
 * The code name a name as written makes: `Yellow 50` makes `yellow-50`.
 * Letters lose their accents and case, and every run of anything else
 * becomes one `-`; empty when nothing usable is left.
 *
 * The one rule for a new variable's code name, whether the author names it
 * in the Design panel or a file names it on import, so the two can't drift.
 *
 * @experimental
 */
export function codeNameOf(name: string): string {
  return name
    .normalize("NFKD")
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "-")
    .replaceAll(/^-+|-+$/g, "");
}

/** Channels 0-255 and an alpha 0-1, or why they couldn't be read. */
type Channels = { r: number; g: number; b: number; a: number } | string;

function refused(reason: string): ColourValue {
  return { ok: false, reason };
}

/** Channels as the clean form the color picker stores, or the reason. */
function read(channels: Channels): ColourValue {
  if (typeof channels === "string") return refused(channels);
  const pair = (n: number): string =>
    Math.round(n).toString(16).padStart(2, "0");
  const alpha = Math.round(channels.a * 255);
  const opaque = `#${pair(channels.r)}${pair(channels.g)}${pair(channels.b)}`;
  return {
    ok: true,
    value: alpha === 255 ? opaque : `${opaque}${pair(alpha)}`,
  };
}

/** `#rgb`, `#rgba`, `#rrggbb` or `#rrggbbaa` as channels. */
function hexChannels(hex: string): Channels {
  const digits = hex.slice(1);
  const short = digits.length <= 4;
  const at = (index: number): number | undefined => {
    const part = short
      ? `${digits[index] ?? ""}${digits[index] ?? ""}`
      : digits.slice(index * 2, index * 2 + 2);
    return part === "" ? undefined : Number.parseInt(part, 16);
  };
  const alpha = at(3);
  return {
    r: at(0) ?? 0,
    g: at(1) ?? 0,
    b: at(2) ?? 0,
    a: alpha === undefined ? 1 : alpha / 255,
  };
}

/** Why a color function's text isn't one, by its name. */
function shapeReason(value: string, name: string): string {
  return name.toLowerCase().startsWith("rgb")
    ? `${value} isn't a color: rgb() takes three numbers from 0 to 255.`
    : `${value} isn't a color: hsl() takes a hue and two percentages.`;
}

/** What a color function holds between its brackets. */
interface Components {
  channels: string[];
  alpha: string | undefined;
  /** Written in the comma syntax, whose channels are stricter. */
  legacy: boolean;
}

/**
 * The components in either syntax: every one separated by commas, or the
 * channels by spaces and the alpha after a slash. `null` for a mixture.
 */
function componentsOf(body: string): Components | null {
  if (body.includes(",")) {
    const parts = body.split(",").map(part => part.trim());
    const fits =
      !body.includes("/") && (parts.length === 3 || parts.length === 4);
    return fits
      ? { channels: parts.slice(0, 3), alpha: parts[3], legacy: true }
      : null;
  }
  const slash = body.indexOf("/");
  const channels = (slash === -1 ? body : body.slice(0, slash))
    .trim()
    .split(/\s+/);
  const alpha = slash === -1 ? undefined : body.slice(slash + 1).trim();
  const fits = channels.length === 3 && alpha !== "" && !alpha?.includes("/");
  return fits ? { channels, alpha, legacy: false } : null;
}

/** One component as its number and unit, or `undefined`. */
function numberAndUnit(
  text: string
): { value: number; unit: string } | undefined {
  const match = NUMBER_AND_UNIT.exec(text);
  const value = match === null ? Number.NaN : Number(match[1]);
  if (match === null || !Number.isFinite(value)) return undefined;
  return { value, unit: (match[2] ?? "").toLowerCase() };
}

/** An `rgb()`, `rgba()`, `hsl()` or `hsla()` value as channels, or why not. */
function functionChannels(value: string, name: string, body: string): Channels {
  const parts = componentsOf(body);
  if (parts === null) return shapeReason(value, name);
  const alpha = alphaOf(parts.alpha);
  if (alpha === undefined) {
    return `${value} isn't a color: its alpha must be from 0 to 1, or 0% to 100%.`;
  }
  return name.toLowerCase().startsWith("rgb")
    ? rgbChannels(value, parts, alpha)
    : hslChannels(value, parts, alpha);
}

/** An alpha, 0-1 or 0%-100%, as 0-1; `undefined` when it is neither. */
function alphaOf(text: string | undefined): number | undefined {
  if (text === undefined) return 1;
  const part = numberAndUnit(text);
  if (part === undefined) return undefined;
  const alpha =
    part.unit === "%" ? part.value / 100 : part.unit === "" ? part.value : -1;
  return alpha >= 0 && alpha <= 1 ? alpha : undefined;
}

/** Three channels: numbers 0-255 or percentages, never mixed in commas. */
function rgbChannels(value: string, parts: Components, a: number): Channels {
  const reason = shapeReason(value, "rgb");
  const read = parts.channels.map(numberAndUnit);
  const percents = read.map(part => part?.unit === "%");
  if (parts.legacy && percents.some(is => is !== percents[0])) return reason;
  const channels: number[] = [];
  for (const part of read) {
    if (part === undefined || (part.unit !== "" && part.unit !== "%")) {
      return reason;
    }
    const top = part.unit === "%" ? 100 : 255;
    if (part.value < 0 || part.value > top) return reason;
    channels.push(part.unit === "%" ? (part.value / 100) * 255 : part.value);
  }
  const [r = 0, g = 0, b = 0] = channels;
  return { r, g, b, a };
}

/**
 * A hue in any angle unit, then saturation and lightness 0%-100%. The comma
 * syntax takes them as percentages only; the space syntax also takes bare
 * numbers, as CSS does.
 */
function hslChannels(value: string, parts: Components, a: number): Channels {
  const reason = shapeReason(value, "hsl");
  const [hueText = "", ...rest] = parts.channels;
  const hue = numberAndUnit(hueText);
  const scale = hue === undefined ? undefined : DEGREES[hue.unit];
  if (hue === undefined || scale === undefined) return reason;
  const levels: number[] = [];
  for (const text of rest) {
    const part = numberAndUnit(text);
    if (part === undefined) return reason;
    if (part.unit !== "%" && (parts.legacy || part.unit !== "")) return reason;
    if (part.value < 0 || part.value > 100) {
      return `${value} isn't a color: saturation and lightness go from 0% to 100%.`;
    }
    levels.push(part.value / 100);
  }
  const h = (((hue.value * scale) % 360) + 360) % 360;
  const [s = 0, l = 0] = levels;
  const k = s * Math.min(l, 1 - l);
  const at = (n: number): number => {
    const step = (n + h / 30) % 12;
    return (l - k * Math.max(-1, Math.min(step - 3, 9 - step, 1))) * 255;
  };
  return { r: at(0), g: at(8), b: at(4), a };
}
