# Requirements Document

## Introduction

This spec defines what must be true for OMNI-DOC to demonstrate one complete writer workflow at the Kiroween event: a writer turns a branching script into three editable views (Grid, Flowchart, Mind Map), then updates one view after the source Text changes, without losing the writer's manual edits.

The work is verification-first. Browser issues are retested before any implementation change, and only issues that still reproduce are fixed. A full "Midnight Archive" run checks all three views against the script. The spec also covers judge handoff: setup, README, license flags, regression checks and the final report.

This spec reuses the terminology of `.kiro/specs/multi-view-ai-sync-formatting` (Source block, Derived block, Proposal, Source changed, Freshness snapshot, Stale Proposal, Empty view) and the run limits of its `live-gemini-test-plan.md`. It does not modify those specs or `.kiro/specs/omni-ai-assistant`.

Baseline: branch `kiro-ai-development`, commit `9a19751`, clean working tree. All changes stay local.

## Glossary

- **OMNI**: The OMNI-DOC web application, comprising the frontend and the backend server.
- **Midnight_Archive_Script**: The sandbox document titled "The Midnight Archive (script only)", containing six scenes, saved as JSON at `C:\Users\User\Documents\ChatGPT\Kiroween\omni-review-9a19751\.sandbox\midnight-archive-nov30\documents\4b00689b-e6e1-4e52-942b-50d593489d2d.json`. The file has 15 blocks: an intro paragraph, a "Characters" heading and paragraph, and six scene heading and paragraph pairs for Scenes 1 to 6. Scene 5 is "Ending A: Release" and Scene 6 is "Ending B: The Collection". The file contains no relationships.
- **Reference_Document**: The separate document "The Midnight Archive (manual browser reference)", built manually and used only to check view layouts. It is never the input of the Gemini run.
- **Demo_Run**: The end-to-end test that starts from the Midnight_Archive_Script and uses Gemini through OMNI.
- **Gemini_Service**: The Gemini model reached through the OMNI AI gateway, using an existing Free Tier configuration.
- **Viewport**: The browser window at 1280x720 pixels.
- **Proposal**: As defined in the multi-view-ai-sync-formatting spec: a set of changes shown to the user for Apply or Discard.
- **Pending_Proposal**: A Proposal that has been generated and neither applied nor discarded.
- **Grid_View**, **Flowchart_View**, **Mind_Map_View**, **Text_View**: The four OMNI views.
- **Sandbox_Server**: The backend started with a sandbox data directory and port, never the protected default data directory.
- **Credential**: The Gemini API key or any other secret.
- **Reproduction_Retest**: A browser retest of a reported issue, made before any implementation change, with the observed result recorded.
- **Demo_Report**: The final report produced by this spec.
- **Judge**: A person who evaluates the submission and tries to repeat the demo from the repository.
- **Outcome**: The result of a check. Exactly one of "Passed", "Failed", "Blocked" or "Not verified". "Failed" means the check ran and the behaviour was wrong (for example a Flowchart ending that is visibly clipped). "Blocked" means the check could not be run because the Credential or the Gemini_Service quota was unavailable. "Not verified" means the check could not be run for any other cause (for example a missing hosted preview or an inaccessible file). A check that was not run SHALL never be recorded as Failed, and a check that ran and was wrong SHALL never be recorded as Blocked or Not verified. A credential or quota cause SHALL always be recorded as Blocked and SHALL never be recorded as Not verified.
- **Document_Bound_Proposal**: A Proposal, from an Extract request or from the AI chat, that is tied to the document that started the request and changes that document.
- **Extract**: The OMNI action that generates a Grid, Flowchart or Mind Map Proposal from the open document.
- **Chat_Proposal_Card**: The element of the AI chat panel that shows a chat Proposal with its status and its Apply, Discard and Regenerate controls.
- **Row_Link**: A stored association, keyed by row key, between one Grid row and one source scene block.
- **Row_Update**: The "Update row" action, which asks the AI to update the Grid table and keeps only the target row from the answer.
- **Rule_Built_Table**: A Grid table whose origin method is "rule".
- **AI_Built_Table**: A Grid table whose origin method is "ai".
- **Fresh_Sandbox_Document**: A sandbox document created for one test run that contains only the full Midnight_Archive_Script.
- **Evidence**: The method that produced an Outcome. One of "Live Gemini in browser", "Manual reference in browser", or "Automated test". A check may list more than one Evidence item, each with its own Outcome.

## Requirements

### Requirement 1: Retest browser issues before changing code

