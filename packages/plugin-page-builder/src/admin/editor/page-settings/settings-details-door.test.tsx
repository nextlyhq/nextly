// @vitest-environment jsdom
/**
 * Page settings on a page that shows its fields in Details: every door the
 * dialog had (the right panel's way to its other fields, a Pages row's
 * Settings, a check's fix at a tab, a field "Show me" reveals) opens Details
 * instead, at the tab asked for, and the dialog itself is never drawn open.
 */
import { act, cleanup, render, screen } from "@testing-library/react";
import type { JSX } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SettingsDoor } from "./settings-door";
import {
  OpenInDetails,
  SettingsTabRequestContext,
  useSettingsTabRequestState,
  type SettingsTabRequest,
} from "./settings-tab-request";

afterEach(cleanup);

let request: SettingsTabRequest | null = null;
const show = vi.fn();
const close = vi.fn();

/** The shell's Settings door, its Page settings a page's Details. */
function Host({ open }: { open: boolean }): JSX.Element {
  const state = useSettingsTabRequestState(() => {});
  request = state;
  return (
    <SettingsTabRequestContext.Provider value={state}>
      <SettingsDoor
        dialog={{
          open,
          openedBy: "request",
          onOpenChange: close,
          returnFocus: () => null,
        }}
        page={pageOpen => (
          <OpenInDetails
            open={pageOpen}
            close={() => close(false)}
            details={{ shown: false, show }}
          />
        )}
        site={tab => <p data-testid="site">{`site on ${tab}`}</p>}
      />
    </SettingsTabRequestContext.Provider>
  );
}

afterEach(() => {
  show.mockReset();
  close.mockReset();
});

describe("a page's Settings doors open its Details", () => {
  it("shows Details, and closes the dialog, for a plain request", () => {
    const { rerender } = render(<Host open={false} />);
    rerender(<Host open />);

    expect(show).toHaveBeenCalledWith(true, undefined);
    expect(close).toHaveBeenCalledWith(false);
    // Nothing of a dialog is drawn.
    expect(document.body.textContent).toBe("");
  });

  it("opens Details at a plugin's tab a check's fix asked for", () => {
    const { rerender } = render(<Host open={false} />);
    act(() => {
      // As a check's "Show me" asks, before the dialog opens.
      request?.ask("nextlyhq-plugin-seo.tab");
    });
    rerender(<Host open />);

    expect(show).toHaveBeenCalledWith(true, {
      tab: "nextlyhq-plugin-seo.tab",
    });
  });

  it.each(["general", "fields"])(
    "opens Details on the page's own fields for Page settings' %s tab",
    tab => {
      const { rerender } = render(<Host open={false} />);
      act(() => {
        request?.ask(tab);
      });
      rerender(<Host open />);

      expect(show).toHaveBeenCalledWith(true, { tab: null });
    }
  );

  it("leaves the site's Settings to its dialog", () => {
    const { rerender } = render(<Host open={false} />);
    act(() => {
      request?.askSite();
    });
    rerender(<Host open />);

    expect(screen.getByTestId("site").textContent).toBe("site on screenSizes");
    expect(show).not.toHaveBeenCalled();
  });
});
