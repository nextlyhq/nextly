import type { RepeaterFieldConfig } from "nextly/config";
import { useForm, FormProvider } from "react-hook-form";
import { describe, expect, it } from "vitest";

import { render, screen, fireEvent } from "@admin/__tests__/utils";

import { RepeaterInput } from "../RepeaterInput";

function RepeaterHarness({
  field,
  defaultValues = {},
}: {
  field: RepeaterFieldConfig;
  defaultValues?: Record<string, unknown>;
}) {
  const methods = useForm({ defaultValues });
  return (
    <FormProvider {...methods}>
      <RepeaterInput
        name={field.name as never}
        field={field}
        control={methods.control}
      />
      <pre data-testid="form-values">{JSON.stringify(methods.watch())}</pre>
    </FormProvider>
  );
}

describe("RepeaterInput", () => {
  const baseRepeater: RepeaterFieldConfig = {
    type: "repeater",
    name: "testimonials",
    label: "Customer Testimonials",
    labels: {
      singular: "Testimonial",
      plural: "Testimonials",
    },
    fields: [
      {
        type: "text",
        name: "author",
        label: "Author",
        defaultValue: "Anonymous",
      } as never,
      { type: "number", name: "rating" } as never,
      { type: "checkbox", name: "verified" } as never,
    ],
  };

  it("renders collapsible header with label and item count", () => {
    render(
      <RepeaterHarness
        field={baseRepeater}
        defaultValues={{
          testimonials: [
            { author: "Alice", rating: 5, verified: true },
            { author: "Bob", rating: 4, verified: false },
          ],
        }}
      />
    );

    expect(screen.getByText("Customer Testimonials")).toBeInTheDocument();
    expect(screen.getByText("(2)")).toBeInTheDocument();
  });

  it("renders empty state when there are no items", () => {
    render(
      <RepeaterHarness
        field={baseRepeater}
        defaultValues={{ testimonials: [] }}
      />
    );
    expect(screen.getByText("No testimonials yet.")).toBeInTheDocument();
    expect(screen.getByText("Add Testimonial")).toBeInTheDocument();
  });

  it("adds a new item with computed default values on clicking Add button", () => {
    render(
      <RepeaterHarness
        field={baseRepeater}
        defaultValues={{ testimonials: [] }}
      />
    );
    const addButton = screen.getByRole("button", { name: /Add Testimonial/i });
    fireEvent.click(addButton);

    // Empty state is removed
    expect(screen.queryByText("No testimonials yet.")).not.toBeInTheDocument();
    expect(screen.getByText("(1)")).toBeInTheDocument();
    // The new row is seeded with the declared default values
    const values = JSON.parse(
      screen.getByTestId("form-values").textContent || "{}"
    );
    expect(values.testimonials[0]).toMatchObject({
      author: "Anonymous",
      rating: null,
      verified: false,
    });
  });

  it("gives each added row a saved id of its own in the form values", () => {
    // The server keeps a row's id as sent, so a new row carries one from the
    // moment it is added; two added rows never share one.
    render(
      <RepeaterHarness
        field={baseRepeater}
        defaultValues={{ testimonials: [] }}
      />
    );
    const addButton = screen.getByRole("button", { name: /Add Testimonial/i });
    fireEvent.click(addButton);
    fireEvent.click(addButton);

    const values = JSON.parse(
      screen.getByTestId("form-values").textContent || "{}"
    ) as { testimonials: Array<{ id?: unknown }> };
    const [first, second] = values.testimonials;
    expect(typeof first?.id).toBe("string");
    expect(first?.id).not.toBe("");
    expect(typeof second?.id).toBe("string");
    expect(second?.id).not.toBe(first?.id);
  });

  it("keeps a stored row's own id in the form values when a row is added", () => {
    // The field array's render key must not replace the row's saved id.
    render(
      <RepeaterHarness
        field={baseRepeater}
        defaultValues={{
          testimonials: [{ id: "row-a", author: "Alice", rating: 5 }],
        }}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: /Add Testimonial/i }));

    const values = JSON.parse(
      screen.getByTestId("form-values").textContent || "{}"
    ) as { testimonials: Array<Record<string, unknown>> };
    expect(values.testimonials[0]?.id).toBe("row-a");
    expect(values.testimonials[0]?.["nx.renderKey"]).toBeUndefined();
    expect(values.testimonials[1]?.id).not.toBe("row-a");
  });

  it("gives no saved id to a row whose schema declares its own id field", () => {
    // Declared through a layout container: the value is the author's, so an
    // added row holds the field's own default, never a generated id.
    const authored = {
      ...baseRepeater,
      fields: [
        { type: "row", fields: [{ name: "id", type: "number" }] },
        ...baseRepeater.fields,
      ],
    } as typeof baseRepeater;
    render(
      <RepeaterHarness field={authored} defaultValues={{ testimonials: [] }} />
    );
    fireEvent.click(screen.getByRole("button", { name: /Add Testimonial/i }));

    const values = JSON.parse(
      screen.getByTestId("form-values").textContent || "{}"
    ) as { testimonials: Array<Record<string, unknown>> };
    expect(typeof values.testimonials[0]?.id).not.toBe("string");
  });

  it("displays min-rows warning when row count is less than minRows", () => {
    const minConstrained: RepeaterFieldConfig = {
      ...baseRepeater,
      minRows: 3,
    };

    render(
      <RepeaterHarness
        field={minConstrained}
        defaultValues={{
          testimonials: [{ author: "Alice", rating: 5, verified: true }],
        }}
      />
    );

    expect(
      screen.getByText("Minimum 3 testimonials required. Currently have 1.")
    ).toBeInTheDocument();
  });

  it("displays max-rows info and disables Add button when maxRows is reached", () => {
    const maxConstrained: RepeaterFieldConfig = {
      ...baseRepeater,
      maxRows: 1,
    };

    render(
      <RepeaterHarness
        field={maxConstrained}
        defaultValues={{
          testimonials: [{ author: "Alice", rating: 5, verified: true }],
        }}
      />
    );

    expect(
      screen.getByText("Maximum 1 testimonials reached.")
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Add Testimonial/i })
    ).not.toBeInTheDocument();
  });

  // A field's width is applied once inside repeating rows: each field is a
  // column of the row itself, the child the full-width override reaches, so
  // its own w-1/2 never halves its half again.
  it("lays two half-width fields side by side, each half of its row and not a quarter", () => {
    const halves: RepeaterFieldConfig = {
      type: "repeater",
      name: "people",
      label: "People",
      fields: [
        { type: "text", name: "first", admin: { width: "50%" } } as never,
        { type: "text", name: "last", admin: { width: "50%" } } as never,
      ],
    };
    function HalvesHarness() {
      const methods = useForm({
        defaultValues: { people: [{ first: "Ada", last: "Lovelace" }] },
      });
      return (
        <FormProvider {...methods}>
          <RepeaterInput
            name={"people" as never}
            field={halves}
            control={methods.control}
            renderField={field => (
              <div
                data-field={(field as { name: string }).name}
                className="w-1/2"
              />
            )}
          />
        </FormProvider>
      );
    }
    const { container } = render(<HalvesHarness />);
    const drawn = ["first", "last"].map(name =>
      container.querySelector(`[data-field="${name}"]`)
    );
    // Each field is the direct child of its own column, which the row lays
    // out at half its width; nothing between lets its own w-1/2 apply again.
    const columns = drawn[0]?.parentElement?.parentElement;
    for (const field of drawn) {
      expect(field?.parentElement).toHaveAttribute(
        "data-slot",
        "field-row-column"
      );
      expect(field?.parentElement?.parentElement).toBe(columns);
    }
    expect(columns).toHaveAttribute("data-slot", "field-row-columns");
    expect(columns?.style.getPropertyValue("--field-row-columns")).toBe(
      "50fr 50fr"
    );
  });
});
