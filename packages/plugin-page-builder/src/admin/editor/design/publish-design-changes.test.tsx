// @vitest-environment jsdom
/**
 * "Publish design changes": the button with its count, the list with each
 * change's old and new value, discarding one and all, and a publish someone
 * else's change refused. Drawn over the list a real read makes
 * (`designChangeItems`), so what the rows say is what the editor would show.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { FONT_ROLE_WORDS } from "@nextlyhq/builder/shell";

import {
  draftedChanges,
  FONT_ROLE_NAMES,
  NO_DESIGN_CHANGES,
  type EditorSiteStyle,
} from "../../../site-style-drafts";

import {
  designChangeItems,
  SETTLE_FAILED,
  type DesignChanges,
} from "./design-changes";
import {
  DESIGN_CHANGES_WORDS,
  PublishDesignChangesView,
} from "./publish-design-changes";

afterEach(cleanup);

const brand = (light: string) => ({
  id: "brand",
  name: "color.brand",
  label: "Brand color",
  kind: "color",
  values: { light },
});
const headings = (light: string) => ({
  name: "font.heading",
  kind: "font",
  values: { light },
});

const at = "2026-12-15T05:00:00.000Z";

/** The published site: its brand color stored, its headings font the code's. */
const published = {
  tokens: {
    tokens: [brand("#2563EB")],
    siteText: { h1: { fontSize: "48px" } },
  },
  fonts: null,
  classes: null,
};

/** The code's tier: the headings font the site took from it. */
const defaults = { tokens: { tokens: [headings("Inter")] } };

/** The editor's read once the brand color, the headings font and H1 changed. */
function read(): EditorSiteStyle {
  const sections = {
    tokens: {
      tokens: [brand("#1D4ED8"), headings("Bebas Neue")],
      siteText: { h1: { fontSize: "56px" } },
    },
    fonts: null,
    classes: null,
  };
  return {
    ...sections,
    breakpoints: null,
    designChanges: draftedChanges(NO_DESIGN_CHANGES, {
      before: published,
      after: sections,
      by: "u1",
      at,
    }),
  };
}

function changesOf(over: Partial<DesignChanges> = {}): DesignChanges {
  return {
    items: designChangeItems(read(), defaults as never),
    mayChange: true,
    settle: vi.fn(async () => []),
    publish: vi.fn(async () => undefined),
    discard: vi.fn(async () => undefined),
    ...over,
  };
}

/** Opens the list and waits for it to be read again, answering its rows. */
async function openList(): Promise<HTMLElement[]> {
  fireEvent.click(
    screen.getByRole("button", { name: /Publish design changes/ })
  );
  await waitFor(() =>
    expect(document.querySelector('[aria-busy="true"]')).toBeNull()
  );
  await act(async () => {
    await Promise.resolve();
  });
  return screen.getAllByRole("listitem");
}

describe("the names a change is listed by", () => {
  it("names the font roles as the Type tab does", () => {
    expect(FONT_ROLE_NAMES["font.body"]).toBe(FONT_ROLE_WORDS.body);
    expect(FONT_ROLE_NAMES["font.heading"]).toBe(FONT_ROLE_WORDS.heading);
  });
});

