// @vitest-environment jsdom

/**
 * The frame the page editor draws around an entry's own design: asked only
 * for a saved entry's own page, cut where the site draws the edited field,
 * named, and with "Edit frame" only for someone who may update templates,
 * which opens the frame in a new tab.
 */
import { renderHook, cleanup } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  identity: null as null | {
    kind: "collection" | "single";
    slug: string;
    documentId?: string;
  },
  mayUpdateTemplates: true,
  paths: [] as string[],
  answer: undefined as unknown,
  locale: undefined as string | undefined,
}));

vi.mock("@nextlyhq/plugin-sdk/admin", async importOriginal => ({
  ...(await importOriginal<typeof import("@nextlyhq/plugin-sdk/admin")>()),
  useDocumentIdentity: () => state.identity,
  useDocumentLocale: () =>
    state.locale === undefined ? null : { code: state.locale },
  usePluginRoute: (args: { path: string; enabled?: boolean }) => {
    if (args.enabled !== false) state.paths.push(args.path);
    return {
      data: args.enabled === false ? undefined : state.answer,
      error: null,
      refetch: () => undefined,
    };
  },
}));
vi.mock("@nextlyhq/plugin-sdk/client", () => ({
  useCan: (permission: string) =>
    permission === "update-templates" && state.mayUpdateTemplates,
}));

const { UsageHereField } = await import("../design/usage-here");
const { ENTRY_FRAME_WORDS, useEntryFrame, useFramedRegions } = await import(
  "./entry-frame"
);

const node = (id: string, type = "core/heading", props = {}) => ({
  id,
  type,
  version: 1,
  props,
});

/** The lookup's answer with a published frame around the `design` field. */
function answerWith(nodes: unknown[]) {
  return {
    items: [],
    meta: {
      templatesCollection: "templates",
      frame: {
        id: "t1",
        title: "Case study",
        document: { formatVersion: 1, kind: "template", nodes },
        definitions: {
          badge: { formatVersion: 1, kind: "component", nodes: [node("b")] },
          broken: "not a document",
        },
      },
    },
  };
}

const FRAMED = answerWith([
  node("strip"),
  node("ec", "core/entry-content", { field: "design" }),
  node("related"),
]);

function frameFor(kind: "page" | "template" = "page", field = "design") {
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(UsageHereField.Provider, { value: field }, children);
  return renderHook(() => useEntryFrame({ kind }), { wrapper }).result.current;
}

beforeEach(() => {
  state.identity = { kind: "collection", slug: "cases", documentId: "c1" };
  state.mayUpdateTemplates = true;
  state.paths = [];
  state.answer = FRAMED;
  state.locale = undefined;
});

afterEach(cleanup);

describe("the page editor's frame around an entry's design", () => {
  it("asks the entry's lookup for its frame, and draws its top and bottom around the design", () => {
    const frame = frameFor();
    expect(state.paths).toEqual([
      "/templates/entry-designs?collection=cases&entry=c1&frame=1",
    ]);
    expect(frame?.before?.nodes.map(each => each.id)).toEqual(["strip"]);
    expect(frame?.after?.nodes.map(each => each.id)).toEqual(["related"]);
    expect(frame?.tag).toBe(ENTRY_FRAME_WORDS.tag("Case study"));
    expect(frame?.note).toBeUndefined();
  });

  it("asks for the frame in the language being edited", () => {
    state.locale = "fr";
    frameFor();
    expect(state.paths).toEqual([
      "/templates/entry-designs?collection=cases&entry=c1&frame=1&locale=fr",
    ]);
  });

  it("offers Edit frame to someone who may update templates, opening the frame in a new tab", () => {
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    const frame = frameFor();
    expect(frame?.edit?.text).toBe("Edit frame");
    expect(frame?.edit?.hint).toBe("Opens the frame in a new tab");
    frame?.edit?.onEdit();
    expect(open).toHaveBeenCalledWith(
      "/admin/collections/templates/t1/builder",
      "_blank",
      "noopener"
    );
    open.mockRestore();
  });

  it("still draws the frame for someone who may not update templates, without Edit frame", () => {
    state.mayUpdateTemplates = false;
    const frame = frameFor();
    expect(frame?.before).toBeDefined();
    expect(frame?.edit).toBeUndefined();
  });

  it("asks nothing for a template, an entry not saved yet or a Single", () => {
    expect(frameFor("template")).toBeUndefined();
    state.identity = { kind: "collection", slug: "cases" };
    expect(frameFor()).toBeUndefined();
    state.identity = { kind: "single", slug: "home", documentId: "h" };
    expect(frameFor()).toBeUndefined();
    expect(state.paths).toEqual([]);
  });

  it("draws nothing where the lookup answers no frame", () => {
    state.answer = {
      items: [],
      meta: { templatesCollection: "templates", frame: null },
    };
    expect(frameFor()).toBeUndefined();
  });

  it("draws the frame's components with the published definitions the read answered", () => {
    const frame = frameFor();
    expect([...(frame?.definitions?.keys() ?? [])]).toEqual(["badge"]);
  });

  it("asks the canvas's bindings of the frame's parts too, after the page's regions", () => {
    const header = {
      document: { formatVersion: 1, kind: "page", nodes: [] } as never,
    };
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(UsageHereField.Provider, { value: "design" }, children);
    const asked = renderHook(() => useFramedRegions([header], "page"), {
      wrapper,
    }).result.current;
    expect(asked[0]).toBe(header);
    expect(asked.slice(1).map(part => part.document.nodes[0]?.id)).toEqual([
      "strip",
      "related",
    ]);
    expect(asked[1]?.definitions?.has("badge")).toBe(true);
    const plain = renderHook(() => useFramedRegions([header], "template"), {
      wrapper,
    }).result.current;
    expect(plain).toEqual([header]);
  });

  it("draws the whole frame above, saying so, where the site draws another field in it", () => {
    const frame = frameFor("page", "body");
    expect(frame?.before?.nodes.map(each => each.id)).toEqual([
      "strip",
      "ec",
      "related",
    ]);
    expect(frame?.after).toBeUndefined();
    expect(frame?.note).toBe(ENTRY_FRAME_WORDS.notPlaced);
  });
});
