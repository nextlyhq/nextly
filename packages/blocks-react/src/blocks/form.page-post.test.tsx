// @vitest-environment jsdom
/**
 * A form posting to its own page (`PageForms.send`), drawn in the browser
 * and sent with a script, as React's form actions send it: a refused send
 * draws, in place, a summary of every refused field at the top, focused,
 * each field's reason beside it, and every answer the visitor gave, except a
 * file's; any other outcome goes where the receiver's own answer goes.
 *
 * The same state reaches the form with no script through the page's answer
 * to the post (`useActionState`'s permalink), which the browser suite
 * covers with JavaScript off.
 */
import type { BlockNode } from "@nextlyhq/blocks-engine";
import { act, cleanup, render } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";

import {
  createStandaloneContext,
  type FormDrawing,
  type FormSendState,
  type PageForms,
} from "../context";

import { form, type FormProps } from "./form";

afterEach(cleanup);

/** A provider's form with a field of each kind a visitor fills. */
const DRAWING: FormDrawing = {
  ref: "contact",
  title: "Contact",
  fields: [
    { name: "token", label: "Token", kind: "hidden" },
    { name: "name", label: "Name", kind: "text", required: true },
    { name: "email", label: "Email", kind: "email", required: true },
    {
      name: "where",
      label: "Where",
      kind: "select",
      options: [
        { value: "north", label: "North" },
        { value: "south", label: "South" },
      ],
    },
    {
      name: "topic",
      label: "Topic",
      kind: "radio",
      options: [{ value: "sales", label: "Sales" }],
      other: { label: "Other", value: "other", textName: "topic-other" },
      refusal: "Say what the topic is.",
    },
    {
      name: "extras",
      label: "Extras",
      kind: "checkbox",
      options: [
        { value: "ham", label: "Ham" },
        { value: "egg", label: "Egg" },
      ],
    },
    {
      name: "agree",
      label: "I agree",
      kind: "checkbox",
      defaultValue: true,
    },
    { name: "message", label: "Message", kind: "textarea" },
  ],
  submitText: "Send",
  afterSending: { kind: "message", message: "Thanks." },
  encoding: "urlencoded",
};

/** What each send was given, and the state it answers with. */
function sender(answer: FormSendState) {
  const posts: [string, FormDataEntryValue][][] = [];
  const send = async (
    _previous: FormSendState,
    posted: FormData
  ): Promise<FormSendState> => {
    posts.push([...posted.entries()]);
    return answer;
  };
  return { send, posts };
}

/** The forms of a page that takes its posts itself. */
function pageForms(
  send: (p: FormSendState, d: FormData) => Promise<FormSendState>,
  drawing: FormDrawing = DRAWING
): PageForms {
  return {
    action: "/forms/send",
    document: "page:p1",
    returnTo: "/contact",
    describe: () => Promise.resolve(drawing),
    send: { action: send, page: "/contact" },
  };
}

