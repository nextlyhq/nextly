/**
 * What the forgot-password form says about the address before it asks for a
 * reset link, and a valid address passing to the request.
 */
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { render, screen, waitFor } from "@admin/__tests__/utils";

import { ForgotPassword } from "../index";

const requestPasswordReset = vi.hoisted(() => vi.fn());
vi.mock("@admin/services/authApi", () => ({ requestPasswordReset }));
vi.mock("@admin/lib/api/csrf", () => ({
  getCsrfToken: async () => "csrf-token",
}));

beforeEach(() => {
  requestPasswordReset.mockReset();
  requestPasswordReset.mockResolvedValue(undefined);
});

async function askForLinkWith(email: string) {
  const user = userEvent.setup();
  render(<ForgotPassword />);
  await user.type(
    screen.getByPlaceholderText("Enter your email address…"),
    email
  );
  await user.click(screen.getByRole("button", { name: /send reset link/i }));
}

describe("the forgot-password form's email field", () => {
  it("says an address is not valid, and asks for nothing", async () => {
    await askForLinkWith("ada@example");

    expect(
      await screen.findByText("Please enter a valid email address")
    ).toBeInTheDocument();
    expect(requestPasswordReset).not.toHaveBeenCalled();
  });

  it("passes a valid address on to the request", async () => {
    await askForLinkWith("ada@example.com");

    await waitFor(() =>
      expect(requestPasswordReset).toHaveBeenCalledWith(
        "ada@example.com",
        "csrf-token"
      )
    );
    expect(
      screen.queryByText("Please enter a valid email address")
    ).not.toBeInTheDocument();
  });
});
