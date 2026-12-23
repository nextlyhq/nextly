// @vitest-environment jsdom

/**
 * A role's row: a role set in the config is read-only and says where to
 * change it; an untested model is marked; a fallback says where it sends
 * content; a role with no model offers Choose.
 */
import { fireEvent, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { SettingsRole } from "../contract";

import { expectThemeColours, MODES, renderIn } from "./__tests__/theme";
import { RoleRow } from "./RoleRow";

const names: Record<string, string> = {
  openai: "OpenAI",
  anthropic: "Anthropic",
};
const nameOf = (id: string) => names[id] ?? id;

function draw(model: SettingsRole, mode: "light" | "dark" = "light") {
  const onChange = vi.fn();
  const result = renderIn(
    mode,
    <ul>
      <RoleRow
        role="writer"
        model={model}
        nameOf={nameOf}
        canChoose
        onChange={onChange}
      />
    </ul>
  );
  return { ...result, onChange };
}

const WRITER: NonNullable<SettingsRole> = {
  role: "writer",
  provider: "anthropic",
  model: "claude-sonnet-4-5",
  tested: "known",
  setIn: "settings",
  secondProvider: false,
};

describe("a role's row", () => {
  it("shows a role set in the config read-only, tagged, and says where to change it", () => {
    draw({ ...WRITER, setIn: "config" });
    expect(screen.getByText("Set in config")).toBeTruthy();
    expect(screen.getByText(/Change it in/).textContent).toBe(
      "Change it in nextly.config.ts."
    );
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("offers Change for a role set here, naming the role", () => {
    const { onChange } = draw(WRITER);
    fireEvent.click(
      screen.getByRole("button", { name: "Change the model for Writer" })
    );
    expect(onChange).toHaveBeenCalledWith("writer");
    expect(screen.queryByText("Set in config")).toBeNull();
  });

  it("marks a model nothing has tested", () => {
    draw({ ...WRITER, tested: "untested" });
    expect(screen.getByText("Untested")).toBeTruthy();
  });

  it("says where a fallback sends content", () => {
    draw({
      ...WRITER,
      secondProvider: true,
      fallback: { provider: "openai", model: "gpt-5", tested: "known" },
    });
    expect(screen.getByText(/Fallback:/).textContent).toBe(
      "Fallback: gpt-5 · OpenAI. If Anthropic fails, content for this role may go to OpenAI."
    );
  });

  it("says a role with no model leaves its tasks hidden, and offers Choose", () => {
    draw(null);
    expect(
      screen.getByText("No model. Tasks that need it stay hidden.")
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Choose a model for Writer" })
    ).toBeTruthy();
  });

  it.each(MODES)("takes its colours from the theme's tokens in %s", mode => {
    const { container } = draw(
      { ...WRITER, tested: "untested", setIn: "config" },
      mode
    );
    expectThemeColours(container);
  });
});
