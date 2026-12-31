/**
 * With History open the History button keeps its word and shows as pressed:
 * on every desktop width the word stays however narrow the bar the panel
 * leaves, and on a phone the button still says its name and its state.
 */
import type { FieldConfig } from "nextly/config";
import type { ReactNode } from "react";
import { FormProvider, useForm } from "react-hook-form";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { render, screen } from "@admin/__tests__/utils";

vi.mock("@admin/hooks/useCanRequest", async importOriginal => ({
  ...(await importOriginal<typeof import("@admin/hooks/useCanRequest")>()),
  useCanRequest: () => true,
}));

// The panel itself is not what these tests look at.
vi.mock("@admin/components/features/versions/VersionHistorySheet", () => ({
  VersionHistorySheet: () => null,
}));

import { BarUnderTest as DocumentBar } from "./bar-under-test";

function WithForm({ children }: { children: ReactNode }) {
  const form = useForm();
  return <FormProvider {...form}>{children}</FormProvider>;
}

const fields = [{ name: "title", type: "text" }] as FieldConfig[];

function renderBar(panelMode?: "docked" | "sheet") {
  return render(
    <WithForm>
      <DocumentBar
        mode="edit"
        hasStatus={false}
        collectionSlug="posts"
        entry={{ id: "e1" } as never}
        historyFields={fields}
        isSubmitting={false}
        isDirty={false}
        {...(panelMode ? { panelMode } : {})}
      />
    </WithForm>
  );
}

/** Hidden by a class that hides it at some width, as the bar's labels are. */
function hiddenAt(element: Element): string[] {
  return (element.getAttribute("class") ?? "")
    .split(/\s+/)
    .filter(name => name.endsWith("sr-only"));
}

const word = () =>
  [
    ...screen.getByRole("button", { name: "History" }).querySelectorAll("span"),
  ].find(span => span.textContent === "History");

beforeEach(() => {
  window.history.replaceState(null, "", "/admin/collections/posts/e1");
});
afterEach(() => {
  window.history.replaceState(null, "", "/");
});

describe("the History button with History open", () => {
  it("keeps its word at every desktop width and shows as pressed", () => {
    window.history.replaceState(
      null,
      "",
      "/admin/collections/posts/e1?history=1"
    );
    renderBar("docked");

    const history = screen.getByRole("button", { name: "History" });
    expect(history).toHaveAttribute("aria-pressed", "true");
    // Hidden only below the 1024px breakpoint, never by the bar's own width.
    expect(hiddenAt(word()!)).toEqual(["max-lg:sr-only"]);
  });

  it("on a phone, still says its name and that it is pressed", () => {
    window.history.replaceState(
      null,
      "",
      "/admin/collections/posts/e1?history=1"
    );
    renderBar("sheet");

    const history = screen.getByRole("button", { name: "History" });
    expect(history).toHaveAttribute("aria-pressed", "true");
    expect(history.querySelector("svg")).not.toBeNull();
  });

  it("closed, lets its word give way on a narrow bar, as before", () => {
    renderBar("docked");

    const history = screen.getByRole("button", { name: "History" });
    expect(history).toHaveAttribute("aria-pressed", "false");
    // The bar's own width decides, not the breakpoint.
    expect(hiddenAt(word()!).some(name => name.includes("/toolbar"))).toBe(
      true
    );
  });
});
