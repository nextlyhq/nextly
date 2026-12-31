// @vitest-environment jsdom
/**
 * "Make this a setting of the component", the host's half: the new setting
 * is planned by the server without writing, held while the page binds it,
 * drawn over the stored component meanwhile, and written with the page's
 * Save. A refused write takes the page's binding back off, refuses this Save
 * and offers to save again without it.
 */
import {
  COMPONENT_INSTANCE_TYPE,
  DOCUMENT_FORMAT_VERSION,
  applyOps,
  findNode,
  layersLockBreak,
  type BlockDocument,
  type BuilderOp,
  type ComponentDocument,
} from "@nextlyhq/blocks-engine";
import { act, renderHook } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const toastError = vi.hoisted(() => vi.fn());
const toastWarning = vi.hoisted(() => vi.fn());
vi.mock("@nextlyhq/ui", async importOriginal => {
  const actual = await importOriginal<typeof import("@nextlyhq/ui")>();
  return {
    ...actual,
    toast: { ...actual.toast, error: toastError, warning: toastWarning },
  };
});

/** The route's answers, as the test sets them, and what was sent. */
const route = vi.hoisted(() => ({
  sent: [] as { path: string; body: Record<string, unknown> }[],
  answer: (_body: Record<string, unknown>): unknown => undefined,
}));
/** The handler the form runs before Save and Publish, and its actions. */
const form = vi.hoisted(() => ({
  before: undefined as
    | undefined
    | ((
        action: string,
        store: { writesSettled(): Promise<boolean> }
      ) => unknown),
  run: vi.fn(),
  locale: null as null | { code: string },
}));

vi.mock("@nextlyhq/plugin-sdk/admin", async importOriginal => ({
  ...(await importOriginal<typeof import("@nextlyhq/plugin-sdk/admin")>()),
  writePluginRoute: async ({
    path,
    body,
  }: {
    path: string;
    body: Record<string, unknown>;
  }) => {
    route.sent.push({ path, body });
    return route.answer(body);
  },
  useBeforeDocumentAction: (handler: typeof form.before) => {
    form.before = handler;
  },
  useDocumentActions: () => ({ run: form.run }),
  useDocumentLocale: () => form.locale,
}));

import type { ComponentLibraryRead } from "../../component-library-client";

import {
  leavingWithHeldSettings,
  liveSettingHolds,
  useComponentSettingHold,
  useHeldComponentSettings,
  useLeavingWithHeldSettings,
} from "./component-setting-hold";

afterEach(() => {
  route.sent.length = 0;
  route.answer = () => undefined;
  form.before = undefined;
  form.run.mockClear();
  form.locale = null;
  toastError.mockClear();
  toastWarning.mockClear();
});

const CARD: ComponentDocument = {
  formatVersion: DOCUMENT_FORMAT_VERSION,
  kind: "component",
  nodes: [
    { id: "k", type: "core/heading", version: 1, props: { text: "New" } },
  ],
  exposed: [],
} as ComponentDocument;

/** The card with its kicker made the "Title" setting, as the plan answers. */
const PLANNED: ComponentDocument = {
  ...CARD,
  exposed: [
    {
      id: "title",
      label: "Title",
      nodeId: "k",
      propPath: "text",
      type: "text",
    },
  ],
} as ComponentDocument;

const ASK = {
  componentId: "card",
  nodeId: "k",
  propPath: "text",
  label: "Title",
};

/** The route's dry-run answer, and its written one. */
function answers(written: "ok" | "refused" | "conflict" | "other-id"): void {
  route.answer = body => {
    if (body.dryRun === true) {
      return {
        message: "planned",
        item: {
          dryRun: true,
          component: { id: "card" },
          definition: PLANNED,
          targetId: "title",
          warnings: [],
          refusals: [],
          fingerprint: "f1",
          by: {},
        },
      };
    }
    if (written === "refused") throw new Error("The component is locked.");
    if (written === "conflict") {
      throw Object.assign(new Error("Changed since you opened it."), {
        status: 409,
      });
    }
    return {
      message: "changed",
      item: {
        dryRun: false,
        component: { id: "card" },
        definition: PLANNED,
        targetId: written === "other-id" ? "title-2" : "title",
        warnings: [],
        refusals: [],
        fingerprint: "f2",
        by: {},
      },
    };
  };
}

function pageWith(bindings?: Record<string, unknown>): BlockDocument {
  return {
    formatVersion: DOCUMENT_FORMAT_VERSION,
    kind: "page",
    nodes: [
      {
        id: "p",
        type: COMPONENT_INSTANCE_TYPE,
        version: 1,
        props: { componentId: "card" },
        ...(bindings === undefined ? {} : { bindings }),
      },
    ],
  } as BlockDocument;
}

