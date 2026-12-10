/**
 * The join between `EntryForm` and its header for the shareable link.
 *
 * The two halves are covered separately — `entry-address.test.tsx` pins the
 * locale outcomes, `DocumentBar.preview.test.tsx` pins what the header
 * renders given props — and neither sees the conjunction that consumes them.
 * Measured: removing the `unresolved` guard from `EntryForm` leaves all 126
 * tests in this directory green, because the helper is unchanged when its
 * caller stops consulting it. That is the same shape as the defect this whole
 * change repairs, where every layer was built and nothing joined them.
 *
 * So these assert the PROPS the header actually receives, rather than
 * reconstructing the decision here: a hand-copied condition keeps passing
 * after someone edits the line it exists to watch.
 */
import type { ReactNode } from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

import { render } from "@admin/__tests__/utils";
import {
  clearRegistry,
  registerComponent,
} from "@admin/lib/plugins/component-registry";
import { holdMountReads, type MountReads } from "@admin/test-utils/mount-reads";

const { headerProps, localization, settings } = vi.hoisted(() => ({
  headerProps: vi.fn(),
  localization: { current: { defaultLocale: "en" } },
  settings: { current: { siteUrl: "https://site.example" } },
}));

vi.mock("../DocumentBar", () => ({
  DocumentBar: (props: Record<string, unknown>) => {
    headerProps(props);
    return null;
  },
}));

vi.mock("@admin/hooks/useLocalization", () => ({
  useLocalization: () => ({
    enabled: true,
    locales: [],
    defaultLocale: localization.current.defaultLocale,
    fallback: true,
    getLocale: () => undefined,
  }),
}));

vi.mock("@admin/hooks/queries/useGeneralSettings", () => ({
  useGeneralSettings: () => ({ data: settings.current }),
}));

import { EntryForm } from "../EntryForm";
import { useDocumentPreview, type DocumentPreview } from "../EntryFormContext";

/** A localized collection with one text field, the minimum this form needs. */
const collection = {
  name: "posts",
  label: "Posts",
  localized: true,
  fields: [{ name: "title", type: "text", label: "Title" }],
} as never;

const entry = { id: "e1", title: "Hello" } as never;

/*
 * The form asks the server two things as it mounts: whether there is work to
 * recover, and for the document's claim. Their answers arrive after these
 * synchronous assertions, and left alone they land outside the test, update
 * state outside `act`, and log about it while the file is closing. So every
 * test asserts with both still held, and they are answered and waited for
 * here, before the form unmounts.
 */
let reads: MountReads;
beforeEach(() => {
  reads = holdMountReads();
});
afterEach(async () => {
  try {
    await reads.settle();
  } finally {
    // Even when settling gives up, so the next test wraps the setup's `fetch`
    // rather than this one's leftover hold.
    reads.restore();
  }
});

function renderForm(children?: ReactNode) {
  return render(
    <>
      <EntryForm collection={collection} entry={entry} mode="edit" />
      {children}
    </>
  );
}

/** The most recent props the header was rendered with. */
function lastHeaderProps(): Record<string, unknown> {
  const calls = headerProps.mock.calls;
  expect(calls.length, "the header was never rendered").toBeGreaterThan(0);
  return calls[calls.length - 1]?.[0] as Record<string, unknown>;
}

describe("EntryForm wires the shareable link into its header", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localization.current = { defaultLocale: "en" };
    settings.current = { siteUrl: "https://site.example" };
  });

  it("offers the link once the language resolves", () => {
    renderForm();

    expect(lastHeaderProps().isLinkAvailable).toBe(true);
  });

  it("withholds the link while the default locale is still blank", () => {
    // `useLocalization` reports `""` until the config loads. Minting then is a
    // 400, and dropping the claim to avoid that is a token covering every
    // translation — so the control is not offered at all.
    localization.current = { defaultLocale: "" };
    renderForm();

    expect(lastHeaderProps().isLinkAvailable).toBe(false);
    // Nothing to share either: a document with no resolvable language is
    // exactly the one a link must not be minted for.
    expect(lastHeaderProps().shareDocument).toBeUndefined();
  });

  it("mints against the resolved language, never the editor's sentinel", () => {
    // The default language is `locale === undefined` in the editor, and an
    // absent locale claim authorizes every locale.
    renderForm();

    expect(lastHeaderProps().shareDocument).toEqual({
      collection: "posts",
      entryId: "e1",
      locale: "en",
    });
  });

  it("passes no site url, because the browser is not where one is known", () => {
    // Asserted as an ABSENCE rather than left implicit. `settings` is a system
    // resource the sharing roles cannot read, so a site URL reaching the hook
    // from here would either be missing for exactly those roles or be the
    // admin's own origin standing in for the site's.
    renderForm();

    const shared = lastHeaderProps().shareDocument;
    expect(shared).not.toHaveProperty("siteUrl");
    expect(shared).not.toHaveProperty("previewRoute");
  });

  it("hands the header the document to share rather than only a flag", () => {
    // The header needs both: a flag with no document opens a popover with
    // nothing to make links for, which would look exactly like the feature
    // being unavailable.
    renderForm();

    expect(lastHeaderProps().shareDocument).toBeDefined();
  });
});

