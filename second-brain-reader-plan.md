# Second-Brain Reader — App Plan (draft v0.6)

Status: **M0 spikes approved by the owner and in progress (section 11). M1 onward not yet approved.** Date: 2026-11-26.
Audience: the AI or developer who will build the app. This document is self-contained.
**[DECIDED]** = fixed by the product owner. **[PROPOSED]** = recommended default, may change. **[FOUND]** = read from the owner's Notion workspace on 2026-11-26.
Section 10 records the owner's answers to the former open questions. One item is still open: the tablet model (7.8). Do not start M1 until M0 is complete and the owner says to proceed.

---

## 1. Goal

A native Android tablet app that closes the loop between an existing Notion research hub and an Obsidian vault:

1. Notion says what to read next.
2. The app gets the PDF onto the tablet.
3. The user reads and highlights.
4. Highlights and notes are saved as Markdown in Obsidian.
5. An AI backend searches and extends those notes, and reports reading progress back to Notion.

Constraints: single user, no subscription services, running cost limited to pay-per-use API calls.

## 2. Existing Notion hub [FOUND]

Hub page: **BO × HPLC Automation — Research Hub**. A separate weekly agent fills it from Google Scholar alerts. The app must cooperate with that agent, not replace it.

| Database | Role |
|---|---|
| 📄 Papers | One row per paper, structured capture plus page body |
| 🧠 Concepts | Living syntheses, re-written by the weekly agent when a paper is linked |
| 👤 People | Authors, with paper counts |
| ⚙️ Runs | Log of each weekly job |

**Papers columns the app uses**

| Column | Type | App use |
|---|---|---|
| Name | title | Paper title |
| DOI | text | Identify the paper, open-access lookup |
| Link | url | Open publisher page in browser |
| Year, Venue | number, text | Note frontmatter |
| Authors | relation → People | Note frontmatter |
| Reading queue | checkbox | Read: defines the queue |
| Priority | select: High / Medium / Low | Read: orders the queue |
| Status | select: Unread / Reading / Read | Write: set on open and on finish |
| PDF | file | Write: attach the PDF that was read |
| Summary source | select: Full text / Abstract / Snippet only | Read: shows which papers still lack a PDF |
| Relevance | select: Core / Adjacent / Context | Read for sorting; write via approved proposal |
| Use in build | select: Reuse directly / Adapt / Benchmark against / Background only | Write via approved proposal |
| Key result | text | Write via approved proposal |
| Concepts | relation → Concepts | Read: become links in Obsidian |
| Build component, Setting, Decision engine, Method type | multi-select | Read: become frontmatter tags |

**Behaviour of the existing weekly agent that the app relies on**

- It reads PDFs attached to the **PDF** property at the start of each run and rewrites that paper's page at full-text depth.
- It cannot reach paywalled publishers. Attaching the PDF from the app fills that gap.
- It owns the page bodies of Papers and Concepts. The app must not edit Concept pages.

**The hub schema will change later.** See 7.6.

## 3. Decisions

| Topic | Decision | Status |
|---|---|---|
| Platform | Native Android app, Kotlin, tablet form factor | DECIDED |
| Notes storage | Markdown in a shared folder that Obsidian opens as a vault | DECIDED |
| Notion's role | Tracks the field and supplies the next paper to read | DECIDED |
| Obsidian's role | Holds what the user saves while reading | DECIDED |
| PDF acquisition | Manual download, or automated lookup; both supported | DECIDED |
| AI backend, v1 | Claude API with the user's own key | DECIDED |
| AI backend, later | Local model behind the same interface | DECIDED (direction) |
| Highlights, v1 | Text selection only, typed notes, no stylus ink | DECIDED |
| Notion writes | The AI decides what to update | DECIDED |
| Highlights in Notion | None. Highlights are stored in Obsidian only | DECIDED |
| Queue order | Reading queue ticked, sorted by Priority, then Relevance, then date added | DECIDED |
| Vault | New dedicated vault: `papers/`, `papers/pdf/`, `concepts/`, `_log/` | DECIDED |
| PDF location | Inside the vault under `papers/pdf/` | DECIDED |
| Note granularity | One note per paper; no per-highlight notes | DECIDED |
| Highlight colours | Fixed meanings, each colour adds a tag (7.3) | DECIDED |
| Ask panel scope | Vault notes plus the full text of the paper open in the reader | DECIDED |
| Hubs | This hub only in v1 | DECIDED |
| Target device | Not chosen yet; build for Android 12 (API 31) or later, emulator until a tablet exists | DECIDED (interim) |
| Notion write safety | AI proposes, user approves; Status and PDF are automatic | PROPOSED |
| Notion column mapping | One config file, not hard-coded | PROPOSED |
| PDF engine | PDF.js in a WebView | PROPOSED |
| Search, v1 | Keyword full-text index (SQLite FTS), no embeddings | PROPOSED |

