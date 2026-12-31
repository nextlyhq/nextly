/**
 * The Activity log's address: what it keeps, what it drops, and what the
 * read is asked for it.
 *
 * @module components/features/activity-log/__tests__/activity-log-address.test
 */
import { describe, expect, it } from "vitest";

import { actorPhraseParts } from "../../versions/history-story-attribution";
import {
  NO_FILTERS,
  activityLogHref,
  doorChoiceLabel,
  filterChips,
  filterSummary,
  openRowOf,
  parseActivityLogAddress,
  readParamsOf,
  serializeActivityLogFilters,
  withSources,
  withoutRefused,
  type FilterNames,
} from "../activity-log-address";

const parse = (query: string) =>
  parseActivityLogAddress(new URLSearchParams(query));

const TYPE_LABELS: Record<string, string> = {
  content: "Content",
  settings: "Settings",
  security: "Sign-ins and security",
};
const SOURCE_LABELS: Record<string, string> = {
  people: "People",
  agents: "Agents",
  keys: "Keys",
  automations: "Automations",
};

const names: FilterNames = {
  type: id => TYPE_LABELS[id] ?? id,
  source: id => SOURCE_LABELS[id] ?? id,
  action: id => (id === "published" ? "Published" : id),
  who: value => (value === "user:u-sara" ? "Sara Malik" : undefined),
  target: value => (value === "collection:posts" ? "Blog posts" : undefined),
  entry: () => undefined,
  collection: slug => (slug === "posts" ? "Blog posts" : slug),
  person: id => (id === "u-sara" ? "Sara Malik" : undefined),
  plugin: (parameter, value) => ({ label: "AI app", value: `${value}!` }),
  session: id => (id === "s1" ? "Docs Agent for Sara Malik" : undefined),
  day: day => day,
};

describe("the address", () => {
  it("reads back every filter it wrote", () => {
    const filters = parse(
      "type=security&source=agents&date=30d&who=user%3Au-sara&target=collection%3Aposts&action=published&agent=Docs+Agent&for=u-sara&door=command&session=s1&mcp.app=menu-assistant"
    );
    expect(filters).toEqual({
      types: ["security"],
      sources: ["agents"],
      date: "30d",
      who: "user:u-sara",
      target: "collection:posts",
      action: "published",
      agent: "Docs Agent",
      for: "u-sara",
      door: "command",
      session: "s1",
      plugins: { "mcp.app": "menu-assistant" },
    });
    expect(parse(serializeActivityLogFilters(filters))).toEqual(filters);
  });

  it("keeps a relative date relative, so a shared link stays the last 7 days", () => {
    const query = serializeActivityLogFilters({ ...NO_FILTERS, date: "7d" });
    expect(query).toBe("date=7d");
  });

  it("keeps the two named lists, and any other list of known values", () => {
    expect(parse("type=settings,content").types).toEqual([
      "content",
      "settings",
    ]);
    expect(parse("source=agents,people").sources).toEqual(["people", "agents"]);
    expect(parse("source=keys,automations").sources).toEqual([
      "keys",
      "automations",
    ]);
  });

  it("ignores a value it doesn't know, and keeps the rest", () => {
    const filters = parse(
      "type=content,rumours&source=aliens&date=forever&who=everyone&target=nowhere&door=window&from=2026-02-30"
    );
    expect(filters.types).toEqual(["content"]);
    expect(filters.sources).toEqual([]);
    expect(filters.date).toBeUndefined();
    expect(filters.who).toBeUndefined();
    expect(filters.target).toBeUndefined();
    expect(filters.from).toBeUndefined();
    expect(parse("source=agents&door=window").door).toBeUndefined();
    expect(parse("who=key:k-1").who).toBe("key:k-1");
    expect(parse("target=entry:posts:p-1").target).toBe("entry:posts:p-1");
  });

  it("keeps the Agents box's choices only while Source is Agents alone", () => {
    const query =
      "agent=Docs+Agent&session=s1&door=command&mcp.app=menu-assistant";
    expect(parse(query)).toEqual(NO_FILTERS);
    expect(parse(`source=people,agents&${query}`).agent).toBeUndefined();
    expect(parse(`source=agents&${query}`).agent).toBe("Docs Agent");
  });

  it("clears the Agents box's choices when Source moves off Agents", () => {
    const agents = parse("source=agents&agent=Docs+Agent&session=s1&mcp.app=x");
    expect(withSources(agents, ["people"])).toEqual({
      ...NO_FILTERS,
      sources: ["people"],
    });
    expect(withSources(agents, ["agents"]).agent).toBe("Docs Agent");
  });

  it("reads a range written backwards the way round it can mean", () => {
    const filters = parse("from=2026-12-07&to=2026-12-01");
    expect(filters).toMatchObject({ from: "2026-12-01", to: "2026-12-07" });
  });

  it("names the open row, and nothing that isn't one", () => {
    expect(openRowOf(new URLSearchParams("row=security:abc"))).toBe(
      "security:abc"
    );
    expect(openRowOf(new URLSearchParams("row=elsewhere"))).toBeNull();
  });

  it("never builds a link whose agent filter the page would drop", () => {
    // The Agents box applies while Source is Agents alone, so a link naming
    // a session or a person's agents says so itself.
    for (const asked of [
      { session: "s1" },
      { for: "u-1", sources: ["people", "agents"] as const },
      { plugins: { "mcp.app": "x" } },
    ]) {
      const href = activityLogHref({
        ...asked,
        sources: [...(asked.sources ?? [])],
      });
      const filters = parse(href.slice(href.indexOf("?") + 1));
      expect(filters.sources, href).toEqual(["agents"]);
      expect(
        filters.session ?? filters.for ?? filters.plugins["mcp.app"],
        href
      ).toBeDefined();
    }
  });

  it("builds every link into the page through one builder", () => {
    expect(activityLogHref()).toBe("/admin/settings/activity-log");
    expect(activityLogHref({ who: "user:u-1" })).toBe(
      "/admin/settings/activity-log?who=user%3Au-1"
    );
  });
});

