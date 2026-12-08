// @vitest-environment jsdom
/**
 * The list: rows grouped by the day they fall on in the site's zone, newest
 * first, an agent's row led by the agent, and an owner's facts only where
 * the read sent them.
 *
 * @module components/features/activity-log/__tests__/ActivityLogList.test
 */
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { rowViewOf, type RowContext } from "../activity-row-model";
import type { ActivityLogItem } from "../activity-log-types";
import { ActivityLogList } from "../ActivityLogList";

import {
  agentByKey,
  agentLocal,
  agentPublish,
  agentRead,
  anonymousFailure,
  automationRun,
  deployUpgrade,
  item,
  keyUpdate,
  personSave,
  pluginStart,
  releaseRun,
  signIn,
  systemRetention,
  unrecorded,
} from "./fixtures";

const KARACHI: RowContext = {
  names: { collection: slug => (slug === "posts" ? "Blog posts" : slug) },
  clock: { timeZone: "Asia/Karachi" },
  today: "2026-12-07",
};

function renderList(
  items: ActivityLogItem[],
  options: {
    onOpen?: () => void;
    onSession?: (s: string) => void;
    session?: string;
  } = {}
) {
  const rows = items.map(each => rowViewOf(each, KARACHI));
  return render(
    <ActivityLogList
      rows={rows}
      hrefOf={ref =>
        ref.kind === "entry"
          ? `/admin/collections/${ref.slug}/${ref.id}`
          : undefined
      }
      session={options.session}
      sessionsOffered
      onOpen={options.onOpen ?? vi.fn()}
      onSession={options.onSession ?? vi.fn()}
      footer={null}
    />
  );
}

describe("the list's days", () => {
  it("groups rows by the day they fall on in the site's zone, newest first", () => {
    renderList([
      personSave({ at: "2026-12-07T05:00:00.000Z" }),
      // 23:30 UTC on the 6th is 04:30 on the 7th in Karachi.
      signIn({ at: "2026-12-06T23:30:00.000Z" }),
      keyUpdate({ at: "2026-12-06T10:00:00.000Z" }),
      personSave({ at: "2026-12-04T10:00:00.000Z" }),
    ]);
    const days = screen
      .getAllByRole("heading", { level: 2 })
      .map(h => h.textContent);
    expect(days).toEqual(["Today, 7 Dec", "Yesterday, 6 Dec", "4 Dec"]);
    const today = screen.getByRole("region", { name: "Today, 7 Dec" });
    expect(within(today).getAllByRole("listitem")).toHaveLength(2);
    expect(within(today).getAllByRole("listitem")[1].textContent).toContain(
      "Sara Malik signed in"
    );
    expect(within(today).getAllByRole("listitem")[1].textContent).toContain(
      "04:30"
    );
  });
});

