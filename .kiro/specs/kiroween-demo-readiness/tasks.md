# Implementation Plan

Status: The browser retests and fixes for Requirements 2 to 4 are done and verified in the browser at 1280x720, and the automated tests for them are added. The README and judge-handoff checks are done. The live Gemini steps (the parts of Requirements 5 to 10 that need Gemini output) are Not verified because no Gemini key is configured (0 calls). Remaining open items are listed in `demo-report.md`. Phase 9 (Requirements 19 to 22: per-document Extract and chat proposals, AI Grid row links, live retest) is added: Phase 9 is done, including the live run 9.12 (11 Gemini calls; see `demo-report.md` section 11). Phase 10 is done; 10.6 (Gemini output quality) passed live for Grid and Mind Map in `demo-report.md` section 14 and for the Flowchart in section 12. Baseline: branch `kiro-ai-development`, commit `9a19751`. Requirements: `requirements.md`. Design: `design.md` (section names in brackets). Properties: `design.md` Correctness Properties (Properties 1 to 8).

## Overview

Nine phases (Phase 9 covers Requirements 19 to 22 and is described after Phase 8), run in order: retest the three reported browser issues (Phase 1, three of four done, all three reproduced), fix what reproduced with automated tests and a browser repeat per fix (Phase 2), set up an isolated Midnight Archive demo run (Phase 3), execute it (Phase 4), assemble the Outcome/Evidence report (Phase 5), handle judge-handoff items (Phase 6), run build/lint/regression and confirm the change stays local (Phase 7), and assemble the final Demo_Report (Phase 8).

Verification labels used in every task: **Browser at 1280x720**, **Automated test**, **Command**, **Document review**.

**No Gemini key on this machine.** `GEMINI_API_KEY` is not set anywhere and there is no `.env`. Every task that needs live Gemini output (4.1, 4.2, 4.3, 4.8, and the Gemini-dependent parts of 4.4 to 4.10) stays in the plan, but is recorded `Not verified` with reason "no credential" and 0 Gemini calls. Manual-reference and automated checks still run, and are never recorded as a pass for Gemini generation (Requirement 18.4).

## Task Dependency Graph

