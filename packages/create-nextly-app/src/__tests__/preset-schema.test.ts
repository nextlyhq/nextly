/**
 * The preset format's published JSON Schema says what the reader reads: the
 * same answers and values, the same version, and the same refusal of a key
 * it doesn't know.
 */
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  AGENT_RULES,
  CODING_TOOLS,
  FEATURES,
  HOSTS,
  IMAGE_STORAGES,
  PLAN_ANSWER_ORDER,
  PLAN_DATABASES,
  PLAN_PACKAGE_MANAGERS,
  STARTS,
} from "../plan";
import { PRESET_VERSION, parsePreset } from "../plan/preset";

const schemaJson = JSON.parse(
  readFileSync(new URL("../plan/preset.schema.json", import.meta.url), "utf8")
) as {
  properties: {
    version: { const: number };
    answers: { properties: Record<string, Record<string, unknown>> };
  };
};
const schema = z.fromJSONSchema(schemaJson);
const answers = schemaJson.properties.answers.properties;

const PRESETS = [
  { version: 1 },
  { version: 1, answers: {} },
  {
    $schema: "./preset.schema.json",
    version: 1,
    answers: {
      start: "website",
      host: "vercel",
      db: "postgres",
      features: ["page-builder", "languages"],
      languages: ["en", "pt-BR"],
      images: "s3",
      agents: ["codex"],
      agentRules: "no",
      packageManager: "pnpm",
      git: false,
    },
  },
];

const REFUSED = [
  { version: 1, colour: "red" },
  { version: 1, answers: { databaseUrl: "postgresql://u:p@h/db" } },
  { version: 1, answers: { db: "oracle" } },
  { answers: {} },
];

describe("the preset JSON Schema", () => {
  it("carries the format version", () => {
    expect(schemaJson.properties.version.const).toBe(PRESET_VERSION);
  });

  it("names every answer and nothing else", () => {
    expect(Object.keys(answers).sort()).toEqual([...PLAN_ANSWER_ORDER].sort());
  });

  it("lists each answer's values as the plan does", () => {
    expect(answers.start.enum).toEqual([...STARTS]);
    expect(answers.host.enum).toEqual([...HOSTS]);
    expect(answers.db.enum).toEqual([...PLAN_DATABASES]);
    expect(answers.images.enum).toEqual([...IMAGE_STORAGES]);
    expect(answers.agentRules.enum).toEqual([...AGENT_RULES]);
    expect(answers.packageManager.enum).toEqual([...PLAN_PACKAGE_MANAGERS]);
    expect(answers.features.items).toEqual({ enum: [...FEATURES] });
    expect(answers.agents.items).toEqual({ enum: [...CODING_TOOLS] });
  });

  for (const [index, preset] of PRESETS.entries()) {
    it(`accepts what the reader reads (${index + 1})`, () => {
      expect(schema.safeParse(preset).error).toBeUndefined();
      expect(() => parsePreset(JSON.stringify(preset), "p")).not.toThrow();
    });
  }

  for (const [index, preset] of REFUSED.entries()) {
    it(`refuses what the reader refuses (${index + 1})`, () => {
      expect(schema.safeParse(preset).success).toBe(false);
      expect(() => parsePreset(JSON.stringify(preset), "p")).toThrow();
    });
  }
});
