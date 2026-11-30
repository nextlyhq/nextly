// @vitest-environment jsdom

/**
 * The questions header editing asks: Done's four answers, three for someone
 * who may not publish components, "Keep editing" taking the first focus; a
 * publish's question, which names how far it reaches; and the top bar's
 * Save and Publish for the header and the footer, each saying where the
 * region stands as a page's buttons do.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import type { DocumentLifecycle } from "@nextlyhq/plugin-sdk/admin";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  RegionDoneDialog,
  RegionPublishDialog,
  RegionSaveAndPublish,
  type RegionBar,
} from "./region-done-dialog";

afterEach(cleanup);

const ELEVEN = { count: 11, complete: true };

function answers(): string[] {
  return screen
    .getByRole("alertdialog")
    .querySelectorAll("button")
    .values()
    .map(button => button.textContent ?? "")
    .toArray();
}

describe("Done's question", () => {
  it("offers all four answers to someone who may publish", () => {
    const onAnswer = vi.fn();
    render(
      <RegionDoneDialog
        open
        area="header"
        reach={ELEVEN}
        busy={false}
        mayPublish
        draftable
        onAnswer={onAnswer}
      />
    );

    expect(
      screen.getByRole("alertdialog", { name: "Publish your header changes?" })
    ).toBeTruthy();
    expect(answers().sort()).toEqual(
      ["Discard", "Keep editing", "Publish to 11 pages", "Save as draft"].sort()
    );
    // Nothing goes live, is saved or is thrown away by a key pressed unread.
    expect(document.activeElement?.textContent).toBe("Keep editing");

    fireEvent.click(
      screen.getByRole("button", { name: "Publish to 11 pages" })
    );
    fireEvent.click(screen.getByRole("button", { name: "Save as draft" }));
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    expect(onAnswer.mock.calls.map(call => call[0])).toEqual([
      "publish",
      "save",
      "discard",
    ]);
  });

  it("offers no publish to someone who may not publish components", () => {
    render(
      <RegionDoneDialog
        open
        area="header"
        reach={ELEVEN}
        busy={false}
        mayPublish={false}
        draftable
        onAnswer={vi.fn()}
      />
    );

    expect(answers().sort()).toEqual(
      ["Discard", "Keep editing", "Save as draft"].sort()
    );
  });

  it("answers Keep editing when closed with Escape", () => {
    const onAnswer = vi.fn();
    render(
      <RegionDoneDialog
        open
        area="footer"
        reach={ELEVEN}
        busy={false}
        mayPublish
        draftable
        onAnswer={onAnswer}
      />
    );
    fireEvent.keyDown(screen.getByRole("alertdialog"), { key: "Escape" });

    expect(onAnswer).toHaveBeenCalledWith("keep");
  });
});

describe("a publish's question", () => {
  it("names how far the header reaches, and publishes on yes", () => {
    const onPublish = vi.fn();
    render(
      <RegionPublishDialog
        open
        area="header"
        reach={ELEVEN}
        busy={false}
        onPublish={onPublish}
        onCancel={vi.fn()}
      />
    );

    expect(
      screen.getByRole("alertdialog", {
        name: "Publish the header to 11 pages?",
      })
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Publish header" }));
    expect(onPublish).toHaveBeenCalledTimes(1);
  });
});

/** A region's lifecycle: live with nothing beside it, unless overridden. */
function lifecycle(
  overrides: Partial<DocumentLifecycle> = {}
): DocumentLifecycle {
  return {
    hasStatus: true,
    draftsEnabled: true,
    canPublish: true,
    status: "published",
    everPublished: true,
    hasWorkingDraft: false,
    liveSince: null,
    ...overrides,
  };
}

/** The top bar's pair for a region, with what changes per test. */
function bar(
  area: "header" | "footer",
  overrides: Partial<RegionBar> = {}
): RegionBar & {
  save: ReturnType<typeof vi.fn>;
  publish: ReturnType<typeof vi.fn>;
} {
  return {
    area,
    saveLabel: `Save ${area}`,
    publishLabel: `Publish ${area}`,
    mayPublish: true,
    draftable: true,
    dirty: true,
    busy: false,
    saveState: { kind: "unsaved" },
    publishing: false,
    lifecycle: lifecycle(),
    save: vi.fn(),
    publish: vi.fn(),
    ...overrides,
  };
}

describe("the top bar while the header is edited", () => {
  it("saves and publishes the header", () => {
    const shown = bar("header");
    render(<RegionSaveAndPublish bar={shown} />);
    fireEvent.click(screen.getByRole("button", { name: "Save header" }));
    fireEvent.click(screen.getByRole("button", { name: "Publish header" }));

    expect(shown.save).toHaveBeenCalledTimes(1);
    expect(shown.publish).toHaveBeenCalledTimes(1);
  });

  it("offers no publish without the right", () => {
    render(<RegionSaveAndPublish bar={bar("header", { mayPublish: false })} />);
    expect(screen.queryByRole("button", { name: /^Publish/ })).toBeNull();
  });
});

/** Save's and Publish's buttons, by what they act on. */
function buttons(): { save: HTMLElement; publish: HTMLElement } {
  const pick = (action: string) => {
    const found = document.querySelector<HTMLElement>(
      `[data-region-save] [data-action="${action}"]`
    );
    if (found === null) throw new Error(`no ${action} button`);
    return found;
  };
  return { save: pick("save"), publish: pick("publish") };
}

/** The tooltip a focused button opens, by keyboard as by pointer. */
async function tooltipOf(button: HTMLElement): Promise<string> {
  act(() => button.focus());
  return (await screen.findByRole("tooltip")).textContent ?? "";
}

