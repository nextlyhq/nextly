// @vitest-environment jsdom
/**
 * A hidden field whose provider's script draws beside it (a bot check's
 * widget, its notice) gets an empty room right after it, and React leaves
 * the room's inside alone when it hydrates the form: a script that draws
 * there before hydration makes no mismatch, where a node it added beside the
 * field would.
 */
import type { BlockNode } from "@nextlyhq/blocks-engine";
import { act } from "@testing-library/react";
import type { ReactElement } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";

import {
  createStandaloneContext,
  type FormDrawing,
  type PageForms,
} from "../context";

import { form, type FormProps } from "./form";

const DRAWING: FormDrawing = {
  ref: "contact",
  title: "Contact",
  fields: [
    { name: "email", label: "Email", kind: "email" },
    {
      name: "cf-turnstile-response",
      label: "Bot check",
      kind: "hidden",
      scriptRoom: true,
      provider: { "forms-bot-check": "turnstile", "forms-site-key": "k" },
    },
  ],
  submitText: "Send",
  afterSending: { kind: "message", message: "Thanks." },
  encoding: "urlencoded",
};

const FORMS: PageForms = {
  action: "/forms/send",
  document: "page:p1",
  returnTo: "/contact",
  describe: () => Promise.resolve(DRAWING),
};

async function element(): Promise<ReactElement> {
  const props: FormProps = { form: { provider: "acme", ref: "contact" } };
  const node: BlockNode = {
    id: "f1",
    type: "core/form",
    version: 3,
    props: props as Record<string, unknown>,
  };
  return (await form.render({
    props,
    node,
    ctx: createStandaloneContext({ forms: FORMS }),
    className: "nx-form",
    partClass: part => `nx-form__${part}`,
    renderSlot: () => null,
  })) as ReactElement;
}

/**
 * The form as the server sends it, `script` run on it before React hydrates
 * it, then hydrated: what React could not hydrate.
 */
async function hydratedAfter(
  script: (container: HTMLElement) => void
): Promise<{ container: HTMLElement; errors: unknown[] }> {
  const drawn = await element();
  const container = document.createElement("div");
  container.innerHTML = renderToString(drawn);
  document.body.append(container);
  script(container);
  const errors: unknown[] = [];
  await act(async () => {
    hydrateRoot(container, drawn, {
      onRecoverableError: error => errors.push(error),
    });
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  return { container, errors };
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("a hidden field whose provider's script draws beside it", () => {
  it("is followed by an empty room for the script", async () => {
    const container = document.createElement("div");
    container.innerHTML = renderToString(await element());
    const input = container.querySelector(
      'input[name="cf-turnstile-response"]'
    );
    const room = input?.nextElementSibling;
    expect(room?.hasAttribute("data-nx-form-script-room")).toBe(true);
    expect(room?.innerHTML).toBe("");
  });

  it("hydrates with the script's widget already drawn in the room", async () => {
    const { container, errors } = await hydratedAfter(page => {
      const widget = document.createElement("div");
      widget.id = "widget";
      page.querySelector("[data-nx-form-script-room]")?.append(widget);
    });
    expect(errors).toEqual([]);
    expect(
      container.querySelector("[data-nx-form-script-room] > #widget")
    ).not.toBeNull();
  });

  // The control: the mismatch the room prevents, so the case above can fail.
  it("would not hydrate with a node the script added beside the field", async () => {
    const { errors } = await hydratedAfter(page => {
      page
        .querySelector('input[name="cf-turnstile-response"]')
        ?.after(document.createElement("span"));
    });
    expect(errors.length).toBeGreaterThan(0);
  });
});
