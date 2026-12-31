// @vitest-environment jsdom
/**
 * A row's details: the actor in full for every kind of actor, what happened
 * and to what, a live entry's History, a deleted entry said to be deleted,
 * and no value, content, file, prompt or secret ever drawn.
 *
 * @module components/features/activity-log/__tests__/ActivityDetailPanel.test
 */
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { rowViewOf, type RowContext } from "../activity-row-model";
import type { ActivityLogItem } from "../activity-log-types";
import {
  ActivityDetailPanel,
  type DetailContext,
} from "../ActivityDetailPanel";

import {
  agentByKey,
  agentLocal,
  agentPublish,
  agentRead,
  anonymousFailure,
  automationRun,
  deployUpgrade,
  keyUpdate,
  personSave,
  pluginStart,
  releaseRun,
  roleRenamed,
  rolePermissions,
  signIn,
  siteRenamed,
  systemRetention,
  unrecorded,
  webhookSwitchedOff,
} from "./fixtures";

// The History rule itself runs; what it reads is set per test: the document
// type's schema, and whether this reader may read its history.
const history = vi.hoisted(() => ({
  schema: undefined as Record<string, unknown> | undefined,
  mayRead: true,
}));
vi.mock("@admin/hooks/queries/useCollections", () => ({
  useCollectionSchema: (slug?: string) => ({
    data: slug ? history.schema : undefined,
  }),
}));
vi.mock("@admin/hooks/queries/useSingles", () => ({
  useSingleSchema: (slug?: string) => ({
    data: slug ? history.schema : undefined,
  }),
}));
vi.mock("@admin/hooks/useCanRequest", () => ({
  useCanRequest: () => history.mayRead,
}));

/** A type that keeps versions, with fields to draw them. */
const VERSIONED = {
  fields: [{ name: "title", type: "text" }],
  versions: { enabled: true },
};

beforeEach(() => {
  history.schema = VERSIONED;
  history.mayRead = true;
});

const ROW: RowContext = {
  names: { collection: slug => (slug === "posts" ? "Blog posts" : slug) },
  clock: { timeZone: "UTC" },
  today: "2026-12-07",
};

function context(overrides: Partial<DetailContext> = {}): DetailContext {
  return {
    clock: { timeZone: "UTC" },
    zone: "UTC",
    hrefOf: ref => {
      const language =
        "locale" in ref && ref.locale ? `?locale=${ref.locale}` : "";
      if (ref.kind === "entry") {
        return `/admin/collections/${ref.slug}/${ref.id}${language}`;
      }
      return ref.kind === "single"
        ? `/admin/singles/${ref.slug}${language}`
        : undefined;
    },
    collection: slug => (slug === "posts" ? "Blog posts" : slug),
    actionLabel: id =>
      ({ published: "Published", saved: "Saved" })[id as "saved"],
    sourceLabel: id => ({ agents: "Agents", people: "People" })[id as "people"],
    sessionsOffered: true,
    session: undefined,
    onWho: vi.fn(),
    onSession: vi.fn(),
    ...overrides,
  };
}

function open(item: ActivityLogItem, overrides: Partial<DetailContext> = {}) {
  const ctx = context(overrides);
  render(
    <ActivityDetailPanel
      state={{ kind: "row", row: rowViewOf(item, ROW) }}
      context={ctx}
      onClose={vi.fn()}
      returnFocus={vi.fn()}
    />
  );
  return { dialog: screen.getByRole("dialog"), ctx };
}

/** The details list as term → value text. */
function terms(section: HTMLElement): Record<string, string> {
  const out: Record<string, string> = {};
  const dts = section.querySelectorAll("dt");
  dts.forEach(dt => {
    out[dt.textContent ?? ""] = dt.nextElementSibling?.textContent ?? "";
  });
  return out;
}

