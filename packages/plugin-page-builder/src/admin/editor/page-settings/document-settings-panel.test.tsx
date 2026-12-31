// @vitest-environment jsdom

/**
 * A document's own settings in the right panel: every row writing the
 * entry's own form, as its fields do, a page's one-line summaries, the fields
 * its collection marks for the panel, and where its other fields are.
 *
 * @module admin/editor/page-settings/document-settings-panel.test
 */
import type { DocumentKind } from "@nextlyhq/blocks-engine";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import * as React from "react";
import {
  useForm,
  useWatch,
  type Control,
  type FieldValues,
  type UseFormReturn,
} from "react-hook-form";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * What a plugin draws where the builder shows the page's search result;
 * null where no plugin adds a block, as without the SEO plugin. And what
 * each draw of that place was handed.
 */
const search: {
  block: React.ReactNode | null;
  asked: Record<string, unknown>[];
} = vi.hoisted(() => ({ block: null, asked: [] }));

/** A field the form's own list names, as the SDK answers it. */
interface ListedField {
  name: string;
  type: string;
  label: string;
  pageSettings?: true;
  shownBy?: string;
}

/**
 * What the document editor reports of the page: its other fields, in the
 * form's own list, where it is in its life, and whether it shows its fields
 * as Details. And what the form was asked to draw.
 */
const reported: {
  fields: ListedField[] | null;
  /** Those inside an unnamed group, which the form lists apart. */
  arranged: ListedField[];
  stage: { stage: string; label: string; detail?: string } | null;
  status: { status: string; hasWorkingDraft: boolean } | null;
  details: { shown: boolean; show: () => void } | null;
  drawn: { path: string; options: Record<string, unknown> }[];
} = vi.hoisted(() => ({
  fields: null,
  arranged: [],
  stage: null,
  status: null,
  details: null,
  drawn: [],
}));

/** The entry's form as the document editor holds it, for the SDK's hooks. */
const live: {
  form?: UseFormReturn<FieldValues>;
  writable: boolean;
  savedPath: string | null;
  /** Each write through the SDK's field, which marks the document changed. */
  sets: [string, unknown][];
  /** Which kind of document the editor has open. */
  identity: "collection" | "single";
} = { writable: true, savedPath: "/pricing", sets: [], identity: "collection" };

vi.mock("@nextlyhq/plugin-sdk/admin", () => ({
  useDocumentField: (path: string) => {
    const form = live.form!;
    const value: unknown = useWatch({ control: form.control, name: path });
    return {
      value,
      writable: live.writable,
      set: (next: unknown) => {
        live.sets.push([path, next]);
        form.setValue(path, next, { shouldDirty: true });
        return true;
      },
    };
  },
  useDocumentIdentity: () => ({ kind: live.identity, slug: "pages" }),
  // Nobody signed in: the type's plural reads its route, as with no
  // start-up read (`builder-route-read`).
  useCurrentUserId: () => null,
  usePluginRoute: (args: { enabled?: boolean; path: string }) => ({
    data:
      args.enabled === false
        ? undefined
        : args.path.startsWith("/loop-collections")
          ? {
              items: [
                {
                  slug: "pages",
                  label: "Pages",
                  singular: "Page",
                  fields: [],
                  relations: [],
                },
              ],
            }
          : { path: live.savedPath },
    error: null,
    refetch: () => Promise.resolve(),
  }),
  useDocumentLocale: () => null,
  useDocumentLifeStage: () => reported.stage,
  useDocumentStatus: () => reported.status,
  useDocumentDetails: () => reported.details,
  useEntryFieldsLayout: () =>
    reported.fields === null
      ? null
      : { contentFields: reported.fields, arrangedFields: reported.arranged },
  // The form's own renderer, standing in: the fields it was asked for and no
  // other, each on the form's own value, null where that leaves none.
  useEntryFieldsPanel: (path: string, options: Record<string, unknown>) => {
    reported.drawn.push({ path, options });
    const only = options.only as readonly string[] | undefined;
    const fields = (reported.fields ?? []).filter(
      field => field.name !== path && (only?.includes(field.name) ?? true)
    );
    if (fields.length === 0) return null;
    return (
      <>
        {fields.map(field => (
          <label key={field.name}>
            {field.label}
            <input {...live.form!.register(field.name)} />
          </label>
        ))}
      </>
    );
  },
  // The admin's slot, standing in: a plugin's block where a case adds one,
  // else the page's fallback, as the real slot draws a plugin's place.
  TargetSlot: (props: Record<string, unknown>) => {
    search.asked.push(props);
    if (props.context === null) return null;
    return search.block ?? (props.fallback as React.ReactNode);
  },
}));

