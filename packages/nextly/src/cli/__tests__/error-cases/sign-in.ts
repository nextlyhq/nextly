/**
 * The sign-in codes' cases: each calls the builder `nextly login` or
 * `nextly logout` raises the code with, for the site `https://example.com`.
 *
 * @module cli/__tests__/error-cases/sign-in
 */
import {
  phoneSignInOff,
  signInAccountRefused,
  signInDenied,
  signInFileDamaged,
  signInKeychainDamaged,
  signInNotFinished,
  signInNotStarted,
  signInPageNotOnSite,
  signInSiteNotHttps,
  signInSiteRedirected,
  signInSiteUnreachable,
  signInTimedOut,
  signOutSiteUnreachable,
} from "../../errors/areas/sign-in";

import type { ErrorCases } from "./types";

const SITE = "https://example.com";

export const SIGN_IN_CASES = {
  SIGN_IN_SITE_NOT_HTTPS: () => signInSiteNotHttps("login"),
  SIGN_IN_SITE_UNREACHABLE: () => signInSiteUnreachable(SITE),
  SIGN_IN_NOT_STARTED: () => signInNotStarted(SITE, null),
  SIGN_IN_PAGE_NOT_ON_SITE: () => signInPageNotOnSite(SITE),
  SIGN_IN_DENIED: () => signInDenied(SITE),
  SIGN_IN_TIMED_OUT: () => signInTimedOut(SITE),
  PHONE_SIGN_IN_OFF: () => phoneSignInOff(SITE),
  SIGN_IN_ACCOUNT_REFUSED: () => signInAccountRefused(SITE),
  SIGN_IN_NOT_FINISHED: () => signInNotFinished(SITE, null),
  SIGN_IN_SITE_REDIRECTED: () =>
    signInSiteRedirected(SITE, 308, "https://www.example.com"),
  SIGN_IN_FILE_DAMAGED: () =>
    signInFileDamaged("/home/you/.config/nextly/cli-sign-ins.json"),
  SIGN_IN_KEYCHAIN_DAMAGED: () => signInKeychainDamaged(SITE),
  SIGN_OUT_SITE_UNREACHABLE: () => signOutSiteUnreachable(SITE),
} satisfies ErrorCases;
