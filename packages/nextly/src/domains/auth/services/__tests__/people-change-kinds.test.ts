/**
 * Every kind the people-change writer records keeps the key's id a change
 * made through an API key adds: the writer names a key by its maker and puts
 * the key in `apiKeyId`, so a kind that did not declare that fact would drop
 * it, and its row would say the person did what their key did.
 */
import { describe, expect, it } from "vitest";

import { keepDeclaredFacts } from "../../../audit/activity-types";
import { SECURITY_KINDS } from "../../../audit/security-kinds";
import { PEOPLE_CHANGE_KINDS } from "../people-change-row";
import { securityActorColumns } from "../security-actor";

describe("the kinds the people-change writer records", () => {
  it("are listed, so the check below reads every one", () => {
    // The population: the writer takes no kind outside this list.
    expect(PEOPLE_CHANGE_KINDS.length).toBeGreaterThanOrEqual(13);
    expect(PEOPLE_CHANGE_KINDS).toContain("password-changed");
  });

  it.each(PEOPLE_CHANGE_KINDS)(
    "%s keeps the id of the key that made the change",
    kind => {
      const metadata: Record<string, unknown> = {};
      securityActorColumns(
        { userId: "maker-1", actor: { type: "apiKey", id: "key-1" } },
        metadata
      );
      // The fact the writer added, kept by the kind's own declaration.
      expect(metadata).toEqual({ apiKeyId: "key-1" });
      expect(
        keepDeclaredFacts(metadata, SECURITY_KINDS[kind].facts, {
          trail: "audit",
          kind,
        })
      ).toEqual({ apiKeyId: "key-1" });
    }
  );
});
