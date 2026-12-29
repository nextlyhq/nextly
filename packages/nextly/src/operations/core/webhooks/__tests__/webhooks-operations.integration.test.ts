/**
 * `nextly webhooks list|get|test|redeliver` through the run path, against a real database and a
 * receiving server this test starts on a local port:
 *
 * - `webhooks test` sends one signed sample event that the server receives, and its dry run sends
 *   nothing;
 * - `webhooks redeliver` sends a past delivery again, with the same `webhook-id` and body, and
 *   its dry run sends nothing;
 * - `webhooks list` and `get` show the webhook and its deliveries, never a secret;
 * - a person who may only read webhooks is refused `test` before anything is sent.
 *
 * The site runs as production, where webhooks go out as addressed. The delivery engine's own
 * transport refuses loopback addresses, so the operations are built with a transport that
 * carries each request, as signed, to the test's server; everything else (the signing, the
 * delivery rows, the drain) is the site's own.
 *
 * What separates a correct path from a plausible broken one: a dry run that sends anyway (the
 * server records a request), a test that only reports success (no request arrives), a redelivery
 * that makes a new delivery rather than sending the same one again (a different `webhook-id`),
 * and a read that hands over a secret.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { afterEach, describe, expect, it, vi } from "vitest";

import { userWhoMay } from "../../../../__tests__/fixtures/permission-holders";
import { adapterOf } from "../../../../cli/__tests__/helpers/local-people";
import type { GateAnswer } from "../../../../cli/local-owner/setup-only";
import { defineCollection, text } from "../../../../config";
import type { DeliverTransport } from "../../../../domains/webhooks/deliver";
import {
  runWebhookDrain,
  type WebhookDrainDatabase,
} from "../../../../domains/webhooks/drain-runner";
import {
  WebhookEndpointRegistry,
  type WebhookEndpointReader,
} from "../../../../domains/webhooks/endpoint-registry";
import type { WebhookEndpointService } from "../../../../domains/webhooks/services/webhook-endpoint-service";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../../plugins/test-nextly";
import { NO_ROWS } from "../../../__tests__/run-fixtures";
import { assembleOperationList, type OperationList } from "../../../list";
import { LOCAL_AND_DEPLOY_APPROVALS } from "../../../run/approval";
import { localCaller } from "../../../run/local-door";
import { LOCAL_SITE } from "../../../run/local-site";
import type { OperationRunOutcome, RunCaller } from "../../../run/request";
import { webhooksOperations } from "..";

const POSTS = defineCollection({
  slug: "wops_posts",
  access: { read: () => true, create: () => true },
  fields: [text({ name: "title" })],
});

const CONFIG = { collections: [POSTS] };

/** A public address: the transport carries its requests to the test's server. */
const ADDRESS = "https://93.184.216.34/hooks";

/** Who made the webhook, as the screen records a person. */
const MADE_BY = { type: "user" as const, id: "person-1" };

/** One request the server received. */
interface Received {
  readonly path: string;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  readonly body: string;
}

let t: TestNextly | undefined;
let server: Server | undefined;
let seq = 0;

afterEach(async () => {
  await t?.destroy();
  t = undefined;
  await new Promise<void>(resolve => {
    if (server === undefined) resolve();
    else server.close(() => resolve());
  });
  server = undefined;
  vi.unstubAllEnvs();
});

/** A server on a free local port that answers 200 and keeps every request it receives. */
async function receiver(): Promise<{
  received: Received[];
  transport: DeliverTransport;
}> {
  const received: Received[] = [];
  const started = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      received.push({
        path: request.url ?? "",
        headers: request.headers,
        body: Buffer.concat(chunks).toString("utf8"),
      });
      response.writeHead(200, { "content-type": "text/plain" });
      response.end("ok");
    });
  });
  await new Promise<void>(resolve =>
    started.listen(0, "127.0.0.1", () => resolve())
  );
  server = started;
  const { port } = started.address() as AddressInfo;
  // The request as the site signed it, to the same path on the test's server.
  const transport: DeliverTransport = (url, options) =>
    fetch(`http://127.0.0.1:${port}${new URL(url).pathname}`, {
      method: options.method,
      headers: options.headers,
      body: options.body,
      signal: AbortSignal.timeout(options.timeoutMs),
    });
  return { received, transport };
}

function gateOf(id: string): GateAnswer {
  return {
    kind: "person",
    person: {
      kind: "person",
      userId: id,
      email: `${id}@example.test`,
      name: id,
      role: "",
      chosen: false,
    },
  };
}

/**
 * A production site with one webhook for new entries, Wen, who may update webhooks, and Rae, who
 * may only read them.
 */
async function install(dialect: TestDialect) {
  // Read once, at the site's first ask: before the boot, as a deploy sets it.
  vi.stubEnv("NEXTLY_ENV", "production");
  t = await createTestNextly({ dialect, collections: [POSTS] });
  const n = t;
  seq += 1;
  const wen = await userWhoMay(n, `wen-${seq}`, "update", ["webhooks"]);
  const rae = await userWhoMay(n, `rae-${seq}`, "read", ["webhooks"]);
  const service = n.getService(
    "webhookEndpointService"
  ) as unknown as WebhookEndpointService;
  const { endpoint } = await service.createEndpoint(
    { name: "Orders", url: ADDRESS, eventTypes: ["entry.created"] },
    null,
    MADE_BY
  );
  const network = await receiver();
  const list = await assembleOperationList({
    core: [...webhooksOperations({ transport: network.transport })],
  });
  const adapter = adapterOf(n);
  return {
    n,
    list,
    webhookId: endpoint.id,
    network,
    wen: localCaller(adapter, gateOf(wen), CONFIG),
    rae: localCaller(adapter, gateOf(rae), CONFIG),
  };
}

