// @vitest-environment jsdom
/**
 * The design changes a refused screen-size change waits on, in its step:
 * what it says, its two actions, and when it shows. Drawn over the list a
 * real read makes (`designChangeItems`), so the rows say what Settings would.
 */
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  draftedChanges,
  NO_DESIGN_CHANGES,
  type EditorSiteStyle,
} from "../../../site-style-drafts";
import {
  designChangeItems,
  SETTLE_FAILED,
  type DesignChanges,
} from "../design/design-changes";
import { DESIGN_CHANGES_WORDS } from "../design/publish-design-changes";

import {
  WAITING_DESIGN_CHANGES_WORDS,
  WaitingDesignChangesView,
} from "./waiting-design-changes";

afterEach(cleanup);

const at = "2026-12-15T05:00:00.000Z";

const brand = (light: string) => ({
  id: "brand",
  name: "color.brand",
  label: "Brand color",
  kind: "color",
  values: { light },
});
const card = (padding: string) => ({
  id: "card",
  slug: "card",
  label: "Card",
  orderIndex: 0,
  styles: { base: { padding } },
});

/** The editor's read once the brand color and, with `style`, the Card style changed. */
function read(style: boolean): EditorSiteStyle {
  const before = {
    tokens: { tokens: [brand("#2563EB")] },
    fonts: null,
    classes: [card("16px")],
  };
  const sections = {
    tokens: { tokens: [brand("#1D4ED8")] },
    fonts: null,
    classes: [card(style ? "24px" : "16px")],
  };
  return {
    ...sections,
    breakpoints: null,
    designChanges: draftedChanges(NO_DESIGN_CHANGES, {
      before,
      after: sections,
      by: "u1",
      at,
    }),
  };
}

function changesOf(
  over: Partial<DesignChanges> = {},
  style = true
): DesignChanges {
  return {
    items: designChangeItems(read(style), undefined),
    mayChange: true,
    settle: vi.fn(async () => []),
    publish: vi.fn(async () => undefined),
    discard: vi.fn(async () => undefined),
    ...over,
  };
}

/** Draws the block and waits for its opening read to be made. */
async function draw(
  changes: DesignChanges,
  onDone: () => void = () => {}
): Promise<void> {
  render(
    <WaitingDesignChangesView
      changes={changes}
      again={WAITING_DESIGN_CHANGES_WORDS.saveAgain}
      onDone={onDone}
    />
  );
  await waitFor(() =>
    expect(
      (
        screen.queryByRole("button", {
          name: WAITING_DESIGN_CHANGES_WORDS.publish,
        }) as HTMLButtonElement | null
      )?.disabled
    ).toBe(false)
  );
}

