/**
 * The Languages button as an editor mounts it for a translated document: drawn on a site with
 * languages and on no other, leading to this document's own addresses, and offering only what
 * the person may do at this moment.
 *
 * Catches a button on a one-language site, a person left with no way to another
 * language because they may not read every language's state, and a publish offered over a past
 * version.
 */
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { render, screen, within } from "@admin/__tests__/utils";

import {
  DocumentLanguagesButton,
  type DocumentLanguagesButtonProps,
} from "../DocumentLanguagesButton";
import {
  DocumentLanguages,
  DocumentLanguagesScope,
} from "../DocumentLanguagesScope";

const { site, permissions, bar, review, mayChange } = vi.hoisted(() => ({
  review: { state: vi.fn() },
  site: { languages: 2 },
  permissions: { held: [] as string[] },
  bar: { width: 1200 },
  mayChange: {
    // True or false is the update verdict of a language the person may read;
    // "unreadable" is one whose read the server refuses.
    byLocale: {} as Record<string, boolean | "unreadable" | undefined>,
    asked: [] as {
      scopeSlug: string;
      locale: string | undefined;
      enabled: boolean;
    }[],
  },
}));

vi.mock("../useLocaleMayChange", () => ({
  useLocaleMayChange: (args: {
    scopeSlug: string;
    locale: string | undefined;
    enabled: boolean;
  }) => {
    mayChange.asked.push(args);
    const answer = args.enabled
      ? mayChange.byLocale[args.locale ?? "en"]
      : undefined;
    if (answer === undefined) return undefined;
    return answer === "unreadable"
      ? { read: false, update: false }
      : { read: true, update: answer };
  },
}));

vi.mock("@admin/hooks/useLocalization", () => ({
  useLocalization: () => ({
    enabled: site.languages >= 2,
    locales: [
      { code: "en", label: "English", rtl: false, fallbackLocale: [] },
      { code: "es", label: "Spanish", rtl: false, fallbackLocale: [] },
    ].slice(0, site.languages),
    defaultLocale: "en",
    fallback: true,
    getLocale: () => undefined,
  }),
}));
vi.mock("@admin/hooks/useCurrentUserPermissions", async importOriginal => ({
  ...(await importOriginal<
    typeof import("@admin/hooks/useCurrentUserPermissions")
  >()),
  useCurrentUserPermissions: () => ({
    hasPermission: (slug: string) => permissions.held.includes(slug),
  }),
}));
vi.mock("@admin/hooks/queries/useReviewState", async importOriginal => ({
  ...(await importOriginal<
    typeof import("@admin/hooks/queries/useReviewState")
  >()),
  useReviewState: review.state,
}));
vi.mock(
  "@admin/components/layout/header/TopBarPlaces",
  async importOriginal => ({
    ...(await importOriginal<
      typeof import("@admin/components/layout/header/TopBarPlaces")
    >()),
    useTopBarWidth: () => bar.width,
  })
);

const EDITOR = "/admin/collections/posts/p1";
/** Where this document is translated, which the editor moves another language's address on to. */
const TRANSLATION = "/admin/translations/collections/posts/p1";
const PUBLISH = "Publish other languages…";
const MANAGE = "Manage languages…";

const document = {
  id: "p1",
  status: "published",
  _translations: {
    en: { translated: true, status: "published" },
    es: { translated: true, status: "published", pendingChange: true },
  },
};

const REVIEWED = {
  scopeKind: "collection",
  scopeSlug: "posts",
  entryId: "p1",
} as const;

/** A document whose languages stand in these stages; null for one in none. */
function standsIn(stages: Record<string, string | null>) {
  review.state.mockReturnValue({
    data: {
      attached: true,
      review: {
        workflow: { slug: "review", label: "Review" },
        // The shared fields' part as well, which no row is for.
        parts: [
          {
            part: null,
            stage: "approved",
            stageLabel: "Approved",
            publishable: true,
            reviewStage: false,
            removedStage: null,
            lastMove: null,
            steps: [],
          },
          ...Object.entries(stages).map(([part, stageLabel]) => ({
            part,
            stage: stageLabel === null ? null : "stage",
            stageLabel,
            publishable: false,
            // The server says whether a stage is a review stage; a part in
            // one is in review, any other is still being drafted. The shape
            // drawn beside the stage reads this.
            reviewStage: stageLabel === "In review",
            removedStage: null,
            lastMove: null,
            steps: stageLabel === "In review" ? [{ kind: "approve" }] : [],
          })),
        ],
        mayPublishWithoutReview: false,
      },
    },
  });
}

const NOTHING_HELD = {
  viewingPastVersion: false,
  recovering: false,
  changeAwaiting: false,
  documentHeld: false,
};

