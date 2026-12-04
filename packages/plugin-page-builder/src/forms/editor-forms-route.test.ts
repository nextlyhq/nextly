/**
 * The editor's form routes: the picker's list and the canvas's describe,
 * each read with the author's own access and nothing more.
 */
import type {
  FormAccess,
  FormDescription,
  FormListing,
  FormProvider,
} from "@nextlyhq/plugin-sdk/blocks";
import { describe, expect, it, vi } from "vitest";

import {
  authorAccess,
  describeEditorForm,
  editorFormsRoutes,
  listEditorForms,
} from "./editor-forms-route";
import { createFormProviders } from "./providers";

const AUTHOR = { id: "u1", email: "a@example.com" } as never;
const AS_AUTHOR: FormAccess = { as: "user", user: AUTHOR };

const QUOTE: FormDescription = {
  ref: "7",
  title: "Request a quote",
  fields: [{ name: "email", label: "Email", kind: "email", required: true }],
  submitText: "Send",
  afterSending: { kind: "message", message: "Thanks" },
  encoding: "urlencoded",
};

/** A provider whose forms each reader sees as `rows` says. */
function provider(
  rows: {
    listing: FormListing;
    asAuthor?: FormDescription | { unavailable: "closed" | "missing" };
    asVisitor?:
      | FormDescription
      | { unavailable: "closed" | "missing"; message?: string };
  }[],
  extra: Partial<FormProvider> = {}
): FormProvider {
  return {
    id: "forms",
    label: "Forms",
    list: vi.fn(async (access: FormAccess) =>
      access.as === "user" ? rows.map(row => row.listing) : []
    ),
    describe: vi.fn(async (ref: string, { access }: { access: FormAccess }) => {
      const row = rows.find(each => each.listing.ref === ref);
      if (row === undefined) return { unavailable: "missing" as const };
      return access.as === "public"
        ? (row.asVisitor ?? { unavailable: "missing" as const })
        : (row.asAuthor ?? { unavailable: "missing" as const });
    }),
    accept: async () => ({ kind: "failed" }),
    ...extra,
  };
}

function registered(...providers: FormProvider[]) {
  const set = createFormProviders();
  const service = set.start();
  for (const each of providers) service.register(each);
  return set;
}

describe("listing the forms an author may pick", () => {
  it("asks each provider as the author, and passes on what it lists", async () => {
    const forms = provider([
      {
        listing: {
          ref: "7",
          title: "Request a quote",
          state: "draft",
          editHref: "/admin/collections/forms/7",
        },
      },
    ]);
    const answer = await listEditorForms(registered(forms), AS_AUTHOR);

    expect(forms.list).toHaveBeenCalledWith(AS_AUTHOR);
    expect(answer).toEqual({
      providers: [
        {
          id: "forms",
          label: "Forms",
          forms: [
            {
              ref: "7",
              title: "Request a quote",
              state: "draft",
              editHref: "/admin/collections/forms/7",
            },
          ],
        },
      ],
    });
  });

  it("asks no provider when there is no one to read as", async () => {
    const forms = provider([]);
    expect(await listEditorForms(registered(forms), undefined)).toEqual({
      providers: [],
    });
    expect(forms.list).not.toHaveBeenCalled();
  });

  it("keeps a provider whose listing fails, with no forms", async () => {
    const failing = provider([], {
      list: async () => {
        throw new Error("down");
      },
    });
    expect(await listEditorForms(registered(failing), AS_AUTHOR)).toEqual({
      providers: [{ id: "forms", label: "Forms", forms: [] }],
    });
  });

  it("passes on only the listings that read as forms", async () => {
    const sloppy = provider([], {
      list: async () =>
        [
          null,
          { ref: "", title: "No reference", state: "draft" },
          { ref: "8", title: "Contact", state: "deleted" },
          { ref: "9", title: "Newsletter", state: "published" },
        ] as never,
    });
    // A provider's answer is outside input: parsed here, so the editor is
    // never handed an entry it cannot draw.
    expect(await listEditorForms(registered(sloppy), AS_AUTHOR)).toEqual({
      providers: [
        {
          id: "forms",
          label: "Forms",
          forms: [{ ref: "9", title: "Newsletter", state: "published" }],
        },
      ],
    });
  });

  it("lists nothing on a site with no provider", async () => {
    expect(await listEditorForms(registered(), AS_AUTHOR)).toEqual({
      providers: [],
    });
  });
});

