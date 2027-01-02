/**
 * A phone sign-in from start to finish in a browser: the command line, with
 * no session of its own, starts one and gets a short code and a link; the
 * person, signed in to the admin, opens the link, continues with the code it
 * filled in, sees what is asking with the same code to compare, and approves;
 * the command line's next poll then receives its sign-in, once.
 *
 * The command line is a request context holding no cookie, as the real one
 * holds none; the person is the signed-in page the suite gives every test.
 *
 * @module tests/cli-sign-in-phone.spec
 */
import { expect } from "@playwright/test";

import { gotoAdmin, ADMIN } from "./support/admin";
import { test } from "./support/test";

/** What the site answers a phone sign-in's start with. */
interface StartedPhoneSignIn {
  userCode: string;
  pollToken: string;
  pageWithCode: string;
}

test("a phone sign-in approved on the page signs the command line in, once", async ({
  page,
  playwright,
}, testInfo) => {
  const baseURL = testInfo.project.use.baseURL;
  if (baseURL === undefined) throw new Error("[e2e] No baseURL configured.");
  const commandLine = await playwright.request.newContext({
    baseURL,
    storageState: { cookies: [], origins: [] },
  });
  try {
    const started = await commandLine.post(`${ADMIN}/api/cli-sign-in/phone`, {
      data: { machine: "e2e-machine", system: "E2E OS 1" },
    });
    expect(started.status()).toBe(201);
    const { userCode, pollToken, pageWithCode } =
      (await started.json()) as StartedPhoneSignIn;
    const poll = () =>
      commandLine.post(`${ADMIN}/api/cli-sign-in/phone/token`, {
        data: { pollToken },
      });
    expect(await (await poll()).json()).toEqual({ status: "pending" });

    // The link the terminal printed, opened by the signed-in person.
    await gotoAdmin(page, pageWithCode.slice(ADMIN.length));
    await expect(page.getByLabel("Code", { exact: true })).toHaveValue(
      userCode
    );
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(
      page.getByText(/a command line on another device is asking/i)
    ).toBeVisible();
    await expect(page.getByText(userCode, { exact: true })).toBeVisible();
    await expect(page.getByText("e2e-machine")).toBeVisible();
    await expect(page.getByText("E2E OS 1")).toBeVisible();
    // Approve takes a press once the page has been in front for a moment and
    // the mouse has moved on it, so it is pressed until it does.
    const signedIn = page.getByText("Command line signed in");
    await expect(async () => {
      if (!(await signedIn.isVisible())) {
        await page.getByText("e2e-machine").hover({ timeout: 1_000 });
        await page.getByText("E2E OS 1").hover({ timeout: 1_000 });
        await page
          .getByRole("button", { name: "Approve" })
          .click({ timeout: 1_000 });
      }
      await expect(signedIn).toBeVisible({ timeout: 1_000 });
    }).toPass({ timeout: 15_000 });

    // The command line's next poll receives the sign-in; the one after, none.
    const finished = (await (await poll()).json()) as {
      status?: string;
      accessToken?: unknown;
      refreshToken?: unknown;
    };
    expect(finished.status).toBe("signed-in");
    expect(typeof finished.accessToken).toBe("string");
    expect(typeof finished.refreshToken).toBe("string");
    expect((await poll()).status()).toBe(403);
  } finally {
    await commandLine.dispose();
  }
});
