/**
 * What the editor's Publish runs: the one-click publish, or the form stored without publishing it
 * and the choice of what goes live opened.
 *
 * The plausible broken versions: the form published before the choice is made, the choice opened
 * over unsaved work it does not include, an answer from before the press or from before the work
 * was stored, a press that goes on into another language's form after the editor moved, a save
 * that failed and still opens the choice, and a press that asks being reported as published.
 */
import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type {
  PartsLanguageOutcome,
  PublishPartsResult,
} from "@admin/services/publishParts";

import { submitFailed, submitMoved } from "../../EntryForm/submit-outcome";
import {
  useSmartPublish,
  type SmartPublish,
  type SmartPublishHost,
  type UseSmartPublishOptions,
} from "../useSmartPublish";

const api = vi.hoisted(() => ({ publishParts: vi.fn() }));

vi.mock("@admin/services/entryApi", async importOriginal => {
  const actual =
    await importOriginal<typeof import("@admin/services/entryApi")>();
  return {
    ...actual,
    entryApi: { ...actual.entryApi, publishParts: api.publishParts },
  };
});

const STORED = { ok: true as const, item: { id: "post-1" } };

function describedAs(languages: PartsLanguageOutcome[]): PublishPartsResult {
  return { id: "post-1", languages, shared: { changes: false, added: false } };
}

/** English holds a change; Spanish and French are live with nothing new. */
const ENGLISH_ALONE = describedAs([
  { locale: "en", outcome: "goes-live-with-pending-change" },
  { locale: "es", outcome: "stays-published" },
  { locale: "fr", outcome: "stays-published" },
]);
/** Spanish holds a change too. */
const SPANISH_TOO = describedAs([
  { locale: "en", outcome: "goes-live-with-pending-change" },
  { locale: "es", outcome: "goes-live-with-pending-change" },
  { locale: "fr", outcome: "stays-published" },
]);

const open = vi.fn();
const onPublished = vi.fn();
/** Whether the shared fields hold stored changes, as a fresh read says. */
const readSharedPending = vi.fn<() => Promise<boolean>>();

function options(
  over: Partial<UseSmartPublishOptions> = {}
): UseSmartPublishOptions {
  return {
    target: { kind: "collection", slug: "posts", id: "post-1" },
    languages: ["en", "es", "fr"],
    currentLocale: "en",
    sharedPending: false,
    live: true,
    readSharedPending,
    open,
    onPublished,
    ...over,
  };
}

function host(over: Partial<SmartPublishHost> = {}): SmartPublishHost {
  return {
    // Nothing a plugin runs before going live, unless a test gives a step.
    goingLive: vi.fn(() => Promise.resolve(null)),
    publish: vi.fn(() => Promise.resolve(STORED)),
    save: vi.fn(() => Promise.resolve(STORED)),
    unsaved: () => false,
    sharedEdited: () => false,
    ...over,
  };
}

function smartPublish(over: Partial<UseSmartPublishOptions> = {}) {
  return renderHook((props: UseSmartPublishOptions) => useSmartPublish(props), {
    initialProps: options(over),
  });
}

/** The press, where the document has one to make. */
function press(
  publish: SmartPublish | undefined,
  editor: SmartPublishHost
): ReturnType<SmartPublish> {
  if (publish === undefined) {
    throw new Error("the document has no smart Publish");
  }
  return publish(editor);
}

beforeEach(() => {
  vi.resetAllMocks();
  readSharedPending.mockResolvedValue(false);
  api.publishParts.mockResolvedValue(ENGLISH_ALONE);
});

