import { describe, expect, it } from "vitest";

import { PLUGIN_NODE_ENGINES, pluginNodeRefusal } from "../utils/plugin-node";
// The plugin floor is read through the CLI's shared range test.
import { satisfiesRange } from "../utils/version-range";

describe("the plugin template's Node floor", () => {
  // A patch below each line's floor, and the odd lines the range leaves out.
  // 22.18.0 and 24.11.0 are where the build tools alone would start; the
  // Nextly packages a plugin installs need more.
  it.each([
    "20.19.0",
    "22.12.0",
    "22.18.0",
    "22.22.1",
    "23.11.0",
    "24.11.0",
    "24.14.1",
    "25.2.0",
  ])("refuses Node %s, naming the floor and how to get past it", version => {
    const refusal = pluginNodeRefusal(version);
    expect(refusal).toContain(PLUGIN_NODE_ENGINES);
    expect(refusal).toContain(version);
    expect(refusal).toContain("nvm install 24");
  });

  // Each line's exact floor, a later patch on it, and a major past the open end.
  it.each(["22.22.2", "22.24.0", "24.15.0", "24.22.1", "26.0.0", "27.1.0"])(
    "scaffolds on Node %s",
    version => {
      expect(pluginNodeRefusal(version)).toBeUndefined();
    }
  );

  it("reads a leading v, as process.version writes it", () => {
    expect(satisfiesRange("v24.22.1", PLUGIN_NODE_ENGINES)).toBe(true);
  });

  it("refuses a comparator it does not understand rather than misreading it", () => {
    expect(() => satisfiesRange("24.0.0", "~24.0.0")).toThrow(/unsupported/);
    expect(() => satisfiesRange("24.0.0", "24.x")).toThrow(/unsupported/);
  });
});