describe("who acted, for every kind of actor", () => {
  it("a person", () => {
    const { dialog } = open(personSave());
    expect(terms(within(dialog).getByRole("region", { name: "Who" }))).toEqual({
      Person: "Sara MalikTheir activity",
    });
  });

  it("offers no activity for a person the read gives no id, and names an erased one by its words", () => {
    let { dialog } = open(
      personSave({
        actor: {
          kind: "person",
          variant: "named",
          source: "people",
          words: "Kim (from Accounts)",
          person: { id: null, name: "Kim (from Accounts)" },
        },
      })
    );
    expect(terms(within(dialog).getByRole("region", { name: "Who" }))).toEqual({
      Person: "Kim (from Accounts)",
    });
    cleanup();
    ({ dialog } = open(
      personSave({
        actor: {
          kind: "person",
          variant: "named",
          source: "people",
          words: "Deleted user",
        },
      })
    ));
    expect(terms(within(dialog).getByRole("region", { name: "Who" }))).toEqual({
      Person: "Deleted user",
    });
  });

  it("names a deleted key by the read's words, and still offers what it did", () => {
    const { dialog } = open(
      keyUpdate({
        actor: {
          kind: "api-key",
          variant: "named",
          source: "keys",
          words: "Deleted API key",
          key: { id: "k-gone", name: null, madeBy: null },
        },
      })
    );
    expect(terms(within(dialog).getByRole("region", { name: "Who" }))).toEqual({
      "API key": "Deleted API keyWhat this key did",
    });
  });

  it("an agent from the command line, approved on phone, with its session", () => {
    const { dialog, ctx } = open(agentPublish());
    expect(terms(within(dialog).getByRole("region", { name: "Who" }))).toEqual({
      Agent: "Docs Agent",
      For: "Sara MalikThe agent can never do more than this person can.",
      Door: "Command line",
      Approved: "On phone",
      Session: "Docs Agent for Sara MalikShow this session",
    });
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Show this session" })
    );
    expect(ctx.onSession).toHaveBeenCalledWith("sess-1");
    expect(within(dialog).getByText("Agent · Source: Agents")).toBeTruthy();
  });

  it("an agent through an AI app, by an agent's key, and on its person's machine", () => {
    let { dialog } = open(agentRead());
    expect(
      terms(within(dialog).getByRole("region", { name: "Who" })).Door
    ).toBe("AI app");
    cleanup();
    ({ dialog } = open(agentByKey()));
    expect(
      terms(within(dialog).getByRole("region", { name: "Who" })).Door
    ).toBe("API key (agent’s)");
    cleanup();
    ({ dialog } = open(agentLocal()));
    expect(
      terms(within(dialog).getByRole("region", { name: "Who" }))
    ).toMatchObject({
      For: "Omar HaddadThe agent can never do more than this person can.",
      Door: "On their own machine",
    });
  });

  it("an agent through a key whose maker has no name: the key, never a deleted user", () => {
    const actor = {
      kind: "agent" as const,
      variant: "named" as const,
      source: "agents" as const,
      words: "Menu sync, for API key Till sync",
      agent: {
        name: "Menu sync",
        door: "rest-key",
        session: null,
        approvedVia: null,
        decision: null,
      },
    };
    let { dialog } = open(agentByKey({ actor }));
    expect(
      terms(within(dialog).getByRole("region", { name: "Who" }))
    ).toMatchObject({ Agent: "Menu sync", For: "API key Till sync" });
    cleanup();
    ({ dialog } = open(
      agentByKey({
        actor: {
          ...actor,
          key: { id: "k-till", name: "Till sync", madeBy: null },
        },
      })
    ));
    const who = terms(within(dialog).getByRole("region", { name: "Who" }));
    expect(who).toMatchObject({ Agent: "Menu sync", Key: "Till sync" });
    expect(Object.values(who).join(" ")).not.toContain("Deleted user");
  });

  it("an API key, an automation, a release, a plugin, a deployment and the System", () => {
    const who = (each: ActivityLogItem) => {
      cleanup();
      const { dialog } = open(each);
      return terms(within(dialog).getByRole("region", { name: "Who" }));
    };
    expect(who(keyUpdate())).toEqual({
      "API key": "Till syncWhat this key did",
    });
    expect(who(automationRun())).toEqual({
      Automation: "Nightly menu import",
      For: "Ada LovelaceIt runs as the person who set it up.",
    });
    expect(who(releaseRun())).toEqual({ Release: "Spring launch" });
    expect(who(pluginStart())).toEqual({ Plugin: "SEOIts own start-up" });
    expect(who(deployUpgrade())).toEqual({
      Deployment: "Vercel buildCommit 3f2a1c9d8e7f",
    });
    expect(who(systemRetention())).toEqual({
      System: "Nextly itselfWork no person or job started",
    });
    expect(who(anonymousFailure())).toEqual({
      Who: "Someone (not signed in)No account was signed in.",
    });
    expect(who(unrecorded())).toEqual({ Who: "Unknown (not recorded)" });
  });

  it("offers a person's own activity and a key's, once the read names them by id", () => {
    const { dialog, ctx } = open(
      personSave({
        actor: {
          kind: "person",
          variant: "named",
          source: "people",
          words: "Sara Malik",
          person: { id: "u-sara", name: "Sara Malik" },
        },
      })
    );
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Their activity" })
    );
    expect(ctx.onWho).toHaveBeenCalledWith("user:u-sara");
    cleanup();
    const key = open(
      keyUpdate({
        actor: {
          kind: "api-key",
          variant: "named",
          source: "keys",
          words: "API key Till sync",
          key: { id: "k-till", name: "Till sync", madeBy: "Ada Lovelace" },
        },
      })
    );
    expect(within(key.dialog).getByText("Made by Ada Lovelace")).toBeTruthy();
    fireEvent.click(
      within(key.dialog).getByRole("button", { name: "What this key did" })
    );
    expect(key.ctx.onWho).toHaveBeenCalledWith("key:k-till");
  });
});