function draw(props: Partial<DocumentLanguagesButtonProps> = {}) {
  return render(
    <DocumentLanguagesButton
      document={document}
      reviewed={REVIEWED}
      hasStatus
      editorPath={EDITOR}
      locale={undefined}
      translating={false}
      hold={NOTHING_HELD}
      canEdit
      onPublishOthers={undefined}
      panelMode="docked"
      {...props}
    />
  );
}

async function open(props: Partial<DocumentLanguagesButtonProps> = {}) {
  draw(props);
  await userEvent.click(screen.getByRole("button"));
  return screen.findByRole("menu");
}

const item = (menu: HTMLElement, name: RegExp | string) =>
  within(menu).queryByRole("menuitem", { name });

beforeEach(() => {
  site.languages = 2;
  permissions.held = [];
  bar.width = 1200;
  // Every language changeable, until a test answers otherwise.
  mayChange.byLocale = { en: true, es: true };
  mayChange.asked = [];
  review.state.mockReset().mockReturnValue({ data: { attached: false } });
});

describe("the document's Languages button", () => {
  it("says each language's stage beside its status", async () => {
    standsIn({ es: "In review", en: "Drafting" });
    const menu = await open();
    expect(review.state).toHaveBeenCalledWith(REVIEWED);
    expect(
      item(menu, /^Spanish.*Live.*changes not published.*In review/)
    ).not.toBeNull();
    // The language on screen too, after what it says of itself.
    expect(item(menu, /^English.*Editing.*live.*Drafting/)).not.toBeNull();
  });

  it("draws each stage with the shape of its kind, which is never the only key", async () => {
    standsIn({ es: "In review", en: "Drafting" });
    const menu = await open();
    const spanish = item(menu, /^Spanish/)?.querySelector(
      "[data-review-stage]"
    );
    expect(spanish).toHaveAttribute("data-review-stage", "In review");
    expect(spanish).toHaveTextContent("In review");
    expect(spanish?.querySelector("[data-stage-shape]")).toHaveAttribute(
      "data-stage-shape",
      "in-review"
    );
    // The control: another kind draws another shape.
    expect(
      item(menu, /^English/)?.querySelector("[data-stage-shape]")
    ).toHaveAttribute("data-stage-shape", "drafting");
    // The shape is drawn for the eye; the words are what is spoken.
    expect(
      spanish?.querySelector('[data-stage-shape="in-review"] svg')
    ).toHaveAttribute("aria-hidden", "true");
  });

  it("says no stage of a language standing in none, nor the shared fields' own", async () => {
    standsIn({ es: null });
    const menu = await open();
    // The whole row, so a part left empty between its dots is seen too.
    expect(item(menu, /^Spanish/)?.textContent).toBe(
      "Spanish, Live · , changes not published, Translate"
    );
    expect(within(menu).queryByText(/Approved/)).toBeNull();
  });

  it("says no stage where no workflow holds the document", async () => {
    const menu = await open();
    expect(item(menu, /^Spanish.*changes not published/)).not.toBeNull();
    expect(within(menu).queryByText(/review|Drafting|Approved/)).toBeNull();
  });

  it("says a stage to someone told no language's status", async () => {
    standsIn({ es: "In review" });
    const menu = await open({ document: { id: "p1", status: "published" } });
    expect(item(menu, /^Spanish.*In review/)).not.toBeNull();
  });

  it("says a stage named as the status is, beside it", async () => {
    const complaint = vi.spyOn(console, "error").mockReturnValue(undefined);
    standsIn({ es: "Live" });
    const menu = await open({
      document: {
        ...document,
        _translations: { es: { translated: true, status: "published" } },
      },
    });
    expect(item(menu, /^Spanish.*Live.*Live/)).not.toBeNull();
    // Two parts with the same words are still two, not one under one key.
    expect(complaint).not.toHaveBeenCalled();
    complaint.mockRestore();
  });

  it("is drawn on a site with languages, and on no other", () => {
    const { unmount } = draw();
    expect(
      screen.getByRole("button", { name: "Languages, 1 needs attention" })
    ).toBeInTheDocument();
    unmount();

    site.languages = 1;
    draw();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("leads to this document in each language", async () => {
    const menu = await open({ locale: "es" });
    expect(item(menu, /^Spanish/)).toHaveAttribute(
      "href",
      `${TRANSLATION}?locale=es`
    );
    expect(item(menu, /^English/)).toHaveAttribute(
      "href",
      `${EDITOR}?locale=en`
    );
  });

  it("leads to the default language on the tab this language is open on", async () => {
    window.history.replaceState(null, "", `${EDITOR}?locale=ar&tab=acme.seo`);
    try {
      const menu = await open({ locale: "es" });
      expect(item(menu, /^English/)).toHaveAttribute(
        "href",
        `${EDITOR}?locale=en&tab=acme.seo`
      );
      // Another language is written on its translation page, which the editor
      // would move the tab's address on to without the tab.
      expect(item(menu, /^Spanish/)).toHaveAttribute(
        "href",
        `${TRANSLATION}?locale=es`
      );
    } finally {
      window.history.replaceState(null, "", "/");
    }
  });

  it("leads another language straight to its translation page, never through the editor", async () => {
    window.history.replaceState(null, "", `${EDITOR}?tab=acme.seo&ref=a&ref=b`);
    try {
      const menu = await open();
      const href = item(menu, /^Spanish/)?.getAttribute("href");
      // The address the editor would have moved the row's own on to, so
      // nothing the row kept is dropped there after a hop.
      expect(href).toBe(`${TRANSLATION}?locale=es`);
      expect(href).not.toContain("tab=");
      expect(href?.startsWith(EDITOR)).toBe(false);
    } finally {
      window.history.replaceState(null, "", "/");
    }
  });

  it("leads a Single's other language to the Single's translation page", async () => {
    // Open in Spanish with no source beside it, so neither row is the one on
    // screen and both lead somewhere.
    const menu = await open({
      reviewed: { scopeKind: "single", scopeSlug: "home", entryId: "s1" },
      editorPath: "/admin/singles/home",
      locale: "es",
    });
    expect(item(menu, /^Spanish/)).toHaveAttribute(
      "href",
      "/admin/translations/singles/home?locale=es"
    );
    expect(item(menu, /^English/)).toHaveAttribute(
      "href",
      "/admin/singles/home?locale=en"
    );
  });

  it("leads there from an open history panel too, which the row closes", async () => {
    window.history.replaceState(
      null,
      "",
      `${EDITOR}?history=1&version=3&tab=acme.seo`
    );
    try {
      // Open in Spanish with no source, so the English row leads somewhere too.
      const menu = await open({ locale: "es" });
      // The row keeps nothing of the version on screen, so its address opens
      // no history and the editor would move it on: the row leads there.
      expect(item(menu, /^Spanish/)).toHaveAttribute(
        "href",
        `${TRANSLATION}?locale=es`
      );
      // The control: the default language stays on the editor, the tab kept.
      expect(item(menu, /^English/)).toHaveAttribute(
        "href",
        `${EDITOR}?locale=en&tab=acme.seo`
      );
    } finally {
      window.history.replaceState(null, "", "/");
    }
  });

  it("offers someone who may not change the language to open another", async () => {
    // Refused in every language, as the server answers a reader of all of them.
    mayChange.byLocale = { en: false, es: false };
    const menu = await open({ canEdit: false });
    expect(item(menu, /^English.*Viewing/)).not.toBeNull();
    expect(item(menu, /^Spanish.*Open$/)).not.toBeNull();
    // Opened where it is written, as Translate is.
    expect(item(menu, /^Spanish/)).toHaveAttribute(
      "href",
      `${TRANSLATION}?locale=es`
    );
  });

  it("offers Translate only on a language the person may change", async () => {
    // English is the language on screen, whose row says it is edited; Spanish
    // is read only. Each answer is asked about this document, in its own
    // language.
    mayChange.byLocale = { en: true, es: false };
    const menu = await open({ canEdit: true });
    expect(item(menu, /^English.*Editing/)).not.toBeNull();
    expect(item(menu, /^Spanish.*Open$/)).not.toBeNull();
    expect(mayChange.asked).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ scopeSlug: "posts", locale: "es" }),
      ])
    );
  });

  it("leads nowhere in a language the person may not read, and says so", async () => {
    // English may be read and changed; Spanish is refused by a rule on read.
    mayChange.byLocale = { en: true, es: "unreadable" };
    const menu = await open({ canEdit: true });
    const spanish = item(menu, /^Spanish/);
    // Not a link: the route would refuse it.
    expect(spanish?.closest("a")).toBeNull();
    expect(spanish).toHaveAttribute("aria-disabled", "true");
    expect(spanish?.textContent).toMatch(/No access$/);
    // The control, a readable Spanish row leading there, is the next test.
  });

  it("still leads there for someone who may not read every language's state", async () => {
    const menu = await open({
      document: { id: "p1", status: "published" },
    });
    expect(item(menu, /^Spanish/)).toHaveAttribute(
      "href",
      `${TRANSLATION}?locale=es`
    );
  });

  it("says the document's own status only where it has that lifecycle", async () => {
    const draft = { ...document, status: "draft" };
    const menu = await open({ document: draft });
    expect(item(menu, /^English.*draft/)).not.toBeNull();
  });

  it("reads no status where there is no lifecycle", async () => {
    const draft = { ...document, status: "draft" };
    const menu = await open({ document: draft, hasStatus: false });
    expect(item(menu, /^English.*live/)).not.toBeNull();
  });

  it("offers publishing and managing to a person who may", async () => {
    permissions.held = ["read-settings"];
    const onPublishOthers = vi.fn();
    const menu = await open({ onPublishOthers });
    expect(item(menu, MANAGE)).not.toBeNull();
    await userEvent.click(
      within(menu).getByRole("menuitem", { name: PUBLISH })
    );
    expect(onPublishOthers).toHaveBeenCalledTimes(1);
  });

  it("offers neither to a person who may not", async () => {
    const menu = await open();
    expect(item(menu, MANAGE)).toBeNull();
    expect(item(menu, PUBLISH)).toBeNull();
  });

  it("leads nowhere and publishes nothing while a past version is on screen", async () => {
    const menu = await open({
      hold: { ...NOTHING_HELD, viewingPastVersion: true },
      onPublishOthers: vi.fn(),
    });
    expect(within(menu).getByText(/past version/)).toBeInTheDocument();
    expect(item(menu, /^Spanish/)).not.toHaveAttribute("href");
    expect(item(menu, PUBLISH)).toBeNull();
  });

  it.each([
    { where: "a wide bar", width: 1200, panelMode: "docked", word: true },
    { where: "a narrow bar", width: 320, panelMode: "docked", word: false },
    { where: "a phone", width: 1200, panelMode: "sheet", word: false },
  ] as const)(
    "shows its word or speaks it, in $where",
    ({ width, panelMode, word }) => {
      bar.width = width;
      draw({ panelMode });
      const label = within(screen.getByRole("button")).getByText("Languages");
      expect(label.classList.contains("sr-only")).toBe(!word);
    }
  );
});

