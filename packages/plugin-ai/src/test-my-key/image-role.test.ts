/**
 * The "image" role is checked without making an image: from the provider's
 * own list of models, as the package ships it. A model the list names as
 * making images passes; one it doesn't name is not tested.
 */
import { describe, expect, it } from "vitest";

import { imageRoleCheck } from "./image-role";

describe("the image role's check", () => {
  it("passes a model the provider's list names as making images, with nothing sent or spent", () => {
    expect(
      imageRoleCheck(
        { id: "openai", kind: "openai" },
        "gpt-image-2.6-flare",
        false
      )
    ).toEqual({
      kind: "role",
      provider: "openai",
      role: "image",
      fallback: false,
      model: "gpt-image-2.6-flare",
      result: "passed",
      message:
        '"openai"\'s list of models names "gpt-image-2.6-flare" as making images. No image was made.',
      code: null,
      docs: null,
      ms: null,
      costMicroUsd: null,
    });
  });

  it("says not tested where the list has no models, or doesn't name this one", () => {
    // A service of OpenAI's kind lists nothing; OpenAI's list doesn't name
    // a model newer than it.
    for (const [provider, model] of [
      [{ id: "local", kind: "openai-compatible" as const }, "flux-small"],
      [{ id: "openai", kind: "openai" as const }, "gpt-image-9"],
    ] as const) {
      const check = imageRoleCheck(provider, model, true);
      expect(check).toMatchObject({
        result: "not-tested",
        fallback: true,
        code: null,
        ms: null,
        costMicroUsd: null,
      });
      expect(check.message).toContain("Not tested");
    }
  });
});
