/**
 * A delivery's recorded reply, found through `GET /webhooks/:id/deliveries` and read through
 * `GET /webhooks/:id/deliveries/:deliveryId` with an API key that may only read webhooks, on
 * every configured dialect: a receiver that echoes the request's headers back hands the
 * endpoint's stored header values to the delivery log, and the log keeps them out, as every read
 * of the endpoint does.
 *
 * What separates a correct log from a plausible broken one: a reply recorded as it came back, so
 * the read-only key reads a header value no read of the endpoint shows. The receiver here is
 * sent the value and echoes it (asserted), so the reply did hold it.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, describe, expect, it, vi } from "vitest";

import { userWhoMay } from "../../../__tests__/fixtures/permission-holders";
import { defineCollection, text } from "../../../config";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { createDynamicHandlers } from "../../../routeHandler";
import { _resetEnvCache } from "../../../shared/lib/env";
import type { DeliverTransport } from "../deliver";
import { runWebhookDrain, type WebhookDrainDatabase } from "../drain-runner";
import {
  WebhookEndpointRegistry,
  type WebhookEndpointReader,
} from "../endpoint-registry";
import { resetWebhookActivation } from "../recording-activation";
import { WebhookEndpointService } from "../services/webhook-endpoint-service";
import { REDACTED_HEADER_VALUE } from "../types";

const POSTS = defineCollection({
  slug: "dlh_posts",
  access: { read: () => true, create: () => true },
  fields: [text({ name: "title" })],
});

/** A public address, so the endpoint is accepted without name resolution. */
const RECEIVER = "https://93.184.216.34/echo";

/** A receiver's credential, sent as a stored header. */
const CREDENTIAL = "Bearer receiver-credential-0123456789";

/** A person, as a service call made on their behalf names them. */
const PERSON = { type: "user" as const, id: "person-1" };

let current: TestNextly | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
  // The recording gate is process-global: an endpoint made here must not keep it open for the
  // files after this one.
  resetWebhookActivation();
  vi.unstubAllEnvs();
  _resetEnvCache();
}, 60_000);

