/**
 * A form's conditional fields on a page builder page: shown, hidden and
 * required as the visitor answers, by the server's own condition rules, and
 * every field shown and none required in the browser without a script.
 *
 * Each form is described by the plugin's provider, drawn as the Form block
 * draws a description (the plugin may not import the block, so `drawForm`
 * draws the same markup), and run with the module the plugin's route serves
 * in a browser window of its own (jsdom's), as a page loads it. A send is
 * then posted to the provider as the page posts it, and judged by the
 * server's own checks, in this test's Node: the server's modules refuse to
 * load in a browser.
 */
import { runInNewContext } from "node:vm";

import { stripHtmlTags } from "nextly";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../handlers/submit-form", () => ({ submitForm: vi.fn() }));

import { fieldsHiddenByCondition } from "../utils/condition-visibility";
import { CONDITION_RULES } from "../utils/evaluate-conditions";

import {
  type Page,
  adopted,
  browser,
  choose,
  described,
  drawForm,
  forDelivery,
  forgetPage,
  formOf,
  page,
  postOf,
  pickFile,
  runModule,
  servedModule,
  serverData,
  serverJudges,
  settled,
  type,
  uploads,
  when,
  windowOf,
} from "./condition-script.test-page";

afterEach(forgetPage);

/** How an order is had: picked up, or delivered to five shipping fields. */
const ORDER = formOf([
  {
    type: "radio",
    name: "method",
    label: "How you get it",
    required: true,
    defaultValue: "pickup",
    options: [
      { value: "pickup", label: "Pick up" },
      { value: "delivery", label: "Delivery" },
    ],
  },
  { type: "text", name: "name", label: "Your name", required: true },
  {
    type: "text",
    name: "street",
    label: "Street",
    required: true,
    conditionalLogic: forDelivery,
  },
  {
    type: "text",
    name: "city",
    label: "City",
    required: true,
    conditionalLogic: forDelivery,
  },
  {
    type: "text",
    name: "postcode",
    label: "Postcode",
    required: true,
    validation: { pattern: "^\\d{5}$" },
    conditionalLogic: forDelivery,
  },
  {
    type: "phone",
    name: "phone",
    label: "Phone for the driver",
    conditionalLogic: forDelivery,
  },
  {
    type: "select",
    name: "days",
    label: "Delivery days",
    required: true,
    allowMultiple: true,
    options: [
      { value: "mon", label: "Monday" },
      { value: "tue", label: "Tuesday" },
    ],
    conditionalLogic: forDelivery,
  },
]);

const SHIPPING = ["street", "city", "postcode", "phone", "days"];

describe("the shipping fields, as the visitor answers", () => {
  it("are hidden while pickup is chosen and shown once delivery is", async () => {
    const order = await page(ORDER);
    expect(order.hidden()).toEqual(new Set(SHIPPING));
    order.choice("method", "delivery").click();
    expect(order.hidden()).toEqual(new Set());
    order.choice("method", "pickup").click();
    expect(order.hidden()).toEqual(new Set(SHIPPING));
  });

  it("are asked for only while they show, a hidden one never holding the send", async () => {
    const order = await page(ORDER);
    type(order.control("name"), "Ada");
    // Pickup: the empty shipping fields hold nothing.
    expect(order.form.checkValidity()).toBe(true);

    order.choice("method", "delivery").click();
    expect(order.form.checkValidity()).toBe(false);
    expect(order.control("street").validity.customError).toBe(true);
    expect(order.control("street").validationMessage).not.toBe("");
    type(order.control("street"), "1 Long Road");
    type(order.control("city"), "Leeds");
    type(order.control("postcode"), "12345");
    // The checkbox group still has nothing ticked.
    expect(order.form.checkValidity()).toBe(false);
    order.choice("days", "tue").click();
    expect(order.form.checkValidity()).toBe(true);
    // Not required: an empty phone never holds it.
    expect(order.control("phone").validity.valid).toBe(true);
  });

  it("need at least one box of a required group ticked while it shows, with the group's own words", async () => {
    const order = await page(ORDER);
    const first = order.choice("days", "mon");
    expect(first.validity.valid).toBe(true);
    order.choice("method", "delivery").click();
    expect(first.validationMessage).toBe("Please select at least one option");
    order.choice("days", "tue").click();
    expect(first.validity.valid).toBe(true);
    order.choice("days", "tue").click();
    expect(first.validity.valid).toBe(false);
    order.choice("method", "pickup").click();
    expect(first.validity.valid).toBe(true);
  });

  it("star a required field only while it shows, unread by a screen reader but for the word required", async () => {
    const order = await page(ORDER);
    expect(order.starred("street")).toBe(false);
    expect(order.starred("days")).toBe(false);
    order.choice("method", "delivery").click();
    expect(order.starred("street")).toBe(true);
    expect(order.starred("days")).toBe(true);
    // Not required, so no star while it shows either.
    expect(order.starred("phone")).toBe(false);
    expect(adopted).toContain(
      ':has(> [id="f-2-error"]) > label::after{content:" *";content:" *" / " (required)"}'
    );
    // A group's star follows its legend.
    expect(adopted).toContain(
      ':has(> [id="f-6-error"]) > legend::after{content:" *";content:" *" / " (required)"}'
    );
    order.choice("method", "pickup").click();
    expect(order.starred("street")).toBe(false);
  });

  it("set aside a text the browser would refuse while its field is hidden, and put it back", async () => {
    const order = await page(ORDER);
    type(order.control("name"), "Ada");
    order.choice("method", "delivery").click();
    type(order.control("postcode"), "nope");
    expect(order.control("postcode").validity.patternMismatch).toBe(true);
    order.choice("method", "pickup").click();
    // Hidden, it can't hold the send: a browser can't show a hidden refusal.
    expect(order.form.checkValidity()).toBe(true);
    order.choice("method", "delivery").click();
    expect(order.control("postcode").value).toBe("nope");
  });

  it("change nothing the page drew", async () => {
    const order = await page(ORDER);
    order.choice("method", "delivery").click();
    order.choice("method", "pickup").click();
    expect(windowOf().document.body.innerHTML).toBe(order.drawn);
  });

  it("are judged on a form drawn after the module ran", async () => {
    const { fields } = await described(ORDER);
    const document = browser("");
    await runModule();
    document.body.innerHTML = drawForm(fields);
    await settled();
    expect(adopted).toContain(
      ':has(> [id="f-2-error"]){display:none!important}'
    );
  });
});

