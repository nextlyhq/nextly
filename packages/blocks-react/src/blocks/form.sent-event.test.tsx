// @vitest-environment jsdom
/**
 * The event a Form sends once a send is accepted (`nextly:form-sent`), for a
 * site's analytics: dispatched on the form, bubbling to the document, once
 * per accepted send, and never for a refused, closed or failing one.
 *
 * Two ways a send ends: a script-run send on its own page, answered in
 * place; and a plain post, after which the browser arrives back at the page
 * through the receiver's redirect, at the form's sent fragment.
 */
import type { BlockNode } from "@nextlyhq/blocks-engine";
import { act, cleanup, render } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createStandaloneContext,
  type FormDrawing,
  type FormSendState,
  type PageForms,
} from "../context";
import { FORM_SENT_EVENT, onFormSent, type FormSentDetail } from "../index";

import { form, type FormProps } from "./form";

const DRAWING: FormDrawing = {
  ref: "contact",
  title: "Contact",
  fields: [{ name: "email", label: "Email", kind: "email" }],
  submitText: "Send",
  afterSending: { kind: "message", message: "Thanks." },
  encoding: "urlencoded",
};

/** Every event heard on the document, with the element it was sent on. */
let heard: { detail: FormSentDetail; target: EventTarget | null }[] = [];
const listen = (event: Event) => {
  heard.push({
    detail: (event as CustomEvent<FormSentDetail>).detail,
    target: event.target,
  });
};

beforeEach(() => {
  heard = [];
  document.addEventListener(FORM_SENT_EVENT, listen);
  window.history.replaceState(null, "", "/contact");
});

afterEach(() => {
  document.removeEventListener(FORM_SENT_EVENT, listen);
  cleanup();
  vi.restoreAllMocks();
});

/** The forms of a page, taking its posts itself where `answer` is given. */
function pageForms(answer?: FormSendState): PageForms {
  const forms: PageForms = {
    action: "/forms/send",
    document: "page:p1",
    returnTo: "/contact",
    describe: () => Promise.resolve(DRAWING),
  };
  if (answer === undefined) return forms;
  return {
    ...forms,
    send: { action: async () => answer, page: "/contact" },
  };
}

/** The Form block as a page draws it, mounted. */
async function drawn(
  forms: PageForms,
  props: FormProps = { form: { provider: "acme", ref: "contact" } },
  itemPosition?: string
): Promise<HTMLFormElement> {
  const node: BlockNode = {
    id: "f1",
    type: "core/form",
    version: 3,
    props: props as Record<string, unknown>,
  };
  const element = await form.render({
    props,
    node,
    ctx: {
      ...createStandaloneContext({ forms }),
      ...(itemPosition === undefined ? {} : { itemPosition }),
    },
    className: "nx-form",
    partClass: part => `nx-form__${part}`,
    renderSlot: () => null,
  });
  let mounted: HTMLElement | undefined;
  await act(async () => {
    mounted = render(element as ReactElement).container;
  });
  const drawnForm = mounted?.querySelector("form");
  if (!drawnForm) throw new Error("no form drawn");
  return drawnForm;
}

/** Send `drawnForm` with its script, and let the answer settle. */
async function send(drawnForm: HTMLFormElement): Promise<void> {
  drawnForm.noValidate = true;
  await act(async () => {
    drawnForm.requestSubmit();
    for (let turn = 0; turn < 5; turn++) {
      await new Promise(resolve => setTimeout(resolve, 0));
    }
  });
}

/** The browser's account of how the page was reached. */
function arrivedBy(type: string, redirectCount: number): void {
  vi.spyOn(performance, "getEntriesByType").mockImplementation(kind =>
    kind === "navigation"
      ? [{ type, redirectCount } as unknown as PerformanceEntry]
      : []
  );
}

describe("a send answered on its own page", () => {
  it("sends the event on the form once the send is accepted, before going on", async () => {
    let hashWhenHeard: string | undefined;
    document.addEventListener(
      FORM_SENT_EVENT,
      () => {
        hashWhenHeard = window.location.hash;
      },
      { once: true }
    );
    const drawnForm = await drawn(
      pageForms({ kind: "go", location: "#form-f1-sent", sent: true })
    );
    await send(drawnForm);

    expect(heard).toEqual([
      {
        detail: { block: "f1", form: { provider: "acme", ref: "contact" } },
        target: drawnForm,
      },
    ]);
    // Heard before the page moved to the form's message.
    expect(hashWhenHeard).toBe("");
    expect(window.location.hash).toBe("#form-f1-sent");
  });

  it("sends nothing for a refused send, or one closed or failing", async () => {
    const refused = await drawn(
      pageForms({
        kind: "refused",
        refused: [{ field: 0, name: "email", message: "No." }],
        answers: { email: ["x"] },
      })
    );
    await send(refused);
    cleanup();
    const failing = await drawn(
      pageForms({ kind: "go", location: "#form-f1-error" })
    );
    await send(failing);

    expect(heard).toEqual([]);
  });

  it("names a simple form by its block alone, and a list's copy by its entry", async () => {
    const simple = await drawn(
      pageForms({ kind: "go", location: "#form-f1-2-sent", sent: true }),
      { fields: [{ label: "Email", name: "email", type: "email" }] },
      "2"
    );
    await send(simple);

    expect(heard.map(each => each.detail)).toEqual([
      { block: "f1", item: "2" },
    ]);
  });
});

describe("a plain post, arriving back at the page", () => {
  it("sends the event once the receiver's redirect brings the page back at the sent message", async () => {
    window.history.replaceState(null, "", "/contact#form-f1-sent");
    arrivedBy("navigate", 1);
    const drawnForm = await drawn(pageForms());

    expect(heard).toEqual([
      {
        detail: { block: "f1", form: { provider: "acme", ref: "contact" } },
        target: drawnForm,
      },
    ]);
  });

  it("sends it on a form posting to its own page too, sent before its script ran", async () => {
    window.history.replaceState(null, "", "/contact#form-f1-sent");
    arrivedBy("navigate", 1);
    await drawn(pageForms(null));

    expect(heard).toHaveLength(1);
  });

  it("sends nothing on a reload, a move back, or an address opened as it is", async () => {
    window.history.replaceState(null, "", "/contact#form-f1-sent");
    for (const [type, redirects] of [
      ["reload", 1],
      ["back_forward", 1],
      ["navigate", 0],
    ] as const) {
      arrivedBy(type, redirects);
      await drawn(pageForms());
      cleanup();
      vi.restoreAllMocks();
    }

    expect(heard).toEqual([]);
  });

  it("sends nothing for another outcome, or another form's", async () => {
    arrivedBy("navigate", 1);
    for (const hash of ["#form-f1-error", "#form-f2-sent", ""]) {
      window.history.replaceState(null, "", `/contact${hash}`);
      await drawn(pageForms());
      cleanup();
    }

    expect(heard).toEqual([]);
  });
});

describe("onFormSent", () => {
  it("hands the listener each accepted send's detail and form, until stopped", async () => {
    const calls: [FormSentDetail, HTMLFormElement][] = [];
    const stop = onFormSent((detail, sentForm) => {
      calls.push([detail, sentForm]);
    });
    const drawnForm = await drawn(
      pageForms({ kind: "go", location: "#form-f1-sent", sent: true })
    );
    await send(drawnForm);
    stop();
    await send(drawnForm);

    expect(calls).toEqual([
      [{ block: "f1", form: { provider: "acme", ref: "contact" } }, drawnForm],
    ]);
  });
});
