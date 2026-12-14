/**
 * The Password section of Account settings: each password rule the new
 * password breaks is named on that field, a second new password that differs
 * is named on its own, a wrong current password shows on that field only and
 * signs no one out, a change that succeeds sends the current and new password
 * with the CSRF token and signs the person out with the reason, and an
 * account with no password is told how it signs in and shown no form.
 */
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { render, screen, waitFor } from "@admin/__tests__/utils";
import { parseApiError } from "@admin/lib/api/parseApiError";
import { resetPasswordRule, setPasswordRule } from "@admin/lib/password-rule";

const state = vi.hoisted(() => ({
  hasPassword: true,
  /** Every change sent: its path, body and headers. */
  sent: [] as Array<{ path: string; body: unknown; headers: unknown }>,
  /** How the server answers the next change; nothing is success. */
  refusal: null as null | { status: number; code: string; message: string },
  signedOut: [] as Array<{ message?: string } | undefined>,
  /** The CSRF token the page holds; empty when none could be had. */
  csrf: "csrf-token",
  /** The next change waits on this before it answers, as a slow server. */
  hold: null as Promise<void> | null,
  /** How often this browser's view of its session was ended. */
  sessionViewsEnded: 0,
}));

vi.mock("@admin/hooks/useApi", () => ({
  useApi: () => ({
    api: {
      protected: {
        get: async () => ({
          id: "u1",
          name: "Ada",
          email: "ada@example.com",
          image: null,
          interfaceLanguage: null,
          roleNames: [],
          hasPassword: state.hasPassword,
        }),
      },
    },
  }),
}));
vi.mock("@admin/lib/api/csrf", () => ({
  csrfTokenForWrite: async () => state.csrf,
}));
vi.mock("@admin/lib/api/protectedApi", () => ({
  protectedApi: {
    patch: async (path: string, body: unknown, options: unknown) => {
      state.sent.push({
        path,
        body,
        headers: (options as { headers?: unknown }).headers,
      });
      if (state.hold) await state.hold;
      if (state.refusal) {
        const { status, code, message } = state.refusal;
        throw parseApiError({ error: { code, message } }, status);
      }
      return { message: "Password changed." };
    },
  },
}));
vi.mock("@admin/hooks/queries/useAuthSession", () => ({
  endSessionView: () => {
    state.sessionViewsEnded += 1;
  },
}));
// Records the sign-out and leaves the page where it is, as the real one does
// when it cannot reach the server.
vi.mock("@admin/hooks/useLogout", () => ({
  useLogout: () => async (opts?: { message?: string }) => {
    state.signedOut.push(opts);
  },
}));

import { AccountPasswordSection } from "./AccountPasswordSection";

afterEach(() => {
  state.hasPassword = true;
  state.sent = [];
  state.refusal = null;
  state.signedOut = [];
  state.csrf = "csrf-token";
  state.hold = null;
  state.sessionViewsEnded = 0;
  resetPasswordRule();
});

const CURRENT = "Current password";
const NEW = "New password";
const AGAIN = "New password again";

/** A field's own message, as its `aria-describedby` names it. */
function messageOf(label: string): string {
  const input = screen.getByLabelText(label);
  const ids = (input.getAttribute("aria-describedby") ?? "").split(" ");
  return ids
    .map(id => document.getElementById(id))
    .filter(el => el?.id.endsWith("-error"))
    .map(el => el?.textContent ?? "")
    .join(" ");
}

async function fill(
  user: ReturnType<typeof userEvent.setup>,
  values: { current?: string; next?: string; again?: string }
): Promise<void> {
  await screen.findByLabelText(CURRENT);
  if (values.current)
    await user.type(screen.getByLabelText(CURRENT), values.current);
  if (values.next) await user.type(screen.getByLabelText(NEW), values.next);
  if (values.again) await user.type(screen.getByLabelText(AGAIN), values.again);
}

async function submit(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "Change password" }));
}