/** A form with one required field of `field`'s kind shown for delivery. */
const oneOf = (field: object) =>
  formOf([
    {
      type: "radio",
      name: "method",
      label: "How you get it",
      defaultValue: "pickup",
      options: [
        { value: "pickup", label: "Pick up" },
        { value: "delivery", label: "Delivery" },
      ],
    },
    {
      name: "answer",
      label: "Answer",
      required: true,
      conditionalLogic: forDelivery,
      ...field,
    },
  ]);

/** Each kind of control, and how a visitor answers it. */
const KINDS: [string, object, (on: Page) => void | Promise<void>][] = [
  ["text", { type: "text" }, on => type(on.control("answer"), "Yes")],
  ["email", { type: "email" }, on => type(on.control("answer"), "a@b.co")],
  ["number", { type: "number" }, on => type(on.control("answer"), "3")],
  ["date", { type: "date" }, on => type(on.control("answer"), "2026-12-24")],
  ["textarea", { type: "textarea" }, on => type(on.control("answer"), "Notes")],
  [
    "dropdown",
    { type: "select", options: [{ value: "a", label: "A" }] },
    on => choose(on.control("answer") as unknown as HTMLSelectElement, "a"),
  ],
  [
    "radio list",
    {
      type: "radio",
      options: [
        { value: "a", label: "A" },
        { value: "b", label: "B" },
      ],
    },
    on => on.choice("answer", "b").click(),
  ],
  [
    "radio list with Other, its box typed in",
    {
      type: "radio",
      otherChoice: {},
      options: [{ value: "a", label: "A" }],
    },
    on =>
      type(
        windowOf().document.querySelector('input[name="answer:other"]')!,
        "Mine"
      ),
  ],
  ["lone checkbox", { type: "checkbox" }, on => on.control("answer").click()],
  [
    "consent",
    { type: "consent", agreementText: "I agree." },
    on => on.control("answer").click(),
  ],
  [
    "checkbox group",
    {
      type: "select",
      allowMultiple: true,
      options: [
        { value: "a", label: "A" },
        { value: "b", label: "B" },
      ],
    },
    on => on.choice("answer", "b").click(),
  ],
  [
    "file, its upload listed",
    { type: "file" },
    async on => {
      // As the uploads' part leaves a picked file (`sync`): listed after
      // the input, its id posted under the field's name once uploaded, and
      // the input itself named nothing while any file is listed.
      const input = on.control("answer");
      input.insertAdjacentHTML(
        "afterend",
        '<ul class="nx-forms-files"><li>cv.pdf<input type="hidden" name="answer" value="file-1"></li></ul>'
      );
      input.removeAttribute("name");
      await settled();
    },
  ],
];

