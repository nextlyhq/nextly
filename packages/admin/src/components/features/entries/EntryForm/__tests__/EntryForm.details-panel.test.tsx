/**
 * The document panel beside the form's body in a document view's Details:
 * the form's own sections in the form's own order, plugins' among them, each
 * once; a value changed there is the value every part of the editor reads;
 * and the view's own field, drawn among the others where the view asks.
 */
import { ShortcutProvider } from "@nextlyhq/ui";
import { QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { AdminContributionsMeta } from "nextly/config";
import { useEffect, type ReactElement, type ReactNode } from "react";
import { useWatch } from "react-hook-form";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  cleanup,
  createTestQueryClient,
  screen,
  within,
} from "@admin/__tests__/utils";
import {
  useDocumentHistory,
  type ViewedVersion,
} from "@admin/components/features/versions/document-history-context";
import {
  clearRegistry,
  registerComponent,
  type DocumentViewProps,
} from "@admin/lib/plugins/component-registry";
import {
  clearDocumentViews,
  registerDocumentViews,
} from "@admin/lib/plugins/document-view-registry";

const meta = vi.hoisted(() => ({
  contributions: undefined as AdminContributionsMeta | undefined,
}));

// The panel's details read, answered with nothing, so the panel is drawn on
// the first render.
vi.mock("../entry-details-read", async importOriginal => ({
  ...(await importOriginal<typeof import("../entry-details-read")>()),
  useEntryDetailsRead: () => ({ details: undefined, settled: true }),
}));
vi.mock("@admin/context/providers/BrandingProvider", async importOriginal => ({
  ...(await importOriginal<
    typeof import("@admin/context/providers/BrandingProvider")
  >()),
  useBranding: () => ({ contributions: meta.contributions }),
}));
vi.mock("@admin/hooks/useDashboardUser", () => ({
  useDashboardUser: () => ({ user: { id: "u1" } }),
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
    discard: () => {},
    restore: () => {},
    restoreChecked: () => Promise.resolve("changed"),
    take: () => {},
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

import { useDocumentValues } from "../document-values";
import {
  DocumentDetailsBody,
  useDocumentViewUnsaved,
} from "../DocumentViewBody";
import { EntryForm } from "../EntryForm";

const VIEW = "@acme/pb/admin#Builder";
const FIELD = "@acme/pb/admin#Field";
const NOTES = "@acme/a/admin#Notes";
const SCORE = "@acme/b/admin#Score";
const TAB = "@acme/b/admin#Tab";

const collection = {
  name: "pages",
  slug: "pages",
  label: "Pages",
  status: true,
  fields: [
    { name: "title", type: "text", label: "Title" },
    {
      name: "layout",
      type: "blocks",
      label: "Layout",
      admin: { component: FIELD },
    },
    { name: "summary", type: "text", label: "Summary" },
  ],
} as never;
/** The same collection with the view's own field inside a group. */
const grouped = {
  ...(collection as object),
  fields: [
    { name: "title", type: "text", label: "Title" },
    {
      name: "hero",
      type: "group",
      label: "Hero",
      fields: [
        {
          name: "body",
          type: "blocks",
          label: "Body",
          admin: { component: FIELD },
        },
      ],
    },
    { name: "summary", type: "text", label: "Summary" },
  ],
} as never;
const entry = {
  id: "e1",
  title: "Hello",
  summary: "Short",
  status: "draft",
} as never;

/** Whether the view has its own field drawn in the form's body. */
const drawing = { field: false, path: "layout" };

/** The past version the history has on screen, if any. */
const past: { version: ViewedVersion | null } = { version: null };

/** A past version of the entry holding `snapshot`. */
const versionHolding = (snapshot: Record<string, unknown>): ViewedVersion => ({
  versionNo: 3,
  snapshot,
  locale: null,
  withheld: [],
  isLoading: false,
  error: null,
  scope: { kind: "collection", slug: "pages", entryId: "e1" },
  comparedWith: { kind: "first" },
  about: null,
});

/** A view showing the form's body, and the title as its own bar reads it. */
function Builder({ control }: DocumentViewProps): ReactElement {
  const title: unknown = useWatch({ control: control as never, name: "title" });
  // As the history's own list does when a version is chosen in it.
  const { setViewing } = useDocumentHistory();
  useEffect(() => setViewing(past.version), [setViewing]);
  return (
    <div>
      <output data-testid="bar-title">{String(title)}</output>
      <div data-testid="details">
        <DocumentDetailsBody
          unsaved={{ path: drawing.path, value: ["from the canvas"] }}
          drawsField={drawing.field}
        />
      </div>
    </div>
  );
}

function Providers({ children }: { children: ReactNode }): ReactElement {
  return (
    <QueryClientProvider client={createTestQueryClient()}>
      <ShortcutProvider isApple={false}>{children}</ShortcutProvider>
    </QueryClientProvider>
  );
}

function renderDetails(shown = collection): void {
  window.history.pushState(
    null,
    "",
    "/admin/collections/pages/e1/builder?view=details"
  );
  render(
    <EntryForm
      collection={shown}
      entry={entry}
      mode="edit"
      documentView={{ component: VIEW, onExit: () => {}, fieldType: "blocks" }}
    />,
    { wrapper: Providers }
  );
}

const details = () => within(screen.getByTestId("details"));
const panel = () =>
  details().getByRole("complementary", { name: "Document panel" });

/** The panel's sections, by heading, in the order they are drawn. */
const sections = () =>
  [...panel().querySelectorAll("[data-panel-section]")].map(section =>
    section.getAttribute("data-panel-section")
  );

beforeEach(() => {
  window.localStorage.clear();
  drawing.field = false;
  drawing.path = "layout";
  past.version = null;
  registerComponent(VIEW, Builder);
  registerComponent(FIELD, (() => (
    <p data-testid="own-field">{JSON.stringify(useDocumentViewUnsaved())}</p>
  )) as never);
  registerComponent(NOTES, (() => <p>Two notes</p>) as never);
  registerComponent(SCORE, (() => {
    const values = useDocumentValues(["title"]);
    return <p data-testid="score">{String(values?.title)}</p>;
  }) as never);
  registerComponent(TAB, (() => <p>Search settings</p>) as never);
  registerDocumentViews([
    { fieldType: "blocks", path: "builder", component: VIEW },
  ]);
  meta.contributions = {
    "collection.edit": {
      tab: [
        {
          plugin: "@acme/b",
          id: "acme-b.tab",
          kind: "tab",
          label: "Search",
          component: TAB,
        },
      ],
      sidebarSection: [
        { builtIn: "status" },
        { builtIn: "publishing" },
        {
          plugin: "@acme/a",
          id: "acme-a.notes",
          kind: "sidebarSection",
          label: "Notes",
          component: NOTES,
          after: "publishing",
        },
        { builtIn: "language" },
        { builtIn: "details" },
        {
          plugin: "@acme/b",
          id: "acme-b.score",
          kind: "sidebarSection",
          label: "Score",
          component: SCORE,
          after: "details",
        },
      ],
    },
  } as AdminContributionsMeta;
});

afterEach(() => {
  cleanup();
  clearRegistry();
  clearDocumentViews();
});

describe("the document panel in a document view's Details", () => {
  it("draws the form's sections beside its fields, plugins' among them, each once and in the form's order", () => {
    renderDetails();

    expect(sections()).toEqual(["Status", "Notes", "Score", "Details"]);
    // Beside the fields, not among them.
    expect(panel().contains(details().getByLabelText("Summary"))).toBe(false);
  });

  it("shows a plugin's tab once, beside the form's own", () => {
    renderDetails();

    expect(
      details()
        .getAllByRole("tab")
        .map(tab => tab.textContent)
    ).toEqual(["Content", "Search"]);
  });

  it("stays in Details for an author who folded the form's panel", () => {
    window.localStorage.setItem("nextly:admin:entry-rail-collapsed", "true");
    renderDetails();

    expect(sections()).toContain("Details");
    // The panel carries the id, so the fields' column does not repeat it.
    expect(
      [...document.querySelectorAll("span")].filter(
        line => line.textContent === "ID:"
      )
    ).toEqual([]);
  });

  it("gives a value changed there to the view and to a plugin's section at once", async () => {
    renderDetails();
    const title = details().getByLabelText("Title");
    await userEvent.type(title, " there");

    expect(title).toHaveValue("Hello there");
    expect(screen.getByTestId("bar-title")).toHaveTextContent("Hello there");
    expect(screen.getByTestId("score")).toHaveTextContent("Hello there");
  });

  it("leaves the view's own field out unless the view has it drawn", () => {
    renderDetails();
    expect(screen.queryByTestId("own-field")).toBeNull();
  });

  it("draws the view's own field in its place, told what the view holds", () => {
    drawing.field = true;
    renderDetails();

    const field = details().getByTestId("own-field");
    expect(JSON.parse(field.textContent ?? "")).toEqual({
      path: "layout",
      value: ["from the canvas"],
    });
    expect(
      field.compareDocumentPosition(details().getByLabelText("Summary")) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).not.toBe(0);
  });

  it("shows a past version's fields without the view's own field", async () => {
    drawing.field = true;
    past.version = versionHolding({
      title: "Then",
      summary: "As it was",
      layout: ["then"],
    });
    renderDetails();

    expect(await details().findByDisplayValue("As it was")).toBeInTheDocument();
    // One only: the live field's line, put away with the live fields.
    const lines = details().getAllByTestId("own-field");
    expect(lines).toHaveLength(1);
    expect(lines[0]?.closest('[aria-hidden="true"]')).not.toBeNull();
  });

  it("tells a past version's field in a group nothing of what the view holds now", async () => {
    drawing.field = true;
    drawing.path = "hero.body";
    past.version = versionHolding({
      title: "Then",
      summary: "As it was",
      hero: { body: ["then"] },
    });
    renderDetails(grouped);

    expect(await details().findByDisplayValue("As it was")).toBeInTheDocument();
    const told = (field: HTMLElement): unknown =>
      JSON.parse(field.textContent ?? "");
    const fields = details().getAllByTestId("own-field");
    const live = fields.filter(
      field => field.closest('[aria-hidden="true"]') !== null
    );
    const then = fields.filter(field => !live.includes(field));
    // The live field, put away under the version, is still told.
    expect(live.map(told)).toEqual([
      { path: "hero.body", value: ["from the canvas"] },
    ]);
    expect(then.map(told)).toEqual([null]);
  });
});
