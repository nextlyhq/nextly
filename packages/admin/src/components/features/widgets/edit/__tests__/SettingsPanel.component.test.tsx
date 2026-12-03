/**
 * The settings sheet with content settings, drawn: a stale stored value opens
 * at its default with one line saying so, Reset leaves the card's Collection
 * as it is, each control offers only what the server sent and the read
 * accepts, a filter row keeps a half-built condition, and changing the
 * collection sends the settings over it back to their defaults.
 *
 * The branding context stands in for the workspace payload's `widgetSources`;
 * everything else is the real sheet.
 */
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { AnyWidgetSetting, PublishedContentSource } from "nextly/config";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { DashboardWidget } from "@admin/types/dashboard/widgets";

import { SettingsPanel } from "../SettingsPanel";

const mockBranding = vi.hoisted(() => ({
  value: {} as { widgetSources?: PublishedContentSource[] },
}));

vi.mock("@admin/context/providers/BrandingProvider", () => ({
  useBranding: () => mockBranding.value,
  useBrandingStatus: () => ({
    isPending: false,
    isUnavailable: false,
    isBrandingUnavailable: false,
  }),
}));

const sources: PublishedContentSource[] = [
  {
    collection: "posts",
    label: "Posts",
    lifecycle: false,
    fields: [
      { name: "title", type: "string", label: "Title" },
      { name: "updatedAt", type: "date", label: "Updated" },
      { name: "headline", type: "string", label: "Headline", groupable: false },
      {
        name: "state",
        type: "string",
        label: "State",
        // A stored choice with a blank value, which a select cannot draw.
        choices: [
          { value: "", label: "None" },
          { value: "open", label: "Open" },
        ],
      },
    ],
  },
  {
    collection: "pages",
    label: "Pages",
    lifecycle: false,
    fields: [{ name: "title", type: "string", label: "Title" }],
  },
];

const settings: AnyWidgetSetting[] = [
  { name: "collection", type: "collection", label: "Collection" },
  { name: "by", type: "groupBy", of: "collection", label: "Group by" },
  { name: "items", type: "number", label: "Number of items", defaultValue: 5 },
];

function open(
  config: Record<string, unknown>,
  declared: AnyWidgetSetting[] = settings
) {
  const onSave = vi.fn();
  render(
    <SettingsPanel
      placementId="p1"
      open
      onOpenChange={() => {}}
      title="Recent posts"
      settings={declared}
      config={config}
      onDone={(kept, settled) => onSave(kept.config, settled)}
    />
  );
  return onSave;
}

const withFilter: AnyWidgetSetting[] = [
  { name: "collection", type: "collection", label: "Collection" },
  {
    name: "where",
    type: "filter",
    of: "collection",
    label: "Filter",
    admin: { description: "Only these rows are counted." },
  },
];

/** What the last Save handed on. */
const saved = (onSave: ReturnType<typeof vi.fn>) =>
  onSave.mock.calls.at(-1)?.[0] as Record<string, unknown>;

beforeEach(() => {
  mockBranding.value = { widgetSources: sources };
});