**User Story:** As a developer, I want each reported browser issue retested before any fix, so that only issues that still exist are changed.

#### Acceptance Criteria

1. WHEN a browser issue listed in Requirements 2 to 4 or 19 to 21 is addressed, THE Demo_Report SHALL record a Reproduction_Retest at the Viewport before any implementation change for that issue.
2. THE Reproduction_Retest record SHALL state the steps, the observed result and whether the issue reproduced.
3. IF an issue does not reproduce in its Reproduction_Retest, THEN THE Demo_Report SHALL record the issue as "not reproduced" and no implementation change SHALL be made for it.
4. IF an issue reproduces, THEN THE developer SHALL change only the code needed to correct that issue and SHALL repeat the same retest after the change.
5. WHEN a fix is made for a reproduced issue, THE developer SHALL add or update an automated test that fails before the fix and passes after it, WHERE the behaviour can be tested without a browser.

### Requirement 2: Flowchart endings are reachable

**User Story:** As a writer, I want both flowchart endings visible and reachable, so that I can see and edit every outcome of my script.

#### Acceptance Criteria

1. WHEN the Flowchart_View shows a flowchart with two terminal endings at the Viewport, THE Flowchart_View SHALL make both ending nodes reachable by scrolling or panning.
2. WHEN the Flowchart_View shows a flowchart at the Viewport, THE Flowchart_View SHALL display each node and each edge label without clipping of its text or border.
3. WHEN the user selects an ending node in the Flowchart_View, THE Flowchart_View SHALL show that node's full label.

### Requirement 3: Mind Map names and labels are readable

**User Story:** As a writer, I want character names and relationship labels readable in the Mind Map, so that I can understand who relates to whom.

#### Acceptance Criteria

1. WHEN the Mind_Map_View shows a map at the Viewport, THE Mind_Map_View SHALL display each node label in full or SHALL provide the full label on hover and on selection.
2. WHEN the Mind_Map_View shows a relationship label, THE Mind_Map_View SHALL display the label without overlap with a node and without overlap with another relationship label.
3. WHEN the Mind_Map_View shows a relationship label, THE Mind_Map_View SHALL render the label text at a size of at least 11 pixels.

### Requirement 4: Proposals stay with their document

**User Story:** As a writer, I want a pending AI proposal to belong to its document, so that switching documents never shows or applies the wrong proposal.

#### Acceptance Criteria

1. WHEN the user switches from document A, which has a Pending_Proposal, to document B, THE OMNI SHALL hide the Pending_Proposal of document A in document B.
2. WHEN the user switches back to document A, THE OMNI SHALL show the Pending_Proposal of document A with Apply and Discard available.
3. WHILE document B is open, THE OMNI SHALL refuse to apply the Pending_Proposal of document A to document B.
4. WHEN the user applies the Pending_Proposal of document A after switching back, THE OMNI SHALL apply it to document A only.
5. IF the content of document A changed so that the Pending_Proposal no longer matches its freshness snapshot, THEN THE OMNI SHALL mark the Pending_Proposal stale and SHALL disable Apply, as set out in NR5.8 to NR5.11 of multi-view-ai-sync-formatting.

### Requirement 5: Demo run prerequisites and safety

**User Story:** As a developer, I want the demo run to start from the original script on safe infrastructure, so that results are trustworthy and nothing real is touched.

#### Acceptance Criteria

1. WHEN the Demo_Run starts, THE developer SHALL load the Midnight_Archive_Script from its saved JSON file and SHALL first check that the file contains all six scenes.
2. IF the saved JSON file of the Midnight_Archive_Script is inaccessible or does not contain all six scenes, THEN THE developer SHALL ask the user for the full script and SHALL NOT write or reconstruct it.
3. THE Demo_Run SHALL start from the original script and SHALL NOT start from the Reference_Document.
4. WHERE a Reference_Document is used, THE developer SHALL use it only to check view layouts and SHALL record that use as Evidence "Manual reference in browser".
5. THE Demo_Run SHALL run on the Sandbox_Server with a sandbox data directory and port, and THE Demo_Run SHALL NOT read or write the original documents listed in the multi-view-ai-sync-formatting spec.
6. THE Demo_Run SHALL use the Gemini_Service only through the OMNI AI gateway and only with an existing Free Tier configuration.
7. THE Demo_Run SHALL stay within the call, token and spend limits that the user has approved in the live-gemini-test-plan, and SHALL record the number of Gemini calls made.
8. THE Demo_Run SHALL NOT display, log, store in a report, or commit any Credential.
9. IF the Credential is missing or the Gemini_Service quota blocks a call, THEN THE developer SHALL stop live calls, SHALL continue with manual browser checks, and THE Demo_Report SHALL record each affected check as Blocked with the reason and SHALL list those checks.
10. WHEN the Gemini_Service returns a Proposal, THE developer SHALL review the Proposal and SHALL apply it only after that review.
11. WHERE the Midnight_Archive_Script is needed in a fresh test instance of the Sandbox_Server, THE developer SHALL copy the script into a fresh sandbox document with scene headings and dialogue preserved exactly, and SHALL NOT edit the source file.

