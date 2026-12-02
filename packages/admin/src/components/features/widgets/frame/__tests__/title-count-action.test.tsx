/**
 * A title count with one action after its phrase: drawn as a small button beside the count, which
 * runs what the body passed last, while a count without one is drawn exactly as before.
 */
import { describe, expect, it, vi } from "vitest";

import { inFrame } from "@admin/components/features/widgets/__tests__/in-frame";
import { fireEvent, render, screen } from "@admin/__tests__/utils";

import {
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
    const renders = vi.fn();
    const { rerender } = render(
      inFrame(
        <WithAction
          text="2 of 7 done"
          action={{ words: "1 skipped", activate: () => undefined }}
          renders={renders}
        />,
        "Set up your project"
      )
    );
    const settled = renders.mock.calls.length;
    rerender(
      inFrame(
        <WithAction
          text="2 of 7 done"
          action={{ words: "1 skipped", activate: () => undefined }}
          renders={renders}
        />,
        "Set up your project"
      )
    );
    // One render for the rerender itself, and none set off by a report.
    expect(renders.mock.calls.length).toBe(settled + 1);
  });
});