describe("the design changes a refused screen-size change waits on", () => {
  it("names each waiting change with its old and new value, and what to do", async () => {
    const changes = changesOf();
    await draw(changes);
    expect(changes.settle).toHaveBeenCalledTimes(1);
    expect(
      screen.getByText("These 2 design changes aren't published yet:")
    ).toBeTruthy();
    const row = (key: string) =>
      document.querySelector(`[data-design-change="${key}"]`)?.textContent;
    expect(row("token:brand")).toBe("Brand color#2563EB#1D4ED8");
    expect(row("style:card")).toContain("Card");
    expect(
      screen.getByText(
        "Publish or discard them here, then save the screen sizes again."
      )
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Publish design changes" })
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Discard" })).toBeTruthy();
  });

  it("acts on nothing until its opening read has answered", async () => {
    let answer: () => void = () => {};
    const changes = changesOf({
      settle: vi.fn(
        () =>
          new Promise<readonly never[]>(resolve => {
            answer = () => resolve([]);
          })
      ),
    });
    render(
      <WaitingDesignChangesView
        changes={changes}
        again={WAITING_DESIGN_CHANGES_WORDS.saveAgain}
        onDone={() => {}}
      />
    );
    const publish = screen.getByRole("button", {
      name: "Publish design changes",
    }) as HTMLButtonElement;
    expect(publish.disabled).toBe(true);
    fireEvent.click(publish);
    expect(changes.publish).not.toHaveBeenCalled();
    answer();
    await waitFor(() => expect(publish.disabled).toBe(false));
  });

  it("acts on nothing after a failed opening read, and reads again on Try again", async () => {
    let fail = true;
    const changes = changesOf({
      settle: vi.fn(async () => {
        if (fail) throw new Error("The site style could not be read.");
        return [];
      }),
    });
    render(
      <WaitingDesignChangesView
        changes={changes}
        again={WAITING_DESIGN_CHANGES_WORDS.saveAgain}
        onDone={() => {}}
      />
    );
    expect((await screen.findByRole("alert")).textContent).toBe(SETTLE_FAILED);
    const publish = screen.getByRole("button", {
      name: "Publish design changes",
    }) as HTMLButtonElement;
    const discard = screen.getByRole("button", {
      name: "Discard",
    }) as HTMLButtonElement;
    expect(publish.disabled).toBe(true);
    expect(discard.disabled).toBe(true);
    fireEvent.click(publish);
    expect(changes.publish).not.toHaveBeenCalled();
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(publish.disabled).toBe(false));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(changes.settle).toHaveBeenCalledTimes(2);
  });

  it("publishes every waiting change, then returns to the screen sizes", async () => {
    const changes = changesOf();
    const onDone = vi.fn();
    await draw(changes, onDone);
    fireEvent.click(
      screen.getByRole("button", { name: "Publish design changes" })
    );
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(
      vi
        .mocked(changes.publish)
        .mock.calls[0]?.[0].map(item => item.key)
        .sort()
    ).toEqual(["style:card", "token:brand"]);
    expect(changes.discard).not.toHaveBeenCalled();
  });

  it("discards every waiting change only once asked again, then returns", async () => {
    const changes = changesOf();
    const onDone = vi.fn();
    await draw(changes, onDone);
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    expect(changes.discard).not.toHaveBeenCalled();
    expect(
      screen.getByText(DESIGN_CHANGES_WORDS.discardAllAsk(2))
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Discard all" }));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(vi.mocked(changes.discard).mock.calls[0]?.[0]).toHaveLength(2);
    expect(changes.publish).not.toHaveBeenCalled();
  });

  it("keeps the step and says why where a publish is refused", async () => {
    const refusal =
      "Card was changed by Ana Ruiz after you opened this list, so nothing was published. Open the list again to see the change.";
    const changes = changesOf({
      publish: vi.fn(async () => {
        throw new Error(refusal);
      }),
    });
    const onDone = vi.fn();
    await draw(changes, onDone);
    fireEvent.click(
      screen.getByRole("button", { name: "Publish design changes" })
    );
    expect((await screen.findByRole("alert")).textContent).toBe(refusal);
    expect(onDone).not.toHaveBeenCalled();
  });

  it("names them without its buttons to someone who may not change the design", async () => {
    render(
      <WaitingDesignChangesView
        changes={changesOf({ mayChange: false })}
        again={WAITING_DESIGN_CHANGES_WORDS.saveAgain}
        onDone={() => {}}
      />
    );
    await waitFor(() =>
      expect(screen.getByText(DESIGN_CHANGES_WORDS.readOnly)).toBeTruthy()
    );
    expect(screen.queryByRole("button")).toBeNull();
    expect(
      document.querySelector('[data-design-change="style:card"]')
    ).not.toBeNull();
  });

  it("shows nothing where no shared style's change waits", () => {
    const { container } = render(
      <WaitingDesignChangesView
        changes={changesOf({}, false)}
        again={WAITING_DESIGN_CHANGES_WORDS.saveAgain}
        onDone={() => {}}
      />
    );
    expect(container.innerHTML).toBe("");
  });
});