describe("the settings sheet with content settings", () => {
  it("opens a value naming a field no longer offered at its default, and says so", async () => {
    const onSave = open({ collection: "posts", by: "secret" });
    expect(
      screen.getByText("Group by was reset: secret is no longer available")
    ).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    // The stale value is not saved back: the card follows its default.
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(onSave.mock.calls[0]?.[0]).not.toHaveProperty("by");
  });

  it("opens a Fields choice naming a field no longer offered without it, and says so", async () => {
    const withFields: AnyWidgetSetting[] = [
      { name: "collection", type: "collection", label: "Collection" },
      { name: "shown", type: "fields", of: "collection", label: "Fields" },
    ];
    const onSave = open(
      { collection: "posts", shown: ["headline", "salary"] },
      withFields
    );
    expect(
      screen.getByText("Fields was reset: salary is no longer available")
    ).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    // 🔴 The field the reader may not see is not saved back for the card to ask for.
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(JSON.stringify(saved(onSave))).not.toContain("salary");
  });

  it("names a chosen field by its readable name, not its key, where the source gives no label", () => {
    // 🔴 A field the source publishes without a label read as its key (`publishedAt`), while
    // the card's own column heading for it reads "Published At".
    mockBranding.value = {
      widgetSources: [
        {
          collection: "posts",
          label: "Posts",
          lifecycle: false,
          fields: [
            { name: "title", type: "string", label: "Title" },
            { name: "publishedAt", type: "date" },
          ],
        },
      ],
    };
    open({ collection: "posts", shown: ["publishedAt"] }, [
      { name: "collection", type: "collection", label: "Collection" },
      { name: "shown", type: "fields", of: "collection", label: "Fields" },
    ]);
    expect(screen.getByText("Published At")).toBeTruthy();
    expect(screen.queryByText("publishedAt")).toBeNull();
  });

  it("offers Fields a row can print, never the title, and stops at the most a row shows", async () => {
    mockBranding.value = {
      widgetSources: [
        {
          collection: "posts",
          label: "Posts",
          lifecycle: false,
          titleField: "title",
          fields: [
            { name: "title", type: "string", label: "Title" },
            { name: "category", type: "string", label: "Category" },
            { name: "summary", type: "string", label: "Summary" },
            { name: "author", type: "string", label: "Author" },
            { name: "rank", type: "number", label: "Rank" },
            { name: "tags", type: "string", label: "Tags", presentable: false },
          ],
        },
      ],
    };
    const withFields: AnyWidgetSetting[] = [
      {
        name: "collection",
        type: "collection",
        label: "Collection",
        rows: "titled",
      },
      { name: "shown", type: "fields", of: "collection", label: "Fields" },
    ];
    const { unmount } = render(
      <SettingsPanel
        placementId="p1"
        open
        onOpenChange={() => {}}
        title="Recent posts"
        settings={withFields}
        config={{ collection: "posts", shown: ["category"] }}
        onDone={vi.fn()}
      />
    );
    // 🔴 The sheet says how many it takes, and offers neither the title nor
    // a field a row cannot print.
    expect(screen.getByText(/Up to 3 fields/)).toBeTruthy();
    await userEvent.click(screen.getAllByRole("combobox").at(-1)!);
    expect(
      screen.getAllByRole("option").map(option => option.textContent)
    ).toEqual(["Summary", "Author", "Rank"]);
    unmount();
    // At the most a row shows, nothing more is offered.
    render(
      <SettingsPanel
        placementId="p1"
        open
        onOpenChange={() => {}}
        title="Recent posts"
        settings={withFields}
        config={{
          collection: "posts",
          shown: ["category", "summary", "author"],
        }}
        onDone={vi.fn()}
      />
    );
    expect(screen.getByText("Author")).toBeTruthy();
    expect(screen.queryByText("Select...")).toBeNull();
  });

  it("says nothing while the sources have not arrived", () => {
    mockBranding.value = {};
    open({ collection: "posts", by: "secret" });
    expect(screen.queryByText(/is no longer available/)).toBeNull();
  });

  it("offers a widget's card only the collections it can be asked of", async () => {
    // A Breakdown divides by a choice field where there is no lifecycle:
    // Posts has one (State), Pages has none.
    const grouping: AnyWidgetSetting[] = [
      { name: "collection", type: "collection", label: "Collection" },
      {
        name: "by",
        type: "groupBy",
        of: "collection",
        label: "Group by",
        defaultFrom: "collection",
      },
    ];
    render(
      <SettingsPanel
        placementId="p1"
        open
        onOpenChange={() => {}}
        title="Breakdown"
        settings={grouping}
        widget={
          {
            id: "core/breakdown",
            title: "Breakdown",
            archetype: "bars",
            settings: grouping,
          } as unknown as DashboardWidget
        }
        config={{ collection: "posts" }}
        onDone={vi.fn()}
      />
    );
    await userEvent.click(screen.getByRole("combobox", { name: /Collection/ }));
    // 🔴 Offered every collection, Pages would set the card to one it asks
    // nothing of.
    expect(
      screen.getAllByRole("option").map(option => option.textContent)
    ).toEqual(["Posts"]);
  });

  it("offers only the collections the server sent, and resets what depends on one when it changes", async () => {
    const onSave = open({ collection: "posts", by: "title" });
    await userEvent.click(screen.getByRole("combobox", { name: /Collection/ }));
    const offered = screen
      .getAllByRole("option")
      .map(option => option.textContent);
    expect(offered).toEqual(["Posts", "Pages"]);
    await userEvent.click(screen.getByRole("option", { name: "Pages" }));
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    // Group by named a field of Posts; with Pages chosen it goes back to its
    // default rather than naming a field of the other collection.
    expect(onSave.mock.calls[0]?.[0]).toEqual({ collection: "pages" });
  });

  it("offers Group by only the fields the read will group by", async () => {
    open({ collection: "posts" });
    await userEvent.click(screen.getByRole("combobox", { name: /Group by/ }));
    const offered = screen
      .getAllByRole("option")
      .map(option => option.textContent);
    expect(offered).toContain("Title");
    expect(offered).not.toContain("Headline");
  });

  it("keeps a chosen field while its value is entered, and saves the condition once complete", async () => {
    const onSave = open({ collection: "posts" }, withFilter);
    await userEvent.click(screen.getByRole("button", { name: "+ Add filter" }));
    await userEvent.click(
      screen.getByRole("combobox", { name: /^Condition field/ })
    );
    await userEvent.click(screen.getByRole("option", { name: "Title" }));
    // The row has a field and no value yet, which writes nothing; the field
    // must still be the one chosen.
    expect(
      screen.getByRole("combobox", { name: /^Condition field/ }).textContent
    ).toContain("Title");
    await userEvent.type(
      screen.getByRole("textbox", { name: "Condition value" }),
      "Hello"
    );
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    const where = saved(onSave).where as Record<
      string,
      Record<string, unknown>
    >;
    expect(Object.keys(where)).toEqual(["title"]);
    expect(Object.values(where.title ?? {})).toEqual(["Hello"]);
  });

  it("says when a stored filter cannot be shown, rather than drawing an empty row, and clears it", async () => {
    const onSave = open(
      { collection: "posts", where: { title: { in: ["a", "b"] } } },
      withFilter
    );
    expect(
      screen.getByText("This card has a filter that can't be shown here.")
    ).toBeTruthy();
    expect(
      screen.queryByRole("combobox", { name: /^Condition field/ })
    ).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Clear filter" }));
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(saved(onSave)).toEqual({ collection: "posts" });
  });

  it("opens with sources that arrived while it was closed, and saves what its notice says", async () => {
    mockBranding.value = {};
    const onSave = vi.fn();
    const sheet = (isOpen: boolean) => (
      <SettingsPanel
        placementId="p1"
        open={isOpen}
        onOpenChange={() => {}}
        title="Recent posts"
        settings={settings}
        config={{ collection: "posts", by: "secret" }}
        onDone={(kept, settled) => onSave(kept.config, settled)}
      />
    );
    const { rerender } = render(sheet(false));
    mockBranding.value = { widgetSources: sources };
    rerender(sheet(false));
    rerender(sheet(true));
    expect(
      screen.getByText("Group by was reset: secret is no longer available")
    ).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(saved(onSave)).not.toHaveProperty("by");
  });

  it("leaves the card's Collection as it is on Reset, even one changed in this sheet", async () => {
    const onSave = open({ collection: "posts", items: 9 });
    await userEvent.click(screen.getByRole("combobox", { name: /Collection/ }));
    await userEvent.click(screen.getByRole("option", { name: "Pages" }));
    // Every section's own Reset, Data's holding the Collection.
    for (const section of ["Content", "Display"]) {
      await userEvent.click(
        screen.getByRole("button", { name: `Reset to defaults, ${section}` })
      );
    }
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(saved(onSave)).toEqual({ collection: "pages" });
  });

  it("lets a Group by choice be cleared on its own", async () => {
    const onSave = open({ collection: "posts", by: "title", items: 9 });
    await userEvent.click(
      screen.getByRole("button", { name: "Clear Group by" })
    );
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    // Only Group by went; the other preference stayed.
    expect(saved(onSave)).toEqual({ collection: "posts", items: 9 });
  });

  it("draws a Filter setting's description", () => {
    open({ collection: "posts" }, withFilter);
    expect(screen.getByText("Only these rows are counted.")).toBeTruthy();
  });

  it("offers a choice field's values without a blank one, and draws them", async () => {
    open({ collection: "posts" }, withFilter);
    await userEvent.click(screen.getByRole("button", { name: "+ Add filter" }));
    await userEvent.click(
      screen.getByRole("combobox", { name: /^Condition field/ })
    );
    await userEvent.click(screen.getByRole("option", { name: "State" }));
    await userEvent.click(
      screen.getByRole("combobox", { name: "Condition value" })
    );
    expect(
      screen.getAllByRole("option").map(option => option.textContent)
    ).toEqual(["Open"]);
  });

  it("resets a Collection no longer offered, with the settings over it", async () => {
    const onSave = open({ collection: "gone", by: "title" });
    expect(
      screen.getByText("Collection was reset: gone is no longer available")
    ).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(saved(onSave)).toEqual({});
  });

  it("offers a Collection default that names no collection, and can return to it", async () => {
    const anyCollection: AnyWidgetSetting[] = [
      {
        name: "collection",
        type: "collection",
        label: "Collection",
        defaultValue: "*",
      },
    ];
    const onSave = open({}, anyCollection);
    const picker = screen.getByRole("combobox", { name: /Collection/ });
    // The value the card uses is shown, not an empty select.
    expect(picker.textContent).toContain("Default");
    await userEvent.click(picker);
    await userEvent.click(screen.getByRole("option", { name: "Posts" }));
    await userEvent.click(screen.getByRole("combobox", { name: /Collection/ }));
    await userEvent.click(screen.getByRole("option", { name: "Default" }));
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    // Back at the default, so nothing is stored.
    expect(saved(onSave)).toEqual({});
  });

  it("starts the filter row afresh when the collection changes, even half-built", async () => {
    const onSave = open({ collection: "posts" }, withFilter);
    await userEvent.click(screen.getByRole("button", { name: "+ Add filter" }));
    await userEvent.click(
      screen.getByRole("combobox", { name: /^Condition field/ })
    );
    // Updated is a field of Posts only, and the row is left without a value.
    await userEvent.click(screen.getByRole("option", { name: "Updated" }));
    await userEvent.click(screen.getByRole("combobox", { name: /Collection/ }));
    await userEvent.click(screen.getByRole("option", { name: "Pages" }));
    // A row still holding Updated would take a value and write a filter on a
    // field Pages does not have. Started afresh, it has no value to take.
    const value = screen.queryByLabelText("Condition value");
    if (value !== null) await userEvent.type(value, "2026-01-01");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(saved(onSave)).toEqual({ collection: "pages" });
  });

  it("resets every setting to its default but keeps the card's collection", async () => {
    const onSave = open({ collection: "posts", by: "title", items: 9 });
    for (const section of ["Content", "Display"]) {
      await userEvent.click(
        screen.getByRole("button", { name: `Reset to defaults, ${section}` })
      );
    }
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(onSave.mock.calls[0]?.[0]).toEqual({ collection: "posts" });
  });

  it("resets one section alone: Content's Reset leaves what Display holds", async () => {
    const onSave = open({ collection: "posts", by: "title", items: 9 });
    await userEvent.click(
      screen.getByRole("button", { name: "Reset to defaults, Content" })
    );
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    // Group by, in Content, went back to its default; Number of items, in Display, stayed.
    expect(saved(onSave)).toEqual({ collection: "posts", items: 9 });
  });
});

