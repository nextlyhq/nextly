/**
 * The receiver, with every part it reaches stood in for: what reaches the
 * provider or the "Send to" address, what is refused before anything is
 * read, and where the visitor is sent back to.
 *
 * Against a real database, through core's own request handler and limiter:
 * `__tests__/form-receiver.integration.test.ts`.
 */
import type { BlockNode } from "@nextlyhq/blocks-engine";
import type {
  FormAcceptResult,
  FormDescription,
  FormPost,
  FormProvider,
  FormUnavailable,
} from "@nextlyhq/plugin-sdk/blocks";
import { describe, expect, it, vi } from "vitest";

import type { CheckedAnswer } from "./answers";
import type { DefiningDocument } from "./defining-document";
import type { Delivery } from "./deliver";
import {
  FORM_SEND_RULE,
  FORM_SENDS_PER_MINUTE,
  MOST_POST_BYTES,
  MOST_POST_FIELDS,
  receiveFormPost,
  takeFormEntries,
  type ReceiverDeps,
} from "./receiver";
import { formSendLimits } from "./route";

/** A simple form node, as a published page stores it. */
function simpleForm(overrides: Partial<BlockNode> = {}): BlockNode {
  return {
    id: "f1",
    type: "core/form",
    version: 2,
    props: {
      action: "https://hooks.example.com/contact?key=secret",
      fields: [
        { label: "Name", name: "name", required: true },
        { label: "Email", name: "email", type: "email", required: true },
        { label: "Message", name: "message", type: "textarea" },
      ],
    },
    ...overrides,
  };
}

/**
 * A limiter that counts as the declared rule does: a window of
 * `formSendLimits()[FORM_SEND_RULE]` per key, on a clock the test holds.
 */
function windowLimiter(clientKey: string | null = "203.0.113.9") {
  const rule = formSendLimits()[FORM_SEND_RULE];
  if (rule?.type !== "window") throw new Error("the send rule is a window");
  const [{ max, perMs }] = rule.windows;
  const counted = new Map<string, number[]>();
  let now = 0;
  const reserve = vi.fn<NonNullable<ReceiverDeps["limits"]>["reserve"]>(
    async ([entry]) => {
      const key = `${entry.rule}:${entry.key}`;
      const recent = (counted.get(key) ?? []).filter(at => at > now - perMs);
      if (recent.length >= max) {
        return {
          status: "refused",
          retryAfterMs: recent[0] + perMs - now,
          refusedBy: [entry.rule],
          entries: [],
        };
      }
      counted.set(key, [...recent, now]);
      return {
        status: "admitted",
        reservation: { id: "r", at: now, entries: [], epochs: [] },
      };
    }
  );
  return {
    limits: { reserve, clientKey: () => clientKey },
    advance: (ms: number) => {
      now += ms;
    },
  };
}

/** The receiver's parts, each recording what reached it. */
function parts(found: BlockNode | null = simpleForm()) {
  const delivered: { address: string; answers: readonly CheckedAnswer[] }[] =
    [];
  const logged: unknown[][] = [];
  const read: {
    document: DefiningDocument;
    nodeId: string;
    locale?: string;
  }[] = [];
  const providers = new Map<string, FormProvider>();
  const { limits, advance } = windowLimiter();
  const deps: ReceiverDeps = {
    readNode: vi.fn(async (document, nodeId, locale) => {
      read.push({ document, nodeId, locale });
      return found;
    }),
    provider: id => providers.get(id),
    limits,
    deliver: vi.fn(async (address, answers): Promise<Delivery> => {
      delivered.push({ address, answers });
      return { ok: true };
    }),
    logger: {
      warn: (...args: unknown[]) => {
        logged.push(args);
      },
    },
  };
  return { deps, delivered, logged, read, providers, limits, advance };
}

/** A urlencoded post from the page, with the hidden fields a form carries. */
function post(
  fields: Record<string, string | string[]>,
  init: { headers?: Record<string, string> } = {}
): Request {
  const body = new URLSearchParams();
  const all = {
    _form: "page:p1",
    _node: "f1",
    _return: "/contact",
    _hp: "",
    ...fields,
  };
  for (const [name, value] of Object.entries(all)) {
    for (const each of Array.isArray(value) ? value : [value]) {
      body.append(name, each);
    }
  }
  return new Request("https://site.example/admin/api/plugins/forms/send", {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      "sec-fetch-site": "same-origin",
      ...init.headers,
    },
    body: body.toString(),
  });
}

/** Where a `303` sends the visitor. */
function location(response: Response): string | null {
  expect(response.status).toBe(303);
  return response.headers.get("location");
}

const ANSWERS = {
  name: "Ada Lovelace",
  email: "ada@example.com",
  message: "Unique-answer-7f3c",
};

