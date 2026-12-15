// @vitest-environment jsdom
/**
 * The page's Code tab stays drawn in Details across switches, its boxes
 * holding their own text: a change to the page's code or CSS made elsewhere
 * (Undo in the bar) draws them afresh, and the boxes' own Keep does not.
 */
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { useRedrawnOnOutsideChange } from "./settings-dialog";

type Code = Parameters<typeof useRedrawnOnOutsideChange>[0];
type Css = Parameters<typeof useRedrawnOnOutsideChange>[1];

/** The page's code and CSS as the editor holds them, with their writes. */
function page(initial: { code?: Code["value"]; css?: string }) {
  const state = { code: initial.code, css: initial.css };
  const code: Code = {
    value: state.code,
    set: next => {
      state.code = next ?? undefined;
      return true;
    },
  };
  const css: Css = {
    value: state.css,
    set: next => {
      state.css = next ?? undefined;
      return true;
    },
  };
  return { state, code, css };
}

describe("the Code tab kept in Details", () => {
  it("is drawn afresh when the page's CSS changes from outside", () => {
    const { code, css } = page({ css: "a{}" });
    const { result, rerender } = renderHook(
      props => useRedrawnOnOutsideChange(props.code, props.css),
      { initialProps: { code, css } }
    );
    const before = result.current.generation;

    // Undo in the bar takes the CSS back.
    rerender({ code, css: { ...css, value: undefined } });
    expect(result.current.generation).toBe(before + 1);
  });

  it("is left as it is for a change its own Keep made", () => {
    const { state, code, css } = page({ css: "a{}" });
    const { result, rerender } = renderHook(
      props => useRedrawnOnOutsideChange(props.code, props.css),
      { initialProps: { code, css } }
    );
    const before = result.current.generation;

    act(() => {
      result.current.css.set("b{}");
    });
    rerender({ code, css: { ...css, value: state.css } });
    expect(result.current.generation).toBe(before);

    // The next change from outside still draws it afresh.
    rerender({ code, css: { ...css, value: "c{}" } });
    expect(result.current.generation).toBe(before + 1);
  });

  it("refuses a write from boxes an outside change has since drawn afresh", () => {
    const { state, code, css } = page({ css: "a{}" });
    const { result, rerender } = renderHook(
      props => useRedrawnOnOutsideChange(props.code, props.css),
      { initialProps: { code, css } }
    );
    // A check started in the boxes as drawn now, still on its way.
    const stale = result.current.css.set;

    rerender({ code, css: { ...css, value: undefined } });
    let made = true;
    act(() => {
      made = stale("b{}");
    });
    expect(made).toBe(false);
    expect(state.css).toBe("a{}");
  });
});
