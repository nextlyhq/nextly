/**
 * The place tabs on a past version of a document: the strip is drawn again
 * (while a version is on screen today it is withheld), each tab that edits
 * fields of the document carries what the comparison says changed in them,
 * the content tab carries what changed outside them, a tab that edits no
 * field carries nothing, no count is shown while the comparison has not been
 * read, a count the page names stands whatever the tab set itself, and the
 * live document hands its tabs the form's control as before.
 *
 * The version is published the way the history panel publishes it, through
 * the document-history context: the document bar stands in for the panel and
 * calls `setViewing` with what a test has set. The comparison is answered by
 * standing in for the two hooks that read it, so the fixture, not the
 * server, names what changed. The version's own field body is stood in for
 * as the layout tests stand the banners in: what is read here is the strip
 * and what its tabs receive, not the version's fields.
 */
import { ShortcutProvider } from "@nextlyhq/ui";
import { QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { AdminContributionsMeta } from "nextly/config";
import type { ReactElement, ReactNode } from "react";
import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { useFormContext, useFormState } from "react-hook-form";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  act,
  cleanup,
  createTestQueryClient,
  screen,
  waitFor,
  within,
} from "@admin/__tests__/utils";
import {
  HeaderTrail,
  HeaderTrailProvider,
} from "@admin/components/layout/header/HeaderTrail";
import {
  useDocumentHistory,
  type ViewedVersion,
} from "@admin/components/features/versions/document-history-context";
import {
  changesCountText,
  type VersionChanges,
} from "@admin/components/features/versions/version-changes";
import { PREVIOUS_BASELINE } from "@admin/components/features/versions/version-pairing";
import { registerComponent } from "@admin/lib/plugins/component-registry";
import type { FieldDiff, VersionDiff } from "@admin/services/versionApi";

const SIGNED_IN = "11111111-1111-4111-8111-111111111111";

// What the admin metadata delivers to the edit page's place, who is signed
// in, and what the comparison of the version on screen has answered with,
// set per case.
const meta = vi.hoisted(() => ({
  contributions: undefined as AdminContributionsMeta | undefined,
  /**
   * The comparison the server answers with, as the diff reads' fixture: the
   * real comparison chain — host, pair, changes, readable membership — runs
   * over it, so what the badges say is computed, not mocked in.
   */
  diff: { current: null as unknown },
  /**
   * Whether the last read of the comparison failed: the answer read before
   * it stays in hand, as a failed refetch leaves it.
   */
  diffFailed: false,
  user: { id: "11111111-1111-4111-8111-111111111111" } as { id: string } | null,
  changes: null as VersionChanges | null,
  /**
   * The fields the comparison covers readably, changed or not — set per
   * case, so a test can hold a field the current schema no longer names and
   * see which total counts it.
   */
  readable: [] as readonly string[],
  /**
   * Whether the version's own body is drawn as the editor draws it, rather
   * than stood in for, where a case reads its comparison bar's moves.
   */
  realVersionBody: false,
}));

// The version on screen, as the history panel would publish it.
const viewed = vi.hoisted(() => ({ current: null as ViewedVersion | null }));

// What each delivered tab was last drawn with, and the `setBadge` it was
// last handed, read by the tests after a render.
const drawn = vi.hoisted(() => ({
  seo: undefined as Record<string, unknown> | undefined,
  extras: undefined as Record<string, unknown> | undefined,
  /**
   * What React Hook Form's context answered the seo tab's own
   * `useFormContext` with, read as its values, as it drew, and again after
   * the tab wrote through it.
   */
  seoForm: undefined as Record<string, unknown> | undefined,
  seoFormAfterWrite: undefined as Record<string, unknown> | undefined,
  /** The live document's form, as the bar above the tabs holds it. */
  liveForm: undefined as Record<string, unknown> | undefined,
  /** Whether the live document's form is dirty. */
  liveDirty: undefined as boolean | undefined,
  /** What the seo tab's own document hooks answered, as it drew. */
  seoHooks: undefined as
    | {
        values: Readonly<Record<string, unknown>> | null;
        field: { value: unknown; writable: boolean } | null;
        wrote: boolean | undefined;
        /** The document's text fields, as `useDocumentFieldsOfType` finds them. */
        textFields: { path: string; value: unknown }[] | null;
      }
    | undefined,
}));
const setters = vi.hoisted(() => ({
  seo: undefined as ((badge: unknown) => void) | undefined,
  extras: undefined as ((badge: unknown) => void) | undefined,
}));

