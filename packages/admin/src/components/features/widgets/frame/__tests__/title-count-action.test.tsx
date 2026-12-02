/**
 * A title count with one action after its phrase: drawn as a small button beside the count, which
 * runs what the body passed last, while a count without one is drawn exactly as before.
 */
import { describe, expect, it, vi } from "vitest";

import { inFrame } from "@admin/components/features/widgets/__tests__/in-frame";
import { WidgetCard } from "@admin/components/features/widgets/WidgetCard";
import { fireEvent, render, screen } from "@admin/__tests__/utils";

import {
  CardTitleCountContext,
  useCardTitleCount,
  useCardTitleCountAction,
  type TitleCountAction,
} from "../title-count";

function PlainCount({ text }: { text: string }) {
  useCardTitleCount(text);
  return <p>Body</p>;
}

function WithAction({
  text,
  action,
  renders,
}: {
  text: string;
  action: TitleCountAction | undefined;
  renders?: () => void;
}) {
  renders?.();
  useCardTitleCountAction(text, action);
  return <p>Body</p>;
}

describe("a title count with an action", () => {
  it("draws a count without one exactly as before: the phrase, read after the title, and no button", () => {
    render(inFrame(<PlainCount text="2 of 5 done" />, "Set up your project"));
    expect(screen.getByTestId("widget-card-title-count")).toHaveTextContent(
      /^2 of 5 done$/
    );
    expect(screen.queryByTestId("widget-card-title-count-action")).toBeNull();
    expect(
      screen.getByRole("heading", { name: /Set up your project/ })
    ).toHaveAccessibleName("Set up your project, 2 of 5 done");
  });

  it("draws the action after the phrase as a button, which runs what the body passed last", () => {
    const first = vi.fn();
    const last = vi.fn();
    const { rerender } = render(
      inFrame(
        <WithAction
          text="2 of 7 done"
          action={{ words: "1 skipped", activate: first }}
        />,
        "Set up your project"
      )
    );
    expect(screen.getByTestId("widget-card-title-count")).toHaveTextContent(
      "2 of 7 done ·"
    );
    rerender(
      inFrame(
        <WithAction
          text="2 of 7 done"
          action={{ words: "1 skipped", activate: last }}
        />,
        "Set up your project"
      )
    );
    fireEvent.click(screen.getByRole("button", { name: "1 skipped" }));
    expect(last).toHaveBeenCalledTimes(1);
    expect(first).not.toHaveBeenCalled();
  });

  it("keeps the action out of reach in customise mode, with the card's other controls", () => {
    // While arranging, the body is inert: an action that leads into it would be a live control
    // that cannot do what it says.
    render(
      <WidgetCard title="Set up your project" customizing>
        <WithAction
          text="2 of 7 done"
          action={{ words: "1 skipped", activate: () => undefined }}
        />
      </WidgetCard>
    );
    const action = screen.getByTestId("widget-card-title-count-action");
    expect(action.closest("[inert]")).not.toBeNull();
    expect(action.closest("[aria-disabled]")).not.toBeNull();
  });

  it("draws the phrase alone when there is no action", () => {
    render(
      inFrame(
        <WithAction text="2 of 8 done" action={undefined} />,
        "Set up your project"
      )
    );
    expect(screen.getByTestId("widget-card-title-count")).toHaveTextContent(
      /^2 of 8 done$/
    );
    expect(screen.queryByRole("button", { name: /skipped/ })).toBeNull();
  });

  it("reports nothing new when the body passes a new function with the same words", () => {
    // The frame's own report, watched directly: a redundant report is a call here, which a
    // count of the body's renders cannot see.
    const report = vi.fn();
    const drawn = (activate: () => void) => (
      <CardTitleCountContext.Provider value={report}>
        <WithAction
          text="2 of 7 done"
          action={{ words: "1 skipped", activate }}
        />
      </CardTitleCountContext.Provider>
    );
    const { rerender } = render(drawn(() => undefined));
    expect(report).toHaveBeenCalledTimes(1);
    rerender(drawn(() => undefined));
    expect(report).toHaveBeenCalledTimes(1);
    // New words are a new report.
    rerender(
      <CardTitleCountContext.Provider value={report}>
        <WithAction
          text="2 of 7 done"
          action={{ words: "2 skipped", activate: () => undefined }}
        />
      </CardTitleCountContext.Provider>
    );
    expect(report).toHaveBeenCalledTimes(2);
  });
});