describe("what happened", () => {
  it("links a live entry and opens its History, with the changed fields by name", () => {
    const { dialog } = open(personSave());
    const what = terms(
      within(dialog).getByRole("region", { name: "What happened" })
    );
    expect(what).toMatchObject({
      Action: "Saved",
      Entry: "“Spring menu launch”In Blog posts",
      When: "7 Dec 2026, 11:20:51UTC",
      Reference: expect.stringMatching(/^activity:row-\d+$/),
    });
    expect(
      within(dialog)
        .getByRole("link", { name: "Open its History" })
        .getAttribute("href")
    ).toBe("/admin/collections/posts/post-1?history=1");
    const fields = within(dialog).getByRole("region", {
      name: "Changed fields",
    });
    expect(
      within(fields)
        .getAllByRole("listitem")
        .map(li => li.textContent)
    ).toEqual(["Title", "Hero Image"]);
    expect(fields.textContent).toContain(
      "Only the fields’ names are kept here, never what they held. The before and after are in the entry’s History."
    );
  });

  it("opens the entry without its History where the History rule doesn't offer it", () => {
    // A type that keeps no versions, and then a reader who may not read them.
    for (const offer of [
      () => (history.schema = { ...VERSIONED, versions: null }),
      () => (history.mayRead = false),
    ]) {
      cleanup();
      history.schema = VERSIONED;
      history.mayRead = true;
      offer();
      const { dialog } = open(personSave());
      expect(
        within(dialog).queryByRole("link", { name: "Open its History" })
      ).toBeNull();
      expect(
        within(dialog)
          .getByRole("link", { name: "Open the entry" })
          .getAttribute("href")
      ).toBe("/admin/collections/posts/post-1");
      const fields = within(dialog).getByRole("region", {
        name: "Changed fields",
      });
      expect(fields.textContent).toContain(
        "Only the fields’ names are kept here, never what they held."
      );
      expect(fields.textContent).not.toContain("History");
    }
  });

  it("opens a Single's History where its rule offers it, and else the Single", () => {
    const single = () =>
      personSave({
        kind: { id: "single", label: "Singles" },
        target: {
          kind: "single",
          slug: "opening-hours",
          label: "Opening hours",
        },
      });
    let { dialog } = open(single());
    expect(
      within(dialog)
        .getByRole("link", { name: "Open its History" })
        .getAttribute("href")
    ).toBe("/admin/singles/opening-hours?history=1");
    cleanup();
    history.schema = { ...VERSIONED, versions: null };
    ({ dialog } = open(single()));
    expect(
      within(dialog).queryByRole("link", { name: "Open its History" })
    ).toBeNull();
    expect(
      within(dialog)
        .getByRole("link", { name: "Open the Single" })
        .getAttribute("href")
    ).toBe("/admin/singles/opening-hours");
  });

  it("opens a translated change in its own language", () => {
    const { dialog } = open(personSave({ locale: "fr" }));
    expect(
      within(dialog)
        .getByRole("link", { name: "Open its History" })
        .getAttribute("href")
    ).toBe("/admin/collections/posts/post-1?locale=fr&history=1");
    expect(
      within(dialog)
        .getByRole("link", { name: "“Spring menu launch”" })
        .getAttribute("href")
    ).toBe("/admin/collections/posts/post-1?locale=fr");
  });

  it("says a deleted entry was deleted, and opens no History for it", () => {
    const { dialog } = open(
      personSave({
        what: { action: "delete", event: "deleted" },
        target: { kind: "entry", slug: "posts", exists: false },
      })
    );
    const what = terms(
      within(dialog).getByRole("region", { name: "What happened" })
    );
    expect(what.Entry).toBe(
      "an entry in Blog postsThis entry was deleted, so it has no History to open."
    );
    expect(
      within(dialog).queryByRole("link", { name: "Open its History" })
    ).toBeNull();
    expect(
      within(dialog).queryByRole("link", { name: /an entry in/ })
    ).toBeNull();
    expect(
      within(dialog).queryByRole("link", { name: "Open the entry" })
    ).toBeNull();
    expect(
      within(dialog).getByRole("region", { name: "Changed fields" }).textContent
    ).not.toContain("History");
  });

  it("says a collection is closed to owners, without the entry", () => {
    const { dialog } = open(
      personSave({
        closedToOwners: true,
        target: { kind: "collection", slug: "posts" },
      })
    );
    const what = terms(
      within(dialog).getByRole("region", { name: "What happened" })
    );
    expect(what.Collection).toBe(
      "an entry in Blog postsBlog posts is closed to owners, so only its name is shown."
    );
  });

  it("lists a run's facts", () => {
    const { dialog } = open(deployUpgrade());
    const what = terms(
      within(dialog).getByRole("region", { name: "What happened" })
    );
    expect(what).toMatchObject({
      Ran: "Database upgrade",
      Result: "Failed",
      Took: "1.8 s",
      "Files applied": "2",
      "Why it failed": "MIGRATION_FAILED",
    });
  });

  it("shows an owner's sign-in details only where the read sent them", () => {
    const { dialog } = open(signIn());
    const details = within(dialog).getByRole("region", {
      name: "Sign-in details",
    });
    expect(terms(details)).toMatchObject({
      "IP address": "81.2.69.160",
      Browser: expect.stringContaining("Safari 19 on macOS"),
    });
    cleanup();
    // An owner's row that recorded no IP address says so, rather than
    // reading like a row the owner's details were withheld from.
    const blank = open(signIn({ ipAddress: null }));
    expect(
      terms(
        within(blank.dialog).getByRole("region", { name: "Sign-in details" })
      )["IP address"]
    ).toBe("Not recorded");
    cleanup();
    const other = open(signIn({ ipAddress: undefined, userAgent: undefined }));
    expect(
      within(other.dialog).queryByRole("region", { name: "Sign-in details" })
    ).toBeNull();
  });
});