const BOUND = {
  "overrides.title": { $bind: "title", source: "item", list: "l" },
};

/** The renders an edit asked for and the test has not reached yet. */
const asked: ReturnType<typeof setTimeout>[] = [];
afterEach(() => {
  for (const render of asked.splice(0)) clearTimeout(render);
});

/** The Layers lock an edit would break, by the engine's rule, as the editor answers it. */
function lockOn(document: BlockDocument, ops: readonly BuilderOp[]) {
  for (const op of ops) {
    const broken = layersLockBreak(document.nodes, op);
    if (broken === undefined) continue;
    const locked = findNode(document.nodes, broken.lockedId);
    return {
      code: "layers-locked",
      label: locked?.name ?? "",
      relation: broken.where === "around" ? "around" : "self",
      verb: "edit",
    } as const;
  }
  return undefined;
}

/**
 * The hook over an editor whose document the test moves. An edit made here is
 * drawn a task later, as React draws one made outside an event: `drawn` is
 * the document its effects last saw, which is what the editor's own commit
 * before a store hands the form.
 */
function mount(document: BlockDocument, stored?: BlockDocument) {
  const drawn = { document };
  const editor = {
    document,
    lockRefusalFor: (ops: BuilderOp[]) => lockOn(editor.document, ops),
    applyAll: vi.fn((ops: BuilderOp[]) => {
      editor.document = applyOps(editor.document, ops).document;
      asked.push(setTimeout(() => hook.rerender({ doc: editor.document }), 0));
      return editor.document;
    }),
  };
  const retry = vi.fn();
  const library = {
    definitions: new Map([["card", CARD]]),
    components: [],
    titleOf: (id: string) => (id === "card" ? "Card" : undefined),
    truncated: false,
    state: "ready",
    retry,
  } as unknown as ComponentLibraryRead;
  const hook = renderHook(
    ({ doc }: { doc: BlockDocument }) => {
      const held = useComponentSettingHold(
        { ...editor, document: doc } as never,
        library,
        stored
      );
      useEffect(() => {
        drawn.document = doc;
      });
      return held;
    },
    { initialProps: { doc: document } }
  );
  return { hook, editor, retry, library, drawn };
}

const settled = { writesSettled: async () => true };

/**
 * What `start` answers, with the edit it made drawn meanwhile: begun, then
 * the task drawing the edit let run, as an awaited `act` holds every effect
 * back until its own callback ends.
 */
async function whileDrawn<T>(start: () => T | Promise<T>): Promise<T> {
  let answer: Promise<T> | undefined;
  act(() => {
    answer = Promise.resolve(start());
  });
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  return (await answer) as T;
}

describe("which held settings are live", () => {
  it("is live only while a placement of that component binds the new setting", () => {
    const held = new Map([
      [
        "card",
        {
          componentId: "card",
          settingId: "title",
          definition: PLANNED,
          fingerprint: "f1",
          action: { kind: "expose" as const, ...ASK },
        },
      ],
    ]);
    expect(liveSettingHolds(pageWith(BOUND), held)).toHaveLength(1);
    // Undone: the binding went, and the change to the component with it.
    expect(liveSettingHolds(pageWith(), held)).toEqual([]);
  });

  it("stays live while another placement stores its own value of the new setting, unbound", () => {
    const held = new Map([
      [
        "card",
        {
          componentId: "card",
          settingId: "title",
          definition: PLANNED,
          fingerprint: "f1",
          action: { kind: "expose" as const, ...ASK },
        },
      ],
    ]);
    const typed = (overrides: Record<string, unknown>): BlockDocument =>
      ({
        ...pageWith(),
        nodes: [
          {
            id: "q",
            type: COMPONENT_INSTANCE_TYPE,
            version: 1,
            props: { componentId: "card", overrides },
          },
        ],
      }) as BlockDocument;
    // The placement that bound it went; the other's typed value still needs it.
    expect(liveSettingHolds(typed({ title: "Hello" }), held)).toHaveLength(1);
    // A value of another setting is not one of this one.
    expect(liveSettingHolds(typed({ other: "Hello" }), held)).toEqual([]);
  });
});

