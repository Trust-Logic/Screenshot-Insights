---
name: find-duplicate-screenshots
description: Find Jira issues that have a screenshot like the one of another issue, or a screenshot containing given words such as an error message. Use it to spot duplicates, regressions and earlier reports of the same problem.
allowed-tools: find-similar-issues search-issues-by-text
---

# Find issues by their screenshots

The screenshots attached to the issues of this site are indexed: their text is read with OCR and
compared by meaning. The index knows the screenshots only, not the issue's other fields.

## Choose the action

- The user names an issue ("is this a duplicate?", "what looks like PROJ-123?"): call
  `find-similar-issues` with the issue key.
- The user gives words seen on a screen (an error message, a dialog title, a button label): call
  `search-issues-by-text` with those words, as they appear on the screenshot.
- The user describes a problem but gives no key and no words: ask for one of the two. Do not guess.

Call only one action at first. Call the other only when the first answer is empty and the user
agrees, or when they ask for both.

## Answer

For every issue returned, give:

1. the issue key as a link, then its summary and status;
2. why it matches: the similarity in percent, "same error text" when `sameErrorText` is true, or
   the words found on the screenshot (`textOnScreenshot`);
3. whether it is already linked to the issue (`alreadyLinked`), when that is known.

Put the strongest match first. Do not list more issues than were returned.

## Things to say

- `notIndexedYet` above zero: some screenshots of the issue are not indexed yet, so the answer may
  be incomplete; suggest asking again in a few minutes.
- An empty list is a real answer: say that no similar screenshot was found, and for a text search
  suggest other words (fewer words, or a different part of the message).
- Only screenshots from the look-back window set by the administrator (3, 6 or 9 months) are
  indexed; older ones are never found.
- An `error` in the result: tell the user what it says. Do not retry on your own.

## Never

- Never invent an issue, a link or a similarity that the action did not return.
- Never claim two issues are duplicates: say "looks like" and let the user decide.
- Never show or ask for the screenshot itself: the actions return text and links only.