describe("the Password section", () => {
  describe("names each rule the new password breaks", () => {
    it.each([
      ["too short", "short", "Password must be at least 8 characters"],
      ["too long", "a".repeat(129), "Password must be at most 128 characters"],
      [
        "past the hasher's byte limit",
        // 20 characters of four bytes each: 80 bytes, past bcrypt's 72.
        "😀".repeat(20),
        "Password exceeds the 72-byte limit of the password digester.",
      ],
    ])("%s", async (_, password, message) => {
      const user = userEvent.setup();
      render(<AccountPasswordSection />);
      await fill(user, {
        current: "old-password",
        next: password,
        again: password,
      });
      await submit(user);

      expect(messageOf(NEW)).toContain(message);
      expect(state.sent).toEqual([]);
    });

    it("a commonly used one", async () => {
      const user = userEvent.setup();
      render(<AccountPasswordSection />);
      await vi.dynamicImportSettled();
      await fill(user, {
        current: "old-password",
        next: "password1234",
        again: "password1234",
      });
      await submit(user);

      expect(messageOf(NEW)).toBe("This password is too common.");
      expect(state.sent).toEqual([]);
    });

    it("by the site's own minimum, said beside the field", async () => {
      setPasswordRule({ minLength: 12, maxBytes: 72 });
      const user = userEvent.setup();
      render(<AccountPasswordSection />);
      await fill(user, {
        current: "old-password",
        next: "eleven-char",
        again: "eleven-char",
      });
      await submit(user);

      expect(messageOf(NEW)).toBe("Password must be at least 12 characters");
      expect(screen.getByText(/At least 12 characters/)).toBeInTheDocument();
    });
  });

  it("names a second new password that differs, on that field", async () => {
    const user = userEvent.setup();
    render(<AccountPasswordSection />);
    await fill(user, {
      current: "old-password",
      next: "a-new-long-passphrase",
      again: "a-new-long-passphrasf",
    });
    await submit(user);

    expect(messageOf(AGAIN)).toBe("The two new passwords don't match.");
    expect(messageOf(NEW)).toBe("");
    expect(state.sent).toEqual([]);
  });

  it("says nothing about a field before it is left or the form is sent", async () => {
    const user = userEvent.setup();
    render(<AccountPasswordSection />);
    await fill(user, { next: "short" });

    expect(messageOf(NEW)).toBe("");
    await user.tab();
    expect(messageOf(NEW)).toBe("Password must be at least 8 characters");
  });

  it("shows a wrong current password on that field only, and signs no one out", async () => {
    state.refusal = {
      status: 400,
      code: "PASSWORD_CHANGE_FAILED",
      message: "Invalid email or password.",
    };
    const user = userEvent.setup();
    render(<AccountPasswordSection />);
    await fill(user, {
      current: "not-my-password",
      next: "a-new-long-passphrase",
      again: "a-new-long-passphrase",
    });
    await submit(user);

    await waitFor(() =>
      expect(messageOf(CURRENT)).toBe("That isn't your current password.")
    );
    expect(messageOf(NEW)).toBe("");
    expect(messageOf(AGAIN)).toBe("");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(state.signedOut).toEqual([]);
    expect(state.sessionViewsEnded).toBe(0);

    // Typing the current password again clears what the server said.
    await user.type(screen.getByLabelText(CURRENT), "x");
    expect(messageOf(CURRENT)).toBe("");
  });

  it("shows a rule only the server could check on the new password", async () => {
    state.refusal = {
      status: 400,
      code: "PASSWORD_CHANGE_FAILED",
      message: "Validation failed.",
    };
    const user = userEvent.setup();
    render(<AccountPasswordSection />);
    await fill(user, {
      current: "old-password",
      next: "a-new-long-passphrase",
      again: "a-new-long-passphrase",
    });
    await submit(user);

    await waitFor(() =>
      expect(messageOf(NEW)).toBe(
        "The site's password rules refused this password. Choose another."
      )
    );
    expect(messageOf(CURRENT)).toBe("");
    expect(state.signedOut).toEqual([]);
  });

  it("shows any other failure above the form, with the server's reason", async () => {
    state.refusal = {
      status: 429,
      code: "RATE_LIMITED",
      message: "Too many requests. Try again later.",
    };
    const user = userEvent.setup();
    render(<AccountPasswordSection />);
    await fill(user, {
      current: "old-password",
      next: "a-new-long-passphrase",
      again: "a-new-long-passphrase",
    });
    await submit(user);

    expect(
      await screen.findByText(
        "Your password could not be changed. Too many requests. Try again later."
      )
    ).toBeInTheDocument();
    expect(messageOf(CURRENT)).toBe("");
    expect(state.signedOut).toEqual([]);
  });

  it("sends the change with the CSRF token, then signs out with the reason", async () => {
    const user = userEvent.setup();
    render(<AccountPasswordSection />);
    await fill(user, {
      current: "old-password",
      next: "a-new-long-passphrase",
      again: "a-new-long-passphrase",
    });
    await submit(user);

    await waitFor(() => expect(state.signedOut).toHaveLength(1));
    expect(state.sent).toEqual([
      {
        path: "/auth/change-password",
        body: {
          currentPassword: "old-password",
          newPassword: "a-new-long-passphrase",
        },
        headers: { "x-csrf-token": "csrf-token" },
      },
    ]);
    expect(state.signedOut[0]?.message).toBe(
      "Your password was changed, and every session was signed out. Sign in with your new password."
    );
  });

  it("tells an account with no password that it has none, with no form", async () => {
    state.hasPassword = false;
    render(<AccountPasswordSection />);

    expect(
      await screen.findByText(
        "This account has no password set, so there is none to change here. If you sign in with single sign-on, you don't need one."
      )
    ).toBeInTheDocument();
    expect(screen.queryByLabelText(CURRENT)).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Change password" })
    ).not.toBeInTheDocument();
  });
});