describe("what the read is asked", () => {
  // 2026-12-07 10:00 in Karachi (UTC+5).
  const now = new Date("2026-12-07T05:00:00.000Z");

  it("asks for a span from the start of its first day in the site's zone", () => {
    const today = readParamsOf(
      { ...NO_FILTERS, date: "today" },
      "Asia/Karachi",
      now
    );
    expect(today.get("from")).toBe("2026-12-06T19:00:00.000Z");
    const week = readParamsOf(
      { ...NO_FILTERS, date: "7d" },
      "Asia/Karachi",
      now
    );
    expect(week.get("from")).toBe("2026-11-30T19:00:00.000Z");
    expect(week.get("date")).toBeNull();
  });

  it("asks for a range from the first day's start to the last day's end", () => {
    const range = readParamsOf(
      { ...NO_FILTERS, from: "2026-12-01", to: "2026-12-03" },
      "Asia/Karachi",
      now
    );
    expect(range.get("from")).toBe("2026-11-30T19:00:00.000Z");
    expect(range.get("to")).toBe("2026-12-03T18:59:59.999Z");
  });

  it("forwards the other filters as the address holds them", () => {
    const params = readParamsOf(
      parse(
        "type=content,settings&source=agents&agent=Cursor&mcp.app=menu-assistant"
      ),
      "UTC",
      now
    );
    expect(Object.fromEntries(params)).toEqual({
      type: "content,settings",
      source: "agents",
      agent: "Cursor",
      "mcp.app": "menu-assistant",
    });
  });
});

describe("a refused filter", () => {
  it("drops the parameter the refusal names, with its address keys", () => {
    const filters = parse(
      "who=user:u-1&from=2026-12-01&to=2026-12-02&type=content"
    );
    expect(withoutRefused(filters, [{ path: "from" }])).toEqual({
      ...NO_FILTERS,
      types: ["content"],
      who: "user:u-1",
    });
    expect(withoutRefused(filters, [{ path: "who" }])?.who).toBeUndefined();
  });

  it("drops the whole agent filter when AI is off", () => {
    const filters = parse("source=agents&agent=Cursor&session=s1");
    expect(
      withoutRefused(filters, [{ path: "source", code: "AI_OFF" }])
    ).toEqual(NO_FILTERS);
  });

  it("drops only the agent filter a refusal names, keeping Source and the rest", () => {
    const filters = parse(
      "source=agents&agent=Docs+Agent&session=stale&door=command"
    );
    expect(withoutRefused(filters, [{ path: "session" }])).toEqual({
      ...NO_FILTERS,
      sources: ["agents"],
      agent: "Docs Agent",
      door: "command",
    });
  });

  it("answers null when the refusal names nothing the address holds", () => {
    expect(
      withoutRefused(parse("type=content"), [{ path: "before" }])
    ).toBeNull();
  });
});

describe("the chips", () => {
  it("name each chosen filter, a list the select can't show included", () => {
    const filters = parse(
      "type=content,settings&source=keys,automations&who=user:u-sara&target=collection:posts&action=published&date=30d"
    );
    expect(filterChips(filters, names).map(chip => chip.text)).toEqual([
      "Type: Content and Settings",
      "Source: 2 sources: Keys, Automations",
      "Who: Sara Malik",
      "Target: Blog posts",
      "Action: Published",
      "Last 30 days",
    ]);
  });

  it("name an entry by its collection before a row about it loads, and a session by its agent", () => {
    const filters = parse("source=agents&session=s1&target=entry:posts:p-1");
    expect(filterChips(filters, names).map(chip => chip.text)).toEqual([
      "Source: Agents",
      "One entry in Blog posts",
      "One agent session: Docs Agent for Sara Malik",
    ]);
  });

  it("clear their own filter alone", () => {
    const filters = parse("type=content&action=published");
    const action = filterChips(filters, names).find(
      chip => chip.key === "action"
    );
    expect(action?.cleared).toEqual({ ...NO_FILTERS, types: ["content"] });
  });

  it("sum the filters up for an export", () => {
    expect(filterSummary(NO_FILTERS, names)).toBe("No filters");
    expect(filterSummary(parse("type=security&date=30d"), names)).toBe(
      "Type: Sign-ins and security · Last 30 days"
    );
  });
});

describe("a door, as its rows say it and as the Door filter offers it", () => {
  it("names work done on a person's own machine the same way in both", () => {
    // A row from the `local` door says where it ran in its phrase; choosing
    // that door in the filter must read as the same place, or the rows a
    // reader sees are not the ones the filter's word leads them to.
    const label = doorChoiceLabel("local");
    expect(label).toBe("On their own machine");
    expect(actorPhraseParts("Sara Malik", { door: "local" }).clauses).toEqual([
      label?.toLowerCase(),
    ]);
  });
});
