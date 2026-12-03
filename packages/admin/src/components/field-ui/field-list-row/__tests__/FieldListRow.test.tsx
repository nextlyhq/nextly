/**
 * The field list row as the agreed board draws it: each part read from the
 * page, for each core type, the selected state's marker, the width badge and
 * its spoken words, and one field drawn alike on three surfaces' settings.
 */
import { describe, expect, it } from "vitest";

import { render, screen, within } from "@admin/__tests__/utils";
import { userFieldRowBadges } from "@admin/pages/dashboard/users/fields/user-field-rows";

import { FieldListRow, type FieldListRowBadge } from "../FieldListRow";
import { fieldTypeMark } from "../type-marks";
import { widthBadge } from "../width-badge";

/** A row's parts as a person reads them. */
function partsOf(row: HTMLElement) {
  const mark = within(row).getByTestId("field-type-mark").textContent;
  const text = row.textContent ?? "";
  return { mark, text };
}

describe("a field list row", () => {
  it.each([
    ["text", "Aa", "Title", "Text", "title"],
    ["textarea", "¶", "Excerpt", "Long text", "excerpt"],
    ["richText", "RT", "Body", "Rich text", "body"],
    ["upload", "IMG", "Cover image", "Image or file", "cover"],
    ["date", "DATE", "Published at", "Date", "published_at"],
    ["relationship", "LINK", "Category", "Link to entries", "category"],
    ["select", "SEL", "Role", "Dropdown", "role"],
    ["repeater", "REP", "Authors", "Repeating rows", "authors"],
    ["chips", "TAG", "Keywords", "Tags", "keywords"],
    ["fieldGroup", "FG", "SEO", "Field group", "seo"],
  ])(
    "draws a %s field's mark, label, type and name",
    (type, mark, label, typeName, name) => {
      render(
        <FieldListRow
          data-testid="row"
          type={type}
          label={label}
          typeName={typeName}
          name={name}
          badges={[]}
        />
      );
      const row = screen.getByTestId("row");
      expect(partsOf(row).mark).toBe(mark);
      expect(within(row).getByText(label)).toBeInTheDocument();
      expect(within(row).getByText(typeName)).toBeInTheDocument();
      expect(within(row).getByText(name)).toBeInTheDocument();
    }
  );

  it("gives a type with no mark of its own the first letters of its name", () => {
    expect(fieldTypeMark("color")).toBe("COL");
    expect(fieldTypeMark("x-1")).toBe("X");
  });

  it("marks only the selected row, with its tint and its border", () => {
    render(
      <>
        <FieldListRow
          data-testid="picked"
          selected
          type="text"
          label="Title"
          typeName="Text"
          badges={[]}
        />
        <FieldListRow
          data-testid="other"
          type="text"
          label="Slug"
          typeName="Text"
          badges={[]}
        />
      </>
    );
    const picked = screen.getByTestId("picked");
    expect(picked).toHaveAttribute("data-selected", "true");
    expect(picked.className).toContain("ring-1");
    expect(picked.className).toContain("bg-info-surface");
    expect(screen.getByTestId("other")).not.toHaveAttribute("data-selected");
    expect(screen.getByTestId("other").className).not.toContain("ring-1");
  });

  it.each([
    ["25%", "quarter width"],
    ["33%", "third width"],
    ["50%", "half width"],
    ["66%", "two-thirds width"],
    ["75%", "three-quarters width"],
  ])("shows %s as a badge, said as %s", (width, spoken) => {
    const badge = widthBadge(width);
    expect(badge).toEqual({ text: width, spoken });
    if (badge === null) return;
    render(
      <FieldListRow
        data-testid="row"
        type="text"
        label="Title"
        typeName="Text"
        badges={[{ key: "width", ...badge }]}
      />
    );
    const row = screen.getByTestId("row");
    // Shown as the percentage, said in words.
    expect(within(row).getByText(width)).toHaveAttribute("aria-hidden", "true");
    expect(within(row).getByText(spoken)).toHaveClass("sr-only");
  });

  it("shows no width badge for a full-width field, or one with no width", () => {
    expect(widthBadge("100%")).toBeNull();
    expect(widthBadge(undefined)).toBeNull();
    expect(widthBadge("")).toBeNull();
  });
});

describe("one field on each surface", () => {
  // The same field, as three surfaces hand it in: each keeps only its own
  // badges, and the rest of the row is the same.
  const field = {
    type: "text",
    label: "Company",
    typeName: "Text",
    name: "company",
  };
  const surfaces: Record<string, FieldListRowBadge[]> = {
    builder: [
      { key: "required", text: "Required" },
      { key: "width", text: "50%", spoken: "half width" },
    ],
    forms: [
      { key: "condition", text: "Has a condition" },
      { key: "default", text: "Default value" },
    ],
    // The user fields page's own configuration, as it draws a field defined
    // in code.
    "user fields": userFieldRowBadges({
      origin: "code",
      required: false,
      isActive: true,
    }),
  };

  it("draws the same mark, label, type and name, with each surface's own badges", () => {
    render(
      <>
        {Object.entries(surfaces).map(([surface, badges]) => (
          <FieldListRow
            key={surface}
            data-testid={surface}
            {...field}
            badges={badges}
          />
        ))}
      </>
    );
    const rows = Object.keys(surfaces).map(surface =>
      screen.getByTestId(surface)
    );
    for (const row of rows) {
      expect(partsOf(row).mark).toBe("Aa");
      expect(within(row).getByText("Company")).toBeInTheDocument();
      expect(within(row).getByText("Text")).toBeInTheDocument();
      expect(within(row).getByText("company")).toBeInTheDocument();
    }
    expect(within(rows[0]).getByText("Required")).toBeInTheDocument();
    expect(within(rows[0]).queryByText("Has a condition")).toBeNull();
    expect(within(rows[1]).getByText("Has a condition")).toBeInTheDocument();
    expect(within(rows[1]).queryByText("Required")).toBeNull();
    expect(within(rows[2]).getByText("Defined in code")).toBeInTheDocument();
    expect(within(rows[2]).queryByText("Default value")).toBeNull();
  });
});

describe("a user field's width", () => {
  // User fields store a width only once their width control is turned on;
  // the row is tested with widths given.
  it.each([
    ["25%", "quarter width"],
    ["33%", "third width"],
    ["50%", "half width"],
    ["66%", "two-thirds width"],
    ["75%", "three-quarters width"],
  ])("shows %s as a badge, read as %s", (width, spoken) => {
    render(
      <FieldListRow
        data-testid="row"
        type="text"
        label="Company"
        typeName="Text"
        name="company"
        badges={userFieldRowBadges({
          origin: "ui",
          required: false,
          isActive: true,
          width,
        })}
      />
    );
    const row = screen.getByTestId("row");
    expect(within(row).getByText(width)).toHaveAttribute("aria-hidden", "true");
    expect(within(row).getByText(spoken)).toHaveClass("sr-only");
  });

  it("shows no badge for a full-width field", () => {
    expect(
      userFieldRowBadges({
        origin: "ui",
        required: false,
        isActive: true,
        width: "100%",
      })
    ).toEqual([]);
  });
});