vi.mock("@admin/context/providers/BrandingProvider", async importOriginal => ({
  ...(await importOriginal<
    typeof import("@admin/context/providers/BrandingProvider")
  >()),
  useBranding: () => ({ contributions: meta.contributions }),
}));
vi.mock("@admin/hooks/useDashboardUser", () => ({
  useDashboardUser: () => ({ user: meta.user }),
}));

vi.mock("@admin/hooks/queries/useDocumentLock", () => ({
  useDocumentLock: () => ({
    state: { status: "held-by-me" },
    takeOver: vi.fn(),
    requestAccess: vi.fn(),
  }),
}));
vi.mock("@admin/hooks/useAutosaveRecovery", () => ({
  useAutosaveRecovery: () => ({
    offer: null,
    isResolved: true,
    dismiss: () => {},
    restore: () => {},
  }),
}));
vi.mock("@admin/hooks/useDocumentAutosave", async importOriginal => ({
  ...(await importOriginal<
    typeof import("@admin/hooks/useDocumentAutosave")
  >()),
  useDocumentAutosave: () => ({ status: "idle", lastSavedAt: null }),
}));
vi.mock("@admin/hooks/useLocalization", () => ({
  useLocalization: () => ({
    enabled: false,
    locales: [],
    defaultLocale: "en",
    fallback: true,
    getLocale: () => undefined,
  }),
}));
vi.mock("@admin/hooks/useCan", () => ({ useCan: () => true }));
vi.mock("@admin/hooks/useCanRequest", async importOriginal => ({
  ...(await importOriginal<typeof import("@admin/hooks/useCanRequest")>()),
  useCanRequest: () => true,
}));
// The banners, as markers drawn whatever the document's state.
vi.mock("../DocumentLockBanner", () => ({
  DocumentLockBanner: () => <p>lock banner</p>,
}));
vi.mock("../AutosaveRecoveryBanner", () => ({
  LiveDocumentRecoveryOffer: () => <p>recovery banner</p>,
}));

// The document bar, as the place the history panel's publication arrives
// through: it publishes the version a test has set, as the panel does.
// The comparison the server answers with: the two diff reads the
// comparison chain makes, answered by the fixture a test has set.
vi.mock("@admin/hooks/queries/useVersions", async importOriginal => ({
  ...(await importOriginal<object>()),
  useVersionDiff: () => ({
    data: meta.diff.current ?? undefined,
    isError: meta.diffFailed,
    refetch: () => {},
  }),
  useBaselineDiff: () => ({
    data: undefined,
    isError: false,
    refetch: () => {},
  }),
}));
vi.mock("../DocumentBar", () => ({
  DocumentBar: () => {
    const { setViewing } = useDocumentHistory();
    // The live document's form, as React Hook Form's context names it here:
    // the bar sits above the tabs, inside the editor's own provider. Its
    // state is subscribed, so what a test reads after a tab's write is what
    // the form holds then.
    const live = useFormContext<Record<string, unknown>>();
    const liveState = useFormState();
    drawn.liveForm = { ...live.getValues() };
    drawn.liveDirty = liveState.isDirty;
    useEffect(() => {
      setViewing(viewed.current);
    }, [setViewing]);
    return <div data-testid="document-bar" />;
  },
}));

vi.mock(
  "@admin/components/features/versions/viewed-version-host",
  async importOriginal => {
    const actual =
      await importOriginal<
        typeof import("@admin/components/features/versions/viewed-version-host")
      >();
    return {
      ...actual,
      ViewedVersionBody: (
        props: Parameters<typeof actual.ViewedVersionBody>[0]
      ) =>
        meta.realVersionBody ? (
          <actual.ViewedVersionBody {...props} />
        ) : (
          <StandInVersionBody {...props} />
        ),
    };
  }
);

/** The version's body, stood in for: its banner, and the content under it. */
function StandInVersionBody({
  children,
  bannerSlot,
}: {
  children?: ReactNode;
  bannerSlot?: HTMLElement | null;
}) {
  const banner = <p>version banner</p>;
  return (
    <>
      {bannerSlot ? createPortal(banner, bannerSlot) : banner}
      <p>version content</p>
      {children}
    </>
  );
}

