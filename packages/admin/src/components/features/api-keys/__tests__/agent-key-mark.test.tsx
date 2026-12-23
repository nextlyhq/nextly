// @vitest-environment jsdom
/**
 * The mark that makes an API key an agent's, on the keys screen: the create
 * form starts it off and submits it as set, the edit form starts from the
 * key's stored mark and submits it as changed, and the keys list names a
 * marked key beside its type and no other.
 *
 * What separates a correct screen from a plausible broken one: a switch that
 * renders but never reaches the submitted values, an edit form that starts
 * off whatever the key holds (so a save would take the mark off), and a list
 * that names every key, or none, an agent's.
 */
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { render, screen, waitFor, within } from "@admin/__tests__/utils";
import type { ApiKeyMeta } from "@admin/services/apiKeyApi";

import { ApiKeyTable } from "../ApiKeyTable";
import { CreateApiKeyForm } from "../CreateApiKeyForm";
import { EditApiKeyForm } from "../EditApiKeyForm";

vi.mock("@admin/hooks/queries/useRoles", () => ({
  useRoles: () => ({
    data: {
      items: [{ id: "role-editor", roleName: "Editor", assignable: true }],
    },
    isLoading: false,
  }),
}));

const KEY: ApiKeyMeta = {
  id: "key-1",
  name: "Deploy bot",
  description: null,
  keyPrefix: "nx_live_abcdefgh",
  tokenType: "full-access",
  role: null,
  expiresAt: null,
  lastUsedAt: null,
  isActive: true,
  forAgent: false,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
  owner: null,
};

/** The agent's key switch, found by the label its field gives it. */
function agentSwitch(): HTMLElement {
  return screen.getByRole("switch", { name: "Agent's key" });
}

describe("CreateApiKeyForm's agent mark", () => {
  it("starts off, and submits the key unmarked when left alone", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<CreateApiKeyForm onSubmit={onSubmit} isPending={false} />);

    expect(agentSwitch()).toHaveAttribute("aria-checked", "false");
    await user.type(
      screen.getByPlaceholderText("e.g. Frontend App Key"),
      "App key"
    );
    await user.click(screen.getByRole("button", { name: "Create API Key" }));

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0][0]).toMatchObject({
      name: "App key",
      forAgent: false,
    });
  });

  it("submits the key marked once the switch is turned on", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<CreateApiKeyForm onSubmit={onSubmit} isPending={false} />);

    await user.type(
      screen.getByPlaceholderText("e.g. Frontend App Key"),
      "Agent key"
    );
    await user.click(agentSwitch());
    expect(agentSwitch()).toHaveAttribute("aria-checked", "true");
    await user.click(screen.getByRole("button", { name: "Create API Key" }));

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0][0]).toMatchObject({
      name: "Agent key",
      forAgent: true,
    });
  });
});

describe("EditApiKeyForm's agent mark", () => {
  it("starts from a marked key's mark, and submits it taken off", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(
      <EditApiKeyForm
        apiKey={{ ...KEY, forAgent: true }}
        isPending={false}
        onSubmit={onSubmit}
      />
    );

    expect(agentSwitch()).toHaveAttribute("aria-checked", "true");
    await user.click(agentSwitch());
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0][0]).toMatchObject({ forAgent: false });
  });

  it("starts from an unmarked key's mark, and submits it put on", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    // A key that ends: one that never ends can't be marked as an agent's.
    render(
      <EditApiKeyForm
        apiKey={{ ...KEY, expiresAt: "2027-01-21T10:00:00.000Z" }}
        isPending={false}
        onSubmit={onSubmit}
      />
    );

    expect(agentSwitch()).toHaveAttribute("aria-checked", "false");
    await user.click(agentSwitch());
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0][0]).toMatchObject({ forAgent: true });
  });
});

describe("ApiKeyTable's agent mark", () => {
  it("names a marked key an agent's beside its type, and no other key", () => {
    render(
      <ApiKeyTable
        data={[
          { ...KEY, id: "key-agent", name: "Agent key", forAgent: true },
          { ...KEY, id: "key-app", name: "App key" },
        ]}
        onEdit={vi.fn()}
        onRevoke={vi.fn()}
        canEdit
        canRevoke
        ownersVisible
      />
    );

    // The table's own rows: a narrow screen's list draws each key again.
    const table = within(screen.getByRole("table"));
    const rowOf = (name: string) => {
      const row = table.getByText(name).closest("tr");
      if (!row) throw new Error(`no row for ${name}`);
      return within(row);
    };
    // The positive control: the type badge renders in both rows.
    expect(rowOf("Agent key").getByText("Full access")).toBeInTheDocument();
    expect(rowOf("App key").getByText("Full access")).toBeInTheDocument();
    expect(rowOf("Agent key").getByText("Agent's key")).toBeInTheDocument();
    expect(rowOf("App key").queryByText("Agent's key")).toBeNull();
  });
});
