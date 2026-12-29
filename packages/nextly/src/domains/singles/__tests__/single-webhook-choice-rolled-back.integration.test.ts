/**
 * A Single's choice to record webhook events or not, saved inside a transaction
 * that then rolls back, never happened: writes to the Single record events as
 * they did before. The control is the same save committed, which takes effect.
 */
import { afterEach, expect, it } from "vitest";

import { dispatchSingles } from "../../../dispatcher/handlers/single-dispatcher";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { isWebhookRecordingEnabled } from "../../webhooks/recording-policy";
import type { SingleRegistryService } from "../services/single-registry-service";

const SLUG = "wcr_home";

let current: TestNextly | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

describeEachDialect("a Single's webhook choice", dialect => {
  it("stays as stored when the transaction holding its write rolls back", async () => {
    const t = (current = await createTestNextly({
      dialect: dialect as TestDialect,
    }));
    await dispatchSingles(
      "createSingle",
      {},
      { slug: SLUG, label: SLUG, fields: [{ name: "title", type: "text" }] }
    );
    const registry = t.getService(
      "singleRegistryService"
    ) as SingleRegistryService;
    const stopRecording = () =>
      registry.updateSingle(
        SLUG,
        { webhooks: { record: false } },
        { source: "ui" }
      );
    expect(isWebhookRecordingEnabled("single", SLUG)).toBe(true);

    await expect(
      t.adapter.transaction(async () => {
        await stopRecording();
        throw new Error("rolled back on purpose");
      })
    ).rejects.toThrow("rolled back on purpose");
    expect(
      isWebhookRecordingEnabled("single", SLUG),
      "after the rollback"
    ).toBe(true);

    await stopRecording();
    expect(isWebhookRecordingEnabled("single", SLUG), "once committed").toBe(
      false
    );
  });
});
