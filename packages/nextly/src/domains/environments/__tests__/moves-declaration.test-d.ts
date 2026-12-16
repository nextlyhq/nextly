/**
 * The labels a copy reads for a plugin's settings are the ones the plugin
 * declares for its archive, not a copy's own list of them: a plugin labels
 * its settings once, and a backup and a copy read that one declaration.
 *
 * Equality, not assignability: a copy taking a narrower or a wider label
 * than a plugin may declare would drift from the declaration unseen.
 * Compiled by `pnpm check-types` through `tsconfig.tests.json`.
 */
import { expectTypeOf } from "vitest";

import type { PluginArchiveDeclaration } from "../../../plugins/archive/types";
import type { contentSettingsToApply } from "../moves/scope";

/** The labels a copy reads for one plugin's settings. */
type CopyLabels = NonNullable<
  Parameters<typeof contentSettingsToApply>[1]["pluginSettings"]
>[string];

expectTypeOf<CopyLabels>().toEqualTypeOf<
  NonNullable<PluginArchiveDeclaration["settings"]>
>();
