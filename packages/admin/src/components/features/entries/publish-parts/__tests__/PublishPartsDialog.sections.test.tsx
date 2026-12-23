/**
 * What a plugin adds to "Choose what to publish…": a section drawn under the parts with the parts
 * as chosen, and a step it gives that runs once the person confirms, before anything goes live.
 *
 * The plausible broken dialogs: one that draws a section with stale parts; one that publishes
 * before a section's step has its answer, or publishes anyway after it was called off; one that
 * closes, or says something went wrong, when the person called it off in the section; and one that
 * hides why a step failed.
 */
import userEvent from "@testing-library/user-event";
import { useState, type ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { act, render, screen, waitFor } from "@admin/__tests__/utils";
import type {
  PartsLanguageOutcome,
  PublishPartsChoice,
  PublishPartsResult,
} from "@admin/services/publishParts";

import {
  PublishPartsSectionsHost,
  useBeforePublishParts,
  usePublishPartsSection,
  type BeforePublishParts,
  type PublishPartsSection,
  type PublishPartsSectionProps,
} from "../publish-parts-sections";
import { PublishPartsDialog } from "../PublishPartsDialog";

import { pressConfirm } from "./press-confirm";

const api = vi.hoisted(() => ({
  publishParts: vi.fn(),
  findByID: vi.fn(),
}));

vi.mock("@admin/services/entryApi", async importOriginal => {
  const actual =
    await importOriginal<typeof import("@admin/services/entryApi")>();
  return {
    ...actual,
    entryApi: {
      ...actual.entryApi,
      publishParts: api.publishParts,
      findByID: api.findByID,
    },
  };
});

const LANGUAGES = ["en", "es"];
const labelOf = (code: string) =>
  ({ en: "English", es: "Spanish" })[code] ?? code;

const OUTCOMES: PartsLanguageOutcome[] = [
  { locale: "en", outcome: "goes-live-with-pending-change" },
  { locale: "es", outcome: "goes-live-with-pending-change" },
];

const order: string[] = [];

beforeEach(() => {
  order.length = 0;
  api.publishParts.mockReset();
  api.publishParts.mockImplementation(
    (_s: string, _i: string, _d: string, choice: PublishPartsChoice) => {
      if (choice.describe !== true) order.push("publish");
      const asked = choice.locales === "all" ? LANGUAGES : choice.locales;
      return Promise.resolve({
        id: "post-1",
        languages: OUTCOMES.filter(({ locale }) => asked.includes(locale)),
        shared: { changes: false, added: false },
      } satisfies PublishPartsResult);
    }
  );
  api.findByID.mockReset();
  api.findByID.mockResolvedValue({ id: "post-1", _rev: "7" });
});

/** The publishes sent, by the parts they moved. */
const moves = () =>
  (
    api.publishParts.mock.calls as [
      string,
      string,
      string,
      PublishPartsChoice,
    ][]
  )
    .map(([, , , choice]) => choice)
    .filter(choice => choice.describe !== true)
    .map(({ locales, shared }) => ({ locales, shared }));

const confirm = () => screen.getByRole("button", { name: "Publish selected" });

/** A section that says what it was drawn with, and gives `step`. */
function sectionGiving(step: BeforePublishParts): PublishPartsSection {
  return function Section(props: PublishPartsSectionProps) {
    useBeforePublishParts(step);
    return (
      <p>{`Drawn for ${props.document.kind} ${"id" in props.document ? props.document.id : ""}: ${props.locales.join(", ")}${props.shared ? " and shared" : ""}`}</p>
    );
  };
}

/** Registers `section` from inside the editor, as a plugin field does. */
function Registers({ section }: { section: PublishPartsSection }): null {
  usePublishPartsSection(section);
  return null;
}

function openWith(
  section: PublishPartsSection,
  onDone = vi.fn()
): { onDone: typeof onDone } {
  const page = (): ReactElement => (
    <PublishPartsSectionsHost>
      <Registers section={section} />
      <PublishPartsDialog
        open
        onOpenChange={() => undefined}
        onDone={onDone}
        target={{ kind: "collection", slug: "posts", id: "post-1" }}
        direction="publish"
        languages={LANGUAGES}
        labelOf={labelOf}
        initialChoice={{ locales: ["en"], shared: false }}
        currentLocale="en"
      />
    </PublishPartsSectionsHost>
  );
  render(page());
  return { onDone };
}

describe("a plugin's section of the publish dialog", () => {
  it("is drawn with the document and the parts as chosen, kept current as they change", async () => {
    openWith(sectionGiving(() => undefined));

    expect(
      await screen.findByText("Drawn for collection post-1: en")
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole("checkbox", { name: "Spanish" }));
    expect(
      await screen.findByText("Drawn for collection post-1: en, es")
    ).toBeInTheDocument();
  });

  it("runs its step with the parts as sent, before they go live", async () => {
    const step = vi.fn<BeforePublishParts>(() => {
      order.push("step");
    });
    const { onDone } = openWith(sectionGiving(step));
    await screen.findByText("Drawn for collection post-1: en");

    await pressConfirm(confirm());

    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(step).toHaveBeenCalledWith(
      { locales: ["en"], shared: false },
      expect.any(AbortSignal)
    );
    expect(order).toEqual(["step", "publish"]);
  });

  it("runs a step a section gives while an earlier step waits, before the parts go live", async () => {
    let arrive: () => void = () => {};
    const late = vi.fn<BeforePublishParts>(() => {
      order.push("late step");
    });
    // A section whose own code is on its way: its step waits, and the part
    // drawn once the code arrives gives the step that asks.
    function Arriving(props: PublishPartsSectionProps): ReactElement {
      const [here, setHere] = useState(false);
      useBeforePublishParts(
        () =>
          new Promise<void>(resolve => {
            arrive = () => {
              setHere(true);
              resolve();
            };
          })
      );
      return here ? <Late /> : <p>{`Loading ${props.locales.join(", ")}`}</p>;
    }
    function Late(): null {
      useBeforePublishParts(late);
      return null;
    }
    const { onDone } = openWith(Arriving);
    await screen.findByText("Loading en");

    await pressConfirm(confirm());
    act(() => {
      arrive();
    });

    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(late).toHaveBeenCalledWith(
      { locales: ["en"], shared: false },
      expect.any(AbortSignal)
    );
    expect(order).toEqual(["late step", "publish"]);
  });

  it("holds the confirm until the step has its answer", async () => {
    let answer: () => void = () => {};
    openWith(
      sectionGiving(
        () =>
          new Promise<void>(resolve => {
            answer = resolve;
          })
      )
    );
    await screen.findByText("Drawn for collection post-1: en");

    await pressConfirm(confirm());

    await waitFor(() => expect(confirm()).toBeDisabled());
    expect(moves()).toEqual([]);
    answer();
    await waitFor(() =>
      expect(moves()).toEqual([{ locales: ["en"], shared: false }])
    );
  });

  it("publishes nothing when the dialog is closed while the step runs", async () => {
    let answer: () => void = () => {};
    const told: { signal?: AbortSignal } = {};
    const step = sectionGiving(
      (_chosen, given) =>
        new Promise<void>(resolve => {
          told.signal = given;
          answer = resolve;
        })
    );
    // The dialog as a page holds it: closed by its own Cancel.
    function Page(): ReactElement {
      const [open, setOpen] = useState(true);
      return (
        <PublishPartsSectionsHost>
          <Registers section={step} />
          <PublishPartsDialog
            open={open}
            onOpenChange={setOpen}
            onDone={() => undefined}
            target={{ kind: "collection", slug: "posts", id: "post-1" }}
            direction="publish"
            languages={LANGUAGES}
            labelOf={labelOf}
            initialChoice={{ locales: ["en"], shared: false }}
            currentLocale="en"
          />
        </PublishPartsSectionsHost>
      );
    }
    render(<Page />);
    await screen.findByText("Drawn for collection post-1: en");

    await pressConfirm(confirm());
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    // The step is told, so it acts on nothing either.
    expect(told.signal?.aborted).toBe(true);
    answer();

    await new Promise(resolve => setTimeout(resolve, 50));
    expect(moves()).toEqual([]);
  });

  it("publishes nothing, and tells the step, when the parts chosen change while it runs", async () => {
    let answer: () => void = () => {};
    const told: { signal?: AbortSignal } = {};
    openWith(
      sectionGiving(
        (_chosen, given) =>
          new Promise<void>(resolve => {
            told.signal = given;
            answer = resolve;
          })
      )
    );
    await screen.findByText("Drawn for collection post-1: en");

    await pressConfirm(confirm());
    await userEvent.click(screen.getByRole("checkbox", { name: "Spanish" }));
    expect(told.signal?.aborted).toBe(true);
    answer();

    await new Promise(resolve => setTimeout(resolve, 50));
    expect(moves()).toEqual([]);
  });

  it("stays open, publishing nothing and saying nothing, when the step is called off", async () => {
    const { onDone } = openWith(
      sectionGiving(() => {
        throw new DOMException("Look again.", "AbortError");
      })
    );
    await screen.findByText("Drawn for collection post-1: en");

    await pressConfirm(confirm());

    await waitFor(() => expect(confirm()).toBeEnabled());
    expect(moves()).toEqual([]);
    expect(onDone).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(
      screen.getByText("Drawn for collection post-1: en")
    ).toBeInTheDocument();
  });

  it("is told of the shared fields a first publish takes, though the request leaves them out", async () => {
    // A document never published: publishing any language puts its shared
    // fields live too, which the server adds itself.
    api.publishParts.mockImplementation(
      (_s: string, _i: string, _d: string, choice: PublishPartsChoice) => {
        if (choice.describe !== true) order.push("publish");
        const asked = choice.locales === "all" ? LANGUAGES : choice.locales;
        return Promise.resolve({
          id: "post-1",
          languages: OUTCOMES.filter(({ locale }) => asked.includes(locale)),
          shared: { changes: true, added: false },
        } satisfies PublishPartsResult);
      }
    );
    const step = vi.fn<BeforePublishParts>();
    const { onDone } = openWith(sectionGiving(step));

    expect(
      await screen.findByText("Drawn for collection post-1: en and shared")
    ).toBeInTheDocument();
    await pressConfirm(confirm());

    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(step).toHaveBeenCalledWith(
      { locales: ["en"], shared: true },
      expect.any(AbortSignal)
    );
    expect(moves()).toEqual([{ locales: ["en"], shared: false }]);
  });

  it("says why the step failed, and publishes nothing", async () => {
    const { onDone } = openWith(
      sectionGiving(() => {
        throw new Error("The components couldn't be published.");
      })
    );
    await screen.findByText("Drawn for collection post-1: en");

    await pressConfirm(confirm());

    expect(
      await screen.findByText(/The components couldn't be published\./)
    ).toBeInTheDocument();
    expect(moves()).toEqual([]);
    expect(onDone).not.toHaveBeenCalled();
  });
});