describe("the Password section, around a send", () => {
  async function fillValid(user: ReturnType<typeof userEvent.setup>) {
    await fill(user, {
      current: "old-password",
      next: "a-new-long-passphrase",
      again: "a-new-long-passphrase",
    });
  }

  it("says the password changed in place of the form, even while signing out cannot finish", async () => {
    const user = userEvent.setup();
    render(<AccountPasswordSection />);
    await fillValid(user);
    await submit(user);

    const status = await screen.findByRole("status");
    expect(status).toHaveTextContent(
      "Your password was changed, and every session was signed out."
    );
    expect(screen.getByRole("link", { name: "Go to sign in" })).toHaveAttribute(
      "href",
      "/admin/login"
    );
    expect(screen.queryByLabelText(CURRENT)).not.toBeInTheDocument();
    expect(state.sent).toHaveLength(1);
    // The session this browser held is forgotten here whatever the sign-out
    // does, so the sign-in page does not send the person back in.
    expect(state.sessionViewsEnded).toBe(1);
  });

  it("sends one change however often it is pressed while sending, and keeps the focus", async () => {
    let answer!: () => void;
    state.hold = new Promise(resolve => (answer = resolve));
    const user = userEvent.setup();
    render(<AccountPasswordSection />);
    await fillValid(user);
    const button = screen.getByRole("button", { name: "Change password" });
    await user.click(button);
    const sending = await screen.findByRole("button", { name: "Changing…" });
    expect(sending).toHaveFocus();
    expect(sending).toHaveAttribute("aria-disabled", "true");
    await user.click(sending);
    await user.keyboard("{Enter}");
    answer();

    await screen.findByRole("status");
    expect(state.sent).toHaveLength(1);
  });

  it("sends no token header when the page could get no token", async () => {
    state.csrf = "";
    const user = userEvent.setup();
    render(<AccountPasswordSection />);
    await fillValid(user);
    await submit(user);

    await waitFor(() => expect(state.sent).toHaveLength(1));
    expect(state.sent[0].headers).toBeUndefined();
  });

  it("moves focus to the first field that is wrong when the form is refused", async () => {
    const user = userEvent.setup();
    render(<AccountPasswordSection />);
    await fill(user, { current: "old-password", next: "short" });
    await submit(user);

    expect(screen.getByLabelText(NEW)).toHaveFocus();
  });

  it("moves focus to the current password when the server refuses it", async () => {
    state.refusal = {
      status: 400,
      code: "PASSWORD_CHANGE_FAILED",
      message: "Invalid email or password.",
    };
    const user = userEvent.setup();
    render(<AccountPasswordSection />);
    await fillValid(user);
    await submit(user);

    await waitFor(() => expect(screen.getByLabelText(CURRENT)).toHaveFocus());
  });
});

describe("the account page's held places", () => {
  it("hold the Password section", async () => {
    const { ACCOUNT_HELD_SECTIONS } = await import("./account-held-sections");
    expect(ACCOUNT_HELD_SECTIONS.password).toBe(AccountPasswordSection);
  });
});
