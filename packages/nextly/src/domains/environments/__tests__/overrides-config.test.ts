/**
 * The start-up check of `admin.environment.defaults`, the config's changes to
 * an environment's safety defaults: an unknown environment, an unknown
 * default and a value other than `"normal"` are each refused at start-up,
 * named by their path; production can't be changed, and neither can search,
 * which the deploy decides before Nextly starts. A site may set the defaults
 * without a label.
 */
import { describe, expect, it } from "vitest";

import { NextlyError } from "../../../errors/nextly-error";
import { sanitizeConfig } from "../../../shared/types/config";

/** The paths and messages start-up refuses `environment` with, or none. */
function refusals(environment: unknown): { path: string; message: string }[] {
  try {
    sanitizeConfig({
      admin: { environment } as Parameters<typeof sanitizeConfig>[0]["admin"],
    });
    return [];
  } catch (error) {
    expect(error).toBeInstanceOf(NextlyError);
    const { errors } = (error as NextlyError).publicData as {
      errors: { path: string; message: string }[];
    };
    return errors.map(({ path, message }) => ({ path, message }));
  }
}

describe("admin.environment.defaults at start-up", () => {
  it("accepts each default set to normal on local and staging, with or without a label", () => {
    expect(refusals({ defaults: { staging: { email: "normal" } } })).toEqual(
      []
    );
    expect(
      refusals({
        label: "QA",
        defaults: {
          local: { email: "normal", webhooks: "normal" },
          staging: { webhooks: "normal" },
        },
      })
    ).toEqual([]);
    expect(
      sanitizeConfig({
        admin: { environment: { defaults: { staging: { email: "normal" } } } },
      }).admin?.environment
    ).toEqual({ defaults: { staging: { email: "normal" } } });
  });

  it("reads a default or an environment left undefined as not set, as a conditional config leaves it", () => {
    const enabled = false;
    expect(
      refusals({
        defaults: {
          staging: { email: enabled ? "normal" : undefined },
          local: undefined,
        },
      })
    ).toEqual([]);
    // Anything else is still refused.
    expect(refusals({ defaults: { staging: { email: null } } })).toEqual([
      {
        path: "admin.environment.defaults.staging.email",
        message:
          'Must be "normal": a default can only be changed to send normally.',
      },
    ]);
  });

  it("refuses an environment that isn't local or staging", () => {
    expect(refusals({ defaults: { preview: { email: "normal" } } })).toEqual([
      {
        path: "admin.environment.defaults.preview",
        message:
          'Must be "local" or "staging": only their defaults can be changed.',
      },
    ]);
    expect(refusals({ defaults: { production: { email: "normal" } } })).toEqual(
      [
        {
          path: "admin.environment.defaults.production",
          message:
            "Production sends normally already: only local's and staging's defaults can be changed.",
        },
      ]
    );
  });

  it("refuses a default that isn't email or webhooks", () => {
    expect(refusals({ defaults: { staging: { sms: "normal" } } })).toEqual([
      {
        path: "admin.environment.defaults.staging.sms",
        message: 'Must be "email" or "webhooks".',
      },
    ]);
  });

  it("refuses a change to search, naming the way out", () => {
    expect(refusals({ defaults: { staging: { search: "normal" } } })).toEqual([
      {
        path: "admin.environment.defaults.staging.search",
        message:
          "Search is decided by the deploy before Nextly starts. A site that should be indexed runs as production (NEXTLY_ENV=production).",
      },
    ]);
  });

  it("refuses any value but normal, and a shape that isn't an object", () => {
    expect(
      refusals({
        defaults: { staging: { email: "catch-all", webhooks: true } },
      })
    ).toEqual([
      {
        path: "admin.environment.defaults.staging.email",
        message:
          'Must be "normal": a default can only be changed to send normally.',
      },
      {
        path: "admin.environment.defaults.staging.webhooks",
        message:
          'Must be "normal": a default can only be changed to send normally.',
      },
    ]);
    expect(refusals({ defaults: { staging: "normal" } })).toEqual([
      {
        path: "admin.environment.defaults.staging",
        message: 'Must be an object, such as { email: "normal" }.',
      },
    ]);
    expect(refusals({ defaults: ["staging"] })).toEqual([
      {
        path: "admin.environment.defaults",
        message: 'Must be an object, such as { staging: { email: "normal" } }.',
      },
    ]);
  });

  it("still refuses an empty label where one is given", () => {
    expect(
      refusals({ label: " ", defaults: { staging: { email: "normal" } } })
    ).toEqual([
      { path: "admin.environment.label", message: "Must be text, not empty." },
    ]);
  });
});