describe("a row's sentence", () => {
  it("leads an agent's row with the agent, and says who it worked for under it", () => {
    renderList([agentPublish()]);
    const row = screen.getByRole("listitem");
    const sentence = row.querySelector("p");
    expect(sentence?.textContent).toBe(
      "Docs Agent published “Gift cards are back”"
    );
    expect(within(row).getByText("for Sara Malik")).toBeTruthy();
    expect(within(row).getByText("approved on phone")).toBeTruthy();
    expect(within(row).getByText("Command line")).toBeTruthy();
    expect(
      within(row)
        .getByRole("link", { name: "“Gift cards are back”" })
        .getAttribute("href")
    ).toBe("/admin/collections/posts/post-2");
  });

  it("words each kind of actor in plain words, never blank", () => {
    renderList([
      personSave(),
      agentRead(),
      agentByKey(),
      agentLocal(),
      keyUpdate(),
      automationRun(),
      releaseRun(),
      pluginStart(),
      deployUpgrade(),
      systemRetention(),
      anonymousFailure(),
      unrecorded(),
    ]);
    const sentences = screen
      .getAllByRole("listitem")
      .map(row => row.querySelector("p")?.textContent);
    expect(sentences).toEqual([
      "Sara Malik saved “Spring menu launch”",
      "Menu Assistant read entries in menu-items",
      "Menu sync saved “Spring menu launch”",
      "Cursor saved “Spring menu launch”",
      "API key Till sync saved “Spring menu launch”",
      "Nightly menu import ran a background job",
      "Release Spring launch ran a scheduled release",
      "Plugin SEO wrote its start-up settings",
      "Deployment upgraded the database",
      "System noticed a new retention window",
      "Someone (not signed in) tried to sign in to Omar Haddad’s account",
      "Unknown (not recorded) saved “Spring menu launch”",
    ]);
    const lines = screen
      .getAllByRole("listitem")
      .map(row => row.textContent ?? "");
    expect(lines[3]).toContain("on their own machine");
    expect(lines[5]).toContain("for Ada Lovelace");
    expect(lines[5]).toContain("212 read · 3 created · 18 updated");
    expect(lines[5]).toContain("Finished");
    expect(lines[8]).toContain("Vercel build, commit 3f2a1c9");
    expect(lines[8]).toContain("Failed");
  });

  it("leads the site's own switch-off of a webhook with System, and a person's change with the person", () => {
    const webhook = {
      type: { id: "settings", label: "Settings" },
      kind: { id: "webhooks", label: "Webhooks" },
      what: { action: "update" },
      target: { kind: "settings", slug: "webhooks" },
    } as const;
    renderList([
      systemRetention({
        ...webhook,
        id: "activity:hook-1",
        record: "activity",
        changedFields: ["enabled"],
        facts: { operation: "switched-off", failures: 5, status: 503 },
      }),
      personSave({ ...webhook, changedFields: ["url", "headers"] }),
    ]);
    const sentences = screen
      .getAllByRole("listitem")
      .map(row => row.querySelector("p")?.textContent);
    expect(sentences).toEqual([
      "System switched off a webhook after 5 failed deliveries in a row",
      "Sara Malik changed a webhook: URL, headers",
    ]);
  });

  it("names a webhook and a content type by the names their rows stored", () => {
    const hook = {
      type: { id: "settings", label: "Settings" },
      kind: { id: "webhooks", label: "Webhooks" },
      what: { action: "update" },
      target: { kind: "settings", slug: "webhooks", label: "Order sync" },
    } as const;
    renderList([
      systemRetention({
        ...hook,
        id: "activity:hook-1",
        record: "activity",
        changedFields: ["enabled"],
        facts: { operation: "switched-off", failures: 5, status: 503 },
      }),
      personSave({
        ...hook,
        id: "activity:hook-2",
        changedFields: ["url", "headers"],
      }),
      personSave({
        id: "activity:schema-1",
        type: { id: "data", label: "Data and system" },
        kind: { id: "schema", label: "Schema" },
        what: { action: "create" },
        target: { kind: "settings", slug: "schema", label: "Posts" },
        facts: { kind: "collection" },
      }),
    ]);
    const sentences = screen
      .getAllByRole("listitem")
      .map(row => row.querySelector("p")?.textContent);
    expect(sentences).toEqual([
      "System switched off the webhook Order sync after 5 failed deliveries in a row",
      "Sara Malik changed the webhook Order sync: URL, headers",
      "Sara Malik created the collection Posts",
    ]);
  });

  it("splits an automation from the person the read says it ran as, keeping a name that holds “, for ”", () => {
    renderList([
      automationRun({
        actor: {
          kind: "automation",
          variant: "named",
          source: "automations",
          words: "Import, for the spring menu, for Ada Lovelace",
          person: { id: "u-ada", name: "Ada Lovelace" },
        },
      }),
    ]);
    const row = screen.getByRole("listitem");
    expect(row.querySelector("p")?.textContent).toBe(
      "Import, for the spring menu ran a background job"
    );
    expect(row.textContent).toContain("for Ada Lovelace");
  });

  it("reads a row that names nobody by its variant, never by its words", () => {
    const avatarOf = (each: ActivityLogItem) =>
      rowViewOf(each, KARACHI).actor.avatar;
    expect(
      avatarOf(
        anonymousFailure({
          actor: {
            kind: "person",
            variant: "anonymous",
            source: "people",
            words: "Someone, signed out",
          },
        })
      )
    ).toBe("anonymous");
    expect(avatarOf(unrecorded())).toBe("unrecorded");
    // A person whose name happens to match the words of a row that names
    // nobody is still that person.
    const named = rowViewOf(
      personSave({
        actor: {
          kind: "person",
          variant: "named",
          source: "people",
          words: "Someone (not signed in)",
          person: { id: "u-odd", name: "Someone (not signed in)" },
        },
      }),
      KARACHI
    );
    expect(named.actor.avatar).toBe("person");
  });

  it("names the key an agent acted through when its maker has no name, never a deleted user", () => {
    // The read leaves `person` out for a key whose maker has no name, and
    // its words name the key instead.
    const throughKey = (actor: Partial<ActivityLogItem["actor"]>) =>
      agentByKey({
        actor: {
          kind: "agent",
          variant: "named",
          source: "agents",
          words: "Menu sync, for API key Till sync",
          agent: {
            name: "Menu sync",
            door: "rest-key",
            session: null,
            approvedVia: null,
            decision: null,
          },
          ...actor,
        },
      });
    renderList([
      // Sent the key: a reader who may read key changes.
      throughKey({ key: { id: "k-till", name: "Till sync", madeBy: null } }),
      // Not sent it: the read's own words name it.
      throughKey({}),
      // An approval after it, as the words end with it.
      throughKey({
        words: "Menu sync, for API key Till sync, approved on phone",
        agent: {
          name: "Menu sync",
          door: "rest-key",
          session: null,
          approvedVia: "phone",
          decision: "approved",
        },
      }),
      // Words in no form it knows: drawn whole, nothing guessed.
      throughKey({ words: "Menu sync (via a retired door)" }),
    ]);
    const items = screen.getAllByRole("listitem");
    const rows = items.map(row => row.textContent);
    // Led by the agent alone, with whom it stood for on the line under it.
    expect(
      items.slice(0, 3).map(row => row.querySelector("p")?.textContent)
    ).toEqual(Array(3).fill("Menu sync saved “Spring menu launch”"));
    expect(rows[0]).toContain("with API key Till sync");
    expect(rows[1]).toContain("for API key Till sync");
    expect(rows[2]).toContain("for API key Till sync");
    expect(rows[2]).toContain("approved on phone");
    expect(rows[2]).not.toContain("Till sync, approved");
    expect(rows[3]).toContain("Menu sync (via a retired door)");
    for (const row of rows) expect(row).not.toContain("Deleted user");
  });

  it("shows an IP address and browser only where the read sent them, an owner's", () => {
    renderList([signIn()]);
    expect(screen.getByRole("listitem").textContent).toContain("81.2.69.160");
    expect(screen.getByRole("listitem").textContent).toContain(
      "Safari 19 on macOS"
    );
  });

  it("shows neither to anyone the read sent none to", () => {
    renderList([signIn({ ipAddress: undefined, userAgent: undefined })]);
    const row = screen.getByRole("listitem");
    expect(row.textContent).not.toContain("81.2.69.160");
    expect(row.querySelector(".font-mono")).toBeNull();
  });
});

