---
name: diagramforce
description: >-
  Author an importable Diagramforce diagram - from a description, a screenshot,
  draw.io or Mermaid, or from real Salesforce metadata (Flows, objects, Agentforce
  agents, and Data 360 mappings, transforms, data graphs, semantic models and latency) - then hand the user a file to open. Diagramforce is a
  browser editor for Salesforce/CRM architecture, data models (ERD), field mapping and
  lineage, process flows, Salesforce Flows, org charts, Gantt timelines, UML sequence diagrams and SQL-join Venns.
  Use it whenever the user wants to visualize, diagram, map, model, draw, or recreate any of those as
  an editable diagram - especially in a Salesforce, Marketing Cloud, or Data 360 (Data Cloud) context, even when
  they don't name Diagramforce (e.g. 'turn this into an ERD', 'map these fields into the Individual
  DMO', 'diagram this Flow from my org'). It outputs JSON validated to import intact.
  Do NOT use it for data charts or dashboards, for writing code, or for reviewing
  a design without drawing it.
---

# Diagramforce diagram authoring

Produce a **validated Diagramforce diagram JSON file** and hand it to the user to open in the app.
You do not need the app or any network access to build the diagram - you author JSON to a published
spec, check it with a bundled validator, then give the user the file plus the one-time paste steps.

Diagramforce renders the JSON; your job is to get the JSON **right** so nothing drops on
import. Work the loop below in order - skipping the spec-read or the validator is the usual cause of
a diagram that opens with missing shapes or links.

**Starting from an existing diagram?** If the user hands you a screenshot, whiteboard photo, draw.io,
or another diagram to recreate, that is a prime use of this skill: read the source, understand its
elements and connections, and author the equivalent Diagramforce JSON with the same workflow below
(the source just seeds step 1's type choice and step 3's content). One shortcut worth offering: if the
source is **Mermaid**, Diagramforce imports it natively - the user can paste the Mermaid straight into
**Load -> Paste** and the app auto-detects and converts it (`graph`/`flowchart` -> Process,
Architecture or Org Chart - the pane offers the choice; `stateDiagram` -> Process, `erDiagram` -> Data Model,
`sequenceDiagram` -> Sequence, `gantt` -> Gantt, with sections becoming phases and `after` becoming real
dependencies). `subgraph` groups import as labelled zones. So you may not need to author
JSON at all. Author JSON yourself when they want a type Mermaid can't express, or edits beyond a
straight conversion.

**Starting from a real Salesforce Flow? Convert it - do not redraw it.** If the flow exists in an org,
its metadata already holds every element, connector, decision outcome and fault path, so hand-authoring
it would be slower AND less accurate. If they have the SFDX source (`force-app/main/default/flows/*.flow-meta.xml`,
or one `sf project retrieve` away), use that directly. Otherwise ask for the Tooling API response:

1. In **Setup -> Flows**, open the flow; the URL carries `flowId=301...`. (This works for flows the org
   authored. A packaged flow shows a namespaced name like `ns__Flow_Name-1` instead, and its metadata is
   usually withheld from subscribers - say so rather than guessing at it.)
2. They fetch `GET /services/data/vXX.0/tooling/sobjects/Flow/301...` and paste the response. Use the
   org's **latest** API version, not a fixed one - the Tooling API shapes its response to the version you
   ask for, so an older `vXX.0` silently omits any element type or field added since. An unauthenticated
   `GET /services/data/` on the instance URL lists the versions; take the highest.

   Any route that returns that JSON works - pick whichever the user already has:
   [Workbench](https://workbench.developerforce.com) -> **utilities -> REST Explorer** (no install, but
   third-party and blocked by some org policies), `sf api request rest` from the Salesforce CLI, or the
   Developer Console's **Query Editor**. The whole response or just its `Metadata` object both work.

Then run the bundled converter and validate as usual. It takes **either** source format and detects which
from the content:

```bash
# the SFDX source file, straight from `sf project retrieve start -m "Flow:*"`
node scripts/flow-to-diagramforce.mjs force-app/main/default/flows/My_Flow.flow-meta.xml diagram.json

# ...or a Tooling API response
node scripts/flow-to-diagramforce.mjs flow-response.json diagram.json

node scripts/validate-diagram.mjs diagram.json
```

**`--org <alias>` adds an "Open in Flow Builder" card** so the diagram is one click from the real flow. For most
flows it is the only flag you need - it resolves both the org's instance URL and, for a `.flow-meta.xml`, the
flow's version id:

```bash
node scripts/flow-to-diagramforce.mjs My_Flow.flow-meta.xml diagram.json --org <alias>
```

Requires an authenticated Salesforce CLI on the machine running the script. If there is none - or you know the
host but are not authenticated to it - pass the instance URL directly instead, and the card still links to the
Flows list in Setup:

```bash
node scripts/flow-to-diagramforce.mjs flow-response.json diagram.json --org-url https://acme.my.salesforce.com
```

Given explicitly, `--org-url` wins over whatever the alias resolves to. With neither flag no card is emitted, on
purpose: a guessed host is worse than none.

**`--expand-stages` opens up an ORCHESTRATION.** Without it a stage is a single card naming its queue, and the
approver, the record-lock setting and the gate to the next step live only in a properties panel nobody opens
while reading a diagram. With it each stage becomes a band: the stage card, then one card per step, drawn with
the shape that step really is - an approval step is an Action, a background step is a Subflow, an interactive
step is a Screen.

```bash
node scripts/flow-to-diagramforce.mjs Order_Orchestration.flow-meta.xml diagram.json --org <alias> --expand-stages
```

Off by default on purpose: it changes the cell count, the ids and the layout, so every orchestration converted
before this flag existed keeps converting to exactly what it did before. Use it when the question is "who
approves what, in what order"; leave it off when the question is "what is the shape of this orchestration".
Expect roughly 50-60% more cells (measured: 27 to 43 on a four-stage orchestration), so on a very large
orchestration check the output loads before handing it over.

The stage bands are `sf.Zone` backdrops drawn BEHIND each stage's cards and deliberately NOT embedded - an
embedded band would drag its members around on an in-app Auto Layout. That is the one place a frame without
`embeds` / `parent` is correct, and the validator does not warn on it for `diagramType: "flow"`.

