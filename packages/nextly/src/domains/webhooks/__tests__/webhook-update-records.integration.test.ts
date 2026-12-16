/**
 * A webhook update decides for itself whether it records anything: one that
 * moves no field never reaches the recorder at all. The recorder has a rule
 * of its own that drops an update naming no field; this holds the update's
 * own guard to its word, so neither stands in for the other unseen.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import type { WebhookEndpointService } from "../services/webhook-endpoint-service";

/** Every call the endpoint service makes to the recorder, passed through. */
const recorder = vi.hoisted(() => ({ calls: [] as unknown[][] }));

vi.mock("../webhook-activity", async importOriginal => {
  const actual = await importOriginal<typeof import("../webhook-activity")>();
  return {
    ...actual,
    recordWebhookChange: async (
      ...args: Parameters<typeof actual.recordWebhookChange>
    ) => {
      recorder.calls.push(args);
      return actual.recordWebhookChange(...args);
    },
  };
});

let current: TestNextly | undefined;
afterEach(async () => {
  await current?.destroy();
  current = undefined;
  recorder.calls = [];
});

async function endpoints(
  dialect: TestDialect
): Promise<WebhookEndpointService> {
  current = await createTestNextly(dialect === "sqlite" ? {} : { dialect });
  return current.getService(
    "webhookEndpointService"
  ) as unknown as WebhookEndpointService;
}

const INPUT = {
  name: "Orders",
  url: "https://93.184.216.34/hooks",
  eventTypes: ["entry.updated"],
};
const PERSON = { type: "user" as const, id: "person-1" };

describe.each(getConfiguredTestDialects())(
  "a webhook update and its record (%s)",
  dialect => {
    it("does not reach the recorder for an update that moves nothing", async () => {
      const service = await endpoints(dialect);
      const { endpoint } = await service.createEndpoint(
        INPUT as never,
        null,
        PERSON
      );
      recorder.calls = [];
      // Every field resent as it stands, as an edit form sends it.
      await service.updateEndpoint(
        endpoint.id,
        { ...INPUT, enabled: true } as never,
        PERSON
      );
      expect(recorder.calls).toEqual([]);

      // The control: an update that moves a field reaches it, once.
      await service.updateEndpoint(
        endpoint.id,
        { name: "Orders renamed" } as never,
        PERSON
      );
      expect(recorder.calls).toHaveLength(1);
      expect(recorder.calls[0]?.[1]).toMatchObject({
        action: "update",
        changedFields: ["name"],
      });
    });
  }
);