// The "Compared with" choice, as the address keeps it: the version before it.
vi.mock(
  "@admin/components/features/versions/history-address",
  async importOriginal => ({
    ...(await importOriginal<
      typeof import("@admin/components/features/versions/history-address")
    >()),
    useComparedWithAddress: () => ({
      compare: PREVIOUS_BASELINE,
      setCompare: () => {},
    }),
  })
);

import {
  useDocumentField,
  useDocumentFieldsOfType,
  useDocumentValues,
} from "../document-values";
import { EntryForm } from "../EntryForm";

function Providers({ children }: { children: ReactNode }): ReactElement {
  return (
    <QueryClientProvider client={createTestQueryClient()}>
      <ShortcutProvider isApple={false}>
        <HeaderTrailProvider>
          <HeaderTrail />
          {children}
        </HeaderTrailProvider>
      </ShortcutProvider>
    </QueryClientProvider>
  );
}

const posts = {
  name: "posts",
  slug: "posts",
  label: "Posts",
  labels: { singular: "Post", plural: "Posts" },
  status: true,
  fields: [
    { name: "title", type: "text", label: "Title" },
    { name: "seo", type: "text", label: "SEO" },
    { name: "body", type: "text", label: "Body" },
  ],
} as never;

const entry = {
  id: "p1",
  title: "Hello world",
  seo: "Live seo",
  body: "",
  status: "draft",
} as never;

const SEO_TAB = "@acme/a/admin#SeoTab";
registerComponent(SEO_TAB, ((props: Record<string, unknown>) => {
  drawn.seo = props;
  setters.seo = props.setBadge as (badge: unknown) => void;
  // The form React Hook Form's context names, as a plugin asking for it
  // would see: whose values the tab's own form reads answer.
  const form = useFormContext<Record<string, unknown>>();
  drawn.seoForm = { ...form.getValues() };
  // A tab that writes through that context, as one could: once, while a past
  // version is on screen, from an effect after the draw.
  const wrote = useRef(false);
  useEffect(() => {
    if (wrote.current || props.pastVersion === undefined) return;
    wrote.current = true;
    form.setValue("seo", "Written through the context", { shouldDirty: true });
    drawn.seoFormAfterWrite = { ...form.getValues() };
  }, [form, props.pastVersion]);
  // The public document hooks, as a plugin's tab reads and writes through
  // them: what they answer here is what the tab is told the document holds.
  const values = useDocumentValues(["seo"]);
  const field = useDocumentField("seo");
  const textFieldsOf = useDocumentFieldsOfType("text");
  drawn.seoHooks = {
    textFields:
      textFieldsOf === null
        ? null
        : textFieldsOf().map(({ path, value }) => ({ path, value })),
    values,
    field:
      field === null ? null : { value: field.value, writable: field.writable },
    wrote: drawn.seoHooks?.wrote,
  };
  return (
    <button
      type="button"
      data-testid="seo-tab"
      onClick={() => {
        if (drawn.seoHooks)
          drawn.seoHooks.wrote = field?.set("Written") ?? false;
      }}
    >
      seo tab
    </button>
  );
}) as never);
const EXTRAS_TAB = "@acme/a/admin#ExtrasTab";
registerComponent(EXTRAS_TAB, ((props: Record<string, unknown>) => {
  drawn.extras = props;
  setters.extras = props.setBadge as (badge: unknown) => void;
  return <p data-testid="extras-tab">extras tab</p>;
}) as never);

/** One tab that edits the document's seo field, and one that edits none. */
function deliverTabs(): void {
  meta.contributions = {
    "collection.edit": {
      tab: [
        {
          plugin: "@acme/a",
          id: "acme-a.seo",
          kind: "tab",
          label: "SEO",
          component: SEO_TAB,
          fields: ["seo"],
        },
        {
          plugin: "@acme/a",
          id: "acme-a.extras",
          kind: "tab",
          label: "Extras",
          component: EXTRAS_TAB,
        },
      ],
    },
  } as AdminContributionsMeta;
}

function renderEditor() {
  return render(<EntryForm collection={posts} entry={entry} mode="edit" />, {
    wrapper: Providers,
  });
}