describe("a row's controls", () => {
  it("names the details button by the sentence and when, and opens the row", () => {
    const onOpen = vi.fn();
    renderList([signIn({ at: "2026-12-07T04:31:00.000Z" })], { onOpen });
    const button = screen.getByRole("button", {
      name: "Details: Sara Malik signed in, today at 09:31",
    });
    fireEvent.click(button);
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen.mock.calls[0][0].item.id).toBe("security:sign-1");
  });

  it("offers an agent's session, except on the session already shown", () => {
    const onSession = vi.fn();
    const { unmount } = renderList([agentPublish()], { onSession });
    fireEvent.click(screen.getByRole("button", { name: "This session" }));
    expect(onSession).toHaveBeenCalledWith("sess-1");
    unmount();
    renderList([agentPublish()], { session: "sess-1" });
    expect(screen.queryByRole("button", { name: "This session" })).toBeNull();
  });
});

describe("a review of a translation", () => {
  // A review that wrote no text names what it was, read from the row's
  // `translation` fact, and never reads as a save of the entry.
  it("says a suggestion was dismissed, or a translation kept as it is, by field and language", () => {
    const review = (translation: string) =>
      item({
        what: { action: "update" },
        locale: "es",
        facts: { changedFields: ["title"], translation },
      });
    renderList([review("suggestion-dismissed"), review("kept-as-is")]);
    const rows = screen.getAllByRole("listitem").map(row => row.textContent);
    expect(rows[0]).toContain(
      "Sara Malik dismissed a suggestion for title (ES) in “Spring menu launch”"
    );
    expect(rows[1]).toContain(
      "Sara Malik kept title (ES) as it is in “Spring menu launch”"
    );
    for (const text of rows) {
      expect(text).not.toMatch(/updated|saved/);
    }
  });
});