describe("making a setting from the page", () => {
  it("plans the setting without writing, and draws the planned component while the page binds it", async () => {
    answers("ok");
    const { hook } = mount(pageWith());
    let answer: unknown;
    await act(async () => {
      answer = await hook.result.current.makeComponentSetting(ASK);
    });
    expect(answer).toEqual({ settingId: "title" });
    expect(route.sent).toEqual([
      {
        path: "/components/card/definition",
        body: {
          action: {
            kind: "expose",
            nodeId: "k",
            propPath: "text",
            label: "Title",
          },
          dryRun: true,
        },
      },
    ]);
    // Not yet bound: the stored component is drawn.
    expect(hook.result.current.library.definitions.get("card")).toBe(CARD);
    hook.rerender({ doc: pageWith(BOUND) });
    expect(hook.result.current.library.definitions.get("card")).toBe(PLANNED);
  });

  it("says why a plan was refused, and holds nothing", async () => {
    route.answer = () => ({
      message: "refused",
      item: {
        dryRun: true,
        component: { id: "card" },
        definition: CARD,
        targetId: "title",
        warnings: [],
        refusals: ["Card is locked by someone else."],
        fingerprint: "f1",
        by: {},
      },
    });
    const { hook } = mount(pageWith());
    let answer: unknown;
    await act(async () => {
      answer = await hook.result.current.makeComponentSetting(ASK);
    });
    expect(answer).toEqual({ refusal: "Card is locked by someone else." });
  });

  it("asks for a save before a second new setting of the same component", async () => {
    answers("ok");
    const { hook } = mount(pageWith());
    await act(async () => {
      await hook.result.current.makeComponentSetting(ASK);
    });
    hook.rerender({ doc: pageWith(BOUND) });
    let answer: unknown;
    await act(async () => {
      answer = await hook.result.current.makeComponentSetting({
        ...ASK,
        label: "Summary",
      });
    });
    expect(answer).toEqual({
      refusal:
        "Save the page first: Card has a new setting waiting to be saved with it.",
    });
  });
});

describe("a page edited in a language", () => {
  it("plans and writes the setting in that language", async () => {
    // A translated component is drawn in the page's language, so it is
    // changed in that language, not the site's default.
    form.locale = { code: "de" };
    answers("ok");
    const mounted = mount(pageWith());
    await act(async () => {
      await mounted.hook.result.current.makeComponentSetting(ASK);
    });
    mounted.editor.document = pageWith(BOUND);
    mounted.hook.rerender({ doc: pageWith(BOUND) });
    await act(async () => {
      await form.before?.("save", settled);
    });
    expect(route.sent.map(sent => sent.body.locale)).toEqual(["de", "de"]);
  });
});

describe("a setting made while the page's Save is writing", () => {
  it("is written by that Save too, before it ends", async () => {
    // Both placements bind their component's new setting.
    const both = (cardBound: boolean, badgeBound: boolean): BlockDocument =>
      ({
        ...pageWith(cardBound ? BOUND : undefined),
        nodes: [
          ...pageWith(cardBound ? BOUND : undefined).nodes,
          {
            id: "q",
            type: COMPONENT_INSTANCE_TYPE,
            version: 1,
            props: { componentId: "badge" },
            ...(badgeBound ? { bindings: BOUND } : {}),
          },
        ],
      }) as BlockDocument;
    answers("ok");
    const planned = route.answer;
    let release: () => void = () => undefined;
    const slow = new Promise<void>(resolve => {
      release = resolve;
    });
    const mounted = mount(both(false, false));
    await act(async () => {
      await mounted.hook.result.current.makeComponentSetting(ASK);
    });
    mounted.editor.document = both(true, false);
    mounted.hook.rerender({ doc: both(true, false) });
    // The card's write is slow; meanwhile the badge gets a setting.
    route.answer = body =>
      body.dryRun === true ? planned(body) : slow.then(() => planned(body));
    let saving: Promise<unknown> = Promise.resolve();
    await act(async () => {
      saving = Promise.resolve(form.before?.("save", settled));
      await mounted.hook.result.current.makeComponentSetting({
        ...ASK,
        componentId: "badge",
      });
    });
    mounted.editor.document = both(true, true);
    mounted.hook.rerender({ doc: both(true, true) });
    release();
    await act(async () => {
      await saving;
    });
    const written = route.sent
      .filter(sent => sent.body.dryRun !== true)
      .map(sent => sent.path);
    expect(written).toEqual([
      "/components/card/definition",
      "/components/badge/definition",
    ]);
  });

  it("keeps a new setting of the same component made while the first is written, and writes it too", async () => {
    // Each label plans and writes its own id: Title is "title", Summary
    // "summary".
    const idOf = (body: Record<string, unknown>): string =>
      (body.action as { label?: unknown } | undefined)?.label === "Summary"
        ? "summary"
        : "title";
    const item = (body: Record<string, unknown>) => ({
      message: "ok",
      item: {
        dryRun: body.dryRun === true,
        component: { id: "card" },
        definition: PLANNED,
        targetId: idOf(body),
        warnings: [],
        refusals: [],
        fingerprint: "f1",
        by: {},
      },
    });
    let release: () => void = () => undefined;
    const slow = new Promise<void>(resolve => {
      release = resolve;
    });
    route.answer = item;
    const mounted = mount(pageWith());
    await act(async () => {
      await mounted.hook.result.current.makeComponentSetting(ASK);
    });
    mounted.editor.document = pageWith(BOUND);
    mounted.hook.rerender({ doc: pageWith(BOUND) });
    // Title's write is slow; meanwhile its binding is taken off, and the
    // card gets a Summary setting, bound in its place.
    route.answer = body =>
      body.dryRun === true ? item(body) : slow.then(() => item(body));
    let saving: Promise<unknown> = Promise.resolve();
    const summary = {
      "overrides.summary": { $bind: "summary", source: "item", list: "l" },
    };
    await act(async () => {
      saving = Promise.resolve(form.before?.("save", settled));
      await Promise.resolve();
    });
    // Title's write is on its way.
    expect(route.sent.at(-1)?.body.expect).toBe("f1");
    mounted.editor.document = pageWith();
    mounted.hook.rerender({ doc: pageWith() });
    let made: unknown;
    await act(async () => {
      made = await mounted.hook.result.current.makeComponentSetting({
        ...ASK,
        label: "Summary",
      });
    });
    expect(made).toEqual({ settingId: "summary" });
    mounted.editor.document = pageWith(summary);
    mounted.hook.rerender({ doc: pageWith(summary) });
    release();
    await act(async () => {
      await saving;
    });
    const written = route.sent
      .filter(sent => sent.body.dryRun !== true)
      .map(sent => (sent.body.action as { label: string }).label);
    // Title's write ended without taking Summary's hold with it.
    expect(written).toEqual(["Title", "Summary"]);
  });
});