describe("the settings sheet with a note", () => {
  const note: AnyWidgetSetting[] = [
    { name: "text", type: "textarea", label: "Note", maxLength: 5 },
  ];

  it("refuses a note over its bound on Save, saying how long it may be", async () => {
    const onSave = open({ text: "hello!" }, note);
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("At most 5 characters.")).toBeTruthy();
    expect(onSave).not.toHaveBeenCalled();
  });

  it("says what Markdown the note takes, its examples drawn as code, under the text", () => {
    open({ text: "" }, [
      {
        ...note[0],
        admin: {
          description:
            "Supports Markdown: `**bold**`, `_italic_`, `- lists` and `[links](https://…)`. Only you see this note.",
        },
      } as AnyWidgetSetting,
    ]);
    const text = screen.getByRole("textbox", { name: "Note" });
    expect(text).toHaveAccessibleDescription(
      expect.stringContaining(
        "Supports Markdown: **bold**, _italic_, - lists and [links](https://…)."
      )
    );
    const examples = [...document.querySelectorAll("code")].map(
      code => code.textContent
    );
    expect(examples).toEqual([
      "**bold**",
      "_italic_",
      "- lists",
      "[links](https://…)",
    ]);
  });

  it("counts the characters left as the reader writes, in characters, and past the bound", async () => {
    open({ text: "" }, note);
    const text = screen.getByRole("textbox", { name: "Note" });
    expect(text).toHaveAccessibleDescription(
      expect.stringContaining("5 characters left")
    );
    // Two emoji are four UTF-16 units and two characters, as the server counts them.
    await userEvent.type(text, "😀😀");
    expect(text).toHaveAccessibleDescription(
      expect.stringContaining("3 characters left")
    );
    await userEvent.type(text, "abcd");
    expect(text).toHaveAccessibleDescription(
      expect.stringContaining("1 character over the limit")
    );
    // Past the bound, in the danger status's text colour, not a destructive action's.
    expect(screen.getByTestId("setting-left-text")).toHaveClass(
      "text-danger-text"
    );
  });

  it("keeps a note of five characters that take ten UTF-16 units", async () => {
    // 🔴 The must-differ case: a bound counted by `length`, or by the
    // textarea's native attribute, refuses this.
    const onSave = open({ text: "😀😀😀😀😀" }, note);
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(saved(onSave)).toMatchObject({ text: "😀😀😀😀😀" });
  });
});

