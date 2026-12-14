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
  siteDiscoveryUnreadable,
  siteNameTaken,
  siteNotSaved,
  sitesFileDamaged,
  siteUnreachable,
} from "../../errors/areas/sites";

import { PROJECT, type ErrorCases } from "./types";

const SITE = "https://example.com";

export const SITE_CASES = {
  SITE_NAME_TAKEN: () => siteNameTaken("live", SITE),
  SITE_NOT_SAVED: () => siteNotSaved("staging", ["live"]),
  SITES_FILE_DAMAGED: () => sitesFileDamaged(`${PROJECT}/nextly.sites.json`),
  SITE_UNREACHABLE: () => siteUnreachable(SITE),
  AI_ACCESS_OFF: () => aiAccessOff(SITE),
  SITE_DISCOVERY_UNREADABLE: () => siteDiscoveryUnreadable(SITE, 200),
  // A command line that speaks protocol 2, reaching a site that serves only 1.
  PROTOCOL_VERSION_UNSUPPORTED: () => protocolVersionRefusal("2", [1]),
} satisfies ErrorCases;
