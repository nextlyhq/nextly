/**
 * The fixed kinds of business the plugin's options give that schema.org does
 * not name.
 *
 * A kind given as a fixed value (`businessType: { value: "AutoDealer" }`)
 * writes every place of the content type as that LocalBusiness subtype. Any
 * other value is ignored and the place stays a plain LocalBusiness, which is
 * valid markup, so a misspelled kind would never show. The plugin's start
 * names each one instead; a kind read from a page's own field is the page's,
 * and nothing at the start can judge it.
 *
 * @module structured-data/unknown-business-types
 */
import type { PluginContext } from "@nextlyhq/plugin-sdk";

import { businessTypeOf } from "./local-business";
import type { StructuredDataTypeRule } from "./rules";

/**
 * A warning for each fixed kind of business in `types` that is none of
 * schema.org's LocalBusiness types, naming the option it is given at.
 */
function unknownBusinessTypeWarnings(
  types: Readonly<Record<string, StructuredDataTypeRule>>
): string[] {
  const warnings: string[] = [];
  for (const [contentType, rule] of Object.entries(types)) {
    for (const [type, mapping] of Object.entries(rule.details ?? {})) {
      const source = mapping?.businessType;
      if (typeof source !== "object") continue;
      if (businessTypeOf(source.value) !== undefined) continue;
      warnings.push(
        `seoPlugin: structuredData.types.${contentType}.details.${type}.businessType ${JSON.stringify(source.value)} is not one of schema.org's kinds of LocalBusiness (https://schema.org/LocalBusiness), so its places are described as a LocalBusiness. Check the spelling, such as "AutoDealer" or "Store".`
      );
    }
  }
  return warnings;
}

/**
 * Warn, through the started plugin's logger, of each fixed kind of business
 * in the options' `types` that schema.org does not name: once per start.
 * The options were checked when the plugin was created, so their shape is
 * known here.
 */
export function warnOfUnknownBusinessTypes(
  ctx: PluginContext,
  types: Readonly<Record<string, StructuredDataTypeRule>> | undefined
): void {
  for (const warning of unknownBusinessTypeWarnings(types ?? {})) {
    ctx.logger.warn(warning);
  }
}