describe("a simple form's send", () => {
  it("passes the answers on once, in the form's order, and comes back to say so", async () => {
    const { deps, delivered, read } = parts();
    const response = await receiveFormPost(post(ANSWERS), deps);

    expect(location(response)).toBe("/contact#form-f1-sent");
    expect(read).toEqual([
      { document: { kind: "page", id: "p1" }, nodeId: "f1", locale: undefined },
    ]);
    expect(delivered).toEqual([
      {
        address: "https://hooks.example.com/contact?key=secret",
        answers: [
          { name: "name", values: ["Ada Lovelace"] },
          { name: "email", values: ["ada@example.com"] },
          { name: "message", values: ["Unique-answer-7f3c"] },
        ],
      },
    ]);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("trims fields the form does not have, and the receiver's own", async () => {
    const { deps, delivered } = parts();
    await receiveFormPost(
      post({ ...ANSWERS, admin: "yes", "address-to": "evil@example.com" }),
      deps
    );

    const names = delivered[0]?.answers.map(answer => answer.name);
    expect(names).toEqual(["name", "email", "message"]);
  });

  it("refuses answers the form's own fields refuse, and sends nothing", async () => {
    const { deps, delivered } = parts();
    const missing = await receiveFormPost(
      post({ name: "Ada", email: "" }),
      deps
    );
    const malformed = await receiveFormPost(
      post({ name: "Ada", email: "not-an-email" }),
      deps
    );

    // The refused field is named by its place among the fields drawn, so
    // the page shows why beside it: Email is the second, at position 1.
    expect(location(missing)).toBe("/contact#form-f1-invalid-1");
    expect(location(malformed)).toBe("/contact#form-f1-invalid-1");
    expect(delivered).toEqual([]);
  });

  it("never takes the address from the post", async () => {
    const { deps, delivered } = parts();
    await receiveFormPost(
      post({ ...ANSWERS, action: "https://evil.example/", _action: "x" }),
      deps
    );

    expect(delivered.map(each => each.address)).toEqual([
      "https://hooks.example.com/contact?key=secret",
    ]);
  });

  it("has nowhere to send without a stored address, or with a bound one", async () => {
    for (const node of [
      simpleForm({ props: { ...simpleForm().props, action: "" } }),
      simpleForm({
        bindings: { action: { source: "entry", path: "email" } as never },
      }),
    ]) {
      const { deps, delivered } = parts(node);
      const response = await receiveFormPost(post(ANSWERS), deps);

      expect(location(response)).toBe("/contact#form-f1-error");
      expect(delivered).toEqual([]);
    }
  });

  it("logs a failed send by its outcome and host, never its answers or path", async () => {
    const { deps, logged } = parts();
    deps.deliver = async () => ({ ok: false, reason: "answered", status: 500 });
    const response = await receiveFormPost(post(ANSWERS), deps);

    expect(location(response)).toBe("/contact#form-f1-error");
    expect(logged.length).toBe(1);
    const said = JSON.stringify(logged);
    expect(said).toContain("hooks.example.com");
    for (const value of [...Object.values(ANSWERS), "key=secret", "/contact"]) {
      expect(said).not.toContain(value);
    }
  });
});

describe("the spam trap", () => {
  it("answers a filled trap as a success and reaches nothing", async () => {
    const { deps, delivered, read, limits } = parts();
    const response = await receiveFormPost(
      post({ ...ANSWERS, _hp: "https://spam.example" }),
      deps
    );

    expect(location(response)).toBe("/contact#form-f1-sent");
    expect(read).toEqual([]);
    expect(limits.reserve).not.toHaveBeenCalled();
    expect(delivered).toEqual([]);
  });

  it("answers the same way a real success is answered", async () => {
    const spam = await receiveFormPost(
      post({ ...ANSWERS, _hp: "x" }),
      parts().deps
    );
    const real = await receiveFormPost(post(ANSWERS), parts().deps);

    expect(spam.status).toBe(real.status);
    expect(location(spam)).toBe(location(real));
    expect([...spam.headers].sort()).toEqual([...real.headers].sort());
  });

  it("reaches no provider either", async () => {
    const { deps, providers } = parts(
      simpleForm({ props: { form: { provider: "acme", ref: "contact" } } })
    );
    const accept = vi.fn();
    providers.set("acme", { ...fakeProvider(), accept });
    await receiveFormPost(post({ email: "a@b.co", _hp: "filled" }), deps);

    expect(accept).not.toHaveBeenCalled();
  });
});

describe("which form a post names", () => {
  it("refuses a node the published document does not hold", async () => {
    // A draft-only block reads as absent from the published document.
    const { deps, delivered } = parts(null);
    const response = await receiveFormPost(post(ANSWERS), deps);

    expect(location(response)).toBe("/contact#form-f1-error");
    expect(delivered).toEqual([]);
  });

  it("refuses a node that is not a form", async () => {
    const { deps, delivered } = parts({
      id: "f1",
      type: "core/heading",
      version: 1,
      props: { action: "https://hooks.example.com/" },
    });
    const response = await receiveFormPost(post(ANSWERS), deps);

    expect(location(response)).toBe("/contact#form-f1-error");
    expect(delivered).toEqual([]);
  });

  it("refuses a document reference it cannot read, before any read", async () => {
    for (const reference of [
      "",
      "page",
      "page:",
      "post:p1",
      "page:p1:x",
      "layout:l1:sidebar",
      // A header & footer set's area: the sets were dropped.
      "layout:l1:header",
    ]) {
      const { deps, read } = parts();
      const response = await receiveFormPost(
        post({ ...ANSWERS, _form: reference }),
        deps
      );
      expect(location(response), reference).toBe("/contact#form-f1-error");
      expect(read, reference).toEqual([]);
    }
  });

  it("reads each kind of document a form is defined in", async () => {
    const references: [string, DefiningDocument][] = [
      ["page:p1", { kind: "page", id: "p1" }],
      ["template:t1", { kind: "template", id: "t1" }],
      ["component:c1", { kind: "component", id: "c1" }],
    ];
    for (const [reference, document] of references) {
      const { deps, read } = parts();
      await receiveFormPost(post({ ...ANSWERS, _form: reference }), deps);
      expect(read.map(each => each.document)).toEqual([document]);
    }
  });

  it("reads the page in the language it was sent from", async () => {
    const { deps, read } = parts();
    await receiveFormPost(post({ ...ANSWERS, _locale: "de" }), deps);
    await receiveFormPost(post({ ...ANSWERS, _locale: "../x" }), deps);

    expect(read.map(each => each.locale)).toEqual(["de", undefined]);
  });

  it("answers a read that fails as a failed send", async () => {
    const { deps, delivered } = parts();
    deps.readNode = async () => {
      throw new Error("database down");
    };
    const response = await receiveFormPost(post(ANSWERS), deps);

    expect(location(response)).toBe("/contact#form-f1-error");
    expect(delivered).toEqual([]);
  });
});

describe("where the visitor is sent back to", () => {
  it.each([
    ["//evil.example/path", "/"],
    ["https://evil.example/", "/"],
    ["/\\evil.example", "/"],
    // Normalized by the URL parser into `//evil.example/path`.
    ["/a/..//evil.example/path", "/"],
    ["/./\\evil.example", "/"],
    ["javascript:alert(1)", "/"],
    ["contact", "/"],
    ["/ok\nLocation: https://evil.example", "/"],
    ["", "/"],
  ])("a forged return %j goes to %j", async (forged, expected) => {
    const response = await receiveFormPost(
      post({ ...ANSWERS, _return: forged }),
      parts().deps
    );
    expect(location(response)).toBe(`${expected}#form-f1-sent`);
  });

  it("keeps a same-site path and its query, and replaces its fragment", async () => {
    const response = await receiveFormPost(
      post({ ...ANSWERS, _return: "/en/contact?from=footer#old" }),
      parts().deps
    );
    expect(location(response)).toBe("/en/contact?from=footer#form-f1-sent");
  });

  it("names a repeated form's item in the fragment", async () => {
    const response = await receiveFormPost(
      post({ ...ANSWERS, _item: "3" }),
      parts().deps
    );
    expect(location(response)).toBe("/contact#form-f1-3-sent");
  });

  it("names the item of a form in a list inside a list, as the block draws it", async () => {
    const response = await receiveFormPost(
      post({ ...ANSWERS, _item: "0-3" }),
      parts().deps
    );
    expect(location(response)).toBe("/contact#form-f1-0-3-sent");
    // Anything else is not a position, and names no item.
    for (const item of ["0-", "-3", "a-1", "0--3"]) {
      const refused = await receiveFormPost(
        post({ ...ANSWERS, _item: item }),
        parts().deps
      );
      expect(location(refused), item).toBe("/contact#form-f1-sent");
    }
  });
});

describe("what is refused before anything is read", () => {
  it("refuses a post larger than the cap, whatever its length claims", async () => {
    const huge = "x".repeat(MOST_POST_BYTES + 1);
    for (const request of [
      post({ ...ANSWERS, message: huge }),
      // A body larger than it says: read in chunks and stopped at the cap.
      new Request("https://site.example/send", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(`message=${huge}`));
            controller.close();
          },
        }),
        duplex: "half",
      } as RequestInit),
    ]) {
      const { deps, read, delivered, limits } = parts();
      const response = await receiveFormPost(request, deps);
      expect(response.status).toBe(413);
      expect(read).toEqual([]);
      expect(limits.reserve).not.toHaveBeenCalled();
      expect(delivered).toEqual([]);
    }
  });

  it("refuses a post with too many fields", async () => {
    const extra = Object.fromEntries(
      Array.from({ length: MOST_POST_FIELDS }, (_, index) => [`x${index}`, "1"])
    );
    const { deps, read, delivered } = parts();
    const response = await receiveFormPost(
      post({ ...ANSWERS, ...extra }),
      deps
    );

    expect(location(response)).toBe("/contact#form-f1-error");
    expect(read).toEqual([]);
    expect(delivered).toEqual([]);
  });

  it("refuses a body that is not a form's", async () => {
    const response = await receiveFormPost(
      new Request("https://site.example/send", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(ANSWERS),
      }),
      parts().deps
    );
    expect(response.status).toBe(415);
  });

  it("refuses a post another site's page made the browser send", async () => {
    const { deps, read } = parts();
    const response = await receiveFormPost(
      post(ANSWERS, { headers: { "sec-fetch-site": "cross-site" } }),
      deps
    );
    expect(response.status).toBe(403);
    expect(read).toEqual([]);
    // From this site's other address, it goes on.
    const sameSite = await receiveFormPost(
      post(ANSWERS, { headers: { "sec-fetch-site": "same-site" } }),
      parts().deps
    );
    expect(location(sameSite)).toBe("/contact#form-f1-sent");
  });

  it("reads a browser's multipart post, whose boundary has capitals", async () => {
    // Written out by hand, as Chrome sends it: the boundary is compared
    // exactly, so a receiver changing its case could read no field at all.
    const boundary = "----WebKitFormBoundaryAbCdEf123";
    const part = (name: string, value: string) =>
      `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`;
    const body =
      part("_form", "page:p1") +
      part("_node", "f1") +
      part("_return", "/contact") +
      part("name", ANSWERS.name) +
      part("email", ANSWERS.email) +
      `--${boundary}--\r\n`;
    const { deps, delivered } = parts();
    const response = await receiveFormPost(
      new Request("https://site.example/send", {
        method: "POST",
        headers: {
          "content-type": `multipart/form-data; boundary=${boundary}`,
        },
        body,
      }),
      deps
    );
    expect(location(response)).toBe("/contact#form-f1-sent");
    expect(delivered[0]?.answers.slice(0, 2)).toEqual([
      { name: "name", values: ["Ada Lovelace"] },
      { name: "email", values: ["ada@example.com"] },
    ]);
  });

  it("reads a multipart post the same way, passing on no file", async () => {
    const body = new FormData();
    for (const [name, value] of Object.entries({
      _form: "page:p1",
      _node: "f1",
      _return: "/contact",
      ...ANSWERS,
    })) {
      body.append(name, value);
    }
    body.append("name", new Blob(["file"]), "x.txt");
    const { deps, delivered } = parts();
    const response = await receiveFormPost(
      new Request("https://site.example/send", { method: "POST", body }),
      deps
    );
    expect(location(response)).toBe("/contact#form-f1-sent");
    expect(delivered[0]?.answers[0]).toEqual({
      name: "name",
      values: ["Ada Lovelace"],
    });
  });
});

