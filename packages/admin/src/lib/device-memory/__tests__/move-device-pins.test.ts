/**
 * The one-time move of the panel's device-kept pins to the server: once the
 * server has answered for every pin, the device forgets them and marks the
 * move done; a failure part of the way leaves the device's pins and no mark,
 * so a later load moves them; a refusal for good (gone, unreadable, at the
 * limit) settles that pin; two tabs moving at once send each pin to the
 * server, which keeps one of each; and a move stops where the signed-in
 * person changes, so none of one person's pins reaches the next one's account.
 * A pin the server has no room for stays on the device as a leftover, and a
 * later move takes leftovers only into the room it is given.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  confirmLabels,
  forgetPerson,
  resetDeviceMemoryForTests,
} from "../device-memory";
import {
  DEVICE_PINS_LEFT_KEY,
  DEVICE_PINS_MOVED_KEY,
  holdsDevicePins,
} from "../device-pins";
import {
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

  it("leaves the pins the server has no room for on the device, as leftovers, and marks the move not done", async () => {
    window.localStorage.setItem(
      COLLECTIONS,
      JSON.stringify(["posts", "pages"])
    );
    window.localStorage.setItem(SINGLES, JSON.stringify(["homepage"]));
    // Posts fits; the person is then at their limit.
    const pin = vi.fn(
      async (target: MovedPin): Promise<PinAnswer> =>
        target.targetSlug === "posts" ? "kept" : "full"
    );

    const result = await moveDevicePinsOnce(pin);

    // Fails against forgetting every pin once the server has answered.
    expect(window.localStorage.getItem(COLLECTIONS)).toBe(
      JSON.stringify(["pages"])
    );
    expect(window.localStorage.getItem(SINGLES)).toBe(
      JSON.stringify(["homepage"])
    );
    expect(result).toBe("left");
    expect(window.localStorage.getItem(DEVICE_PINS_LEFT_KEY)).toBe("1");
    expect(window.localStorage.getItem(DEVICE_PINS_MOVED_KEY)).toBeNull();
  });

  it("moves leftovers only into the room given, oldest first, and marks the move done once none is left", async () => {
    window.localStorage.setItem(COLLECTIONS, JSON.stringify(["pages", "news"]));
    window.localStorage.setItem(DEVICE_PINS_LEFT_KEY, "1");
    const { asked, pin } = server();

    await expect(moveDevicePinsOnce(pin, 1)).resolves.toBe("left");
    expect(asked.map(each => each.targetSlug)).toEqual(["pages"]);
    expect(window.localStorage.getItem(COLLECTIONS)).toBe(
      JSON.stringify(["news"])
    );
    expect(window.localStorage.getItem(DEVICE_PINS_MOVED_KEY)).toBeNull();

    await expect(moveDevicePinsOnce(pin, 5)).resolves.toBe("moved");
    expect(asked.map(each => each.targetSlug)).toEqual(["pages", "news"]);
    expect(window.localStorage.getItem(COLLECTIONS)).toBeNull();
    expect(window.localStorage.getItem(DEVICE_PINS_LEFT_KEY)).toBeNull();
    expect(window.localStorage.getItem(DEVICE_PINS_MOVED_KEY)).toBe("1");
  });

  it("sends no more leftovers once the server says there is no room, and none into no room", async () => {
    window.localStorage.setItem(COLLECTIONS, JSON.stringify(["pages", "news"]));
    window.localStorage.setItem(DEVICE_PINS_LEFT_KEY, "1");
    const full = vi.fn(async (): Promise<PinAnswer> => "full");

    await expect(moveDevicePinsOnce(full, 5)).resolves.toBe("left");
    expect(full).toHaveBeenCalledTimes(1);
    await expect(moveDevicePinsOnce(full, 0)).resolves.toBe("left");
    expect(full).toHaveBeenCalledTimes(1);
    expect(window.localStorage.getItem(COLLECTIONS)).toBe(
      JSON.stringify(["pages", "news"])
    );
  });

  it("moves nothing, and marks it done, on a device that kept no pins", async () => {
    const { pin } = server();
    await expect(moveDevicePinsOnce(pin)).resolves.toBe("nothing");
    expect(pin).not.toHaveBeenCalled();
  });
});

describe("whether this device still keeps pins to move", () => {
  it("is no where none was kept, yes while one kind is, and no again once they are moved", async () => {
    expect(holdsDevicePins("ana")).toBe(false);

    window.localStorage.setItem(SINGLES, JSON.stringify(["homepage"]));
    expect(holdsDevicePins("ana")).toBe(true);

    const { pin } = server();
    await expect(moveDevicePinsOnce(pin)).resolves.toBe("moved");
    expect(holdsDevicePins("ana")).toBe(false);
  });

  it("stays yes for pins left over for want of room", async () => {
    window.localStorage.setItem(COLLECTIONS, JSON.stringify(["posts"]));
    await expect(moveDevicePinsOnce(async () => "full")).resolves.toBe("left");
    expect(holdsDevicePins("ana")).toBe(true);
  });

  it("is no for pins an earlier version kept after the move was marked done", () => {
    window.localStorage.setItem(DEVICE_PINS_MOVED_KEY, "1");
    window.localStorage.setItem(SINGLES, JSON.stringify(["homepage"]));
    expect(holdsDevicePins("ana")).toBe(false);
  });

  describe("where someone else is confirmed with no sign-out before", () => {
    const confirm = (user: string) =>
      confirmLabels({ user, permissionVersion: "1", schemaVersion: "1" });

    it("is no for them, on this page and a later one, and yes again for the first person", () => {
      window.localStorage.setItem(SINGLES, JSON.stringify(["homepage"]));
      confirm("ana");
      confirm("ben");
      expect(holdsDevicePins("ben")).toBe(false);

      // A later page, which knows only what the device keeps.
      resetDeviceMemoryForTests();
      confirm("ben");
      expect(holdsDevicePins("ben")).toBe(false);
      confirm("carla");
      expect(holdsDevicePins("carla")).toBe(false);

      confirm("ana");
      expect(holdsDevicePins("ana")).toBe(true);
    });

    it("is no for anyone after the first person signed out: their pins went with them", () => {
      window.localStorage.setItem(SINGLES, JSON.stringify(["homepage"]));
      confirm("ana");
      confirm("ben");
      forgetPerson();
      confirm("ana");
      expect(holdsDevicePins("ana")).toBe(false);
    });
  });

  it("is no until someone is confirmed on this page", () => {
    window.localStorage.setItem(SINGLES, JSON.stringify(["homepage"]));
    expect(holdsDevicePins(null)).toBe(false);
  });
});