describe("the settings sheet drawn from a widget's settings", () => {
  // One setting of every type a widget can declare, as the builders write them.
  const every: AnyWidgetSetting[] = [
    { name: "collection", type: "collection", label: "Collection" },
    { name: "column", type: "field", of: "collection", label: "Column" },
    { name: "where", type: "filter", of: "collection", label: "Filter" },
    { name: "order", type: "sort", of: "collection", label: "Sort" },
    { name: "by", type: "groupBy", of: "collection", label: "Group by" },
    { name: "shown", type: "fields", of: "collection", label: "Fields" },
    { name: "heading", type: "text", label: "Heading" },
    { name: "body", type: "textarea", label: "Body" },
    { name: "items", type: "number", label: "Rows", defaultValue: 5, max: 10 },
    { name: "mine", type: "checkbox", label: "Only mine" },
    {
      name: "tone",
      type: "select",
      label: "Tone",
      defaultValue: "calm",
      options: [
        { label: "Calm", value: "calm" },
        { label: "Loud", value: "loud" },
      ],
    },
    { name: "since", type: "date", label: "Since" },
  ];

  it("draws a control for every setting, each named by its label", () => {
    open({ collection: "posts" }, every);
    for (const setting of every) {
      expect(
        screen.getAllByText(setting.label ?? "").length,
        setting.type
      ).toBeGreaterThan(0);
    }
  });

  it("offers a Field setting every field its collection offers the reader", async () => {
    open({ collection: "posts" }, every);
    await userEvent.click(screen.getByRole("combobox", { name: /Column/ }));
    const offered = screen
      .getAllByRole("option")
      .map(option => option.textContent);
    // A field the read will not group by is still a field a card may read.
    expect(offered).toEqual(
      expect.arrayContaining(["Title", "Updated", "Headline", "State"])
    );
  });

  it("opens a stored value its setting no longer accepts at the default, and saves nothing for it", async () => {
    // 🔴 Twenty rows past a bound of ten: opened at the stored value, the
    // sheet showed a number the card was not using and Done wrote it back.
    const onSave = open({ collection: "posts", items: 20 }, every);
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(saved(onSave)).not.toHaveProperty("items");
  });
});