### Requirement 6: Grid view holds six accurate scene rows

**User Story:** As a writer, I want the Grid to list each scene accurately, so that I can edit scene data in one table.

#### Acceptance Criteria

1. WHEN the Grid proposal for the Midnight_Archive_Script is applied, THE Grid_View SHALL show exactly six scene rows.
2. THE Grid_View SHALL show, for each scene row, the time, location, characters, events and next scene given in the script for that scene.
3. THE Grid_View SHALL show Scene 5 and Scene 6 as two separate ending rows.
4. IF any scene row differs from the script in time, location, characters, events or next scene, THEN THE Demo_Report SHALL record the difference and SHALL record the Grid check with the Outcome Failed.

### Requirement 7: Flowchart view shows the branching script

**User Story:** As a writer, I want the Flowchart to show the story branches, so that I can see how the script flows.

#### Acceptance Criteria

1. WHEN the Flowchart proposal for the Midnight_Archive_Script is applied, THE Flowchart_View SHALL show the sequence Scene 1, Scene 2, Scene 3, Scene 4 connected in that order.
2. THE Flowchart_View SHALL show Scene 4 as a decision with the question "Pull the switch?".
3. THE Flowchart_View SHALL show a branch labelled "Yes" from Scene 4 to Scene 5 and a branch labelled "No" from Scene 4 to Scene 6.
4. THE Flowchart_View SHALL show Scene 5 and Scene 6 as terminal nodes with no outgoing edge.

### Requirement 8: Mind Map view shows characters and relationships

**User Story:** As a writer, I want the Mind Map to show characters and how they relate, so that I can check the cast.

#### Acceptance Criteria

1. WHEN the Mind Map proposal for the Midnight_Archive_Script is applied, THE Mind_Map_View SHALL show a root labelled "Characters" with Maya Chen, Nora Chen, Leo Tan and Dr. Vale as its descendants.
2. THE Mind_Map_View SHALL show the relationship labels "older sister of", "close friends", "former lecturer of", "imprisons" and "discovers his crimes" on links between the characters named in the script.
3. IF a relationship label is missing, attached to the wrong pair of characters, or not readable under Requirement 3, THEN THE Demo_Report SHALL record the defect and SHALL record the Mind Map check with the Outcome Failed.

### Requirement 9: Original script and views persist

**User Story:** As a writer, I want my script untouched and all views saved, so that I can close and reopen the document safely.

#### Acceptance Criteria

1. WHEN the three Proposals are applied, THE OMNI SHALL leave every original script block unchanged in the Text_View, byte-equal to its content before generation.
2. WHEN the document is saved, closed and reopened, THE OMNI SHALL show the Grid_View, Flowchart_View and Mind_Map_View content as it was before closing.
3. WHEN the OMNI backend is restarted and the document is reopened, THE OMNI SHALL show the same three views.
4. IF any original script block changed after generation, THEN THE Demo_Report SHALL record the persistence check with the Outcome Failed and SHALL cite NR1 in multi-view-ai-sync-formatting.

### Requirement 10: Source change updates one view and keeps manual edits

**User Story:** As a writer, I want a source edit to update a view without discarding my manual edits, so that I can keep working in every view.

#### Acceptance Criteria

1. WHEN the user edits a Grid row other than Scene 4 manually, THE Grid_View SHALL keep that edit as an authored change to that row only.
2. WHEN the user changes the Scene 4 time in the Text_View from "11:58 p.m." to "11:57 p.m.", THE OMNI SHALL show the Scene 4 Grid row with the "source changed" status and SHALL NOT change any Grid row.
3. WHEN the user requests an update of the Scene 4 Grid row, THE OMNI SHALL produce a Proposal that shows the before and after text.
4. WHEN the user applies the update Proposal, THE Grid_View SHALL show "11:57 p.m." as the Scene 4 time.
5. WHEN the user applies the update Proposal, THE Grid_View SHALL keep the earlier manual edit of the other row unchanged.
6. WHEN the update Proposal is applied, THE OMNI SHALL record one undo entry for the update.
7. IF the update Proposal would change a row that has a manual edit, THEN THE OMNI SHALL require the second confirmation specified in NR5.3 of multi-view-ai-sync-formatting.

