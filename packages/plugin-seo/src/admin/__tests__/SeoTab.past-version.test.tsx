// @vitest-environment jsdom
/**
 * The SEO tab while a past version is on screen: it reads the page's SEO as
 * that version held it, from the values it is handed rather than the live
 * form, which it is not handed at all; it writes nothing, sets no count
 * beside its label (the page counts what the version changed), and does not
 * tell the side panel's SEO line, which speaks for the live document. While
 * the version is still being read, its panel waits.
 */
import "./dom-setup";

import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const seen = vi.hoisted(() => ({
  /** What the panel was last drawn with. */
  panel: undefined as Record<string, unknown> | undefined,
  /** The document the tab judged the version's levels from. */
  document: undefined as Record<string, unknown> | undefined,
  /** Each time the side panel's SEO line was told something. */
  statusLine: [] as unknown[],
}));

vi.mock("@nextlyhq/plugin-sdk/admin", async importOriginal => ({
  ...(await importOriginal<object>()),
  MediaPickerDialog: () => null,
  navigateTo: () => {},
  useDocumentLocale: () => null,
  // A past version's tab reads the values it is handed: a live field read
  // here would be the leak this tab must not make.
  useDocumentField: () => {
    throw new Error("a past version's tab reads no live field");
  },
}));
vi.mock("../SeoPanel", () => ({
  SeoPanel: (props: Record<string, unknown>) => {
    seen.panel = props;
    return <p>The SEO panel</p>;
  },
}));
vi.mock("../use-seo-tab-context", () => ({
  useSeoTabContext: () => ({ context: undefined, status: "ready" }),
}));
vi.mock("../share-images", () => ({
  useShareImages: (document: Record<string, unknown>) => {
    seen.document = document;
    return {
      imageId: undefined,
      chosenImage: undefined,
      contentImage: undefined,
      make: undefined,
    };
  },
}));
vi.mock("../status", async importOriginal => ({
  ...(await importOriginal<object>()),
  publishSeoStatus: (...args: unknown[]) => {
    seen.statusLine.push(args);
  },
}));

const { SeoTab } = await import("../SeoTab");

afterEach(() => {
  cleanup();
  seen.panel = undefined;
  seen.document = undefined;
  seen.statusLine = [];
});

const context = { userId: "u1", collection: "posts", entryId: "e1" } as never;
const entry = { id: "e1", seo: { metaTitle: "Live title" } };

function pastVersionTab(over: { loading?: boolean; failed?: boolean } = {}) {
  const setBadge = vi.fn();
  render(
    <SeoTab
      context={context}
      entry={entry}
      setBadge={setBadge}
      setLeftOut={() => {}}
      pastVersion={{
        values: { seo: { metaTitle: "Old title" } },
        loading: over.loading ?? false,
        failed: over.failed ?? false,
      }}
      documentLock={{ readOnly: true, actionsDisabled: true }}
    />
  );
  return { setBadge };
}

describe("the SEO tab on a past version", () => {
  it("reads the version's SEO, not the live document's, and takes no edit", () => {
    pastVersionTab();

    expect(seen.panel?.values).toEqual({ metaTitle: "Old title" });
    expect(seen.panel?.writable).toBe(false);
    expect(seen.panel?.status).toBe("ready");
  });

  it("sets no count of its own and leaves the side panel's line alone", () => {
    const { setBadge } = pastVersionTab();

    expect(setBadge).not.toHaveBeenCalled();
    expect(seen.statusLine).toEqual([]);
  });

  it("waits while the version is still being read", () => {
    pastVersionTab({ loading: true });

    expect(seen.panel?.status).toBe("loading");
  });

  it("says the version could not be read, rather than showing it as empty", () => {
    pastVersionTab({ failed: true });

    expect(seen.panel?.status).toBe("failed");
  });

  it("shows a version stored before the group existed as empty, not the live entry's", () => {
    render(
      <SeoTab
        context={context}
        entry={{
          id: "e1",
          title: "Live title",
          seo: { metaTitle: "Live SEO" },
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-02-02T00:00:00.000Z",
        }}
        setBadge={vi.fn()}
        setLeftOut={() => {}}
        pastVersion={{
          values: { title: "Old title" },
          loading: false,
          failed: false,
        }}
        documentLock={{ readOnly: true, actionsDisabled: true }}
      />
    );

    // No authored field of the live entry rides under the version's values,
    // so a version from before the group existed shows none of today's;
    // the built-in stamps still do, for the details that read them.
    expect(seen.panel?.values).toEqual({});
    expect(seen.document).toEqual({
      id: "e1",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-02-02T00:00:00.000Z",
      title: "Old title",
    });
  });
});