// The one header & footer picker, tested where it lives.
/** Whether the page on screen is the site's homepage. */
const homepage = vi.hoisted(() => ({ is: false }));
vi.mock("../../home-page-client", () => ({
  useIsHomePage: (page: unknown) => page !== undefined && homepage.is,
}));

vi.mock("../../page-layout", () => ({
  PageLayoutPicker: ({ disabled }: { disabled?: boolean }) => (
    <p>
      {disabled === true
        ? "Header & footer picker, held"
        : "Header & footer picker"}
    </p>
  ),
}));

import {
  DocumentSettingsPanel,
  type DocumentSettingsPanelProps,
} from "./document-settings-panel";
import { fieldsNamed } from "./panel-fields";
import {
  SettingsTabRequestContext,
  type SettingsTabRequest,
} from "./settings-tab-request";

const ADDRESS = {
  page: { collection: "pages", id: "p1" },
  savedSlug: "pricing",
  slugChanged: false,
  savedRevision: 0,
} as const;

/** The place a page's panel draws its search result at. */
const PLACE = {
  context: {
    userId: "u1",
    document: "page" as const,
    collection: "pages",
    entryId: "p1",
    draws: null,
  },
  tabProps: {
    seo: { value: undefined, set: () => true },
    design: { formatVersion: 1, kind: "page", nodes: [] },
    control: {} as never,
    writable: true,
    holdEdit: () => () => {},
    designField: "layout",
  },
  flushHeld: () => null,
} as unknown as NonNullable<DocumentSettingsPanelProps["place"]>;

beforeEach(() => {
  search.block = null;
  search.asked.length = 0;
  live.writable = true;
  live.savedPath = "/pricing";
  live.sets = [];
  live.identity = "collection";
  homepage.is = false;
  reported.fields = null;
  reported.arranged = [];
  reported.stage = null;
  reported.status = null;
  reported.details = { shown: false, show: () => {} };
  reported.drawn.length = 0;
});

afterEach(cleanup);

function mount(
  kind: DocumentKind,
  props: Partial<DocumentSettingsPanelProps> = {},
  values: FieldValues = { title: "Pricing", slug: "pricing" }
): {
  form: () => UseFormReturn<FieldValues>;
  open: () => number;
  /** Each tab the panel asked the page's fields to be shown at. */
  asked: string[];
} {
  let opened = 0;
  const asked: string[] = [];
  const request = {
    ask: (tab: string) => asked.push(tab),
  } as unknown as SettingsTabRequest;
  function Host() {
    const form = useForm<FieldValues>({ defaultValues: values });
    live.form = form;
    return (
      <SettingsTabRequestContext.Provider value={request}>
        <DocumentSettingsPanel
          kind={kind}
          own={null}
          control={form.control as Control<FieldValues>}
          onOpenSettings={() => {
            opened += 1;
          }}
          address={ADDRESS}
          place={PLACE}
          {...props}
        />
      </SettingsTabRequestContext.Provider>
    );
  }
  render(<Host />);
  return { form: () => live.form!, open: () => opened, asked };
}

const panel = (name: string) => screen.getByRole("region", { name });

