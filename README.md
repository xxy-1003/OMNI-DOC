# OMNI

OMNI keeps one document and shows it in four editable views: **Text**, **Grid**, **Mind Map** and **Flowchart**. Every view edits the same underlying blocks and relationships, so a change in one view is reflected in the others.

The workflow OMNI is built for: a writer pastes a branching script into Text, turns it into a scene table (Grid), a story flow (Flowchart) and a cast map (Mind Map), and keeps editing. When the source text changes later, OMNI marks the affected rows or nodes as "source changed" and proposes an update. Rows and nodes the writer edited by hand are never overwritten without a second confirmation.

AI help comes from Google Gemini. AI never changes a document directly: every AI result arrives as a **proposal** that you review and then **Apply** or **Discard**.

## Requirements

- Node.js 24 and npm 11 (checked with Node 24.21.0 and npm 11.19.0 on Windows).
- A Gemini API key is optional. Without one, editing, saving and the rule-based **Extract** buttons work; AI actions say "The AI service is not configured."

## Install

From the repository root:

```sh
npm ci
cd server
npm ci --ignore-scripts
cd ..
```

Why `--ignore-scripts` for the server: the `better-sqlite3` package ships ready-built binaries, but a plain `npm ci` also tries to compile it with `node-gyp`, which fails on Windows machines without the Visual Studio C++ build tools. Skipping install scripts uses the bundled binary instead. A plain `npm ci` works only where C++ build tools are installed.

## Run (sandbox mode, recommended for judges)

Sandbox mode keeps all data in `.sandbox/data` (ignored by git) on separate ports, so it never touches stored documents.

```sh
npm run sandbox:seed      # once: writes sample documents into .sandbox/data
npm run sandbox:server    # terminal 1: backend on http://localhost:3101
npm run sandbox:web       # terminal 2: frontend on http://localhost:5174
```

Open http://localhost:5174. The header shows a **SANDBOX :3101** badge. To check the backend, open http://localhost:3101/api/health; it answers with `"success": true` and `"sandbox": true`.

## Run against your own data

```sh
cd server
npm run dev               # backend on http://localhost:3001, documents in server/data/documents
```

In a second terminal, from the repository root:

```sh
npm run dev               # frontend on http://localhost:5173
```

## Gemini key (optional)

Create `server/.env` (git ignores it) with:

```sh
GEMINI_API_KEY=your-key-here
```

Restart the backend. Its start-up log says `AI: configured` or `AI: not configured`; it never prints the key. Do not put a key in any other file. Note that `/api/ai/status` reports only the AI budget and pause switch, so it can say `available` even when no key is set.

## Privacy

When you use an AI feature, the text of your document and your instructions are sent to Google's Gemini API. On Gemini's free tier, Google states that it may use prompts and responses to improve its products and that human reviewers may read them. Use only content you are allowed to share, and do not send personal or confidential documents. Check AI output before you rely on it.

## Demo: from script to three views

This needs a Gemini key. It uses the six-scene script "The Midnight Archive", which is not part of this repository (see "Known gaps").

1. Open the script document in **Text**. It has six scenes; Scene 4 ends with a choice, and Scenes 5 and 6 are the two endings.
2. Open **Grid** and ask in the chat: "Extract a table of the six scenes, one row per scene, with the columns Scene, Time, Location, Characters, Main event and Next scene." The proposal appears in the chat panel; review it, then **Apply**. Expect one row per scene with time, location, characters, main event and next scene. When every row clearly matches one scene, each row is linked to its scene. (In the live test, the plain **Improve with AI** button did not give a scene table.)
3. Open **Flowchart**, choose **Improve with AI**, review and **Apply**. Expect Scenes 1 to 3 in order, then the decision about the switch, with one branch to Scene 5 and one to Scene 6, each ending marked **End**. Scroll the chart to reach the endings. Gemini chooses the branch labels; in the live test they were "Pull the switch" and "Leave the switch untouched".
4. Open **Mind Map** and do the same. Expect Maya Chen, Nora Chen, Leo Tan and Dr. Vale under **Characters**. In the live test Gemini did not add labelled links between the characters.
5. Edit one Grid cell by hand in a row other than Scene 4.
6. In **Text**, change Scene 4's time from 11:58 p.m. to 11:57 p.m. The Scene 4 Grid row shows "source changed"; nothing in the Grid changes yet.
7. Choose **Update row** on the Scene 4 row, review the before and after, and **Apply**. Scene 4 now shows 11:57 p.m., your manual edit in the other row is unchanged, and the other rows stay the same. When the changed words appear in the row, OMNI updates it without AI; otherwise it asks Gemini and keeps only that row from the answer. You are asked to confirm only if you edited the Scene 4 row itself.

Proposals stay with their document. A pending Extract or chat proposal in one document is hidden while another document is open, and is there again, with Apply and Discard, when you return.

Without a key you can still see all three views on a manually built copy of the same story, and try the rule-based **Extract** buttons, which work on headings and lists.

## Checks

```sh
npm run build             # type check and production build
npm run lint
npm test                  # all frontend and server tests (Vitest)
npm run check:bundle      # the production bundle contains no secrets
cd server
npx tsc --noEmit          # server type check
```

Known test failures, also present before the current changes: `sandboxFixtures`, `sandboxLauncher` and `verifyOriginals` fail to load (they import scripts that start with a `#!` line), and one `storageSnapshots` property test can time out on slow disks.

## Project layout

- `src/` frontend (React, Vite). Views are in `src/components/` (`text`, `grid`, `mindmap`, `flowchart`).
- `server/` backend (Express, TypeScript). AI gateway in `server/src/gateway/`.
- `shared/` the document schema used by both.
- `scripts/` sandbox launcher and checks.
- `.kiro/specs/` the Kiro specs this project was built from.

## Known gaps

- The Midnight Archive demo documents are not in the repository.
- No hosted preview exists; run OMNI locally as above.
- Row links for a Gemini table were verified with live Gemini output. A table whose rows do not each match one distinct scene keeps table-level updates (no row links).
- Gemini's first answer often fails OMNI's checks; OMNI retries once, so a view usually takes two calls.

## License

OMNI is released under the MIT License. See [LICENSE](LICENSE) for the full text.

Copyright (c) 2026 Chimera. Third-party packages keep their own licenses.
