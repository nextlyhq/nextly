/**
 * The approval page's bar and card, as the admin entry hands them to a
 * plugin's page, and the declaration that draws that page on its own.
 *
 * Every assertion is one the checker evaluates; none rests on
 * `@ts-expect-error`.
 */
import type { ComponentProps, ReactNode } from "react";
import { expectTypeOf } from "vitest";

import type { PluginAdminContributions } from "@nextlyhq/plugin-sdk";
import { ApprovalFrame } from "@nextlyhq/plugin-sdk/admin";
import type { ApprovalFrameProps } from "@nextlyhq/plugin-sdk/admin";

// It takes what the card holds, and nothing it can read for itself: the
// site's name and the person signed in are never the page's to say.
expectTypeOf<
  ComponentProps<typeof ApprovalFrame>
>().toEqualTypeOf<ApprovalFrameProps>();
expectTypeOf<ApprovalFrameProps>().toEqualTypeOf<{ children: ReactNode }>();

// A page declares it is drawn on its own, or says nothing of its frame.
type Page = NonNullable<PluginAdminContributions["pages"]>[number];
expectTypeOf<Page["frame"]>().toEqualTypeOf<"solo" | undefined>();
