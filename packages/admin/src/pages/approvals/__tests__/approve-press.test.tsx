/**
 * "Approve" and "Start it now" on the approval page take a press only from a
 * person with the page in front of them, and "Don't allow" answers at once.
 * Which presses those are is `usePersonsPress`'s, with tests of its own;
 * these hold the page to asking it, from when the request is on screen.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  comeToPage,
  leavePage,
  moveMouse,
  press,
  wait,
} from "@admin/__tests__/helpers/person-at-page";
import { act, render, screen } from "@admin/__tests__/utils";
import { request } from "@admin/components/features/approvals/__tests__/approval-request.fixture";
import { IN_FRONT_MS } from "@admin/hooks/usePersonsPress";
import type { ApprovalPageView } from "@admin/services/approvalsApi";

const calls: string[] = [];
let view: ApprovalPageView;

vi.mock("@admin/services/approvalsApi", () => ({
  readApproval: () => Promise.resolve(view),
  decideApproval: (_id: string, approve: boolean) => {
    calls.push(approve ? "approve" : "refuse");
    return Promise.resolve({ ...view, state: approve ? "ran" : "refused" });
  },
}));

vi.mock("@admin/hooks/useAdminDateFormatter", () => ({
  useAdminDateFormatter: () => ({
    formatDate: (value: string) => new Date(value).toISOString().slice(11, 16),
  }),
}));

vi.mock("@admin/hooks/useDashboardUser", () => ({
  useDashboardUser: () => ({
    user: { id: "sara", name: "Sara Malik", email: "sara@example.test" },
    isLoading: false,
    error: null,
  }),
}));

import ApprovalPage from "../[id]";

/** Let what the service answered reach the page. */
const settle = () => act(async () => {});

/** The page, showing `shown`. */
async function open(shown: ApprovalPageView): Promise<void> {
  view = shown;
  render(<ApprovalPage params={{ id: "req-1" }} />);
  await settle();
}

const button = (name: string) => screen.getByRole("button", { name });

beforeEach(comeToPage);

afterEach(() => {
  leavePage();
  calls.length = 0;
});

describe("the approval page", () => {
  it.each([
    ["Approve", () => request()],
    [
      "Start it now",
      () =>
        request({
          state: "approved",
          running: false,
          decidedAt: "2026-12-21T10:51:00.000Z",
          decidedVia: "phone",
        }),
    ],
  ])(
    "sends nothing for “%s” as the request appears, says so, and sends it a moment later",
    async (name, shown) => {
      await open(shown());
      moveMouse();
      press(button(name));
      await settle();
      expect(calls).toEqual([]);
      expect(
        screen.getByText(
          new RegExp(`^Nothing was sent: .* “${name}” again\\.$`)
        )
      ).toBeInTheDocument();

      wait(IN_FRONT_MS);
      moveMouse();
      press(button(name));
      await settle();
      expect(calls).toEqual(["approve"]);
    }
  );

  it("sends “Don’t allow” at once", async () => {
    await open(request());
    press(button("Don’t allow"));
    await settle();
    expect(calls).toEqual(["refuse"]);
  });
});
