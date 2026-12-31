/**
 * The Forms plugin's data in archives, through the calls core makes
 * (`archiveTestKit`), on every dialect.
 *
 * - What leaves: a form travels without the people its notification rules
 *   email; its submissions travel only when people are asked for; the
 *   records of what became of each notification never leave in an export,
 *   and a backup carries all of it. A secrets scan of each archive finds
 *   exactly what that archive may hold, so it is seen to find what it is
 *   looking for.
 * - What is made again: a person's response key is a digest made with the
 *   site's own digest key. After an import from another site, the person
 *   who answered there cannot answer again here; after a restore of the
 *   site's own backup, the keys it brought are left as they are.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { randomUUID } from "node:crypto";

import { definePlugin, type PluginContext } from "@nextlyhq/plugin-sdk";
import {
  archiveTestKit,
  createTestNextly,
  findSeededSecrets,
  getConfiguredTestDialects,
  type ArchivePart,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { afterEach, describe, expect, it } from "vitest";

import { SUBMISSION_SENDS_SLUG } from "../../collections/sends";
import { ALREADY_RESPONDED } from "../../handlers/one-response";
import { asPluginSubmission } from "../../handlers/prepare-submission";
import { submitForm } from "../../handlers/submit-form";
import { formBuilder } from "../../plugin";

const FORMS = "@nextlyhq/plugin-form-builder";
const SUBMISSIONS = "form-submissions";

const FIELDS = [
  { type: "text", name: "name", label: "Name" },
  { type: "email", name: "email", label: "Email", required: true },
];

let current: TestNextly | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

/** A plugin that hands its context over, to write as a plugin does. */
function contextProbe() {
  let captured: PluginContext | undefined;
  const plugin = definePlugin({
    name: "@test/fb-archive",
    version: "1.0.0",
    nextly: ">=0.0.0",
    init: context => {
      captured = context;
    },
  });
  return {
    plugin,
    get: (): PluginContext => {
      if (!captured) throw new Error("the probe plugin did not start");
      return captured;
    },
  };
}

/**
 * A site with the Forms plugin and one published form taking one response
 * per email, whose one notification rule emails `team` (switched off, so
 * nothing is sent while the test runs).
 */
async function boot(dialect: TestDialect, team = "team@example.com") {
  const fb = formBuilder({
    spamProtection: { honeypot: true, recaptcha: { enabled: false } },
  });
  const probe = contextProbe();
  current = await createTestNextly({
    dialect,
    plugins: [fb.plugin, probe.plugin],
    seedPublic: true,
  });
  const form = await current.nextly.create({
    collection: "forms",
    data: {
      name: "Meetup",
      slug: "meetup",
      status: "published",
      fields: FIELDS,
      settings: {
        honeypotEnabled: true,
        oneResponse: "email",
        oneResponseField: "email",
      },
      notifications: [
        {
          id: "n1",
          name: "Team",
          enabled: false,
          recipientType: "static",
          to: team,
          cc: [],
          bcc: [],
          templateSlug: "form-notification",
        },
      ],
    },
  });
  const submit = (email: string) =>
    submitForm(
      { formSlug: "meetup", data: { name: "A person", email } },
      { pluginContext: probe.get(), pluginConfig: fb.config }
    );
  return {
    t: current,
    ctx: probe.get(),
    submit,
    formId: String(form.item.id),
  };
}

/** Each stored submission's response key, by its email answer. */
async function keysByEmail(t: TestNextly): Promise<Record<string, unknown>> {
  const { items } = await t.nextly.find({ collection: SUBMISSIONS, limit: 50 });
  return Object.fromEntries(
    (items as Array<{ data: { email: string }; responseKey: unknown }>).map(
      row => [row.data.email, row.responseKey]
    )
  );
}

/** Write a submission's key as the plugin writes the keys it makes. */
async function writeKey(
  ctx: PluginContext,
  t: TestNextly,
  email: string,
  key: string
): Promise<void> {
  const { items } = await t.nextly.find({ collection: SUBMISSIONS, limit: 50 });
  const row = (items as Array<{ id: string; data: { email: string } }>).find(
    each => each.data.email === email
  );
  if (row === undefined) throw new Error(`no submission from ${email}`);
  await ctx.services.collections.updateEntry(
    SUBMISSIONS,
    row.id,
    asPluginSubmission(
      { responseKey: key, _overwrite: true },
      { keepAsEvidence: false, setKey: key }
    ),
    { as: "system" }
  );
}

/** The parts as a scan reads them. */
function scanned(parts: readonly ArchivePart[]) {
  return parts.map(part => ({
    where: part.where,
    content: JSON.stringify(part.rows),
  }));
}