type Site = Awaited<ReturnType<typeof install>>;

function run(
  list: OperationList,
  operation: string,
  input: unknown,
  caller: RunCaller,
  dryRun = false
): Promise<OperationRunOutcome> {
  return list.run(
    { operation, input, door: "local", caller, ...(dryRun ? { dryRun } : {}) },
    {
      activity: NO_ROWS,
      approval: LOCAL_AND_DEPLOY_APPROVALS,
      site: LOCAL_SITE,
    }
  );
}

/**
 * An entry created, and the site's drain run with the test's transport: the webhook's first
 * delivery of it. Made in the second after the webhook was: MySQL keeps whole seconds and rounds
 * up, so an event in the webhook's own second is not sent to it.
 */
async function firstDelivery(site: Site): Promise<void> {
  await new Promise(resolve =>
    setTimeout(resolve, 1000 - (Date.now() % 1000) + 10)
  );
  await site.n.nextly.create({
    collection: "wops_posts",
    data: { title: "Hello" },
  });
  await runWebhookDrain(
    site.n.adapter as unknown as WebhookDrainDatabase,
    new WebhookEndpointRegistry(
      site.n.adapter as unknown as WebhookEndpointReader
    ),
    { transport: site.network.transport }
  );
}

describe.each(getConfiguredTestDialects())(
  "webhooks operations (%s)",
  dialect => {
    it("sends one signed sample event that the receiving server gets; a dry run sends nothing", async () => {
      const site = await install(dialect);

      const planned = await run(
        site.list,
        "webhooks.test",
        { id: site.webhookId },
        site.wen,
        true
      );
      expect(planned).toMatchObject({ status: "planned", exitCode: 0 });
      expect(planned.plan?.effects.outside).toBe(true);
      expect(site.network.received).toEqual([]);

      const tested = await run(
        site.list,
        "webhooks.test",
        { id: site.webhookId },
        site.wen
      );
      expect(tested).toMatchObject({
        status: "done",
        exitCode: 0,
        result: { delivered: true, statusCode: 200 },
      });
      expect(site.network.received).toHaveLength(1);
      const [ping] = site.network.received;
      expect(ping?.path).toBe("/hooks");
      expect(JSON.parse(ping?.body ?? "{}")).toMatchObject({
        type: "webhook.ping",
        webhookId: site.webhookId,
      });
      expect(ping?.headers["webhook-signature"]).toEqual(expect.any(String));

      // Rae may read webhooks but not update them: refused before anything is sent.
      const refused = await run(
        site.list,
        "webhooks.test",
        { id: site.webhookId },
        site.rae
      );
      expect(refused).toMatchObject({ status: "refused", exitCode: 2 });
      expect(site.network.received).toHaveLength(1);
    });

    it("sends a past delivery again, the same delivery, and its dry run sends nothing", async () => {
      const site = await install(dialect);
      await firstDelivery(site);
      expect(site.network.received).toHaveLength(1);
      const [first] = site.network.received;

      const got = await run(
        site.list,
        "webhooks.get",
        { id: site.webhookId },
        site.rae
      );
      const result = got.result as {
        deliveries: { id: string; status: string }[];
        totalDeliveries: number;
      };
      expect(result.totalDeliveries).toBe(1);
      expect(result.deliveries).toMatchObject([{ status: "delivered" }]);
      const deliveryId = result.deliveries[0]?.id ?? "";

      const input = { webhookId: site.webhookId, deliveryId };
      const planned = await run(
        site.list,
        "webhooks.redeliver",
        input,
        site.wen,
        true
      );
      expect(planned).toMatchObject({ status: "planned", exitCode: 0 });
      expect(site.network.received).toHaveLength(1);

      const sent = await run(site.list, "webhooks.redeliver", input, site.wen);
      expect(sent).toMatchObject({
        status: "done",
        exitCode: 0,
        result: { id: deliveryId, status: "delivered", lastStatusCode: 200 },
      });
      expect(site.network.received).toHaveLength(2);
      const [, again] = site.network.received;
      // The same delivery: its webhook-id and its body, so a receiver that handled it can tell.
      expect(again?.headers["webhook-id"]).toBe(first?.headers["webhook-id"]);
      expect(again?.body).toBe(first?.body);
    });

    it("lists the webhook, and never hands over a secret", async () => {
      const site = await install(dialect);
      const listed = await run(site.list, "webhooks.list", {}, site.rae);
      expect(listed).toMatchObject({
        status: "done",
        result: {
          items: [
            {
              id: site.webhookId,
              name: "Orders",
              enabled: true,
              eventTypes: ["entry.created"],
            },
          ],
        },
      });
      const item = (listed.result as { items: Record<string, unknown>[] })
        .items[0];
      expect(Object.keys(item ?? {}).sort()).toEqual([
        "createdAt",
        "enabled",
        "eventTypes",
        "failing",
        "id",
        "name",
        "switchedOff",
        "updatedAt",
        "urlPrefix",
      ]);
    });
  }
);