/**
 * What a sighted reader sees of `element`: its text, less what only a screen
 * reader is read, each visible piece apart.
 */
function seen(element: Element): string {
  const copy = element.cloneNode(true) as Element;
  copy.querySelectorAll(".sr-only").forEach(node => node.remove());
  const pieces: string[] = [];
  const walker = document.createTreeWalker(copy, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.textContent?.trim();
    if (text) pieces.push(text);
  }
  return pieces.join(" ");
}

/** The before and after lines, as "term  seen value". */
function beforeAndAfter(dialog: HTMLElement): string[] {
  const section = within(dialog).getByRole("region", {
    name: "Before and after",
  });
  return [...section.querySelectorAll("dt")].map(
    dt => `${dt.textContent}  ${seen(dt.nextElementSibling as Element)}`
  );
}

/** The class names a section's elements carry that set a colour. */
function colourClasses(section: Element): string[] {
  return [section, ...section.querySelectorAll("*")].flatMap(node =>
    [...node.classList].filter(name => /^(text|bg|border)-/.test(name))
  );
}

/** Tailwind's palette colours, which the theme's light and dark never set. */
const PALETTE =
  /^(text|bg|border)-(red|green|gray|slate|zinc|neutral|stone|emerald|rose|blue|amber|yellow|lime|sky|orange|white|black)(-\d+)?$/;

