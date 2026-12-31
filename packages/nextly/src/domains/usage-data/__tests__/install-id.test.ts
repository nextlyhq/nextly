/**
 * The install ID the installer wrote into the project's environment is kept
 * by the first start that finds it: the first value wins, and only a value
 * the installer could have made (32 lowercase hex characters) is kept.
 */
import { describe, expect, it } from "vitest";

import { keepInstallId } from "../install-id";
import { USAGE_META_KEYS } from "../keys";
import { fakeMeta, type FakeMeta } from "./fake-meta";

const ONE = "0123456789abcdef0123456789abcdef";
const TWO = "fedcba9876543210fedcba9876543210";

const stored = (meta: FakeMeta) => {
  const raw = meta.rows.get(USAGE_META_KEYS.installId);
  return raw === undefined ? undefined : (JSON.parse(raw) as unknown);
};

describe("keepInstallId", () => {
  it("keeps the install ID the environment names", async () => {
    const meta = fakeMeta();
    await keepInstallId(meta, { NEXTLY_INSTALL_ID: ONE });
    expect(stored(meta)).toBe(ONE);
  });

  it("keeps the first one: a later start with another value changes nothing", async () => {
    const meta = fakeMeta();
    await keepInstallId(meta, { NEXTLY_INSTALL_ID: ONE });
    await keepInstallId(meta, { NEXTLY_INSTALL_ID: TWO });
    expect(stored(meta)).toBe(ONE);
    expect(meta.insertIfAbsent).toHaveBeenCalledTimes(1);
  });

  it("reads around the whitespace an environment file may leave", async () => {
    const meta = fakeMeta();
    await keepInstallId(meta, { NEXTLY_INSTALL_ID: ` ${ONE}\n` });
    expect(stored(meta)).toBe(ONE);
  });

  it.each([
    ["an upper-case one", ONE.toUpperCase()],
    ["one too short", ONE.slice(1)],
    ["a word", "my-install"],
    ["an empty one", ""],
  ])("keeps nothing for %s", async (_name, value) => {
    const meta = fakeMeta();
    await keepInstallId(meta, { NEXTLY_INSTALL_ID: value });
    expect(stored(meta)).toBeUndefined();
    expect(meta.insertIfAbsent).not.toHaveBeenCalled();
  });

  it("asks the database nothing when the environment names none", async () => {
    const meta = fakeMeta();
    await keepInstallId(meta, {});
    expect(meta.getEntry).not.toHaveBeenCalled();
    expect(meta.insertIfAbsent).not.toHaveBeenCalled();
  });
});
