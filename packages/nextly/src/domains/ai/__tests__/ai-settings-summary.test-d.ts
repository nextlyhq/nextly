/**
 * The summary schema core reads a provider's answer with, and the AI plugin's `ai.settings`
 * operation publishes as its output, reads exactly the contract's `AISettingsSummary`: what it
 * accepts is one, so a provider's `settings()` and the operation answer one shape.
 *
 * What separates a correct schema from a plausible broken one: a field the contract has and the
 * schema dropped, or a field typed differently, which the plugin could then return through one
 * path and not the other.
 */
import { expectTypeOf } from "vitest";
import type { z } from "zod";

import type { AISettingsSummary } from "../ai-contract";
import type { AI_SETTINGS_SUMMARY_SCHEMA } from "../ai-settings-summary";

type Read = z.output<typeof AI_SETTINGS_SUMMARY_SCHEMA>;

// What the schema accepts is a summary...
expectTypeOf<Read>().toExtend<AISettingsSummary>();
// ...with the same fields, none left out on either side.
expectTypeOf<keyof Read>().toEqualTypeOf<keyof AISettingsSummary>();