describe("every kind of conditional control", () => {
  it.each(KINDS)(
    "asks for a required %s only while it shows",
    async (_, field, answer) => {
      const on = await page(oneOf(field));
      expect(on.hidden()).toEqual(new Set(["answer"]));
      expect(on.form.checkValidity()).toBe(true);
      on.choice("method", "delivery").click();
      expect(on.hidden()).toEqual(new Set());
      expect(on.starred("answer")).toBe(true);
      expect(on.form.checkValidity()).toBe(false);
      await answer(on);
      expect(on.form.checkValidity()).toBe(true);
      on.choice("method", "pickup").click();
      expect(on.hidden()).toEqual(new Set(["answer"]));
      expect(on.starred("answer")).toBe(false);
      expect(on.form.checkValidity()).toBe(true);
    }
  );

  it.each(KINDS)(
    "is drawn as a %s with no requirement of the browser's own",
    async (_, field) => {
      const { fields } = await described(oneOf(field));
      const answer = fields.find(each => each.name === "answer")!;
      expect(answer).not.toHaveProperty("required");
      expect(answer.provider?.["forms-required"]).toBeDefined();
      const document = browser(drawForm(fields));
      // No script: nothing is hidden, and nothing holds the send.
      expect(document.querySelectorAll("[required]")).toHaveLength(0);
      expect(document.querySelector("form")!.checkValidity()).toBe(true);
    }
  );
});

describe("with no script on the page", () => {
  it("draws every field, none of them required in the browser, and the server judges which apply", async () => {
    const { fields, script } = await described(ORDER);
    // The form asks for the module that shows and hides them.
    expect(script).toBeTruthy();
    for (const name of SHIPPING) {
      const field = fields.find(each => each.name === name)!;
      expect(field, name).not.toHaveProperty("required");
    }
    const document = browser(drawForm(fields));
    const form = document.querySelector("form")!;
    // Every field is there to see, the drawn star only on the unconditional ones.
    expect(document.querySelectorAll("[data-forms-condition]")).toHaveLength(5);
    expect(adopted).toEqual([]);
    expect(document.querySelectorAll('[aria-hidden="true"]')).toHaveLength(2);
    type(
      document.querySelector<HTMLInputElement>('input[name="name"]')!,
      "Ada"
    );
    expect(form.checkValidity()).toBe(true);

    // Pickup, the shipping fields left empty: the server takes it.
    expect((await serverJudges(ORDER, form)).refused).toEqual([]);
    // Delivery, the same fields empty: the server refuses each required one.
    document
      .querySelector<HTMLInputElement>('input[value="delivery"]')!
      .click();
    expect((await serverJudges(ORDER, form)).refused).toEqual([
      "city",
      "days",
      "postcode",
      "street",
    ]);
  });

  it("asks for the script on a form whose only need of it is a condition", async () => {
    const plain = formOf([
      { type: "text", name: "company", label: "Company" },
      {
        type: "text",
        name: "role",
        label: "Role",
        conditionalLogic: {
          enabled: true,
          action: "show",
          operator: "AND",
          conditions: [{ field: "company", comparison: "isNotEmpty" }],
        },
      },
    ]);
    expect((await described(plain)).script).toMatchObject({
      module: expect.stringContaining("/page-forms/bot-check.js"),
    });
    // The control: without the condition, no script.
    const none = formOf([{ type: "text", name: "company", label: "Company" }]);
    expect(await described(none)).not.toHaveProperty("script");
  });
});

