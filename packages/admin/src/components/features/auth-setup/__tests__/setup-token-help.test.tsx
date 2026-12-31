/**
 * What the setup form says under "Setup token" about where to get one.
 *
 * A production start neither makes nor prints a token, so a form that sends
 * the operator to the server's output sends them to look for something that is
 * not there. The two real sources are the command and the variable.
 */
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { Setup } from "@admin/components/features/auth-setup";

const get = vi.hoisted(() => vi.fn());
vi.mock("@admin/lib/api/publicApi", () => ({
  publicApi: { get, post: vi.fn() },
}));
vi.mock("@admin/hooks/useApi", () => ({
  useApi: () => ({ api: { public: { get, post: vi.fn() } } }),
}));

const setupStatus = (requiresSetupToken: boolean) => ({
  isSetup: false,
  requiresInitialUser: true,
  requiresSetupToken,
});

describe("the setup token's help text", () => {
  beforeEach(() => {
    get.mockReset();
  });

  it("names the command and the variable, and never the server's output", async () => {
    get.mockResolvedValue(setupStatus(true));

    render(<Setup />);

    const field = (await screen.findByLabelText("Setup token")).closest("div");
    expect(field?.parentElement ?? field).toHaveTextContent(
      "Run nextly setup token --reveal with the production environment to get one, or use the value of NEXTLY_SETUP_TOKEN if it is set."
    );
    expect(document.body).not.toHaveTextContent(/output/i);
  });
});