describe("a plan still being made", () => {
  it("refuses a second setting of the same component until the first is planned", async () => {
    let release: () => void = () => undefined;
    const answered = new Promise<void>(resolve => {
      release = resolve;
    });
    answers("ok");
    const planned = route.answer;
    route.answer = body => answered.then(() => planned(body));
    const { hook } = mount(pageWith());
    let first: Promise<unknown> = Promise.resolve();
    let second: unknown;
    await act(async () => {
      first = hook.result.current.makeComponentSetting(ASK);
      second = await hook.result.current.makeComponentSetting({
        ...ASK,
        nodeId: "other",
        label: "Summary",
      });
    });
    expect(second).toEqual({
      refusal: "Wait a moment: a new setting of Card is still being made.",
    });
    release();
    let answer: unknown;
    await act(async () => {
      answer = await first;
    });
    expect(answer).toEqual({ settingId: "title" });
    // One plan asked for, the first.
    expect(route.sent).toHaveLength(1);
  });
});

describe("leaving the editor for the form", () => {
  async function heldAndBound(written: Parameters<typeof answers>[0]) {
    answers(written);
    const mounted = mount(pageWith());
    await act(async () => {
      await mounted.hook.result.current.makeComponentSetting(ASK);
    });
    mounted.editor.document = pageWith(BOUND);
    mounted.hook.rerender({ doc: pageWith(BOUND) });
    return mounted;
  }

  it("shares one write between two leaves and the Save while it is out", async () => {
    // Two clicks of the exit, then a Save, while the write is slow: one
    // write, each told it was written, and the binding kept.
    const { hook, editor } = await heldAndBound("ok");
    const planned = route.answer;
    let release: () => void = () => undefined;
    const slow = new Promise<void>(resolve => {
      release = resolve;
    });
    route.answer = body => slow.then(() => planned(body));
    let first: unknown;
    let second: unknown;
    let saving: Promise<unknown> = Promise.resolve();
    await act(async () => {
      first = hook.result.current.writeHeldSettings();
      second = hook.result.current.writeHeldSettings();
      saving = Promise.resolve(form.before?.("save", settled));
      await Promise.resolve();
    });
    release();
    let answers: unknown[] = [];
    await act(async () => {
      answers = await Promise.all([first, second, saving]);
    });
    expect(answers.slice(0, 2)).toEqual([true, true]);
    expect(route.sent.filter(sent => sent.body.dryRun !== true)).toHaveLength(
      1
    );
    expect(editor.document.nodes[0]?.bindings).toEqual(BOUND);
  });

  it("writes each held setting to its component's draft first, and lets the editor close", async () => {
    // The form saves the page; the editor holding the setting is gone by then.
    const { hook, retry } = await heldAndBound("ok");
    let closes: unknown;
    await act(async () => {
      closes = await hook.result.current.writeHeldSettings();
    });
    expect(closes).toBe(true);
    expect(route.sent.at(-1)?.body).toEqual({
      action: { kind: "expose", nodeId: "k", propPath: "text", label: "Title" },
      expect: "f1",
    });
    expect(retry).toHaveBeenCalled();
    // Written: the page's next Save writes it no second time.
    route.sent.length = 0;
    await act(async () => {
      await form.before?.("save", settled);
    });
    expect(route.sent).toEqual([]);
  });

  it("leaves only once the held settings are written", async () => {
    const leave = vi.fn();
    let written: (closes: boolean) => void = () => undefined;
    const write = () =>
      new Promise<boolean>(resolve => {
        written = resolve;
      });
    leavingWithHeldSettings(write, leave)();
    await Promise.resolve();
    expect(leave).not.toHaveBeenCalled();
    written(true);
    await vi.waitFor(() => expect(leave).toHaveBeenCalledTimes(1));
    const refusedLeave = vi.fn();
    leavingWithHeldSettings(async () => false, refusedLeave)();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(refusedLeave).not.toHaveBeenCalled();
    // Nothing held: the leave is the same call, as before.
    const plainLeave = vi.fn();
    leavingWithHeldSettings(() => true, plainLeave)();
    expect(plainLeave).toHaveBeenCalledTimes(1);
  });

  it("leaves with the editor as it is when the writes end", async () => {
    // The author may edit while the writes are in flight, and the leave
    // commits the document it closes over.
    let written: (closes: boolean) => void = () => undefined;
    const write = () =>
      new Promise<boolean>(resolve => {
        written = resolve;
      });
    const before = vi.fn();
    const after = vi.fn();
    const hook = renderHook(
      ({ leave }: { leave: () => void }) =>
        useLeavingWithHeldSettings(write, leave),
      { initialProps: { leave: before } }
    );
    hook.result.current();
    hook.rerender({ leave: after });
    written(true);
    await vi.waitFor(() => expect(after).toHaveBeenCalledTimes(1));
    expect(before).not.toHaveBeenCalled();
  });

  it("closes at once when nothing is held", async () => {
    const { hook } = mount(pageWith());
    let closes: unknown;
    await act(async () => {
      closes = await hook.result.current.writeHeldSettings();
    });
    expect(closes).toBe(true);
    expect(route.sent).toEqual([]);
  });

  it("keeps the editor open, with the binding taken off, when the write is refused", async () => {
    const { hook, editor } = await heldAndBound("conflict");
    let closes: unknown;
    await act(async () => {
      closes = await hook.result.current.writeHeldSettings();
    });
    expect(closes).toBe(false);
    expect(editor.document.nodes[0]?.bindings).toBeUndefined();
    const [words] = toastError.mock.calls[0] as [string];
    expect(words).toContain(
      "“Title” wasn't added to Card, so this page's connection to it was taken off."
    );
  });
});