/** Condition shapes, each with the answers a visitor gives in turn. */
const SHAPES: [string, object[], ((on: Page) => void | Promise<void>)[]][] = [
  [
    "a text of several lines, read with its line breaks",
    [
      { type: "textarea", name: "address", label: "Address" },
      {
        type: "text",
        name: "gate",
        label: "Gate code",
        conditionalLogic: when([
          {
            field: "address",
            comparison: "equals",
            value: "12 High St\n\nLeeds",
          },
        ]),
      },
      {
        type: "text",
        name: "floor",
        label: "Floor",
        conditionalLogic: when([
          {
            field: "address",
            comparison: "contains",
            value: "High St Leeds",
          },
        ]),
      },
    ],
    [
      on => type(on.control("address"), "12  High St\n\nLeeds "),
      on => type(on.control("address"), "12 High <b>St\n\nLeeds"),
      on => type(on.control("address"), "12 High St Leeds"),
    ],
  ],
  [
    "AND, with a number",
    [
      {
        type: "radio",
        name: "method",
        label: "Method",
        options: [
          { value: "pickup", label: "P" },
          { value: "delivery", label: "D" },
        ],
      },
      { type: "number", name: "boxes", label: "Boxes" },
      {
        type: "text",
        name: "dock",
        label: "Loading dock",
        conditionalLogic: when([
          { field: "method", comparison: "equals", value: "delivery" },
          { field: "boxes", comparison: "greaterThan", value: 9 },
        ]),
      },
    ],
    [
      on => on.choice("method", "delivery").click(),
      on => type(on.control("boxes"), "12"),
      on => type(on.control("boxes"), "9"),
      on => type(on.control("boxes"), "10.5"),
      on => on.choice("method", "pickup").click(),
    ],
  ],
  [
    "OR, a lone checkbox and a choice",
    [
      { type: "checkbox", name: "gift", label: "A gift" },
      {
        type: "radio",
        name: "method",
        label: "Method",
        options: [
          { value: "pickup", label: "P" },
          { value: "delivery", label: "D" },
        ],
      },
      {
        type: "textarea",
        name: "note",
        label: "Note",
        conditionalLogic: when(
          [
            { field: "gift", comparison: "equals", value: true },
            { field: "method", comparison: "equals", value: "pickup" },
          ],
          { operator: "OR" }
        ),
      },
    ],
    [
      on => on.control("gift").click(),
      on => on.choice("method", "delivery").click(),
      on => on.control("gift").click(),
      on => on.choice("method", "pickup").click(),
    ],
  ],
  [
    "hide, on typed text and an empty check",
    [
      { type: "text", name: "country", label: "Country" },
      { type: "email", name: "email", label: "Email" },
      {
        type: "text",
        name: "region",
        label: "Region",
        conditionalLogic: when(
          [
            { field: "country", comparison: "contains", value: "land" },
            { field: "email", comparison: "isEmpty" },
          ],
          { action: "hide" }
        ),
      },
    ],
    [
      on => type(on.control("country"), "  Ireland  "),
      on => type(on.control("email"), "a@b.co"),
      on => type(on.control("email"), "   "),
      on => type(on.control("country"), "Spain"),
    ],
  ],
  [
    "a chain, a hidden field's answer deciding nothing",
    [
      {
        type: "radio",
        name: "member",
        label: "Member",
        options: [
          { value: "yes", label: "Y" },
          { value: "no", label: "N" },
        ],
      },
      {
        type: "text",
        name: "number",
        label: "Member number",
        conditionalLogic: when([
          { field: "member", comparison: "equals", value: "yes" },
        ]),
      },
      {
        type: "select",
        name: "tier",
        label: "Tier",
        options: [{ value: "gold", label: "Gold" }],
        conditionalLogic: when([{ field: "number", comparison: "isNotEmpty" }]),
      },
      {
        type: "consent",
        name: "terms",
        label: "Terms",
        agreementText: "I agree.",
        conditionalLogic: when([
          { field: "tier", comparison: "equals", value: "gold" },
        ]),
      },
    ],
    [
      on => on.choice("member", "yes").click(),
      on => type(on.control("number"), "42"),
      on => choose(on.control("tier") as unknown as HTMLSelectElement, "gold"),
      on => on.choice("member", "no").click(),
      on => on.choice("member", "yes").click(),
    ],
  ],
  [
    "checkbox groups and Other, read by contains and equals",
    [
      {
        type: "select",
        name: "extras",
        label: "Extras",
        allowMultiple: true,
        otherChoice: {},
        options: [
          { value: "wrap", label: "Wrap" },
          { value: "card", label: "Card" },
        ],
      },
      {
        type: "text",
        name: "message",
        label: "Card message",
        conditionalLogic: when([
          { field: "extras", comparison: "equals", value: "card" },
        ]),
      },
      {
        type: "text",
        name: "detail",
        label: "Tell us more",
        conditionalLogic: when([
          { field: "extras", comparison: "contains", value: "ribbon" },
        ]),
      },
    ],
    [
      on => on.choice("extras", "card").click(),
      on => on.choice("extras", "__other").click(),
      on =>
        type(
          windowOf().document.querySelector('input[name="extras:other"]')!,
          " Red ribbon "
        ),
      on => on.choice("extras", "card").click(),
    ],
  ],
  [
    "a path into an answer, a consent's agreed",
    [
      {
        type: "consent",
        name: "privacy",
        label: "Privacy",
        agreementText: "I agree to the privacy notice.",
      },
      {
        type: "email",
        name: "newsletter",
        label: "Newsletter address",
        conditionalLogic: when([
          { field: "privacy.agreed", comparison: "equals", value: true },
        ]),
      },
    ],
    [on => on.control("privacy").click(), on => on.control("privacy").click()],
  ],
  [
    "text kept as the server keeps it: no markup, spaces collapsed",
    [
      { type: "text", name: "city", label: "City" },
      {
        type: "text",
        name: "borough",
        label: "Borough",
        conditionalLogic: when([
          { field: "city", comparison: "equals", value: "New York" },
        ]),
      },
    ],
    [
      on => type(on.control("city"), "New  York"),
      on => type(on.control("city"), "Boston"),
      on => type(on.control("city"), " <b>New</b>\tYork "),
      on => type(on.control("city"), "New York <"),
    ],
  ],
  [
    "one way, no loop: b read from a, a from nothing",
    [
      { type: "text", name: "a", label: "A" },
      {
        type: "text",
        name: "b",
        label: "B",
        conditionalLogic: when([{ field: "a", comparison: "isNotEmpty" }], {
          action: "hide",
        }),
      },
    ],
    [on => type(on.control("a"), "x"), on => type(on.control("a"), "")],
  ],
];