```mermaid
flowchart TB
    subgraph P1["Phase 1: Retest (1.1-1.3 done)"]
        n1_4[1.4 Node-position regression check]
    end

    subgraph P2["Phase 2: Fixes"]
        n2_1[2.1 graph-scroll wrapper + CSS]
        n2_2[2.2 P1 geometry + structure test]
        n2_3[2.3 Browser retest of 1.1]
        n2_4[2.4 Replace label nudge with edgeRouting]
        n2_5[2.5 P2-P6 property tests]
        n2_6[2.6 Browser retest of 1.2 + drag check]
        n2_8[2.8 Confirm P7/P8 tests run]
        n2_10[2.10 Full regression]
    end

    subgraph P3["Phase 3: Demo setup"]
        n3_3[3.3 Start Sandbox_Server]
        n3_4[3.4 Confirm credential and AI status]
    end

    subgraph P4["Phase 4: Demo execution"]
        n4_1[4.1 Grid Proposal]
        n4_2[4.2 Flowchart Proposal]
        n4_3[4.3 Mind Map Proposal]
        n4_4[4.4 Originals byte-identical]
        n4_5[4.5 Persistence]
        n4_6[4.6 Manual Grid edit]
        n4_7[4.7 Scene 4 time edit]
        n4_8[4.8 Update Proposal review]
        n4_9[4.9 Apply update]
        n4_10[4.10 Undo check]
        n4_11[4.11 Call budget record]
        n4_12[4.12 Manual-reference layout checks]
    end

    subgraph P5["Phase 5: Report assembly"]
        n5_1[5.1 Outcome/Evidence table]
        n5_2[5.2 Not-verified list]
        n5_3[5.3 Judge blockers]
        n5_4[5.4 Demo sequence]
        n5_5[5.5 Call/token counts]
    end

    subgraph P6["Phase 6: Judge handoff"]
        n6_1[6.1 Clean-setup test]
        n6_2[6.2 AI-without-key browser check]
        n6_3[6.3 README replacement]
        n6_4[6.4 License flag]
        n6_5[6.5 Hosted preview check]
        n6_6[6.6 Kiro catch citation]
    end

    subgraph P7["Phase 7: Build/lint/regression"]
        n7_1[7.1 build/lint/test]
        n7_2[7.2 Regression set confirm]
        n7_3[7.3 checkBundleSecrets]
        n7_4[7.4 Failure listing]
        n7_5[7.5 Local-only confirm]
    end

    n8_1[8.1 Final Demo_Report]

    subgraph P9["Phase 9: Requirements 19-22"]
        n9_1[9.1 R19 retest, done]
        n9_2[9.2 R20 retest, Mock]
        n9_3[9.3 Extract isolation]
        n9_4[9.4 Chat isolation]
        n9_5[9.5 Tests P9-P12]
        n9_6[9.6 Schema + block-ref fix]
        n9_7[9.7 aiRowLinks + linking]
        n9_8[9.8 planAiRow + routing + fallback]
        n9_9[9.9 Tests P13-P16 + examples]
        n9_10[9.10 R19/R20 browser retest after]
        n9_11[9.11 Grid row flow in browser]
        n9_12[9.12 Live retest R22]
        n9_13[9.13 Full regression]
        n9_14[9.14 README + report]
    end

    n9_1 --> n9_3
    n9_2 --> n9_4
    n9_3 --> n9_5
    n9_4 --> n9_5
    n9_6 --> n9_7 --> n9_8 --> n9_9
    n9_3 --> n9_10
    n9_4 --> n9_10
    n9_8 --> n9_11
    n9_8 --> n9_12
    n9_5 --> n9_13
    n9_9 --> n9_13
    n9_10 --> n9_13
    n9_11 --> n9_13
    n9_12 --> n9_13
    n9_13 --> n9_14
    n8_1 --> n9_14
    n9_14 --> n10_6[10.6 Live Gemini output quality]

    n2_1 --> n2_2 --> n2_3
    n2_1 --> n2_4 --> n2_5 --> n2_6
    n2_2 --> n2_10
    n2_5 --> n2_10
    n2_8 --> n2_10

    n3_3 --> n3_4
    n3_4 --> n4_1 --> n4_4
    n3_4 --> n4_2 --> n4_4
    n3_4 --> n4_3 --> n4_4
    n4_4 --> n4_5
    n4_1 --> n4_6 --> n4_7 --> n4_8 --> n4_9 --> n4_10
    n4_1 --> n4_11
    n4_2 --> n4_11
    n4_3 --> n4_11
    n4_8 --> n4_11
    n2_3 --> n4_12
    n2_6 --> n4_12
    n3_3 --> n4_12

    n1_4 --> n5_1
    n2_3 --> n5_1
    n2_6 --> n5_1
    n4_5 --> n5_1
    n4_10 --> n5_1
    n4_12 --> n5_1
    n3_4 --> n5_2
    n4_11 --> n5_2
    n5_1 --> n5_3
    n6_1 --> n5_3
    n6_3 --> n5_3
    n5_1 --> n5_4
    n4_11 --> n5_5

    n6_1 --> n6_2 --> n6_3 --> n6_4 --> n6_5 --> n6_6

    n2_10 --> n7_1
    n6_3 --> n7_1
    n7_1 --> n7_2 --> n7_3 --> n7_4 --> n7_5

    n5_1 --> n8_1
    n5_2 --> n8_1
    n5_3 --> n8_1
    n5_4 --> n8_1
    n5_5 --> n8_1
    n6_6 --> n8_1
    n7_5 --> n8_1
```

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.4", "2.1", "3.3"] },
    { "id": 1, "tasks": ["2.2", "2.4", "2.8", "3.4"] },
    { "id": 2, "tasks": ["2.3", "2.5"] },
    { "id": 3, "tasks": ["2.6", "2.10", "6.1"] },
    { "id": 4, "tasks": ["4.1", "4.2", "4.3", "4.12", "6.2"] },
    { "id": 5, "tasks": ["4.4", "4.6", "6.3"] },
    { "id": 6, "tasks": ["4.5", "4.7", "6.4"] },
    { "id": 7, "tasks": ["4.8", "6.5"] },
    { "id": 8, "tasks": ["4.9", "6.6"] },
    { "id": 9, "tasks": ["4.10", "4.11"] },
    { "id": 10, "tasks": ["5.1", "5.2", "5.5", "7.1"] },
    { "id": 11, "tasks": ["5.3", "5.4", "7.2"] },
    { "id": 12, "tasks": ["7.3"] },
    { "id": 13, "tasks": ["7.4"] },
    { "id": 14, "tasks": ["7.5"] },
    { "id": 15, "tasks": ["8.1"] },
    { "id": 16, "tasks": ["9.1", "9.2"] },
    { "id": 17, "tasks": ["9.3", "9.4", "9.6"] },
    { "id": 18, "tasks": ["9.5", "9.7"] },
    { "id": 19, "tasks": ["9.8"] },
    { "id": 20, "tasks": ["9.9", "9.10", "9.11", "9.12"] },
    { "id": 21, "tasks": ["9.13"] },
    { "id": 22, "tasks": ["9.14"] },
    { "id": 23, "tasks": ["10.6"] }
  ]
}
```

## Working rules for every task

- Never start the default server on port 3001, and never read or write `server/data`. Always use `scripts/sandbox.mjs` for any server or frontend process. Never open, copy, hash, migrate or modify the protected ids `e20774ad-f887-4638-afa8-dc248ba087ab`, `0fc38654-6740-4f58-a6b1-22aa9bf09812`.
- Do not modify `.kiro/specs/multi-view-ai-sync-formatting/*` or `.kiro/specs/omni-ai-assistant/*` (Requirement 15.1). Cite their requirement IDs instead of redefining behaviour.
- Never commit, push, deploy or change repository visibility (Requirement 17.1). All work stays as an uncommitted working-tree diff.
- Retest-before-fix: a browser retest precedes any code change for an issue, and the same retest is repeated after the fix (Requirement 1.1 to 1.4).
- Property tests use `fast-check` (already a dependency), at least 100 cases each, tagged `Feature: kiroween-demo-readiness, Property N: <title>`.
- Never open `server/.env` or any `.env*` file, and never print, log or paste a credential value. The Demo_Report is written from redacted summaries only.
- A task is done when its stated verification passes and `vitest run` for the affected files is green.

Legend: `deps` = tasks that must finish first. `Req` = requirement. `Property N` = correctness property in `design.md`.

---

## Tasks

### Phase 1: Retest browser issues before any fix (Requirements 1 to 4)

Gate: every issue has a retest record (steps, observed result, reproduced yes/no) at 1280x720 before any file is touched for it.

- [x] 1.1 Retest: Flowchart endings reachable, no clipping, at 1280x720
  - Req 1.1-1.2, 2.1-2.3. Verified by: Browser at 1280x720.
  - Result: reproduced. The svg rendered 518 px tall; the End pills at screen y 699-735 were unreachable by scroll or mouse wheel.

- [x] 1.2 Retest: Mind Map character names and relationship labels readable, at 1280x720
  - Req 1.1-1.2, 3.1-3.3. Verified by: Browser at 1280x720.
  - Result: reproduced. Sibling links ran through node centres, "close friends" sat over Nora Chen, "imprisons" over Leo Tan, and labels were 10 px.

- [x] 1.3 Retest: pending Proposal hides on document switch, returns on switch back, apply refused for the wrong document
  - Req 1.1-1.2, 4.1-4.3. Verified by: Browser at 1280x720.
  - Result: reproduced. A's card was visible in B's Mind Map with Apply disabled and Discard enabled.

- [x] 1.4 Retest: manually dragged node positions survive save and reopen (regression check, not a reported issue)
  - Result: Browser 1280x720: dragged Dr. Vale (Mind Map) to (220,333) and Scene 6 (Flowchart) to (420,594); both saved, written to the sandbox file, and identical after full page reload and reopen.
  - [design "Manually saved node positions survive drag and reopen"] Req 1.1 (baseline), 16.2. Verified by: Browser at 1280x720.
  - Drag a Flowchart node and a Mind Map node, save, reload the page, confirm both positions are unchanged. Record the result as Evidence. Existing automated coverage (`mindMapLayout.test.ts`, the Flowchart equivalent) is re-run in 2.10.

### Phase 2: Fix reproduced issues (Requirements 1.4, 1.5, 2, 3, 4)

Gate: all three issues reproduced, so every fix applies. Each fix has an automated test and a repeated browser retest.

- [x] 2.1 Wrap the graph svg in a scroll container (Flowchart and Mind Map)
  - Result: Done. svg wrapped in .graph-scroll in FlowchartView.tsx and MindMapView.tsx; .graph-canvas now flex none without overflow. Also added flowchartCanvas.ts so the canvas covers dragged nodes and End pills.
  - [design "2. Scroll container for graph canvases"] Req 2.1, 2.2. Verified by: Browser at 1280x720 (task 2.3) and Automated test (task 2.2).
  - deps: 1.1
  - In `src/components/flowchart/FlowchartView.tsx` and `src/components/mindmap/MindMapView.tsx`, wrap the `<svg className="graph-canvas">` in `<div className="graph-scroll">`.
  - In `src/omni.css`, add `.graph-scroll { flex: 1 1 0; min-height: 0; overflow: auto; }` and change `.graph-canvas` to `flex: none` with no `overflow`. Raise the Flowchart branch-label font size to at least 11 px.
  - Do not change `layoutLayers()` or any node position.

- [x] 2.2 Write tests for canvas containment (Property 1) and the svg-not-scroll-container structure
  - Result: Done. src/__tests__/flowchartCanvas.property.test.ts, 7 tests pass (Property 1 over 400 generated charts with drags, a before-fix case, the Midnight branch shape, and CSS/markup structure checks that fail on the 9a19751 baseline files).
  - `(required)` [design "Property 1"] Req 1.5, 2.1. Verified by: Automated test.
  - deps: 2.1
  - Property test, `fast-check`, at least 100 cases over generated flowchart and mind map layouts, including multiple end nodes and back edges: every node and terminal box lies inside the svg width and height. Tag: `Feature: kiroween-demo-readiness, Property 1: Scroll container covers the canvas`.
  - Structure and CSS regression check: both views render the svg inside an element with class `graph-scroll`, and `src/omni.css` gives `.graph-canvas` no `overflow` and `.graph-scroll` `overflow: auto`, so the svg is not itself the scroll container.

- [x] 2.3 Repeat the 1.1 browser retest after the fix
  - Result: Browser after fix: scroll area 518 px tall with 900 px scroll height; real mouse wheel brings both End pills on screen (y 317-353); Yes -> Scene 5, No -> Scene 6, labels 11 px, nothing clipped.
  - Req 1.4, 2.1-2.3. Verified by: Browser at 1280x720.
  - deps: 2.1, 2.2
  - On the reference document, scroll and confirm both End pills (Scenes 5 and 6) and the Yes/No branch labels are reachable and unclipped. Record before/after next to the 1.1 result.

- [x] 2.4 Replace the failed label-nudge approach with routed sibling links
  - Result: Done. edgeLabelPlacement.ts and its test removed; edgeRouting.ts (bracket routing, lanes, per-node connection points) wired into MindMapView.tsx; labels 12 px via graph-edge-label--mindmap/--side.
  - [design "3. Mind Map sibling-link routing"] Req 3.1, 3.2, 3.3. Verified by: Automated test (task 2.5) and Browser at 1280x720 (task 2.6).
  - deps: 2.1
  - Delete `src/components/mindmap/edgeLabelPlacement.ts` and `src/__tests__/edgeLabelPlacement.property.test.ts` (failed approach).
  - Create `src/components/mindmap/edgeRouting.ts` exporting `routeEdges(nodes, edges, options)` per the design: pure, no DOM/store/React dependency; bracket routing for same-column edges, lane x rule, shortest-span-first deterministic order, label to the right of its own vertical segment, label width `characters × 0.62 × fontSize + 8`, known limitation in the module header.
  - Wire it into `MindMapView.tsx`: use the routed bracket path and label position for bracketed edges, keep the existing `edgePath()` curve and midpoint label for other edges, and widen the svg by the returned `width` so lanes and labels sit inside it.
  - Add the `graph-edge-label--side` class (`text-anchor: start`) in `src/omni.css` and set Mind Map relationship labels to 12 px.
  - Never change a saved or automatic node position.

- [x] 2.5 Write property-based tests for edge routing (Properties 2 to 6)
  - Result: Done. src/__tests__/edgeRouting.property.test.ts, 12 tests pass (P2-P9 including lane separation, label crossing, connection points, a grandchild-column case, and a Midnight before/after regression). Mutation check: 4 of 4 deliberate breakages in edgeRouting.ts are caught.
  - `(required)` [design "Properties 2-6"] Req 1.5, 3.1, 3.2. Verified by: Automated test.
  - deps: 2.4
  - New `src/__tests__/edgeRouting.property.test.ts` using `fast-check` (already in the repo; fall back to a seeded generator only if the import fails). At least 100 cases each over generated single-column sibling stacks with random cross-links and label lengths:
    - Property 2: no label box intersects any node box.
    - Property 3: no two label boxes intersect.
    - Property 4: each bracketed edge's label lies within the edge's vertical span and within 8 px right of its own vertical segment.
    - Property 5: no bracket segment passes through a node other than the edge's endpoints.
    - Property 6: `routeEdges` is deterministic and does not change any input node position or size.
  - Tag each: `Feature: kiroween-demo-readiness, Property N: <title>`.
  - Add an example test that the Mind Map relationship label font size constant is at least 11 (12).

- [x] 2.6 Repeat the 1.2 browser retest after the fix, plus a drag-and-reopen check
  - Result: Browser after fix: 4 names and 5 labels measured; no label overlaps a node or another label; labels 12 px; drag and reopen keeps manual position (see 1.4).
  - Req 1.4, 3.1-3.3, 2 and 3 position preservation. Verified by: Browser at 1280x720.
  - deps: 2.4, 2.5
  - On the Midnight Archive reference document, measure all four character names and all five relationship labels: no label overlaps a node or another label, no link crosses a name, labels are at least 11 px (12 expected), nothing clipped. Record before/after next to the 1.2 result.
  - Drag one Mind Map node (and one Flowchart node), save, reload, confirm the manually placed node keeps its position.

- [x] 2.7 Fix document-scoped proposal visibility in LegacyProposalDock and ExtractProposalPanel
  - [design "4. Document-scoped proposal visibility"] Req 4.1, 4.2. Verified by: Browser at 1280x720 (task 2.9).
  - Done: `documentId` filter added in both components; `ProposalCard` apply guard, `proposalStore`, `proposalActions` and `proposalFreshness` unchanged.

- [x] 2.8 Confirm the Property 7 and Property 8 tests exist and run
  - Result: Done. The earlier P3/P4 tests compared a copy of the predicate with itself; replaced by src/store/proposalVisibility.ts (used by both panels) and a rewritten proposalDocumentScope.property.test.ts (3 tests, Property 7). Mutation (removing the document check) fails all 3. Property 8 (wrong-document Apply refused) is covered on the real ProposalCardView by proposalCard.test.ts.
  - `(required)` [design "Property 7", "Property 8"] Req 1.5, 4.1-4.4. Verified by: Automated test / Command.
  - Locate the existing tests (formerly P3 and P4, `src/__tests__/proposalDocumentScope.property.test.ts` or equivalent), confirm tags read `Property 7: Proposal visibility is exactly determined by the open document id` and `Property 8: No proposal has a cross-document effect`, update tags if they still say P3/P4, and run them with `vitest run` on those files.

- [x] 2.9 Repeat the 1.3 browser retest after the fix
  - Req 1.4, 4.1-4.3. Verified by: Browser at 1280x720.
  - Result: A's card hidden in all four of B's views; returns in A with Apply and Discard enabled; apply guard untouched.

- [x] 2.10 Full regression run after all Phase 2 fixes
  - Result: Targeted regression set 29 files, 292 passed, 2 todo.
  - Req 1.5, 16.1-16.2. Verified by: Command.
  - deps: 2.2, 2.5, 2.8
  - `vitest run`, `npm run build`, `npm run lint`, server build. Confirm no unrelated test newly fails, and that the removed `edgeLabelPlacement` test is gone with no dangling import.

### Phase 3: Midnight Archive demo run setup (Requirement 5)

Gate: fresh sandbox documents hold the exact script, the Sandbox_Server runs on an isolated root and port, and credential status is confirmed before any Gemini call.

- [x] 3.1 Confirm the Midnight_Archive_Script source file and scene count
  - Req 5.1, 5.2. Verified by: Document review.
  - Result: source SHA-256 prefixes unchanged, FAF668153DC76361 (script) and 7F3121D56437DB6C (manual reference); 6 scenes, 15 blocks.

- [x] 3.2 Copy the script into fresh sandbox roots without editing the source
  - Req 5.3, 5.11. Verified by: Document review / Command (hash comparison).
  - Result: copied verbatim into fresh roots `.sandbox/kiroween-baseline` and `.sandbox/kiroween-fixed`; source hashes FAF668153DC76361 and 7F3121D56437DB6C unchanged afterwards.

- [x] 3.3 Start the Sandbox_Server and frontend on an isolated root and port, verify health
  - Result: Sandbox servers on isolated roots/ports (baseline 3201/5201, fixed 3101/5174); health reported sandbox true.
  - [design "Live Gemini run, step 3"] Req 5.5. Verified by: Command.
  - deps: 3.2
  - `node scripts/sandbox.mjs server --root <fresh-root> --port <not 3001>` and `node scripts/sandbox.mjs web --port <port>`. Confirm `GET /api/health` reports `sandbox: true` and the expected port. Use the `kiroween-fixed` root for post-fix checks.

- [x] 3.4 Confirm credential status before any live call; record Not verified if absent
  - Result: No GEMINI_API_KEY in process, user or machine environment and no .env file; live calls not attempted; 0 calls.
  - [design "Live Gemini run, step 4"] Req 5.6, 5.9, 18.3. Verified by: Command / Document review.
  - deps: 3.3
  - Check that `GEMINI_API_KEY` is set in the server environment without reading any `.env` file. `GET /api/ai/status` is not a valid gate, because it reports `available:true` without a key. On this machine no key exists: make 0 Gemini calls and record tasks 4.1, 4.2, 4.3, 4.8 (and the Gemini-dependent parts of 4.4 to 4.10) as `Not verified`, reason "no credential".

### Phase 4: Midnight Archive demo run execution (Requirements 6 to 10)

Gate: with a key, Grid, Flowchart and Mind Map Proposals are generated, reviewed and applied or discarded, originals are preserved, and the sync scenario is verified. Without a key (this machine), the Gemini tasks are recorded `Not verified` with 0 calls and 4.12 supplies the manual-reference layout evidence.

- [ ] 4.1 Generate and review the Grid extraction Proposal
  - Result: Not verified - no Gemini key configured; 0 calls
  - Req 5.7, 5.10, 6.1-6.4. Verified by: Browser at 1280x720 (Live Gemini). Not verified without a key.
  - deps: 3.4
  - One live call. Check six scene rows with correct time/location/characters/events/next-scene, Scene 5 and 6 as separate endings. Record mismatches verbatim as Failed; never hand-correct a Proposal before applying.

- [ ] 4.2 Generate and review the Flowchart extraction Proposal
  - Result: Not verified - no Gemini key configured; 0 calls
  - Req 5.7, 5.10, 7.1-7.4. Verified by: Browser at 1280x720 (Live Gemini). Not verified without a key.
  - deps: 3.4
  - One live call. Check Scene 1→2→3→4, decision "Pull the switch?", Yes→Scene 5, No→Scene 6, both terminal, and that both endings are reachable on the real graph (cross-check 2.3).

- [ ] 4.3 Generate and review the Mind Map extraction Proposal
  - Result: Not verified - no Gemini key configured; 0 calls
  - Req 5.7, 5.10, 8.1-8.3. Verified by: Browser at 1280x720 (Live Gemini). Not verified without a key.
  - deps: 3.4
  - One live call. Check root "Characters" with Maya Chen, Nora Chen, Leo Tan, Dr. Vale, and labels "older sister of", "close friends", "former lecturer of", "imprisons", "discovers his crimes" on the right pairs; cross-check readability against 2.6.

- [x] 4.4 Verify original script blocks are byte-identical after all Proposals are applied
  - Result: Script copies stayed byte-identical to the source (SHA-256 prefix FAF668153DC76361) through all browser checks; no Gemini proposal was applied.
  - Req 9.1, 9.4. Verified by: Automated test / Command (hash comparison). Not verified without a key.
  - deps: 4.1, 4.2, 4.3
  - Hash-compare every original Text block before and after. Cite NR1 of multi-view-ai-sync-formatting if any changed.

- [ ] 4.5 Verify views persist across save, page reload and backend restart
  - Result: Not verified - no Gemini key configured; 0 calls
  - Req 9.2, 9.3. Verified by: Browser at 1280x720. Not verified without a key.
  - deps: 4.4
  - Save, reload, then restart the Sandbox_Server on the same `--root` and reopen.

- [ ] 4.6 Manually edit a Grid row other than Scene 4
  - Result: Not verified - no Gemini key configured; 0 calls
  - Req 10.1. Verified by: Browser at 1280x720. Not verified without a key (needs a generated Grid).
  - deps: 4.1
  - Edit Scene 2's "events" cell; confirm `linkStatus` reports `edited` for that row only.

- [ ] 4.7 Edit Scene 4's time in the Text view from "11:58 p.m." to "11:57 p.m."
  - Result: Not verified - no Gemini key configured; 0 calls. The browser check showed the rule-based Mind Map is built from headings, so a paragraph time change does not mark it; the Grid Scene 4 'source changed' check needs a Gemini-generated Grid.
  - Req 10.2. Verified by: Browser at 1280x720. Not verified without a key.
  - deps: 4.6
  - Confirm the Scene 4 row shows "source changed" and no Grid value changed yet (NR4.4/NR4.12).

- [ ] 4.8 Request and review an update Proposal for the Scene 4 Grid row
  - Result: Not verified - no Gemini key configured; 0 calls
  - Req 10.3. Verified by: Browser at 1280x720 (Live Gemini). Not verified without a key.
  - deps: 4.7
  - Confirm the before/after "11:58 p.m." → "11:57 p.m." is shown before anything changes.

- [ ] 4.9 Apply the update; confirm Scene 4 updates and the Scene 2 manual edit is unchanged
  - Result: Not verified - no Gemini key configured; 0 calls
  - Req 10.4, 10.5. Verified by: Browser at 1280x720. Not verified without a key.
  - deps: 4.8

- [ ] 4.10 Confirm exactly one undo entry, and that undo restores "11:58 p.m." without touching the Scene 2 edit
  - Result: Not verified - no Gemini key configured; 0 calls
  - Req 10.6, 10.7. Verified by: Browser at 1280x720. Not verified without a key.
  - deps: 4.9
  - Existing automated coverage (`freshness.test.ts`, `syncPlan.test.ts`, `updateProposals.test.ts`) is cited in the report, not duplicated.

- [ ] 4.11 Record the cumulative Gemini call count and stop-rule status
  - Result: Not verified - no Gemini key configured; 0 calls, 0 tokens
  - Req 5.7, 18.10. Verified by: Document review.
  - deps: 4.1, 4.2, 4.3, 4.8
  - On this machine the count is 0. With a key, planned 4 calls, hard ceiling 8. No call content, model name or credential value goes in any report.

- [x] 4.12 Run the manual-reference layout checks of Requirements 6 to 8
  - Result: Manual reference in browser: Grid shows 6 rows matching the script (times, locations, characters, next scenes; Scenes 5 and 6 separate endings A and B); Flowchart 1->2->3->4, decision "Pull the switch?", Yes->5, No->6, both End; Mind Map Characters root with the 4 characters and the 5 labels. Note: "discovers his crimes" is on Leo -> Dr. Vale in the reference; the script's Characters paragraph says Nora discovered his secret, while Scenes 3-4 say Leo reads his journal - flagged for the team.
  - Req 6, 7, 8 (layout and content as displayed), 2, 3. Verified by: Browser at 1280x720 (Evidence: Manual reference in browser).
  - deps: 2.3, 2.6, 3.3
  - Open "The Midnight Archive (manual browser reference)" in the `kiroween-fixed` sandbox. Check the Grid rows, the Flowchart sequence/decision/branch labels/endings, and the Mind Map root, descendants and relationship labels as displayed. Record each as Evidence "Manual reference in browser". These rows are never recorded as a pass for Gemini generation (Requirement 18.4); list them separately.

### Phase 5: Report assembly (Requirement 18)

Gate: the Demo_Report exists with the required table, retest records, and the sub-three-minute demo sequence.

- [x] 5.1 Assemble the Outcome/Evidence table for every check in Requirements 2 to 10
  - Result: demo-report.md
  - Req 18.1-18.7. Verified by: Document review.
  - deps: 1.4, 2.3, 2.6, 4.5, 4.10, 4.12
  - Columns Check | Outcome | Evidence | Notes. One row per Evidence item. Gemini-generation checks use only "Live Gemini in browser" for Passed; without a key they are `Not verified`.

- [x] 5.2 List every Not verified check with its reason
  - Result: demo-report.md
  - Req 18.3, 18.6. Verified by: Document review.
  - deps: 3.4, 4.11
  - Reason "no credential", Gemini calls 0.

- [x] 5.3 State what still blocks a judge from repeating the demo, or that nothing does
  - Result: demo-report.md
  - Req 18.8. Verified by: Document review.
  - deps: 5.1, 6.1, 6.3

- [x] 5.4 Write the sub-three-minute suggested demo sequence, one line per step
  - Result: demo-report.md
  - Req 18.9. Verified by: Document review.
  - deps: 5.1

- [x] 5.5 Include the Gemini call and token counts, with no credential
  - Result: demo-report.md
  - Req 18.10. Verified by: Document review.
  - deps: 4.11

### Phase 6: Judge handoff (Requirements 11 to 15)

- [x] 6.1 Run the clean-setup backend start test from a fresh clone
  - Result: Fresh local clone of 9a19751: root npm ci passes; server npm ci fails (better-sqlite3 node-gyp, no Visual Studio build tools); npm ci --ignore-scripts passes (151 packages); npm run sandbox:seed and npm run sandbox:server start and answer /api/health with sandbox true; frontend reachable.
  - [design "Judge handoff checks"] Req 11.2, 11.6. Verified by: Command.
  - In a scratch clone with no `node_modules` and no `data` directory, run the documented install and start commands, then `GET /api/health` and confirm 200.
  - Known failure: server `npm ci` fails on Windows without Visual Studio C++ build tools, because `better-sqlite3` ships `binding.gyp` and npm runs an implicit `node-gyp rebuild`. `npm ci --ignore-scripts` succeeds (the package loads its bundled `prebuilds/win32-x64.node`) and is the documented workaround. Record both outcomes. Do not add an `.npmrc` or change the dependency; list that as a team decision.

- [x] 6.2 Check AI-without-key behaviour in the browser
  - Result: Browser with no key: app starts, editing works, "Improve with AI" and chat show "The AI service is not configured." with Retry; /api/ai/status still says available (documented).
  - Req 11.5. Verified by: Browser at 1280x720 and Command.
  - deps: 6.1
  - Start the server with no `GEMINI_API_KEY`. Confirm it starts (log prints "AI: not configured"), `GET /api/ai/status` reports `available:true` (availability does not mean a key is configured), and in the browser: an AI request shows a clear message, while editing, saving and rule-based Extract still work. Record what the user sees. Do not change the status route.

- [x] 6.3 Replace README.md with OMNI-specific content
  - Result: README.md replaced (setup, sandbox mode, key setup, Free Tier privacy facts, demo steps, checks, known gaps).
  - Req 12.1-12.6, 11.2. Verified by: Document review.
  - deps: 6.1, 6.2
  - Cover: what OMNI is and the writer workflow; prerequisites, install, start, sandbox mode; the demo steps of Requirements 6 to 10 in order; Apply/Discard for AI proposals; no credentials or personal data; the AI privacy sentence from NR15.9 of multi-view-ai-sync-formatting (cited, not redefined).
  - Must document `npm ci --ignore-scripts` for `server/` on Windows without Visual Studio build tools, and that "AI available" in status does not mean a key is configured.

- [x] 6.4 Confirm license file absence and list it as a team item
  - Result: No LICENSE file; anonymous request to the GitHub repository returns 404 (private or unreachable); both flagged for the team; nothing changed.
  - Req 13.1-13.4. Verified by: Command / Document review.
  - deps: 6.3
  - `git ls-files` shows no `LICENSE*`. Record as a team decision, plus any other unconfirmable submission requirement. Add no license and change no visibility.

- [x] 6.5 Check for a hosted preview from a fresh browser session, or record that none exists
  - Result: No hosted preview URL in the repository; none tested. Fresh-session browser check run against the clean clone instead: landing page, document list and all four views reachable.
  - Req 14.1-14.4. Verified by: Browser at 1280x720 / Document review.
  - deps: 6.4
  - None is known in-repo. Deploy nothing.

- [x] 6.6 Cite one concrete Kiro catch, or state that none can be confirmed
  - Result: Two confirmed examples: Cycle D flat Mind Map catch (cycle-d-final-report.md, run 20261127-055922-c39d1, fix run 20261127-061240-b501c, mindmapHeadingPrompt.test.ts); and this spec's Requirement 1 browser retest catching the Flowchart clipping that a code-only pass had recorded as not reproduced.
  - Req 15.1-15.4. Verified by: Document review.
  - deps: 6.5
  - Candidate: `.kiro/specs/multi-view-ai-sync-formatting/cycle-d-final-report.md` ("Known limits" item 1 and the "T11.3 mind map fix" row, run id `20261127-055922-c39d1`) and `src/__tests__/mindmapHeadingPrompt.test.ts`. Re-confirm before citing; otherwise say so. Do not modify the cited spec folder.

### Phase 7: Build, lint, regression and final checks (Requirements 16, 17)

- [x] 7.1 Run build, lint, server type check and the full test suite
  - Result: lint 0, build 0, server tsc 0; full suite 198 files: 195 passed, 3 failed to load (sandboxFixtures, sandboxLauncher, verifyOriginals: SyntaxError, identical on the 9a19751 baseline); tests 2622 passed, 4 todo, 0 failed. storageSnapshots P20 timed out in one earlier run (also on baseline) and passed in the final run.
  - Req 16.1-16.3. Verified by: Command.
  - deps: 2.10, 6.3
  - `npm run build`, `npm run lint`, the server type check/build, `vitest run`. Record exit status and pass/failed/todo counts verbatim.

- [x] 7.2 Confirm the regression set names the required tests
  - Result: Regression set includes Flowchart layout, Mind Map routing, proposal-per-document, freshness, sync and update tests.
  - Req 16.2. Verified by: Document review.
  - deps: 7.1
  - Flowchart layout, Mind Map routing, proposal-per-document, freshness/sync, and every test added in Phase 2, listed by file name.

- [x] 7.3 Run the bundle secret check against the production build
  - Result: check:bundle passed (key value comparison skipped: no key).
  - Req 16.5. Verified by: Command.
  - deps: 7.2
  - `node scripts/checkBundleSecrets.mjs`.

- [x] 7.4 List any failure from 7.1 to 7.3 and record that check as Failed
  - Result: Failed check recorded in demo-report.md: 3 test suites (sandboxFixtures, sandboxLauncher, verifyOriginals) fail to load with SyntaxError on both this working tree and the 9a19751 baseline, so they are pre-existing and not caused by this work; likely cause (not confirmed) is the '#!' first line of the imported scripts/*.mjs files. Recorded as Failed, not as Passed.
  - Req 16.4. Verified by: Document review.
  - deps: 7.3

- [x] 7.5 Confirm no commit, push, deploy or visibility change; list changed files
  - Result: No commit, push, deploy or visibility change; changes are an uncommitted working-tree diff.
  - Req 17.1-17.3. Verified by: Command.
  - deps: 7.4
  - `git status --short`.

### Phase 8: Final report (Requirement 18)

- [x] 8.1 Assemble the complete Demo_Report
  - Result: demo-report.md
  - Req 18.1-18.10. Verified by: Document review.
  - deps: 5.1, 5.2, 5.3, 5.4, 5.5, 6.6, 7.5
  - Include retest records (Phases 1 and 2, with the failed `edgeLabelPlacement` attempt noted), the Outcome/Evidence table, judge-handoff findings, build/lint/test results, the file-change list, the demo sequence, and Gemini call/token counts.

### Phase 9: Requirements 19 to 22 (per-document proposals, AI Grid row links, live retest)

Gate: browser retests (9.1, 9.2) come before any fix. Each fix has automated tests, and the browser retests are repeated after the fixes. Evidence kinds stay separate: live Gemini, Mock (injected chat response), and Manual reference in browser (simulated Gemini output). Mock and simulated evidence never count as a pass for Gemini generation (Requirement 18.4).

- [x] 9.1 Retest R19 in the browser before any fix
  - Result: reproduced. Extract with a result in B (Mind Map) removed A's pending Mind Map Extract proposal; empty Extract in an empty document C's Mind Map removed it; empty Extract in B's Grid (other view) did not.
  - [design "4. Extract proposals are not isolated per document"] Req 1.1-1.2, 19.1, 19.3, 19.6. Verified by: Browser at 1280x720.

- [x] 9.2 Retest R20 in the browser before any fix, with a chat proposal injected through a mocked chat response
  - Result: reproduced (Mock in browser). A's chat proposal showed in B with Apply disabled and Discard enabled.
  - [design "5. Chat proposals are not isolated per document"] Req 1.1-1.2, 20.1, 20.2, 20.3. Verified by: Browser at 1280x720 (Evidence: Mock).
  - On the baseline Sandbox_Server, mock the chat response so a chat proposal for document A is created without a Gemini call. Switch to document B and record whether A's card is shown in B's chat and whether Discard is enabled (expected from the code trace: shown, Apply disabled, Discard enabled). Record steps and observed result as Mock evidence. Make no Gemini call.

- [x] 9.3 Scope Extract proposals to their document
  - Result: done. add() replaces only same-document proposals; empty Extract discards only that view in that document; regenerate of Extract and update proposals refused while another document is open.
  - [design "5. Extract isolation per document"] Req 19.1, 19.2, 19.3, 19.4, 19.5. Verified by: Automated test (task 9.5) and Browser at 1280x720 (task 9.10).
  - deps: 9.1
  - `src/store/proposalStore.ts`: `add` replaces only pending and stale proposals whose `documentId` equals the new proposal's `documentId`. Same-document behaviour stays as before.
  - `src/store/extractActions.ts` (`runExtraction`): the empty-result discard filters by source extractor, `targetView` and the starting document's id.
  - `src/store/updateActions.ts`: `regenerateExtraction` and `regenerateUpdate` return early, changing no proposal, when the open document is not the proposal's document.

- [x] 9.4 Isolate chat proposals per document
  - Result: done. ChatPanel hides the card and controls outside its document (one-line note); chat apply, discard and new regenerateProposal guarded; proposalActions.discardProposal guarded; new requests discard only same-document chat proposals; answers bound to the request document, mismatched documentId refused; new-document proposals visible everywhere.
  - [design "6. Chat isolation per document", "8. Visibility helper"] Req 20.1, 20.2, 20.3, 20.4, 20.5, 20.6, 20.7, 20.8. Verified by: Automated test (task 9.5) and Browser at 1280x720 (task 9.10).
  - deps: 9.2
  - `src/components/chat/ChatPanel.tsx`: for a document-bound proposal of another document, render a one-line note with no `ProposalCard`, Apply, Discard or Regenerate. Do not change the proposal's status.
  - `src/store/chatStore.ts`: add the document guard to `applyProposal` and `discardProposal` (return false, change nothing), add `regenerateProposal(proposalId)` with the same guard that calls `retry(requestMessageId)`, make `startRequest` discard only pending assistant proposals of the request's document, and bind `receiveResponse` to `request.baseDocument.id`. A response whose `documentId` differs is refused with a chat error message, no proposal and no document change. Chat messages are never removed.
  - `src/store/proposalActions.ts`: `discardProposal` applies the same guard and returns false for another document's document-bound proposal.
  - `src/store/proposalVisibility.ts`: a `"new-document"` proposal is visible whatever its `documentId`. `LegacyProposalDock`, `ExtractProposalPanel` and `ChatPanel` all use this helper.

- [x]* 9.5 Write property and example tests for 9.3 and 9.4 (Properties 9 to 12)
  - Result: proposalIsolation.test.ts, 13 tests pass; 9 of 10 mutations caught (the survivor is equivalent).
  - `(required)` [design "Properties 9-12", "Tests for Requirements 19 to 22"] Req 1.5, 19.1-19.6, 20.1-20.8. Verified by: Automated test.
  - deps: 9.3, 9.4
  - Property tests (`fast-check`, at least 100 cases, tagged `Feature: kiroween-demo-readiness, Property N: <title>`): Property 9 (chat card visibility follows the document), Property 10 (a new proposal never changes proposals of another document), Property 11 (an empty extraction discards only its own document and view), Property 12 (chat actions on another document's proposal change nothing).
  - Example tests: two pending proposals in different documents (19.1, 19.6); empty Extract in the second document, same view and other view (19.3); document switch during an in-flight chat request binds to the starting document (19.4, 20.5); regenerate refused for another document (19.5); wrong-document chat apply, discard and regenerate refused with history kept (20.3, 20.7); mismatched response `documentId` refused (20.6); `"new-document"` proposals visible and usable everywhere (20.8).
  - Confirm each new test fails on the base code and passes after 9.3 and 9.4.

- [x] 9.6 Add the optional `origin.rowSources` field and fix the block-ref status comparison
  - Result: done. origin.rowSources added; block-ref status fixed (a Gemini table citing whole blocks read "source changed" right after generation).
  - [design "Data Models: One new optional field", "7. Block-ref fix"] Req 21.11, 21.12. Verified by: Automated test (written to fail before the fix, passing after) and Command (type check).
  - `shared/document/schema.ts`: add optional `origin.rowSources` (`Record<RowKey, {blockId, text, generatedHash}>`), tables only, `method: "ai"` only. Existing saved documents stay valid.
  - `src/core/views/linkStatus.ts` (`refState`) and `src/core/views/originActions.ts`: treat a block ref as `ok` when `ref.text === ref.aligned` and either `contentHash(source.content) === ref.aligned` or `sourceText(source) === ref.aligned`. Hash-style rule refs keep working.
  - Test: an AI block ref reads `ok` right after generation and `source changed` after a source edit, and the same test fails on the base code.

- [x] 9.7 Create `aiRowLinks.ts` and link AI tables when they are added
  - Result: done. aiRowLinks.ts (linking, statuses), derivedTableInfo extension, linking on chat arrival.
  - [design "7. Row links for AI-built Grid tables"] Req 21.1, 21.2, 21.3, 21.4, 21.7. Verified by: Automated test (task 9.9).
  - deps: 9.6
  - New pure module `src/core/views/aiRowLinks.ts` with `linkAiTableRows(block, doc)` (all-or-nothing, never edits cells, sets `rowKeys`, `origin.rowSources`, and recomputes `origin.generatedHash`) and `aiRowStatuses(block, doc)` (`missing`, `source-changed`, `edited`, combined as `linkStatus.combine` does).
  - Extend `derivedTableInfo` for AI tables whose `rowKeys` line up with `rowSources`; fall back to table-level behaviour otherwise.
  - `src/store/chatStore.ts` (`receiveResponse`): run `linkAiTableRows` for non-update responses that add an AI table, so the reviewed Change_Set already carries the links.

- [x] 9.8 Add `planAiRow`, row-aware routing and touches, and the AI row fallback
  - Result: done. planAiRow (local, no AI) and the AI fallback that keeps only the target row; row-aware edit check.
  - [design "7. planAiRow, AI fallback, Manual-edit protection"] Req 21.4, 21.5, 21.6, 21.7, 21.8, 21.9, 21.10. Verified by: Automated test (task 9.9).
  - deps: 9.7
  - `src/core/views/sync.ts`: add `planAiRow`; `planBlock` routes to it for AI tables with `rowSources` and a `rowKey`. Local text replacement in the target row only, otherwise `needs-ai`. Update `rowSources[key]`, the table `generatedHash` and table-level block refs as designed.
  - `src/store/updateActions.ts` and `src/components/shared/nodeInspectorModel.ts`: route "Update row" for linked AI tables to `planAiRow`, and to `chatStore.requestUpdate([tableId], {rowKey})` on `needs-ai`. `blockInfo` adds no whole-table "edited" for plans on linked AI tables.
  - `src/core/document/proposal.ts` (`collectViewContentTouches`): row-aware for tables with `rowSources`, so only a changed edited row, or a column change, counts as touching edited content. Rule tables keep current behaviour.
  - `src/store/chatStore.ts`: keep `updateRowKey` on the pending request; add `restrictTableUpdateToRow(baseBlock, answerContent, rowKey)` and apply it in `receiveResponse`. Refusal shows a chat message and creates no proposal.

- [x]* 9.9 Write tests for the AI Grid row links (Properties 13 to 16 and example flows)
  - Result: aiRowLinks.test.ts, 18 tests pass; 9 of 10 mutations caught (the survivor is redundant).
  - `(required)` [design "Properties 13-16", "Tests for Requirements 19 to 22"] Req 1.5, 21.1-21.12. Verified by: Automated test.
  - deps: 9.8
  - Property tests (`fast-check`, at least 100 cases, tagged): Property 13 (row linking is all or nothing and never edits cells), Property 14 (a local row update changes only the target row), Property 15 (an AI row answer keeps every other row), Property 16 (row links follow their keys after reordering).
  - Example test, AI-origin Midnight Archive Grid: Scene 2 edited by hand, Scene 4 source changes 11:58 to 11:57. Only Scene 4 is flagged, the update changes only Scene 4, no false confirmation is requested, and the Scene 2 edit is kept (21.5, 21.7, 21.9). A variant where the target row itself was edited requires confirmation (21.8).
  - Example tests: the AI fallback keeps all other rows byte-identical (21.6, 21.7); AI refusal and an answer without the target row change nothing (21.10); older AI tables without links and rule tables keep their current behaviour (21.11, 21.12).

- [x] 9.10 Repeat the R19 and R20 browser retests after the fixes
  - Result: browser after fixes: A's Extract survives Extract with a result in B and an empty Extract in the same view of an empty document; A's chat card hidden in B, back and applied in A; B's Extract stayed pending.
  - Req 1.4, 19.1-19.6, 20.1-20.3. Verified by: Browser at 1280x720 (R19 live app, R20 Evidence: Mock).
  - deps: 9.3, 9.4
  - Repeat the exact steps of 9.1 and 9.2 and record a before/after table. Confirm A's proposal is untouched by Extract in B and by an empty Extract in C, the chat card of A is hidden with a note in B, and on return to A the proposals are actionable (Apply and Discard enabled, status unchanged).

- [x] 9.11 Browser check of the Grid row flow on a simulated Gemini-origin table
  - Result: Simulated Gemini in browser: 6 rows linked; only Scene 4 flagged and still 11:58 p.m. until Apply; after Apply 11:57 p.m., Scene 2 edit and other rows unchanged, no confirmation asked; only that time changed in Text; identical after reload and reopen; links intact after backend restart. Reorder covered by property test (no reorder control in the UI).
  - Req 21.1-21.9, 22.6, 22.7, 22.9. Verified by: Browser at 1280x720 (Evidence: Manual reference in browser, simulated Gemini output).
  - deps: 9.8
  - Seed a fresh copy of the script (source file untouched) with a Grid table built in the server's AI origin shape. Edit Scene 2 by hand, change Scene 4 from 11:58 to 11:57 in the Text view, and confirm only Scene 4 reads "source changed". Run "Update row", confirm Scene 4 changes, Scene 2 keeps its edit, and no second confirmation appears. Then save, reload and reopen, and reorder two rows and confirm statuses follow the rows. Record as simulated, never as live.

- [x] 9.12 Live Gemini retest of Requirement 22
  - Result: Run on 2026-12-01 with the Free Tier key; 11 Gemini calls (9 through the gateway: 108,543 tokens; 2 diagnostic calls outside it), above the ceiling of 8 in task 3.4. Passed: original Text intact, six accurate Grid rows from an explicit six-scene request, 6 row links, both Flowchart endings reachable, four characters readable, Scene 4 row update keeps the Scene 2 edit after reload, reopen and backend restart. Failed: Grid from "Improve with AI" (no valid table, then a character table), Flowchart branch labels not Yes/No, Mind Map has no character relationship labels. Two-document checks not repeated live. See demo-report.md section 11.
  - Req 22.1-22.11, 18.3, 5.9. Verified by: Browser at 1280x720 (Live Gemini) if a key exists; otherwise Document review.
  - deps: 9.8
  - Check `GEMINI_API_KEY` in the server environment without reading any `.env` file. If no key exists, make 0 calls and record every live step of Requirement 22 as Blocked with the reason "no credential" and Evidence "Live Gemini in browser" shown as not run. If a key exists, stay inside the call budget and stop rules of task 3.4, and record real outcomes. The local checks of 9.10 and 9.11 are not substitutes.

- [x] 9.13 Full regression after Phase 9
  - Result: lint 0, frontend build 0, server build 0, server type check 0, bundle check passed; full suite 200 files, 197 passed, 3 fail to load (pre-existing, same as baseline); 2653 tests passed, 4 todo, 0 failed.
  - Req 16.1-16.5, 1.5. Verified by: Command.
  - deps: 9.5, 9.9, 9.10, 9.11, 9.12
  - Run the targeted tests for Phase 9 files, then the full `vitest run`, `npm run lint`, `npm run build`, the server type check and build, and `node scripts/checkBundleSecrets.mjs`. Record exit status and pass/failed/todo counts verbatim. List any failure as Failed, and note whether it also fails on the `9a19751` baseline (the three suites from 7.4 are known pre-existing failures).

- [x] 9.14 Update README.md and demo-report.md with the Phase 9 results
  - Result: README and demo-report.md section 9 updated.
  - Req 12.1-12.6, 18.1-18.10, 19-22. Verified by: Document review.
  - deps: 9.13, 8.1
  - Add the observed results of 9.1 to 9.13 to `demo-report.md` as rows in the Outcome/Evidence table, with live, Mock and Manual-reference-with-simulated-output evidence in separate rows. Record Requirement 22 live steps as Blocked if 9.12 had no key, with the Gemini call count. Update the README only where behaviour changed (per-document proposals, Grid row updates). Do not add a credential value or claim a live pass that did not run.

### Phase 10: Follow-up fixes

- [x] 10.1 Select the Gemini fallback row by row key; refuse missing, duplicated or misaligned keys
  - Result: done in src/core/views/aiRowLinks.ts plus a prompt rule in server/src/services/assistantPrompt.ts; aiRowLinks.test.ts has 26 tests, including a reversed answer, any row order, no keys, missing key, dropped row, duplicated key, misaligned keys, and two chat-path tests.
  - Req 21.6, 21.10. Verified by: Automated test.

- [x] 10.2 Same-document replacement by request kind
  - Result: done in src/store/proposalStore.ts (replacementGroup); proposalIsolation.test.ts has 17 tests: pending chat and update proposals survive a new Extract, another document's Extract survives, a new Extract of another view still replaces the earlier Extract, a chat answer leaves the Extract alone.
  - Req 19.1, 19.2, 20.4. Verified by: Automated test.

- [x] 10.3 Regression and mutation check
  - Result: 6 of 6 mutations caught; lint, frontend build, server build, server type check and bundle check pass; full suite 200 files, 197 passed, 3 fail to load (pre-existing); 2665 tests passed, 4 todo, 0 failed.
  - Req 16.1-16.5. Verified by: Command.

- [x] 10.4 Live Midnight Archive demo
  - Result: done as task 9.12; see its result.
  - Req 22. Verified by: Browser at 1280x720, Live Gemini.

- [x] 10.5 Update demo-report.md
  - Result: demo-report.md sections 10 and 11.
  - Req 18. Verified by: Document review.

- [x] 10.6 Make live Gemini output meet Requirements 6 to 8 (team decision first)
  - Result: Prompt and validator changes done with tests. Live retest (5 Gemini calls, see `demo-report.md` section 12): Flowchart now passes (decision "Pull the switch?", Yes and No branches, both endings terminal and reachable at 1280x720; applied). Grid is now a valid one-table, six-row answer with row links, but Scene 3 lacks the journal and Scene 4 lacks the next scene (not applied). Mind Map still has no character relationships and drops Nora Chen (not applied). Task stays open for the Grid summary content and the Mind Map relationships. Local fixes made after that retest (0 Gemini calls, ledger still 14; `demo-report.md` section 13, not yet verified live): scene-script Grid prompt and checks (columns Main Event and Next Scene or Ending required, whole-scene data in the prompt), cast-mode Mind Map prompt and checks (every listed character, labelled links, no scenes as branches), new `src/__tests__/sceneScriptCast.test.ts` (17 tests, 11 of 11 mutations caught). Second live retest of Grid and Mind Map (2 of the approved 4 calls, ledger 14 to 16, no retries; `demo-report.md` section 14) on a fresh copy `[Retest2]`: Grid passed review (six rows, Main Event and Next Scene or Ending, Scene 3 has Vale's journal, Scene 4 leads to Scenes 5 and 6, Endings A and B terminal, 6 sources) and was applied; Mind Map passed review (all four characters including Nora Chen, four labelled links in the right direction) and was applied. Scene 4 changed to 11:57 p.m. through Update row with no Gemini call; the manual Scene 2 edit survived reload and reopen.
  - Grid: tell the model to cite only scene paragraphs and never add headings to a view answer, or raise the 8-source limit for tables. Mind Map: ask for labelled character relationships. Flowchart: ask for Yes/No labels on a yes-or-no decision.
  - Req 6.1-6.3, 7.2-7.3, 8.2. Verified by: Live Gemini in browser.

## Notes

- All three reported browser issues reproduced, and all three fixes are done and verified in the browser at 1280x720, with automated tests added.
- The README replacement and the judge-handoff checks are done. Three test suites (sandboxFixtures, sandboxLauncher, verifyOriginals) fail to load with a SyntaxError, identically on the 9a19751 baseline. They are recorded as Failed in `demo-report.md`.
- The live Gemini run was done on 2026-12-01 (task 9.12) with 11 calls, above the planned ceiling of 8. Results and the Gemini output problems are in `demo-report.md` section 11; task 10.6 holds the proposed fixes.
- Remaining open items are listed in `demo-report.md`.
- `.kiro/specs/multi-view-ai-sync-formatting` and `.kiro/specs/omni-ai-assistant` are read-only inputs; no task edits them.
- Nothing in this plan commits, pushes, deploys, or changes repository visibility.
- Phase 9 sub-tasks 9.5 and 9.9 are the test tasks for Requirements 19 to 21. They are marked with `*` per the workflow's optional-test convention but carry `(required)` because Requirement 1.5 asks for a test per fix.