### Requirement 11: Backend starts from a clean setup

**User Story:** As a Judge, I want a documented backend start command that works from a clean checkout, so that I can run the demo.

#### Acceptance Criteria

1. THE README SHALL document the backend install command and the backend start command.
2. WHEN the documented install and start commands are run in a fresh clone with no `node_modules` directory and no data directory, THE OMNI backend SHALL start and answer its health or status request.
3. THE README SHALL state how to start the frontend and which address to open.
4. THE README SHALL state how to provide the Gemini Credential through an environment file or environment variable that the repository ignores.
5. WHEN no Credential is configured, THE OMNI SHALL start and SHALL report that AI is unavailable, and editing, saving and rule-based extraction SHALL keep working.
6. IF a documented command fails in the clean-setup test, THEN THE developer SHALL correct the documentation or the start script and SHALL repeat the clean-setup test.

### Requirement 12: README for OMNI

**User Story:** As a Judge, I want a README that explains OMNI and the demo, so that I can run and judge it quickly.

#### Acceptance Criteria

1. THE README SHALL replace the Vite starter text with a description of OMNI and of the writer workflow in the Introduction.
2. THE README SHALL list prerequisites, install steps, start steps and the sandbox mode for the Demo_Run.
3. THE README SHALL describe the demo steps of Requirements 6 to 10 in an order a Judge can follow.
4. THE README SHALL explain that AI proposals require explicit Apply or Discard.
5. THE README SHALL contain no Credential and no personal data.
6. THE README SHALL state the AI privacy facts that the multi-view-ai-sync-formatting spec requires in NR15.9, including that AI processing sends document content to Google.

### Requirement 13: License and public-repository flags

**User Story:** As a team member, I want open submission requirements flagged, so that the team decides them.

#### Acceptance Criteria

1. THE Demo_Report SHALL state whether a license file exists in the repository.
2. IF the repository has no license file, THEN THE Demo_Report SHALL flag the missing license as an item for the team to resolve.
3. THE Demo_Report SHALL list any public-repository, license or submission requirement that the developer cannot confirm from the repository, as an item for the team to resolve.
4. THE developer SHALL NOT choose a license, add a license file, or change repository visibility.

### Requirement 14: Hosted preview check

**User Story:** As a Judge, I want to know whether a hosted preview works for a first-time visitor, so that I can use it without setup.

#### Acceptance Criteria

1. WHERE a hosted preview exists, THE developer SHALL test it from a fresh browser session with no stored cookies, storage or sign-in.
2. WHERE a hosted preview exists, THE Demo_Report SHALL record whether a Judge can open it, create or open a document and reach each of the three views.
3. IF no hosted preview exists, THEN THE Demo_Report SHALL state that no hosted preview exists.
4. THE developer SHALL NOT deploy, publish or change a hosted preview as part of this spec.

### Requirement 15: Kiro specs and a concrete catch

**User Story:** As a submitter, I want evidence that Kiro specs or tests caught a real problem, so that the write-up shows how Kiro helped.

#### Acceptance Criteria

1. THE developer SHALL keep `.kiro/specs/multi-view-ai-sync-formatting` and `.kiro/specs/omni-ai-assistant` unmodified.
2. THE Demo_Report SHALL name one concrete example in which a Kiro spec requirement or an automated test caught a real problem in OMNI.
3. THE example SHALL cite the spec requirement identifier or test file, the problem found, and the file or document in the repository that records it.
4. IF the developer cannot confirm an example from repository records, THEN THE Demo_Report SHALL say so and SHALL NOT invent one.

### Requirement 16: Build, lint and regression checks

**User Story:** As a developer, I want build, lint and relevant tests to pass, so that the demo build is trustworthy.

#### Acceptance Criteria

