// @vitest-environment jsdom
/**
 * The companion the editor draws once for a document with a blocks field:
 * it asks the publish question in "Choose what to publish…" whether or not a
 * blocks field is drawn, about the fields as stored, and holds a confirm
 * until its section's code has arrived.
 *
 * The plausible broken companions: one that asks about the rows as typed,
 * missing a row removed and not saved, though the dialog publishes what is
 * stored; one that calls a component's own content a page; one that lets a
 * confirm pressed while its section's code is on its way publish unchecked;
 * and one that registers a section outside a document editor.
 */
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { useEffect, type ComponentType } from "react";
import type { Control, FieldValues } from "react-hook-form";
import { afterEach, describe, expect, it, vi } from "vitest";

type Field = { path: string; value: unknown; perLanguage: boolean };
type Step = () => Promise<void> | void;
type SectionInput = {
  current: {
    fields: () => readonly Field[];
    subject: string;
    identity: unknown;
  };
};

let typed: Field[] = [];
let saved: Field[] = [];
let inDocument = true;
let registered: ComponentType<Record<string, unknown>> | null = null;
const steps: Step[] = [];
let drawnInput: SectionInput | null = null;

vi.mock("@nextlyhq/plugin-sdk/admin", () => ({
  useDocumentIdentity: () =>
    inDocument ? { kind: "collection", slug: "pages", documentId: "p1" } : null,
  useDocumentFieldsOfType: (type: string) =>
    type === "blocks" && inDocument
      ? (read?: { saved?: boolean }) => (read?.saved === true ? saved : typed)
      : null,
  usePublishPartsSection: (
    section: ComponentType<Record<string, unknown>> | null
  ) => {
    registered = section;
  },
  useBeforePublishParts: (step: Step) => {
    steps.push(step);
  },
}));
/** Whether the section's code fails to arrive, read as the module loads. */
const network = vi.hoisted(() => ({
  offline: false,
  /** Held until released, as a slow network holds the code. */
  arrives: Promise.resolve(),
  /** Held until released: when the drawn section's own step is registered. */
  registers: Promise.resolve(),
}));

// The section as drawn: it says it is here once mounted.
vi.mock("./publish-offer-section", () => {
  return {
    OfferSection: (props: { input: SectionInput; onMounted?: () => void }) => {
      drawnInput = props.input;
      useEffect(() => {
        void network.registers.then(() => props.onMounted?.());
      }, [props]);
      return null;
    },
  };
});

// The section's code, which fails to arrive while offline.
vi.mock("./publish-offer-section-load", () => ({
  loadSection: () =>
    network.offline
      ? Promise.reject(new Error("offline"))
      : network.arrives.then(() => import("./publish-offer-section")),
}));

const { PublishOfferCompanion } = await import("./publish-offer-companion");

afterEach(() => {
  cleanup();
  network.offline = false;
  network.arrives = Promise.resolve();
  network.registers = Promise.resolve();
  typed = [];
  saved = [];
  inDocument = true;
  registered = null;
  steps.length = 0;
  drawnInput = null;
});

/** Never read: the section is mocked. */
const control = {} as Control<FieldValues>;

const page = (path: string): Field => ({
  path,
  value: { formatVersion: 1, kind: "page", nodes: [] },
  perLanguage: false,
});

/** The companion drawn, then the section it registers, as the dialog draws it. */
function drawSection(): void {
  render(<PublishOfferCompanion control={control} />);
  const Section = registered;
  if (Section === null) throw new Error("no section was registered");
  render(
    <Section
      document={{ kind: "collection", slug: "pages", id: "p1" }}
      locales={["en"]}
      shared
    />
  );
}

