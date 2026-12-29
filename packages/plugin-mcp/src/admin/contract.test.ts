/**
 * The consent page is where core puts it. The address is written out in
 * `contract.ts`, which the browser imports and so imports nothing itself.
 */
import { pluginPageAddress } from "nextly/config";
import { pluginAdminSlug } from "@nextlyhq/plugin-sdk";
import { expect, it } from "vitest";

import { EVERY_PART } from "../__tests__/oauth/every-part";
import { buildMcpPlugin } from "../plugin";

import { CONSENT_PAGE_ADDRESS } from "./contract";

it("a person is sent to the address core gives the page the plugin declares", () => {
  const { name, contributes } = buildMcpPlugin({ enabled: true }, EVERY_PART);
  const [page, ...others] = contributes?.admin?.pages ?? [];
  expect(others).toEqual([]);
  expect(
    pluginPageAddress(
      pluginAdminSlug(name),
      page?.path ?? "",
      page?.forbidsFraming
    )
  ).toBe(CONSENT_PAGE_ADDRESS);
});