describe("the page's Save", () => {
  async function heldAndBound(written: Parameters<typeof answers>[0]) {
    answers(written);
    const mounted = mount(pageWith());
    await act(async () => {
      await mounted.hook.result.current.makeComponentSetting(ASK);
    });
    mounted.editor.document = pageWith(BOUND);
    mounted.hook.rerender({ doc: pageWith(BOUND) });
    return mounted;
  }

  it("writes the held change with the fingerprint it was planned against, and reads the library again", async () => {
    const { retry, hook } = await heldAndBound("ok");
    await act(async () => {
      await form.before?.("save", settled);
    });
    expect(route.sent.at(-1)).toEqual({
      path: "/components/card/definition",
      body: {
        action: {
          kind: "expose",
          nodeId: "k",
          propPath: "text",
          label: "Title",
        },
        expect: "f1",
      },
    });
    expect(retry).toHaveBeenCalled();
    // Written: nothing is held, so the next Save writes nothing.
    route.sent.length = 0;
    await act(async () => {
      await form.before?.("save", settled);
    });
    expect(route.sent).toEqual([]);
    expect(hook.result.current.library.definitions.get("card")).toBe(CARD);
    // Written here, so not taken for a setting that was never made while the
    // library reads the component again.
    expect(toastWarning).not.toHaveBeenCalled();
  });

  it("keeps the hold, and says so, when the binding can't be taken off", async () => {
    // The placement was locked while the write was out.
    const { editor } = await heldAndBound("conflict");
    editor.applyAll.mockImplementation(() => null as never);
    let refused: unknown;
    await act(async () => {
      try {
        await form.before?.("save", settled);
      } catch (error) {
        refused = error;
      }
    });
    expect(refused).toBeInstanceOf(Error);
    const [words] = toastError.mock.calls[0] as [string];
    expect(words).toContain("couldn't be taken off");
    // Still owed: the next Save tries the component again.
    route.sent.length = 0;
    await act(async () => {
      await form.before?.("save", settled).catch(() => undefined);
    });
    expect(route.sent.filter(sent => sent.body.dryRun !== true)).toHaveLength(
      1
    );
  });

  it("takes off a binding to a setting the component doesn't have, nothing held", async () => {
    // A page recovered after a reload holds the binding and not the plan.
    const { editor } = mount(
      pageWith({ "overrides.ghost": { $bind: "title", source: "entry" } })
    );
    await whileDrawn(() => form.before?.("save", settled));
    expect(editor.document.nodes[0]?.bindings).toBeUndefined();
    const [words] = toastWarning.mock.calls[0] as [string];
    expect(words).toContain("Card doesn't have");
    expect(route.sent).toEqual([]);
  });

  it("keeps a binding the page was stored with, which the component's draft may lack", async () => {
    // The draft may have taken the setting off while the live component
    // still has it, so only a binding this page never stored is taken off.
    const ghost = pageWith({
      "overrides.ghost": { $bind: "title", source: "entry" },
    });
    const { editor } = mount(ghost, ghost);
    await act(async () => {
      await form.before?.("save", settled);
    });
    expect(editor.applyAll).not.toHaveBeenCalled();
    expect(editor.document.nodes[0]?.bindings).toEqual({
      "overrides.ghost": { $bind: "title", source: "entry" },
    });
    expect(toastWarning).not.toHaveBeenCalled();
  });

  /** A placement of the Card storing the values given. */
  const storing = (overrides: Record<string, unknown>): BlockDocument =>
    ({
      ...pageWith(),
      nodes: [
        {
          id: "p",
          type: COMPONENT_INSTANCE_TYPE,
          version: 1,
          props: { componentId: "card", overrides },
        },
      ],
    }) as BlockDocument;

  it("takes off a value of a property the component doesn't have, nothing held", async () => {
    // A page recovered after a reload keeps the value stored with a property
    // it planned, and not the plan; the page's Save refuses the field as
    // unknown, so the value goes with the property that was never made.
    const { editor } = mount(storing({ ghost: "New" }), pageWith());
    await whileDrawn(() => form.before?.("save", settled));
    expect(editor.applyAll).toHaveBeenCalledTimes(1);
    expect(editor.document.nodes[0]?.props).toEqual({ componentId: "card" });
    const [words] = toastWarning.mock.calls[0] as [string];
    expect(words).toContain("Card doesn't have");
    expect(route.sent).toEqual([]);
  });

  it("has the page drawn without the value before the Save goes on to store it", async () => {
    // The editor commits the document it last drew. A Save asked from the
    // offer of the last visit's changes runs outside any event, where React
    // draws the edit a task later: going on at once stored the value.
    const { drawn } = mount(storing({ ghost: "New" }), pageWith());
    let committed: BlockDocument | undefined;
    await whileDrawn(async () => {
      await form.before?.("save", settled);
      committed = drawn.document;
    });
    expect(committed?.nodes[0]?.props).toEqual({ componentId: "card" });
  });

  it("has the page drawn without the value before leaving for the form", async () => {
    const { hook, drawn } = mount(storing({ ghost: "New" }), pageWith());
    let handed: BlockDocument | undefined;
    await whileDrawn(async () => {
      await hook.result.current.writeHeldBeforeLeaving();
      handed = drawn.document;
    });
    expect(handed?.nodes[0]?.props).toEqual({ componentId: "card" });
  });

  it("keeps a value the page was stored with, taking off only the one never made", async () => {
    const { editor } = mount(
      storing({ old: "Kept", ghost: "New" }),
      storing({ old: "Kept" })
    );
    await whileDrawn(() => form.before?.("save", settled));
    expect(editor.document.nodes[0]?.props).toEqual({
      componentId: "card",
      overrides: { old: "Kept" },
    });
  });

  it("keeps the value of a property held for this Save, and writes the property", async () => {
    answers("ok");
    const { hook, editor } = mount(pageWith(), pageWith());
    await act(async () => {
      await hook.result.current.makeComponentSetting(ASK);
    });
    const typed = storing({ title: "New" });
    editor.document = typed;
    hook.rerender({ doc: typed });
    route.sent.length = 0;
    await act(async () => {
      await form.before?.("save", settled);
    });
    expect(route.sent).toHaveLength(1);
    expect(editor.document).toEqual(typed);
    expect(toastWarning).not.toHaveBeenCalled();
  });

  it("takes a value never made off before leaving for the form, which saves the page", async () => {
    const { hook, editor } = mount(storing({ ghost: "New" }), pageWith());
    const closes = await whileDrawn(() =>
      hook.result.current.writeHeldBeforeLeaving()
    );
    expect(closes).toBe(true);
    expect(editor.document.nodes[0]?.props).toEqual({ componentId: "card" });
  });

  it("refuses a save holding its own copy of the document once, as that copy still has the value taken off", async () => {
    // A header's Save, a section saved and a new component each store the
    // document as it was when asked: going on would store the value this
    // took off. Saved again, they store the document without it.
    const { hook, editor } = mount(storing({ ghost: "New" }), pageWith());
    let goesOn: boolean | undefined;
    await act(async () => {
      goesOn = await hook.result.current.writeHeldSettings();
    });
    expect(goesOn).toBe(false);
    expect(editor.document.nodes[0]?.props).toEqual({ componentId: "card" });
    const [words] = toastWarning.mock.calls[0] as [string];
    expect(words).toContain("was taken off. Save again");

    hook.rerender({ doc: editor.document });
    expect(hook.result.current.writeHeldSettings()).toBe(true);
  });

  it("keeps a value the header edited in place was stored with, which the page never held", async () => {
    // The component's draft dropped "old" and its live version still has it:
    // the header's own stored value of it is judged by the header, not by
    // the page around it.
    const header = storing({ old: "Kept" });
    const applyAll = vi.fn();
    const hook = renderHook(() =>
      useHeldComponentSettings({
        editor: {
          document: header,
          applyAll,
          lockRefusalFor: () => undefined,
        },
        componentLibrary: {
          definitions: new Map([["card", CARD]]),
          components: [],
          titleOf: () => "Card",
          truncated: false,
          state: "ready",
          retry: vi.fn(),
        } as unknown as ComponentLibraryRead,
        stored: pageWith(),
        editing: { target: { kind: "region", document: header } as never },
      })
    );
    expect(hook.result.current.writeHeldSettings()).toBe(true);
    expect(applyAll).not.toHaveBeenCalled();
    expect(toastWarning).not.toHaveBeenCalled();
  });

  /** A page of two placements of the card, each storing its own values. */
  const placing = (
    ...placed: { overrides?: Record<string, unknown>; locked?: boolean }[]
  ): BlockDocument =>
    ({
      ...pageWith(),
      nodes: placed.map(({ overrides, locked }, index) => ({
        id: `p${String(index)}`,
        type: COMPONENT_INSTANCE_TYPE,
        name: `Card ${String(index + 1)}`,
        version: 1,
        props: {
          componentId: "card",
          ...(overrides === undefined ? {} : { overrides }),
        },
        ...(locked === true ? { locked } : {}),
      })),
    }) as BlockDocument;

  it("refuses the Save for a value a lock keeps, naming the block to unlock, and takes off the others", async () => {
    const { editor, drawn } = mount(
      placing(
        { overrides: { ghost: "a" }, locked: true },
        { overrides: { ghost: "b" } }
      ),
      placing({}, {})
    );
    const refused = await whileDrawn(async () => {
      try {
        await form.before?.("save", settled);
        return undefined;
      } catch (error) {
        return error;
      }
    });
    expect(refused).toBeInstanceOf(Error);
    // The lock kept the first; the second's came off.
    expect(drawn.document.nodes.map(node => node.props.overrides)).toEqual([
      { ghost: "a" },
      undefined,
    ]);
    expect(editor.applyAll).toHaveBeenCalledTimes(1);
    const [words, options] = toastError.mock.calls[0] as [
      string,
      { action: { label: string; onClick: () => void } },
    ];
    expect(words).toContain("“Card 1” has a value of a property that Card");
    expect(words).toContain("Unlock Card 1, then save again.");
    expect(options.action.label).toBe("Save again");
    options.action.onClick();
    expect(form.run).toHaveBeenCalledWith("save");
  });

  it("names the block around a placement where that is the one locked", async () => {
    const inner = placing({ overrides: { ghost: "a" } }).nodes;
    const around = (children: unknown): BlockDocument =>
      ({
        ...pageWith(),
        nodes: [
          {
            id: "row",
            type: "core/box",
            name: "Offers",
            version: 1,
            locked: true,
            props: {},
            slots: { children },
          },
        ],
      }) as BlockDocument;
    const { hook } = mount(around(inner), around(placing({}).nodes));
    expect(
      await whileDrawn(() => hook.result.current.writeHeldBeforeLeaving())
    ).toBe(false);
    const [words] = toastError.mock.calls[0] as [string];
    expect(words).toContain("“Card 1”");
    expect(words).toContain("Unlock Offers, then save again.");
  });

  for (const way of ["leaving for the form", "the page's Save"] as const) {
    it(`takes a value off again where an Undo put it back during ${way}`, async () => {
      answers("ok");
      const { hook, editor, drawn } = mount(
        placing({ overrides: { ghost: "a" } }, {}),
        placing({}, {})
      );
      await act(async () => {
        await hook.result.current.makeComponentSetting(ASK);
      });
      // Another placement stores the property held, which is written first.
      const before = placing(
        { overrides: { ghost: "a" } },
        { overrides: { title: "Mine" } }
      );
      editor.document = before;
      hook.rerender({ doc: before });
      const written = route.answer;
      let release: () => void = () => undefined;
      const out = new Promise<void>(resolve => {
        release = resolve;
      });
      route.answer = body => out.then(() => written(body));
      let ending: Promise<unknown> | undefined;
      act(() => {
        ending = Promise.resolve(
          way === "the page's Save"
            ? form.before?.("save", settled)
            : hook.result.current.writeHeldBeforeLeaving()
        );
      });
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 0));
      });
      expect(drawn.document.nodes[0]?.props.overrides).toBeUndefined();
      // Undone while the other property's write is out.
      editor.document = before;
      hook.rerender({ doc: before });
      release();
      let handed: BlockDocument | undefined;
      void ending?.then(() => {
        handed = drawn.document;
      });
      for (let task = 0; task < 3; task += 1) {
        await act(async () => {
          await new Promise(resolve => setTimeout(resolve, 0));
        });
      }
      expect(handed?.nodes.map(node => node.props.overrides)).toEqual([
        undefined,
        { title: "Mine" },
      ]);
    });
  }

  it("writes the setting to the component's draft with a page's Publish too", async () => {
    // Publishing it here would publish the component's other unpublished
    // changes unasked: the publish dialog asks for the component instead.
    await heldAndBound("ok");
    await act(async () => {
      await form.before?.("publish", settled);
    });
    expect(route.sent.at(-1)?.body).toEqual({
      action: { kind: "expose", nodeId: "k", propPath: "text", label: "Title" },
      expect: "f1",
    });
  });

  it("writes nothing for a held change the page no longer binds", async () => {
    answers("ok");
    const { hook } = mount(pageWith());
    await act(async () => {
      await hook.result.current.makeComponentSetting(ASK);
    });
    route.sent.length = 0;
    await act(async () => {
      await form.before?.("save", settled);
    });
    expect(route.sent).toEqual([]);
  });

  for (const written of ["refused", "conflict", "other-id"] as const) {
    it(`takes the binding back off, refuses this Save and offers Save again (${written})`, async () => {
      const { editor } = await heldAndBound(written);
      let refused: unknown;
      await act(async () => {
        try {
          await form.before?.("save", settled);
        } catch (error) {
          refused = error;
        }
      });
      expect(refused).toBeInstanceOf(Error);
      // One edit took the binding off the placement.
      expect(editor.applyAll).toHaveBeenCalledTimes(1);
      expect(editor.document.nodes[0]?.bindings).toBeUndefined();
      // Said in plain words, with the way out.
      expect(toastError).toHaveBeenCalledTimes(1);
      const [words, options] = toastError.mock.calls[0] as [
        string,
        { action: { label: string; onClick: () => void } },
      ];
      expect(words).toContain(
        "“Title” wasn't added to Card, so this page's connection to it was taken off."
      );
      expect(options.action.label).toBe("Save again");
      options.action.onClick();
      expect(form.run).toHaveBeenCalledWith("save");
    });
  }

  it("takes a typed value of a refused setting off, with its binding, and lets the next Save go", async () => {
    answers("conflict");
    // The page was stored with the placement's other value.
    const mounted = mount(pageWith(), {
      ...pageWith(),
      nodes: [
        {
          id: "q",
          type: COMPONENT_INSTANCE_TYPE,
          version: 1,
          props: { componentId: "card", overrides: { a: "b" } },
        },
      ],
    } as BlockDocument);
    await act(async () => {
      await mounted.hook.result.current.makeComponentSetting(ASK);
    });
    // The placement that bound it went; another stores its own value of it.
    const typed = {
      ...pageWith(),
      nodes: [
        {
          id: "q",
          type: COMPONENT_INSTANCE_TYPE,
          version: 1,
          props: { componentId: "card", overrides: { title: "Hi", a: "b" } },
        },
      ],
    } as BlockDocument;
    mounted.editor.document = typed;
    mounted.hook.rerender({ doc: typed });
    await act(async () => {
      await form.before?.("save", settled).catch(() => undefined);
    });
    expect(mounted.editor.applyAll).toHaveBeenCalledTimes(1);
    // Only the refused setting's value went, the placement's others kept.
    expect(mounted.editor.document.nodes[0]?.props).toEqual({
      componentId: "card",
      overrides: { a: "b" },
    });
    expect(toastError.mock.calls[0]?.[0]).toContain(
      "“Title” wasn't added to Card, so this page's value of it was taken off."
    );
    // Dropped: the next Save, of the page as that edit left it, writes
    // nothing and goes on.
    mounted.hook.rerender({ doc: mounted.editor.document });
    route.sent.length = 0;
    await act(async () => {
      await form.before?.("save", settled);
    });
    expect(route.sent).toEqual([]);
  });
});