describe("a condition the page can't judge alone", () => {
  it("is left to the server where it reads a filled hidden field with a stored fallback", async () => {
    // With nothing to fill it from (no ?ref= here), the server sends the
    // stored "direct", which the page must not be given.
    const row = formOf([
      {
        type: "hidden",
        name: "source",
        label: "Source",
        defaultValue: "direct",
        prefill: { source: "query", param: "ref" },
      },
      {
        type: "text",
        name: "code",
        label: "Code",
        required: true,
        conditionalLogic: when([
          { field: "source", comparison: "equals", value: "direct" },
        ]),
      },
    ]);
    const on = await page(row);
    const server = await serverJudges(row, on.form);
    // Must-be-found: the server shows the field, and asks for it.
    expect(server.hidden).toEqual(new Set());
    expect(server.refused).toEqual(["code"]);
    // The page shows it too, as with no script, and leaves the asking to
    // the server, never holding the send for a field it may have wrong.
    expect(on.hidden()).toEqual(new Set());
    expect(on.form.checkValidity()).toBe(true);
    // The stored value is not put on the page for the script.
    const code = on.fields.find(field => field.name === "code");
    expect(code?.provider?.["forms-answer-types"]).not.toContain("direct");
    expect(
      windowOf().document.querySelector<HTMLInputElement>(
        'input[name="source"]'
      )?.value
    ).toBe("");
  });
});

describe("conditions that read each other in a loop", () => {
  it("are left to the server: both fields show, keep their answers in the send, and the server takes it", async () => {
    // Each hidden while the other is answered, each answered by default:
    // no order settles them, and the server judges a loop from the answers
    // it is sent, so the page can't decide which shows.
    const hiddenWhenAnswered = (other: string) =>
      when([{ field: other, comparison: "isNotEmpty" }], { action: "hide" });
    const row = formOf([
      {
        type: "text",
        name: "a",
        label: "A",
        required: true,
        defaultValue: "x",
        conditionalLogic: hiddenWhenAnswered("b"),
      },
      {
        type: "text",
        name: "b",
        label: "B",
        required: true,
        defaultValue: "x",
        conditionalLogic: hiddenWhenAnswered("a"),
      },
    ]);
    const on = await page(row);
    expect(on.hidden()).toEqual(new Set());
    expect(on.starred("a")).toBe(false);
    expect(on.form.checkValidity()).toBe(true);
    expect(postOf(on.form).answers).toEqual(
      new Map([
        ["a", ["x"]],
        ["b", ["x"]],
      ])
    );
    // The server takes the send: nothing it asks for is missing.
    expect((await serverJudges(row, on.form)).refused).toEqual([]);
  });
});

describe("a condition reading a field the page leaves to the server", () => {
  it("is left to the server too, so the page never hides a field the server asks for", async () => {
    // `source` is the stored form's, which the page never has, so
    // `address` is the server's to judge. `reason` reads `address`:
    // judged on the page, it would read the default the page shows.
    const row = formOf([
      {
        type: "hidden",
        name: "source",
        label: "Source",
        defaultValue: "pickup",
      },
      {
        type: "text",
        name: "address",
        label: "Address",
        defaultValue: "yes",
        conditionalLogic: when([
          { field: "source", comparison: "equals", value: "delivery" },
        ]),
      },
      {
        type: "text",
        name: "reason",
        label: "Why no address?",
        required: true,
        conditionalLogic: when([{ field: "address", comparison: "isEmpty" }]),
      },
    ]);
    const on = await page(row);
    const server = await serverJudges(row, on.form);
    // Must-be-found: the server hides the address and asks for a reason.
    expect(server.hidden).toEqual(new Set(["address"]));
    expect(server.refused).toEqual(["reason"]);
    // The page shows both, as with no script, and holds the send for
    // neither: the server says what it needs.
    expect(on.hidden()).toEqual(new Set());
    expect(on.starred("reason")).toBe(false);
    expect(on.form.checkValidity()).toBe(true);
  });
});

