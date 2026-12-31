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
  layouts: [],
  hidden: 0,
  hiddenLayouts: 0,
  complete: true,
};

/** The same pages, and a footer the site default shows on every page. */
const IN_A_SET = {
  ...PLACED,
  layouts: [
    {
      collection: "layouts",
      id: "l1",
      title: "Main",
      published: true,
      siteDefault: true,
      editHref: "/admin/collections/layouts/l1/in-builder",
    },
  ],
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

function view(placements: unknown, client = new QueryClient()) {
  vi.stubGlobal("fetch", server(placements));
  const user = userEvent.setup();
  render(
    <QueryClientProvider client={client}>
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
      name: /Used on 2 pages$/,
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
        name: /Used on at least 3 pages$/,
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
    await within(bar()).findByRole("button", { name: /Used on 2 pages$/ });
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
    await within(bar()).findByRole("button", { name: /Used on 2 pages$/ });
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

  it("reads where the form is again each time the editor opens", async () => {
    // As the admin's own client holds answers: fresh for five minutes.
    const client = new QueryClient({
      defaultOptions: { queries: { staleTime: 5 * 60_000 } },
    });
    view(PLACED, client);
    await within(bar()).findByRole("button", { name: /Used on 2 pages$/ });
    cleanup();
    // The author placed it on a third page meanwhile.
    const third = {
      collection: "pages",
      id: "p3",
      title: "Jobs",
      published: true,
    };
    view({ ...PLACED, pages: [...PLACED.pages, third] }, client);
    expect(
      await within(bar()).findByRole("button", { name: /Used on 3 pages$/ })
    ).toBeTruthy();
  });

  it("lists a Single placing it by its label, opening the Single", async () => {
    const homepage = {
      collection: "home",
      id: null,
      title: "Homepage",
      published: true,
      single: true,
    };
    const user = view({ ...PLACED, pages: [homepage] });
    await user.click(
      await within(bar()).findByRole("button", { name: /Used on 1 page$/ })
    );
    const link = await screen.findByRole("link", { name: /Homepage/ });
    expect(link).toHaveAttribute("href", "/admin/singles/home");
    expect(link.textContent).toContain("Published");
  });

  it("lists a header & footer placing it apart from the pages, the default said", async () => {
    const user = view(IN_A_SET);
    const link = await within(bar()).findByRole("button", {
      name: /Used on 2 pages \+ header & footer/,
    });
    // Where the full words don't fit the bar, a compact form keeps Save on
    // it, and the button is named by what it shows (both are in the DOM; CSS
    // shows one).
    expect(link.textContent).toContain("On 2 pages +1");
    expect(link.getAttribute("aria-label")).toBeNull();
    // A screen reader still hears the full words, as the button's description.
    expect(link).toHaveAccessibleDescription(
      "Used on 2 pages + header & footer"
    );
    await user.click(link);
    expect(
      await screen.findByText("Used on 2 pages + header & footer", {
        selector: "p",
      })
    ).toBeTruthy();
    const main = await screen.findByRole("link", { name: /Main/ });
    expect(main).toHaveAttribute(
      "href",
      "/admin/collections/layouts/l1/in-builder"
    );
    expect(main.textContent).toContain("Site default");
  });

  it("names the header & footer before Delete, and says every default page shows it", async () => {
    const user = view(IN_A_SET);
    await within(bar()).findByRole("button", {
      name: /Used on 2 pages \+ header & footer/,
    });
    await user.click(within(bar()).getByRole("button", { name: "More" }));
    await user.click(
      await screen.findByRole("menuitem", { name: "Delete form…" })
    );
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain(
      "This form is on 2 pages, “Contact” and “Careers”, and in the header & footer “Main” (the site default). Every page that follows the site default shows it."
    );
    expect(dialog.textContent).toContain(
      "every page showing it shows nothing where the form was until you remove it where it's placed"
    );
  });

  it("asks before a form only in a header & footer moves to draft", async () => {
    const user = view({ ...IN_A_SET, pages: [] });
    await within(bar()).findByRole("button", {
      name: /Used in the header & footer/,
    });
    await pickStatus(user, /^Draft/);
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain(
      "This form is in the header & footer “Main” (the site default)."
    );
    expect(dialog.textContent).toContain(
      "While it's a draft, every page showing it shows nothing where the form was."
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
    const cell = (count: number, layouts: number, complete = true) =>
      pagesCellText({ count, layouts, complete });
    expect(cell(2, 0)).toBe("2");
    expect(cell(0, 0)).toBe("—");
    expect(cell(4, 0, false)).toBe("at least 4");
    // A header & footer is not folded into the page count.
    expect(cell(2, 1)).toBe("2 + header & footer");
    expect(cell(0, 1)).toBe("header & footer");
    expect(cell(1, 2)).toBe("1 + 2 headers & footers");
    // Still counting: none found yet is not none.
    expect(cell(0, 0, false)).toBe("at least 0");
    expect(cell(0, 1, false)).toBe("at least 0 + header & footer");
    // No page builder: the column, declared with the plugin, says none.
    expect(pagesCellText(null)).toBe("—");
  });

  it("reads the counts again each time the list opens", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { staleTime: 5 * 60_000 } },
    });
    const counted = (count: number) =>
      vi.fn(() =>
        answer(200, {
          available: true,
          counts: { a: { count, layouts: 0, complete: true } },
        })
      );
    vi.stubGlobal("fetch", counted(1));
    render(
      <QueryClientProvider client={client}>
        <FormPagesCell row={{ id: "a" }} />
      </QueryClientProvider>
    );
    expect(await screen.findByText("1")).toBeTruthy();
    cleanup();
    vi.stubGlobal("fetch", counted(2));
    render(
      <QueryClientProvider client={client}>
        <FormPagesCell row={{ id: "a" }} />
      </QueryClientProvider>
    );
    expect(await screen.findByText("2")).toBeTruthy();
  });

  it("reads every row's count in one request", async () => {
    const fetch = vi.fn((url: string) =>
      answer(200, {
        available: true,
        counts: {
          a: { count: 2, layouts: 0, complete: true },
          b: { count: 0, layouts: 0, complete: true },
          c: { count: 1, layouts: 0, complete: false },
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