1. WHEN the Demo_Report is written, THE developer SHALL have run the frontend build (`npm run build`), the lint (`npm run lint`), the server type check or build, and the relevant regression tests with `vitest run`.
2. THE relevant regression tests SHALL include tests for Flowchart layout, Mind Map labels, proposal-per-document handling, freshness and sync updates, and any test added under Requirement 1.
3. THE relevant regression tests SHALL include a test for two pending proposals in different documents, a test for an empty Extract in the second document, a test for a document switch during an in-flight request, a test for wrong-document chat actions, and a test for an AI-generated Row_Update that keeps a manual edit elsewhere in the Grid.
3. THE Demo_Report SHALL record each command, its exit status and the number of passed, failed and todo tests.
4. IF any check fails, THEN THE Demo_Report SHALL list the failure and SHALL record the check with the Outcome Failed.
5. THE bundle secret check (`scripts/checkBundleSecrets.mjs`) SHALL pass on the production build.

### Requirement 17: Local-only changes

**User Story:** As the owner, I want every change kept local, so that nothing is published without my decision.

#### Acceptance Criteria

1. THE developer SHALL NOT commit, push, deploy or change repository visibility as part of this spec.
2. THE developer SHALL leave all changes as an uncommitted working-tree diff.
3. THE Demo_Report SHALL list the files changed.

### Requirement 18: Final report with outcomes and evidence

**User Story:** As a team member, I want a final report that separates what each check found from how it was checked, so that I know what is proven, what failed and what was not run.

#### Acceptance Criteria

1. THE Demo_Report SHALL record, for each check in Requirements 2 to 10, an Outcome and, separately, the Evidence for that Outcome.
2. IF a check ran and the behaviour was wrong, THEN THE Demo_Report SHALL record the Outcome Failed with the Evidence that showed it, for example a visibly clipped Flowchart ending shown by Evidence "Manual reference in browser".
3. IF live generation is blocked by a missing Credential or by Gemini_Service quota, THEN THE Demo_Report SHALL record the affected checks as Blocked with the reason and SHALL show the Evidence "Live Gemini in browser" as not run.
4. THE Demo_Report SHALL NOT count an Outcome of Passed with Evidence "Manual reference in browser" or "Automated test" as a pass for Gemini generation.
5. THE Demo_Report SHALL record Gemini generation as Passed only WHERE the Evidence "Live Gemini in browser" shows content from a Gemini_Service Proposal generated from the Midnight_Archive_Script.
6. THE Demo_Report SHALL list every check with the Outcome Blocked or Not verified together with its reason.
7. THE Demo_Report SHALL present the results as a table with the columns Check, Outcome, Evidence and Notes.
8. THE Demo_Report SHALL list what still blocks a Judge from repeating the demo, or SHALL state that nothing blocks it.
9. THE Demo_Report SHALL end with a suggested demo sequence that a presenter can complete in under three minutes, with one line per step.
10. THE Demo_Report SHALL include the Gemini call and token counts and SHALL include no Credential.

### Requirement 19: Extract proposals stay with the document that started them

**User Story:** As a writer, I want an Extract proposal to belong to the document that started it, so that working in another document never discards, moves or re-runs it.

#### Acceptance Criteria

1. WHEN a new Extract Proposal is added, THE OMNI SHALL replace only the pending and stale Extract Proposals of the same document.
2. WHEN a new Extract Proposal replaces an earlier Proposal of the same document, THE OMNI SHALL behave as it did before this requirement.
3. WHEN an Extract returns no result, THE OMNI SHALL discard only the earlier Extract Proposal of the same document and the same view.
4. WHEN an Extract result arrives after the user switched to another document, THE OMNI SHALL bind the Proposal to the document that started the request.
5. WHILE a document other than the Proposal's own document is open, THE OMNI SHALL refuse to regenerate an Extract Proposal or an update Proposal and SHALL change no Proposal.
6. WHEN the user switches from document A, which has a Pending_Proposal, to document B, runs an Extract in document B with or without a result, and switches back to document A, THE OMNI SHALL show the Pending_Proposal of document A with Apply and Discard available.

### Requirement 20: AI chat proposals are hidden outside their document

**User Story:** As a writer, I want AI chat proposals visible only in their own document, so that I never apply, discard or re-run a proposal against the wrong document.

#### Acceptance Criteria

1. WHILE a document other than the Document_Bound_Proposal's own document is open, THE Chat_Proposal_Card SHALL show no card and no controls for that Proposal, and MAY show a one-line note without controls.
2. WHEN the user returns to the document of a Document_Bound_Proposal, THE Chat_Proposal_Card SHALL show the card with its pending or stale status preserved.
3. IF an Apply, Discard or Regenerate action targets a Document_Bound_Proposal whose document is not open, THEN THE OMNI SHALL refuse the action and SHALL change no Proposal and no document.
4. WHEN a new chat request starts, THE OMNI SHALL discard only the earlier chat Proposals of the same document.
5. WHEN a chat response arrives, THE OMNI SHALL bind it to the document from which the request was sent.
6. IF a chat response names a document other than the document from which the request was sent, THEN THE OMNI SHALL refuse the response.
7. THE OMNI SHALL preserve the chat history when Proposals are hidden, discarded or refused.
8. WHERE a Proposal creates a new document, THE OMNI SHALL show the Proposal and keep it usable from any open document.

