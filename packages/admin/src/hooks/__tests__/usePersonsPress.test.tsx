/**
 * Which presses of a button that can't be taken back are a person's, with the
 * page in front of them: by mouse, touch, pen, key and assistive technology.
 *
 * What separates a right hook from a plausible wrong one: a wait counted from
 * the first render, or while the page is hidden or not focused; one that goes
 * on where it was when the focus comes back; a press, or the mouse's place at
 * it, taken for the movement before it; a press begun too early and ended in
 * time; a focus moving between the page's own elements taken for the
 * window's; a person with no mouse who can't answer at all; and one told the
 * same thing for ever.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import type { JSX } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  comeToPage,
  leavePage,
  mouseAt,
  moveMouse,
  pointerDown,
  pointerUp,
  press,
  pressByAssistiveTechnology,
  pressEnter,
  setFocused,
  setPage,
  setVisible,
  wait,
} from "@admin/__tests__/helpers/person-at-page";
import { PressNoteLine } from "@admin/components/shared/PressNoteLine";

import {
  IN_FRONT_LONGER_MS,
  IN_FRONT_MS,
  usePersonsPress,
} from "../usePersonsPress";

const taken = vi.fn();

function Page(): JSX.Element {
  const { buttonRef, onClick, note } = usePersonsPress("Approve", taken);
  return (
    <main>
      <p>What is asked</p>
      <button type="button">Deny</button>
      <button type="button" ref={buttonRef} onClick={onClick}>
        <span>Approve</span>
      </button>
      <PressNoteLine note={note} />
    </main>
  );
}

const approve = () => screen.getByRole("button", { name: "Approve" });
const words = () => screen.getByText("What is asked");
const noteLine = () => document.querySelector("[aria-live=polite]");

const EARLY =
  "Nothing was sent: this page had only just come into view. Read it, then press “Approve” again.";
const EARLY_BY_MOUSE =
  "Nothing was sent: this page had only just come into view. Read it, move the pointer, then press “Approve” again.";
const AT_REST =
  "Nothing was sent. Move the pointer, then press “Approve” again.";

beforeEach(comeToPage);

afterEach(() => {
  leavePage();
  taken.mockClear();
});

describe("a mouse", () => {
  it("is taken once the page was in front for a moment and it has moved since", () => {
    render(<Page />);
    wait(IN_FRONT_MS);
    moveMouse();
    press(approve());
    expect(taken).toHaveBeenCalledTimes(1);
    expect(noteLine()).toBeEmptyDOMElement();
  });

  it("isn't taken before the moment has passed, though it moved", () => {
    render(<Page />);
    wait(IN_FRONT_MS - 1);
    moveMouse();
    press(approve());
    expect(taken).not.toHaveBeenCalled();
    expect(noteLine()).toHaveTextContent(EARLY_BY_MOUSE);
  });

  it("isn't taken for a move made before the moment had passed", () => {
    render(<Page />);
    wait(IN_FRONT_MS - 1);
    moveMouse();
    wait(1);
    press(approve());
    expect(taken).not.toHaveBeenCalled();
    expect(noteLine()).toHaveTextContent(AT_REST);
  });

  it("isn't its own movement: where it is pressed, and what it moves while pressed, count for nothing", () => {
    render(<Page />);
    wait(IN_FRONT_LONGER_MS * 2);
    // Reported where it lies as the page appears, then pressed there.
    mouseAt([200, 200]);
    press(approve(), "mouse", [200, 200]);
    // Pressed again elsewhere, and dragged while it is down.
    pointerDown(approve(), "mouse", [240, 240]);
    fireEvent.pointerMove(approve(), {
      pointerType: "mouse",
      screenX: 300,
      screenY: 300,
      buttons: 1,
    });
    pointerUp(approve());
    press(approve(), "mouse", [300, 300]);
    expect(taken).not.toHaveBeenCalled();
    expect(noteLine()).toHaveTextContent(AT_REST);
  });

  it("isn't moved by a shake of the hand, and is by a move past it", () => {
    render(<Page />);
    wait(IN_FRONT_MS);
    mouseAt([200, 200]);
    mouseAt([202, 203]);
    press(approve(), "mouse", [202, 203]);
    expect(taken).not.toHaveBeenCalled();
    mouseAt([190, 203]);
    press(approve(), "mouse", [202, 203]);
    expect(taken).toHaveBeenCalledTimes(1);
  });

  it("moves here again after it left the page", () => {
    render(<Page />);
    wait(IN_FRONT_MS);
    moveMouse();
    fireEvent(
      document.documentElement,
      new PointerEvent("pointerleave", { pointerType: "mouse" })
    );
    press(approve());
    expect(taken).not.toHaveBeenCalled();
    moveMouse();
    press(approve());
    expect(taken).toHaveBeenCalledTimes(1);
  });

  it("is judged as it goes down, not as it comes up", () => {
    render(<Page />);
    wait(IN_FRONT_MS - 1);
    pointerDown(approve());
    wait(IN_FRONT_LONGER_MS);
    moveMouse();
    pointerUp(approve());
    expect(taken).not.toHaveBeenCalled();
  });

  it("is refused once only where a person comes back from another window by clicking straight on the button", () => {
    render(<Page />);
    wait(IN_FRONT_LONGER_MS);
    setFocused(false);
    wait(IN_FRONT_LONGER_MS);
    setFocused(true);
    press(approve());
    expect(taken).not.toHaveBeenCalled();
    // Both things at once: to read, and to move the mouse.
    expect(noteLine()?.textContent).toBe(EARLY_BY_MOUSE);

    wait(IN_FRONT_MS);
    moveMouse();
    press(approve());
    expect(taken).toHaveBeenCalledTimes(1);
    expect(noteLine()).toBeEmptyDOMElement();
  });

  it("is judged as a mouse by its click, where its press wasn't seen on the button", () => {
    render(<Page />);
    wait(IN_FRONT_LONGER_MS);
    const click = (pointerType: string) =>
      fireEvent(
        approve(),
        new PointerEvent("click", { bubbles: true, detail: 1, pointerType })
      );
    click("mouse");
    expect(taken).not.toHaveBeenCalled();
    expect(noteLine()?.textContent).toBe(AT_REST);
    // Anything else, or a browser that doesn't say: long enough in front.
    click("touch");
    fireEvent.click(approve(), { detail: 1 });
    expect(taken).toHaveBeenCalledTimes(2);
    moveMouse();
    click("mouse");
    expect(taken).toHaveBeenCalledTimes(3);
  });

  it("begins the wait again when pressed during it, wherever that is", () => {
    render(<Page />);
    wait(IN_FRONT_MS - 1);
    press(words());
    wait(IN_FRONT_MS - 1);
    moveMouse();
    press(approve());
    expect(taken).not.toHaveBeenCalled();
    wait(IN_FRONT_MS);
    moveMouse();
    press(approve());
    expect(taken).toHaveBeenCalledTimes(1);
  });
});

describe("the page in front", () => {
  it.each([
    ["not focused", () => setFocused(false), () => setFocused(true)],
    ["hidden", () => setVisible(false), () => setVisible(true)],
  ])("isn't waited for while it is %s", (_what, away, back) => {
    away();
    render(<Page />);
    wait(IN_FRONT_LONGER_MS * 10);
    moveMouse();
    press(approve());
    expect(taken).not.toHaveBeenCalled();

    back();
    moveMouse();
    press(approve());
    expect(taken).not.toHaveBeenCalled();
    expect(noteLine()).toHaveTextContent(EARLY_BY_MOUSE);

    wait(IN_FRONT_MS);
    moveMouse();
    press(approve());
    expect(taken).toHaveBeenCalledTimes(1);
  });

  it.each([
    [
      "lost and gained the focus",
      () => {
        setFocused(false);
        setFocused(true);
      },
    ],
    [
      "was hidden and shown",
      () => {
        setVisible(false);
        setVisible(true);
      },
    ],
    [
      "was shown again by the back button",
      () => {
        fireEvent(window, new Event("pageshow"));
      },
    ],
  ])("is waited for from the start once it %s", (_what, change) => {
    render(<Page />);
    wait(IN_FRONT_LONGER_MS);
    moveMouse();
    change();
    wait(IN_FRONT_MS - 1);
    press(approve(), "touch");
    moveMouse();
    press(approve());
    expect(taken).not.toHaveBeenCalled();
    // That press began the wait once more.
    wait(IN_FRONT_MS);
    moveMouse();
    press(approve());
    expect(taken).toHaveBeenCalledTimes(1);
  });

  it("ends a press under way when it goes", () => {
    render(<Page />);
    wait(IN_FRONT_MS);
    moveMouse();
    pointerDown(approve());
    setFocused(false);
    setFocused(true);
    wait(IN_FRONT_LONGER_MS);
    pointerUp(approve());
    expect(taken).not.toHaveBeenCalled();
  });

  it("is read from the page itself too, where no event tells of it", () => {
    setPage({ focused: false });
    render(<Page />);
    wait(IN_FRONT_LONGER_MS * 2);
    setPage({ focused: true });
    moveMouse();
    press(approve());
    expect(taken).not.toHaveBeenCalled();
    wait(IN_FRONT_MS);
    setPage({ focused: false });
    moveMouse();
    press(approve());
    expect(taken).not.toHaveBeenCalled();
    setPage({ focused: true });
    moveMouse();
    press(approve());
    expect(taken).toHaveBeenCalledTimes(1);
  });
});

describe("a person without a mouse", () => {
  it("answers with a key once they moved to the button by key", () => {
    render(<Page />);
    wait(IN_FRONT_MS);
    fireEvent.keyDown(document.body, { key: "Tab" });
    // The page's own focus moves; the window's doesn't.
    approve().focus();
    pressEnter(approve());
    expect(taken).toHaveBeenCalledTimes(1);
  });

  it("answers with the space bar, judged as it goes down", () => {
    render(<Page />);
    approve().focus();
    wait(IN_FRONT_MS - 1);
    fireEvent.keyDown(approve(), { key: " " });
    wait(IN_FRONT_LONGER_MS);
    fireEvent.keyUp(approve(), { key: " " });
    fireEvent.click(approve(), { detail: 0 });
    expect(taken).not.toHaveBeenCalled();

    fireEvent.keyDown(approve(), { key: " " });
    fireEvent.keyUp(approve(), { key: " " });
    fireEvent.click(approve(), { detail: 0 });
    expect(taken).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["Enter on a button focused already", () => pressEnter(approve())],
    ["a tap", () => press(approve(), "touch")],
    ["a pen that doesn't hover", () => press(approve(), "pen")],
    [
      "a screen reader, a switch or voice control",
      () => pressByAssistiveTechnology(approve()),
    ],
    [
      "assistive technology that sends a pointer of no kind",
      () => press(approve(), ""),
    ],
  ])(
    "answers by %s alone once the page was in front for longer, and not before",
    (_what, answer) => {
      render(<Page />);
      approve().focus();
      wait(IN_FRONT_LONGER_MS - 1);
      answer();
      expect(taken).not.toHaveBeenCalled();
      expect(noteLine()).toHaveTextContent(EARLY);
      wait(1);
      answer();
      expect(taken).toHaveBeenCalledTimes(1);
    }
  );

  it("answers with a tap sooner where they touched the page before it", () => {
    render(<Page />);
    wait(IN_FRONT_MS);
    press(words(), "touch");
    press(approve(), "touch");
    expect(taken).toHaveBeenCalledTimes(1);
  });

  it("isn't answering with a key held down since before", () => {
    render(<Page />);
    approve().focus();
    wait(IN_FRONT_LONGER_MS);
    pressEnter(approve(), true);
    pressEnter(approve(), true);
    expect(taken).not.toHaveBeenCalled();
    pressEnter(approve());
    expect(taken).toHaveBeenCalledTimes(1);
  });
});

describe("a press that isn't taken", () => {
  it("is told in a live region there from the start, and leaves the button and the focus as they were", () => {
    render(<Page />);
    const line = noteLine();
    expect(line).toBeEmptyDOMElement();
    const deny = screen.getByRole("button", { name: "Deny" });
    deny.focus();
    press(approve());
    expect(noteLine()).toBe(line);
    expect(line).toHaveTextContent(EARLY_BY_MOUSE);
    expect(deny).toHaveFocus();
    expect(approve()).toBeEnabled();
    expect(approve()).not.toHaveAttribute("aria-disabled");
  });

  it.each([
    ["a mouse", "mouse", EARLY_BY_MOUSE],
    ["a finger", "touch", EARLY],
  ])(
    "names another way from the third early one in a row, by %s, on a page that never says it is focused",
    (_what, pointerType, early) => {
      setPage({ focused: false });
      render(<Page />);
      const said = [1, 2, 3, 4].map(() => {
        wait(IN_FRONT_LONGER_MS);
        moveMouse();
        press(approve(), pointerType);
        return noteLine()?.textContent;
      });
      const instead = `${early} If this keeps happening, open this page in your own browser.`;
      expect(said).toEqual([early, early, instead, instead]);
      expect(taken).not.toHaveBeenCalled();
    }
  );

  it("counts only early ones in a row", () => {
    render(<Page />);
    press(approve());
    press(approve());
    wait(IN_FRONT_MS);
    press(approve());
    expect(noteLine()?.textContent).toBe(AT_REST);
    setFocused(false);
    press(approve());
    press(approve());
    expect(noteLine()?.textContent).toBe(EARLY_BY_MOUSE);
  });

  it("is told anew each time, and no more once one is taken", () => {
    render(<Page />);
    press(approve());
    const first = noteLine()?.firstElementChild;
    press(approve());
    expect(noteLine()).toHaveTextContent(EARLY_BY_MOUSE);
    // Another element, so a screen reader reads the same words again.
    expect(noteLine()?.firstElementChild).not.toBe(first);
    wait(IN_FRONT_MS);
    moveMouse();
    press(approve());
    expect(taken).toHaveBeenCalledTimes(1);
    expect(noteLine()).toBeEmptyDOMElement();
  });
});