describe("the before and after of a safe setting", () => {
  it("a role renamed: its name before and after, read to a screen reader as one sentence", () => {
    const { dialog } = open(roleRenamed());
    expect(beforeAndAfter(dialog)).toEqual(["Name  Editors → Content editors"]);
    const section = within(dialog).getByRole("region", {
      name: "Before and after",
    });
    expect(
      within(section).getByText("changed from Editors to Content editors")
    ).toBeTruthy();
    // The arrow and both sides are hidden from a screen reader, which reads
    // the sentence instead.
    expect(
      within(section).getByText("Content editors").closest("[aria-hidden]")
    ).not.toBeNull();
    // Drawn once: not again among the row's other facts.
    expect(
      terms(within(dialog).getByRole("region", { name: "What happened" }))
    ).not.toHaveProperty("Values");
  });

  it("a role's permissions: added and removed, by id where no name is known", () => {
    const { dialog } = open(rolePermissions());
    const section = within(dialog).getByRole("region", { name: "Permissions" });
    expect(
      within(section)
        .getAllByRole("listitem")
        .map(item => seen(item))
    ).toEqual(["+ read-media", "− delete-posts"]);
    expect(
      within(
        within(section).getByRole("list", { name: "Permissions added" })
      ).getByRole("listitem").textContent
    ).toBe("+added read-media");
    expect(
      within(
        within(section).getByRole("list", { name: "Permissions removed" })
      ).getByRole("listitem").textContent
    ).toBe("−removed delete-posts");
    // Not drawn twice as the generic "Added" and "Removed" facts.
    const what = terms(
      within(dialog).getByRole("region", { name: "What happened" })
    );
    expect(what).not.toHaveProperty("Added");
    expect(what).not.toHaveProperty("Removed");
  });

  it("a role's permissions by their names as they read now, where known", () => {
    const names: Record<string, string> = { "read-media": "Read media" };
    const { dialog } = open(rolePermissions(), {
      permission: id => names[id],
    });
    const section = within(dialog).getByRole("region", { name: "Permissions" });
    expect(
      within(section)
        .getAllByRole("listitem")
        .map(item => seen(item))
    ).toEqual(["+ Read media", "− delete-posts"]);
  });

  it("an on/off switch", () => {
    const { dialog } = open(webhookSwitchedOff());
    expect(beforeAndAfter(dialog)).toEqual(["Enabled  On → Off"]);
  });

  it("the site name, and a first one that was not set before", () => {
    let { dialog } = open(siteRenamed());
    expect(beforeAndAfter(dialog)).toEqual(["Site name  Acme → Acme Studio"]);
    // The other field of the same save keeps its name only.
    const fields = within(dialog).getByRole("region", {
      name: "Changed fields",
    });
    expect(
      within(fields)
        .getAllByRole("listitem")
        .map(li => li.textContent)
    ).toEqual(["Site name", "Site Url"]);
    expect(fields.textContent).toContain(
      "Only the fields’ names are kept here, except old → new for a role’s name and permissions, a few on/off switches and the site name."
    );
    cleanup();
    ({ dialog } = open(
      siteRenamed({
        facts: {
          area: "general",
          values: { applicationName: { before: null, after: "Acme" } },
        },
      })
    ));
    expect(beforeAndAfter(dialog)).toEqual(["Site name  Not set → Acme"]);
  });

  it("names a setting's field the same way in its chip as in its before and after", () => {
    const { dialog } = open(
      siteRenamed({
        kind: { id: "settings", label: "Settings" },
        target: { kind: "settings", slug: "settings", label: "Desk phone" },
        facts: {
          area: "user-fields",
          values: {
            required: { before: false, after: true },
            isActive: { before: true, after: false },
          },
        },
        changedFields: ["label", "required", "isActive"],
      })
    );
    expect(beforeAndAfter(dialog)).toEqual([
      "Required  Off → On",
      "Active  On → Off",
    ]);
    const chips = within(
      within(dialog).getByRole("region", { name: "Changed fields" })
    )
      .getAllByRole("listitem")
      .map(li => li.textContent);
    expect(chips).toEqual(["Label", "Required", "Active"]);
  });

  it("names a content type's field by its own key, even one a setting shares", () => {
    const { dialog } = open(personSave({ changedFields: ["isActive"] }));
    expect(
      within(within(dialog).getByRole("region", { name: "Changed fields" }))
        .getAllByRole("listitem")
        .map(li => li.textContent)
    ).toEqual(["Is Active"]);
  });

  it("an unlisted change keeps its field names only, with the plain footnote", () => {
    const { dialog } = open(personSave({ changedFields: ["title"] }));
    expect(
      within(dialog).queryByRole("region", { name: "Before and after" })
    ).toBeNull();
    const fields = within(dialog).getByRole("region", {
      name: "Changed fields",
    });
    expect(
      within(fields)
        .getAllByRole("listitem")
        .map(li => li.textContent)
    ).toEqual(["Title"]);
    expect(fields.textContent).toContain(
      "Only the fields’ names are kept here, never what they held."
    );
  });

  it("draws nothing for a pair that is not plain on both sides", () => {
    const { dialog } = open(
      roleRenamed({
        facts: {
          role: "editors",
          values: {
            name: { before: { text: "‹MARKER_VALUE_NESTED›" }, after: "B" },
          },
        },
      })
    );
    expect(
      within(dialog).queryByRole("region", { name: "Before and after" })
    ).toBeNull();
    expect(dialog.textContent).not.toContain("‹MARKER_VALUE_NESTED›");
  });

  it("colours both sections with the theme's tokens only, which light and dark both set", () => {
    const { dialog } = open(rolePermissions());
    const permissions = within(dialog).getByRole("region", {
      name: "Permissions",
    });
    cleanup();
    const renamed = open(roleRenamed()).dialog;
    const values = within(renamed).getByRole("region", {
      name: "Before and after",
    });
    const used = [...colourClasses(permissions), ...colourClasses(values)];
    // The control: the sections do set colours, so the search is over some.
    expect(used).toEqual(
      expect.arrayContaining([
        "text-success-text",
        "text-danger-text",
        "text-muted-foreground",
        "text-foreground",
      ])
    );
    expect(used.filter(name => PALETTE.test(name))).toEqual([]);
  });
});

