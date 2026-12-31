/**
 * An API key made for an agent at the endpoint, on every configured dialect:
 * while the site's AI access is Read only it reads and changes nothing, as the
 * setting says of agents, and above that it is held to its own permissions. A
 * key that isn't an agent's is served alike at every level.
 */
import {
  getConfiguredTestDialects,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { afterEach, describe, expect, it } from "vitest";

import {
  bearer,
  bootReview,
  callTool,
  dataOf,
  draft,
  keyGranting,
  ownerOf,
  refusalOf,
  trustedPart,
  trustedSeen,
} from "./helpers";
import { sessionOf, siteOpens } from "./oauth/sign-in-install";

let current: TestNextly | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

describe.each(getConfiguredTestDialects())(
  "an agent's key at the endpoint (%s)",
  dialect => {
    it("changes nothing at Read only, whatever it holds, and submits once the site allows drafts", async () => {
      const { handle, handlers } = await bootReview(dialect);
      current = handle;
      const owner = await sessionOf(await ownerOf(handle), "owner@example.com");
      const site = { handlers, owner };
      const holding = ["read-posts", "update-posts"];
      const agents = bearer(
        (await keyGranting(handle, "agent", holding, { forAgent: true })).key
      );
      const plain = bearer((await keyGranting(handle, "plain", holding)).key);

      /** Submit a new post as a key, and say where it stands after. */
      const submit = async (key: Record<string, string>) => {
        const document = await draft(handle, "posts");
        const body = await callTool(handlers, key, "submit_for_review", {
          document,
          parts: ["en"],
          seen: await trustedSeen(handle, document, ["en"]),
          comment: "Ready for legal",
        });
        const stage = (await trustedPart(handle, document, "en"))?.stage;
        return { body, stage };
      };

      await siteOpens(site, "off", "read-only");
      const refused = await submit(agents);
      expect(refusalOf(refused.body).code).toBe("AI_ACCESS_LEVEL_EXCEEDED");
      expect(refused.stage).toBe("writing");
      // It still reads what its permissions let it.
      expect(
        dataOf(
          await callTool(handlers, agents, "get_workflow", {
            collection: "posts",
          })
        )
      ).toMatchObject({ workflow: { slug: "editorial" } });
      // The control: a key that isn't an agent's does what it holds.
      const other = await submit(plain);
      expect(dataOf(other.body)).toMatchObject({ step: "send" });
      expect(other.stage).toBe("legal");

      await siteOpens(site, "read-only", "drafts");
      const allowed = await submit(agents);
      expect(dataOf(allowed.body)).toMatchObject({ step: "send" });
      expect(allowed.stage).toBe("legal");
    });
  }
);