/**
 * The same button, placed by a document view's bar through the editor's scope (`DocumentLanguages`,
 * what `@nextlyhq/plugin-sdk/admin` exports): drawn from the props the editor gives its header's,
 * and nowhere the editor draws none.
 */
describe("the document's Languages button, placed by a view's bar", () => {
  const PROPS: DocumentLanguagesButtonProps = {
    document,
    reviewed: REVIEWED,
    hasStatus: true,
    editorPath: EDITOR,
    locale: undefined,
    translating: false,
    hold: NOTHING_HELD,
    canEdit: true,
    onPublishOthers: undefined,
    panelMode: "docked",
  };

  function place(
    button: DocumentLanguagesButtonProps | undefined,
    iconOnly?: boolean
  ) {
    return render(
      <DocumentLanguagesScope button={button}>
        <DocumentLanguages {...(iconOnly === undefined ? {} : { iconOnly })} />
      </DocumentLanguagesScope>
    );
  }

  it("draws the editor's button, saying and doing what the header's does", async () => {
    const onPublishOthers = vi.fn();
    permissions.held = ["read-settings"];
    place({ ...PROPS, locale: "es", onPublishOthers });
    await userEvent.click(
      screen.getByRole("button", { name: "Languages, 1 needs attention" })
    );
    const menu = await screen.findByRole("menu");
    expect(item(menu, /^Spanish/)).toHaveAttribute(
      "href",
      `${TRANSLATION}?locale=es`
    );
    expect(item(menu, /^English/)).toHaveAttribute(
      "href",
      `${EDITOR}?locale=en`
    );
    expect(item(menu, MANAGE)).not.toBeNull();
    await userEvent.click(item(menu, PUBLISH) as HTMLElement);
    expect(onPublishOthers).toHaveBeenCalledOnce();
  });

  it("holds the languages as the editor holds them", async () => {
    place({
      ...PROPS,
      hold: { ...NOTHING_HELD, viewingPastVersion: true },
      onPublishOthers: vi.fn(),
    });
    await userEvent.click(screen.getByRole("button"));
    const menu = await screen.findByRole("menu");
    expect(within(menu).getByText(/past version/)).toBeInTheDocument();
    expect(item(menu, PUBLISH)).toBeNull();
  });

  it("draws nothing where the editor draws no button, outside an editor, or on one language", () => {
    const untranslated = place(undefined);
    expect(screen.queryByRole("button")).toBeNull();
    untranslated.unmount();

    const outside = render(<DocumentLanguages />);
    expect(screen.queryByRole("button")).toBeNull();
    outside.unmount();

    // The control: the same scope draws it on a site with languages.
    site.languages = 1;
    place(PROPS);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it.each([
    { where: "a bar with room", iconOnly: undefined, word: true },
    { where: "a bar that says it is narrow", iconOnly: true, word: false },
  ] as const)(
    "shows its word or speaks it, by the view's bar alone, in $where",
    ({ iconOnly, word }) => {
      // Neither the header's room nor the editor's panel decides it: the view
      // draws no header and no panel.
      bar.width = 320;
      place({ ...PROPS, panelMode: "sheet" }, iconOnly);
      const label = within(screen.getByRole("button")).getByText("Languages");
      expect(label.classList.contains("sr-only")).toBe(!word);
    }
  );
});