describe("a page's settings in the right panel", () => {
  it("lists the title, page URL, header & footer and search results", () => {
    mount("page");
    const view = panel("Page settings");
    expect(within(view).getByRole("textbox", { name: "Title" })).toHaveProperty(
      "value",
      "Pricing"
    );
    expect(
      within(view).getByRole("textbox", { name: "Page URL" })
    ).toHaveProperty("value", "pricing");
    expect(within(view).getByText("Header & footer picker")).toBeTruthy();
    const result = within(view).getByRole("region", {
      name: "Search results",
    });
    expect(
      within(result).getByText("Built from the page's title and URL.")
    ).toBeTruthy();
  });

  it("has no way into a dialog of the page's fields, which are in Details", () => {
    mount("page");
    expect(
      within(panel("Page settings")).queryByRole("button", {
        name: /settings…$/,
      })
    ).toBeNull();
  });

  it("draws no second heading where the choice above names it, keeping the region's name", () => {
    mount("page");
    expect(screen.getByRole("heading", { name: "Page settings" })).toBeTruthy();
    cleanup();
    mount("page", { named: true });
    expect(panel("Page settings")).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Page settings" })).toBeNull();
  });

  it("folds a section from its heading", () => {
    mount("page");
    const fold = screen.getByRole("button", { name: "Search results" });
    const line = screen.getByText("Built from the page's title and URL.");
    expect(fold.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(fold);
    expect(fold.getAttribute("aria-expanded")).toBe("false");
    expect(line.closest("[hidden]")).not.toBeNull();
    fireEvent.click(fold);
    expect(line.closest("[hidden]")).toBeNull();
  });

  it("shows the homepage's address as /, badged and read-only, with its own address edited below", () => {
    homepage.is = true;
    live.savedPath = "/home";
    mount("page", {}, { title: "Home", slug: "home" });
    const view = panel("Page settings");
    const root = within(view).getByRole("group", { name: "Page URL" });
    expect(root.textContent).toContain("/");
    expect(root.textContent).toContain("Homepage");
    expect(root.querySelector("input")).toBeNull();
    expect(within(root).getByText("/home redirects here.")).toBeTruthy();
    expect(
      within(view).getByRole("textbox", { name: "Own address" })
    ).toHaveProperty("value", "home");
  });

  it.each([
    ["a page", { homepage: false, slugChanged: true }],
    ["the homepage", { homepage: true, slugChanged: true }],
  ])("keeps every help line on %s's panel to one sentence", (_name, state) => {
    homepage.is = state.homepage;
    live.savedPath = state.homepage ? "/home" : "/pricing";
    mount(
      "page",
      { address: { ...ADDRESS, slugChanged: state.slugChanged } },
      { title: "Home", slug: "home" }
    );
    const lines = [
      ...panel("Page settings").querySelectorAll(".nx-inspector__note"),
    ].map(line => line.textContent ?? "");
    expect(lines.length).toBeGreaterThan(0);
    // One sentence: one full stop, at the end, and none before it.
    expect(
      lines.filter(line => !/^[^.!?]*\.$/.test(line.replace(/\/[\w./-]*/g, "")))
    ).toEqual([]);
  });

  it("writes the title through the document's own field, as typing in Settings does", () => {
    const { form } = mount("page");
    fireEvent.change(screen.getByRole("textbox", { name: "Title" }), {
      target: { value: "Plans" },
    });
    // The SDK's write, which marks the document changed as typing would.
    expect(live.sets).toEqual([["title", "Plans"]]);
    expect(form().getValues("title")).toBe("Plans");
  });

  it("writes the address into the slug, and says it moves when saved", () => {
    const { form } = mount("page", {
      address: { ...ADDRESS, slugChanged: true },
    });
    fireEvent.change(screen.getByRole("textbox", { name: "Page URL" }), {
      target: { value: "plans" },
    });
    expect(live.sets).toEqual([["slug", "plans"]]);
    expect(form().getValues("slug")).toBe("plans");
    expect(
      screen.getByText("The address changes when you save the page.")
    ).toBeTruthy();
  });

  it("shows what the address has before the slug as text, never in the field", () => {
    live.savedPath = "/blog/pricing";
    mount("page");
    const field = screen.getByRole("textbox", { name: "Page URL" });
    expect(field).toHaveProperty("value", "pricing");
    const before = document.getElementById(
      field.getAttribute("aria-describedby") ?? ""
    );
    expect(before?.textContent).toBe("/blog/");
    fireEvent.change(field, { target: { value: "plans" } });
    expect(live.sets).toEqual([["slug", "plans"]]);
  });

  it("shows nothing before the slug of a page never saved", () => {
    mount("page", { address: null });
    expect(
      screen
        .getByRole("textbox", { name: "Page URL" })
        .getAttribute("aria-describedby")
    ).toBeNull();
  });

  it("copies the saved address, and says it did", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.assign(navigator, { clipboard: { writeText } });
    mount("page");
    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: "Copy address /pricing" })
      );
    });
    expect(writeText).toHaveBeenCalledWith("/pricing");
    expect(screen.getByRole("button", { name: "Address copied" })).toBeTruthy();
  });

  it("offers no copy for a page never saved, which has no address yet", () => {
    mount("page", { address: null });
    expect(screen.getByRole("textbox", { name: "Page URL" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Copy address/ })).toBeNull();
  });

  it("leaves the search result to a plugin that draws one, drawing its own only where none does", () => {
    // No plugin adds a block: the builder's own line.
    mount("page");
    expect(screen.getByText(/Built from the page/)).toBeTruthy();
    expect(search.asked.at(-1)).toMatchObject({
      place: "nextlyhq-plugin-page-builder.settings",
      context: PLACE.context,
      blockProps: {
        at: "panel",
        typePlural: "Pages",
        design: PLACE.tabProps.design,
        designField: "layout",
      },
    });
    cleanup();

    search.block = <p>The plugin&apos;s own result</p>;
    mount("page");
    expect(
      within(screen.getByRole("region", { name: "Search results" })).getByText(
        "The plugin's own result"
      )
    ).toBeTruthy();
    // And says nothing of its own about search.
    expect(screen.queryByText(/Built from the page/)).toBeNull();
  });

  it("keeps its own search result on a Single's page, which the place does not take", () => {
    // The place names collection entries only, so a Single's context stays
    // null; that is not the place still loading, and the page keeps its own.
    live.identity = "single";
    mount("page", { place: { ...PLACE, context: null } });
    expect(screen.getByText(/Built from the page/)).toBeTruthy();
  });

  it("holds its fields while the page takes no edits", () => {
    live.writable = false;
    mount("page");
    expect(
      (screen.getByRole("textbox", { name: "Title" }) as HTMLInputElement)
        .disabled
    ).toBe(true);
    expect(
      (screen.getByRole("textbox", { name: "Page URL" }) as HTMLInputElement)
        .disabled
    ).toBe(true);
    // The picker writes the form itself, so it is held too.
    expect(screen.getByText("Header & footer picker, held")).toBeTruthy();
  });

  it("keeps the page data line's place, after the search line and before publishing", () => {
    reported.stage = { stage: "draft", label: "Draft" };
    mount("page", { pageData: <p>Page data line</p> });
    const view = panel("Page settings");
    const line = within(view).getByText("Page data line");
    const result = within(view).getByRole("region", {
      name: "Search results",
    });
    const publishing = within(view).getByRole("region", {
      name: "Publishing",
    });
    expect(
      result.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(
      line.compareDocumentPosition(publishing) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });
});

