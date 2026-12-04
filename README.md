# Diagramforce

Free browser-based visual diagramming tool for Salesforce architects and consultants. Create architecture diagrams, data models, Data Cloud field mappings, process flows, Salesforce Flow documentation (including marketing and campaign flows), org charts, Gantt charts, and UML sequence diagrams - all in your browser, with no account and no Diagramforce backend. Your diagrams stay in your browser; optionally connect your own Google Drive to auto-save, share, and browse version history - your files live in your own Drive, never on a Diagramforce server.

**[diagramforce.com](https://diagramforce.com)**

## Features

### Diagram types

- **Architecture Diagrams** - Map system landscape, integrations, and Salesforce clouds with 1700+ SLDS icons
- **Data Model Diagrams** - Define objects, fields, and relationships with ER notation (crow's foot, one, zero-or-one, etc.); tag objects with optional SLDS header icons (contact / account / email / third-party such as Snowflake)
- **Data Mapping Diagrams (Salesforce Data Cloud / Data 360)** - Map the end-to-end data journey from source systems → Data Lake / Data Model Objects → Activations, with field-level source→target mappings, mapping types (Standard, Formula, Streaming/Batch Transform, Calculated Insight), a synced table view, and CSV field import/export. One click turns an existing Data Model into a Data Mapping diagram
- **Process Diagrams** - Design business processes with BPMN and flowchart shapes
- **Flow Diagrams** - Document Salesforce Flows (screen, record-triggered, and marketing/campaign flows) with their real elements - Start, Screen, Decision, Assignment, Loop, Get/Create/Update/Delete Records, Subflow, and more - plus first-class connectors (decision outcome, default, fault, loop) and a one-click vertical tree layout. Data 360 batch transforms draw on the same canvas, with Input, Filter, Transform, Append, Join, Aggregate, Update and Output cards
- **Organisation Charts** - Document team hierarchy with person cards, departments, and teams, plus a RACI toolkit (Task and Task Group shapes for responsibility matrices)
- **Gantt Charts** - Plan project timelines with tasks, milestones, phases, and dependencies
- **Sequence Diagrams** - UML sequence diagrams with participants, actors, activation boxes, and alt/loop fragments; reply-style messages default to dashed

### Editing & layout

- **Smart Node Layout** - Content auto-centers based on what's set: text-only, icon + text, or description layout
- **Auto-Sizing parents** - Containers, Zones, BPMN Pools and other parent shapes auto-grow *and* auto-shrink to keep one grid dot of padding below the lowest embedded child. Toggle off in Display menu if you want manual control
- **Smart shape conversions** - Convert between Node / Container / Icon and the new shape stays embedded in its previous parent whenever the embedding rules allow it
- **Multi-select** - Cmd/Ctrl+click *or* Shift+click; Shift+drag on blank canvas for rubber-band selection
- **Resize Guides** - Tracking lines extend from resized edges for easy alignment
- **Alignment & spacing guides** - While dragging, live guides snap edges and centres to nearby shapes, straighten directly-connected links, and show edge-to-edge spacing in px for even distribution
- **Crossing bumps** - Where two links cross without connecting, EDA-style "jump-over" arcs make the non-connection explicit (toggle in the Display menu)
- **Auto Layout** - One-click force-directed layout (Display menu) untangles connected components; Data Mapping lays out by data layer, and sequence diagrams get automatic lane + port alignment
- **Field-level lineage** - In a Data Mapping diagram, hover or select a single field to trace its full source→destination path; everything off the lineage dims back
- **Animate Connectors** - Optional Display toggle (every diagram type) that runs a directional flow along every connector; while it's on, the PNG export becomes an animated GIF
- **Multi-tab** - Work on multiple diagrams simultaneously with independent undo/redo per tab
- **Single-step undo for drags** - A continuous drag is one undo command, not one per pixel; structural edits (embeds, conversions, deletes, bulk field imports) each collapse into one undo step too
- **Guided onboarding** - A first-visit welcome splash and a diagram-type-aware walkthrough, relaunchable anytime from the Help button
- **Contextual empty-canvas hints** - A ghost wireframe suggests what to drop first for each diagram type
- **Dark / Light Theme** - Full theme support with Salesforce-aligned brand colours
- **Present** - View › Present (Cmd/Ctrl+Enter): this diagram alone, full screen, still editable - for a screen share where the other open diagrams are nobody else's business. Shapes and Leave pills in the corner; Esc leaves

### Persistence & sharing

- **Offline-capable** - Service worker caches the app shell + every runtime library; after first load, refresh in airplane mode and the app boots from cache
- **No Backend, local-first** - Everything runs client-side; your diagrams stay in your browser unless you opt in to Google Drive sync. Every open diagram is auto-kept in this browser's session, and closing a tab archives a copy you can reopen (kept in this browser until you delete it)
- **Google Drive sync (opt-in)** - Connect your own Google Drive (`drive.file` scope, no Diagramforce backend) and every diagram auto-saves to a `.dgf` file in a "Diagramforce" folder you own. **Auto-save is on by default** (toggle in the Drive menu) on a **2-minute cadence** plus **work-boundary saves** (opening, switching, closing a tab). If a synced file changed elsewhere, a **Refresh** appears to pull the latest. Open your diagrams on any device from the **"Your Google Drive Diagrams"** library, browse **version history** (Open / Restore / Pin past versions, with a diff-highlighted preview), and keep working offline - it re-syncs when you reconnect. Disconnect any time; your files stay in your Drive
- **Open with Diagramforce, from Google Drive** - Diagramforce is a [Google Workspace Marketplace add-on](https://workspace.google.com/marketplace/app/diagramforce/873718407054): install it and right-click any `.dgf` diagram in Drive to open it here. A file already open comes forward instead of opening twice
- **Storage managers** - Unified **Save** / **Load** / **Share** managers (each opens anchored under its navbar button). **Load** has one tabbed surface: **Browser** (reopen open + closed diagrams, with a storage-usage gauge and a **Close & Delete** hub to tidy browser storage) / **Google Drive** / **File** (open a `.dgf` or `.json`) / **Paste**
- **Sharing** - Copy a self-contained **Diagramforce link** (the whole diagram in the URL), or - when connected to Drive - a short, always-up-to-date **Google Drive link**: keep it **public** (anyone, no sign-in), **invite** specific people as **Copy** (view-only; their edits fork to their own copy) or **Collaborate** (they edit the shared file directly, and you keep a private backup in your Drive), limit it to your **organisation**, or **Add to a team Shared Drive**. A file shared *to* you shows a **Shared File** chip; if your edits and a Drive change clash, a **Conflict Review** (Keep mine / Keep both / Keep Google Drive) resolves them with a side-by-side diff-highlighted preview. **Share a whole tab group** as a single public link that reopens every diagram in the group. Or **Copy JSON** from the same pane - the whole diagram as text, no size limit, images included - to paste into Load ▸ Paste anywhere, or into an LLM
- **Custom Templates** - Capture any multi-selection as a reusable template; stored locally and (when connected) synced across your devices via Google Drive, with deletes that propagate
- **Export & backup** - Export as JSON / PNG / WEBP / SVG / animated GIF; bundle selected or all diagrams (plus your templates) into a single JSON file from **Save**
- **Mermaid Import (beta)** - Paste mermaid.js source (`graph` / `flowchart` → Process, Architecture or Org Chart, your pick; `stateDiagram` → Process, `erDiagram` → Data Model, `sequenceDiagram` → Sequence, `gantt` → Gantt) and convert into a native diagramforce diagram with auto-layout. `subgraph` groups become labelled zones
- **Fit to Content** - Automatically fits viewport when loading shared or saved diagrams

## Keyboard shortcuts

| Action | Shortcut |
|--------|----------|
| Undo | Cmd/Ctrl + Z |
| Redo | Cmd/Ctrl + Shift + Z |
| Copy | Cmd/Ctrl + C |
| Paste | Cmd/Ctrl + V |
| Duplicate | Cmd/Ctrl + D |
| Select all | Cmd/Ctrl + A |
| Delete | Delete / Backspace |
| Nudge selection | Arrow keys (Shift = 16 px step) |
| Multi-select | Cmd/Ctrl + Click *or* Shift + Click |
| Rubber-band select | Shift + Drag (on blank canvas) |
| Save | Cmd/Ctrl + S |
| Load | Cmd/Ctrl + O |
| Zoom in / out | + / − (or scroll / pinch) |
| Fit to screen | Ctrl + 0 |

## Tech stack

| Layer | Technology |
|-------|-----------|
| Diagramming | [JointJS v4.0.4](https://www.jointjs.com/) (vendored, same-origin) |
| UI design system | [Salesforce Lightning Design System v2.29.1](https://www.lightningdesignsystem.com/) - sprites self-hosted |
| Compression | pako (vendored) for share-URL deflate |
| Animated export | gifenc (vendored) for GIF export |
| Code | Vanilla JavaScript with ES modules - no framework, no bundler, no build step |
| Styling | CSS custom properties with theme switching |
| Offline | Service worker with `APP_VERSION`-keyed cache |

All third-party libraries are vendored under `assets/vendor/` and served same-origin - no CDN runtime dependency.

## Project structure

```
index.html              Single-page entry point (SVG sprites inlined, modal markup)
manifest.json           PWA manifest (installable app)
sw.js                   Service worker (offline cache, APP_VERSION-keyed)
package.json            Test-runner config - the app itself stays build-free
css/                    Modular stylesheets (variables, theme, layout + one per UI panel)
js/
  app.js                Entry point - initialises all modules in dependency order, registers SW
  canvas.js             Facade over the canvas engine (graph/paper, z-order, register* wiring)
  canvas/               Canvas sub-modules behind a shared runtime context (cctx): router
                        (sfManhattan), auto-layout, viewport (pan/zoom/grid), migration,
                        crossing-bumps, spacing-guides, selection-viz, embedding,
                        line-style, external-labels, focus-state (field-level dimming),
                        mobile, context
  components.js         Stencil definitions per diagram type + element factory
  shapes.js             Custom JointJS shape definitions (sf.* namespace)
  stencil.js            Stencil panel with search + drag-to-canvas drop
  properties.js         Property inspector, field editor, ER marker picker, type conversions
  selection.js          Multi-select, rubber-band, resize tracking lines, alignment ops
  templates.js          Custom Templates library - capture a selection as a reusable subgraph
  tabs.js               Multi-diagram tabs with per-tab history + viewport + session restore
  toolbar.js            Toolbar wiring, Save/Load/Export/Display modals
  table-view.js         Data Mapping table view - read-only spreadsheet projection of the mappings
  persistence.js        Facade: APP_VERSION + save/load orchestration; re-exports sub-modules
  persistence/          Persistence sub-modules behind a shared context (pctx): storage
                        (named saves), json-pipeline (load/import/paste), image-export
                        (PNG/WEBP/GIF), share-orchestration (URL codec), versioning, context,
                        host-env (is this page inside Slot; pure)
  history.js            Undo/redo with drag-aware merge (continuous events → one command)
  clipboard.js          Copy/paste/duplicate with link-aware cloning
  feedback.js           Toasts, confirm/prompt dialogs, shared modal scaffold
  keyboard.js           Keyboard shortcut manager
  walkthrough.js        First-visit welcome splash + diagram-type-aware guided tour
  theme.js              Theme toggle (persisted in localStorage)
  icons.js              SLDS icon registry, data URI generation
  image-component.js    sf.Image upload UX and detection
  markdown.js           Inline markdown rendering (notes, labels, captions)
  share-codec.js        Versioned share-URL codec (compression + key dictionary)
  mermaid-import.js     Mermaid → diagramforce converter, hierarchical layout
  util.js               Shared zero-dependency helpers
  util/geometry.js      Pure bbox / clamp geometry primitives
assets/
  icons/                SLDS SVG sprite files (self-hosted)
  vendor/               JointJS, pako, gifenc (vendored same-origin)
dev/tests/                  Zero-build characterization tests (Node's native test runner)
DIAGRAM_JSON_SPEC.md    LLM-facing JSON specification (stays at repo root)
how-to-use/             Using Diagramforce elsewhere: LLM spec, Claude plugin, web-integration
```

## LLM diagram generation

[`DIAGRAM_JSON_SPEC.md`](DIAGRAM_JSON_SPEC.md) documents the complete JSON structure for all diagram types - including a dedicated guide for generating Salesforce Data Cloud (Data 360) mappings with valid field types, categories, and DLO/DMO layers. Feed it to any LLM (e.g. Claude) and ask it to generate a diagram JSON for a specific architecture, data model, Data Cloud field mapping, process flow, etc. The output can be imported directly via *Load → Paste* (or *Load → File* for a `.json` or `.dgf`).

## Open a diagram from your own app

Another web app can add an **"Open in Diagramforce"** button that opens a generated diagram in a new
Diagramforce tab - with **no backend on either side**. Because Diagramforce is a static site (nothing
to POST to), the diagram is handed over via the browser's `window.postMessage` channel: your app opens
`…/#import=postmessage`, Diagramforce replies when ready, and your app sends the diagram JSON. It has
**no URL size limit**, so even large data-mapping diagrams work.

Full copy-paste snippet and step-by-step guide: [`how-to-use/web-integration.md`](how-to-use/web-integration.md).
Produce the diagram JSON with [`DIAGRAM_JSON_SPEC.md`](DIAGRAM_JSON_SPEC.md) (build it yourself or have an LLM
generate it). See [`how-to-use/`](how-to-use/README.md) for every way to use Diagramforce from outside the app.

## Browser support

Tested in Chrome, Vivaldi, and Safari. Service worker requires a Service-Worker-capable browser (all modern desktop browsers).

## License

Diagramforce is licensed under the [European Union Public Licence 1.2](LICENSE), the EUPL 1.2. In short: any use that keeps the credit to me is fine, commercial use included.

- You can use it for free, at work too.
- You can change it, and share it, changed or not.
- A shared copy, changed or not, keeps its copyright and licence notices intact. Those notices are the credit to me.
- A shared copy comes with its source code and stays under the EUPL 1.2. That includes a changed copy that others use online. Merged into a larger work, it may instead use a licence the EUPL lists as compatible, such as the GPL.
- A changed copy must say that it is changed, and when, as the EUPL requires.
- The Diagramforce name and the MD logo are not licensed under the EUPL. See [Name and logo](#name-and-logo).
- The diagrams you make are yours. The licence covers the software only.

This summary only explains what I mean by the licence. The text in [LICENSE](LICENSE) is what applies.

### Name and logo

The EUPL covers the Diagramforce software. It does not cover the Diagramforce name or the MD logo, including the logo images in `assets/` (`logo.png`, `favicon.png`, `icon-192.png`, `icon-512.png`, `MD-square-700x700.png`, `og-image.png` and `drive-icons/app-*.png`). The MD logo was designed by [Marek Jagusiak](https://jagusiak.eu).

An unchanged copy may keep the name and the logo. A changed copy must use its own name and logo, say that it is changed and when, and must not present itself as the original Diagramforce, or Diagramforce as someone else's work.

### Third-party components

These ship in `assets/` under their own licences, not the EUPL:

- [JointJS](https://www.jointjs.com/) 4.0.4 (`assets/vendor/joint.min.js`) - Mozilla Public License 2.0.
- [Salesforce Lightning Design System](https://www.lightningdesignsystem.com/) icons 2.29.1 (`assets/icons/`) - © Salesforce, Inc., [Creative Commons Attribution-NoDerivatives 4.0](https://creativecommons.org/licenses/by-nd/4.0/).
- [pako](https://github.com/nodeca/pako) 2.1.0 (`assets/vendor/pako.min.js`) - MIT and Zlib.
- [gifenc](https://github.com/mattdesl/gifenc) 1.0.3 (`assets/vendor/gifenc.esm.js`) - MIT.

## Author

[Mateusz Dąbrowski](https://www.linkedin.com/in/mateusz-dabrowski-pl/)
[mateuszdabrowski.pl](https://mateuszdabrowski.pl)
