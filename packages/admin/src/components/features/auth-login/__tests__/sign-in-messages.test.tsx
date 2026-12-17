/**
 * What the sign-in form says about what was typed before it sends anything:
 * the email field's messages, and a valid address passing to the request.
 */
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { resetSetupStatusCache } from "@admin/lib/auth/setup-status";

import { Login } from "../index";

const get = vi.hoisted(() => vi.fn());
const post = vi.hoisted(() => vi.fn());
vi.mock("@admin/lib/api/publicApi", () => ({ publicApi: { get, post } }));
vi.mock("@admin/lib/api/csrf", () => ({
  getCsrfToken: async () => "csrf-token",
}));
vi.mock("@admin/hooks/useApi", () => ({
  useApi: () => ({ api: { public: { get, post } } }),
}));

beforeEach(() => {
  get.mockReset();
  post.mockReset();
  resetSetupStatusCache();
  get.mockImplementation((path: string) =>
    path === "/auth/setup-status"
      ? Promise.resolve({ isSetup: true })
      : Promise.resolve({
          providers: [],
          challengeViews: {},
          slots: { beforeForm: [], afterForm: [], branding: [] },
        })
  );
  // A sign-in the server refuses, so the form stays where it is.
  post.mockRejectedValue(
    Object.assign(new Error("Invalid email or password."), { status: 401 })
  );
});

async function signInWith(email: string) {
  const user = userEvent.setup();
  render(<Login />);
  await user.type(screen.getByRole("textbox", { name: /email/i }), email);
  await user.type(screen.getByPlaceholderText(/password/i), "correct-horse");
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: /sign in/i })
    ).not.toHaveAttribute("aria-disabled")
  );
  await user.click(screen.getByRole("button", { name: /sign in/i }));
}

describe("the sign-in form's email field", () => {
  it("says an address is not valid, and sends nothing", async () => {
    await signInWith("ada@example");

    expect(
      await screen.findByText("Please enter a valid email address")
    ).toBeInTheDocument();
    expect(post).not.toHaveBeenCalled();
  });

  it("passes a valid address on to the sign-in", async () => {
    await signInWith("ada@example.com");

    await waitFor(() =>
      expect(
        post.mock.calls.filter(([path]) => path === "/auth/login")
      ).toHaveLength(1)
    );
    const [signIn] = post.mock.calls.filter(([path]) => path === "/auth/login");
    expect(signIn?.[1]).toMatchObject({ email: "ada@example.com" });
    expect(
      screen.queryByText("Please enter a valid email address")
    ).not.toBeInTheDocument();
  });
});