describe("the publish question's companion", () => {
  it("asks about the rows as stored, a row removed and not saved among them", async () => {
    typed = [page("sections.0.body")];
    saved = [page("sections.0.body"), page("sections.1.body")];

    drawSection();

    await waitFor(() => expect(drawnInput).not.toBeNull());
    expect(drawnInput?.current.fields().map(field => field.path)).toEqual([
      "sections.0.body",
      "sections.1.body",
    ]);
    expect(drawnInput?.current.subject).toBe("page");
    // Named from the editor: the dialog drawing the section has none.
    expect(drawnInput?.current.identity).toEqual({
      kind: "collection",
      slug: "pages",
      documentId: "p1",
    });
  });

  it("asks of a component for a component's own content", async () => {
    saved = [
      {
        path: "content",
        value: { formatVersion: 1, kind: "component", nodes: [] },
        perLanguage: false,
      },
    ];

    drawSection();

    await waitFor(() => expect(drawnInput?.current.subject).toBe("component"));
  });

  it("holds a confirm pressed before its section is ready, until its own step is registered", async () => {
    let arrive: () => void = () => {};
    let register: () => void = () => {};
    network.arrives = new Promise<void>(resolve => {
      arrive = resolve;
    });
    network.registers = new Promise<void>(resolve => {
      register = resolve;
    });
    saved = [page("content")];
    drawSection();
    const hold = steps[0];
    if (hold === undefined) throw new Error("the section gave no step");

    let letGo = false;
    const confirming = Promise.resolve(hold()).then(() => {
      letGo = true;
    });
    // The code arrives and the section is drawn; its step is not yet there.
    await act(async () => {
      arrive();
      await new Promise(resolve => setTimeout(resolve, 20));
    });
    expect(drawnInput).not.toBeNull();
    expect(letGo).toBe(false);

    await act(async () => {
      register();
      await confirming;
    });
    expect(letGo).toBe(true);
  });

  it("registers no section outside a document editor", () => {
    inDocument = false;

    render(<PublishOfferCompanion control={control} />);

    expect(registered).toBeNull();
  });
});

describe("a section whose code never arrives", () => {
  /** The companion's section, drawn as the dialog draws it, and its step. */
  function drawnOffline(): Step {
    network.offline = true;
    saved = [page("content")];
    drawSection();
    const hold = steps[0];
    if (hold === undefined) throw new Error("the section gave no step");
    return hold;
  }

  /**
   * Lets everything React does about what was just drawn or pressed finish.
   * The words that the components weren't checked are marked as said by an
   * effect, a task after they are drawn, so a wait for the words alone can end
   * before a confirm would count them as said.
   */
  const settled = (pressed?: Promise<unknown>): Promise<void> =>
    act(async () => {
      await pressed;
    });

  const UNCHECKED =
    "Part of this page could not be loaded, so its components weren't checked. You can still publish; any that aren't stay as they are.";

  it("says its components weren't checked at the first confirm, and lets the next one publish as chosen", async () => {
    const hold = drawnOffline();

    await settled(
      expect(Promise.resolve(hold())).rejects.toMatchObject({
        name: "AbortError",
      })
    );
    expect(screen.getByText(UNCHECKED)).toBeTruthy();

    await expect(Promise.resolve(hold())).resolves.toBeUndefined();
  });

  it("publishes as chosen at the first confirm once it has said so", async () => {
    const hold = drawnOffline();
    await settled();
    expect(screen.getByText(UNCHECKED)).toBeTruthy();

    await expect(Promise.resolve(hold())).resolves.toBeUndefined();
  });

  it("lets a confirm through once said, even where a later fetch of the code succeeds", async () => {
    // Loaded afresh, so its section's code was never fetched here before.
    vi.resetModules();
    const { PublishOfferCompanion: Fresh } = await import(
      "./publish-offer-companion"
    );
    network.offline = true;
    saved = [page("content")];
    render(<Fresh control={control} />);
    const Section = registered;
    if (Section === null) throw new Error("no section was registered");
    render(
      <Section
        document={{ kind: "collection", slug: "pages", id: "p1" }}
        locales={["en"]}
        shared
      />
    );
    await settled();
    const hold = steps[0];
    if (hold === undefined) throw new Error("the section gave no step");
    expect(screen.getByText(UNCHECKED)).toBeTruthy();
    // The network is back: a retry would fetch the code, but the section
    // already said its components weren't checked, and is not drawn.
    network.offline = false;

    const outcome = await Promise.race([
      Promise.resolve(hold()).then(() => "let through"),
      new Promise(resolve => setTimeout(() => resolve("still held"), 300)),
    ]);

    expect(outcome).toBe("let through");
  });
});