describe("the panel draws the facts the read sends, and nothing else", () => {
  it("draws every plain fact the read sends, under any key, and nothing nested and no id", () => {
    // The read sends only the facts a row's kind declares: core projects them
    // on the way out, and its own integration test plants an undeclared key in
    // a stored row and proves it never leaves the server. So the panel keeps
    // no list of its own: it draws every plain fact the read sends, a key it
    // has never seen among them, and its own rule is the rest, nothing nested
    // and no id. Every place holds a marker, so the search is shown to find
    // the ones that are drawn.
    const sent: ActivityLogItem = personSave({
      facts: {
        sentNote: "‹MARKER_VALUE_DRAWN›",
        factDeclaredLater: "‹MARKER_VALUE_NEW_KEY›",
        nested: { value: "‹MARKER_VALUE_NESTED›" },
        rows: [{ body: "‹MARKER_VALUE_IN_LIST›" }],
        collections: { posts: { body: "‹MARKER_VALUE_COUNTS›" } },
        apiKeyId: "‹MARKER_VALUE_ID›",
      },
    });
    const { dialog } = open(sent);
    const text = dialog.textContent ?? "";
    const found = (text.match(/‹MARKER_VALUE_[A-Z_]+›/g) ?? []).sort();
    expect(found).toEqual(["‹MARKER_VALUE_DRAWN›", "‹MARKER_VALUE_NEW_KEY›"]);
  });
});

