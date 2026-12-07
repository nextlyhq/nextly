// @vitest-environment jsdom
/**
 * The filters: each control writes its own parameter, Source leaving Agents
 * takes the agent filter with it, and a phone reads every choice as a chip.
 *
 * @module components/features/activity-log/__tests__/ActivityLogFilters.test
 */
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it, vi } from "vitest";

import type { ControlNames } from "../activity-filter-options";
import {
  NO_FILTERS,
  parseActivityLogAddress,
  serializeActivityLogFilters,
  type ActivityLogFilters as Filters,
  type FilterNames,
} from "../activity-log-address";
import type { ActivityLogFilterChoices } from "../activity-log-types";
import { ActivityLogFilters } from "../ActivityLogFilters";

import { choices } from "./fixtures";

beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => undefined;
  Element.prototype.releasePointerCapture = () => undefined;
  Element.prototype.scrollIntoView = () => undefined;
});

const parse = (query: string) =>
  parseActivityLogAddress(new URLSearchParams(query));

const names: ControlNames & FilterNames = {
  today: "2026-12-07",
  collection: slug => (slug === "posts" ? "Blog posts" : slug),
  type: id => choices().types.find(t => t.id === id)?.label ?? id,
  source: id => choices().sources.find(s => s.id === id)?.label ?? id,
  action: id => choices().actions.find(a => a.id === id)?.label ?? id,
  who: value => (value === "user:u-sara" ? "Sara Malik" : undefined),
  target: value => (value === "collection:posts" ? "Blog posts" : undefined),
  entry: () => undefined,
  person: id => (id === "u-sara" ? "Sara Malik" : undefined),
  plugin: (parameter, value) => ({ label: parameter, value }),
  session: () => "Claude Code for Sara Malik",
  day: day => day,
};

function renderFilters(
  filters: Filters,
  options: { wide?: boolean; offered?: ActivityLogFilterChoices } = {}
) {
  const onChange = vi.fn();
  render(
    <ActivityLogFilters
      filters={filters}
      onChange={onChange}
      choices={options.offered ?? choices()}
      names={names}
      chipNames={names}
      wide={options.wide ?? true}
      zone="Europe/London (GMT)"
      showRowsLabel="Show 50+ rows"
    />
  );
  return onChange;
}

/** Choose `option` in the select named `label`, answering the filters it wrote. */
async function choose(
  onChange: ReturnType<typeof vi.fn>,
  label: string,
  option: string
) {
  await userEvent.click(screen.getByLabelText(label));
  await userEvent.click(screen.getByRole("option", { name: option }));
  return serializeActivityLogFilters(
    onChange.mock.calls.at(-1)?.[0] as Filters
  );
}

describe("each control writes its own parameter", () => {
  it.each([
    ["Type", "Sign-ins and security", "type=security"],
    ["Type", "Content and Settings", "type=content%2Csettings"],
    ["Source", "People and agents", "source=people%2Cagents"],
    ["Who", "Sara Malik", "who=user%3Au-sara"],
    ["Who", "API key Till sync", "who=key%3Ak-till"],
    ["Target", "Blog posts", "target=collection%3Aposts"],
    ["Target", "Editor", "target=role%3Ar-editor"],
    ["Action", "Published", "action=published"],
    ["Date", "Last 7 days", "date=7d"],
    ["Date", "Custom range…", "from=2026-12-01&to=2026-12-07"],
  ])("%s: %s", async (label, option, query) => {
    const onChange = renderFilters(NO_FILTERS);
    expect(await choose(onChange, label, option)).toBe(query);
  });

  it("offers People and agents after Agents, only where both are offered", async () => {
    renderFilters(NO_FILTERS);
    await userEvent.click(screen.getByLabelText("Source"));
    expect(screen.getAllByRole("option").map(o => o.textContent)).toEqual([
      "Any source",
      "People",
      "Agents",
      "People and agents",
      "Keys",
      "Automations",
      "System",
    ]);
  });

  it("shows a list from an address it can't offer, and replaces it with any choice", async () => {
    const onChange = renderFilters(parse("source=keys,automations"));
    expect(screen.getByLabelText("Source").textContent).toContain(
      "2 sources: Keys, Automations"
    );
    expect(await choose(onChange, "Source", "System")).toBe("source=system");
  });

  it("marks a chosen filter, so it isn't told by colour alone", () => {
    renderFilters(parse("type=security"));
    expect(screen.getByLabelText("Type").getAttribute("data-chosen")).toBe(
      "true"
    );
    expect(
      screen.getByLabelText("Source").getAttribute("data-chosen")
    ).toBeNull();
  });
});

describe("the agent filter", () => {
  it("opens with Source Agents, and leaves with the agent's choices when Source changes", async () => {
    const onChange = renderFilters(
      parse("source=agents&agent=Claude+Code&door=command&session=s1")
    );
    expect(screen.getByRole("group", { name: "Agents" })).toBeTruthy();
    expect(await choose(onChange, "Source", "People")).toBe("source=people");
  });

  it("clears the agent's choices when Source is cleared", async () => {
    const onChange = renderFilters(parse("source=agents&agent=Claude+Code"));
    expect(await choose(onChange, "Source", "Any source")).toBe("");
  });

  it("isn't shown for any other Source", () => {
    renderFilters(parse("source=people"));
    expect(screen.queryByRole("group", { name: "Agents" })).toBeNull();
  });
});

describe("the date range", () => {
  it("takes two days, with the zone their times are read in", () => {
    const onChange = renderFilters(parse("from=2026-12-01&to=2026-12-07"));
    expect(screen.getByText("Times in Europe/London (GMT)")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("From"), {
      target: { value: "2026-12-03" },
    });
    expect(
      serializeActivityLogFilters(onChange.mock.calls[0][0] as Filters)
    ).toBe("from=2026-12-03&to=2026-12-07");
  });
});

describe("chips", () => {
  it("at width, name only what no select shows: an entry and an agent session", () => {
    renderFilters(
      parse("type=security&source=agents&session=s1&target=entry:posts:p-1")
    );
    expect(screen.getAllByRole("listitem").map(li => li.textContent)).toEqual([
      "One entry in Blog posts",
      "One agent session: Claude Code for Sara Malik",
    ]);
  });

  it("on a phone, name every chosen filter, each with its own clear", () => {
    const onChange = renderFilters(parse("type=security&date=30d"), {
      wide: false,
    });
    expect(screen.queryByLabelText("Type")).toBeNull();
    expect(
      screen.getByRole("button", { name: /Filters/ }).textContent
    ).toContain("2");
    expect(screen.getByLabelText("2 chosen")).toBeTruthy();
    expect(screen.getAllByRole("listitem").map(li => li.textContent)).toEqual([
      "Type: Sign-ins and security",
      "Last 30 days",
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Clear Last 30 days" }));
    expect(
      serializeActivityLogFilters(onChange.mock.calls[0][0] as Filters)
    ).toBe("type=security");
  });

  it("on a phone, open the same controls in a sheet, applied as they're chosen", async () => {
    const onChange = renderFilters(NO_FILTERS, { wide: false });
    await userEvent.click(screen.getByRole("button", { name: /Filters/ }));
    const sheet = screen.getByRole("dialog", { name: "Filters" });
    expect(sheet).toBeTruthy();
    expect(await choose(onChange, "Type", "Content")).toBe("type=content");
    expect(screen.getByRole("button", { name: "Show 50+ rows" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Clear all" })).toBeTruthy();
  });
});