describe("sends per visitor address", () => {
  it("are declared as ten a minute", () => {
    expect(FORM_SENDS_PER_MINUTE).toBe(10);
    expect(formSendLimits()[FORM_SEND_RULE]).toEqual({
      type: "window",
      windows: [{ max: 10, perMs: 60_000 }],
    });
  });

  it("refuse the eleventh in a minute, sending nothing, and admit again after it", async () => {
    const { deps, delivered, advance } = parts();
    for (let send = 1; send <= 10; send += 1) {
      const response = await receiveFormPost(post(ANSWERS), deps);
      expect(location(response), `send ${send}`).toBe("/contact#form-f1-sent");
      advance(1000);
    }
    const eleventh = await receiveFormPost(post(ANSWERS), deps);

    expect(location(eleventh)).toBe("/contact#form-f1-error");
    expect(Number(eleventh.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(delivered.length).toBe(10);

    advance(60_000);
    expect(location(await receiveFormPost(post(ANSWERS), deps))).toBe(
      "/contact#form-f1-sent"
    );
  });

  it("are counted by the visitor's address, and shared when it cannot be read", async () => {
    const { deps, limits } = parts();
    await receiveFormPost(post(ANSWERS), deps);
    expect(limits.reserve).toHaveBeenLastCalledWith([
      { rule: FORM_SEND_RULE, key: "203.0.113.9" },
    ]);

    const unread = parts();
    unread.deps = {
      ...unread.deps,
      limits: { ...unread.limits, clientKey: () => null },
    };
    await receiveFormPost(post(ANSWERS), unread.deps);
    expect(unread.limits.reserve).toHaveBeenLastCalledWith([
      { rule: FORM_SEND_RULE, key: "unresolved-address" },
    ]);
  });

  it("refuse every send while the limit cannot be checked", async () => {
    for (const limits of [
      undefined,
      {
        reserve: async () => ({ status: "unavailable" as const }),
        clientKey: () => "203.0.113.9",
      },
      {
        reserve: async () => {
          throw new Error("store down");
        },
        clientKey: () => "203.0.113.9",
      },
    ]) {
      const { deps, delivered } = parts();
      const response = await receiveFormPost(post(ANSWERS), {
        ...deps,
        limits,
      });
      expect(location(response)).toBe("/contact#form-f1-error");
      expect(delivered).toEqual([]);
    }
  });

  it("apply to a provider's forms too, before the provider's own", async () => {
    const { deps, providers, advance } = parts(
      simpleForm({ props: { form: { provider: "acme", ref: "contact" } } })
    );
    const accept = vi.fn(
      async (): Promise<FormAcceptResult> => ({ kind: "sent" })
    );
    providers.set("acme", { ...fakeProvider(), accept });
    for (let send = 0; send < 11; send += 1) {
      await receiveFormPost(post({ email: "a@b.co" }), deps);
      advance(1);
    }
    expect(accept).toHaveBeenCalledTimes(10);
  });
});

/** A provider with one published form, `contact`, taking an email. */
function fakeProvider(overrides: Partial<FormProvider> = {}): FormProvider {
  const description: FormDescription = {
    ref: "contact",
    title: "Contact",
    fields: [{ name: "email", label: "Email", kind: "email", required: true }],
    submitText: "Send",
    afterSending: { kind: "message", message: "Thanks." },
    encoding: "urlencoded",
  };
  return {
    id: "acme",
    label: "Acme",
    list: async () => [],
    describe: async (ref): Promise<FormDescription | FormUnavailable> =>
      ref === "contact" ? description : { unavailable: "missing" },
    accept: async () => ({ kind: "sent" }),
    ...overrides,
  };
}

describe("a form picked from a provider", () => {
  const picked = simpleForm({
    props: {
      form: { provider: "acme", ref: "contact" },
      // A simple form's address left on the block is never used for it.
      action: "https://hooks.example.com/",
    },
  });

  it("hands the provider only the fields it describes, with the request", async () => {
    const { deps, providers, delivered } = parts(picked);
    const accept = vi.fn(
      async (): Promise<FormAcceptResult> => ({ kind: "sent" })
    );
    const describe = vi.fn(fakeProvider().describe);
    providers.set("acme", fakeProvider({ accept, describe }));
    const request = post({ email: "a@b.co", other: "dropped", _locale: "de" });
    const response = await receiveFormPost(request, deps);

    expect(location(response)).toBe("/contact#form-f1-sent");
    expect(describe).toHaveBeenCalledWith("contact", {
      access: { as: "public" },
      locale: "de",
    });
    const [ref, sent] = accept.mock.calls[0] as unknown as [string, FormPost];
    expect(ref).toBe("contact");
    expect([...sent.answers]).toEqual([["email", ["a@b.co"]]]);
    expect(sent.locale).toBe("de");
    expect(sent.request).toBe(request);
    expect(delivered).toEqual([]);
  });

  it("shows each outcome the provider gives", async () => {
    const cases: [FormAcceptResult | Error, string][] = [
      [{ kind: "sent" }, "/contact#form-f1-sent"],
      [
        { kind: "invalid", issues: [{ field: "email", message: "No." }] },
        "/contact#form-f1-invalid-0",
      ],
      // A refusal naming no field the form draws names none in the address.
      [
        { kind: "invalid", issues: [{ field: "elsewhere", message: "No." }] },
        "/contact#form-f1-invalid",
      ],
      [{ kind: "invalid", issues: [] }, "/contact#form-f1-invalid"],
      [{ kind: "closed" }, "/contact#form-f1-closed"],
      [{ kind: "failed" }, "/contact#form-f1-error"],
      [new Error("provider broke"), "/contact#form-f1-error"],
      [
        { kind: "sent", afterSending: { kind: "page", href: "/thanks?x=1" } },
        "/thanks?x=1",
      ],
      [
        {
          kind: "sent",
          afterSending: { kind: "page", href: "/x/..//evil.example/" },
        },
        "/contact#form-f1-sent",
      ],
      [
        {
          kind: "sent",
          afterSending: { kind: "page", href: "https://evil.example/" },
        },
        "/contact#form-f1-sent",
      ],
    ];
    for (const [result, expected] of cases) {
      const { deps, providers } = parts(picked);
      providers.set(
        "acme",
        fakeProvider({
          accept: async () => {
            if (result instanceof Error) throw result;
            return result;
          },
        })
      );
      const response = await receiveFormPost(post({ email: "a@b.co" }), deps);
      expect(location(response), JSON.stringify(result)).toBe(expected);
    }
  });

  it("names the first refused field, in the order drawn, in the address", async () => {
    const { deps, providers } = parts(picked);
    const described = fakeProvider();
    providers.set(
      "acme",
      fakeProvider({
        // Three fields drawn: name, email, topic.
        describe: async ref => {
          const description = await described.describe(ref, {
            access: { as: "public" },
          });
          return "unavailable" in description
            ? description
            : {
                ...description,
                fields: [
                  { name: "name", label: "Name", kind: "text" },
                  ...description.fields,
                  { name: "topic", label: "Topic", kind: "text" },
                ],
              };
        },
        // Named out of the drawn order: the address names the earlier.
        accept: async () => ({
          kind: "invalid",
          issues: [
            { field: "topic", message: "No." },
            { field: "email", message: "No." },
          ],
        }),
      })
    );
    const response = await receiveFormPost(post({ email: "a@b.co" }), deps);
    expect(location(response)).toBe("/contact#form-f1-invalid-1");
  });

  it("names no field the page draws no reason for: a hidden one", async () => {
    const { deps, providers } = parts(picked);
    const described = fakeProvider();
    const refusing = (fields: string[]) =>
      fakeProvider({
        describe: async ref => {
          const description = await described.describe(ref, {
            access: { as: "public" },
          });
          return "unavailable" in description
            ? description
            : {
                ...description,
                fields: [
                  { name: "token", label: "Token", kind: "hidden" },
                  ...description.fields,
                ],
              };
        },
        accept: async () => ({
          kind: "invalid",
          issues: fields.map(field => ({ field, message: "No." })),
        }),
      });
    providers.set("acme", refusing(["token"]));
    const hiddenOnly = await receiveFormPost(post({ email: "a@b.co" }), deps);
    expect(location(hiddenOnly)).toBe("/contact#form-f1-invalid");

    providers.set("acme", refusing(["token", "email"]));
    const both = await receiveFormPost(post({ email: "a@b.co" }), deps);
    // The drawn field, at its own place among all the fields.
    expect(location(both)).toBe("/contact#form-f1-invalid-1");
  });

  it("sends the visitor where the form itself says when the provider names nowhere", async () => {
    const { deps, providers } = parts(picked);
    const described = fakeProvider();
    providers.set(
      "acme",
      fakeProvider({
        describe: async ref => {
          const description = await described.describe(ref, {
            access: { as: "public" },
          });
          return "unavailable" in description
            ? description
            : {
                ...description,
                afterSending: { kind: "page", href: "/thanks" },
              };
        },
        accept: async () => ({ kind: "sent" }),
      })
    );
    const response = await receiveFormPost(post({ email: "a@b.co" }), deps);
    expect(location(response)).toBe("/thanks");
  });

  it("asks nothing of a provider whose form is closed or gone", async () => {
    for (const [unavailable, expected] of [
      ["closed", "/contact#form-f1-closed"],
      ["missing", "/contact#form-f1-error"],
    ] as const) {
      const { deps, providers } = parts(picked);
      const accept = vi.fn();
      providers.set(
        "acme",
        fakeProvider({ describe: async () => ({ unavailable }), accept })
      );
      const response = await receiveFormPost(post({ email: "a@b.co" }), deps);
      expect(location(response)).toBe(expected);
      expect(accept).not.toHaveBeenCalled();
    }
  });

  it("fails, and never falls back to the block's own fields, when the provider is not installed", async () => {
    const { deps, delivered } = parts(picked);
    const response = await receiveFormPost(post({ email: "a@b.co" }), deps);

    expect(location(response)).toBe("/contact#form-f1-error");
    expect(delivered).toEqual([]);
  });
});

describe("the block's own fields, as it draws them", () => {
  it("refuses a Dropdown's or a Choice's answer that is not one of its options", async () => {
    const { deps, delivered } = parts(
      simpleForm({
        props: {
          action: "https://hooks.example.com/in",
          fields: [
            { label: "Size", type: "select", options: ["S", "M"] },
            { label: "Visit", type: "radio", options: ["Today", "Later"] },
          ],
        },
      })
    );
    const refused = await receiveFormPost(post({ size: "XL" }), deps);
    expect(location(refused)).toBe("/contact#form-f1-invalid-0");
    const alsoRefused = await receiveFormPost(post({ visit: "Never" }), deps);
    expect(location(alsoRefused)).toBe("/contact#form-f1-invalid-1");
    expect(delivered).toEqual([]);

    const accepted = await receiveFormPost(
      post({ size: "M", visit: "Later" }),
      deps
    );
    expect(location(accepted)).toBe("/contact#form-f1-sent");
    expect(delivered[0]?.answers).toEqual([
      { name: "size", values: ["M"] },
      { name: "visit", values: ["Later"] },
    ]);
  });

  it("reads the names it sends from the labels, as the form draws them", async () => {
    const { deps, delivered } = parts(
      simpleForm({
        props: {
          action: "https://hooks.example.com/in",
          fields: [{ label: "Your email", type: "email", required: true }],
        },
      })
    );
    await receiveFormPost(post({ "your-email": "ada@example.com" }), deps);
    expect(delivered[0]?.answers).toEqual([
      { name: "your-email", values: ["ada@example.com"] },
    ]);
  });
});

describe("an app served under a base path", () => {
  it("sends the visitor back under it, and to another site as written", async () => {
    vi.stubEnv("__NEXT_ROUTER_BASEPATH", "/site");
    try {
      // The paths a post names are the app's own, as its routes see them; a
      // browser only reaches them under the base path.
      expect(location(await receiveFormPost(post(ANSWERS), parts().deps))).toBe(
        "/site/contact#form-f1-sent"
      );
      const page = simpleForm({
        props: { ...simpleForm().props, afterSending: "page", href: "/thanks" },
      });
      expect(
        location(await receiveFormPost(post(ANSWERS), parts(page).deps))
      ).toBe("/site/thanks");
      const away = simpleForm({
        props: {
          ...simpleForm().props,
          afterSending: "page",
          href: "https://example.org/thanks",
        },
      });
      expect(
        location(await receiveFormPost(post(ANSWERS), parts(away).deps))
      ).toBe("https://example.org/thanks");
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("after sending, as the block chose", () => {
  const goTo = (props: Record<string, unknown>): BlockNode =>
    simpleForm({
      props: {
        ...simpleForm().props,
        afterSending: "page",
        ...props,
      },
    });

  it("sends the visitor to the page a simple form names", async () => {
    const { deps } = parts(goTo({ href: "/thanks?from=contact" }));
    expect(location(await receiveFormPost(post(ANSWERS), deps))).toBe(
      "/thanks?from=contact"
    );
  });

  it("keeps a page's section, and finds one on the page sent from", async () => {
    for (const [href, expected] of [
      ["/thanks#next-steps", "/thanks#next-steps"],
      ["#next-steps", "/contact#next-steps"],
      ["#bad fragment", "/contact#form-f1-sent"],
    ] as const) {
      const { deps } = parts(goTo({ href }));
      expect(location(await receiveFormPost(post(ANSWERS), deps)), href).toBe(
        expected
      );
    }
  });

  it("sends the visitor to an address the author wrote, on another site too", async () => {
    const { deps } = parts(goTo({ href: "https://example.org/thanks" }));
    expect(location(await receiveFormPost(post(ANSWERS), deps))).toBe(
      "https://example.org/thanks"
    );
  });

  it("finds a page of the site picked by its entry, in the page's language", async () => {
    const { deps } = parts(
      goTo({ entryCollection: "pages", entryId: "p9", href: "/stale" })
    );
    const asked: unknown[] = [];
    const withAddress: ReceiverDeps = {
      ...deps,
      entryAddress: async (...args) => {
        asked.push(args);
        return "/de/danke";
      },
    };
    expect(
      location(
        await receiveFormPost(post({ ...ANSWERS, _locale: "de" }), withAddress)
      )
    ).toBe("/de/danke");
    // Told the page the visitor sent from, so the address is formed in the
    // way that page's own was.
    expect(asked).toEqual([["pages", "p9", "de", "/contact"]]);
  });

  it("shows the message where the page it names cannot be followed", async () => {
    for (const props of [
      { href: "javascript:alert(1)" },
      { href: "//evil.example/" },
      { entryCollection: "pages", entryId: "gone" },
      {},
    ]) {
      const { deps } = parts(goTo(props));
      const response = await receiveFormPost(post(ANSWERS), {
        ...deps,
        entryAddress: async () => null,
      });
      expect(location(response), JSON.stringify(props)).toBe(
        "/contact#form-f1-sent"
      );
    }
  });

  it("goes nowhere before the answers are passed on", async () => {
    const { deps } = parts(goTo({ href: "/thanks" }));
    const failing: ReceiverDeps = {
      ...deps,
      deliver: async () => ({ ok: false, reason: "answered", status: 500 }),
    };
    expect(location(await receiveFormPost(post(ANSWERS), failing))).toBe(
      "/contact#form-f1-error"
    );
  });

  it("overrides a provider form's own setting with the block's", async () => {
    const thanksPage = fakeProvider({
      describe: async () => ({
        ref: "contact",
        title: "Contact",
        fields: [{ name: "email", label: "Email", kind: "email" }],
        submitText: "Send",
        afterSending: { kind: "page", href: "/form-own-page" },
        encoding: "urlencoded",
      }),
    });
    const picked = (props: Record<string, unknown>): BlockNode =>
      simpleForm({
        props: { form: { provider: "acme", ref: "contact" }, ...props },
      });
    const cases: [Record<string, unknown>, string][] = [
      [{}, "/form-own-page"],
      [{ afterSending: "form" }, "/form-own-page"],
      [{ afterSending: "message" }, "/contact#form-f1-sent"],
      [{ afterSending: "page", href: "/block-page" }, "/block-page"],
    ];
    for (const [props, expected] of cases) {
      const { deps, providers } = parts(picked(props));
      providers.set("acme", thanksPage);
      const response = await receiveFormPost(post({ email: "a@b.co" }), deps);
      expect(location(response), JSON.stringify(props)).toBe(expected);
    }
  });
});

describe("the language a page was sent from", () => {
  it("prefixes a page's address with the language segment of the page sent from", async () => {
    const { addressInLanguageOf } = await import("./route");
    expect(addressInLanguageOf("/danke", "de", "/de/kontakt")).toBe(
      "/de/danke"
    );
    expect(addressInLanguageOf("/", "de", "/de/kontakt")).toBe("/de");
    // The default language, served without a segment, forms no prefix.
    expect(addressInLanguageOf("/thanks", "en", "/contact")).toBe("/thanks");
    expect(addressInLanguageOf("/thanks", undefined, "/de/x")).toBe("/thanks");
  });
});

describe("a form saved before this version", () => {
  it("checks its answers under the names its page draws, the upgraded form's", async () => {
    // Version 1, an unnamed required Email: its page draws `field-0`.
    const { deps, delivered } = parts(
      simpleForm({
        version: 1,
        props: {
          action: "https://hooks.example.com/in",
          method: "post",
          fields: [{ label: "Email", type: "email", required: true }],
        },
      })
    );
    const response = await receiveFormPost(
      post({ "field-0": "ada@example.com" }),
      deps
    );
    expect(location(response)).toBe("/contact#form-f1-sent");
    expect(delivered[0]?.answers).toEqual([
      { name: "field-0", values: ["ada@example.com"] },
    ]);
  });
});

describe("a provider form with a file field, sent with no script", () => {
  const picked = simpleForm({
    props: { form: { provider: "acme", ref: "apply" } },
  });
  /** The largest file the form's one file field takes. */
  const MAX_SIZE = 200 * 1024;
  const description: FormDescription = {
    ref: "apply",
    title: "Apply",
    fields: [
      { name: "email", label: "Email", kind: "email", required: true },
      {
        name: "resume",
        label: "Resume",
        kind: "file",
        accept: ".pdf",
        maxSize: MAX_SIZE,
      },
    ],
    submitText: "Send",
    afterSending: { kind: "message", message: "Thanks." },
    encoding: "multipart",
  };
  /** The hidden fields, as the block draws them in a multipart form's address. */
  const NAMED = "?_form=page%3Ap1&_node=f1&_return=%2Fcareers";

  /** A receiver with the provider answering `sent`, recording each post. */
  function receiving(found: FormDescription = description) {
    const setup = parts(picked);
    const accept = vi.fn(
      async (_ref: string, _post: FormPost): Promise<FormAcceptResult> => ({
        kind: "sent",
      })
    );
    const describe = vi.fn(async () => found);
    setup.providers.set("acme", fakeProvider({ describe, accept }));
    return { ...setup, accept, describe };
  }

  /** A multipart post's body: the hidden fields, `email`, and `extra`. */
  function multipart(extra: (body: FormData) => void = () => {}): FormData {
    const body = new FormData();
    for (const [name, value] of Object.entries({
      _form: "page:p1",
      _node: "f1",
      _return: "/careers",
      _hp: "",
      email: "a@b.co",
    })) {
      body.append(name, value);
    }
    extra(body);
    return body;
  }

  /** A PDF of `size` bytes, as a browser sends a picked file. */
  const pdf = (size: number, name = "resume.pdf"): File =>
    new File([new Uint8Array(size)], name, { type: "application/pdf" });

  /**
   * The post a browser sends: its body as bytes, as they arrive over the
   * network, so a capped read stops part way as it does there.
   */
  async function send(body: FormData, query = NAMED): Promise<Request> {
    const encoded = new Response(body);
    return new Request(`https://site.example/send${query}`, {
      method: "POST",
      headers: {
        "sec-fetch-site": "same-origin",
        "content-type": encoded.headers.get("content-type") ?? "",
      },
      body: await encoded.arrayBuffer(),
    });
  }

  it("hands the provider the file with the answers, and comes back to say it was sent", async () => {
    const { deps, accept } = receiving();
    const file = pdf(1024);
    const response = await receiveFormPost(
      await send(multipart(body => body.append("resume", file))),
      deps
    );

    expect(location(response)).toBe("/careers#form-f1-sent");
    const [ref, sent] = accept.mock.calls[0] ?? [];
    expect(ref).toBe("apply");
    expect([...(sent?.answers ?? [])]).toEqual([["email", ["a@b.co"]]]);
    const [resume] = sent?.files?.get("resume") ?? [];
    expect(resume?.name).toBe("resume.pdf");
    expect(resume?.size).toBe(1024);
  });

  it("reads a file larger than a post of answers, up to what the form's fields take", async () => {
    const { deps, accept } = receiving();
    // Twice the cap on a post of typed answers, under the field's own limit.
    const response = await receiveFormPost(
      await send(
        multipart(body => body.append("resume", pdf(MOST_POST_BYTES * 2)))
      ),
      deps
    );

    expect(location(response)).toBe("/careers#form-f1-sent");
    expect(accept.mock.calls[0]?.[1].files?.get("resume")?.[0]?.size).toBe(
      MOST_POST_BYTES * 2
    );
  });

  it("sends a post larger than the form's fields take back to it, refused, and reaches no provider", async () => {
    const { deps, accept } = receiving();
    const response = await receiveFormPost(
      await send(
        multipart(body =>
          body.append("resume", pdf(MAX_SIZE + MOST_POST_BYTES + 1))
        )
      ),
      deps
    );

    expect(location(response)).toBe("/careers#form-f1-invalid");
    expect(accept).not.toHaveBeenCalled();
  });

  it("refuses a post whose length claims more than the form takes, reading none of it", async () => {
    const { deps, accept } = receiving();
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        controller.enqueue(new Uint8Array(1024));
      },
    });
    const response = await receiveFormPost(
      new Request(`https://site.example/send${NAMED}`, {
        method: "POST",
        headers: {
          "sec-fetch-site": "same-origin",
          "content-type": "multipart/form-data; boundary=x",
          "content-length": String(MAX_SIZE + MOST_POST_BYTES + 1),
        },
        body,
        duplex: "half",
      } as RequestInit),
      deps
    );

    expect(location(response)).toBe("/careers#form-f1-invalid");
    expect(accept).not.toHaveBeenCalled();
    // The stream may be primed once by the runtime; it is never read on.
    expect(pulled).toBeLessThanOrEqual(1);
  });

  it("counts the send before it reads the post, and reads none past the limit", async () => {
    const { deps, accept, describe, advance } = receiving();
    for (let sent = 0; sent < FORM_SENDS_PER_MINUTE; sent += 1) {
      await receiveFormPost(await send(multipart()), deps);
    }
    describe.mockClear();
    const tooMany = await receiveFormPost(
      await send(multipart(body => body.append("resume", pdf(1024)))),
      deps
    );

    expect(location(tooMany)).toBe("/careers#form-f1-error");
    expect(tooMany.headers.get("retry-after")).not.toBeNull();
    // Neither the form nor the post was read for it.
    expect(describe).not.toHaveBeenCalled();
    expect(accept).toHaveBeenCalledTimes(FORM_SENDS_PER_MINUTE);
    advance(60_000);
    expect(location(await receiveFormPost(await send(multipart()), deps))).toBe(
      "/careers#form-f1-sent"
    );
  });

  it("caps the post at a post of answers where a file field states no size", async () => {
    const { deps, accept } = receiving({
      ...description,
      fields: description.fields.map(field =>
        field.kind === "file" ? { ...field, maxSize: undefined } : field
      ),
    });
    const response = await receiveFormPost(
      await send(
        multipart(body => body.append("resume", pdf(MOST_POST_BYTES)))
      ),
      deps
    );

    expect(location(response)).toBe("/careers#form-f1-invalid");
    expect(accept).not.toHaveBeenCalled();
  });

  it("counts each file a field takes toward the cap, and no more than it takes", async () => {
    const several: FormDescription = {
      ...description,
      fields: description.fields.map(field =>
        field.kind === "file" ? { ...field, maxFiles: 3 } : field
      ),
    };
    const fits = receiving(several);
    const three = await receiveFormPost(
      await send(
        multipart(body => {
          for (let n = 0; n < 3; n += 1)
            body.append("resume", pdf(MAX_SIZE - 1024));
        })
      ),
      fits.deps
    );
    expect(location(three)).toBe("/careers#form-f1-sent");
    expect(fits.accept.mock.calls[0]?.[1].files?.get("resume")).toHaveLength(3);

    const over = receiving(several);
    const five = await receiveFormPost(
      await send(
        multipart(body => {
          for (let n = 0; n < 5; n += 1)
            body.append("resume", pdf(MAX_SIZE - 1024));
        })
      ),
      over.deps
    );
    expect(location(five)).toBe("/careers#form-f1-invalid");
    expect(over.accept).not.toHaveBeenCalled();
  });

  it("passes on no file input left empty, and no file under a name the form does not have", async () => {
    const { deps, accept } = receiving();
    const response = await receiveFormPost(
      await send(
        multipart(body => {
          // What a browser sends for a file input nobody picked a file in.
          body.append(
            "resume",
            new File([], "", { type: "application/octet-stream" })
          );
          body.append("email", pdf(10, "sneaky.pdf"));
          body.append("other", pdf(10, "other.pdf"));
        })
      ),
      deps
    );

    expect(location(response)).toBe("/careers#form-f1-sent");
    expect(accept.mock.calls[0]?.[1].files).toBeUndefined();
  });

  it("answers a filled spam trap as a success and hands the provider nothing", async () => {
    const { deps, accept } = receiving();
    const body = multipart(form => form.append("resume", pdf(1024)));
    body.set("_hp", "filled");
    const response = await receiveFormPost(await send(body), deps);

    expect(location(response)).toBe("/careers#form-f1-sent");
    expect(accept).not.toHaveBeenCalled();
  });

  it("still takes a small file from a page drawn before forms named themselves", async () => {
    const { deps, accept } = receiving();
    const response = await receiveFormPost(
      await send(
        multipart(body => body.append("resume", pdf(1024))),
        ""
      ),
      deps
    );

    expect(location(response)).toBe("/careers#form-f1-sent");
    expect(accept.mock.calls[0]?.[1].files?.get("resume")).toHaveLength(1);
  });

  it("refuses a post another site's page made the browser send, before anything", async () => {
    const { deps, accept, describe } = receiving();
    const response = await receiveFormPost(
      new Request(`https://site.example/send${NAMED}`, {
        method: "POST",
        headers: { "sec-fetch-site": "cross-site" },
        body: multipart(body => body.append("resume", pdf(1024))),
      }),
      deps
    );

    expect(response.status).toBe(403);
    expect(describe).not.toHaveBeenCalled();
    expect(accept).not.toHaveBeenCalled();
  });

  it("gives a simple form no file, whatever its address names", async () => {
    const { deps, delivered } = parts();
    const response = await receiveFormPost(
      new Request(
        "https://site.example/send?_form=page%3Ap1&_node=f1&_return=%2Fcontact",
        {
          method: "POST",
          headers: { "sec-fetch-site": "same-origin" },
          body: (() => {
            const body = new FormData();
            for (const [name, value] of Object.entries(ANSWERS)) {
              body.append(name, value);
            }
            body.append("message", pdf(10, "note.pdf"));
            return body;
          })(),
        }
      ),
      deps
    );

    expect(location(response)).toBe("/contact#form-f1-sent");
    expect(delivered[0]?.answers.map(answer => answer.name)).toEqual([
      "name",
      "email",
      "message",
    ]);
  });
});

/** The parts of `request`'s body, as a framework parses them for the page. */
async function parsed(request: Request): Promise<[string, string | File][]> {
  return [...(await request.formData()).entries()];
}

describe("a post the page itself takes", () => {
  it("lists every field refused, in the order drawn, and keeps the answers", async () => {
    const { deps, delivered } = parts();
    const request = post({
      email: "not-an-email",
      name: "",
      message: "Unique-answer-7f3c",
    });
    const taken = await takeFormEntries(await parsed(request), request, deps);

    expect(taken).toEqual({
      kind: "taken",
      back: "/contact",
      anchor: "form-f1",
      outcome: {
        kind: "invalid",
        refused: [
          { field: 0, name: "name", message: "An answer is needed." },
          { field: 1, name: "email", message: "Enter an email address." },
        ],
        answers: new Map([
          ["name", [""]],
          ["email", ["not-an-email"]],
          ["message", ["Unique-answer-7f3c"]],
        ]),
      },
    });
    expect(delivered).toEqual([]);
  });

  it("keeps a provider's answers to draw again, an Other box's too, never a hidden field's or a file's", async () => {
    const { deps, providers } = parts(
      simpleForm({ props: { form: { provider: "acme", ref: "contact" } } })
    );
    const described = await fakeProvider().describe("contact", {
      access: { as: "public" },
    });
    if ("unavailable" in described) throw new Error("described");
    providers.set(
      "acme",
      fakeProvider({
        describe: async () => ({
          ...described,
          fields: [
            { name: "token", label: "Token", kind: "hidden" },
            {
              name: "topic",
              label: "Topic",
              kind: "radio",
              options: [{ value: "a", label: "A" }],
              other: {
                label: "Other",
                value: "other",
                textName: "topic-other",
              },
            },
            { name: "cv", label: "CV", kind: "file" },
            ...described.fields,
          ],
        }),
        accept: async () => ({
          kind: "invalid",
          issues: [
            { field: "email", message: "Not an address." },
            { field: "token", message: "Stale." },
            { field: "topic", message: "Say what it is." },
            { field: "topic", message: "A second reason." },
          ],
        }),
      })
    );
    const request = post({
      token: "posted-token",
      topic: "other",
      "topic-other": "",
      cv: "file-id",
      email: "x",
    });
    const taken = await takeFormEntries(await parsed(request), request, deps);

    expect(taken.kind === "taken" ? taken.outcome : taken).toEqual({
      kind: "invalid",
      refused: [
        { field: 1, name: "topic", message: "Say what it is." },
        { field: 3, name: "email", message: "Not an address." },
      ],
      answers: new Map([
        ["topic", ["other"]],
        ["topic-other", [""]],
        ["email", ["x"]],
      ]),
    });
  });

  it("says where a sent form goes, and that it was sent, without answering", async () => {
    const { deps, delivered } = parts();
    const request = post(ANSWERS);
    const taken = await takeFormEntries(await parsed(request), request, deps);

    expect(taken).toEqual({
      kind: "taken",
      back: "/contact",
      anchor: "form-f1",
      outcome: { kind: "sent" },
    });
    expect(delivered).toHaveLength(1);
  });

  it("refuses a post another site's page made the browser send, before reading it", async () => {
    const { deps, read } = parts();
    const request = post(ANSWERS, {
      headers: { "sec-fetch-site": "cross-site" },
    });
    const taken = await takeFormEntries(await parsed(request), request, deps);

    expect(taken).toEqual({
      kind: "refused",
      status: 403,
      message: "This form can only be sent from its own site.",
    });
    expect(read).toEqual([]);
  });

  it("refuses answers past the receiver's cap, whatever the framework read", async () => {
    const { deps, read } = parts();
    const request = post({ message: "x".repeat(MOST_POST_BYTES) });
    const taken = await takeFormEntries(await parsed(request), request, deps);

    expect(taken).toMatchObject({ kind: "refused", status: 413 });
    expect(read).toEqual([]);
  });

  it("answers a filled spam trap as sent, and passes nothing on", async () => {
    const { deps, delivered, read } = parts();
    const request = post({ ...ANSWERS, _hp: "bot" });
    const taken = await takeFormEntries(await parsed(request), request, deps);

    expect(taken).toMatchObject({ kind: "taken", outcome: { kind: "sent" } });
    expect(delivered).toEqual([]);
    expect(read).toEqual([]);
  });

  it("counts each send against the visitor's limit, refusing past it", async () => {
    const { deps, delivered } = parts();
    const send = async () => {
      const request = post(ANSWERS);
      return takeFormEntries(await parsed(request), request, deps);
    };
    for (let at = 0; at < FORM_SENDS_PER_MINUTE; at++) await send();
    expect(await send()).toMatchObject({
      kind: "taken",
      outcome: { kind: "error", retryAfter: expect.any(Number) },
    });
    expect(delivered).toHaveLength(FORM_SENDS_PER_MINUTE);
  });
});
