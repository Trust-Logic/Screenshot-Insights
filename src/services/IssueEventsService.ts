// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

import { publishGlobal, signRealtimeToken } from "@forge/realtime";
import { injectable } from "inversify";

/**
 * Realtime event for the panel of one issue: "your matches may have changed". It carries no data
 * (`{ type: "issue" }`); the panel answers it by asking the `findSimilar` resolver again, which
 * loads everything as the viewing user.
 *
 * One signed channel per issue. Forge delivers an event only to a subscription whose token has
 * exactly the same claims as the token the event was published with, so both tokens come from
 * `issueClaims`, which also ties a token to its issue.
 */
const issueChannel = (issueKey: string) => `issue-index-${issueKey}`;
const issueClaims = (issueKey: string) => ({ scope: "issue", issueKey });

@injectable()
export class IssueEventsService {
  /** Tells the panel of the issue that its images or its matches changed. Never throws. */
  async publishIssueIndexed(issueKey: string): Promise<void> {
    try {
      const signed = await signRealtimeToken(issueChannel(issueKey), issueClaims(issueKey), [
        "publish",
      ]);
      if (!signed.token) {
        // without the token the event would go to nobody: the channel is signed
        console.warn("Could not sign the publish token:", JSON.stringify(signed.errors ?? []));
        return;
      }
      const result = await publishGlobal(
        issueChannel(issueKey),
        { type: "issue" },
        { token: signed.token },
      );
      // the errors are printed as JSON: a log shows nested objects as [Object]
      if (result.errors) {
        console.warn(`Could not notify the panel of ${issueKey}:`, JSON.stringify(result.errors));
      } else if (!result.eventId) {
        // the event id is null when no subscriber is connected: nobody had the panel open
        console.log(`Notified the panel of ${issueKey}: nobody was listening`);
      } else {
        console.log(`Notified the panel of ${issueKey} (event ${result.eventId})`);
      }
    } catch (e) {
      console.warn(`Could not notify the panel of ${issueKey}:`, e);
    }
  }

  /** A short-lived token that lets the panel of this issue subscribe to its channel (only that). */
  async signIssueSubscribeToken(issueKey: string): Promise<{
    channel: string;
    token: string;
    expiresAt: string | number;
  }> {
    const { token, expiresAt, errors } = await signRealtimeToken(
      issueChannel(issueKey),
      issueClaims(issueKey),
      ["subscribe"],
    );
    if (!token) {
      throw new Error(`Could not create a realtime token: ${JSON.stringify(errors ?? [])}`);
    }
    return { channel: issueChannel(issueKey), token, expiresAt };
  }
}
