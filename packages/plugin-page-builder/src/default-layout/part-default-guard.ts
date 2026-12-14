/**
 * Refusing to delete or unpublish a component the site names as its default
 * header or footer.
 *
 * Every page that follows the site draws that component for the part, and a
 * part whose site default is a component that is not published draws nothing
 * (`sitePartDefaults`): the site's own choice is not replaced by its old
 * header & footer set. So taking the component away is a site-wide gap, the
 * same failure the Layout guard (`layout-component-guard.ts`) refuses for a
 * component a set names, and it is refused the same way: in `beforeDelete`
 * and, for an unpublish, in `beforeChange`, both of which run before the
 * write and can still say no.
 *
 * A page naming the component for its own part is not a reason to refuse:
 * such a page falls back to the site's default until the component is
 * published again, which is the rule's stated behaviour.
 *
 * ## What this does NOT close, stated rather than implied
 *
 * The settings are read outside the component write's transaction, so a
 * settings write naming the component at the same moment as its unpublish is
 * not seen by this read.
 *
 * @module default-layout/part-default-guard
 */
import { PAGE_PARTS, type PagePart } from "@nextlyhq/blocks-engine";
import { NextlyError } from "@nextlyhq/plugin-sdk";

import {
  componentIdOf,
  directApiOf,
  isInsideACallerTransaction,
  readsSingles,
} from "../layout-component-guard";
import { unpublishes } from "../unpublish-write";

import { readLayoutSettings, type DefaultLayoutSlugs } from "./store";

/** The plugin capability this needs, named structurally. */
export interface PartDefaultGuardContext {
  hooks: {
    on(
      type: string,
      collection: string,
      handler: (context: unknown) => unknown
    ): void;
  };
}

/**
 * Refuse deleting or unpublishing a component while the site names it as its
 * default for a part. Registered on the COMPONENTS collection by name, as the
 * Layout guard is, so no other collection's writes read the settings.
 */
export function registerPartDefaultGuard(args: {
  ctx: PartDefaultGuardContext;
  /** The RESOLVED components slug: a host may rename it. */
  componentsCollection: string;
  /** The RESOLVED Layouts and settings slugs the settings are read through. */
  slugs: DefaultLayoutSlugs;
}): void {
  args.ctx.hooks.on("beforeDelete", args.componentsCollection, context =>
    refuseWhileTheSiteNamesIt(args, context, DELETING)
  );
  // Every other save is let through without a settings read.
  args.ctx.hooks.on(
    "beforeChange",
    args.componentsCollection,
    async context => {
      if (!unpublishes(context)) return;
      await refuseWhileTheSiteNamesIt(args, context, UNPUBLISHING);
    }
  );
}

/** How a refusal names the write it refuses. */
interface Removal {
  /** "This component cannot be ___". */
  readonly done: string;
  /** "Delete it on its own", as the bulk refusal advises. */
  readonly alone: string;
  /** What the write does to the component, for the reason given. */
  readonly doing: string;
}

const DELETING: Removal = {
  done: "deleted",
  alone: "Delete it",
  doing: "deleting",
};

const UNPUBLISHING: Removal = {
  done: "unpublished",
  alone: "Unpublish it",
  doing: "unpublishing",
};

/** How a refusal names each part. */
const PART_WORDS: Readonly<Record<PagePart, string>> = {
  header: "header",
  footer: "footer",
};

/** One delete or unpublish, refused or allowed to proceed. */
async function refuseWhileTheSiteNamesIt(
  args: Parameters<typeof registerPartDefaultGuard>[0],
  context: unknown,
  removal: Removal
): Promise<void> {
  // Inside a transaction its caller owns, a Direct API read takes a second
  // connection the open transaction may be holding, as the Layout guard says.
  // Refused rather than skipped, for the same reason: skipping lets exactly
  // the writes this exists for through, on the path that writes many at once.
  if (isInsideACallerTransaction(context)) {
    throw refusal(
      `This component cannot be ${removal.done} in a bulk operation, because ` +
        `whether the site uses it as its header or footer cannot be checked safely there. ` +
        `${removal.alone} on its own and the check will run.`
    );
  }

  const componentId = componentIdOf(context);
  const nextly = directApiOf(context);
  // Nothing addressable, or no Direct API that can read the settings: left
  // alone, as the Layout guard leaves it, so a path shaping its context
  // differently does not make the collection impossible to change.
  if (componentId === null || nextly === null || !readsSingles(nextly)) return;

  // A read that fails refuses, as the Layout guard's unfinished scan does:
  // allowing on an unknown answer permits exactly the write this exists for.
  let parts: Awaited<ReturnType<typeof readLayoutSettings>>["parts"];
  try {
    ({ parts } = await readLayoutSettings(nextly, args.slugs));
  } catch {
    throw refusal(
      `This component cannot be ${removal.done} now: whether the site uses it as ` +
        `its default header or footer could not be checked. Try again in a moment.`
    );
  }
  const named = PAGE_PARTS.filter(
    part => siteDefaultOf(parts, part) === componentId
  );
  if (named.length === 0) return;

  const words = named.map(part => PART_WORDS[part]).join(" and ");
  throw refusal(
    `This component cannot be ${removal.done} because it is used as the site's default ${words}. ` +
      `Every page that follows the site draws it, so ${removal.doing} it would leave ` +
      `a gap on all of them. Choose another default ${words} for the site first.`
  );
}

/**
 * The component the site names for `part`, or null where it names none or
 * chose None: a stored id behind a None draws nothing, so it holds nothing up.
 */
function siteDefaultOf(
  parts: Awaited<ReturnType<typeof readLayoutSettings>>["parts"],
  part: PagePart
): string | null {
  const none =
    part === "header" ? parts.noDefaultHeader : parts.noDefaultFooter;
  if (none === true) return null;
  const id = part === "header" ? parts.defaultHeader : parts.defaultFooter;
  return typeof id === "string" && id !== "" ? id : null;
}

/**
 * A refusal an author sees: a typed conflict, so its words survive the
 * response envelope, as the Layout guard's do.
 */
function refusal(message: string): Error {
  return NextlyError.conflict({ message });
}
