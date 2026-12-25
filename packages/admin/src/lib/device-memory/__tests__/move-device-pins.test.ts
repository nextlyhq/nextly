/**
 * The one-time move of the panel's device-kept pins to the server: once the
 * server has answered for every pin, the device forgets them and marks the
 * move done; a failure part of the way leaves the device's pins and no mark,
 * so a later load moves them; a refusal for good (gone, unreadable, at the
 * limit) settles that pin; two tabs moving at once send each pin to the
 * server, which keeps one of each; and a move stops where the signed-in
 * person changes, so none of one person's pins reaches the next one's account.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { forgetPerson, resetDeviceMemoryForTests } from "../device-memory";
import {
  DEVICE_PINS_MOVED_KEY,
  moveDevicePinsOnce,
  type MovedPin,
  type PinAnswer,
} from "../move-device-pins";

const COLLECTIONS = "nextly:sidebar:pinned-collections";
const SINGLES = "nextly:sidebar:pinned-singles";

beforeEach(() => {
  window.localStorage.clear();
  resetDeviceMemoryForTests();
});

/** A server that keeps one pin per target, however often it is asked. */
function server() {
  const kept = new Set<string>();
  const asked: MovedPin[] = [];
  const pin = vi.fn(async (target: MovedPin): Promise<PinAnswer> => {
    asked.push(target);
    kept.add(`${target.targetType}:${target.targetSlug}`);
    return "kept";
  });
  return { kept, asked, pin };
}

describe("moving the panel's device-kept pins to the server", () => {
  it("pins each collection and Single once, then forgets them and marks the move done", async () => {
    window.localStorage.setItem(
      COLLECTIONS,
      JSON.stringify(["posts", "pages"])
    );
    window.localStorage.setItem(SINGLES, JSON.stringify(["homepage"]));
    const { kept, pin } = server();

    await expect(moveDevicePinsOnce(pin)).resolves.toBe("moved");

    expect([...kept].sort()).toEqual([
      "collection-list:pages",
      "collection-list:posts",
      "single:homepage",
    ]);
    expect(window.localStorage.getItem(COLLECTIONS)).toBeNull();
    expect(window.localStorage.getItem(SINGLES)).toBeNull();
    expect(window.localStorage.getItem(DEVICE_PINS_MOVED_KEY)).toBe("1");
    // Done once: a later load asks nothing.
    await expect(moveDevicePinsOnce(pin)).resolves.toBe("nothing");
    expect(pin).toHaveBeenCalledTimes(3);
  });

  it("keeps the device's pins and no mark when the server does not answer, and moves them on a later load", async () => {
    window.localStorage.setItem(
      COLLECTIONS,
      JSON.stringify(["posts", "pages"])
    );
    const failing = vi
      .fn<(target: MovedPin) => Promise<PinAnswer>>()
      .mockResolvedValueOnce("kept")
      .mockRejectedValueOnce(new Error("the network is down"));

    await expect(moveDevicePinsOnce(failing)).resolves.toBe("later");
    expect(window.localStorage.getItem(COLLECTIONS)).toBe(
      JSON.stringify(["posts", "pages"])
    );
    expect(window.localStorage.getItem(DEVICE_PINS_MOVED_KEY)).toBeNull();

    // The next load sends both again; the server keeps one of each.
    const { kept, pin } = server();
    kept.add("collection-list:posts");
    await expect(moveDevicePinsOnce(pin)).resolves.toBe("moved");
    expect([...kept].sort()).toEqual([
      "collection-list:pages",
      "collection-list:posts",
    ]);
    expect(window.localStorage.getItem(DEVICE_PINS_MOVED_KEY)).toBe("1");
  });

  it("settles a pin the server refuses for good, and still finishes the move", async () => {
    window.localStorage.setItem(COLLECTIONS, JSON.stringify(["gone", "posts"]));
    const pin = vi.fn(
      async (target: MovedPin): Promise<PinAnswer> =>
        target.targetSlug === "gone" ? "refused" : "kept"
    );
    await expect(moveDevicePinsOnce(pin)).resolves.toBe("moved");
    expect(pin).toHaveBeenCalledTimes(2);
    expect(window.localStorage.getItem(COLLECTIONS)).toBeNull();
    expect(window.localStorage.getItem(DEVICE_PINS_MOVED_KEY)).toBe("1");
  });

  it("is safe in two tabs at once: each pin reaches the server, which keeps one of each", async () => {
    window.localStorage.setItem(COLLECTIONS, JSON.stringify(["posts"]));
    window.localStorage.setItem(SINGLES, JSON.stringify(["homepage"]));
    const { kept, asked, pin } = server();

    const results = await Promise.all([
      moveDevicePinsOnce(pin),
      moveDevicePinsOnce(pin),
    ]);

    expect(results).toEqual(["moved", "moved"]);
    // Both tabs read the device before either forgot it, so each target was
    // asked twice; the server still holds one of each.
    expect(asked).toHaveLength(4);
    expect([...kept].sort()).toEqual([
      "collection-list:posts",
      "single:homepage",
    ]);
    expect(window.localStorage.getItem(DEVICE_PINS_MOVED_KEY)).toBe("1");
  });

  it("sends none of the rest once the signed-in person changes on the way, and marks nothing done", async () => {
    window.localStorage.setItem(
      COLLECTIONS,
      JSON.stringify(["posts", "pages"])
    );
    const asked: MovedPin[] = [];
    const pin = vi.fn(async (target: MovedPin): Promise<PinAnswer> => {
      asked.push(target);
      // Another tab signed out, or in as someone else, while this was sent.
      forgetPerson();
      return "kept";
    });

    const result = await moveDevicePinsOnce(pin);

    expect(asked).toEqual([
      { targetType: "collection-list", targetSlug: "posts" },
    ]);
    expect(result).toBe("later");
    expect(window.localStorage.getItem(DEVICE_PINS_MOVED_KEY)).toBeNull();
    // What was left went with the person, so a later load moves nothing of it.
    expect(window.localStorage.getItem(COLLECTIONS)).toBeNull();
  });

  it("marks nothing done when the person changes while the last pin is sent", async () => {
    window.localStorage.setItem(SINGLES, JSON.stringify(["homepage"]));
    const pin = vi.fn(async (): Promise<PinAnswer> => {
      forgetPerson();
      return "kept";
    });

    const result = await moveDevicePinsOnce(pin);

    expect(result).toBe("later");
    expect(window.localStorage.getItem(DEVICE_PINS_MOVED_KEY)).toBeNull();
  });

  it("moves nothing, and marks it done, on a device that kept no pins", async () => {
    const { pin } = server();
    await expect(moveDevicePinsOnce(pin)).resolves.toBe("nothing");
    expect(pin).not.toHaveBeenCalled();
  });
});
