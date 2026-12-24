// @vitest-environment jsdom
/**
 * What a save of the screen sizes answers Settings: the list the site holds
 * now, which it shows until its own read brings it. A list that came back to
 * the code's own is stored as nothing, and still answers the sizes in use.
 *
 * @module use-breakpoint-writer.test
 */
import { renderHook } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

import { siteBreakpoints } from "../../../site-style";

const save = vi.fn();
vi.mock("../../site-style-client", () => ({
  useSaveSiteStyle: () => ({ save }),
}));

const { useBreakpointWriter } = await import("./site-style-breakpoints");

const tablet = { id: "tablet", label: "Tablet", maxWidth: 1024 };
const large = { id: "large", label: "Large", maxWidth: 1400 };
const CODE = { viewport: [tablet], container: [] };
const DRAFT = { viewport: [large, tablet], container: [] };

const write = (code?: typeof CODE) =>
  renderHook(() =>
    useBreakpointWriter(code === undefined ? undefined : { breakpoints: code })
  ).result.current(DRAFT, DRAFT);

beforeEach(() => save.mockReset());

it("answers the list the site stored", async () => {
  save.mockResolvedValue({ saved: true, issues: {}, stored: CODE });
  expect(await write()).toEqual({ stored: CODE });
});

it("answers the code's sizes where the save left the site with those", async () => {
  // Someone else put the code's sizes back under an unchanged draft.
  save.mockResolvedValue({ saved: true, issues: {}, stored: null });
  expect(await write(CODE)).toEqual({ stored: CODE });
});

it("answers the built-in sizes where the code states none", async () => {
  save.mockResolvedValue({ saved: true, issues: {}, stored: null });
  expect(await write()).toEqual({ stored: siteBreakpoints(undefined) });
});

it("leaves the list sent in place where the route said none", async () => {
  save.mockResolvedValue({ saved: true, issues: {} });
  expect(await write(CODE)).toBeUndefined();
});
