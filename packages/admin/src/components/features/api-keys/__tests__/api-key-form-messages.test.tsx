// @vitest-environment jsdom
/**
 * What the API key forms say about what was entered before they submit.
 */
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { render, screen, waitFor } from "@admin/__tests__/utils";
import type { ApiKeyMeta } from "@admin/services/apiKeyApi";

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

const key: ApiKeyMeta = {
  id: "key-1",
  name: "Frontend",
  description: null,
  keyPrefix: "nx_live_abcdefgh",
  tokenType: "read-only",
  role: null,
  expiresAt: null,
  lastUsedAt: null,
  isActive: true,
  forAgent: false,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
  owner: null,
};

describe("CreateApiKeyForm", () => {
  it("says a name is required, and submits nothing", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<CreateApiKeyForm onSubmit={onSubmit} isPending={false} />);

    await user.click(screen.getByRole("button", { name: "Create API Key" }));

    expect(await screen.findByText("Name is required")).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("says a role-based key needs a role, and submits nothing", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<CreateApiKeyForm onSubmit={onSubmit} isPending={false} />);

    await user.type(
      screen.getByPlaceholderText("e.g. Frontend App Key"),
      "Frontend"
    );
    await user.click(screen.getByRole("combobox", { name: /token type/i }));
    await user.click(await screen.findByRole("option", { name: "Role-based" }));
    await user.click(screen.getByRole("button", { name: "Create API Key" }));

    expect(
      await screen.findByText(
        "A role must be selected for role-based token type"
      )
    ).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("says an agent's key must end, and submits nothing, where an unlimited key isn't an agent's", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<CreateApiKeyForm onSubmit={onSubmit} isPending={false} />);
    const unlimited =
      "A key for an agent must end: choose 7d, 30d or 90d, not unlimited";

    await user.type(
      screen.getByPlaceholderText("e.g. Frontend App Key"),
      "Deploy bot"
    );
    await user.click(screen.getByRole("combobox", { name: /token duration/i }));
    await user.click(await screen.findByRole("option", { name: "Unlimited" }));
    await user.click(screen.getByRole("switch"));
    await user.click(screen.getByRole("button", { name: "Create API Key" }));

    expect(await screen.findByText(unlimited)).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();

    // The control: the same unlimited key, not an agent's, is submitted.
    await user.click(screen.getByRole("switch"));
    await user.click(screen.getByRole("button", { name: "Create API Key" }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0]?.[0]).toMatchObject({
      expiresIn: "unlimited",
      forAgent: false,
    });
  });
});

describe("EditApiKeyForm", () => {
  it("says a name is too long, and submits nothing", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(
      <EditApiKeyForm apiKey={key} isPending={false} onSubmit={onSubmit} />
    );

    const name = screen.getByPlaceholderText("e.g. Frontend App Key");
    await user.clear(name);
    await user.click(name);
    await user.paste("k".repeat(101));
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    expect(await screen.findByText("Name is too long")).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("submits a name within the limit", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(
      <EditApiKeyForm apiKey={key} isPending={false} onSubmit={onSubmit} />
    );

    const name = screen.getByPlaceholderText("e.g. Frontend App Key");
    await user.clear(name);
    await user.type(name, "Mobile");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    expect(onSubmit.mock.calls[0]?.[0]).toMatchObject({ name: "Mobile" });
  });

  it("says a key that never ends can't be an agent's, and saves nothing", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    // `key` never ends (expiresAt null) and isn't an agent's.
    render(
      <EditApiKeyForm apiKey={key} isPending={false} onSubmit={onSubmit} />
    );

    await user.click(screen.getByRole("switch"));
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    expect(
      await screen.findByText(
        "A key for an agent must end: choose 7d, 30d or 90d, not unlimited"
      )
    ).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("still renames an agent's key that already never ends, its mark unsent (control)", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(
      <EditApiKeyForm
        apiKey={{ ...key, forAgent: true }}
        isPending={false}
        onSubmit={onSubmit}
      />
    );

    const name = screen.getByPlaceholderText("e.g. Frontend App Key");
    await user.clear(name);
    await user.type(name, "Old agent key");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0]?.[0]).toEqual({
      name: "Old agent key",
      description: "",
    });
  });
});