### Requirement 21: Row-level updates for Gemini-generated Grid tables

**User Story:** As a writer, I want a changed scene to update only its own row in a Gemini-generated Grid, so that my manual edits in other rows stay untouched.

#### Acceptance Criteria

1. WHEN a Gemini_Service Proposal adds a Grid table, THE OMNI SHALL give each row a Row_Link to one source scene block only IF a deterministic validation matches every row to exactly one distinct source block.
2. THE validation SHALL accept a row-to-block match only WHEN at least two cell values of the row appear in the section text of the block and the block matches strictly more cell values than any other block.
3. IF the validation cannot match every row, THEN THE OMNI SHALL store no Row_Link for the table and SHALL keep table-level behaviour.
4. THE OMNI SHALL key each Row_Link by row key, so that the Row_Link survives saving, reopening and reordering of rows.
5. WHEN the text of one linked scene block changes, THE Grid_View SHALL mark only the row linked to that block as source changed.
6. WHEN the user requests a Row_Update, THE OMNI SHALL ask the AI to update the table and SHALL keep only the target row from the answer, selected by its row key and never by its position, so that an answer that reorders rows still yields the target row.
7. WHEN a Row_Update is applied, THE OMNI SHALL leave every other row, every column and every row key byte-identical.
8. WHEN the target row of a Row_Update has a manual edit, THE OMNI SHALL require the second confirmation specified in NR5.3 of multi-view-ai-sync-formatting.
9. WHEN a manual edit exists only in a row other than the target row, THE OMNI SHALL apply the Row_Update without the second confirmation and SHALL keep that manual edit.
10. IF the AI refuses, or returns an answer whose row keys do not line up with its rows, that has no row with the target row key, or that has more than one row with the target row key, THEN THE OMNI SHALL create no Proposal, SHALL change nothing and SHALL show a message that the update was not applied.
11. WHERE an AI_Built_Table has no Row_Link or has ambiguous Row_Links, THE OMNI SHALL keep its existing table-level behaviour.
12. WHERE a table is a Rule_Built_Table, THE OMNI SHALL keep its existing behaviour.

### Requirement 22: Full Midnight Archive retest with live Gemini

**User Story:** As a developer, I want the complete Midnight Archive demo run live against Gemini in the browser, so that the demo is proven end to end.

#### Acceptance Criteria

1. WHEN the live retest starts, THE developer SHALL create a Fresh_Sandbox_Document on the Sandbox_Server.
2. WHEN the user applies the Grid, Flowchart and Mind Map Proposals generated by the Gemini_Service from the Fresh_Sandbox_Document, THE OMNI SHALL leave the original Text_View content unchanged.
3. THE Grid_View SHALL show six accurate scene rows, with Scene 4 leading to Scene 5 or Scene 6.
4. THE Flowchart_View SHALL make both branches and both endings reachable at the Viewport.
5. THE Mind_Map_View SHALL show the four main characters and relationship labels that the script supports, each readable under Requirement 3.
6. WHEN the user edits a Scene 2 cell manually and changes the Scene 4 time from "11:58 p.m." to "11:57 p.m.", THE Grid_View SHALL flag only the Scene 4 row as source changed and SHALL keep the old time until the user approves the Row_Update.
7. WHEN the user approves the Row_Update, THE Grid_View SHALL show "11:57 p.m." in Scene 4, SHALL keep the Scene 2 manual edit and SHALL leave every other row unchanged.
8. WHEN the live retest runs, THE developer SHALL repeat the two-document Extract checks of Requirement 19 and the chat checks of Requirement 20 in the browser.
9. WHEN the document is saved, reloaded and reopened, THE OMNI SHALL show the generated views and the Grid edits as before.
10. THE Demo_Run SHALL keep every Credential out of tracked files, logs and the Demo_Report.
11. IF the Credential or the Gemini_Service quota blocks the live retest, THEN THE Demo_Report SHALL record the live steps with the Outcome Blocked and THE developer SHALL complete the local checks.