/** The labels of the seeds a scan of `parts` finds, sorted. */
function found(
  parts: readonly ArchivePart[],
  seeds: ReadonlyArray<{ label: string; value: string }>
): string[] {
  return [
    ...new Set(findSeededSecrets(scanned(parts), seeds).map(s => s.label)),
  ].sort();
}

describe.each(getConfiguredTestDialects())(
  "the Forms plugin's archive hook (%s)",
  dialect => {
    it("keeps the people a form emails and its submissions out of an export unless people are asked for, and its delivery records out of every export", async () => {
      const team = `team-${randomUUID()}@example.com`;
      const visitor = `ada-${randomUUID()}@example.com`;
      const sendKey = `send-${randomUUID()}`;
      const { t, submit, formId } = await boot(dialect, team);
      expect((await submit(visitor)).success).toBe(true);
      const { items } = await t.nextly.find({
        collection: SUBMISSIONS,
        limit: 1,
      });
      // What became of a notification, as the plugin records it.
      await t.nextly.create({
        collection: SUBMISSION_SENDS_SLUG,
        data: {
          submission: String((items[0] as { id: string }).id),
          queuedId: "queued-1",
          sendKey,
          form: formId,
          state: "sent",
        },
      });
      const seeds = [
        { label: "team", value: team },
        { label: "visitor", value: visitor },
        { label: "sendKey", value: sendKey },
      ];
      const kit = archiveTestKit(t);

      const plain = await kit.export({
        kind: "export",
        includePersonal: false,
      });
      // Every field of every collection the plugin keeps is labelled.
      expect(plain.warnings).toEqual([]);
      expect(found(plain.parts, seeds)).toEqual([]);
      // The form itself travels, without its notification rules.
      const formsPart = plain.parts.find(part => part.name === "forms");
      // An entry's fields are under `values`, as the archive writes an entry.
      const forms = (formsPart?.rows ?? []).map(
        row => row.values as Record<string, unknown>
      );
      expect(forms.map(values => values.slug)).toEqual(["meetup"]);
      expect(forms[0]).not.toHaveProperty("notifications");

      const people = await kit.export({
        kind: "export",
        includePersonal: true,
      });
      expect(people.warnings).toEqual([]);
      expect(found(people.parts, seeds)).toEqual(["team", "visitor"]);

      // The control: a backup carries all of it, delivery records included.
      const backup = await kit.export({ kind: "backup" });
      expect(found(backup.parts, seeds)).toEqual([
        "sendKey",
        "team",
        "visitor",
      ]);
    });

    it("after an import from another site, a person who answered there cannot answer again here", async () => {
      // --- The source: Ada answers, and her key is made with its digest key.
      const source = await boot(dialect);
      expect((await source.submit("ada@example.com")).success).toBe(true);
      const sourceKey = (await keysByEmail(source.t))["ada@example.com"];
      expect(typeof sourceKey).toBe("string");
      await source.t.destroy();
      current = undefined;

      // --- The target, holding her submission as an import writes it: with
      // the key the source made, which no key made here can meet.
      const target = await boot(dialect);
      expect((await target.submit("ada@example.com")).success).toBe(true);
      await writeKey(
        target.ctx,
        target.t,
        "ada@example.com",
        String(sourceKey)
      );
      expect((await keysByEmail(target.t))["ada@example.com"]).toBe(sourceKey);

      expect(
        await archiveTestKit(target.t).rebuild({
          runId: "run-under-test",
          kind: "import",
        })
      ).toEqual({ rebuilt: [FORMS], failed: [] });
      // She is told she has answered, since her key is this site's now.
      const again = await target.submit("ada@example.com");
      expect(again.success).toBe(false);
      expect(JSON.stringify(again)).toContain(ALREADY_RESPONDED);
      expect((await keysByEmail(target.t))["ada@example.com"]).not.toBe(
        sourceKey
      );
      // Someone who never answered still can.
      expect((await target.submit("grace@example.com")).success).toBe(true);
    });

    it("leaves the keys a restore of the site's own backup brought as they are", async () => {
      const { t, ctx, submit } = await boot(dialect);
      expect((await submit("ada@example.com")).success).toBe(true);
      const made = (await keysByEmail(t))["ada@example.com"];
      // A key the backup held, which this site would not make for her now.
      const restored = "f".repeat(64);
      await writeKey(ctx, t, "ada@example.com", restored);
      const kit = archiveTestKit(t);

      await kit.rebuild({ runId: "restore-under-test", kind: "restore" });
      expect((await keysByEmail(t))["ada@example.com"]).toBe(restored);
      // The control: the same rebuild after an import makes her key again.
      await kit.rebuild({ runId: "import-under-test", kind: "import" });
      expect((await keysByEmail(t))["ada@example.com"]).toBe(made);
    });
  }
);