A **Tooling response** carries the `301...` id, so it deep-links with `--org-url` alone. A **`.flow-meta.xml`**
has no id: with `--org` it is looked up (the LATEST version, which is what `sf project retrieve` gave you), and
without it the card falls back to the Flows list. The script prints a note only when it falls back (no id found,
or the org could not be read) or when the org runs a DIFFERENT version as Active than the file you converted -
relay any note it prints.

**`--org` also names the references the metadata carries only as ids.** A marketing flow's cards would
otherwise read as bare identifiers: CMS content keys on Send Email / SMS / WhatsApp / Push / In-App actions,
Communication Subscriptions (`0Xl...`), their Channel Types (`0eB...`), the segment a segment-triggered
flow starts from (`1sg...`, MarketSegment), and the sender a send acts as (`005...`, User). The id is always
KEPT and the name APPENDED - `0XlHn... (Marketing)`
- because the id is what a user pastes into a URL or hands to support. The segment is named on BOTH of its
surfaces, the Start card's details row and its configuration line. `start.dataGraph` is already a developer
name, so it is never looked up. The script prints how many references it resolved - relay that line with the
warnings.

The `.flow-meta.xml` path means a flow comes from the same `sf project retrieve` the object and mapping
importers use, so one org pull can feed all three. (Before 1.22.0 this script took JSON only and died on an
XML file with a raw parse error.)

It maps each metadata collection to its `df.Flow*` class, carries decision outcomes / fault paths (red)
/ Go To jumps (blue) with their branch labels, synthesises the End cards the metadata has no element
for, fills each card's **`details`** rows with the documentation detail that will not fit on a card (the
fields a Create/Update writes, what a Get reads out and into which variables, a screen's components with
their types, each outcome's condition, an action's parameters), emits a **`df.Table` to the LEFT of the flow**,
top-aligned with Start, holding the flow-level facts (status, API version, run mode, description, resource
counts) plus a **Resources table** directly under it in the same left column, listing what each formula computes, what each text template sends and pulls, what fills each
choice set, and the description of every variable that carries one, and either honours the flow's own `locationX/Y` or - when the builder stored none (as Marketing
Cloud Next journeys do) or stored only some - computes the same tidy tree the app's Auto Layout uses.
Two conventions on those tables to keep when you author a flow by hand: the facts table lists the flow's
**Inputs / Outputs signature in full** up to 12 items each, then `+N more` - it is the flow's contract, not a
detail to sample. The Resources card CURATES (variables that carry a description, choices with human names)
and closes with a **Not listed** accounting row, so its rows plus that row reconcile with the facts table's
resource counts.

