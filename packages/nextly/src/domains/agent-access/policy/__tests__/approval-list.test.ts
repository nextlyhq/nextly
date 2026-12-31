/**
 * The approval page's list against core's operation list, with each listed
 * operation ID held to its group.
 */
import { describe, expect, it } from "vitest";

import { CORE_OPERATIONS } from "../../../../operations/core";
import {
  activityDeleteLike,
  readOperation,
  settingsSetLike,
  writeOperation,
} from "../../../../operations/__tests__/fixtures";
import { assembleOperationList } from "../../../../operations/list";
import {
  APPROVAL_GROUPS,
  APPROVAL_LIST,
  approvalGroupOf,
  cannotBeUndone,
  type ApprovalGroup,
  type ApprovalListRow,
} from "../approval-list";

import { approvalListProblems } from "./approval-list-check";

/**
 * Each operation ID on the list and the group it belongs to, written from
 * what the operation does rather than copied from the list: the second,
 * independent statement of the list.
 */
const EXPECTED_GROUPS: Readonly<Record<string, ApprovalGroup>> = {
  // Publishing on the live site.
  "content.publish": "publishing",
  "releases.publish": "publishing",
  "releases.schedule": "publishing",
  // Things that can't be undone.
  "trash.empty": "cannot-be-undone",
  // Removes the item and its files, with no media trash to bring them back.
  "media.delete": "cannot-be-undone",
  "backups.restore": "cannot-be-undone",
  "data.push": "cannot-be-undone",
  "data.copy": "cannot-be-undone",
  "activity.delete": "cannot-be-undone",
  // People, roles and keys.
  "users.invite": "people-roles-and-keys",
  "users.update": "people-roles-and-keys",
  "users.delete": "people-roles-and-keys",
  "roles.create": "people-roles-and-keys",
  "roles.update": "people-roles-and-keys",
  "roles.delete": "people-roles-and-keys",
  "api-keys.request": "people-roles-and-keys",
  "keys.update": "people-roles-and-keys",
  "keys.revoke": "people-roles-and-keys",
  // Data leaving the site, and security.
  "forms.submissions-export": "data-leaving-and-security",
  "activity.export": "data-leaving-and-security",
  "backups.download": "data-leaving-and-security",
  "settings.set": "data-leaving-and-security",
};

describe("the approval page's list", () => {
  it("matches core's operations and the expected groups", async () => {
    const list = await assembleOperationList({ core: CORE_OPERATIONS });
    expect(
      approvalListProblems(list.operations, APPROVAL_LIST, EXPECTED_GROUPS)
    ).toEqual([]);
  });

  it("has a row in each of the four groups", () => {
    expect([...new Set(APPROVAL_LIST.map(row => row.group))]).toEqual([
      ...APPROVAL_GROUPS,
    ]);
  });
});

