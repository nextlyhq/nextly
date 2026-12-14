// @vitest-environment jsdom
/**
 * The Agents box: the agent, whom it worked for and the door, and a running
 * plugin's own filters inside it, none where no plugin declares any.
 *
 * @module components/features/activity-log/__tests__/AgentsBox.test
 */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it, vi } from "vitest";

import { agentControls, pluginControls } from "../activity-filter-options";
import {
  parseActivityLogAddress,
  readParamsOf,
  type ActivityLogFilters,
} from "../activity-log-address";
import type { ActivityLogFilterChoices } from "../activity-log-types";
import { AgentsBox } from "../AgentsBox";

import { choices } from "./fixtures";

beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => undefined;
  Element.prototype.releasePointerCapture = () => undefined;
  Element.prototype.scrollIntoView = () => undefined;
});

const AGENTS = parseActivityLogAddress(new URLSearchParams("source=agents"));

const MCP: ActivityLogFilterChoices["plugins"] = [
  {
    parameter: "mcp.app",
    label: "AI app",
    choices: [{ value: "menu-assistant", label: "Menu Assistant" }],
  },
  {
    parameter: "mcp.connection",
    label: "Connection",
    choices: [{ value: "c-1", label: "Menu Assistant · Ada Lovelace" }],
  },
  // A filter that offers no list is not drawn as a control.
  { parameter: "mcp.tool", label: "Tool" },
];

function renderBox(
  offered: ActivityLogFilterChoices,
  filters: ActivityLogFilters = AGENTS
) {
  const onChange = vi.fn();
  render(
    <AgentsBox
      agentControls={agentControls(filters, offered)}
      pluginControls={pluginControls(filters, offered)}
      onChange={onChange}
    />
  );
  return onChange;
}

describe("the Agents box", () => {
  it("offers the agent, whom it worked for and the door, and no plugin filter without a plugin", async () => {
    renderBox(choices());
    const group = screen.getByRole("group", { name: "Agents" });
    expect(group.textContent).toContain(
      "Pick one agent, whom it worked for or how it came in."
    );
    expect(screen.getByLabelText("Agent")).toBeTruthy();
    expect(screen.getByLabelText("Working for")).toBeTruthy();
    expect(screen.getByLabelText("Door")).toBeTruthy();
    expect(screen.queryByLabelText("AI app")).toBeNull();
    expect(screen.getAllByRole("combobox")).toHaveLength(3);
    // Without a plugin there is no AI app door, and never a deploy's.
    await userEvent.click(screen.getByLabelText("Door"));
    expect(screen.getAllByRole("option").map(o => o.textContent)).toEqual([
      "Any door",
      "On their own machine",
      "Command line",
      "API key (agent’s)",
    ]);
  });

  it("adds each plugin filter that offers a list, as a select of its own choices", async () => {
    renderBox(choices({ plugins: MCP }));
    expect(screen.getAllByRole("combobox")).toHaveLength(5);
    expect(screen.getByRole("group", { name: "Agents" }).textContent).toContain(
      "AI app and Connection come from the mcp plugin."
    );
    expect(screen.queryByLabelText("Tool")).toBeNull();
    await userEvent.click(screen.getByLabelText("Door"));
    expect(screen.getAllByRole("option").map(o => o.textContent)).toContain(
      "AI app"
    );
  });

  it("sends a plugin filter's value under its own parameter", async () => {
    const onChange = renderBox(choices({ plugins: MCP }));
    await userEvent.click(screen.getByLabelText("AI app"));
    await userEvent.click(
      screen.getByRole("option", { name: "Menu Assistant" })
    );
    const next = onChange.mock.calls[0][0] as ActivityLogFilters;
    expect(next.plugins).toEqual({ "mcp.app": "menu-assistant" });
    expect(readParamsOf(next, "UTC", new Date()).get("mcp.app")).toBe(
      "menu-assistant"
    );
  });

  it("is not offered while AI is off, when the read offers no agents", () => {
    const {
      agents: _a,
      doors: _d,
      plugins: _p,
      ...off
    } = choices({ plugins: MCP });
    renderBox(off);
    expect(screen.queryByRole("group", { name: "Agents" })).toBeNull();
  });
});
