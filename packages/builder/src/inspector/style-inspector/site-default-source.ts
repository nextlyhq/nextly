/**
 * Where a block's default value comes from when it is one of the site's own
 * settings: a Section's padding, which reads the site's section spacing
 * variables (its Normal pair, or its Compact or Roomy one), says "Site
 * default: Section spacing" rather than "From block defaults".
 *
 * @module site-default-source
 */
import {
  tokenCustomProperty,
  type StyleOrigin,
  type StyleTraceEntry,
} from "@nextlyhq/blocks-engine";

/**
 * The site settings a block's defaults read, by the variable they read, in
 * the words the Style tab names them by. A Section's Compact and Roomy pairs
 * are its section spacing too, as Normal's pair is.
 */
const SITE_DEFAULTS: Readonly<Record<string, string>> = {
  "space.section-y": "Section spacing",
  "space.gutter": "Section spacing",
  "space.section-y-compact": "Section spacing",
  "space.gutter-compact": "Section spacing",
  "space.section-y-roomy": "Section spacing",
  "space.gutter-roomy": "Section spacing",
};

/**
 * The custom property a written value reads whole, `--site-space-gutter` for
 * `var(--site-space-gutter)`, or `undefined` for any other value.
 */
export function wholeVariableRead(value: string): string | undefined {
  return /^var\((--[a-z0-9-]+)\)$/.exec(value.trim())?.[1];
}

/** The variable a written value reads whole, `var(--site-space-gutter)`. */
export function variableRead(
  value: string,
  tokenPrefix: string
): string | undefined {
  const property = wholeVariableRead(value);
  if (property === undefined || !property.startsWith(tokenPrefix)) {
    return undefined;
  }
  // A token name is dotted where its custom property is dashed, so the name
  // is found by reading the property back from each candidate.
  return Object.keys(SITE_DEFAULTS).find(
    name => tokenCustomProperty(name, tokenPrefix) === property
  );
}

/**
 * The site setting a value comes from, as the Style tab names it ("Site
 * default: Section spacing"), or `undefined` for a value that is not a
 * block's default reading one.
 *
 * @param origin - the tier the value was written by
 * @param entry - the declaration as the compiler wrote it
 * @param tokenPrefix - the prefix the compile wrote variables under
 */
export function siteDefaultSource(
  origin: StyleOrigin,
  entry: StyleTraceEntry,
  tokenPrefix: string
): string | undefined {
  if (origin.kind !== "blockType" || origin.part !== undefined) {
    return undefined;
  }
  const name = variableRead(entry.value, tokenPrefix);
  return name === undefined
    ? undefined
    : `Site default: ${SITE_DEFAULTS[name]}`;
}