describe("a page's publishing, in the panel", () => {
  const publishing = () =>
    screen.getByRole("region", { name: "Publishing" }).textContent;

  it("says a published page's changes are not live yet, and that it is not scheduled", () => {
    reported.stage = { stage: "published", label: "Published" };
    reported.status = { status: "published", hasWorkingDraft: true };
    mount("page");
    expect(publishing()).toContain("Published · changes not published yet");
    expect(publishing()).toContain("Not scheduled");
  });

  it("says nothing of changes where there are none, or the page was never live", () => {
    reported.stage = { stage: "published", label: "Published" };
    reported.status = { status: "published", hasWorkingDraft: false };
    mount("page");
    expect(publishing()).toContain("Published");
    expect(publishing()).not.toContain("changes not published yet");
    cleanup();

    reported.stage = { stage: "draft", label: "Draft" };
    reported.status = { status: "draft", hasWorkingDraft: true };
    mount("page");
    expect(publishing()).toContain("Draft");
    expect(publishing()).not.toContain("changes not published yet");
  });

  it("says when a scheduled page goes live, in the editor's own words", () => {
    reported.stage = {
      stage: "scheduled",
      label: "Scheduled",
      detail: "Goes live 3 Dec, 09:00",
    };
    reported.status = { status: "draft", hasWorkingDraft: false };
    mount("page");
    expect(publishing()).toContain("Goes live 3 Dec, 09:00");
    expect(publishing()).not.toContain("Not scheduled");
  });

  it("is left out where the page's type has no drafts", () => {
    mount("page");
    expect(screen.queryByRole("region", { name: "Publishing" })).toBeNull();
  });
});

