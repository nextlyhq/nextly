/**
 * Every preset carries its format's version, and a preset written in an
 * earlier version is still read: it is brought up to the current one, a
 * version at a time, before its answers are checked.
 */
import { describe, expect, it } from "vitest";

import {
  PRESET_FORMAT,
  PRESET_VERSION,
  type PresetFormat,
  parsePreset,
} from "../plan/preset";

// A later format, registered here only: version 2 spells the project-folder
// images "local", where version 1 had called them "disk".
const WITH_VERSION_2: PresetFormat = {
  current: 2,
  upgrades: {
    1: answers =>
      answers.images === "disk" ? { ...answers, images: "local" } : answers,
  },
};

describe("a preset's format version", () => {
  it("is 1 for the format this release writes", () => {
    expect(PRESET_VERSION).toBe(1);
    expect(PRESET_FORMAT.current).toBe(PRESET_VERSION);
  });

  it("a version-1 preset is read once a version 2 exists", () => {
    const text = JSON.stringify({
      version: 1,
      answers: { start: "blank", images: "disk" },
    });
    expect(parsePreset(text, "old.json", WITH_VERSION_2)).toEqual({
      start: "blank",
      images: "local",
    });
  });

  it("a version-2 preset is read as it is", () => {
    const text = JSON.stringify({ version: 2, answers: { images: "s3" } });
    expect(parsePreset(text, "new.json", WITH_VERSION_2)).toEqual({
      images: "s3",
    });
  });

  it("a version-1 preset is read by this release's own format", () => {
    const text = JSON.stringify({
      version: 1,
      answers: { host: "vercel", agents: [] },
    });
    expect(parsePreset(text, "mine")).toEqual({ host: "vercel", agents: [] });
  });

  it("a version newer than this release reads is refused, saying so", () => {
    const text = JSON.stringify({ version: 3, answers: {} });
    expect(() => parsePreset(text, "next.json", WITH_VERSION_2)).toThrow(
      /version 3.*newer/
    );
  });

  it("a preset without a version is refused", () => {
    expect(() =>
      parsePreset(JSON.stringify({ answers: {} }), "bare.json")
    ).toThrow(/version/);
  });

  it("a file that is not JSON is refused, naming it", () => {
    expect(() => parsePreset("start: blank", "team.yaml")).toThrow(
      /team\.yaml/
    );
  });
});
