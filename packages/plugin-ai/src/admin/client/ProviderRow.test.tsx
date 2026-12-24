// @vitest-environment jsdom

/**
 * A provider's row says where its key comes from and nothing more, each
 * warning that applies, and offers only what can be done with a key saved
 * here, in both colour modes' tokens alone.
 */
import { fireEvent, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { ProviderKeyView } from "../../keys/store";
import type { ModelsViewProvider, SettingsProvider } from "../contract";

import { expectThemeColours, MODES, renderIn } from "./__tests__/theme";
import { ProviderRow } from "./ProviderRow";

const NONE: ProviderKeyView = {
  provider: "openai",
  source: "none",
  variable: "OPENAI_API_KEY",
  lastFour: null,
  saved: null,
  serverKeyWins: false,
  askAgain: false,
  savingAllowed: true,
};

const SAVED = {
  lastFour: "3f9a",
  setBy: "u1",
  setAt: "2026-11-12T10:00:00.000Z",
  revision: "a1b2c3d4e5f60718",
  readable: true,
};

function provider(
  key: Partial<ProviderKeyView>,
  id = "openai",
  kind: SettingsProvider["kind"] = "openai"
): SettingsProvider {
  return {
    id,
    kind,
    key: { ...NONE, provider: id, ...key },
    proposed: {},
    listChecked: "2026-12-14",
    note: null,
  };
}

function draw(
  one: SettingsProvider,
  options: {
    view?: ModelsViewProvider;
    usedBy?: string[];
    mode?: "light" | "dark";
  } = {}
) {
  const onEnterKey = vi.fn();
  const onRemoveKey = vi.fn();
  const result = renderIn(
    options.mode ?? "light",
    <ul>
      <ProviderRow
        provider={one}
        view={options.view}
        usedBy={options.usedBy ?? []}
        savedBy="Ada Lovelace"
        onEnterKey={onEnterKey}
        onRemoveKey={onRemoveKey}
      />
    </ul>
  );
  return { ...result, onEnterKey, onRemoveKey };
}

/** The whole line a piece of text sits in. */
function lineOf(text: RegExp): string | null | undefined {
  return screen.getByText(text).closest("p")?.textContent;
}

describe("a provider's key line", () => {
  it("names the server's variable for a key from the environment, and offers no save beside it", () => {
    draw(provider({ source: "environment", lastFour: "wren" }));
    expect(lineOf(/Key on the server:/)).toBe(
      "Key on the server: OPENAI_API_KEY"
    );
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("shows a saved key by its last four characters and who saved it, with Replace and Remove saved key", () => {
    const { onEnterKey, onRemoveKey } = draw(
      provider({ source: "stored", lastFour: "3f9a", saved: SAVED })
    );
    expect(lineOf(/Saved here/)).toBe(
      "Saved here ••••ending in 3f9a · added by Ada Lovelace, 12 Nov"
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Replace key for OpenAI" })
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Remove saved key for OpenAI" })
    );
    expect(onEnterKey).toHaveBeenCalledTimes(1);
    expect(onRemoveKey).toHaveBeenCalledTimes(1);
  });

  it("says a saved key that can't be read and asks for it again", () => {
    draw(
      provider({
        source: "stored-unreadable",
        saved: { ...SAVED, readable: false },
        askAgain: true,
      })
    );
    expect(lineOf(/can’t be read/)).toContain(
      "can’t be read: the site secret has changed. Enter the key again."
    );
    expect(
      screen.getByRole("button", { name: "Enter key for OpenAI again" })
    ).toBeTruthy();
  });

  it("says the server's variable isn't set yet, and offers to save the key here", () => {
    draw(provider({}));
    expect(lineOf(/isn’t set yet/)).toBe(
      "Key on the server: OPENAI_API_KEY isn’t set yet. Set it where the site is deployed, then restart."
    );
    expect(
      screen.getByRole("button", { name: "Save key here for OpenAI" })
    ).toBeTruthy();
  });

  it("says no key is needed for a service that names no variable", () => {
    draw(provider({ variable: null }, "ollama", "openai-compatible"));
    expect(screen.getByText("No key needed")).toBeTruthy();
  });

  it("says the server's key is used when both have one", () => {
    draw(
      provider({ source: "environment", serverKeyWins: true, saved: SAVED })
    );
    expect(screen.getByText("The server’s key is used.")).toBeTruthy();
  });

  it("offers no save while the config turns saving off, and says why a saved key isn't used", () => {
    draw(provider({ savingAllowed: false, saved: SAVED, source: "none" }));
    expect(
      screen.queryByRole("button", { name: /Replace|Save a key/ })
    ).toBeNull();
    expect(
      screen.getByText(/isn’t used: saving keys is turned off/)
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Remove saved key for OpenAI" })
    ).toBeTruthy();
  });

  it("draws only the view's named fields: a key in a field it doesn't name never reaches the page", () => {
    const leaky = {
      ...provider({ source: "stored", saved: SAVED }),
      key: {
        ...provider({ source: "stored", saved: SAVED }).key,
        key: "the-whole-key-must-not-show",
      },
    } as SettingsProvider;
    const { container } = draw(leaky);
    expect(container.textContent).not.toContain("the-whole-key");
  });
});

describe("a provider's warnings and roles", () => {
  it("draws each warning that applies, in words, and the roles that use it", () => {
    draw(provider({ source: "environment" }, "google", "google"), {
      view: {
        id: "google",
        address: null,
        warnings: ["free-tier-may-train"],
        candidates: {},
      },
      usedBy: ["Fast", "Vision"],
    });
    expect(
      screen.getByText(
        "A free-tier Google key lets Google use what you send to improve its models. Use a paid key for site content."
      )
    ).toBeTruthy();
    expect(screen.getByText("Used by Fast, Vision")).toBeTruthy();
  });

  it("words Mistral's training warning from Mistral's own terms, by its kind whatever its id", () => {
    draw(provider({ source: "environment" }, "eu-models", "mistral"), {
      view: {
        id: "eu-models",
        address: null,
        warnings: ["free-tier-may-train"],
        candidates: {},
      },
    });
    expect(
      screen.getByText(
        "On Mistral’s free plan, Mistral may use what you send to train its models, and it doesn’t say whether paid plans differ. To opt out, turn off “Anonymous improvement data” under Privacy in Mistral’s Admin panel. (Mistral’s terms, read 23 December 2026.)"
      )
    ).toBeTruthy();
    expect(screen.queryByText(/free-tier/)).toBeNull();
  });

  it("names the Gateway's fallback setting as Vercel names it, to be turned on", () => {
    draw(provider({ source: "environment" }, "gateway", "gateway"), {
      view: {
        id: "gateway",
        address: null,
        warnings: ["gateway-falls-back-to-vercel-keys"],
        candidates: {},
      },
    });
    expect(
      screen.getByText(
        "With your own key, the Gateway falls back to Vercel’s keys when yours fails, unless “No Fallback to Vercel Keys” is turned on in Vercel."
      )
    ).toBeTruthy();
  });

  it("draws an OpenAI-compatible service's address and its unencrypted warning", () => {
    draw(provider({ variable: null }, "remote", "openai-compatible"), {
      view: {
        id: "remote",
        address: "http://models.example.com/v1",
        warnings: ["unencrypted-address"],
        candidates: {},
      },
    });
    expect(screen.getByText("http://models.example.com/v1")).toBeTruthy();
    expect(
      screen.getByText(
        "This address isn’t HTTPS and isn’t on this machine, so content travels to it unencrypted."
      )
    ).toBeTruthy();
    expect(screen.getByText("Not used by any role yet")).toBeTruthy();
  });

  it.each(MODES)("takes its colours from the theme's tokens in %s", mode => {
    const { container } = draw(
      provider({ source: "stored-unreadable", saved: SAVED, askAgain: true }),
      {
        mode,
        view: {
          id: "openai",
          address: null,
          warnings: ["gateway-falls-back-to-vercel-keys"],
          candidates: {},
        },
      }
    );
    expectThemeColours(container);
  });
});