## 4. The loop

```
 Notion Papers                    Tablet app                     Obsidian vault
 ─────────────                    ──────────                     ──────────────
 Reading queue ✔  ──(1) pull──▶  Queue screen
 Priority, Status                     │
                                 (2) get PDF
                                  ├─ open-access lookup by DOI
                                  └─ or user downloads, then "Share to app"
                                      │
 Status = Reading ◀──(3) set────  Reader: highlight + note
                                      │
                                 (4) write ───────────────────▶  papers/<key>.md
                                      │
 PDF attached     ◀──(5) upload──  Finish reading
 Status = Read    ◀── set ───────     │
 proposals        ◀──(6) approve─  Claude: proposed property changes
                                      │
 weekly agent re-captures        (7) Ask panel ◀──────────────▶  search / append / create
 the paper at full-text depth
```

## 5. Scope

**In v1**
1. Queue screen: papers with Reading queue ticked, sorted by Priority, then Relevance, then date added.
2. Get PDF: open-access lookup by DOI; otherwise open the paper's Link in the browser, and accept the downloaded file through Android "Share to app".
3. Reader: scroll, zoom, page jump, in-document search.
4. Highlight by text selection, with a colour that carries a fixed meaning (7.3), optional typed note, optional extra tags.
5. One Markdown note per paper in the vault, linked to its Notion page.
6. Status sync: Reading on first open, Read when the user marks it finished.
7. PDF upload to the Papers row.
8. Ask panel: Claude searches, reads, appends to and creates vault notes, and can read the full text of the paper open in the reader.
9. Proposals: Claude suggests Notion property changes; the user approves each.

**Not in v1**
- Stylus ink, handwriting recognition.
- Scanned PDFs without a text layer (OCR).
- EPUB, web articles.
- Editing Concept pages in Notion.
- Writing highlights to Notion.
- One note per highlight.
- Indexing or searching the full text of PDFs other than the one open in the reader.
- More than one hub or paper database.
- AI ranking of the queue, manual pinning.
- Local model backend.
- Multi-user, accounts, cloud backend.

## 6. Architecture

| Module | Responsibility |
|---|---|
| `reader` | WebView + PDF.js; JS bridge passes text selections to Kotlin |
| `library` | Room DB: papers, highlights, sync state |
| `vault` | Markdown writer through the Storage Access Framework |
| `search` | SQLite FTS index over the vault |
| `notion` | REST client: query queue, set Status, upload PDF, apply approved changes |
| `fetch` | DOI → open-access PDF lookup; "Share to app" intake |
| `llm` | `LlmBackend` interface; `ClaudeBackend` in v1 |
| `review` | Change-set screen for Notion proposals |
| `settings` | Vault folder, Notion token, API key, column mapping |

Rules: one job per module, narrow interfaces, no module other than `notion` knows Notion column names, no module other than `llm` knows the model provider.

## 7. Design details

### 7.1 Storage
- **[DECIDED]** A new vault dedicated to this app. The user picks the folder once (Storage Access Framework, persisted permission).
- Vault layout: `papers/` for paper notes, `papers/pdf/` for PDFs, `concepts/` for Concept stub notes, `_log/` for the write log.
- **[DECIDED]** PDFs are stored inside the vault under `papers/pdf/`, so Obsidian links open them.
- App database and index: app-private.

### 7.2 Getting the PDF
- **Open access:** look the DOI up in a free open-access index (Unpaywall or OpenAlex) and download the PDF if a legal copy is listed.
- **Paywalled:** open the paper's Link in the browser. The user downloads through their institution and shares the file to the app. The app matches it to the queue entry, by DOI found in the PDF or by user choice.
- The app never bypasses a paywall.

### 7.3 Highlight data
Per highlight: paper ID, page, exact quoted text, position rectangles, colour, note, tags, created and modified timestamps.
The original PDF file is not modified in v1.

**[DECIDED]** Colours have fixed meanings. Choosing a colour adds its tag to the highlight; the user can add further tags.

| Colour | Meaning | Tag added |
|---|---|---|
| Yellow | Method | `#method` |
| Green | Result | `#result` |
| Red | Disagree | `#disagree` |
| Blue | Follow up | `#follow-up` |

### 7.4 Markdown note (one per paper)

```markdown
---
title: "Paper title"
authors: [Surname A, Surname B]
year: 2025
venue: "Journal"
doi: 10.xxxx/xxxxx
notion_url: https://app.notion.com/p/...
status: Reading
relevance: Core
concepts: ["[[Concept name]]"]
build_component: [Surrogate model]
source_pdf: papers/pdf/surname2025-short-title.pdf
tags: [paper]
---

## Highlights

- "Quoted text exactly as selected." (p. 4) #method ^h-0001
  - Note: typed comment
- "Another passage." (p. 7) #result ^h-0002

## My notes

## AI notes
```