describe("the answers a form starts with", () => {
  it("are its defaults, as the Form block draws them, read by the page as by the server", async () => {
    // Each field below shows only on its neighbour's default.
    const shownWhen = (field: string, comparison: string, value: unknown) =>
      when([{ field, comparison, value }]);
    const row = formOf([
      { type: "checkbox", name: "gift", label: "A gift", defaultValue: true },
      {
        type: "select",
        name: "size",
        label: "Size",
        defaultValue: "m",
        options: [
          { value: "s", label: "S" },
          { value: "m", label: "M" },
        ],
      },
      {
        type: "select",
        name: "colour",
        label: "Colour",
        startEmpty: false,
        options: [
          { value: "red", label: "Red" },
          { value: "blue", label: "Blue" },
        ],
      },
      {
        type: "textarea",
        name: "note",
        label: "Note",
        defaultValue: "Leave it at the door",
      },
      {
        type: "text",
        name: "card",
        label: "Card",
        conditionalLogic: shownWhen("gift", "equals", true),
      },
      {
        type: "text",
        name: "fit",
        label: "Fit",
        conditionalLogic: shownWhen("size", "equals", "m"),
      },
      {
        type: "text",
        name: "shade",
        label: "Shade",
        conditionalLogic: shownWhen("colour", "equals", "red"),
      },
      {
        type: "text",
        name: "door",
        label: "Door code",
        conditionalLogic: shownWhen("note", "contains", "door"),
      },
    ]);
    const on = await page(row);
    // Must-be-found: the server, sent the page's answers, shows all four.
    expect((await serverJudges(row, on.form)).hidden).toEqual(new Set());
    expect(on.hidden()).toEqual(new Set());
  });
});

describe("a long chain of texts set aside while hidden", () => {
  it("is put back, field by field, however long the chain", async () => {
    // Each address shows once the one before it is answered; none is one the
    // browser takes, so each is set aside while hidden.
    const chain = Array.from({ length: 9 }, (_, index) => `address${index}`);
    const row = formOf([
      {
        type: "radio",
        name: "method",
        label: "How you get it",
        defaultValue: "pickup",
        options: [
          { value: "pickup", label: "Pick up" },
          { value: "delivery", label: "Delivery" },
        ],
      },
      ...chain.map((name, index) => ({
        type: "email",
        name,
        label: name,
        conditionalLogic:
          index === 0
            ? forDelivery
            : when([
                { field: chain[index - 1] ?? "", comparison: "isNotEmpty" },
              ]),
      })),
      {
        type: "text",
        name: "last",
        label: "Last",
        conditionalLogic: when([
          { field: chain[chain.length - 1] ?? "", comparison: "isNotEmpty" },
        ]),
      },
    ]);
    const on = await page(row);
    on.choice("method", "delivery").click();
    for (const name of chain) type(on.control(name), "nope");
    expect(on.hidden()).toEqual(new Set());
    on.choice("method", "pickup").click();
    expect(on.hidden()).toEqual(new Set([...chain, "last"]));
    // One judging only: a change with no input event before it.
    const delivery = on.choice("method", "delivery");
    delivery.checked = true;
    delivery.dispatchEvent(new (windowOf().Event)("change", { bubbles: true }));
    expect(on.control(chain[chain.length - 1] ?? "").value).toBe("nope");
    expect(on.hidden()).toEqual(new Set());
    expect(on.hidden()).toEqual((await serverJudges(row, on.form)).hidden);
  });
});

describe("a text set aside while its field was hidden", () => {
  const row = formOf([
    {
      type: "radio",
      name: "method",
      label: "How you get it",
      defaultValue: "pickup",
      options: [
        { value: "pickup", label: "Pick up" },
        { value: "delivery", label: "Delivery" },
      ],
    },
    {
      type: "email",
      name: "email",
      label: "Email for the driver",
      conditionalLogic: forDelivery,
    },
    {
      type: "text",
      name: "confirm",
      label: "Confirm by text too?",
      conditionalLogic: when([{ field: "email", comparison: "isNotEmpty" }]),
    },
  ]);

  it("counts for the fields reading it once it is put back", async () => {
    const on = await page(row);
    on.choice("method", "delivery").click();
    // Not an address the browser takes, so it is set aside when hidden.
    type(on.control("email"), "nope");
    expect(on.hidden()).toEqual(new Set());
    on.choice("method", "pickup").click();
    expect(on.hidden()).toEqual(new Set(["email", "confirm"]));
    // One judging only: a change with no input event before it.
    const delivery = on.choice("method", "delivery");
    delivery.checked = true;
    delivery.dispatchEvent(new (windowOf().Event)("change", { bubbles: true }));
    expect(on.control("email").value).toBe("nope");
    expect(on.hidden()).toEqual((await serverJudges(row, on.form)).hidden);
    expect(on.hidden()).toEqual(new Set());
  });

  it("is let go when the form is reset", async () => {
    const on = await page(row);
    on.choice("method", "delivery").click();
    type(on.control("email"), "nope");
    on.choice("method", "pickup").click();
    on.form.reset();
    await settled();
    on.choice("method", "delivery").click();
    // The reset's empty answer, not the one it cleared.
    expect(on.control("email").value).toBe("");
    expect(on.hidden()).toEqual(new Set(["confirm"]));
  });
});

