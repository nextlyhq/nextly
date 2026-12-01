/**
 * Changing one's own password from Account settings.
 *
 * A person signed in in two browsers changes their password in the first. A
 * wrong current password is named on that field and changes nothing. The
 * right one, with a new password typed twice, is told every session was signed
 * out and is taken to sign in; the new password then signs in and the old one
 * no longer does, and the second browser's session is refused.
 *
 * The suite's server signs a visitor with no session in as the dev user
 * (`admin.devAutoLogin`), so the sign-in form never shows here: signing in is
 * checked through the auth route, as the admin's form sends it. The account is
 * this test's own, made for it, since its password and sessions are what the
 * test changes.
 *
 * @module tests/account-change-password.spec
 */
import { expect, request, type APIRequestContext } from "@playwright/test";

import {
  createSignedInUser,
  OWN_PASSWORD,
  signInAgain,
  superAdminRoleId,
  uniqueTag,
} from "./support/accounts";
import { gotoAdmin } from "./support/admin";
import { keepSessionFresh, STORAGE_STATE } from "./support/session.mjs";
import { test } from "./support/test";

const NEW_PASSWORD = "A-new-long-passphrase-3";

/** A request context with no session, as a browser before it signs in. */
async function signedOutClient(baseURL: string): Promise<APIRequestContext> {
  return request.newContext({
    baseURL,
    storageState: { cookies: [], origins: [] },
  });
}

/** The status the auth route answers a sign-in with `password`. */
async function signInStatus(
  baseURL: string,
  email: string,
  password: string
): Promise<number> {
  const api = await signedOutClient(baseURL);
  try {
    const { token } = (await (
      await api.get("/admin/api/auth/csrf")
    ).json()) as { token: string };
    const login = await api.post("/admin/api/auth/login", {
      headers: { Origin: baseURL },
      data: { email, password, csrfToken: token },
    });
    return login.status();
  } finally {
    await api.dispose();
  }
}

test.describe("changing your own password", () => {
  test("refuses a wrong current password, then signs every session out after a change", async ({
    browser,
    baseURL,
  }) => {
    if (!baseURL) throw new Error("[e2e] No baseURL configured.");
    await keepSessionFresh(baseURL);
    const admin = await request.newContext({
      baseURL,
      storageState: STORAGE_STATE,
    });
    const email = `password-${uniqueTag()}@nextly.local`;
    let first;
    try {
      ({ storageState: first } = await createSignedInUser(admin, baseURL, {
        email,
        name: "Password Changer",
        roleIds: [await superAdminRoleId(admin)],
      }));
    } finally {
      await admin.dispose();
    }
    const second = await signInAgain(baseURL, email);

    const firstBrowser = await browser.newContext({ storageState: first });
    const secondBrowser = await browser.newContext({ storageState: second });
    try {
      const page = await firstBrowser.newPage();
      await page.setViewportSize({ width: 1440, height: 900 });
      await gotoAdmin(page, "/account");
      const section = page.getByRole("region", { name: "Password" });
      const current = section.getByLabel("Current password", { exact: true });
      const next = section.getByLabel("New password", { exact: true });
      const again = section.getByLabel("New password again", { exact: true });
      const change = section.getByRole("button", { name: "Change password" });

      // A wrong current password: named on that field, and nothing changes.
      await current.fill("not-my-password");
      await next.fill(NEW_PASSWORD);
      await again.fill(NEW_PASSWORD);
      await change.click();
      await expect(
        section.getByText("That isn't your current password.")
      ).toBeVisible();
      await expect(page).toHaveURL(/\/admin\/account$/);
      expect(await signInStatus(baseURL, email, OWN_PASSWORD)).toBe(200);

      // The right one: told every session was signed out, taken to sign in.
      await current.fill(OWN_PASSWORD);
      const answered = page.waitForResponse(
        response =>
          new URL(response.url()).pathname ===
            "/admin/api/auth/change-password" &&
          response.request().method() === "PATCH"
      );
      await change.click();
      expect((await answered).status()).toBe(200);
      // Said in the section, then in the sign-out's own message, which
      // outlives the page: whichever is still drawn.
      await expect(
        page
          .getByText(
            "Your password was changed, and every session was signed out. Sign in with your new password."
          )
          .first()
      ).toBeVisible();
      await page.waitForURL(/\/admin\/login/);

      // The new password signs in; the old one no longer does.
      expect(await signInStatus(baseURL, email, NEW_PASSWORD)).toBe(200);
      expect(await signInStatus(baseURL, email, OWN_PASSWORD)).toBe(401);

      // The second browser's session ended with the rest. A route that needs
      // a session: the session route itself would sign it in again as the
      // dev user under dev auto-login. Each server process may hold an
      // account's session standing for up to five seconds
      // (`SESSION_STANDING_TTL_MS`), and the change can clear only the copy
      // it reaches, so the old session is refused within that bound rather
      // than at once. Asked again until then, and never past it by much.
      await expect
        .poll(
          async () =>
            (
              await secondBrowser.request.get("/admin/api/dashboard/layout")
            ).status(),
          { timeout: 10_000, intervals: [500, 1_000] }
        )
        .toBe(401);
    } finally {
      await firstBrowser.close();
      await secondBrowser.close();
    }
  });
});
