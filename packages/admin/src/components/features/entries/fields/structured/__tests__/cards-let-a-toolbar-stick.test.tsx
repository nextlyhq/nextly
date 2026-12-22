/**
 * The cards a group, a repeater and a field group draw around their fields make no scroll
 * container: an element with `overflow` hidden, auto or scroll becomes the scrolling box a sticky
 * child sticks to, so a rich-text toolbar inside such a card would scroll away with the page
 * instead of staying below the document's bar. The cards clip their rounded corners with
 * `overflow-clip`, which makes none, and keep the formatting context `overflow-hidden` gave them
 * with `flow-root`, so their fields' margins and floats sit as before.
 *
 * Read from the class names the cards are drawn with, since jsdom computes no styles.
 */
import type { GroupFieldConfig, RepeaterFieldConfig } from "nextly/config";
import type { ReactElement } from "react";
import {
  FormProvider,
  useForm,
  type Control,
  type FieldValues,
} from "react-hook-form";
import { describe, expect, it } from "vitest";

import { render, screen } from "@admin/__tests__/utils";

import {
  ComponentInput,
  type EnrichedComponentFieldConfig,
} from "../ComponentInput";
import { GroupInput } from "../GroupInput";
import { RepeaterInput } from "../RepeaterInput";

/** The class names that make an element a scroll container. */
const SCROLL_CONTAINER = /(^|\s)overflow(-[xy])?-(hidden|auto|scroll)(\s|$)/;

function Form({
  values,
  children,
}: {
  values: Record<string, unknown>;
  children: (control: Control<FieldValues>) => ReactElement;
}) {
  const methods = useForm<FieldValues>({ defaultValues: values });
  return <FormProvider {...methods}>{children(methods.control)}</FormProvider>;
}

const text = { type: "text", name: "words", label: "Words" } as never;

/** The cards drawn, by the attribute every card carries, and the fields drawn inside them. */
function drawn(container: HTMLElement): { cards: number; fields: number } {
  return {
    cards: container.querySelectorAll("[data-field-card]").length,
    fields: Array.from(container.querySelectorAll("label")).filter(
      label => label.textContent?.trim() === "Words"
    ).length,
  };
}

/** The cards that clip their corners without the formatting context that keeps margins inside. */
function clippedWithoutContext(container: HTMLElement): string[] {
  return Array.from(
    container.querySelectorAll<HTMLElement>("[data-field-card]")
  )
    .map(element => element.getAttribute("class") ?? "")
    .filter(
      name =>
        !/(^|\s)overflow-clip(\s|$)/.test(name) ||
        !/(^|\s)flow-root(\s|$)/.test(name)
    );
}

/** The elements drawn with a class that would make them a scroll container. */
function scrollContainers(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll<HTMLElement>("[class]"))
    .map(element => element.getAttribute("class") ?? "")
    .filter(name => SCROLL_CONTAINER.test(name));
}

describe("the cards around fields make no scroll container", () => {
  it("a group", () => {
    const field: GroupFieldConfig = {
      type: "group",
      name: "address",
      label: "Address",
      fields: [text],
    };
    const { container } = render(
      <Form values={{}}>
        {() => <GroupInput name="address" field={field} />}
      </Form>
    );

    // The group's card and its field, drawn before anything is judged of them.
    expect(drawn(container)).toEqual({ cards: 1, fields: 1 });
    expect(scrollContainers(container)).toEqual([]);
    expect(clippedWithoutContext(container)).toEqual([]);
  });

  it("a repeater and its rows", () => {
    const field: RepeaterFieldConfig = {
      type: "repeater",
      name: "rows",
      label: "Rows",
      fields: [text],
    };
    const { container } = render(
      <Form values={{ rows: [{ words: "one" }, { words: "two" }] }}>
        {control => (
          <RepeaterInput
            name={"rows" as never}
            field={field}
            control={control}
          />
        )}
      </Form>
    );

    // The repeater's card and each of its two rows' (folded, so their fields are not drawn yet).
    expect(drawn(container)).toEqual({ cards: 3, fields: 0 });
    expect(screen.getByText("(2)")).toBeTruthy();
    expect(scrollContainers(container)).toEqual([]);
    expect(clippedWithoutContext(container)).toEqual([]);
  });

  it("a field group, alone and as a list", () => {
    const single: EnrichedComponentFieldConfig = {
      type: "component",
      name: "card",
      label: "Card",
      component: "card",
      repeatable: false,
      componentFields: [text],
    };
    const list: EnrichedComponentFieldConfig = {
      ...single,
      name: "cards",
      label: "Cards",
      repeatable: true,
    };
    const { container } = render(
      <Form values={{ card: { words: "card" }, cards: [{ words: "one" }] }}>
        {control => (
          <>
            <ComponentInput name="card" field={single} control={control} />
            <ComponentInput name="cards" field={list} control={control} />
          </>
        )}
      </Form>
    );

    // The field group's card and the list's row, each with its field.
    expect(drawn(container)).toEqual({ cards: 2, fields: 2 });
    expect(scrollContainers(container)).toEqual([]);
    expect(clippedWithoutContext(container)).toEqual([]);
  });
});