describe("a condition reading a hidden field filled from the page", () => {
  it("is judged on what the field is filled with now, as a send would post it", async () => {
    const row = formOf([
      {
        type: "hidden",
        name: "source",
        label: "Source",
        prefill: { source: "title" },
      },
      {
        type: "text",
        name: "code",
        label: "Delivery code",
        required: true,
        conditionalLogic: when([
          { field: "source", comparison: "equals", value: "Delivery" },
        ]),
      },
    ]);
    const { fields } = await described(row);
    const document = browser(drawForm(fields));
    document.title = "Pickup";
    await runModule();
    const form = document.querySelector("form")!;
    const hidden = () =>
      adopted.includes(':has(> [id="f-1-error"]){display:none!important}');
    expect(hidden()).toBe(true);
    // The page's title changes while the form stays on it.
    document.title = "Delivery";
    await settled();
    expect(hidden()).toBe(false);
    expect(form.checkValidity()).toBe(false);
    expect((await serverJudges(row, form)).hidden).toEqual(new Set());
  });
});

describe("a hidden field's answer", () => {
  it("is left out of the send, a consent and an upload too, and sent again once it shows", async () => {
    const row = formOf([
      {
        type: "radio",
        name: "method",
        label: "How you get it",
        defaultValue: "pickup",
        options: [
          { value: "pickup", label: "Pick up" },
          { value: "delivery", label: "Delivery" },
        ],
      },
      {
        type: "text",
        name: "street",
        label: "Street",
        conditionalLogic: forDelivery,
      },
      {
        type: "consent",
        name: "door",
        label: "Leave it at the door",
        agreementText: "Leave it at the door.",
        conditionalLogic: forDelivery,
      },
      {
        type: "file",
        name: "plan",
        label: "Floor plan",
        conditionalLogic: forDelivery,
      },
    ]);
    const on = await page(row);
    on.choice("method", "delivery").click();
    type(on.control("street"), "1 Long Road");
    on.control("door").click();
    pickFile(on.control("plan"), "plan.pdf");
    uploads[0]?.done("file-1");
    await settled();
    const sent = () => [...postOf(on.form).answers.keys()].sort();
    // Must-be-found: shown, every answer is sent.
    expect(sent()).toEqual(["door", "method", "plan", "street"]);
    on.choice("method", "pickup").click();
    // Hidden, the visitor can't take them back, so none is sent, or kept.
    expect(sent()).toEqual(["method"]);
    const { data } = await serverData(row, on.form);
    expect(Object.keys(data).sort()).toEqual(["method"]);
    // Nothing on the page was cleared: shown again, they are sent again.
    on.choice("method", "delivery").click();
    expect(sent()).toEqual(["door", "method", "plan", "street"]);
  });
});

describe("a hidden field filled from the page with a condition of its own", () => {
  it("is judged with the rest: hidden by its condition, its answer counts for no other field", async () => {
    const row = formOf([
      {
        type: "radio",
        name: "method",
        label: "How you get it",
        defaultValue: "pickup",
        options: [
          { value: "pickup", label: "Pick up" },
          { value: "delivery", label: "Delivery" },
        ],
      },
      {
        type: "hidden",
        name: "source",
        label: "Source",
        prefill: { source: "query", param: "ref" },
        conditionalLogic: forDelivery,
      },
      {
        type: "text",
        name: "code",
        label: "Code",
        conditionalLogic: when([{ field: "source", comparison: "isNotEmpty" }]),
      },
    ]);
    const on = await page(row, { url: "https://site.example/order?ref=mail" });
    // Pickup: the server hides the source, so its filled answer decides
    // nothing, and the code is hidden too.
    const server = await serverJudges(row, on.form);
    expect(server.hidden).toEqual(new Set(["source", "code"]));
    expect(on.hidden()).toEqual(new Set(["code"]));
    on.choice("method", "delivery").click();
    expect((await serverJudges(row, on.form)).hidden).toEqual(new Set());
    expect(on.hidden()).toEqual(new Set());
  });
});

describe("a form taken off the page", () => {
  it("takes its hiding with it, so a form drawn in its place shows every field", async () => {
    const order = await page(ORDER);
    // Must-be-found: pickup hides the shipping fields.
    expect(order.hidden()).toEqual(new Set(SHIPPING));
    const document = windowOf().document;
    // A client-side move to another page: the form goes, and one with the
    // same field ids and no conditions is drawn.
    order.form.remove();
    await settled();
    const plain = await described(
      formOf(SHIPPING.map(name => ({ type: "text", name, label: name })))
    );
    document.body.innerHTML = drawForm(plain.fields);
    await settled();
    expect(adopted).toEqual([]);
  });
});