**Read its warnings out to the user - always.** They are the part a clean validator cannot tell you:
the validator proves the diagram LOADS, while the warnings are where the converter says what it could
not represent faithfully. An element type it has no dedicated shape for still gets drawn (as a generic
Action card, so the graph stays connected and nothing pointing at it breaks) and named in a warning -
**Custom Error** is the one you will meet most. (Orchestrator/approval **stages** used to warn here; they
have had a real `df.FlowStage` card since 1.21.2, with each step's kind and assignee in its details.) A Winter '27
**Group** draws as a dashed zone around its elements; a Group no element names warns instead. Other warnings
flag a flow with no entry point, connectors pointing at deleted elements, and metadata whose canvas
coordinates were missing or incomplete.

**If the converter ERRORS saying the metadata is not readable, that is the answer, not a failure.** A
managed-package flow returns `Metadata: null` to a subscriber org - Salesforce withholds a packaged flow's
internals. Tell the user their org cannot read that flow's definition and suggest converting one their own
org authored, rather than retrying or hand-drawing an approximation from the element names.

## Workflow

**Once per conversation, before step 1, check for a newer skill:**

```bash
node scripts/check-update.mjs
```

It prints one line and never fails. Relay it to the user only when it starts with `ℹ` (a newer skill is out; the
line says how to update), then carry on with the task on this version. Say nothing about a `✓` (current) or `·`
(no network here) line. `render-diagram.mjs` runs the same check and prints the same `ℹ` line when there is one.

### 1. Pick the diagram type - it decides everything downstream

Choose by the **question the diagram answers**, not by the first shapes that come to mind. The
`diagramType` you pick must match the shapes you use; a wrong type opens the diagram as a plain
architecture tab with the type-specific tools gated off.

| Type | Answers | Typical use |
|------|---------|-------------|
| `architecture` | "How do these systems/components connect?" | Integrations, system landscapes |
| `datamodel` | "What objects/entities exist and how do they relate?" | Salesforce/SF Data ERDs |
| `datamapping` | "How does data flow from source to target, field by field?" | Field lineage of any pipeline (ETL, warehouse Raw -> Staging -> Mart, SQL views); Data Cloud / Data 360 source -> DLO -> DMO mappings |
| `process` | "What are the steps/decisions in this business process?" | BPMN-style process flows |
| `flow` | "What does this Salesforce Flow do, element by element?" | Documenting an existing SF Flow |
| `org` | "Who reports to whom?" | Org / team charts |
| `gantt` | "What is the schedule / timeline?" | Project plans, roadmaps, cutover runbooks by the hour; "when is this Data 360 record usable" (the spec's **Data latency timeline**); a plan counted from its start with no calendar, such as a warm-up ("Day 1-3", "Week 2"): set the timeline's `relativeAxis: true` |
| `sequence` | "What messages pass between participants over time?" | UML sequence / API call flows |

For the genuinely tricky calls (e.g. process vs flow, datamodel vs datamapping), read the
**"Choosing the right diagram type"** section of the spec before committing.

**A SQL join or overlapping sets** ("explain this LEFT JOIN", a join cheat sheet, "what is powerful AND free")
is a `df.Venn` shape, not a diagram type: it works on any type, so put it on the `datamodel` or `datamapping`
the query reads, or on an `architecture` tab on its own. Set `joins` and the app fills the regions; for a real
query (up to four tables) add its WHERE as `where` and each ON as `joinOn`, so the rows the WHERE removes show
hatched; see `df.Venn` in the spec.

### 2. Read the spec section for that type - do not guess shape names

The full contract is [`references/DIAGRAM_JSON_SPEC.md`](references/DIAGRAM_JSON_SPEC.md).
It is large, so read the **Top-Level Structure** plus the **specific type's shape reference** (each
shape lists its `type`, mandatory fields, port definitions, and link rules) rather than the whole
file. Shape `type` strings, field keys, and port ids are exact - the app drops a cell whose `type` is not
a real shape and a link pointing at a missing cell, so a guessed name vanishes on load. Its load warning gives
only a count of what it skipped. The validator names each one.

Also read **Common authoring mistakes** for your type (spec, right after "Choosing the right diagram type"), the
**Layout rules** under Layout Tips (ten rules that separate a diagram that loads from one that reads well) and,
whenever the diagram has any `sf.Zone` / `sf.Container` / `sf.BpmnPool` / `sf.BpmnSubprocess` / `sf.BpmnLoop` /
`sf.TaskGroup`, the **Capture** section under Layout Tips. For a `datamodel` also read the port-level note under
`sf.DataObject` (field-level vs object-level relationships, and which direction to draw them). For a `datamapping`
read the spec's **Generating Data Mapping and Lineage Diagrams** section: its first table says which parts work in any
pipeline and which are Data Cloud-only (`layerStage`, `category`, the `ST` / `BT` / `CI` mapping types).

### 3. Author the JSON

Envelope:

```json
{
  "version": 1,
  "appVersion": "1.30.1",
  "title": "Human-readable diagram name",
  "diagramType": "architecture",
  "graph": { "cells": [ /* elements first, then links */ ] }
}
```

- Set `appVersion` to the value in the spec's **"Spec snapshot: vX"** marker, never a guessed newer one: a file
  newer than the running app that holds a shape the app does not know pauses that tab's Google Drive saves.
- **You place the nodes.** There is no server-side auto-layout - every element carries its own
  `position` (x/y). Lay the diagram out so it reads well: a clear direction (left-to-right or
  top-down), no overlapping shapes, and room for the connectors. A diagram that validates but is a
  tangle of overlaps is not done. Three habits keep it readable (spec Layout rules 10-11 and Port selection):
  - **One row per level, however wide.** Never wrap a long row of siblings into a second row: it reads as another
    level of hierarchy.
  - **One exit side per fan.** Every link from a shape to the next level leaves the same port (`port-bottom`
    top-down) and enters each child's facing side, so they draw one trunk and bus.
  - **A link label sits on the part only its own link draws**, beside its own branch, never on a shared trunk.
- Use only shapes that belong to the chosen `diagramType` (the validator flags a type-specific shape
  used in the wrong diagram).
- Give every cell a unique `id`; a link's `source`/`target` must reference ids that exist.
- **A frame owns a card only if you say so twice.** Any element inside a `sf.Zone` / `sf.Container` /
  `sf.BpmnPool` / `sf.BpmnSubprocess` / `sf.BpmnLoop` / `sf.TaskGroup` carries `parent: "<frame-id>"` AND its id
  is in the frame's `embeds[]`. Geometry creates nothing: a frame merely drawn behind cards does not group-move
  or auto-size, and the validator warns DECORATIVE. (One exception: a Flow's stage bands - see `--expand-stages`.)
  A link with both ends in one frame is embedded the same way.
- **Editing a diagram the user already has? Do not regenerate it.** A file exported from the app carries
  `timestamp` and `viewport` keys, and may hold layout fixes the user made by hand. Make content changes as text
  edits to their JSON, leave every `position`, `size` and `vertices` as it is, then validate.

### 4. Validate - and fix until clean (this is not optional)

Save the JSON to a file and run the bundled validator (Node, zero dependencies):

```bash
node scripts/validate-diagram.mjs your-diagram.json
```

It exits non-zero only on **ERRORS**, but the bar is the last line reading `0 error(s), 0 warning(s)`. Run the
loop: **fix every ERROR and every WARNING, re-run until both counts are 0.** Why it matters:

- **ERRORS** mean cells or links will **vanish** on import (unknown shape `type`, a link to a missing
  cell, a duplicate id). The app's load warning counts the first two and names none, and a duplicate id gets no
  warning at all. "It parsed as JSON" is not enough.
- **WARNINGS** are quiet-degrade traps (a shape that loads but renders wrong - e.g. a missing or unknown
  `diagramType`, which opens as architecture, a name in the wrong field, a type-specific shape in the wrong
  diagram type, a frame drawn behind cards it does not own
  (DECORATIVE), a relationship with no cardinality markers, a `port-left` / `port-right` on a DataObject). A
  warning is a defect you can fix; fix it.
- **Layout warnings** are slips a reader sees: a gateway label drawn through a link, a fan-out too close to its
  row, a link whose ends are a few pixels off a straight line, neighbouring cards a few pixels off one grid. Each
  names the cells and the offset. Fix them by moving cards, not by adding vertices. They cover architecture,
  process, data model and org diagrams. A `datamapping` gets only the frame-room check (48 px between a card and
  its lane's edge where an in-lane link leaves), so place its lanes by the spec's geometry table.

The validator proves the diagram **loads intact** and catches the measurable layout slips. It cannot see the
drawn routes, so it cannot tell you about crossings or a label sitting on another line. **Render it and look
before you hand it over** wherever a browser can run (Claude Code, a terminal, CI):

```bash
node scripts/render-diagram.mjs your-diagram.json --out check.png
```

Then open `check.png` and check it against the spec's Layout rules. In a cloud chat sandbox there is no browser:
re-read the Layout rules against your coordinates instead, and say you could not render it.

### 5. Deliver (a one-click link when it fits, the file otherwise)

Save the final, validated JSON as a file (`.json`, or Diagramforce's own `.dgf` extension - the
content is identical). **Then try the link first:**

```bash
node scripts/make-share-url.mjs your-diagram.json
```

On success it prints a single `https://diagramforce.com/#diagram=...` URL. Give the user **that link**
and tell them to click it - the diagram opens directly, no import step. Also attach the file, so they
have something to keep.

The URL carries the whole diagram in its hash; nothing is uploaded and no account is involved.

**When the diagram goes INTO a document** (a Confluence or Notion page, SharePoint, an HTML page you write), add
`--embed`: it prints an `<iframe>` of the same link with `?embed`, a read-only view fitted to its frame with an "Open in
Diagramforce" link. Put that in the page. The host must allow iframes from diagramforce.com: Notion does, while
SharePoint and Confluence Cloud may need an admin to allow the domain.

**If it exits with code 2**, the diagram is past the ~8000-character ceiling that browsers and chat
clients start truncating at. Do NOT hand over a truncated link. Fall back to the file:

1. Open **https://diagramforce.com**
2. Click **Load**, choose the **Paste** tab, paste the JSON, and click **Load**
   (or use the **File** tab to open the `.json` / `.dgf` you saved).
3. The diagram opens as a new tab. No sign-in; nothing leaves the browser.

Rough guide to what fits: a normal architecture diagram or a small Flow fits; a converted Flow of a few
dozen elements often does not (one real 40-element flow was ~9,000 characters), and a large Data Cloud
field-mapping diagram never does. Do not guess - run the script and read the exit code.

If the user later wants it in Google Drive or shared, they can do that from inside the app - your job
ends at a clean, importable diagram.

Report what you checked, not what you hope. If you rendered it, say so. If the user compares it with an image
they already have, compare the two before you say they match: an export they made in the app may carry hand
fixes your JSON does not have.

### 6. When they need an image file (documentation, a pipeline)

If the user wants a PNG / SVG to put into documentation rather than a diagram to open, render it on their machine:

```bash
node scripts/render-diagram.mjs your-diagram.json --out docs/your-diagram.png
```

It validates the file, opens Diagramforce in a local headless browser and writes exactly what the app's Save >
Export makes (PNG and WEBP at 2x, or SVG with `--out x.svg`). Several inputs render in one run (`--out <folder>`).
Options: `--theme light|dark` (default light), `--transparent`, `--app <url>` for a local or pinned Diagramforce,
`--app-dir <folder>` for a checkout or build of it (served on a local port for the run), `--browser <path>`. The JSON never leaves the machine; only the app's static files are fetched.

- It needs a Chromium-family browser (Chrome, Edge, Chromium, Brave, Vivaldi), or `npx playwright install
  chromium-headless-shell`; Safari and Firefox cannot be driven this way. Exit code 2
  with "no Chromium-family browser found" means none is installed - say so, and deliver the link or file instead.
- A warning that the browser was retried "without its sandbox" is expected on newer Ubuntu with a downloaded
  Chromium (and as root in a container); the image is still right. Mention it only if the user asks.
- It works where your scripts run on the user's machine (Claude Code, a terminal, CI). It does **not** work in a
  cloud chat sandbox, which has no browser: there, deliver the link or file as in step 5.
- Look at the image before you put it in a document: the validator proves the diagram loads, the image shows
  whether it reads well.
- A line `⚠ ... drawn at 0.59x` means the diagram is wider or taller than a browser canvas allows (8192 px), so
  the PNG is shrunk and small text may not read. Render to `.svg` instead, or draw less: a role chart takes
  `--root`, an ERD or mapping a smaller selection.
- **For an A4 or Letter document, size the canvas for the page.** A portrait page's text column is about 16 cm
  (454 pt) wide, so text prints at `font px x 454 / canvas width px` pt. A canvas 1,000-1,250 px wide with body
  text of 13-15 px has worked in practice (about 5-7 pt on the page). If it comes out wider, lay it out top-down
  or in rows, cut connectors, or raise the text size (`attrs.label.fontSize`).

## From a live Salesforce org (CLI)

When the user has the `sf` CLI authenticated, you can build a data model straight from their org. Two steps,
because the middle one is a judgement only you can make.

```bash
# 1. Pull the raw metadata (core objects; use --only later to narrow)
sf data query -o <org> -t -r csv -q "SELECT EntityDefinition.QualifiedApiName, QualifiedApiName, Label, \
   DataType, ReferenceTo, RelationshipName, IsNillable FROM FieldDefinition \
   WHERE EntityDefinition.QualifiedApiName IN ('Account','Contact','Opportunity')" > fields.csv

# 2. Draft a selection - infers keys and relationships, prunes to something readable
node scripts/org-to-selection.mjs fields.csv --max-fields 25 --title "Sales Core" > selection.json

# 3. REVIEW selection.json, then draw it
node scripts/objects-to-diagramforce.mjs selection.json diagram.json
node scripts/validate-diagram.mjs diagram.json
```

The same query with `--json` in place of `-r csv` works too (`org-to-selection.mjs` reads either). **When the user
has no CLI, or wants no judgement calls**, that `--json` output, or the same SELECT in Workbench's REST Explorer,
pastes straight into the app's **Load** dialog, which draws it with this same converter and asks which fields:
keys only, the top 25 per object, or all. Offer that route instead of hand-building the selection.

**How many fields per card: pass `--max-fields 25` unless the user says otherwise.** The script itself imposes
NO cap - it does not know what the diagram is for, so it will not quietly shrink one. **You** apply the default,
which makes it soft: 25 is enough that the pk, the Name, the on-canvas lookups and a useful slice of business
fields all survive the ranking, and few enough that a card stays readable at fit-to-screen. Listen for what the
user actually wants and pass the matching flag rather than reaching for 25 by inertia:

| what they say | what to pass |
|---|---|
| nothing about fields | `--max-fields 25` |
| "all the fields", "everything", "I want to decide what to map" | `--max-fields all` |
| "just the keys", "only relationships" | `--keys-only` |
| a NUMBER ("about 10 per object", "keep it tight") | `--max-fields 10` |
| they NAME fields ("Account Name and Industry, Contact Email") | `--fields Account.Name,Account.Industry,Contact.Email` |

`--fields` is exact and wins over the cap for the objects it names; objects it does not name still take the cap.
Entries must be `Object.Field` - an unqualified name is refused, because `Name` exists on nearly every object.
The pk is always kept (relationships point at it), and any named field the org does not have is reported on
stderr - relay that, it is usually a typo.

**Step 2's output is a DRAFT, and reviewing it is the job.** Measured on a real org: four core objects returned
**612 fields**. `--keys-only` cut that to 192, `--max-fields 12` to 48. The hand-built official data models use
3-14 fields per object. A whole-org dump is both unloadable (`MAX_CELL_COUNT` is 2000) and unreadable, so
deciding which objects and which fields the diagram is ABOUT is the part that makes it useful - and it is
exactly the part a script cannot do.

Read the stderr summary: it tells you how many relationships were dropped for pointing outside the selection
(add those objects) and how many were lost to field pruning (raise `--max-fields`).

To group objects visually, add a `"zones"` array to selection.json before step 3, naming objects as they appear
in its `objects` list (API names, namespace included; case does not matter) - e.g.
`"zones": [ { "label": "Contact Points", "objects": ["ssot__ContactPointEmail__dlm", "ssot__ContactPointPhone__dlm"] } ]`.
The converter draws each zone as a column that OWNS its members (both `embeds[]` and `parent` set). A name that
matches no `objects` entry is listed under `warnings` on stderr and that object stays loose, and a zone that
matches nothing is not drawn. The summary's `zones N` counts the zones DRAWN: compare it with your `zones` array.
Do not add zones by editing diagram.json afterwards; if you must, set both sides on every child.

#### Access posture: OWD + record-volume badges

An ERD says how objects relate. It does not say **who can see them** or **how much is in them** - and those are
usually the next two questions in an architecture review. Two optional flags add both as badges above each card,
plus a key explaining the colour ramp.

**Add them when the user asks about sharing, access, security, data volume, or "how big is this org" - and offer
them when the ERD is for a review, an audit, or a migration.** Do not add them to every diagram by reflex: they
are a second layer of meaning on the same cards, and a plain schema diagram is cleaner without them.

```bash
# OWD - ONE query for every object
sf data query -o <org> -t --json -q "SELECT QualifiedApiName, InternalSharingModel, ExternalSharingModel \
   FROM EntityDefinition WHERE QualifiedApiName IN ('Account','Contact','Opportunity')" > owd.json

# Record counts - ONE REST call for every object
sf api request rest "/services/data/v67.0/limits/recordCount?sObjects=Account,Contact,Opportunity" -o <org> > vol.json

node scripts/org-to-selection.mjs fields.csv --max-fields 25 --owd owd.json --volume vol.json \
  --title "Sales Core" > selection.json
node scripts/objects-to-diagramforce.mjs selection.json diagram.json
```

Both flags take the **raw** response - do not reshape it. Each is independent; pass either, both, or neither.
Objects missing from a payload get no badge and are **named on stderr** - relay that, because a missing badge and
a missing OWD look identical on the canvas.

`limits/recordCount` reads the org's storage stats and counts every row. `SELECT COUNT() FROM <object>` respects
sharing and any filter you write, so the two disagree where that matters - on `User` they differed by 72 in the
org this was built against (185 stored vs 113 queried), because the stored count includes inactive and
integration users. When the user wants the queried number, run the counts yourself and pass a plain
`{"Account": 92, "Contact": 144}` map to `--volume` instead.

The badge colour is the **internal** sharing model, on a green -> red exposure ramp (`Private` is the org sharing
nothing by default, `FullAccess` is every user already holding the record). `ControlledBy...` sits **off** the
ramp in indigo, because access there is inherited from a parent record rather than granted at org level. The
external community/portal model is appended only where it differs. The record count is deliberately grey - a row
count is data, not a judgement.

#### Authoring the badges by hand

Writing the selection yourself? Put `sharing` and `records` on the object and the converter does the rest -
colour, width, right-alignment, the key. **Do not hand-pick badge colours or hand-place the key.**

```json
{ "name": "Account", "label": "Account",
  "sharing": { "internal": "ReadWrite", "external": "Read" }, "records": 92,
  "fields": [ ... ] }
```

`sharing.internal` is `EntityDefinition.InternalSharingModel`: `Private`, `Read`, `ReadSelect`, `ReadWrite`,
`ReadWriteTransfer`, `FullAccess`, or any `ControlledBy...` value. `external` and `records` are optional. A value
the converter does not recognise is still drawn - in the neutral grey, with a warning naming it.

**Never put the OWD on the card itself.** `objectName`, `attrs.headerLabel.text` and `fields[]` are the object's
identity and its schema: the properties panel, the table view and the CSV export all key off them, so "Account
(Private)" or a fake `OWD` field corrupts a round-trip that has to stay lossless. The badge is a separate
`df.Pill` cell for exactly that reason - which also means the reader can move, recolour or delete it.

**Data Cloud** works the same way with DMOs instead of the CSV. ONE GET returns every DMO with its fields, primary
keys and relationships (186 DMOs, 780 KB on an SDO), and `--only` picks the ones to draw:
```bash
sf api request rest "/services/data/v64.0/ssot/metadata?entityType=DataModelObject" -o <org> > dmos.json
node scripts/org-to-selection.mjs dmos.json --only ssot__Individual__dlm,ssot__ContactPointEmail__dlm --max-fields 25 > selection.json
```
Always pass `--only`: without it every DMO in the org is drawn. Pick the DMOs from the user's words, and add the ones
a relationship joins to them when the user asks for "related" objects; the script names how many relationships point
at DMOs not picked. `entityName=<one DMO>` narrows the GET to one DMO; a comma-separated list fails.

The older route still works: ONE GET per DMO definition plus its `/relationships?limit=500` page (a definition
carries no relationships, and that endpoint's `nextPageUrl` points back at the page it came from), passed together.
A one-to-one relationship draws with a bar at both ends.

**A Data 360 SEMANTIC MODEL** (the analytics model Tableau Next queries) is the same route on one model's GET. Its
objects are DMOs whose fields are the model's dimensions (their data type) and measures (`Measure (Sum)`), its logical
views draw as cards of the fields their joins name, and its joins draw with their own ends: many-to-one, many-to-many
(a crow's foot at both) and one-to-one (a bar at both). Many of those joins are not DMO relationships at all (31 of
the 71 in an SDO's C360 model repeat one), so when the user asks how a model joins its data, this is the source, not
the DMO metadata. Keys come from the joins (the API marks none). `--only` takes the model's object API names:
```bash
sf api request rest "/services/data/v65.0/ssot/semantic/models" -o <org>                 # the models' API names
sf api request rest "/services/data/v65.0/ssot/semantic/models/<apiName>" -o <org> > model.json
node scripts/org-to-selection.mjs model.json --only Opportunity,Account,Account_Contact --max-fields 25 > selection.json
```
A mid-size model is 30 or more cards and 70 lines, too dense for one screen: pick the objects the user's question is
about, as for DMOs. One semantic model at a time, never mixed with DMO files. The app's Load dialog takes the same
response (the Data 360 semantic model card) and asks which objects to draw.

**The same model's METRICS** draw as lineage (a `datamapping`): each metric traced through the calculated fields it
is built on to the object fields they read, every line carrying the formula or the filter (a constant field such as
`1` counts what its filter keeps). Use it when the user asks how a KPI is calculated or what a metric depends on:
```bash
node scripts/metrics-to-diagramforce.mjs --org <org> --model <apiName> --list         # the model's metrics
node scripts/metrics-to-diagramforce.mjs model.json lineage.json --match "email"      # or --metric <name>, repeatable
```
Pick metrics for any model past a couple of dozen (a 171-metric model draws 750 lines). The Table view of the result
lists every line's formula, which is the metric definitions as a sheet.

### Data Cloud field mappings → a `datamapping` diagram

`ObjectSourceTargetMap` metadata carries the object pairs, the field pairs and the formulas in one retrieve.
The Connect API (`/ssot/data-model-object-mappings`) returns the same pairs but has nowhere to put the formula
detail, and is GET-by-name - so the retrieve is the one to use.

```bash
# a retrieve must run inside a Salesforce project folder - make a throwaway one if the user has none
sf project generate -n df-pull && cd df-pull
sf project retrieve start -o <org> -m "ObjectSourceTargetMap:*"
node scripts/mappings-to-diagramforce.mjs force-app/main/default/objectSourceTargetMaps \
  --only Contact_Home --org <org> --title "Contact_Home mappings" > diagram.json
node scripts/validate-diagram.mjs diagram.json
```

The script reads each file the way the app's Paste does: a file holding several concatenated maps counts as several
maps, the same map twice counts once, and a file cut off before its closing tag stops the run with that file's name
and "Retrieve the file again." Retrieve it again; do not hand-edit the XML to close it, or the diagram loses whatever
the cut removed.

Pass `--org <alias>` when you have one: it fetches each DLO's and DMO's **category** (Profile / Engagement /
Other) from `/ssot/metadata` in two GETs and stamps it on the cards, the way the official templates categorise
theirs. No org reachable? `--categories metadata.json` accepts a saved copy of the same payload. Either way a
failure is a silent no-op - cards simply stay uncategorised for the user to set. The app's picklist is exactly
Profile / Engagement / Other - an org (or a screenshot) may say `Related` or `Segment_Membership`, and both
normalise to **Other** (AccountContact, Salesforce's standard Related-category DMO, is hand-set to Other in
the official template). Only DLO and DMO cards carry `category`; Source and Data Stream cards OMIT the key
entirely - do not invent one when you author by hand.

`--org` also draws the **Source lane from org fact**: `/ssot/data-streams` states the real chain
(`connectorDetails.sourceObject` -> stream -> `dataLakeObjectInfo.name`), so each stream card states its
actual origin as its FIRST row - a details row like **"Source: Prospect (SalesforceDotCom_Home)"** (or
**"Source: via &lt;connector&gt;"** when the org names the pipe but no object). No org reachable?
`--streams data-streams.json` accepts a saved copy (one page or an array of pages - **follow `nextPageUrl`
when you save it yourself**; the endpoint's offset paging is 1-indexed and SKIPS, so only the nextPageUrl
chain is complete). An **Ingestion API** stream has no connector detail in the org, so its card keeps its
real name plus an "(Ingestion API)" note and gets NO invented source row. **Relay the stderr mode line to
the user**: it says whether the Source lane was drawn from ORG FACT or named by NAME-MATCHING over the
mapping metadata - without a stream payload the lane shows the stream's own name wearing a Source caption,
which looks authoritative while being unverified. On the one-GET Connect path this same flag is what creates
the Source lane at all (that payload carries no ingest maps), with the stream minted carrying just its
"Source: …" row and the stream -> DLO chain drawn as object edges.

The metadata path also draws the owner-convention **formula input connectors**: a formula that reads source
data (`sourceField['X']` in its expression) gets a left-to-left connector from each referenced source field
row into its formula row; static formulas get none. A formula that reads ANOTHER formula's output
(`formulaField['X']`) gets a **chain** connector between two rows of the SAME Formulas card - drawn only when
the referenced name IS a formula row on that card (a `formulaField` ref to a directly-mapped column is left
undrawn and counted on the stderr report; resolving it would assert semantics the metadata does not state).
Draw the same conventions when you author by hand: one plain `Standard` mapping link per referenced source
field, from the source row's LEFT port to the formula row's LEFT port (`field-left-<fid>` at BOTH ends, so
the link runs down the shared column edge), and set NO `expressionRule` on it - the expression already rides
the companion's Formula link; a formula-to-formula chain uses the same link shape with both ends on the ONE
card (the router loops it off the left edge). A static formula reads no source data, so it gets no input
connector at all.

There is a second, lighter source the same script accepts - **one GET**, DMO-scoped, so it needs no `--only`:

```bash
sf api request rest "/services/data/v67.0/ssot/data-model-object-mappings?dmoDeveloperName=ssot__Individual__dlm" \
  -o <org> > mappings.json
node scripts/mappings-to-diagramforce.mjs mappings.json > diagram.json
```

Prefer the retrieve when you can: the Connect response carries only the object and field pairs, so it produces
no Formula companion cards and no Expression / Rule values (~5% of field rows in a real org). Reach for the GET
when the user cannot authenticate the CLI against the org, or already has the response in hand - and tell them
what it left out. **The user can also paste that same response straight into the app** (Load ->
Paste), which is often faster than involving you at all - say so rather than making them round-trip through a
file.

`--only` matches either side of a mapping, and **you will need it.** Measured on a real Data Cloud org: 154
object mappings, 3661 field mappings, one DLO fanning out to 7 DMOs. That is 3695 cells against a
`MAX_CELL_COUNT` of 2000 - the script refuses rather than emitting something the app cannot open. Pick the
objects the diagram is ABOUT.

Two things to tell the user when you hand it over:

- **The suffix tells you the layer - and the Data Stream zone is not a column.** A suffix-less name is a
  source object (DSO) and sits in the **Source** layer; `__dll` is a DLO, `__dlm` a DMO. The **Data Stream**
  zone holds ONLY what the stream itself adds - the formulas companion card - and it shares the Source column,
  stacked about 56px below the Source zone, never a lane of its own. A DLO is one card, whether it is acting
  as a source or a target. Follow the same placement when you author a `datamapping` by hand - the spec's
  Data Mapping section prescribes it.
- **Formula mappings have no source field** (153 of 153 in the org this was built against), so each source
  object that has them gets a **"&lt;name&gt; Formulas"** companion card, feeding real
  `mappingType: "Formula"` links. That gives the formula the connector's **F** badge plus the **Expression /
  Rule** column in the Table view. A companion card is NOT an object in the org - say so when you hand the diagram over.
- **The stream's origin is a details row ON the stream card, and only when you actually know it.** When you
  author by hand, follow the converter's fact-mode convention: the true source - object plus connector, e.g.
  "Source: Prospect (SalesforceDotCom_Home)", "Source: via &lt;connector&gt;" when only the pipe is known, or
  the source system name the user gave you - is the stream card's FIRST field row, with `label` and `apiName`
  both the full string, `"type": ""` and `"keyType": null`. Do NOT draw the origin as a separate header-only
  card with an edge into the stream: an empty box plus an arrow says no more than the row does (that form was
  built and removed on owner review - "What value does empty object give?"). And do NOT invent an origin for
  an Ingestion API stream - the org itself cannot name what calls the API, so the honest form is the stream
  card alone captioned "&lt;name&gt; (Ingestion API)", with no "Source:" row.

### Field lineage outside Data Cloud (ETL, warehouse, SQL)

A lineage of any other pipeline is a `datamapping` diagram too - not a `datamodel`, which has no field-to-field
mapping link, no transform type and no expression. There is no converter for it: author it from the spec's
**Generating Data Mapping and Lineage Diagrams** section, whose worked example **6b** is a Raw -> Staging -> Mart
lineage to copy. The parts that differ from a Data Cloud mapping:

- One generic **Layer** zone per layer: an `sf.Zone` with NO `layerStage`, its label the layer name, its accent one
  palette colour per layer (blue, orange, green, ...).
- No `category` on any card, and each system's own type spellings (`varchar(255)`, `timestamp`, `numeric(12,2)`).
- `mappingType` is `Standard` for a straight copy and `Formula` for anything else, with the SQL or the rule in
  `expressionRule`. A target computed from several columns gets one link from each, all carrying the same expression.
  `Streaming Transform`, `Batch Transform` and `Calculated Insight` are Data Cloud terms; do not use them here.

In the app, Auto Layout gives each generic layer its own column in the order the mappings run, so a lineage you lay
out by the spec's lane geometry stays where you put it.

### Data Cloud DATA GRAPHS

A data graph is a TREE - one primary DMO with related objects hanging off it, each with their own - so it
becomes a Data Model diagram laid out by DEPTH: a column per level, the primary object on the left, a crow's
foot at every child end (every edge is to-many by construction).

```bash
# what the org has
sf api request rest /services/data/v64.0/ssot/data-graphs/metadata -o <org>
# one graph, by DeveloperName
node scripts/datagraph-to-diagramforce.mjs --org <org> --name Profile diagram.json
node scripts/validate-diagram.mjs diagram.json
```

**Two input shapes, and the difference is worth telling the user about.** The DEFINITION above carries real
object and field labels, field types, and which columns are keys. The PREVIEW payload - what Data Cloud shows
under **Data Graphs -> Preview**, which a user can copy with no API access at all - carries none of that: names
are derived from the API names and keys from naming convention. Both work:

```bash
node scripts/datagraph-to-diagramforce.mjs preview.json diagram.json --root UnifiedIndividual__dlm
```

A preview's repeated array entries are sample ROWS of one object, not several objects, so they are merged into
one card - and merged across ALL rows, because a preview omits nulls and row 1 is therefore not the schema.

A definition also gets **two things a preview cannot give**, and both are simply absent for a paste rather than
faked: a **facts card** beside the tree (type, status, data space, primary object, refresh schedules, real-time
and caching flags, Id / Values DMO, dates, version - rows with nothing to say are omitted), and a **join label
on every edge** (`ssot__Id__c = UnifiedRecordId__c`), read from each related object's `path[]`. Tell the user
which of the two they are looking at.
**The user can paste either shape straight into the app** (Load -> Paste, which has its own Data Graph
card) - say so rather than making them round-trip through a file.

### Salesforce ROLE HIERARCHY

One `UserRole` query becomes an `org` diagram: a card per role, top-down from the top roles, siblings in
alphabetical order as Setup lists them. The `Users` subquery puts the ACTIVE holder on each card - the holder's
name, "N users" when several share the role, or a dashed "Vacant" card when nobody holds it. Portal roles
(`PortalType` Partner / CustomerPortal) are skipped by default: an org creates three per portal account.

```bash
# fetches with the CLI's own auth - a read-only SELECT
node scripts/roles-to-diagramforce.mjs --org <org> roles.json
# or from a saved query result
sf data query --query "SELECT Id, Name, DeveloperName, ParentRoleId, PortalType, (SELECT Name FROM Users WHERE IsActive = true) FROM UserRole" --json -o <org> > q.json
node scripts/roles-to-diagramforce.mjs q.json roles.json
node scripts/validate-diagram.mjs roles.json
```

**A whole org is WIDE** - the SDO's 68 internal roles draw about 14,000px across, because a top-down chart is as wide
as its leaves. When the script says so, offer one branch: `--root <DeveloperName>` (or the role's Name or Id)
draws that role and everything under it. `--include-portal` keeps portal roles; `--title` names the diagram.
Without the `Users` subquery the cards carry roles only - no holders and no vacancies - and the script says so.
**The user can paste the query result straight into the app** (Load -> Paste has a Role hierarchy card with the
same portal checkbox) - say so rather than making them round-trip through a file.

### CONTEXT DEFINITIONS (Revenue Cloud, Industries Context Service)

A context definition's mappings become a `datamapping` diagram: the objects a mapping reads in the Source layer, the
context nodes in a "Context Definition" layer with each attribute's tags in the type column, one connector per attribute
mapping. One GET carries the whole definition; pick the mappings with `--list` first, and pass several to show every
object that feeds an attribute (Quote and Order into the same sales transaction):

```bash
sf api request rest "/services/data/v64.0/connect/context-definitions" -o <org>        # which definitions exist
sf api request rest "/services/data/v64.0/connect/context-definitions/SalesTransactionContext__stdctx" -o <org> > ctx.json
node scripts/context-to-diagramforce.mjs ctx.json --list
node scripts/context-to-diagramforce.mjs ctx.json diagram.json --mappings QuoteEntitiesMapping,OrderEntitiesMapping
node scripts/validate-diagram.mjs diagram.json
```

With no `--mappings` it draws the definition's default mapping. The same response pastes into the app's **Load** dialog,
which asks which mappings to draw.

### DATA 360 BATCH TRANSFORMS

A batch data transform becomes a `flow` diagram: a card per step (`df.FlowDt*`: Input, Filter, Transform, Append, Join,
Aggregate, Update, Output) laid out as on the transform canvas, left to right, each card holding its settings (filter
conditions, formulas, join keys, aggregations, the output's write mode). One GET carries the whole transform:

```bash
sf api request rest "/services/data/v64.0/ssot/data-transforms" -o <org>              # which transforms exist
sf api request rest "/services/data/v64.0/ssot/data-transforms/<name>" -o <org> > tx.json
node scripts/transform-to-diagramforce.mjs tx.json diagram.json
node scripts/validate-diagram.mjs diagram.json
```

Only BATCH transforms draw: a STREAMING one is SQL, and a system one (`cdp_sys_...`, `STL_HIDDEN`) has no steps; the
script says which. The same response pastes into the app's **Load** dialog (the Data 360 transform card).

### AGENTFORCE AGENTS (the agent map)

Agents become an `architecture` diagram: each agent (left), a frame per topic holding its actions (middle), and each
custom target an action calls - a flow, an Apex class, a prompt template, a retriever - as one box on the right, however
many actions call it. Standard platform actions get no box. Two inputs:

```bash
# Every agent, from one query (custom targets come back as record ids; asset-library topics are not in it)
node scripts/agents-to-diagramforce.mjs --org <org> diagram.json [--agent <AgentApiName>]...
# One agent, every target by name: retrieve it, with its asset-library topics and actions, into a project folder
sf project retrieve start -o <org> -m "GenAiPlannerBundle:<AgentApiName>" -m "GenAiPlugin:*" -m "GenAiFunction:*"
node scripts/agents-to-diagramforce.mjs force-app diagram.json --agent <AgentApiName>
node scripts/validate-diagram.mjs diagram.json
```

Prefer the retrieve when the user asks about one agent: it names every flow, Apex class and prompt template, and draws
the topics the agent links from the asset library with their actions. The query is for a whole-org overview. A saved
query result (`sf data query --json`) or a single `.genAiPlannerBundle` file works as the input too, and both paste
into the app's **Load** dialog (the Agentforce agents card), which asks which agents to draw.

### DATA 360 LATENCY (when a new record is usable)

"How long until a new lead can be used in Marketing Cloud?" becomes a `gantt` hour view: the data stream the record
arrives through, identity resolution, calculated insights, a segment and its activation, each repeating on its schedule
in the org, and the record's path through the first run of each, ending at a "Usable" milestone (see **Data latency
timeline** in the spec). Five read-only GETs carry it; list the choices first, then pick the path:

```bash
node scripts/latency-to-diagramforce.mjs --org <org> --list
node scripts/latency-to-diagramforce.mjs --org <org> diagram.json --stream <DataStream> [--ruleset <rulesetId>] \
  [--insight <Insight__cio>]... --segment <Segment> --activation <Activation> --arrive 2026-12-07T10:15
node scripts/validate-diagram.mjs diagram.json
```

A stage the org does not run (a segment that doesn't refresh, a ruleset that does not run automatically) stops the
path there and the script says so: that IS the answer for that org. To show the rest, ask the user before assuming,
then pass `--assume segment=720` (minutes; `stream`, `ruleset`, `insight` or `segment`). Identity resolution has no run
time in the API: `--ruleset-at HH:MM` sets the assumed hour (03:00 by default). The five responses saved one after
another work as the input too, and paste into the app's **Load** dialog (the Data 360 latency card), which asks for
the path in a form.

### One retrieve, two importers

The Flow and mapping importers both read what `sf project retrieve` writes, so a single pull covers both
(inside a project folder, as above):

```bash
sf project retrieve start -o <org> -m "Flow:*" -m "ObjectSourceTargetMap:*"
node scripts/flow-to-diagramforce.mjs force-app/main/default/flows/My_Flow.flow-meta.xml flow.json
node scripts/mappings-to-diagramforce.mjs force-app/main/default/objectSourceTargetMaps --only <dlo> > map.json
```

Core objects are the exception - they are a QUERY, not a retrieve (`FieldDefinition` via `sf data query`), and
they still go through `org-to-selection.mjs` first because which objects and fields belong is a judgement.

## Examples

**Example 1**
Input: "We push Leads from a web form into Salesforce, sync them to Marketing Cloud via MC Connect, and
mirror them to a data warehouse. Diagram it."
Output: an `architecture` diagram - a node per system (Web Form, Salesforce, Marketing Cloud, Data
Warehouse) with labeled connectors for each hop - validated clean, saved to a file, and delivered as a
one-click `#diagram=` link (it fits comfortably at this size).

**Example 2**
Input: "Map the standard Contact fields into a Data Cloud Individual DMO."
Output: a `datamapping` diagram with source and DMO DataObjects in their layer zones and field-to-field
mapping links, authored from the spec's `datamapping` section and Data 360 guidance, validated clean.

**Example 3**
Input: "Show the lineage of dim_customers: raw.customers feeds stg_customers, which feeds the mart, here is the SQL."
Output: a `datamapping` diagram with three generic Layer zones (Raw, Staging, Mart; no `layerStage`, no
`category`), one card per table with its warehouse column types, and one mapping link per column - `Standard` for a
straight copy, `Formula` with the SQL expression in `expressionRule` for the rest - validated clean.

**Example 4**
Input: "Here's the Tooling API JSON for our Case routing flow - diagram it." *(response pasted)*
Output: run `scripts/flow-to-diagramforce.mjs` on it, validate the result, then run `make-share-url.mjs`: hand
over the `#diagram=` link if it fits, otherwise the file plus the Load steps, and pass on any converter warning
(e.g. a Custom Error element shown as an Action card).
