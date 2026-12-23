/**
 * The saved-sites codes' cases: each calls the builder `nextly sites` and the
 * command line's door client raise the code with, for the site
 * `https://example.com` saved as `live` in the project `/home/you/app`.
 *
 * @module cli/__tests__/error-cases/sites
 */
import { protocolVersionRefusal } from "../../../api/command-door/discovery/protocol";
import {
  aiAccessOff,
  siteCallFailed,
  siteDiscoveryUnreadable,
  siteNameTaken,
  siteNotSaved,
  siteNotSignedIn,
  siteOperationNotOffered,
  siteProductionTaken,
  siteSignInElsewhere,
  sitesFileDamaged,
  siteRunConfirmationRequired,
  siteRunDeclined,
  siteUnreachable,
  yesNotAccepted,
} from "../../errors/areas/sites";
import { yesAnswer } from "../../render/yes-answers";

import { PROJECT, type ErrorCases } from "./types";

const SITE = "https://example.com";

export const SITE_CASES = {
  SITE_NAME_TAKEN: () => siteNameTaken("live", SITE),
  SITE_NOT_SAVED: () => siteNotSaved("staging", ["live"]),
  SITE_PRODUCTION_TAKEN: () => siteProductionTaken("shop", "live", SITE),
  SITES_FILE_DAMAGED: () => sitesFileDamaged(`${PROJECT}/nextly.sites.json`),
  SITE_UNREACHABLE: () => siteUnreachable(SITE),
  AI_ACCESS_OFF: () => aiAccessOff(SITE),
  SITE_DISCOVERY_UNREADABLE: () => siteDiscoveryUnreadable(SITE, 200),
  SITE_NOT_SIGNED_IN: () => siteNotSignedIn("live", SITE, false),
  SITE_OPERATION_NOT_OFFERED: () =>
    siteOperationNotOffered(["sites", "list"], SITE, "0.0.2-alpha.95"),
  SITE_SIGN_IN_ELSEWHERE: () =>
    siteSignInElsewhere("live", "https://example.net", SITE),
  SITE_CALL_FAILED: () =>
    siteCallFailed(SITE, 500, {
      code: "INTERNAL_ERROR",
      message: "An unexpected error occurred.",
    }),
  // A person at their terminal typed another name than the saved site's, for a run removing media.
  SITE_RUN_DECLINED: () =>
    siteRunDeclined(["media", "delete"], "live", SITE, true),
  // A person's own run removing media, with --non-interactive at their terminal.
  SITE_RUN_CONFIRMATION_REQUIRED: () =>
    siteRunConfirmationRequired(["media", "delete"], "live", SITE, true),
  // --yes given for a run removing media on the site, which it never consents to.
  YES_NOT_ACCEPTED: () => {
    const verdict = yesAnswer({
      question: "data-loss",
      forAgent: false,
      onThisMachine: false,
    });
    if (verdict.answered) throw new Error("--yes gave consent to lose data");
    return yesNotAccepted(["media", "delete"], SITE, verdict.needs);
  },
  // A command line that speaks protocol 2, reaching a site that serves only 1.
  PROTOCOL_VERSION_UNSUPPORTED: () => protocolVersionRefusal("2", [1]),
} satisfies ErrorCases;