describe("a page drawn before the page judged conditions", () => {
  it("judges none: every field shows and asks for nothing, as with no script", async () => {
    // Drawn from an older description, cached: its fields carry their
    // conditions but not the kinds of answer the script reads them by.
    const { fields } = await described(ORDER);
    const older = fields.map(field => {
      const {
        "forms-answer-types": _types,
        "forms-name": _name,
        ...rest
      } = field.provider ?? {};
      return { ...field, provider: rest };
    });
    const document = browser(drawForm(older));
    await runModule();
    const form = document.querySelector("form")!;
    expect(document.querySelectorAll("[data-forms-condition]")).toHaveLength(5);
    expect(adopted).toEqual([]);
    document
      .querySelector<HTMLInputElement>('input[value="delivery"]')!
      .click();
    type(
      document.querySelector<HTMLInputElement>('input[name="name"]')!,
      "Ada"
    );
    // Shown and empty, the shipping fields are the server's to ask for.
    expect(form.checkValidity()).toBe(true);
    expect(adopted).toEqual([]);
  });
});

describe("a page that can't adopt the script's styles", () => {
  it("judges no condition: every field shows and asks for nothing, as with no script", async () => {
    const order = await page(ORDER, { styles: false });
    type(order.control("name"), "Ada");
    order.choice("method", "delivery").click();
    // Shown and empty, but the server alone asks for the shipping fields.
    expect(order.control("street").validity.valid).toBe(true);
    expect(order.form.checkValidity()).toBe(true);
    type(order.control("postcode"), "12345 nope");
    order.choice("method", "pickup").click();
    // Still in sight, so nothing the visitor typed is set aside.
    expect(order.control("postcode").value).toBe("12345 nope");
    expect(order.drawn).toBe(windowOf().document.body.innerHTML);
  });
});

describe("the script's style sheet", () => {
  it("is written again only when a form's rules change, not on each change to the page", async () => {
    const order = await page(ORDER);
    const win = windowOf();
    const written = vi.spyOn(win.CSSStyleSheet.prototype, "replaceSync");
    // A ticker elsewhere on the page: each tick has the form judged again.
    for (let tick = 0; tick < 3; tick += 1) {
      win.document.body.append(win.document.createElement("span"));
      await settled();
    }
    // An answer no condition reads: the rules stay as they were.
    type(order.control("name"), "Ada");
    expect(written).not.toHaveBeenCalled();
    // Must-be-found: an answer that shows the shipping fields writes it once.
    order.choice("method", "delivery").click();
    expect(written).toHaveBeenCalledTimes(1);
    expect(order.hidden()).toEqual(new Set());
  });
});

describe("the page and the server", () => {
  it.each(SHAPES)("hide the same fields: %s", async (_, fields, answers) => {
    const row = formOf(fields);
    const on = await page(row);
    // Must-be-found: some answer in the run changes what is hidden.
    const seen = new Set<string>();
    for (const answer of [() => undefined, ...answers]) {
      await answer(on);
      const hidden = on.hidden();
      seen.add([...hidden].sort().join());
      expect(hidden).toEqual((await serverJudges(row, on.form)).hidden);
    }
    expect(seen.size).toBeGreaterThan(1);
  });
});

describe("a text answer on the page", () => {
  it("is kept by nextly's own stripHtmlTags, carried into the module as written", async () => {
    const served = await servedModule();
    expect(served).toContain(`const stripHtmlTags = ${String(stripHtmlTags)};`);
    // Self-contained: run on its own, in a context with nothing of nextly's,
    // it keeps each text as nextly does.
    const alone = runInNewContext(
      `(${String(stripHtmlTags)})`
    ) as typeof stripHtmlTags;
    const cases = [
      "New  York",
      "  padded\tand\nbroken  ",
      "12 High St\r\n\r\nLeeds\rUK",
      "Hello <b>world</b>",
      "price < 100",
      "<<b>img src=x onerror=alert(1)>",
      "a <",
    ];
    for (const text of cases) {
      expect(alone(text), JSON.stringify(text)).toBe(stripHtmlTags(text));
      const lines = { keepLineBreaks: true };
      expect(alone(text, lines), JSON.stringify(text)).toBe(
        stripHtmlTags(text, lines)
      );
    }
  });
});

describe("the rules the page carries", () => {
  it("are the server's own functions, each under its own name, so they call one another there", async () => {
    const served = await servedModule();
    // Must-be-found: the function the page asks, among the rest.
    expect(CONDITION_RULES).toContain(fieldsHiddenByCondition);
    for (const rule of CONDITION_RULES) {
      expect(rule.name, String(rule)).toMatch(/^[A-Za-z_$][\w$]*$/);
      expect(served).toContain(`const ${rule.name} = ${String(rule)};`);
    }
  });
});