describe("the editor's Publish", () => {
  it("publishes in one click, and says so, when only the language on screen changes", async () => {
    const { result } = smartPublish();
    const editor = host();

    await expect(press(result.current, editor)).resolves.toEqual(STORED);

    expect(editor.publish).toHaveBeenCalledTimes(1);
    expect(open).not.toHaveBeenCalled();
    expect(onPublished).toHaveBeenCalledWith({ published: ["en"] });
    // Nothing unsaved: nothing to store first, and what the editor read stands.
    expect(editor.save).not.toHaveBeenCalled();
    expect(readSharedPending).not.toHaveBeenCalled();
  });

  it("stores unsaved work first, and publishes in one click when what is stored changes this language alone", async () => {
    const { result } = smartPublish();
    const order: string[] = [];
    const step = (name: string) => () => {
      order.push(name);
      return Promise.resolve(STORED);
    };
    api.publishParts.mockImplementation(() => {
      order.push("describe");
      return Promise.resolve(ENGLISH_ALONE);
    });

    await expect(
      press(
        result.current,
        host({
          unsaved: () => true,
          save: step("save"),
          publish: step("publish"),
        })
      )
    ).resolves.toEqual(STORED);

    expect(order).toEqual(["save", "describe", "publish"]);
    expect(open).not.toHaveBeenCalled();
    expect(onPublished).toHaveBeenCalledWith({ published: ["en"] });
  });

  it("opens the choice when storing a translated edit left a shared change, as a hook may make", async () => {
    const { result } = smartPublish();
    const save = vi.fn(() => Promise.resolve(STORED));
    const editor = host({ unsaved: () => true, save });
    readSharedPending.mockImplementation(() =>
      // Asked of what is stored, so after the save.
      Promise.resolve(save.mock.calls.length > 0)
    );

    await expect(press(result.current, editor)).resolves.toEqual({
      ok: false,
      reason: "cancelled",
      message: "Choose what to publish.",
      stored: true,
    });

    expect(save).toHaveBeenCalledTimes(1);
    expect(editor.publish).not.toHaveBeenCalled();
    expect(open).toHaveBeenCalledWith(
      { locales: ["en"], shared: true },
      "publish",
      { sharedPending: true }
    );
  });

  it("opens the choice when what is stored cannot be read", async () => {
    readSharedPending.mockRejectedValue(new Error("offline"));
    const { result } = smartPublish();
    const editor = host({ unsaved: () => true });

    await press(result.current, editor);

    expect(editor.publish).not.toHaveBeenCalled();
    expect(open).toHaveBeenCalledWith(
      { locales: ["en"], shared: false },
      "publish",
      { sharedPending: false }
    );
  });

  it("asks nothing and publishes nothing when the work could not be stored", async () => {
    const { result } = smartPublish();
    const failed = submitFailed(new Error("offline"));
    const editor = host({
      unsaved: () => true,
      save: () => Promise.resolve(failed),
    });

    await expect(press(result.current, editor)).resolves.toEqual(failed);

    expect(api.publishParts).not.toHaveBeenCalled();
    expect(editor.publish).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
  });

  it("asks the server on the press what publishing every language would do, changing nothing", async () => {
    const { result } = smartPublish();
    expect(api.publishParts).not.toHaveBeenCalled();

    await press(result.current, host());

    expect(api.publishParts).toHaveBeenCalledTimes(1);
    expect(api.publishParts).toHaveBeenCalledWith(
      "posts",
      "post-1",
      "publish",
      expect.objectContaining({ locales: "all", describe: true })
    );
  });

  it("does not say it published when the publish failed", async () => {
    const { result } = smartPublish();
    const failed = submitFailed(new Error("offline"));

    await expect(
      press(result.current, host({ publish: () => Promise.resolve(failed) }))
    ).resolves.toEqual(failed);

    expect(onPublished).not.toHaveBeenCalled();
  });

  it("says nothing over the language moved to while it published", async () => {
    const { result, rerender } = smartPublish();

    await press(
      result.current,
      host({
        publish: () => {
          rerender(options({ currentLocale: "es" }));
          return Promise.resolve(STORED);
        },
      })
    );

    expect(onPublished).not.toHaveBeenCalled();
  });

  it("opens the choice, publishing nothing, when another language holds changes", async () => {
    api.publishParts.mockResolvedValue(SPANISH_TOO);
    const { result } = smartPublish();
    const editor = host();

    await expect(press(result.current, editor)).resolves.toEqual({
      ok: false,
      reason: "cancelled",
      message: "Choose what to publish.",
    });

    expect(editor.publish).not.toHaveBeenCalled();
    expect(editor.save).not.toHaveBeenCalled();
    expect(onPublished).not.toHaveBeenCalled();
    expect(open).toHaveBeenCalledWith(
      { locales: ["en"], shared: false },
      "publish",
      { sharedPending: false }
    );
  });

  it("stores the form without publishing it before it opens the choice", async () => {
    api.publishParts.mockResolvedValue(SPANISH_TOO);
    const { result } = smartPublish();
    const order: string[] = [];
    open.mockImplementation(() => order.push("open"));
    const editor = host({
      unsaved: () => true,
      save: () => {
        order.push("save");
        return Promise.resolve(STORED);
      },
    });

    await expect(press(result.current, editor)).resolves.toEqual({
      ok: false,
      reason: "cancelled",
      message: "Choose what to publish.",
      stored: true,
    });

    expect(order).toEqual(["save", "open"]);
    expect(editor.publish).not.toHaveBeenCalled();
  });

  it("does not open the choice when the form could not be stored", async () => {
    api.publishParts.mockResolvedValue(SPANISH_TOO);
    const { result } = smartPublish();
    const failed = submitFailed(new Error("offline"));

    await expect(
      press(
        result.current,
        host({ unsaved: () => true, save: () => Promise.resolve(failed) })
      )
    ).resolves.toEqual(failed);

    expect(open).not.toHaveBeenCalled();
  });

  it("opens the choice with the shared fields chosen when they hold stored changes", async () => {
    const { result } = smartPublish({ sharedPending: true });

    await press(result.current, host());

    expect(open).toHaveBeenCalledWith(
      { locales: ["en"], shared: true },
      "publish",
      { sharedPending: true }
    );
  });

  it("counts unsaved edits to the shared fields, which the editor's read does not hold yet", async () => {
    const { result } = smartPublish();
    const editor = host({ unsaved: () => true, sharedEdited: () => true });

    await press(result.current, editor);

    expect(editor.save).toHaveBeenCalledTimes(1);
    expect(editor.publish).not.toHaveBeenCalled();
    expect(open).toHaveBeenCalledWith(
      { locales: ["en"], shared: true },
      "publish",
      { sharedPending: true }
    );
  });

  it("publishes a document nobody reads yet in one click, whatever its shared fields hold", async () => {
    const { result } = smartPublish({ live: false });
    const editor = host({ unsaved: () => true, sharedEdited: () => true });

    await press(result.current, editor);

    expect(editor.publish).toHaveBeenCalledTimes(1);
    expect(open).not.toHaveBeenCalled();
  });

  it("opens the choice when the server cannot say what publishing every language would do", async () => {
    api.publishParts.mockRejectedValue(new Error("offline"));
    const { result } = smartPublish();
    const editor = host();

    await press(result.current, editor);

    expect(editor.publish).not.toHaveBeenCalled();
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("publishes as always where unsaved work can only be stored by publishing it", async () => {
    api.publishParts.mockResolvedValue(SPANISH_TOO);
    const { result } = smartPublish();
    const editor = host({ unsaved: () => true, save: undefined });

    await press(result.current, editor);

    expect(editor.publish).toHaveBeenCalledTimes(1);
    expect(open).not.toHaveBeenCalled();
  });

  it("stores and publishes nothing when the editor moved while the server answered, coming back included", async () => {
    let answer: (result: PublishPartsResult) => void = () => {};
    api.publishParts.mockReturnValue(
      new Promise<PublishPartsResult>(resolve => {
        answer = resolve;
      })
    );
    const { result, rerender } = smartPublish();
    const editor = host();
    const pressed = press(result.current, editor);

    rerender(options({ currentLocale: "es" }));
    rerender(options());
    answer(ENGLISH_ALONE);

    await expect(pressed).resolves.toEqual(submitMoved);
    expect(editor.publish).not.toHaveBeenCalled();
    expect(editor.save).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
  });

  it("says the work is saved when the editor moved while it was stored, and publishes nothing", async () => {
    const { result, rerender } = smartPublish();
    const editor = host({
      unsaved: () => true,
      save: () => {
        rerender(options({ currentLocale: "es" }));
        return Promise.resolve(STORED);
      },
    });

    await expect(press(result.current, editor)).resolves.toEqual({
      ok: false,
      reason: "cancelled",
      message:
        "You moved to another language or document before this was published. It is saved.",
      stored: true,
    });
    expect(api.publishParts).not.toHaveBeenCalled();
    expect(editor.publish).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
  });

  it("stores the work of a document nobody reads only when the choice opens", async () => {
    api.publishParts.mockResolvedValue(SPANISH_TOO);
    const { result } = smartPublish({ live: false });
    const editor = host({ unsaved: () => true });

    await press(result.current, editor);

    expect(editor.save).toHaveBeenCalledTimes(1);
    expect(readSharedPending).not.toHaveBeenCalled();
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("does not open the choice over the language moved to while the form was stored", async () => {
    api.publishParts.mockResolvedValue(SPANISH_TOO);
    const { result, rerender } = smartPublish();

    await press(
      result.current,
      host({
        unsaved: () => true,
        save: () => {
          rerender(options({ currentLocale: "es" }));
          return Promise.resolve(STORED);
        },
      })
    );

    expect(open).not.toHaveBeenCalled();
  });

  it("is not offered for a document in one language, or before the page has read it", () => {
    expect(smartPublish({ languages: ["en"] }).result.current).toBeUndefined();
    expect(smartPublish({ languages: [] }).result.current).toBeUndefined();
    expect(smartPublish({ target: undefined }).result.current).toBeUndefined();
  });
});

describe("the steps run right before the language on screen goes live", () => {
  it("runs them before a one-click publish, after the work is stored", async () => {
    const { result } = smartPublish();
    const order: string[] = [];
    const step = (name: string) => () => {
      order.push(name);
      return Promise.resolve(STORED);
    };
    api.publishParts.mockImplementation(() => {
      order.push("describe");
      return Promise.resolve(ENGLISH_ALONE);
    });

    await press(
      result.current,
      host({
        unsaved: () => true,
        save: step("save"),
        goingLive: () => {
          order.push("going live");
          return Promise.resolve(null);
        },
        publish: step("publish"),
      })
    );

    expect(order).toEqual(["save", "describe", "going live", "publish"]);
  });

  it("publishes nothing, and says nothing, when a step refuses", async () => {
    const { result } = smartPublish();
    const refused = {
      ok: false as const,
      reason: "cancelled" as const,
      message: "Publishing was cancelled.",
      beforeWrite: true as const,
    };
    const editor = host({ goingLive: () => Promise.resolve(refused) });

    await expect(press(result.current, editor)).resolves.toEqual(refused);

    expect(editor.publish).not.toHaveBeenCalled();
    expect(onPublished).not.toHaveBeenCalled();
  });

  it("publishes nothing where the editor moved while a step asked, before the document was known", async () => {
    const { result, rerender } = smartPublish({ currentLocale: undefined });
    let answer: () => void = () => {};
    const editor = host({
      goingLive: () =>
        new Promise(resolve => {
          answer = () => resolve(null);
        }),
    });

    const pressing = press(result.current, editor);
    rerender(options({ currentLocale: "es" }));
    answer();
    await pressing;

    expect(editor.publish).not.toHaveBeenCalled();
  });

  it("says the work was saved when a step refuses after the press saved it", async () => {
    const { result } = smartPublish({ live: true });
    const refused = {
      ok: false as const,
      reason: "cancelled" as const,
      message: "Publishing was cancelled.",
      beforeWrite: true as const,
    };
    const editor = host({
      unsaved: () => true,
      goingLive: () => Promise.resolve(refused),
    });

    await expect(press(result.current, editor)).resolves.toEqual({
      ...refused,
      stored: true,
    });

    expect(editor.save).toHaveBeenCalled();
    expect(editor.publish).not.toHaveBeenCalled();
  });

  it("runs none where the press opens the choice instead, which asks of what it publishes", async () => {
    api.publishParts.mockResolvedValue(SPANISH_TOO);
    const { result } = smartPublish();
    const editor = host();

    await press(result.current, editor);

    expect(open).toHaveBeenCalledTimes(1);
    expect(editor.goingLive).not.toHaveBeenCalled();
  });

  it("runs them before publishing a document the page has not read yet", async () => {
    const { result } = smartPublish({ currentLocale: undefined });
    const order: string[] = [];
    // Offered while the page reads it: the press publishes as always.
    const publish = result.current;
    expect(publish).toBeDefined();

    await press(
      publish,
      host({
        goingLive: () => {
          order.push("going live");
          return Promise.resolve(null);
        },
        publish: () => {
          order.push("publish");
          return Promise.resolve(STORED);
        },
      })
    );

    expect(order).toEqual(["going live", "publish"]);
  });
});
