/**
 * A visibility property's default: a component may hide a block where a
 * placement and its variant choose nothing (`shown: false`), and a variant's
 * or a placement's own choice still wins. A component without the field
 * resolves exactly as it did before the field existed.
 */
import { describe, expect, it } from "vitest";

import {
  COMPONENT_INSTANCE_TYPE,
  DOCUMENT_FORMAT_VERSION,
  type BlockDocument,
  type BlockNode,
  type ComponentDocument,
  type ExposedProperty,
} from "./document";
import { planSetExposureShown } from "./exposure-planners";
import {
  instanceExposure,
  resolveComponentInstances,
} from "./resolve-instances";
import { validateDocument } from "./validation";

const showIntro: ExposedProperty = {
  id: "show-intro",
  label: "Show intro",
  nodeId: "intro",
  propPath: "visibility",
  type: "visibility",
};

function card(property: ExposedProperty = showIntro): ComponentDocument {
  return {
    formatVersion: DOCUMENT_FORMAT_VERSION,
    kind: "component",
    nodes: [
      {
        id: "title",
        type: "core/heading",
        version: 1,
        props: { text: "Our process", level: "h2" },
      },
      {
        id: "intro",
        type: "core/text",
        version: 1,
        props: { text: "How we work" },
      },
    ],
    exposed: [property],
    variants: {
      "with-intro": {
        label: "With intro",
        overrides: { "show-intro": true },
      },
    },
  };
}

const hiddenByDefault = (): ComponentDocument =>
  card({ ...showIntro, shown: false });

function placement(props: Record<string, unknown> = {}): BlockNode {
  return {
    id: "placed",
    type: COMPONENT_INSTANCE_TYPE,
    version: 1,
    props: { componentId: "card", ...props },
  };
}

const page = (node: BlockNode): BlockDocument => ({
  formatVersion: DOCUMENT_FORMAT_VERSION,
  kind: "page",
  nodes: [node],
});

/** The text each block the placement draws holds, in page order. */
function drawn(
  definition: ComponentDocument,
  props: Record<string, unknown> = {}
): unknown[] {
  const composed = resolveComponentInstances(
    page(placement(props)),
    new Map<string, BlockDocument>([["card", definition]])
  );
  return composed.document.nodes.map(node => node.props?.text);
}

/** The value the placement's row for Show intro reads, and where from. */
function row(
  definition: ComponentDocument,
  props: Record<string, unknown> = {}
): { value: unknown; source: string } {
  const state = instanceExposure(definition, placement(props)).properties.find(
    entry => entry.property.id === "show-intro"
  );
  if (state === undefined) throw new Error("no Show intro row");
  return { value: state.value, source: state.source };
}

describe("a block hidden by default", () => {
  it("is not drawn where the placement and its variant choose nothing", () => {
    expect(drawn(hiddenByDefault())).toEqual(["Our process"]);
  });

  it("is drawn where the placement shows it", () => {
    expect(
      drawn(hiddenByDefault(), { overrides: { "show-intro": true } })
    ).toEqual(["Our process", "How we work"]);
  });

  it("is drawn where the chosen variant shows it, and hidden where the placement then hides it", () => {
    expect(drawn(hiddenByDefault(), { variant: "with-intro" })).toEqual([
      "Our process",
      "How we work",
    ]);
    expect(
      drawn(hiddenByDefault(), {
        variant: "with-intro",
        overrides: { "show-intro": false },
      })
    ).toEqual(["Our process"]);
  });

  it("stays hidden under a stored value the resolver ignores", () => {
    expect(
      drawn(hiddenByDefault(), { overrides: { "show-intro": "yes" } })
    ).toEqual(["Our process"]);
  });

  it("reads as hidden on a placement's row, from the component, until the placement chooses", () => {
    expect(row(hiddenByDefault())).toEqual({
      value: false,
      source: "definition",
    });
    expect(
      row(hiddenByDefault(), { overrides: { "show-intro": true } })
    ).toEqual({ value: true, source: "instance" });
  });
});

describe("a component without the field", () => {
  it("draws and reads exactly as a component saying shown", () => {
    const before = card();
    const shown = card({ ...showIntro, shown: true });
    for (const props of [
      {},
      { variant: "with-intro" },
      { overrides: { "show-intro": false } },
    ]) {
      expect(drawn(before, props)).toEqual(drawn(shown, props));
      expect(row(before, props)).toEqual(row(shown, props));
    }
    expect(drawn(before)).toEqual(["Our process", "How we work"]);
    expect(row(before).value).toBeUndefined();
  });
});

describe("the field on a stored component", () => {
  const issuesAt = (definition: ComponentDocument): string[] =>
    validateDocument(definition, {
      breakpoints: { viewport: [], container: [] },
      mode: "forgiving",
    })
      .issues.filter(issue => issue.path.endsWith("/shown"))
      .map(issue => issue.code);

  it("is accepted as true or false on a visibility property", () => {
    expect(issuesAt(hiddenByDefault())).toEqual([]);
    expect(issuesAt(card({ ...showIntro, shown: true }))).toEqual([]);
  });

  it("is refused on any other property, and as anything but a boolean", () => {
    const onText = {
      id: "title-text",
      label: "Title",
      nodeId: "title",
      propPath: "text",
      type: "text",
      shown: false,
    } as ExposedProperty;
    expect(issuesAt(card(onText))).toEqual(["exposed-property-invalid"]);
    const notBoolean = {
      ...showIntro,
      shown: "no",
    } as unknown as ExposedProperty;
    expect(issuesAt(card(notBoolean))).toEqual(["exposed-property-invalid"]);
  });
});

describe("setting whether a block is shown by default", () => {
  it("stores hidden as false and shown as nothing", () => {
    const hidden = planSetExposureShown(card(), "show-intro", false);
    if ("problem" in hidden) throw new Error(hidden.problem);
    expect(hidden.document.exposed?.[0]).toEqual({
      ...showIntro,
      shown: false,
    });
    const shown = planSetExposureShown(hidden.document, "show-intro", true);
    if ("problem" in shown) throw new Error(shown.problem);
    expect(shown.document.exposed?.[0]).toEqual(showIntro);
  });

  it("shows the block again whichever of its visibility fields hid it", () => {
    const second: ExposedProperty = {
      ...showIntro,
      id: "intro-off",
      label: "Intro off",
      shown: false,
    };
    const both: ComponentDocument = {
      ...card(),
      exposed: [showIntro, second],
    };
    expect(drawn(both)).toEqual(["Our process"]);
    const shown = planSetExposureShown(both, "show-intro", true);
    if ("problem" in shown) throw new Error(shown.problem);
    expect(shown.document.exposed).toEqual([
      showIntro,
      { ...showIntro, id: "intro-off", label: "Intro off" },
    ]);
    expect(drawn(shown.document)).toEqual(["Our process", "How we work"]);
  });

  it("refuses a field it does not hold, and a field that is not a visibility", () => {
    expect(planSetExposureShown(card(), "nothing", false)).toEqual({
      problem: "unknown-exposure",
    });
    const text: ExposedProperty = {
      id: "title-text",
      label: "Title",
      nodeId: "title",
      propPath: "text",
      type: "text",
    };
    const refused = planSetExposureShown(card(text), "title-text", false);
    expect("problem" in refused ? refused.problem : undefined).toBe(
      "invalid-exposure"
    );
  });
});
