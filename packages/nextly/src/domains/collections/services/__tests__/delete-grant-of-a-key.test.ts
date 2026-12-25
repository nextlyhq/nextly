/**
 * The delete grant a key's delete is asked first, before anything about the
 * entries' languages is read: judged on the permission rows the key carries,
 * by action and resource.
 */
import { describe, expect, it, vi } from "vitest";

import {
  apiKeyScope,
  type GrantedPermission,
} from "../../../../auth/authenticated-scope";
import { CollectionMutationService } from "../collection-mutation-service";

const REFUSED = { success: false, statusCode: 403, message: "refused" };

/** The two steps, private to the service, without the rest of it. */
interface GrantSteps {
  holdsDeleteGrant(gate: object): Promise<boolean | undefined>;
  deleteGrantRefusal(gate: object): Promise<object | null>;
}

/** What a delete in `documents` is answered at that first step, and what the full gate was asked. */
async function firstStep(grants: GrantedPermission[]) {
  const steps = CollectionMutationService.prototype as unknown as GrantSteps;
  const checkCollectionWrite = vi.fn(async () => ({ denied: REFUSED }));
  const refusal = await steps.deleteGrantRefusal.call(
    {
      holdsDeleteGrant: steps.holdsDeleteGrant,
      accessService: { checkCollectionWrite },
    } as unknown as GrantSteps,
    {
      collectionName: "documents",
      user: { id: "owner-1" },
      authenticatedScope: apiKeyScope(grants),
    }
  );
  return { refusal, gateAsked: checkCollectionWrite.mock.calls.length };
}

describe("the first step of a key's delete", () => {
  it("goes on for a key that holds the delete, whatever its slug", async () => {
    await expect(
      firstStep([
        { slug: "bin-documents", action: "delete", resource: "documents" },
      ])
    ).resolves.toEqual({ refusal: null, gateAsked: 0 });
  });

  it("refuses a key that holds another permission", async () => {
    await expect(
      firstStep([
        { slug: "delete-documents", action: "export", resource: "reports" },
      ])
    ).resolves.toEqual({ refusal: REFUSED, gateAsked: 1 });
  });
});