describe("describing a picked form for the canvas", () => {
  const ask = (set: ReturnType<typeof registered>, ref = "7") =>
    describeEditorForm(set, { provider: "forms", ref }, AS_AUTHOR);

  it("draws a published form from the author's description", async () => {
    const forms = provider([
      {
        listing: { ref: "7", title: "Quote", state: "published" },
        asAuthor: QUOTE,
        asVisitor: QUOTE,
      },
    ]);
    expect(await ask(registered(forms))).toEqual({
      state: "published",
      drawing: QUOTE,
    });
    expect(forms.describe).toHaveBeenCalledWith("7", { access: AS_AUTHOR });
  });

  it("carries each field's width to the canvas, and leaves out one it cannot read", async () => {
    const widths = {
      ...QUOTE,
      fields: [
        { name: "first", label: "First name", kind: "text", width: "50%" },
        { name: "last", label: "Last name", kind: "text", width: "half" },
        { name: "email", label: "Email", kind: "email" },
      ],
    } as never;
    const forms = provider([
      {
        listing: { ref: "7", title: "Quote", state: "published" },
        asAuthor: widths,
        asVisitor: widths,
      },
    ]);
    const answer = await ask(registered(forms));
    // A width the canvas cannot read draws that field full width; the form
    // itself is still drawn.
    expect(answer).toMatchObject({ state: "published" });
    const drawn = (answer as { drawing: FormDescription }).drawing.fields;
    expect(drawn.map(field => field.width)).toEqual([
      "50%",
      undefined,
      undefined,
    ]);
  });

  it("carries every field property a provider describes, the choice extras included", async () => {
    // One field holding every property the description type names, so the
    // canvas draws a picked form as its page does.
    const whole: FormDescription = {
      ...QUOTE,
      fields: [
        {
          name: "colour",
          label: "Colour",
          kind: "radio",
          required: true,
          help: "Pick one",
          placeholder: "Choose…",
          defaultValue: "red",
          startEmpty: false,
          options: [
            {
              value: "red",
              label: "Red",
              description: "Warm",
              image: "media-red",
            },
            { value: "blue", label: "Blue", icon: "lucide:droplet" },
          ],
          layout: "2-columns",
          other: {
            label: "Something else",
            placeholder: "Please say",
            value: "__other",
            textName: "colour:other",
          },
          accept: "image/*",
          maxSize: 1024,
          maxFiles: 2,
          min: 1,
          max: 9,
          pattern: "[a-z]+",
          provider: { "shown-if": "x" },
          refusal: "Please say what your other answer is.",
          width: "50%",
        },
      ],
      // The words the block writes itself, in the form's language.
      words: {
        choose: "Elige…",
        required: "obligatorio",
        requiredNote: "Obligatorio",
        sent: "Gracias.",
        invalid: "Revisa las respuestas.",
        closed: "Cerrado.",
        error: "Algo ha fallado.",
        refused: "Revisa esta respuesta.",
      },
    };
    const forms = provider([
      {
        listing: { ref: "7", title: "Quote", state: "published" },
        asAuthor: whole,
        asVisitor: whole,
      },
    ]);
    expect(await ask(registered(forms))).toEqual({
      state: "published",
      drawing: whole,
    });
  });

  it("leaves out a choice extra it cannot read, and still draws the form", async () => {
    const odd = {
      ...QUOTE,
      fields: [
        {
          name: "colour",
          label: "Colour",
          kind: "radio",
          options: [{ value: "red", label: "Red", image: 42 }],
          layout: "diagonal",
          other: { label: "Other" },
        },
      ],
    } as never;
    const forms = provider([
      {
        listing: { ref: "7", title: "Quote", state: "published" },
        asAuthor: odd,
        asVisitor: odd,
      },
    ]);
    const answer = await ask(registered(forms));
    const [field] = (answer as { drawing: FormDescription }).drawing.fields;
    expect(field?.options).toEqual([{ value: "red", label: "Red" }]);
    expect(field?.layout).toBeUndefined();
    expect(field?.other).toBeUndefined();
  });

  it("refuses a description that doesn't read as a form", async () => {
    const broken = { ...QUOTE, fields: [null] } as never;
    const forms = provider([
      {
        listing: { ref: "7", title: "Quote", state: "published" },
        asAuthor: broken,
        asVisitor: broken,
      },
    ]);
    // A provider's answer is outside input: one the canvas can't draw is
    // refused here, and the route answers that the form couldn't be read.
    await expect(ask(registered(forms))).rejects.toThrow(/description/);
  });

  it("draws a draft, which only its author can read, and says it is one", async () => {
    const forms = provider([
      {
        listing: { ref: "7", title: "Quote", state: "draft" },
        asAuthor: QUOTE,
      },
    ]);
    expect(await ask(registered(forms))).toEqual({
      state: "draft",
      drawing: QUOTE,
    });
  });

  it("says a closed form is closed, with the words a visitor reads", async () => {
    const forms = provider([
      {
        listing: { ref: "7", title: "Quote", state: "published" },
        asAuthor: QUOTE,
        asVisitor: { unavailable: "closed", message: "Entries are closed." },
      },
    ]);
    expect(await ask(registered(forms))).toEqual({
      state: "closed",
      message: "Entries are closed.",
    });
  });

  it("reads each state from the form's own descriptions, never listing every form", async () => {
    const forms = provider([
      {
        listing: { ref: "1", title: "Quote", state: "published" },
        asAuthor: QUOTE,
        asVisitor: QUOTE,
      },
      {
        listing: { ref: "2", title: "Quote", state: "draft" },
        asAuthor: QUOTE,
      },
      {
        listing: { ref: "3", title: "Quote", state: "published" },
        asAuthor: QUOTE,
        asVisitor: { unavailable: "closed" },
      },
    ]);
    const set = registered(forms);
    expect((await ask(set, "1")).state).toBe("published");
    expect((await ask(set, "2")).state).toBe("draft");
    expect((await ask(set, "3")).state).toBe("closed");
    expect(forms.list).not.toHaveBeenCalled();
  });

  it("says a form the author cannot read, or that was deleted, is missing", async () => {
    const forms = provider([]);
    expect(await ask(registered(forms), "8")).toEqual({ state: "missing" });
  });

  it("says a form of a provider the site no longer has is missing", async () => {
    expect(await ask(registered())).toEqual({ state: "missing" });
  });

  it("asks no provider when there is no one to read as", async () => {
    const forms = provider([]);
    expect(
      await describeEditorForm(
        registered(forms),
        { provider: "forms", ref: "7" },
        undefined
      )
    ).toEqual({ state: "missing" });
    expect(forms.describe).not.toHaveBeenCalled();
  });
});

