/**
 * The plugin says what it is for. Without an `admin.description`, every place
 * the admin lists plugins can show only the package name, and each start and
 * build warns about it.
 */
import { describe, expect, it } from "vitest";

import { accounts } from "./plugin";

describe("the plugin's description", () => {
  it("tells an operator what the plugin is for, and keeps its place under Users", () => {
    const { admin } = accounts({ origin: "https://shop.example.com" });

    expect(admin?.description?.trim()).toMatch(/\S/);
    expect(admin?.description).toMatch(/visitor/i);
    expect(admin?.placement).toBe("users");
  });
});
