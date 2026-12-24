/**
 * The schema builder's screens open only for a reader the server lets change
 * the schema (`mayChangeSchema`). Anyone else is told they can't open it, and
 * no builder screen is drawn; while the reader's answer is still to come, the
 * visit waits.
 */
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { PageProps } from "@admin/lib/routing";

import { asksSchemaChange, SchemaChangeGuard } from "../BuilderGuard";

const mockUseBranding = vi.fn();
const mockUseBrandingStatus = vi.fn();
vi.mock("@admin/context/providers/BrandingProvider", () => ({
  useBranding: () => mockUseBranding(),
  useBrandingStatus: () => mockUseBrandingStatus(),
}));

// The shared page, its words read through the translation provider this test
// does not mount: a marker says which page the guard chose.
vi.mock("@admin/components/shared/no-access-page", () => ({
  NoAccessPage: () => <p>no access</p>,
}));

const SETTLED = { isPending: false, isUnavailable: false };
const PENDING = { isPending: true, isUnavailable: false };

/** Counts its renders, so a page shown for one frame and then replaced still counts. */
const builderRendered = vi.fn();
function Builder() {
  builderRendered();
  return <span>builder</span>;
}

function renderGuard() {
  return render(
    <SchemaChangeGuard>
      <Builder />
    </SchemaChangeGuard>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mockUseBrandingStatus.mockReturnValue(SETTLED);
});

describe("SchemaChangeGuard", () => {
  it("draws the builder for a reader the server lets change the schema", () => {
    mockUseBranding.mockReturnValue({
      showBuilder: true,
      mayChangeSchema: true,
    });
    renderGuard();
    expect(screen.getByText("builder")).toBeInTheDocument();
    expect(screen.queryByText("no access")).not.toBeInTheDocument();
  });

  it("tells an author they can't open it, drawing no builder screen", () => {
    mockUseBranding.mockReturnValue({
      showBuilder: true,
      mayChangeSchema: false,
    });
    renderGuard();
    expect(screen.getByText("no access")).toBeInTheDocument();
    expect(builderRendered).not.toHaveBeenCalled();
  });

  it("tells them so too where the answer arrived without saying whether they may", () => {
    mockUseBranding.mockReturnValue({ showBuilder: true });
    renderGuard();
    expect(screen.getByText("no access")).toBeInTheDocument();
    expect(builderRendered).not.toHaveBeenCalled();
  });

  it("waits, rather than refusing, while the reader's answer is still to come", () => {
    mockUseBranding.mockReturnValue({ showBuilder: true });
    mockUseBrandingStatus.mockReturnValue(PENDING);
    const { container } = renderGuard();
    expect(builderRendered).not.toHaveBeenCalled();
    expect(screen.queryByText("no access")).not.toBeInTheDocument();
    expect(
      container.querySelector('[data-slot="builder-guard-pending"]')
    ).toHaveAttribute("aria-busy", "true");
  });
});

describe("asksSchemaChange", () => {
  function Page(props: PageProps) {
    builderRendered(props);
    return <span>builder</span>;
  }

  it("opens the page behind the guard, handing it the route's props", () => {
    mockUseBranding.mockReturnValue({
      showBuilder: true,
      mayChangeSchema: true,
    });
    const Guarded = asksSchemaChange(Page);
    const props = { params: { slug: "posts" }, searchParams: {} } as PageProps;
    render(<Guarded {...props} />);
    expect(screen.getByText("builder")).toBeInTheDocument();
    expect(builderRendered).toHaveBeenCalledWith(props);
  });

  it("keeps the page closed for a reader who may not change the schema", () => {
    mockUseBranding.mockReturnValue({
      showBuilder: true,
      mayChangeSchema: false,
    });
    const Guarded = asksSchemaChange(Page);
    render(<Guarded {...({ params: {}, searchParams: {} } as PageProps)} />);
    expect(screen.getByText("no access")).toBeInTheDocument();
    expect(builderRendered).not.toHaveBeenCalled();
  });

  it("keeps a lazily fetched page's preload, which the router calls ahead of a visit", () => {
    const preload = vi.fn();
    const Lazy = Object.assign((props: PageProps) => Page(props), { preload });
    const Guarded = asksSchemaChange(Lazy) as typeof Lazy;
    expect(Guarded.preload).toBe(preload);
  });
});