describe("a page's other fields, in the panel", () => {
  const LAYOUT: ListedField = {
    name: "layout",
    type: "blocks",
    label: "Layout",
  };
  const field = (name: string, label: string): ListedField => ({
    name,
    type: "text",
    label,
  });
  const marked = (name: string, label: string): ListedField => ({
    ...field(name, label),
    pageSettings: true,
  });

  it("names the fields in Details from the form's own list, less the one the builder edits", () => {
    reported.fields = [
      field("excerpt", "Excerpt"),
      LAYOUT,
      field("author", "Author"),
    ];
    mount("page");
    expect(panel("Page settings").textContent).toContain(
      "Excerpt and Author are in Details."
    );
  });

  it("opens the page's fields from the line, at the form's own", () => {
    reported.fields = [LAYOUT, field("excerpt", "Excerpt")];
    const { asked } = mount("page");
    fireEvent.click(screen.getByRole("button", { name: "Details" }));
    expect(asked).toEqual(["fields"]);
  });

  it("names Page settings' own tab where the editor has no Details", () => {
    reported.fields = [LAYOUT, field("excerpt", "Excerpt")];
    reported.details = null;
    mount("page");
    expect(screen.getByRole("button", { name: "More details" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Details" })).toBeNull();
  });

  it("names three fields and counts the rest", () => {
    expect(fieldsNamed(["Excerpt"])).toBe("Excerpt");
    expect(fieldsNamed(["Excerpt", "Image"])).toBe("Excerpt and Image");
    expect(fieldsNamed(["Excerpt", "Image", "Author"])).toBe(
      "Excerpt, Image and Author"
    );
    expect(fieldsNamed(["Excerpt", "Image", "Author", "Topic"])).toBe(
      "Excerpt, Image, Author and 1 more field"
    );
    expect(fieldsNamed(["Excerpt", "Image", "Author", "A", "B", "C"])).toBe(
      "Excerpt, Image, Author and 3 more fields"
    );
  });

  it("draws a marked field on the form's own value, and no longer names it", () => {
    reported.fields = [
      LAYOUT,
      marked("excerpt", "Excerpt"),
      field("author", "Author"),
    ];
    const { form } = mount(
      "page",
      {},
      { title: "Pricing", slug: "pricing", excerpt: "Fixed quotes." }
    );
    const view = panel("Page settings");
    const input = within(view).getByRole("textbox", { name: "Excerpt" });
    expect(input).toHaveProperty("value", "Fixed quotes.");
    fireEvent.change(input, { target: { value: "Plans for every team." } });
    expect(form().getValues("excerpt")).toBe("Plans for every team.");
    // Drawn by the form, beside Details' own drawing of it.
    expect(reported.drawn.at(-1)).toEqual({
      path: "layout",
      options: {
        presentation: "dialog",
        group: "content",
        only: ["excerpt"],
        idScope: "page-settings",
      },
    });
    expect(within(view).queryByRole("textbox", { name: "Author" })).toBeNull();
    expect(view.textContent).toContain("Author is in Details.");
  });

  it("names in Details a marked field whose kind the form can't draw twice", () => {
    // The form's list leaves the mark off such a kind: a gallery, an upload.
    reported.fields = [
      LAYOUT,
      { name: "gallery", type: "repeater", label: "Gallery" },
      { name: "cover", type: "upload", label: "Cover" },
      marked("excerpt", "Excerpt"),
    ];
    mount("page");
    const view = panel("Page settings");
    expect(reported.drawn.at(-1)?.options.only).toEqual(["excerpt"]);
    expect(view.textContent).toContain("Gallery and Cover are in Details.");
  });

  it("names the fields inside an unnamed group, less the one being edited, and draws none", () => {
    reported.fields = [field("author", "Author"), marked("excerpt", "Excerpt")];
    reported.arranged = [LAYOUT, marked("topic", "Topic")];
    mount("page");
    expect(reported.drawn.at(-1)?.options.only).toEqual(["excerpt"]);
    expect(panel("Page settings").textContent).toContain(
      "Author and Topic are in Details."
    );
  });

  it("leaves in Details, and names there, what the form never draws beside the field being edited", () => {
    // The builder edits `hero.body`: its group can't be drawn here, nor the
    // field that decides whether the group shows.
    reported.fields = [
      {
        ...marked("hero", "Hero"),
        type: "group",
        shownBy: "hasHero",
      },
      marked("hasHero", "Has a hero"),
      field("author", "Author"),
      marked("excerpt", "Excerpt"),
    ];
    mount("page", {
      place: {
        ...PLACE,
        tabProps: { ...PLACE.tabProps, designField: "hero.body" },
      },
    });
    const view = panel("Page settings");
    expect(reported.drawn.at(-1)?.options.only).toEqual(["excerpt"]);
    expect(view.textContent).toContain(
      "Hero, Has a hero and Author are in Details."
    );
  });

  it("says nothing where the panel has every field, or the form lists none", () => {
    reported.fields = [LAYOUT, marked("excerpt", "Excerpt")];
    mount("page");
    expect(screen.queryByRole("button", { name: "Details" })).toBeNull();
    cleanup();

    reported.fields = null;
    mount("page");
    expect(screen.queryByRole("button", { name: "Details" })).toBeNull();
  });
});

describe("a page's title, held to the title rule", () => {
  const titleField = () => screen.getByRole("textbox", { name: "Title" });
  const left = () =>
    document.querySelector("[data-slot=title-characters-left]")?.textContent;
  const type = (value: string) =>
    fireEvent.change(titleField(), { target: { value } });

  it("counts the characters left from 160, and keeps text past 200 with the error on Title", () => {
    const { form } = mount("page");
    type("t".repeat(159));
    expect(left()).toBeUndefined();
    type("t".repeat(160));
    expect(left()).toBe("40 characters left");
    type("t".repeat(201));
    expect(left()).toBe("1 character over the limit");
    const problem = screen.getByRole("alert");
    expect(problem.textContent).toBe("Title must be 200 characters or less.");
    expect(titleField().getAttribute("aria-invalid")).toBe("true");
    expect(
      (titleField().getAttribute("aria-describedby") ?? "").split(" ")
    ).toContain(problem.id);
    // Never cut: the form holds all 201.
    expect(form().getValues("title")).toHaveLength(201);
  });

  it("counts characters as people see them: 200 emoji are 200", () => {
    mount("page");
    type("\u{1F680}".repeat(200));
    expect(left()).toBe("0 characters left");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("refuses an emptied title on Title", () => {
    mount("page");
    type("   ");
    expect(screen.getByRole("alert").textContent).toBe(
      "Give the page a title."
    );
  });

  it("keeps a stored title over the limit without refusing it until it is changed", () => {
    const long = "t".repeat(230);
    mount("page", {}, { title: long, slug: "pricing" });
    expect(left()).toBe("30 characters over the limit");
    expect(screen.queryByRole("alert")).toBeNull();
    type(`${long}!`);
    expect(screen.getByRole("alert").textContent).toBe(
      "Title must be 200 characters or less."
    );
  });

  it("says the save's refusal of the title on Title", () => {
    const { form } = mount("page");
    act(() => {
      form().setError("title", {
        type: "server",
        message: "This title is too long to save. Shorten it.",
      });
    });
    expect(screen.getByRole("alert").textContent).toBe(
      "This title is too long to save. Shorten it."
    );
  });

  it("waits for an input method's composition to end before counting", () => {
    mount("page");
    type("t".repeat(200));
    fireEvent.compositionStart(titleField());
    type(`${"t".repeat(200)}\u06A9`);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(left()).toBe("0 characters left");
    fireEvent.compositionEnd(titleField());
    expect(screen.getByRole("alert").textContent).toBe(
      "Title must be 200 characters or less."
    );
  });
});

describe("a title or address the panel must not change", () => {
  it("shows a Single's fixed title without editing it, and no address", () => {
    live.identity = "single";
    mount("page", { address: null }, { title: "Homepage", slug: "homepage" });
    const title = screen.getByRole("textbox", {
      name: "Title",
    }) as HTMLInputElement;
    expect(title.value).toBe("Homepage");
    expect(title.readOnly).toBe(true);
    expect(screen.queryByRole("textbox", { name: "Page URL" })).toBeNull();
  });

  it("shows a number title as the entry does, without typing text into it", () => {
    mount("page", {}, { title: 42, slug: "pricing" });
    const title = screen.getByRole("textbox", {
      name: "Title",
    }) as HTMLInputElement;
    expect(title.value).toBe("42");
    expect(title.readOnly).toBe(true);
  });
});

describe("another document's settings in the same place", () => {
  it("heads a component's under Component settings, with its own fields and the way to the rest", () => {
    const { open } = mount("component", {
      own: <p>The component&apos;s fields</p>,
    });
    const view = panel("Component settings");
    expect(within(view).getByRole("textbox", { name: "Title" })).toBeTruthy();
    expect(within(view).getByText("The component's fields")).toBeTruthy();
    fireEvent.click(
      within(view).getByRole("button", { name: "All component settings…" })
    );
    expect(open()).toBe(1);
    // A component has no address, header & footer or search result.
    expect(
      within(view).queryByRole("textbox", { name: "Page URL" })
    ).toBeNull();
    expect(within(view).queryByText("Header & footer picker")).toBeNull();
    expect(
      within(view).queryByRole("region", { name: "Search results" })
    ).toBeNull();
  });

  it("heads a saved section's under Section settings", () => {
    mount("pattern");
    const view = panel("Section settings");
    expect(within(view).getByRole("textbox", { name: "Title" })).toBeTruthy();
    expect(
      within(view).queryByRole("textbox", { name: "Page URL" })
    ).toBeNull();
    expect(
      within(view).getByRole("button", { name: "All section settings…" })
    ).toBeTruthy();
  });

  it("heads a collection template's under Collection template settings", () => {
    mount("template");
    const view = panel("Collection template settings");
    expect(within(view).getByRole("textbox", { name: "Title" })).toBeTruthy();
    expect(within(view).queryByText("Header & footer picker")).toBeNull();
    expect(
      within(view).getByRole("button", { name: "All template settings…" })
    ).toBeTruthy();
  });
});