/** The Form block, as a page draws it with `forms`. */
async function drawn(forms: PageForms): Promise<HTMLFormElement> {
  const node: BlockNode = {
    id: "f1",
    type: "core/form",
    version: 2,
    props: { form: { provider: "acme", ref: "contact" } },
  };
  const element = await form.render({
    props: node.props as FormProps,
    node,
    ctx: createStandaloneContext({ forms }),
    className: "nx-form",
    partClass: part => `nx-form__${part}`,
    // A Form has no slots.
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

/** Send `drawnForm` as the visitor would, and let the answer settle. */
async function send(drawnForm: HTMLFormElement): Promise<void> {
  // Past the browser's own checks: the answers here are the server's to
  // refuse.
  drawnForm.noValidate = true;
  await act(async () => {
    drawnForm.requestSubmit();
    // The action runs in a transition, its answer a few turns later.
    for (let turn = 0; turn < 5; turn++) {
      await new Promise(resolve => setTimeout(resolve, 0));
    }
  });
}

/** The control named `name` in `drawnForm`. */
function named<T extends Element>(
  drawnForm: HTMLFormElement,
  selector: string
): T {
  const found = drawnForm.querySelector<T>(selector);
  if (found === null) throw new Error(`nothing matches ${selector}`);
  return found;
}

const REFUSED: FormSendState = {
  kind: "refused",
  refused: [
    { field: 2, name: "email", message: "Enter an email address." },
    { field: 4, name: "topic", message: "An answer is needed." },
  ],
  answers: {
    name: ["Ada"],
    email: ["not-an-email"],
    where: ["south"],
    topic: ["other"],
    "topic-other": [""],
    extras: ["egg"],
    message: ["Line one"],
  },
};

describe("a form posting to its own page", () => {
  it("posts to the page, not the receiver, and says a script sent it", async () => {
    const { send: action, posts } = sender(null);
    const drawnForm = await drawn(pageForms(action));
    expect(drawnForm.getAttribute("action")).not.toBe("/forms/send");

    await send(drawnForm);
    const names = posts[0]?.map(([name]) => name) ?? [];
    expect(names).toContain("_script");
    expect(names).toContain("_form");
    expect(names).toContain("_node");
  });

  it("draws every refused field's reason beside it, and a summary of them all, focused", async () => {
    const drawnForm = await drawn(pageForms(sender(REFUSED).send));
    expect(drawnForm.querySelector("[data-nx-form-problems]")).toBeNull();

    await send(drawnForm);
    const summary = named<HTMLElement>(drawnForm, "#form-f1-invalid");
    expect(document.activeElement).toBe(summary);
    const links = [...summary.querySelectorAll("a")].map(link => [
      link.getAttribute("href"),
      link.textContent,
    ]);
    expect(links).toEqual([
      ["#f1-field-2", "Email: Enter an email address."],
      // The field's own refusal words come first.
      ["#f1-field-4-0", "Topic: Say what the topic is."],
    ]);
    // Each link moves to a control the form draws.
    for (const [href] of links) {
      expect(drawnForm.querySelector(href ?? "")).not.toBeNull();
    }

    const email = named<HTMLInputElement>(drawnForm, "#f1-field-2");
    expect(email.getAttribute("aria-invalid")).toBe("true");
    const reasonId = "form-f1-invalid-2";
    expect(email.getAttribute("aria-describedby")?.split(" ")).toContain(
      reasonId
    );
    expect(named(drawnForm, `#${reasonId}`).textContent).toBe(
      "Enter an email address."
    );
    const topic = named<HTMLFieldSetElement>(drawnForm, "fieldset");
    expect(topic.getAttribute("aria-invalid")).toBe("true");
    expect(named(drawnForm, "#form-f1-invalid-4").textContent).toBe(
      "Say what the topic is."
    );
    // A field not refused is not marked.
    const name = named<HTMLInputElement>(drawnForm, "#f1-field-1");
    expect(name.hasAttribute("aria-invalid")).toBe(false);
    expect(drawnForm.querySelector("#form-f1-invalid-1")).toBeNull();
  });

  it("keeps every answer the visitor gave, a hidden field's never", async () => {
    const drawnForm = await drawn(pageForms(sender(REFUSED).send));
    await send(drawnForm);
    const value = (selector: string) =>
      named<HTMLInputElement>(drawnForm, selector).value;
    const ticked = (selector: string) =>
      named<HTMLInputElement>(drawnForm, selector).checked;

    expect(value('[name="name"]')).toBe("Ada");
    expect(value('[name="email"]')).toBe("not-an-email");
    expect(named<HTMLSelectElement>(drawnForm, '[name="where"]').value).toBe(
      "south"
    );
    expect(ticked('[name="topic"][value="other"]')).toBe(true);
    expect(ticked('[name="topic"][value="sales"]')).toBe(false);
    expect(value('[name="topic-other"]')).toBe("");
    expect(ticked('[name="extras"][value="egg"]')).toBe(true);
    expect(ticked('[name="extras"][value="ham"]')).toBe(false);
    // Ticked by default, and left unticked in the post: kept unticked.
    expect(ticked('[name="agree"]')).toBe(false);
    expect(
      named<HTMLTextAreaElement>(drawnForm, '[name="message"]').value
    ).toBe("Line one");
    expect(value('[name="token"]')).toBe("");
  });

  it("reads only the answers the post sent, never a name every object inherits", async () => {
    // A lone checkbox left unticked sends nothing, so its name is not among
    // the answers; a name such as `constructor` must still read as none.
    const inherited: FormDrawing = {
      ...DRAWING,
      fields: [
        ...DRAWING.fields,
        { name: "constructor", label: "Builder", kind: "checkbox" },
        { name: "toString", label: "Note", kind: "text" },
      ],
    };
    const drawnForm = await drawn(pageForms(sender(REFUSED).send, inherited));
    await send(drawnForm);

    expect(named(drawnForm, "#form-f1-invalid")).not.toBeNull();
    expect(
      named<HTMLInputElement>(drawnForm, '[name="constructor"]').checked
    ).toBe(false);
    expect(named<HTMLInputElement>(drawnForm, '[name="toString"]').value).toBe(
      ""
    );
  });

  it("draws a visitor's answers as text, never as markup", async () => {
    const hostile = '"><img src=x onerror="alert(1)"><script>alert(2)</script>';
    const drawnForm = await drawn(
      pageForms(
        sender({
          kind: "refused",
          refused: [{ field: 1, name: "name", message: hostile }],
          answers: { name: [hostile], message: [hostile] },
        }).send
      )
    );
    await send(drawnForm);

    expect(named<HTMLInputElement>(drawnForm, '[name="name"]').value).toBe(
      hostile
    );
    expect(
      named<HTMLTextAreaElement>(drawnForm, '[name="message"]').value
    ).toBe(hostile);
    expect(drawnForm.querySelector("img")).toBeNull();
    expect(drawnForm.querySelector("script")).toBeNull();
    expect(named(drawnForm, "#form-f1-invalid-1").textContent).toBe(hostile);
  });

  it("goes where the receiver's answer goes once sent: the form's own message", async () => {
    const drawnForm = await drawn(
      pageForms(sender({ kind: "go", location: "#form-f1-sent" }).send)
    );
    await send(drawnForm);
    expect(window.location.hash).toBe("#form-f1-sent");
  });

  it("posts to the receiver, as before, where the page can't take its post", async () => {
    const { send: action } = sender(null);
    const withoutSend: PageForms = { ...pageForms(action) };
    delete (withoutSend as { send?: unknown }).send;
    const receiverForm = await drawn(withoutSend);
    expect(receiverForm.getAttribute("action")).toBe("/forms/send");
    // Its refusal is still the one the address names.
    expect(receiverForm.querySelector("#form-f1-invalid")).not.toBeNull();
  });

  it("posts a form with a file field to the receiver, which reads files under the form's limits", async () => {
    const { send: action } = sender(null);
    const withFile: FormDrawing = {
      ...DRAWING,
      fields: [...DRAWING.fields, { name: "cv", label: "CV", kind: "file" }],
    };
    const fileForm = await drawn(pageForms(action, withFile));
    expect(fileForm.getAttribute("action")).toBe("/forms/send");
  });
});