// The controls: the comparison above is only evidence if it reports each
// kind of difference on operations whose answer is known.
describe("the list's check", () => {
  const row = (
    placed: string[],
    pending: string[] = [],
    group: ApprovalGroup = "cannot-be-undone"
  ): ApprovalListRow => ({ group, action: "a fixture", placed, pending });

  it("passes a critical site operation placed in its expected group", async () => {
    const list = await assembleOperationList({
      core: [activityDeleteLike, settingsSetLike, readOperation()],
    });
    expect(
      approvalListProblems(
        list.operations,
        [row(["activity.delete"]), row(["settings.set"])],
        {
          "activity.delete": "cannot-be-undone",
          "settings.set": "cannot-be-undone",
        }
      )
    ).toEqual([]);
  });

  it("reports a critical site operation missing from the list", async () => {
    const list = await assembleOperationList({ core: [activityDeleteLike] });
    expect(approvalListProblems(list.operations, [], {})).toEqual([
      '"activity.delete" can be critical and is missing from the list',
    ]);
  });

  it("reports an operation raised to critical missing from the list", async () => {
    const list = await assembleOperationList({ core: [settingsSetLike] });
    expect(approvalListProblems(list.operations, [], {})).toEqual([
      '"settings.set" can be critical and is missing from the list',
    ]);
  });

  it("reports a listed operation carrying a lower level", async () => {
    const list = await assembleOperationList({ core: [writeOperation()] });
    expect(
      approvalListProblems(list.operations, [row(["posts.publish"])], {
        "posts.publish": "cannot-be-undone",
      })
    ).toEqual([
      '"posts.publish" is on the list but carries a lower level (change) and no rule raising it to critical',
    ]);
  });

  it("reports a pending operation once it is built", async () => {
    const list = await assembleOperationList({ core: [activityDeleteLike] });
    expect(
      approvalListProblems(list.operations, [row([], ["activity.delete"])], {
        "activity.delete": "cannot-be-undone",
      })
    ).toEqual([
      '"activity.delete" is built: move it from pending to placed in its row',
      '"activity.delete" can be critical and is missing from the list',
    ]);
  });

  it("reports a placed operation that is not built", async () => {
    const list = await assembleOperationList({ core: [] });
    expect(
      approvalListProblems(list.operations, [row(["activity.delete"])], {
        "activity.delete": "cannot-be-undone",
      })
    ).toEqual(['"activity.delete" is placed but not in the operation list']);
  });

  it("reports a placed operation that doesn't run on the site's door", async () => {
    const list = await assembleOperationList({
      core: [{ ...activityDeleteLike, doors: ["local"] }],
    });
    expect(
      approvalListProblems(list.operations, [row(["activity.delete"])], {
        "activity.delete": "cannot-be-undone",
      })
    ).toEqual([
      "\"activity.delete\" is placed but doesn't run on the site's door",
    ]);
  });

  it("leaves out a critical operation that runs only on the person's machine", async () => {
    const list = await assembleOperationList({
      core: [{ ...activityDeleteLike, doors: ["local"] }],
    });
    expect(approvalListProblems(list.operations, [], {})).toEqual([]);
  });

  it("reports an operation in the wrong group, or in two rows", async () => {
    const list = await assembleOperationList({ core: [activityDeleteLike] });
    expect(
      approvalListProblems(
        list.operations,
        [
          row(["activity.delete"], [], "publishing"),
          row([], ["activity.delete"]),
        ],
        { "activity.delete": "cannot-be-undone" }
      )
    ).toEqual([
      '"activity.delete" is in "publishing", expected "cannot-be-undone"',
      '"activity.delete" is in more than one row',
      '"activity.delete" is built: move it from pending to placed in its row',
    ]);
  });

  it("reports an expected operation in no row, and a row's ID not expected", async () => {
    const list = await assembleOperationList({ core: [] });
    expect(
      approvalListProblems(list.operations, [row([], ["a.b"])], {
        "c.d": "publishing",
      })
    ).toEqual([
      '"a.b" has no group in the expected table',
      '"c.d" is expected but in no row',
    ]);
  });
});

describe("a critical run's group", () => {
  const plain = {
    destroys: false,
    idempotent: true,
    outside: false,
    spendsAi: false,
  };

  it("is the group of a run that can't be undone, where no row places it", () => {
    expect(approvalGroupOf("fixture.run", { ...plain, destroys: true })).toBe(
      "cannot-be-undone"
    );
    expect(approvalGroupOf("fixture.run", { ...plain, outside: true })).toBe(
      "cannot-be-undone"
    );
  });

  it("is none for a run no row places that can be undone", () => {
    expect(approvalGroupOf("fixture.run", plain)).toBeNull();
  });

  it("is the group of the row that places the operation, before any other rule", () => {
    const list: ApprovalListRow[] = [
      {
        group: "publishing",
        action: "a fixture",
        placed: ["a.b"],
        pending: [],
      },
    ];
    expect(approvalGroupOf("a.b", plain, list)).toBe("publishing");
    expect(approvalGroupOf("a.b", { ...plain, destroys: true }, list)).toBe(
      "publishing"
    );
  });

  it("never comes from a pending ID, which names no operation yet", () => {
    const list: ApprovalListRow[] = [
      {
        group: "publishing",
        action: "a fixture",
        placed: [],
        pending: ["a.b"],
      },
    ];
    expect(approvalGroupOf("a.b", plain, list)).toBeNull();
  });

  it("can't be undone exactly when the run removes data or reaches outside", () => {
    expect(cannotBeUndone(plain)).toBe(false);
    expect(cannotBeUndone({ ...plain, destroys: true })).toBe(true);
    expect(cannotBeUndone({ ...plain, outside: true })).toBe(true);
    expect(
      cannotBeUndone({ ...plain, idempotent: false, spendsAi: true })
    ).toBe(false);
  });
});
