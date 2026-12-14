/**
 * The set-password screen in its first-administrator mode, where the one-time link
 * `nextly users create --role admin` prints lands: it asks for the account's password, posts it
 * with the link's token to the first-administrator route, then goes to sign-in; a refused link
 * ends the flow, a refused password keeps the form. Without the mode, the screen is the ordinary
 * reset, untouched.
 */
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { parseApiError } from "@admin/lib/api/parseApiError";

const post = vi.fn();

vi.mock("@admin/lib/api/publicApi", () => ({
  publicApi: { post: (...args: unknown[]) => post(...args) },
}));
vi.mock("@admin/lib/api/csrf", () => ({
  getCsrfToken: async () => "csrf-1",
}));
// The page's frame is not under test here, only what it frames.
vi.mock("@admin/layout/PublicLayout", () => ({
  PublicLayout: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

import ResetPasswordPage from "../reset-password";

const PASSWORD = "A-long-test-password-1";
let assigned: string | undefined;

beforeEach(() => {
  assigned = undefined;
  // jsdom cannot navigate; the address the page sends the browser to is what is checked.
  Object.defineProperty(window, "location", {
    configurable: true,
    value: {
      ...window.location,
      set href(value: string) {
        assigned = value;
      },
      get href() {
        return assigned ?? "http://localhost/admin/reset-password";
      },
    },
  });
});

afterEach(() => {
  post.mockReset();
});

async function setPassword(): Promise<void> {
  const user = userEvent.setup();
  await user.type(screen.getByLabelText(/^Password/), PASSWORD);
  await user.type(screen.getByLabelText(/^Confirm Password/), PASSWORD);
  await user.click(screen.getByRole("button", { name: /^Set Password/ }));
}

describe("the set-password screen for a first administrator's link", () => {
  it("posts the password with the link's token to the first-administrator route, then goes to sign-in", async () => {
    post.mockResolvedValue({});
    render(
      <ResetPasswordPage
        searchParams={{ for: "first-admin", token: "tok-1" }}
      />
    );
    expect(await screen.findByText("Set your password")).toBeTruthy();
    await setPassword();
    // Signing in goes through login, with every hook and challenge the site runs.
    await waitFor(() => expect(assigned).toBe("/admin/login"));
    expect(post).toHaveBeenCalledWith("/auth/first-admin-link", {
      token: "tok-1",
      newPassword: PASSWORD,
      csrfToken: "csrf-1",
    });
  });

  it("ends the flow when the link is refused, signing in nobody", async () => {
    post.mockRejectedValue(
      parseApiError(
        {
          error: {
            code: "AUTH_INVALID_CREDENTIALS",
            message: "Invalid credentials.",
          },
        },
        401
      )
    );
    render(
      <ResetPasswordPage searchParams={{ for: "first-admin", token: "used" }} />
    );
    await setPassword();
    expect(await screen.findByText("This link can't be used")).toBeTruthy();
    expect(assigned).toBeUndefined();
  });

  it("says the link can't be used when it carries no token, and posts nothing", async () => {
    render(<ResetPasswordPage searchParams={{ for: "first-admin" }} />);
    expect(await screen.findByText("This link can't be used")).toBeTruthy();
    expect(post).not.toHaveBeenCalled();
  });

  it("is the ordinary reset without the first-administrator mode", async () => {
    post.mockResolvedValue({});
    render(<ResetPasswordPage searchParams={{ token: "reset-1" }} />);
    expect(
      await screen.findByText("Enter your new password below")
    ).toBeTruthy();
    expect(screen.queryByText("Set your password")).toBeNull();
    const user = userEvent.setup();
    await user.type(screen.getByLabelText(/^New Password/), PASSWORD);
    await user.type(screen.getByLabelText(/^Confirm Password/), PASSWORD);
    await user.click(screen.getByRole("button", { name: /Reset Password/ }));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith("/auth/reset-password", {
        token: "reset-1",
        newPassword: PASSWORD,
        csrfToken: "csrf-1",
      })
    );
    expect(assigned).toBeUndefined();
  });
});
