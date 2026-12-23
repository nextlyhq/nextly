// @vitest-environment jsdom
/**
 * "New ▾" beside the Components list's title, in the admin's New button's
 * place: New component, New header and New footer, each opening the create
 * form with "Use as" set to match (a component: Anywhere). Offered only to a
 * reader who may create components; for anyone else it draws nothing, as the
 * admin's own New button would.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const mayCreate = vi.hoisted(() => ({ value: true, asked: [] as string[] }));
vi.mock("@nextlyhq/plugin-sdk/client", () => ({
  useCan: (permission: string) => {
    mayCreate.asked.push(permission);
    return mayCreate.value;
  },
}));

const { NewComponentMenu } = await import("./NewComponentMenu");

beforeAll(() => {
  const proto = Element.prototype as unknown as Record<string, unknown>;
  proto.hasPointerCapture = () => false;
  proto.releasePointerCapture = () => {};
  proto.scrollIntoView = () => {};
});

afterEach(() => {
  cleanup();
  mayCreate.value = true;
  mayCreate.asked = [];
});

const CONTEXT = { userId: "u1", collection: "site-components" };

async function open(): Promise<void> {
  await act(async () => {
    fireEvent.pointerDown(screen.getByRole("button", { name: "New" }), {
      button: 0,
      ctrlKey: false,
      pointerType: "mouse",
    });
  });
}

describe("New ▾ on the Components list", () => {
  it("offers a component, a header and a footer, each opening the create form with Use as set", async () => {
    render(<NewComponentMenu context={CONTEXT} />);
    await open();
    const items = screen.getAllByRole("menuitem");
    expect(items.map(item => item.textContent)).toEqual([
      "New component",
      "New header",
      "New footer",
    ]);
    expect(
      items.map(
        item =>
          item.closest("a")?.getAttribute("href") ?? item.getAttribute("href")
      )
    ).toEqual([
      "/admin/collections/site-components/create",
      "/admin/collections/site-components/create?use-as=header",
      "/admin/collections/site-components/create?use-as=footer",
    ]);
  });

  it("asks whether the reader may create in the list's own collection", () => {
    render(<NewComponentMenu context={CONTEXT} />);
    expect(mayCreate.asked).toContain("create-site-components");
  });

  it("draws nothing for a reader who may not create components", () => {
    mayCreate.value = false;
    const { container } = render(<NewComponentMenu context={CONTEXT} />);
    expect(container.textContent).toBe("");
  });
});