describe("Publish design changes", () => {
  it("shows with the number of changes waiting, and not at all while none waits", () => {
    const { rerender } = render(
      <PublishDesignChangesView changes={changesOf()} />
    );
    expect(
      screen.getByRole("button", { name: "Publish design changes · 3" })
    ).toBeTruthy();
    rerender(<PublishDesignChangesView changes={changesOf({ items: [] })} />);
    expect(
      screen.queryByRole("button", { name: /Publish design changes/ })
    ).toBeNull();
  });

  it("lists each change with its old and new value, the code's value where the site had none", async () => {
    render(<PublishDesignChangesView changes={changesOf()} />);
    await openList();
    const row = (key: string) =>
      document.querySelector(`[data-design-change="${key}"]`)?.textContent;
    expect(row("token:brand")).toBe("Brand color#2563EB#1D4ED8Discard");
    // The headings font came from the code: its old value is the code's.
    expect(row("token:font.heading")).toBe(
      "Headings fontInterBebas NeueDiscard"
    );
    expect(row("text:h1")).toBe("Heading 1 textFont size48px56pxDiscard");
    expect(screen.getByText(DESIGN_CHANGES_WORDS.hint)).toBeTruthy();
  });

  it("discards one change, naming it", async () => {
    const changes = changesOf();
    render(<PublishDesignChangesView changes={changes} />);
    await openList();
    fireEvent.click(
      screen.getByRole("button", { name: "Discard the change to Brand color" })
    );
    await waitFor(() => expect(changes.discard).toHaveBeenCalledTimes(1));
    const [discarded] = vi.mocked(changes.discard).mock.calls[0] ?? [];
    expect(discarded?.map(item => item.key)).toEqual(["token:brand"]);
  });

  it("discards all of them only once asked again", async () => {
    const changes = changesOf();
    render(<PublishDesignChangesView changes={changes} />);
    await openList();
    fireEvent.click(screen.getByRole("button", { name: "Discard all" }));
    expect(changes.discard).not.toHaveBeenCalled();
    expect(
      screen.getByText(DESIGN_CHANGES_WORDS.discardAllAsk(3))
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Discard all" }));
    await waitFor(() => expect(changes.discard).toHaveBeenCalledTimes(1));
    expect(vi.mocked(changes.discard).mock.calls[0]?.[0]).toHaveLength(3);
  });

  it("publishes every change listed", async () => {
    const changes = changesOf();
    render(<PublishDesignChangesView changes={changes} />);
    await openList();
    fireEvent.click(screen.getByRole("button", { name: "Publish 3 changes" }));
    await waitFor(() => expect(changes.publish).toHaveBeenCalledTimes(1));
    expect(
      vi
        .mocked(changes.publish)
        .mock.calls[0]?.[0].map(item => item.key)
        .sort()
    ).toEqual(["text:h1", "token:brand", "token:font.heading"]);
  });

  it("says why a publish was refused, naming who changed the value", async () => {
    const refusal =
      "Brand color was changed by Ana Ruiz after you opened this list, so nothing was published. Open the list again to see the change.";
    const changes = changesOf({
      publish: vi.fn(async () => {
        throw new Error(refusal);
      }),
    });
    render(<PublishDesignChangesView changes={changes} />);
    await openList();
    fireEvent.click(screen.getByRole("button", { name: "Publish 3 changes" }));
    expect((await screen.findByRole("alert")).textContent).toBe(refusal);
  });

  it("shows the list without its buttons to someone who may not change the design", async () => {
    render(
      <PublishDesignChangesView changes={changesOf({ mayChange: false })} />
    );
    const rows = await openList();
    expect(rows).toHaveLength(3);
    expect(within(rows[0] as HTMLElement).queryByRole("button")).toBeNull();
    expect(
      screen.queryByRole("button", { name: /Publish \d changes/ })
    ).toBeNull();
    expect(screen.getByText(DESIGN_CHANGES_WORDS.readOnly)).toBeTruthy();
  });
});

describe("opening the list", () => {
  it("offers nothing to publish or discard until every held save is written and read again", async () => {
    let done!: () => void;
    const changes = changesOf({
      settle: vi.fn(
        () =>
          new Promise<never[]>(resolve => {
            done = () => resolve([]);
          })
      ),
    });
    render(<PublishDesignChangesView changes={changes} />);
    fireEvent.click(
      screen.getByRole("button", { name: /Publish design changes/ })
    );
    expect(
      (
        screen.getByRole("button", {
          name: "Publish 3 changes",
        }) as HTMLButtonElement
      ).disabled
    ).toBe(true);
    expect(
      (
        screen.getByRole("button", {
          name: "Discard the change to Brand color",
        }) as HTMLButtonElement
      ).disabled
    ).toBe(true);
    done();
    await waitFor(() =>
      expect(
        (
          screen.getByRole("button", {
            name: "Publish 3 changes",
          }) as HTMLButtonElement
        ).disabled
      ).toBe(false)
    );
  });

  it("says when the list could not be read, acts on nothing, and reads again on Try again", async () => {
    let fail = true;
    const changes = changesOf({
      settle: vi.fn(async () => {
        if (fail) throw new Error("The site style could not be read.");
        return [];
      }),
    });
    render(<PublishDesignChangesView changes={changes} />);
    fireEvent.click(
      screen.getByRole("button", { name: /Publish design changes/ })
    );
    expect((await screen.findByRole("alert")).textContent).toBe(SETTLE_FAILED);
    // The earlier answer may lack the edit just saved: nothing acts on it.
    const publish = screen.getByRole("button", {
      name: "Publish 3 changes",
    }) as HTMLButtonElement;
    const discardOne = screen.getByRole("button", {
      name: "Discard the change to Brand color",
    }) as HTMLButtonElement;
    expect(publish.disabled).toBe(true);
    expect(discardOne.disabled).toBe(true);
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(publish.disabled).toBe(false));
    expect(discardOne.disabled).toBe(false);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(changes.settle).toHaveBeenCalledTimes(2);
  });
});