/** The version on screen: every field of the document, as it was stored. */
function versionOnScreen(): ViewedVersion {
  return {
    versionNo: 3,
    snapshot: { title: "Old title", seo: "Old seo", body: "Old body" },
    locale: null,
    withheld: [],
    isLoading: false,
    error: null,
    scope: { kind: "collection", slug: "posts", entryId: "p1" },
    comparedWith: { kind: "version", versionNo: 2 },
    about: null,
  };
}

/** One changed field of the comparison, as the server's answer names it. */
function changedField(name: string): FieldDiff {
  return {
    kind: "value",
    name,
    label: name,
    type: "text",
    status: "changed",
    before: "before",
    after: "after",
  } as FieldDiff;
}

/** The comparison's answer: every field of the document changed. */
function readChanges(): VersionChanges {
  return {
    byField: new Map(
      (["title", "seo", "body"] as const).map(name => [
        name,
        changedField(name),
      ])
    ),
    total: 3,
    readable: ["title", "seo", "body"],
    incomplete: false,
    whenNone: "unseen",
  };
}

/** The editor with both tabs delivered, on the version, its comparison read. */
/**
 * The comparison the server answers with: every named field changed, for the
 * pair the default baseline makes (the version before it, against the one on
 * screen).
 */
function diffFixture(names: readonly string[]): VersionDiff {
  return {
    from: 2,
    to: 3,
    locale: null,
    hasChanges: true,
    fields: names.map(name => changedField(name)),
  } as VersionDiff;
}

function renderOnVersion() {
  deliverTabs();
  meta.changes = readChanges();
  meta.readable = ["title", "seo", "body"];
  meta.diff.current = diffFixture(["title", "seo", "body"]);
  viewed.current = versionOnScreen();
  return renderEditor();
}

/** The pill a trigger draws for its count, if it draws one. */
const pillOf = (tab: HTMLElement) => tab.querySelector("[data-tab-badge]");

beforeEach(() => {
  meta.contributions = undefined;
  meta.user = { id: SIGNED_IN };
  meta.changes = null;
  meta.readable = [];
  meta.diff.current = null;
  meta.diffFailed = false;
  meta.realVersionBody = false;
  viewed.current = null;
  drawn.seo = undefined;
  drawn.extras = undefined;
  drawn.seoForm = undefined;
  drawn.seoFormAfterWrite = undefined;
  drawn.liveForm = undefined;
  drawn.liveDirty = undefined;
  drawn.seoHooks = undefined;
  setters.seo = undefined;
  setters.extras = undefined;
  window.localStorage.clear();
});
afterEach(() => {
  vi.restoreAllMocks();
  cleanup();
  window.localStorage.clear();
});