describe("the routes", () => {
  it("lists in the canonical list envelope", async () => {
    const routes = editorFormsRoutes(registered());
    const answer = await routes.list.handler(
      new Request("http://local.test/forms"),
      { user: AUTHOR } as never
    );
    const body = (await answer.json()) as {
      items?: unknown;
      meta?: { total?: unknown };
    };
    // `{ items, meta }`, as every list the API answers: no shape of its own.
    expect(Array.isArray(body.items)).toBe(true);
    expect(body.meta?.total).toBe(0);
    expect(body).not.toHaveProperty("providers");
  });

  it("are signed-in routes whose providers judge each caller", () => {
    const routes = editorFormsRoutes(registered());
    expect(routes.list).toMatchObject({ method: "GET", checksAccess: true });
    expect(routes.describe).toMatchObject({
      method: "GET",
      checksAccess: true,
    });
    expect(routes.list.path).not.toBe(routes.describe.path);
  });

  it("read as the caller, an API key's own scope included", () => {
    const scope = { kind: "api-key" } as never;
    expect(authorAccess({ user: AUTHOR, authenticatedScope: scope })).toEqual({
      as: "user",
      user: AUTHOR,
      authenticatedScope: scope,
    });
    expect(authorAccess({ user: null })).toBeUndefined();
  });

  it("answers a provider's failure as a failure, never as a deleted form", async () => {
    const failing = provider([], {
      describe: async () => {
        throw new Error("down");
      },
    });
    const response = await editorFormsRoutes(
      registered(failing)
    ).describe.handler(new Request("http://site/x?provider=forms&ref=7"), {
      user: AUTHOR,
    } as never);
    expect(response.status).toBe(502);
  });
});