describe.each(getConfiguredTestDialects())(
  "a delivery's recorded reply, read with a read-only key (%s)",
  (dialect: TestDialect) => {
    /** A production site, which sends its deliveries. */
    async function site(): Promise<TestNextly> {
      vi.stubEnv("NEXTLY_ENV", "production");
      current = await createTestNextly(
        dialect === "sqlite"
          ? { collections: [POSTS] }
          : { dialect, collections: [POSTS] }
      );
      return current;
    }

    /** A role-based API key holding `read-webhooks` and nothing else. */
    async function readOnlyKey(t: TestNextly): Promise<string> {
      const userId = await userWhoMay(t, "hook-reader", "read", ["webhooks"]);
      const [role] = await t.adapter.select<{ roleId: string }>("user_roles", {
        columns: ["roleId"],
        where: { and: [{ column: "userId", op: "=", value: userId }] },
      });
      if (role === undefined) throw new Error("the reader holds no role");
      const apiKeys = t.getService("apiKeyService") as unknown as {
        createApiKey: (
          userId: string,
          input: {
            name: string;
            tokenType: string;
            roleId: string;
            expiresIn: string;
          }
        ) => Promise<{ key: string }>;
      };
      const { key } = await apiKeys.createApiKey(userId, {
        name: "hook reader",
        tokenType: "role-based",
        roleId: role.roleId,
        expiresIn: "unlimited",
      });
      return key;
    }

    /** One REST GET to `/api/<path>` with `key`, as status and JSON body. */
    async function get(
      key: string,
      path: string[]
    ): Promise<{ status: number; json: Record<string, unknown> }> {
      const res = await createDynamicHandlers().GET(
        new Request(`http://localhost/api/${path.join("/")}`, {
          headers: { authorization: `Bearer ${key}` },
        }),
        { params: Promise.resolve({ params: path }) }
      );
      return {
        status: res.status,
        json: (await res.json()) as Record<string, unknown>,
      };
    }

    it("keeps the endpoint's stored header values out of the reply it lists", async () => {
      const t = await site();
      const endpoints = t.getService(
        "webhookEndpointService"
      ) as unknown as WebhookEndpointService;
      const { endpoint } = await endpoints.createEndpoint(
        {
          name: "Echo",
          url: RECEIVER,
          eventTypes: ["entry.created"],
          headers: { Authorization: CREDENTIAL },
        },
        null,
        PERSON
      );
      // In the second after the webhook was made: MySQL keeps whole seconds and rounds, and
      // fan-out sends no event from before the webhook was stored.
      await new Promise(resolve =>
        setTimeout(resolve, 1000 - (Date.now() % 1000) + 10)
      );
      await t.nextly.create({
        collection: "dlh_posts",
        data: { title: "Hello" },
      });

      const sent: Record<string, string>[] = [];
      // A receiver that answers with the request's headers, as a request bin does.
      const transport: DeliverTransport = async (_url, options) => {
        sent.push(options.headers);
        return new Response(JSON.stringify({ headers: options.headers }), {
          status: 200,
        });
      };
      await runWebhookDrain(
        t.adapter as unknown as WebhookDrainDatabase,
        new WebhookEndpointRegistry(
          t.adapter as unknown as WebhookEndpointReader
        ),
        { transport }
      );
      // The receiver was sent the value, so its reply held it.
      expect(sent.map(headers => headers.Authorization)).toEqual([CREDENTIAL]);

      const key = await readOnlyKey(t);
      const listed = await get(key, ["webhooks", endpoint.id, "deliveries"]);
      expect(listed.status).toBe(200);
      const items = listed.json.items as { id: string; status: string }[];
      expect(items.map(item => item.status)).toEqual(["delivered"]);
      expect(JSON.stringify(listed.json)).not.toContain("receiver-credential");

      // The delivery's own read carries the reply it recorded.
      const delivery = await get(key, [
        "webhooks",
        endpoint.id,
        "deliveries",
        items[0]?.id ?? "",
      ]);
      expect(delivery.status).toBe(200);
      expect(JSON.stringify(delivery.json)).toContain(REDACTED_HEADER_VALUE);
      expect(JSON.stringify(delivery.json)).not.toContain(
        "receiver-credential"
      );

      // The endpoint's own read hides the value the same way.
      const read = await get(key, ["webhooks", endpoint.id]);
      expect(read.status).toBe(200);
      expect(JSON.stringify(read.json)).not.toContain("receiver-credential");
    });

    // Fetch strips a value's leading and trailing spaces and tabs before it is sent, so the
    // receiver echoes the trimmed value, not the one stored.
    it("keeps a value stored with a trailing space out of the reply, echoed as fetch sent it", async () => {
      const t = await site();
      const endpoints = t.getService(
        "webhookEndpointService"
      ) as unknown as WebhookEndpointService;
      const { endpoint } = await endpoints.createEndpoint(
        {
          name: "Echo trimmed",
          url: RECEIVER,
          eventTypes: ["entry.created"],
          headers: { Authorization: `${CREDENTIAL} ` },
        },
        null,
        PERSON
      );
      await new Promise(resolve =>
        setTimeout(resolve, 1000 - (Date.now() % 1000) + 10)
      );
      await t.nextly.create({
        collection: "dlh_posts",
        data: { title: "Hello" },
      });

      // The headers as fetch puts them on the wire, echoed back.
      const transport: DeliverTransport = async (_url, options) =>
        new Response(
          JSON.stringify({
            headers: Object.fromEntries(new Headers(options.headers)),
          }),
          { status: 200 }
        );
      await runWebhookDrain(
        t.adapter as unknown as WebhookDrainDatabase,
        new WebhookEndpointRegistry(
          t.adapter as unknown as WebhookEndpointReader
        ),
        { transport }
      );

      const key = await readOnlyKey(t);
      const listed = await get(key, ["webhooks", endpoint.id, "deliveries"]);
      const items = listed.json.items as { id: string; status: string }[];
      expect(items.map(item => item.status)).toEqual(["delivered"]);
      const delivery = await get(key, [
        "webhooks",
        endpoint.id,
        "deliveries",
        items[0]?.id ?? "",
      ]);
      expect(delivery.status).toBe(200);
      expect(JSON.stringify(delivery.json)).not.toContain(
        "receiver-credential"
      );
    });
  }
);