- Frontmatter is copied from the Notion row.
- `^h-0001` is an Obsidian block ID; IDs are stable and never reused.
- Concept names become `[[links]]`; a stub note per Concept is created in `concepts/` on first use.
- One note per paper. Highlights do not get notes of their own; link to a single highlight through its block ID.
- The app rewrites only `## Highlights` and the frontmatter. `## My notes` belongs to the user. `## AI notes` is append-only for the AI.

### 7.5 Who writes what in Notion

| Change | Who decides | Approval |
|---|---|---|
| Status → Reading / Read | App, from user actions | none |
| PDF attached | App, on finish | none |
| Relevance, Use in build, Priority, Reading queue | Claude proposes from the highlights | user approves each |
| Key result | Claude proposes | user approves |
| Highlights on the paper page | Never in v1; highlights stay in Obsidian | — |
| Concept pages | Never | — |

Every write is logged to `_log/notion-writes.md` in the vault with timestamp, page, property, old value, new value.

### 7.6 Notion mapping as configuration
v1 supports this hub only. The hub schema will be reshaped later. The `notion` module therefore reads one mapping file that names the paper database and which column plays each role: queue flag, priority, status, PDF, DOI, link, and the proposal-eligible columns. A schema change must require editing that file only.

### 7.7 AI backend
`LlmBackend` exposes a tool-use loop. Claude gets this tool list and nothing else:

| Tool | Effect |
|---|---|
| `search_notes(query)` | keyword search over the vault |
| `read_note(path)` | return a note |
| `append_to_note(path, section, text)` | add under a section |
| `create_note(path, content)` | new note |
| `read_open_paper(pages)` | **[PROPOSED]** return the text of the given pages of the paper open in the reader |
| `notion_get_paper(id)` | read one Papers row |
| `notion_propose_change(id, property, value, reason)` | adds to the change set; does not write |

- **[DECIDED]** Ask panel scope: all vault notes, plus the full text of the paper currently open in the reader. Text of other PDFs is not indexed and not available to Claude.
- `read_open_paper` takes a page range so that Claude reads only the pages it needs and token use stays low.
- API key and Notion token stored with Android Keystore encryption.
- No delete tool, no overwrite of user text.
- Show token usage per request in the UI.

### 7.8 Target device
Android tablet, 11 inch or larger, stylus available. **The owner has not chosen a tablet yet.**

- **[DECIDED, interim]** Minimum SDK is Android 12 (API 31). Target the current Android release.
- Until a tablet exists, development and the M0 spikes run on an Android tablet emulator.
- The M0 checks that depend on real hardware (PDF.js performance and text selection, vault write opened by Obsidian) must be repeated on the tablet as soon as the owner has one, and before M2 is accepted.

## 8. Milestones

| # | Milestone | Acceptance |
|---|---|---|
| M0 | Spikes | PDF.js text selection works on the emulator, and on the tablet once available (7.8); vault write works and Obsidian opens the file; Notion queue query and PDF upload succeed |
| M1 | Queue + PDF intake | Queue matches Notion; open-access fetch and Share-to-app both land a PDF matched to its paper |
| M2 | Reader + highlights | Create, edit, delete highlights; state survives app restart |
| M3 | Vault writer | Per-paper note with frontmatter and block IDs; re-export leaves user sections untouched |
| M4 | Notion sync | Status and PDF written automatically; write log complete |
| M5 | Ask panel + proposals | Claude answers from the vault with note links; change-set review applies only approved items |
| M6 | Polish | Settings, error states, offline behaviour, token counter |

## 9. Risks and items to verify

| Item | Impact | Mitigation |
|---|---|---|
| PDF.js performance on the target device | Poor reading | Device not chosen yet: M0 spike on the emulator, repeated on the real tablet before M2 is accepted; alternative engine if it fails |
| Two-column selection crosses columns | Broken quotes | **Confirmed in M0** (section 11): a drag from one column into the other selects everything between the two points in reading order. Quote is editable; M2 should warn when one highlight spans both columns |
| Notion API file upload into a file property, at paper-PDF sizes | PDF step fails | Verify in M0; fallback is a link to the vault file |
| App and weekly agent both edit a Papers row | Overwritten fields | App writes only the columns in 7.5 |
| Wrong AI proposals | Polluted hub | Approval step, write log |
| Obsidian and app edit one file at once | Lost edits | App touches only its own sections (7.4) |
| PDF.js licence and bundling | Build issue | Apache 2.0; bundle locally, no CDN |
| Scope creep | Never finished | v1 scope fixed until M6 |

## 10. Owner's answers to the open questions

Answered by the owner on 2026-11-26.