describe("focus", () => {
  it("starts on the title, and goes back to the row when the panel closes", async () => {
    const returnFocus = vi.fn();
    const onClose = vi.fn();
    const { rerender } = render(
      <ActivityDetailPanel
        state={{ kind: "row", row: rowViewOf(personSave(), ROW) }}
        context={context()}
        onClose={onClose}
        returnFocus={returnFocus}
      />
    );
    expect(document.activeElement?.textContent).toBe(
      "Sara Malik saved “Spring menu launch”"
    );
    fireEvent.keyDown(document.activeElement as Element, { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
    rerender(
      <ActivityDetailPanel
        state={null}
        context={context()}
        onClose={onClose}
        returnFocus={returnFocus}
      />
    );
    await waitFor(() => expect(returnFocus).toHaveBeenCalled());
  });

  it("says a row it can't read is not available, the same for both reasons", () => {
    render(
      <ActivityDetailPanel
        state={{ kind: "missing" }}
        context={context()}
        onClose={vi.fn()}
        returnFocus={vi.fn()}
      />
    );
    expect(
      screen.getByText(
        "This row isn’t available. It may be older than the log keeps, or not one you can see."
      )
    ).toBeTruthy();
  });
});

describe("an agent's call of a tool", () => {
  /** A read an AI app made at the site's tools, about `member`. */
  const toolCall = (
    member: Record<string, unknown> | undefined,
    facts: Record<string, unknown> = {}
  ) =>
    agentByKey({
      type: { id: "agents", label: "Agents and AI access" },
      kind: { id: "agent-read", label: "Agent reads" },
      what: { action: "read" },
      target: {
        kind: "settings",
        slug: "operation-runs",
        label: "get_review_state",
      },
      changedFields: undefined,
      facts: {
        tool: "get_review_state",
        outcome: "refused",
        level: "read",
        reason: "FORBIDDEN",
        inputs: ["document"],
        otherInputs: 2,
        requestId: "5b1c7f0e-9f0a-4b7e-8a52-0f6d3c1e2a4b",
        address: "menu.example.com",
        ...(member === undefined ? {} : { member }),
        ...facts,
      },
    });
  const what = (dialog: HTMLElement) =>
    within(dialog).getByRole("region", { name: "What happened" });

  it("says the tool, the inputs' names, how it ended and the request, and links the entry", () => {
    const { dialog } = open(
      toolCall({
        scopeKind: "collection",
        scopeSlug: "posts",
        entryId: "p-1",
      })
    );
    expect(terms(what(dialog))).toMatchObject({
      Tool: "get_review_state",
      Result: "Refused",
      Reason: "FORBIDDEN",
      Inputs: "document",
      "Other inputs": "2",
      "Request ID": "5b1c7f0e-9f0a-4b7e-8a52-0f6d3c1e2a4b",
      Address: "menu.example.com",
      Entry: "an entry in Blog posts",
    });
    expect(
      within(what(dialog))
        .getByRole("link", { name: "an entry in Blog posts" })
        .getAttribute("href")
    ).toBe("/admin/collections/posts/p-1");
  });

  it("names a collection or a Single alone, and nothing for a call about neither", () => {
    let { dialog } = open(
      toolCall({ scopeKind: "collection", scopeSlug: "posts" })
    );
    expect(terms(what(dialog))).toMatchObject({ Collection: "Blog posts" });
    expect(within(what(dialog)).queryByRole("link")).toBeNull();
    cleanup();
    ({ dialog } = open(
      toolCall({ scopeKind: "single", scopeSlug: "homepage" })
    ));
    expect(terms(what(dialog))).toMatchObject({ Single: "homepage" });
    cleanup();
    ({ dialog } = open(toolCall(undefined)));
    const none = terms(what(dialog));
    for (const term of ["Entry", "Single", "Collection"]) {
      expect(none).not.toHaveProperty(term);
    }
  });
});
