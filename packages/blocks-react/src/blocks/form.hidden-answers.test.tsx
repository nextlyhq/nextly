// @vitest-environment jsdom
/**
 * A hidden answer a provider's script fills in the browser (a browser token,
 * a value read from the page) keeps what the script put there when React
 * draws the form again: a router refresh, or the page coming back from the
 * server with the same form. A hidden input React owned the value of would
 * be set back to empty, and the send would go without it.
 */
import type { BlockNode } from "@nextlyhq/blocks-engine";
import { act, cleanup, render } from "@testing-library/react";
import type { ReactElement } from "react";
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
      name: "nextly-browser-token",
      label: "Browser token",
      kind: "hidden",
      provider: { "forms-browser-token": "" },
    },
  ],
  submitText: "Send",
  afterSending: { kind: "message", message: "Thanks." },
  encoding: "urlencoded",
};

/** The page's forms, posting to the page itself where `sends`. */
function pageForms(sends: boolean): PageForms {
  return {
    action: "/forms/send",
    document: "page:p1",
    returnTo: "/contact",
    describe: () => Promise.resolve(DRAWING),
    ...(sends ? { send: { action: async () => null, page: "/contact" } } : {}),
  };
}

/** The form, as the server draws it, each time a new tree. */
async function drawn(sends: boolean): Promise<ReactElement> {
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
    ctx: createStandaloneContext({ forms: pageForms(sends) }),
    className: "nx-form",
    partClass: part => `nx-form__${part}`,
    renderSlot: () => null,
  })) as ReactElement;
}

afterEach(() => {
  cleanup();
});

describe("a hidden answer the provider's script fills", () => {
  for (const sends of [false, true]) {
    it(`keeps its value when React draws the form again${sends ? ", posting to its own page" : ""}`, async () => {
      let view: ReturnType<typeof render> | undefined;
      const first = await drawn(sends);
      await act(async () => {
        view = render(first);
      });
      const token = () =>
        view?.container.querySelector(
          'input[name="nextly-browser-token"]'
        ) as HTMLInputElement;
      // The script fills it, as the browser token's does.
      token().value = "browser-1";

      // The form drawn again from a fresh tree, as a router refresh draws it.
      const again = await drawn(sends);
      await act(async () => {
        view?.rerender(again);
      });

      expect(token().value).toBe("browser-1");
    });
  }

  it("starts empty, with no value of the server's", async () => {
    let view: ReturnType<typeof render> | undefined;
    const first = await drawn(false);
    await act(async () => {
      view = render(first);
    });
    const input = view?.container.querySelector(
      'input[name="nextly-browser-token"]'
    ) as HTMLInputElement;
    expect(input.value).toBe("");
    expect(input.type).toBe("hidden");
  });
});