| # | Question | Answer | Where it applies |
|---|---|---|---|
| 1 | Highlights in Notion | Obsidian only | 7.5 |
| 2 | Next-paper logic | Reading queue ticked, sorted by Priority, then Relevance, then date added, is enough | 5 |
| 3 | Vault | New dedicated vault | 7.1 |
| 4 | PDF location | Inside the vault, `papers/pdf/` | 7.1 |
| 5 | Note granularity | One note per paper | 7.4 |
| 6 | Colour semantics | Fixed: yellow = method, green = result, red = disagree, blue = follow up | 7.3 |
| 7 | Ask panel scope | Vault notes plus the paper open in the reader | 7.7 |
| 8 | Several hubs | This hub only | 7.6 |
| 9 | Target device | Not chosen yet; Android 12 (API 31) minimum, emulator in the meantime | 7.8 |

**Still open:** the tablet model and its Android version. This does not block M0 on the emulator, but it blocks acceptance of M2 (7.8).

## 11. M0 status

State on 2026-11-26. Spike code is in `spikes/`.

| Spike | Code | State |
|---|---|---|
| A. PDF.js text selection | `spikes/android/app/src/main/assets/reader/`, `PdfSpikeActivity.kt`, `ReaderWebView.kt` | Web part **passes in a desktop Chromium browser**. Not yet run in an Android WebView |
| B. Vault write through SAF | `VaultSpikeActivity.kt` | Written, **not compiled or run** |
| C. Notion queue and PDF upload | `spikes/notion/notion_spike.py`, `mapping.json` | Written and starts correctly; **not run against Notion** (needs the owner's integration token) |

**Blocked on the owner**
- Android Studio is not installed on the development PC (no JDK, SDK or emulator). The owner installs it; the Android project is then built and both device spikes are run on a tablet emulator.
- A Notion internal integration token in `spikes/notion/.env`, plus the name of one real paper and its PDF file for the attach test.

**Verified in the browser (spike A)**
- PDF.js 6.5.438 loads from local files and renders the sample PDF with a text layer.
- A selection is captured as quote, page and one rectangle per text line in PDF points. Marks drawn from those rectangles stay aligned at page-width and at 160 % zoom.
- Highlights survive a page reload and are redrawn from stored data.
- A real mouse drag followed by a press on a colour button creates the highlight; the selection is not lost when the button is pressed.

**Findings that change the design**
1. **Use the stock PDF.js viewer.** The release zip from GitHub contains the complete viewer (`web/viewer.html`), not the separate viewer components. The spike runs that viewer unmodified in an iframe and adds highlights from the parent page. This supplies scroll, zoom, page jump, in-document search and restore of the last reading position without extra code. Restyling the viewer's toolbar for a tablet is M2 work.
2. **The viewer's Content Security Policy blocks inline CSS.** Styles for the highlight layer must be loaded as a file (`reader/viewer-layer.css`).
3. **PDF.js 6 API change:** `convertToViewportRectangle` no longer exists; use `convertToViewportPoint` twice. Pin the PDF.js version and re-test on every upgrade.
4. **Build tools:** the Android Gradle plugin is at 9.5 (Gradle 9.6, JDK 17, API 37 maximum) and has Kotlin support built in, so the project applies no separate Kotlin plugin. Versions in the spike project are provisional until the first build.
5. **Notion:** the Papers database has an `Added` date column, which is the "date added" used for queue order. The current API version (2025-09-03) queries a *data source*, not a database, so the mapping file holds both IDs. Per-file upload limit is 5 MiB on a free workspace and is read from the API at run time; files over 20 MB need a multi-part upload.

**Still to verify on Android**
- Selection handles and the native selection toolbar in the WebView, including the four colour entries added to that toolbar.
- `.mjs` files served with a JavaScript MIME type through `WebViewAssetLoader` (handled in code, untested).
- PDF.js rendering speed on the emulator, then on the real tablet (7.8).
- Persisted folder permission across an app restart, and Obsidian opening the written vault.

## 12. Change log

- **v0.6 (2026-11-26):** M0 started. Added section 11 with spike status and findings. Two-column risk confirmed.
- v0.5 (2026-11-26): Recorded the owner's answers to the nine open questions. Fixed vault layout, PDF location, colour meanings, Ask panel scope and interim device target. Added the `read_open_paper` tool (proposed). Extended the not-in-v1 list.
- v0.4 (2026-11-26): Rewritten as a handoff document for the app builder. Removed tablet selection and non-app future plans. Added module rules, highlight data, section ownership in notes, acceptance criteria per milestone.
- v0.3 (2026-11-26): Notion column mapping moved to configuration.
- v0.2 (2026-11-26): Storage decided as shared folder. Mapped the app onto the existing Research Hub. Added queue, PDF acquisition and PDF upload.
- v0.1 (2026-11-26): first draft.
