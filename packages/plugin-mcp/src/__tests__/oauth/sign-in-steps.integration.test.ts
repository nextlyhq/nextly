/**
 * The two steps of sign-in that keep and check a request, called directly and
 * with no route, on every configured dialect: a request kept in core's
 * one-time secrets is its own person's, once, for 10 minutes; and an app is
 * let through only where it may return, and never as the site itself.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import type { PluginContext } from "@nextlyhq/plugin-sdk";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ClientDocumentFetcher } from "../../oauth/document-fetch";
import type { AuthorizeRequest } from "../../oauth/sign-in/authorize-request";
import { checkClient } from "../../oauth/sign-in/client-check";
import {
  keepRequest,
  readRequest,
  spendRequest,
} from "../../oauth/sign-in/request-handle";
import { buildMcpPlugin } from "../../plugin";

import { EVERY_PART, LISTED } from "./every-part";

const MINUTE = 60_000;
const ISSUER = "https://cms.example.com";
const CLIENT_ID = "https://chat.example.net/oauth/client.json";
const REDIRECT = "https://chat.example.net/callback";

const asking: AuthorizeRequest = {
  clientId: CLIENT_ID,
  redirectUri: REDIRECT,
  state: "state-1",
  asked: { ok: true, codeChallenge: "c".repeat(43), level: "draft" },
};

describe.each(getConfiguredTestDialects())("the steps (%s)", dialect => {
  let handle: TestNextly | undefined;

  afterEach(async () => {
    vi.useRealTimers();
    await handle?.destroy();
    handle = undefined;
  });

  /** An install with the endpoint on; the plugin's own context. */
  async function boot(): Promise<PluginContext> {
    let captured: PluginContext | undefined;
    const plugin = buildMcpPlugin({ enabled: true }, EVERY_PART);
    handle = await createTestNextly({
      dialect,
      pluginConsent: LISTED,
      plugins: [{ ...plugin, init: ctx => void (captured = ctx) }],
    });
    if (captured === undefined) throw new Error("the plugin did not start");
    return captured;
  }

  describe("a kept request", () => {
    it.each([
      ["whole", asking],
      ["with no state", { ...asking, state: null }],
      [
        "with the app's own mistake",
        { ...asking, asked: { ok: false, error: "invalid_scope" } },
      ],
    ] as [string, AuthorizeRequest][])(
      "comes back as it was, %s",
      async (_what, request) => {
        const { security } = await boot();
        const token = await keepRequest(security, request, "person-1");
        const held = await readRequest(security, token, "person-1");
        expect(held.request).toEqual(request);
      }
    );

    it("is nobody else's, and is spent once", async () => {
      const { security } = await boot();
      const token = await keepRequest(security, asking, "person-1");
      const read = (handle: string, person: string) =>
        readRequest(security, handle, person);
      const expired = { code: "MCP_SIGN_IN_EXPIRED" };
      await expect(read(token, "person-2")).rejects.toMatchObject(expired);
      await expect(read("not-a-handle", "person-1")).rejects.toMatchObject(
        expired
      );
      // Neither look used it up.
      expect((await read(token, "person-1")).request).toEqual(asking);

      const spent = await Promise.all([
        spendRequest(security, token),
        spendRequest(security, token),
      ]);
      expect(spent.sort()).toEqual([false, true]);
      // Only its own person is told that it was answered.
      await expect(read(token, "person-1")).rejects.toMatchObject({
        code: "MCP_SIGN_IN_USED",
      });
      await expect(read(token, "person-2")).rejects.toMatchObject(expired);
      const [secret] = token.split(".");
      await expect(read(`${secret}.`, "person-1")).rejects.toMatchObject(
        expired
      );
    });

    it("lasts 10 minutes", async () => {
      const { security } = await boot();
      const start = Date.now();
      const token = await keepRequest(security, asking, "person-1");
      vi.useFakeTimers({ toFake: ["Date"], now: start + 9 * MINUTE });
      expect((await readRequest(security, token, "person-1")).request).toEqual(
        asking
      );
      vi.setSystemTime(start + 11 * MINUTE);
      await expect(
        readRequest(security, token, "person-1")
      ).rejects.toMatchObject({ code: "MCP_SIGN_IN_EXPIRED" });
      expect(await spendRequest(security, token)).toBe(false);
    });
  });

  describe("an app checked", () => {
    /** Check the app returning to `redirectUri`, its document listing `listed`. */
    function check(
      ctx: PluginContext,
      redirectUri: string,
      listed: string[] = [redirectUri],
      clientId = CLIENT_ID
    ) {
      const fetchDocument: ClientDocumentFetcher = async () => ({
        outcome: "answered",
        status: 200,
        contentType: "application/json",
        cacheControl: null,
        body: JSON.stringify({
          client_id: clientId,
          client_name: "Chat Helper",
          redirect_uris: listed,
        }),
      });
      return checkClient(
        ctx,
        {
          fetchDocument,
          siteHosts: new Set(["cms.example.com", "media.example.org"]),
          issuer: ISSUER,
        },
        { ...asking, clientId, redirectUri },
        "person-1"
      );
    }

    it("gives what consent shows, for an address on its own list", async () => {
      expect(await check(await boot(), REDIRECT)).toMatchObject({
        app: {
          name: "Chat Helper",
          detailsHash: expect.stringMatching(/^[0-9a-f]{64}$/),
        },
        facts: {
          clientId: CLIENT_ID,
          publishedOnSiteDomain: false,
          returnsToSiteDomain: false,
        },
      });
    });

    it.each([
      ["an address off its list", `${REDIRECT}/`, [REDIRECT]],
      ["a page of this site", `${ISSUER}/go`, undefined],
      [
        "the host the site's media is on",
        "https://media.example.org/cb",
        undefined,
      ],
    ])("is refused %s", async (_what, uri, listed) => {
      await expect(check(await boot(), uri, listed)).rejects.toMatchObject({
        code: "MCP_SIGN_IN_RETURN_REFUSED",
      });
    });

    it("on another name of the site's domain is said to be", async () => {
      const checked = await check(
        await boot(),
        "https://uploads.example.com/cb",
        undefined,
        "https://uploads.example.com/app.json"
      );
      expect(checked.facts).toMatchObject({
        publishedOnSiteDomain: true,
        returnsToSiteDomain: true,
      });
    });
  });
});
