// @vitest-environment jsdom
/**
 * Where a form is placed, as the editor says it: "Used on N pages" with the
 * list, the pages named before Delete and before a live form leaves the
 * site (asked, never refused), and nothing at all where the site cannot say.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import {
  FormPagesCell,
  pagesCellText,
} from "./components/placements/FormPagesCell";
import { FormBuilderView } from "./FormBuilderView";

beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => undefined;
  Element.prototype.releasePointerCapture = () => undefined;
  Element.prototype.scrollIntoView = () => undefined;
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const answer = (status: number, body: unknown) =>
  Promise.resolve(
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    })
  );

const PLACED = {
  available: true,
  pages: [
    { collection: "pages", id: "p1", title: "Contact", published: true },
    { collection: "pages", id: "p2", title: "Careers", published: false },
  ],
  hidden: 0,
  complete: true,
};

/** The admin's routes, the placements answering `placements`. */
function server(placements: unknown) {
  return vi.fn((url: string) => {
    if (url.includes("/me/permissions"))
      return answer(200, { isSuperAdmin: true });
    if (url.includes("/builder-config")) {
      return answer(200, {
        slugs: { forms: "forms", submissions: "form-submissions" },
      });
    }
    if (url.includes("/form-submissions/entries")) {
      return answer(200, { items: [], meta: { total: 3 } });
    }
    if (url.includes("/placements")) return answer(200, placements);
    return answer(200, {});
  });
}

function view(placements: unknown) {
  vi.stubGlobal("fetch", server(placements));
  const user = userEvent.setup();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <FormBuilderView
        entryId="form-1"
        collectionSlug="forms"
        onDelete={vi.fn()}
        initialData={{
          name: "Contact",
          slug: "contact",
          status: "published",
          fields: [{ id: "f1", name: "email", label: "Email", type: "email" }],
        }}
      />
    </QueryClientProvider>
  );
  return user;
}

const bar = () => {
  const found = document.querySelector<HTMLElement>(
    '[data-slot="form-editor-bar"]'
  );
  if (found === null) throw new Error("No form editor bar");
  return found;
};

async function pickStatus(
  user: ReturnType<typeof userEvent.setup>,
  state: RegExp
) {
  await user.click(screen.getByRole("button", { name: /^Status:/ }));
  await user.click(await screen.findByRole("menuitemradio", { name: state }));
}

describe("the pages a form is on, in the editor", () => {
  it("says how many, and lists them with whether each is published", async () => {
    const user = view(PLACED);
    const link = await within(bar()).findByRole("button", {
      name: "Used on 2 pages",
    });
    await user.click(link);
    const contact = await screen.findByRole("link", { name: /Contact/ });
    expect(contact).toHaveAttribute("href", "/admin/collections/pages/p1");
    expect(contact.textContent).toContain("Published");
    expect(screen.getByRole("link", { name: /Careers/ }).textContent).toContain(
      "Draft"
    );
  });

  it("says at least, and how many it cannot name, while counting", async () => {
    const user = view({ ...PLACED, hidden: 1, complete: false });
    await user.click(
      await within(bar()).findByRole("button", {
        name: "Used on at least 3 pages",
      })
    );
    expect(
      await screen.findByText("And 1 more page you can't open.")
    ).toBeTruthy();
  });

  it("says nothing where the site cannot tell, or the form is on no page", async () => {
    view({ available: false });
    await within(bar()).findByRole("link", { name: "3 submissions" });
    expect(
      within(bar()).queryByRole("button", { name: /^Used on/ })
    ).toBeNull();
    cleanup();
    view({ ...PLACED, pages: [] });
    await within(bar()).findByRole("link", { name: "3 submissions" });
    expect(
      within(bar()).queryByRole("button", { name: /^Used on/ })
    ).toBeNull();
  });

  it("names the pages before Delete", async () => {
    const user = view(PLACED);
    await within(bar()).findByRole("button", { name: "Used on 2 pages" });
    await user.click(within(bar()).getByRole("button", { name: "More" }));
    await user.click(
      await screen.findByRole("menuitem", { name: "Delete form…" })
    );
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain(
      "This form is on 2 pages: “Contact” and “Careers”."
    );
    expect(dialog.textContent).toContain(
      "those pages show nothing where the form was until you remove it from them"
    );
    // Asked, never refused.
    expect(
      within(dialog).getByRole("button", { name: "Delete form" })
    ).toBeEnabled();
  });

  it("asks before a live form on pages moves to draft, and keeps it live if told", async () => {
    const user = view(PLACED);
    await within(bar()).findByRole("button", { name: "Used on 2 pages" });
    await pickStatus(user, /^Draft/);
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain("Move this form to draft?");
    expect(dialog.textContent).toContain("“Contact” and “Careers”");
    await user.click(
      within(dialog).getByRole("button", { name: "Keep it live" })
    );
    expect(
      screen.getByRole("button", { name: /^Status:/ }).textContent
    ).toContain("Live");

    await pickStatus(user, /^Closed/);
    const closing = await screen.findByRole("alertdialog");
    expect(closing.textContent).toContain("show its closed message");
    await user.click(
      within(closing).getByRole("button", { name: "Close form" })
    );
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: /^Status:/ }).textContent
      ).toContain("Closed")
    );
  });

  it("does not ask for a form on no page", async () => {
    const user = view({ ...PLACED, pages: [] });
    await within(bar()).findByRole("link", { name: "3 submissions" });
    await pickStatus(user, /^Draft/);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(
      screen.getByRole("button", { name: /^Status:/ }).textContent
    ).toContain("Draft");
  });
});

describe("the Forms list's Pages column", () => {
  it("says the count, a dash for none, and at least while counting", () => {
    expect(pagesCellText({ count: 2, complete: true })).toBe("2");
    expect(pagesCellText({ count: 0, complete: true })).toBe("—");
    expect(pagesCellText({ count: 4, complete: false })).toBe("at least 4");
    // No page builder: the column, declared with the plugin, says none.
    expect(pagesCellText(null)).toBe("—");
  });

  it("reads every row's count in one request", async () => {
    const fetch = vi.fn((url: string) =>
      answer(200, {
        available: true,
        counts: {
          a: { count: 2, complete: true },
          b: { count: 0, complete: true },
          c: { count: 1, complete: false },
        },
      }).then(response => {
        expect(url).toContain("ids=a,b,c");
        return response;
      })
    );
    vi.stubGlobal("fetch", fetch);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <FormPagesCell row={{ id: "a" }} />
        <FormPagesCell row={{ id: "b" }} />
        <FormPagesCell row={{ id: "c" }} />
      </QueryClientProvider>
    );
    expect(await screen.findByText("2")).toBeTruthy();
    expect(screen.getByText("—")).toBeTruthy();
    expect(screen.getByText("at least 1")).toBeTruthy();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
