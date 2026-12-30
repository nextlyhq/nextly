/**
 * A visitor's submission is judged and stored by the names the submissions collection declares, on
 * every dialect. An answer, a status, a date, an address or a form sent under a second spelling of
 * a field the body names already is refused, naming that key, and stores nothing; so is another
 * spelling of the entry's own id. A field sent under one other spelling is that field: its answers
 * are checked against the form, and its status is the plugin's to decide.
 *
 * Each refused row stands beside the same submission without the second key, which is stored, so a
 * create that refused every visitor fails too.
 *
 * A long answer keeps the lines it was typed in, and its length is counted with each line break as
 * one character, as a browser counts it.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { createDynamicHandlers } from "nextly/runtime";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { formBuilder } from "../plugin";

type Doc = Record<string, unknown>;

const SUBMISSIONS = "collections/form-submissions/entries";
const FIELDS = [
  { type: "email", name: "email", label: "Email", required: true },
  {
    type: "text",
    name: "note",
    label: "Note",
    validation: { maxLength: 10 },
  },
];

describe.each(getConfiguredTestDialects())(
  "a submission is its declared fields (%s)",
  dialect => {
    let t: TestNextly;
    let form: string;
    let other: string;
    let lines: string;

    const makeForm = async (slug: string, fields: Doc[]): Promise<string> => {
      const made = await t.nextly.create({
        collection: "forms",
        data: { name: slug, slug, status: "published", fields },
      } as never);
      return String((made as unknown as { item: Doc }).item.id);
    };

    beforeAll(async () => {
      t = await createTestNextly({
        dialect,
        seedPublic: true,
        plugins: [
          formBuilder({
            spamProtection: { honeypot: false, recaptcha: { enabled: false } },
          }).plugin,
        ],
      });
      form = await makeForm("contact", FIELDS);
      lines = await makeForm("lines", [
        { type: "text", name: "note", label: "Note" },
        {
          type: "textarea",
          name: "address",
          label: "Address",
          validation: { maxLength: 17 },
        },
      ]);
      other = await makeForm("other", [
        { type: "text", name: "must", label: "Must", required: true },
      ]);
    }, 300_000);
    afterAll(async () => {
      await t?.destroy();
    });

    const stored = async (): Promise<Doc[]> =>
      (
        (await t.nextly.find({
          collection: "form-submissions",
          limit: 100,
          overrideAccess: true,
        } as never)) as unknown as { items: Doc[] }
      ).items;
    const submit = async (body: Doc) => {
      const handlers = createDynamicHandlers({
        config: { rateLimit: { enabled: false } },
      } as never);
      const response = await handlers.POST(
        new Request(`http://localhost/api/${SUBMISSIONS}`, {
          method: "POST",
          headers: {
            origin: "http://localhost",
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
        }),
        { params: Promise.resolve({ params: SUBMISSIONS.split("/") }) } as never
      );
      const answer = (await response.json()) as {
        item?: Doc;
        error?: { data?: { errors?: { path: string; code: string }[] } };
      };
      return {
        status: response.status,
        id: answer.item?.id,
        keys: (answer.error?.data?.errors ?? []).map(
          issue => `${issue.path}:${issue.code}`
        ),
      };
    };
    const answers = () => ({ email: "a@example.com", note: "short" });

    it.each([
      [
        "Data",
        "data",
        (): unknown => ({
          email: "a@example.com",
          note: "far too long a note",
        }),
      ],
      ["Status", "status", (): unknown => "archived"],
      [
        "submitted_at",
        "submittedAt",
        (): unknown => "2099-01-01T00:00:00.000Z",
      ],
      ["ip_address", "ipAddress", (): unknown => "203.0.113.9"],
      ["Form", "form", (): unknown => other],
      ["Id", undefined, (): unknown => "chosen"],
    ] as const)(
      "refuses %s beside the name the collection declares",
      async (key, declared, value) => {
        const plain: Doc = { form, data: answers() };
        if (declared === "status") plain.status = "new";
        if (declared === "submittedAt") {
          plain.submittedAt = "2026-01-01T00:00:00.000Z";
        }
        if (declared === "ipAddress") plain.ipAddress = "203.0.113.1";
        expect((await submit(plain)).status).toBe(201);
        const before = (await stored()).length;
        expect(await submit({ ...plain, [key]: value() })).toEqual({
          status: 400,
          id: undefined,
          keys: [`${key}:UNKNOWN_FIELD`],
        });
        expect(await stored()).toHaveLength(before);
      }
    );

    it("keeps the line breaks of a long answer, and makes a short one one line", async () => {
      const typed = " 12  High <b\r\n>St</b>\r\n\r\nLeeds\r\n";
      const sent = { note: typed, address: typed };
      const made = await submit({ form: lines, data: sent });
      expect(made.status, made.keys.join()).toBe(201);
      const row = (await stored()).find(each => each.id === made.id);
      expect(row?.data).toEqual({
        note: "12 High St Leeds",
        address: "12 High St\n\nLeeds",
      });
      const longer = { address: `${typed.trim()}!` };
      expect((await submit({ form: lines, data: longer })).status).toBe(400);
    });

    it.each(["data", "_data", "Data"])(
      "checks the answers sent as %s against the form",
      async key => {
        const good = await submit({ form, [key]: answers() });
        expect(good.status, good.keys.join()).toBe(201);
        const row = (await stored()).find(each => each.id === good.id);
        expect(row?.data).toMatchObject(answers());
        const long = await submit({
          form,
          [key]: { email: "a@example.com", note: "far too long a note" },
        });
        const without = await submit({ form, [key]: { note: "short" } });
        expect([long.status, without.status]).toEqual([400, 400]);
      }
    );

    it.each(["status", "_status", "Status"])(
      "decides the status itself, whatever is sent as %s",
      async key => {
        const made = await submit({ form, data: answers(), [key]: "archived" });
        expect(made.status, made.keys.join()).toBe(201);
        const row = (await stored()).find(each => each.id === made.id);
        expect(row?.status).toBe("new");
      }
    );
  }
);