describe("a button pressed from the keyboard", () => {
  it("keeps its focus as its state changes: Save header, Saving…, ✓ Saved", () => {
    const { rerender } = render(<RegionSaveAndPublish bar={bar("header")} />);
    const pressed = buttons().save;
    act(() => pressed.focus());
    rerender(
      <RegionSaveAndPublish
        bar={bar("header", { busy: true, saveState: { kind: "saving" } })}
      />
    );
    rerender(
      <RegionSaveAndPublish
        bar={bar("header", {
          dirty: false,
          saveState: { kind: "saved", at: new Date() },
        })}
      />
    );
    // The same element throughout, still focused.
    expect(buttons().save).toBe(pressed);
    expect(document.activeElement).toBe(pressed);
  });
});

for (const area of ["header", "footer"] as const) {
  describe(`the ${area}'s buttons say where it stands`, () => {
    it(`read "Save ${area}" and "Publish ${area}" with unsaved work`, () => {
      render(<RegionSaveAndPublish bar={bar(area)} />);
      const { save, publish } = buttons();
      expect(save.textContent).toBe(`Save ${area}`);
      expect(save.getAttribute("aria-disabled")).toBeNull();
      expect(publish.textContent).toBe(`Publish ${area}`);
      expect(publish.getAttribute("aria-disabled")).toBeNull();
    });

    it('reads "Saving…" while saving, and saves nothing more', () => {
      const shown = bar(area, { busy: true, saveState: { kind: "saving" } });
      render(<RegionSaveAndPublish bar={shown} />);
      const { save } = buttons();
      expect(save.textContent).toBe("Saving…");
      expect(save.getAttribute("aria-busy")).toBe("true");
      expect(save.getAttribute("aria-disabled")).toBe("true");
      fireEvent.click(save);
      expect(shown.save).not.toHaveBeenCalled();
    });

    it('reads a quiet "✓ Saved" with nothing unsaved, still focusable, saying when', async () => {
      const at = new Date(Date.now() - 2 * 60_000);
      const shown = bar(area, {
        dirty: false,
        saveState: { kind: "saved", at },
      });
      render(<RegionSaveAndPublish bar={shown} />);
      const { save } = buttons();
      expect(save.textContent).toBe("Saved");
      // The tick before the word, as a page's Save draws it.
      expect(save.querySelector("svg")).not.toBeNull();
      expect(save.getAttribute("aria-disabled")).toBe("true");
      expect(save.hasAttribute("disabled")).toBe(false);
      expect(save.className).toContain("text-muted-foreground");
      fireEvent.click(save);
      expect(shown.save).not.toHaveBeenCalled();
      expect(await tooltipOf(save)).toContain("Saved 2 minutes ago");
    });

    it('reads "Retry save" after a failure, with the reason, and saves again', async () => {
      const shown = bar(area, {
        saveState: { kind: "failed", message: "The server didn't answer." },
      });
      render(<RegionSaveAndPublish bar={shown} />);
      const { save } = buttons();
      expect(save.textContent).toBe("Retry save");
      fireEvent.click(save);
      expect(shown.save).toHaveBeenCalledTimes(1);
      expect(await tooltipOf(save)).toContain(
        "Not saved: The server didn't answer."
      );
    });

    it('reads "Publishing…" while publishing, and publishes nothing more', () => {
      const shown = bar(area, { busy: true, publishing: true, dirty: false });
      render(<RegionSaveAndPublish bar={shown} />);
      const { save, publish } = buttons();
      expect(publish.textContent).toBe("Publishing…");
      expect(publish.getAttribute("aria-busy")).toBe("true");
      fireEvent.click(publish);
      expect(shown.publish).not.toHaveBeenCalled();
      // A publish under way is Publish's to say: Save doesn't read Saving….
      expect(save.textContent).not.toBe("Saving…");
    });

    it('reads a quiet "Published" once the live region matches, still publishing, and not with unsaved work', async () => {
      const shown = bar(area, {
        dirty: false,
        saveState: { kind: "saved", at: null },
      });
      const { rerender } = render(<RegionSaveAndPublish bar={shown} />);
      const { publish } = buttons();
      expect(publish.textContent).toBe("Published");
      expect(publish.className).toContain("text-muted-foreground");
      // Quiet, not inert: a publish also writes the page's settings on the
      // region's parts and offers the parts not live yet.
      expect(publish.getAttribute("aria-disabled")).toBeNull();
      fireEvent.click(publish);
      expect(shown.publish).toHaveBeenCalledTimes(1);
      expect(await tooltipOf(publish)).toContain(
        `The live ${area} matches this version`
      );
      rerender(<RegionSaveAndPublish bar={bar(area, { dirty: true })} />);
      expect(buttons().publish.textContent).toBe(`Publish ${area}`);
    });

    it("reads Publish by the document's own rule: never live, not live now, or changes beside the live version", () => {
      // Each asks for a publish, as a page's Publish does; only the words
      // are the region's own.
      for (const [shown, label] of [
        [
          lifecycle({ everPublished: false, status: "draft" }),
          `Publish ${area}`,
        ],
        [lifecycle({ status: "draft" }), `Publish ${area}`],
        [lifecycle({ hasWorkingDraft: true }), `Publish ${area}`],
        [lifecycle(), "Published"],
      ] as const) {
        cleanup();
        render(
          <RegionSaveAndPublish
            bar={bar(area, {
              dirty: false,
              saveState: { kind: "saved", at: null },
              lifecycle: shown,
            })}
          />
        );
        expect(buttons().publish.textContent).toBe(label);
      }
    });
  });
}
