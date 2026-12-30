/**
 * That AI apps can't sign in to this site, and how a developer turns it on, for
 * whoever manages AI access. Anyone else is told whom to ask.
 *
 * @module admin/connect/SignInOffRow
 */
import type { JSX } from "react";

import { SIGN_IN_LINE } from "../contract";
import { AccessLink, CopyLine, Row, Says, TextLink } from "../status/parts";
import * as words from "../status/words";

const { address, files, filesLink, line, migrate, level } =
  words.TURN_ON_STEPS;

export function SignInOffRow({ manages }: { manages: boolean }): JSX.Element {
  return (
    <Row title={words.SIGN_IN_OFF} about={words.ABOUT_SIGN_IN_OFF}>
      {manages ? (
        <div className="grid min-w-0 gap-2 text-sm leading-relaxed text-foreground">
          <p>{words.TURN_ON}</p>
          <ol className="m-0 grid min-w-0 list-decimal gap-2 pl-5">
            <li>
              <Says text={address} />
            </li>
            <li>
              {files}{" "}
              <TextLink href={words.FILES_DOCS} inNewTab>
                {filesLink}
              </TextLink>
              .
            </li>
            <li className="min-w-0">
              <Says text={line} />
              <div className="mt-2">
                <CopyLine label="nextly.config.ts" value={SIGN_IN_LINE} />
              </div>
            </li>
            <li>
              <Says text={migrate} />
            </li>
            <li>
              {level} <AccessLink />.
            </li>
          </ol>
        </div>
      ) : (
        <p className="text-sm text-foreground">{words.ASK_SOMEONE}</p>
      )}
    </Row>
  );
}