describe("the place tabs on a past version of a document", () => {
  it("draws the strip again: the content tab first, then the delivered tabs", () => {
    renderOnVersion();

    const content = screen.getByRole("tab", { name: /^Content/ });
    const seo = screen.getByRole("tab", { name: /^SEO/ });
    const extras = screen.getByRole("tab", { name: "Extras" });
    // The content tab opens the strip and the delivered tabs follow it, in
    // the order the server sent them.
    expect(
      content.compareDocumentPosition(seo) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(
      seo.compareDocumentPosition(extras) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it("a tab that edits fields carries what changed in them, in words and beside its label", async () => {
    renderOnVersion();

    const words = changesCountText({ changed: 1, total: 1, incomplete: false });
    const seo = screen.getByRole("tab", { name: /^SEO/ });
    await waitFor(() => expect(seo).toHaveAccessibleName(`SEO 1, ${words}`));
    expect(pillOf(seo)).toHaveTextContent("1");
  });

  it("the content tab carries what changed outside the fields the tabs edit", async () => {
    renderOnVersion();

    const words = changesCountText({ changed: 2, total: 2, incomplete: false });
    const content = screen.getByRole("tab", { name: /^Content/ });
    await waitFor(() =>
      expect(content).toHaveAccessibleName(`Content 2, ${words}`)
    );
    expect(pillOf(content)).toHaveTextContent("2");
  });

  it("a tab that edits no field of the document shows no count", () => {
    renderOnVersion();

    const extras = screen.getByRole("tab", { name: "Extras" });
    expect(pillOf(extras)).toBeNull();
    expect(extras).toHaveAccessibleName("Extras");
  });

  it("hands a tab the version's values and a held document, and no control", () => {
    renderOnVersion();

    expect(drawn.seo?.control).toBeUndefined();
    expect(drawn.seo?.pastVersion).toEqual({
      values: { title: "Old title", seo: "Old seo", body: "Old body" },
      loading: false,
      failed: false,
    });
    expect(drawn.seo?.documentLock).toEqual({
      readOnly: true,
      actionsDisabled: true,
    });
  });

  it("answers a tab's document hooks with the version, and takes no write", () => {
    renderOnVersion();

    // The live form under the version holds "Live seo"; a past version's tab
    // is told the version's value, through the public hooks too.
    expect(drawn.seoHooks?.values).toEqual({ seo: "Old seo" });
    expect(drawn.seoHooks?.field).toEqual({
      value: "Old seo",
      writable: false,
    });
    act(() => {
      screen.getByTestId("seo-tab").click();
    });
    expect(drawn.seoHooks?.wrote).toBe(false);
  });

  it("answers a tab's useFormContext with the version's form, and a write leaves the live one alone", () => {
    renderOnVersion();

    // The live form above the panel holds "Hello world" and "Live seo": a
    // plugin tab asking React Hook Form's context for a form is answered
    // with the version's own, so it cannot reach the live one through it.
    expect(drawn.seoForm).toEqual({
      title: "Old title",
      seo: "Old seo",
      body: "Old body",
    });
    // The tab wrote through its context form, and the write landed there.
    expect(drawn.seoFormAfterWrite?.seo).toBe("Written through the context");
    // The live form is untouched and clean: it holds what the author typed,
    // and the next Save after the version closes stores none of the write.
    expect(drawn.liveForm?.seo).toBe("Live seo");
    expect(drawn.liveDirty).toBe(false);
  });

  it("finds the version's fields of a type, among the document's own declarations", () => {
    renderOnVersion();

    // Every text field the document declares, holding what the version
    // stored: the version's form knows the fields, not only their values.
    expect(drawn.seoHooks?.textFields).toEqual([
      { path: "title", value: "Old title" },
      { path: "seo", value: "Old seo" },
      { path: "body", value: "Old body" },
    ]);
  });

  it("tells a tab while the version is still being read", () => {
    deliverTabs();
    meta.changes = readChanges();
    viewed.current = {
      ...versionOnScreen(),
      snapshot: undefined,
      isLoading: true,
    };
    renderEditor();

    expect(drawn.seo?.pastVersion).toMatchObject({
      loading: true,
      failed: false,
    });
  });

  it("tells a tab when the version could not be read", () => {
    deliverTabs();
    meta.changes = readChanges();
    viewed.current = {
      ...versionOnScreen(),
      snapshot: undefined,
      isLoading: false,
      error: new Error("the version read failed"),
    };
    renderEditor();

    // Its values are empty because the read failed, not because the version
    // held none: the tab is told so, and that it is not still loading.
    expect(drawn.seo?.pastVersion).toMatchObject({
      values: {},
      loading: false,
      failed: true,
    });
  });

  it("shows no count while the comparison has not been read", () => {
    deliverTabs();
    viewed.current = versionOnScreen();
    // The comparison read is still on its way, so nothing names a count yet.
    renderEditor();

    expect(screen.getByRole("tab", { name: "Content" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "SEO" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Extras" })).toBeInTheDocument();
    expect(
      screen.getByRole("tablist").querySelectorAll("[data-tab-badge]")
    ).toHaveLength(0);
  });

  it("shows no count while the comparison failed, though an earlier answer is still in hand", () => {
    // A refetch that failed leaves the answer read before it in the cache:
    // the changes are there, but the page says it could not read them.
    meta.diffFailed = true;
    renderOnVersion();

    expect(screen.getByRole("tab", { name: "Content" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "SEO" })).toBeInTheDocument();
    expect(
      screen.getByRole("tablist").querySelectorAll("[data-tab-badge]")
    ).toHaveLength(0);
  });

  it("counts a change the current schema no longer names, in a total that holds it", async () => {
    deliverTabs();
    meta.changes = readChanges();
    // The comparison covers a field the version held that the content type
    // no longer has: its change is real, and the total that holds it is the
    // comparison's own readable membership, not the page's current fields.
    meta.readable = ["title", "seo", "body", "ghost"];
    meta.diff.current = diffFixture(["title", "seo", "body", "ghost"]);
    viewed.current = versionOnScreen();
    renderEditor();

    // Title, body and the removed field changed outside the tabs' fields;
    // the total holds all three, from the comparison's own membership.
    const words = changesCountText({ changed: 3, total: 3, incomplete: false });
    const content = screen.getByRole("tab", { name: /^Content/ });
    await waitFor(() =>
      expect(content).toHaveAccessibleName(`Content 3, ${words}`)
    );
    expect(pillOf(content)).toHaveTextContent("3");
  });

  it("on the live document a tab is handed the control as before, and its own count stands", () => {
    deliverTabs();
    meta.changes = readChanges();
    renderEditor();

    expect(drawn.seo?.control).toBeDefined();
    expect(drawn.seo?.pastVersion).toBeUndefined();
    expect(drawn.seo?.documentLock).toEqual({
      readOnly: false,
      actionsDisabled: false,
    });
    // No count of the page's own is set on the live view, so a tab's own
    // count is the one shown.
    act(() => setters.seo?.({ count: 4, label: "4 things to fix" }));
    const seo = screen.getByRole("tab", { name: /^SEO/ });
    expect(seo).toHaveAccessibleName("SEO 4, 4 things to fix");
    expect(pillOf(seo)).toHaveTextContent("4");
  });

  it("keeps the version's comparison bar on screen while a plugin's tab is open, and hides the content", async () => {
    renderOnVersion();
    expect(screen.getByText("version banner")).toBeVisible();
    // Something of the content's own, shown while the content tab is.
    const content = screen.getByText("version content");
    expect(content).toBeVisible();

    await userEvent.click(screen.getByRole("tab", { name: /^SEO/ }));

    expect(screen.getByTestId("seo-tab")).toBeVisible();
    // The bar is drawn above the column, from inside the content: still
    // there to choose another comparison from the plugin's tab.
    expect(screen.getByText("version banner")).toBeVisible();
    expect(content).not.toBeVisible();

    await userEvent.click(screen.getByRole("tab", { name: /^Content/ }));
    expect(content).toBeVisible();
    expect(screen.getByText("version banner")).toBeVisible();
  });

  it("brings the content back before the comparison bar moves to a change from a plugin's tab", async () => {
    meta.realVersionBody = true;
    renderOnVersion();
    await userEvent.click(screen.getByRole("tab", { name: /^SEO/ }));
    expect(screen.getByRole("tab", { name: /^SEO/ })).toHaveAttribute(
      "aria-selected",
      "true"
    );
    // Where each move lands, as the reader would see it.
    const landed = vi.spyOn(Element.prototype, "scrollIntoView");

    const bar = screen.getByRole("region", { name: "Comparison" });
    await userEvent.click(
      within(bar).getByRole("button", { name: "Next change" })
    );

    // The changes are drawn in the content: it is opened, and the move
    // lands on a change the reader can see.
    await waitFor(() =>
      expect(screen.getByRole("tab", { name: /^Content/ })).toHaveAttribute(
        "aria-selected",
        "true"
      )
    );
    await waitFor(() => expect(landed).toHaveBeenCalled());
    const target = landed.mock.contexts.at(-1) as HTMLElement;
    expect(target.id).toMatch(/^version-change-/);
    expect(target).toBeVisible();
  });

  it("a count the page names stands, whatever the tab set itself", async () => {
    renderOnVersion();

    act(() => setters.seo?.({ count: 9, label: "9 things to fix" }));
    act(() => setters.extras?.({ count: 9, label: "9 things to fix" }));

    // The seo tab's pill stays the page's count of its own scope's changes.
    const words = changesCountText({ changed: 1, total: 1, incomplete: false });
    const seo = screen.getByRole("tab", { name: /^SEO/ });
    await waitFor(() => expect(seo).toHaveAccessibleName(`SEO 1, ${words}`));
    expect(pillOf(seo)).toHaveTextContent("1");
    // The page names the extras tab no count, so none shows whatever it set.
    const extras = screen.getByRole("tab", { name: "Extras" });
    expect(pillOf(extras)).toBeNull();
    expect(extras).toHaveAccessibleName("Extras");
  });
});
