/**
 * The comparison bar names the version on screen by its own label: its name,
 * or else when it was saved, first; then by whom, whether it was published,
 * and its number second. Never the live document's status.
 */
import { describe, expect, it } from "vitest";

import { render, screen } from "@admin/__tests__/utils";
import { formatDateTime } from "@admin/lib/dates/format";
import type { VersionMeta } from "@admin/services/versionApi";

import { VersionComparisonBar } from "../VersionComparisonBar";

const SAVED_AT = "2026-11-24T16:05:00.000Z";

function version(overrides: Partial<VersionMeta> = {}): VersionMeta {
  return {
    id: "v3",
    versionNo: 3,
    status: "draft",
    isAutosave: false,
    label: null,
    locale: null,
    sourceVersionNo: null,
    createdBy: "u1",
    author: { id: "u1", name: "Ana Ruiz" },
    createdAt: SAVED_AT,
    updatedAt: SAVED_AT,
    ...overrides,
  };
}

function renderBar(about: VersionMeta | null, lifecycle?: boolean) {
  return render(
    <VersionComparisonBar
      versionNo={3}
      about={about}
      {...(lifecycle === undefined ? {} : { lifecycle })}
      comparedWith={{ kind: "version", versionNo: 2 }}
      changes={{
        kind: "ready",
        changed: 1,
        total: 4,
        incomplete: false,
        whenNone: "identical",
      }}
      position={0}
      onMove={() => {}}
    />
  );
}

/** The line that says which version is on screen. */
const viewingLine = () =>
  screen.getByText(
    (_, element) =>
      element?.tagName === "P" &&
      (element.textContent ?? "").startsWith("Viewing")
  );

describe("the version's own label in the comparison bar", () => {
  it("leads with when an unnamed version was saved, its number second", () => {
    renderBar(version({ status: "published" }));

    const when = formatDateTime(SAVED_AT);
    expect(viewingLine()).toHaveTextContent(
      `Viewing ${when}Ana Ruiz · Published · v3`
    );
  });

  it("leads with a named version's name, then when, by whom, a draft, and its number", () => {
    renderBar(version({ label: "Launch copy" }));

    const when = formatDateTime(SAVED_AT);
    expect(viewingLine()).toHaveTextContent(
      `Viewing “Launch copy”${when} · Ana Ruiz · Draft · v3`
    );
  });

  it("says the version's number until its record has arrived", () => {
    renderBar(null);

    expect(viewingLine()).toHaveTextContent("Viewing Version 3");
  });

  it("never says the live document's status", () => {
    renderBar(version({ status: "published" }));

    expect(screen.queryByText("Changed")).not.toBeInTheDocument();
  });

  it("says a document's own status word where there is no draft/published lifecycle", () => {
    // A document without the lifecycle records its own status ("archived"),
    // which is not a draft; calling it one would say the version was
    // unpublished work.
    renderBar(version({ status: "archived" }), false);

    expect(viewingLine()).toHaveTextContent("Archived");
    expect(viewingLine()).not.toHaveTextContent("Draft");
  });

  it("keeps the two lifecycle words where the lifecycle exists", () => {
    const draft = renderBar(version({ status: "draft" }), true);
    expect(viewingLine()).toHaveTextContent("Draft");
    draft.unmount();
    renderBar(version({ status: "published" }), true);
    expect(viewingLine()).toHaveTextContent("Published");
  });
});
