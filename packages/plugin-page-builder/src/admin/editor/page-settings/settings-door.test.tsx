// @vitest-environment jsdom
/**
 * Which Settings the editor's one dialog is: the site's for the gear and for
 * an ask for Screen sizes, Page settings for the editor's requests and for a
 * field "Show me" reveals, an ask made while it is open moving it, and Page
 * settings kept mounted while the site's shows.
 */
import { act, cleanup, render, screen } from "@testing-library/react";
import type { JSX } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SettingsDoor, type SettingsDialogState } from "./settings-door";
import {
  SettingsTabRequestContext,
  useSettingsTabRequestState,
  type SettingsTabRequest,
} from "./settings-tab-request";

afterEach(cleanup);

let request: SettingsTabRequest | null = null;
/** Where the site's Settings, as last drawn, hands focus back as it closes. */
let siteReturn: (() => HTMLElement | null) | null = null;
/** The shell's own choice: its Settings button, as the gear opened it. */
const gear = document.createElement("button");

function Host({
  open,
  openedBy,
}: {
  open: boolean;
  openedBy: SettingsDialogState["openedBy"];
}): JSX.Element {
  const state = useSettingsTabRequestState(() => {});
  request = state;
  return (
    <SettingsTabRequestContext.Provider value={state}>
      <SettingsDoor
        dialog={{
          open,
          openedBy,
          onOpenChange: vi.fn(),
          returnFocus: () => gear,
        }}
        page={pageOpen => (
          <p data-testid="page">{pageOpen ? "page open" : "page closed"}</p>
        )}
        site={(tab, returnFocus) => {
          siteReturn = returnFocus;
          return <p data-testid="site">{`site on ${tab}`}</p>;
        }}
      />
    </SettingsTabRequestContext.Provider>
  );
}

function shown(): string {
  return [screen.queryByTestId("page"), screen.queryByTestId("site")]
    .map(node => node?.textContent ?? "-")
    .join(" | ");
}

describe("the editor's Settings door", () => {
  it("opens the site's Settings from the gear, and Page settings for a request", () => {
    const { rerender } = render(<Host open={false} openedBy="rail" />);
    rerender(<Host open openedBy="rail" />);
    // Page settings stays mounted, closed, under the site's Settings.
    expect(shown()).toBe("page closed | site on general");
    rerender(<Host open={false} openedBy="rail" />);
    // Closing keeps what it was, so it closes as the site's Settings.
    expect(shown()).toBe("page closed | site on general");
    rerender(<Host open openedBy="request" />);
    expect(shown()).toBe("page open | -");
  });

  it("opens Page settings for a field Show me reveals, even after the gear", () => {
    const { rerender } = render(<Host open openedBy="rail" />);
    rerender(<Host open={false} openedBy="rail" />);
    act(() => request?.askPage());
    rerender(<Host open openedBy="rail" />);
    expect(shown()).toBe("page open | -");
    // Taken once shown: the gear opens the site's Settings again next time.
    rerender(<Host open={false} openedBy="rail" />);
    rerender(<Host open openedBy="rail" />);
    expect(shown()).toBe("page closed | site on general");
  });

  it("moves to Screen sizes when they are asked for while Page settings is open, and the ask is used up", () => {
    const { rerender } = render(<Host open openedBy="request" />);
    expect(shown()).toBe("page open | -");
    act(() => request?.askSite());
    rerender(<Host open openedBy="request" />);
    expect(shown()).toBe("page closed | site on screenSizes");
    expect(request?.siteAsked()).toBeUndefined();
    rerender(<Host open={false} openedBy="request" />);
    rerender(<Host open openedBy="request" />);
    expect(shown()).toBe("page open | -");
  });

  it("opens the site's Settings on the tab asked for, as Manage fonts asks for Fonts", () => {
    const { rerender } = render(<Host open={false} openedBy="request" />);
    act(() => request?.askSite("fonts"));
    rerender(<Host open openedBy="request" />);
    expect(shown()).toBe("page closed | site on fonts");
    expect(request?.siteAsked()).toBeUndefined();
    // Asked while Page settings is open, it moves there too.
    rerender(<Host open={false} openedBy="request" />);
    rerender(<Host open openedBy="request" />);
    expect(shown()).toBe("page open | -");
    act(() => request?.askSite("fonts"));
    rerender(<Host open openedBy="request" />);
    expect(shown()).toBe("page closed | site on fonts");
  });

  it("hands focus back to the control that asked for the site's Settings, and to the shell's choice once it is gone", () => {
    const asker = document.createElement("button");
    document.body.append(asker);
    asker.focus();
    const { rerender } = render(<Host open={false} openedBy="request" />);
    act(() => request?.askSite("fonts"));
    rerender(<Host open openedBy="request" />);
    expect(siteReturn?.()).toBe(asker);
    // Gone by the time Settings closes: the shell's own choice.
    asker.remove();
    expect(siteReturn?.()).toBe(gear);
    // Opened by the gear, with nothing asked: the shell's choice again.
    document.body.append(asker);
    asker.focus();
    rerender(<Host open={false} openedBy="request" />);
    rerender(<Host open openedBy="rail" />);
    expect(shown()).toBe("page closed | site on general");
    expect(siteReturn?.()).toBe(gear);
    asker.remove();
  });

  it("hands focus to Manage fonts as Design draws it now, where Design was drawn afresh meanwhile", () => {
    const manage = (): HTMLButtonElement => {
      const button = document.createElement("button");
      button.setAttribute("data-fonts-manage", "");
      document.body.append(button);
      return button;
    };
    const asker = manage();
    asker.focus();
    const { rerender } = render(<Host open={false} openedBy="request" />);
    act(() => request?.askSite("fonts"));
    rerender(<Host open openedBy="request" />);
    asker.remove();
    const redrawn = manage();
    expect(siteReturn?.()).toBe(redrawn);
    redrawn.remove();
    expect(siteReturn?.()).toBe(gear);
  });
});