/*
 * The OTHER half of the same control, and the one that was missing entirely.
 *
 * `useEntryPreview` answers both of these and was called by nothing, so
 * `isPreviewAvailable` and `onPreview` arrived at the header as their defaults
 * and `PreviewActions` could only ever draw its copy-link shape. Every layer
 * existed — the hook, its 24 tests, the control's four shapes, the server
 * resolver — and nothing joined them, which is the defect this file's own
 * docblock describes for the link half.
 *
 * So these assert the PROPS the header receives, for the same reason the link
 * tests do: reconstructing the condition here would keep passing after someone
 * edits the line that decides it.
 */
describe("EntryForm wires the preview action into its header", () => {
  /** A collection that declares a preview, which the one above does not. */
  const previewable = {
    ...(collection as unknown as Record<string, unknown>),
    admin: { preview: { hasPreview: true, label: "View page" } },
  } as never;

  beforeEach(() => {
    vi.clearAllMocks();
    localization.current = { defaultLocale: "en" };
    settings.current = { siteUrl: "https://site.example" };
  });

  function renderPreviewable(mode: "edit" | "create" = "edit"): void {
    render(
      <EntryForm
        collection={previewable}
        {...(mode === "create" ? {} : { entry })}
        mode={mode}
      />
    );
  }

  it("offers the preview action when the collection declares one", () => {
    renderPreviewable();

    expect(lastHeaderProps().isPreviewAvailable).toBe(true);
  });

  it("hands the header a handler rather than only a flag", () => {
    // The same trap as the link half: `PreviewActions` draws nothing without
    // both, so a flag alone is indistinguishable from no preview at all — and
    // that is exactly the state this change repairs.
    renderPreviewable();

    expect(typeof lastHeaderProps().onPreview).toBe("function");
  });

  it("carries the collection's own label through", () => {
    // Proves the props come from the hook reading this collection rather than
    // from a default that would look identical on a collection labelled
    // "Preview".
    renderPreviewable();

    expect(lastHeaderProps().previewLabel).toBe("View page");
  });

  it("hands the header NO label where the collection declares none", () => {
    /*
     * The header gives one label to both the open-in-a-tab action and the pane
     * toggle, and the two default differently: "Preview" as a button's name,
     * "Show preview" as a sentence saying what the click does. Passing the
     * already-defaulted value made the toggle read "Preview" in BOTH states —
     * the one wording that reports nothing about what clicking will do — and
     * the fallback was unreachable for every ordinary collection.
     *
     * So the DECLARED value travels and absence is preserved, which is what
     * lets each control apply the default its own sentence takes.
     */
    renderForm();

    expect(lastHeaderProps().previewLabel).toBeUndefined();
  });

  it("offers nothing for a collection that declares no preview", () => {
    // The negative control. Without it, a wiring that hardcoded `true` would
    // satisfy every assertion above.
    renderForm();

    expect(lastHeaderProps().isPreviewAvailable).toBe(false);
    expect(lastHeaderProps().onPreview).toBeUndefined();
  });

  it("withholds the preview while the language is still unknown", () => {
    // The token's scope is what the preview route redirects from, so opening
    // without a resolved language sends the editor to the default translation
    // rather than the one on screen. The link half withholds here too, for a
    // different reason — an unscoped token grants every translation — and both
    // reasons bite.
    localization.current = { defaultLocale: "" };
    renderPreviewable();

    expect(lastHeaderProps().isPreviewAvailable).toBe(false);
    expect(lastHeaderProps().onPreview).toBeUndefined();
  });

  it("withholds the preview while the entry is unsaved", () => {
    // What opens renders the SAVED row, so on a create form the address names
    // nothing yet. Offering it would open a 404 the author cannot act on.
    renderPreviewable("create");

    expect(lastHeaderProps().isPreviewAvailable).toBe(false);
    expect(lastHeaderProps().onPreview).toBeUndefined();
  });
});

describe("EntryForm hands its preview to what it draws", () => {
  /*
   * A view drawn in the form's place hears the preview the header would have
   * offered, on the header's terms. A view is the probe because it is drawn
   * inside the editor's own context, as the page builder's entry view is.
   */
  const PROBE = "@acme/pb/admin#PreviewProbe";
  const heard = vi.fn<(preview: DocumentPreview | null) => void>();
  function Probe(): null {
    heard(useDocumentPreview());
    return null;
  }

  const previewable = {
    ...(collection as unknown as Record<string, unknown>),
    admin: { preview: { hasPreview: true } },
  } as never;

  beforeEach(() => {
    vi.clearAllMocks();
    localization.current = { defaultLocale: "en" };
    settings.current = { siteUrl: "https://site.example" };
    registerComponent(PROBE, Probe);
  });
  afterEach(async () => {
    // Answered while the view is still registered: this hook runs before the
    // file's own, and a render after the clear would look up a view that has
    // gone.
    await reads.settle();
    clearRegistry();
  });

  function lastHeard(): DocumentPreview | null | undefined {
    const calls = heard.mock.calls;
    expect(calls.length, "the view was never drawn").toBeGreaterThan(0);
    return calls[calls.length - 1]?.[0];
  }

  it("offers the preview where the collection declares one", () => {
    render(
      <EntryForm
        collection={previewable}
        entry={entry}
        mode="edit"
        documentView={{ component: PROBE, onExit: () => {} }}
      />
    );

    expect(typeof lastHeard()?.open).toBe("function");
    // A document view takes the window alone, so no pane opens beside it.
    expect(lastHeard()?.openBeside).toBeUndefined();
  });

  it("offers none where the header offers none", () => {
    render(
      <EntryForm
        collection={collection}
        entry={entry}
        mode="edit"
        documentView={{ component: PROBE, onExit: () => {} }}
      />
    );

    expect(lastHeard()).toBeNull();
  });
});
