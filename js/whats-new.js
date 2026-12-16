// What's New — a one-time overlay shown ONCE when the app updates to a newer
// RELEASE (a major or minor bump). It replaces the per-load "Version Notice"
// for minor versions (R23, v1.17.0): instead of warning on every older diagram
// that loads fine, the app tells the user — once — what changed in the update.
//
// Gate: localStorage `df_whats_new_seen` holds the last RELEASE whose changelog
// the user has acknowledged. A brand-new browser (no key) is silently recorded
// and shown nothing — first-run onboarding is the walkthrough's job, not this.
// Patch + dev-build bumps never trigger it (only major.minor is compared).

import { compareSemver } from './util.js?v=1.30.2';
import { buildModal } from './feedback.js?v=1.30.2';

const SEEN_KEY = 'df_whats_new_seen';

// Changelog — newest first, ONE entry per RELEASE (major/minor). Each highlight
// references a sprite symbol available at runtime: `icon-gdrive` is inlined in
// index.html, the rest (share_link / clock / layers / open_folder / palette /
// brush …) are SLDS icons registered by icons.js. `text` is trusted inline HTML
// (authored, not user input), so keep it to <strong>.
export const WHATS_NEW = [
  // 1.30.0 - approved by the owner (2026-12-09), rewritten to the owner's own writing style the same day. Order: semantic
  // models first (owner), then the Gantt relative axis, then the Venn set operations as Fill from SQL's one new
  // capability (the Joins box, overlap font size and tint moved into the grouped point). The smaller changes form ONE
  // grouped point with children (owner: "a grouped multiple fixes and improvements point to show this release as a
  // sweeping update"), so this entry names fixes, unlike the 1.26.0 rule. "Over a dozen": the children list 18
  // changes. The plugin line names the marketplace first. Left out: the Container header colour, the sequence lane
  // load fix, the Note outline, the New Diagram tiles, Fill from SQL in both modes, two-line Gantt bar labels.
  {
    version: '1.30.0',
    title: "What's new in Diagramforce",
    intro: 'Data 360 semantic models as diagrams, Gantt plans in days instead of dates, Venns for UNION, INTERSECT and EXCEPT, and over a dozen smaller improvements and fixes.',
    highlights: [
      { icon: 'data_model', text: '<strong>Draw your Data 360 semantic models.</strong> Paste a semantic model into Load and pick what to draw. The data model shows its objects, logical views and the joins between them. The metric lineage traces each metric through its calculated fields to the object fields it reads. Every line carries its formula or filter. Load shows the request to copy.' },
      { icon: 'date_time', text: '<strong>Plan in days, not dates.</strong> Switch a Gantt timeline\'s Axis from Dates to 1, 2, 3. The columns then count from the start - Day 1, Week 1 or Month 1, depending on the view. It fits an onboarding, a warm-up or any plan that has no start date yet.' },
      { icon: 'join', text: '<strong>Venns for UNION, INTERSECT and EXCEPT.</strong> Paste a query that combines two to four SELECTs into Fill from SQL. Each SELECT becomes one set, named after its table. The Venn then highlights the rows the whole query returns.' },
      { icon: 'settings', text: '<strong>Over a dozen smaller improvements and fixes.</strong>', children: [
        { icon: 'palette', text: '<strong>Cards.</strong> A card\'s title now starts beside its icon. Pick a fill and the border takes the same colour. Text on a coloured card turns white if white is easier to read.' },
        { icon: 'merge', text: '<strong>Connectors.</strong> Two shapes close together get one straight arrow between them. A Pill placed on a connector sits on the line instead of pushing it aside. A label you placed beside its line stays at that distance, even when it has to move. A Legend key can now be a line (solid, dashed or dotted, with or without an arrow) to explain your connector styles.' },
        { icon: 'formula', text: '<strong>Venns.</strong> The Joins box keeps your spacing (aligned SQL stays aligned) and prints SQL keywords in bold. Overlap labels take their own font size, and Tint sets how strong the set colours are.' },
        { icon: 'image', text: '<strong>Exports.</strong> Text in exported images no longer sits a few pixels low. Venns keep their hatching. Images the Claude plugin renders keep their dashed and dotted lines.' },
        { icon: 'check', text: '<strong>Fixes.</strong> Undo now covers every side panel setting, including a Venn\'s Joins box and a Legend key. A card shows every description line it has room for. A Mermaid import is saved as soon as it opens. One-to-one relationships between Data 360 objects now appear.' },
      ] },
      { icon: 'icon-claude', text: '<strong>Update the Claude plugin.</strong> It now maps Data 360 semantic models and their metrics straight from your org, and can draw plans in days. If you installed it from the marketplace, update it there. If you uploaded it, download the new file from Help &gt; Diagram with AI and upload it under Plugins &gt; Add &gt; Upload plugin, where it replaces the old one.' },
    ],
  },
  // 1.29.0 - approved by the owner (2026-12-04). Order: the menus first (owner, 2026-12-04: "not the most important
  // change, but it's with the impact on everyone and their workflows"), so that point ORIENTS rather than sells: what
  // moved and where to look. Label colours and org-chart trunks left it for that reason. Then comments (they serve every diagram type), Data 360 latency (the
  // headline Data 360 feature, with the Gantt hour view, repeating bars and the template in one line), Agentforce
  // agents, SQL queries and calculated insights in ONE line (the insight route IS the SQL route), then the plugin update. The plugin line names the upload because Help leads with it since
  // 2026-12-01. The 1.28 entry told users to add the marketplace. Left out: fixes (the 1.26.0 rule: elements dated
  // before a Gantt axis, comments loaded from JSON, four-table Venn names), the Help marketplace hint, Playwright.
  {
    version: '1.29.0',
    title: "What's new in Diagramforce",
    intro: 'Reworked menus, comments on any diagram, a timeline of when a new Data 360 record is usable, and three new imports: Agentforce agents, SQL queries and Data 360 calculated insights.',
    highlights: [
      { icon: 'layout', text: '<strong>A new menu layout.</strong> The right-click, tab and View menus look different. The actions you use most sit as tiles at the top, and everything else in labelled sections below, such as Clone, Group, Style, Order and Size, with Delete always last. Inside a section an option shows a short word, so Send to Back reads To back under Order. Hover any option for its full name, a one-line description and its keyboard shortcut.' },
      { icon: 'comments', text: '<strong>Comment on any shape or connector.</strong> Right-click it and choose Add comment. A comment sits beside what it is about, joined by a line, moves with it and carries your name and the date. Reply to it, resolve the thread when it is done, and open View &gt; All Comments to go through every thread. Select a shape and its comments stand out while the others fade. View &gt; Show Comments hides them all, in exports and share links too.' },
      { icon: 'clock', text: '<strong>See when a new Data 360 record is usable.</strong> Paste five lists from your org into Load: data streams, identity resolution rulesets, calculated insights, segments and activations. Pick the path a record takes and when it is created. You get a timeline in hours: each job repeating on its schedule in the org, the run that picks the record up at each step, and the moment it is usable, or the job that never runs on its own. The Data 360 Latency Timeline template shows the idea, and every Gantt chart gains an hour view and bars that repeat on a schedule.' },
      { icon: 'bot', text: '<strong>Map your Agentforce agents.</strong> One request returns every agent with its topics and their instructions, its actions, and the Apex classes and flows they call. Paste it into Load and pick the agents. Each becomes a map of its topics, their actions and what each action calls, drawn once however many actions share it. One agent\'s retrieved metadata file works too.' },
      { icon: 'join', text: '<strong>SQL queries and calculated insights as lineage.</strong> Paste a SELECT from a Marketing Cloud Query Activity, Data 360 or a warehouse into Load, or your Data 360 calculated insights. You get a card per table with the columns the query reads, each result column traced to its sources, and a Venn of the rows the joins return. Venns now take four tables, show what the WHERE removes and fill themselves from a pasted query.' },
      { icon: 'icon-claude', text: '<strong>Update the Claude plugin.</strong> It now maps Agentforce agents and Data 360 latency straight from your org, and draws comments and hour-by-hour timelines. Download it from Help &gt; Diagram with AI and upload it in Claude under Plugins &gt; Add &gt; Upload plugin: it replaces the old one. If you installed it from the marketplace, update it there.' },
    ],
  },
  // 1.28.0 - DRAFT for owner review (2026-11-29). Covers 1.27.1-1.27.3 and 1.28.0. Owner calls: objects in the Load
  // dialog (Lucidchart's Salesforce import is objects only, on its Enterprise plan), the read-only embed and Context
  // Definitions in the same release so it stands with the earlier ones; then the Claude plugin. Left out: the Venn
  // refit (owner, 2026-11-29: not worth a line), the first-visit overlay fix (a new user never sees the difference), the
  // Data Mapping header fix and the Cmd+B line fix (fixes, the 1.26.0 rule). "Data 360" is Salesforce's current name
  // (owner); the Load dialog still says Data Cloud. The plugin line says nothing about the Claude plugin directory until the listing
  // is approved. The embed works on other sites since the owner's Cloudflare rule skipped ?embed (2026-11-29). Data Cloud
  // DMOs, the live Drive embed and the plugin's embed code joined the draft the same day (owner). Data 360 transforms
  // shipped in 1.28.2 and join this entry, so whoever updates from 1.27 hears of them; 1.28.1 users get no overlay.
  {
    version: '1.28.0',
    title: "What's new in Diagramforce",
    intro: 'One paste turns your Salesforce objects, Data 360 data model objects or context definitions into a diagram. Diagrams now embed in any page, and Diagramforce is a Claude plugin.',
    highlights: [
      { icon: 'database', text: '<strong>Draw your objects as a data model.</strong> Run one query that names your objects, with the Salesforce CLI or in Workbench, and paste the result into Load. You get a card per object with its keys marked and a line for each lookup between them. Choose how much each card shows: keys only, the top 25 fields, or all of them. Load shows the query to copy.' },
      { icon: 'relate', text: '<strong>Data 360 data model objects, with their relationships.</strong> One request returns every data model object in your org with its keys and relationships. Paste it into Load and pick the objects you want: Add related brings in the ones linked to your pick. Each card shows keys only, the top 25 fields, or all of them.' },
      { icon: 'data_mapping', text: '<strong>Context definitions as Data Mapping diagrams.</strong> Paste one context definition from Revenue Cloud or Industries into Load and pick its mappings. You see the objects each mapping reads, the context nodes with every attribute\'s tags, and a connector for each attribute mapping. Pick Quote and Order together to see every object that feeds an attribute.' },
      { icon: 'flow', text: '<strong>Data 360 transforms as diagrams.</strong> Paste one batch data transform into Load and see it as on the transform canvas: inputs, filters, transforms, appends, joins, aggregates and outputs, each card holding its settings, from filter conditions to join keys. The Flow stencil has the same cards, so you can sketch a transform before you build it.' },
      { icon: 'share_link', text: '<strong>Embed a diagram in any page.</strong> Share now copies an embed code: a read-only view for Notion, Confluence, SharePoint or your own site. It shows the diagram alone, fitted to its frame, and anyone can open it in Diagramforce. Nothing is uploaded: the diagram travels inside the code. A diagram you share publicly from Google Drive can also get a live embed, which always shows the latest version.' },
      { icon: 'icon-claude', text: '<strong>Diagramforce is now a Claude plugin, with its own marketplace.</strong> Claude turned skills into plugins. In Claude, open Plugins &gt; Add &gt; Add marketplace, enter MateuszDabrowski/claude and install Diagramforce. The marketplace always holds the latest release, so there is no file to download. Help &gt; Diagram with AI has the steps. Ask it for an embed and it hands back the code for the page you are writing.' },
    ],
  },
  // 1.27.0 - covers EVERYTHING since the 1.26.0 entry: the 1.26.2-1.26.10 patches (never announced - the overlay
  // fires on major/minor only) and 1.27.0: the Venn shape, connector Highlight State as a band, Pills above
  // connectors. Owner calls (2026-11-08): ship as a minor so the patches can be announced, with df.Venn in it so the
  // release has something truly new, and lead with it; then the Claude skill and spec, whose gains since 1.26.0 the
  // owner rates the biggest in day-to-day use; the display and Auto Layout gains (labels, routing, data model join
  // lanes) as ONE point, snapping kept apart as an editing change; every highlight in plain words. Left out: fixes, the Slot changes (the 1.26.0 rule), the
  // newer-release load hold, the SQL Studio Auto Layout offer, the rebuilt templates and the Edit Fields rename.
  {
    version: '1.27.0',
    title: "What's new in Diagramforce",
    intro: 'A Venn shape that draws SQL joins, a much better Claude skill, change marks that never hide what a connector means, quick trips between a diagram and its Table view, and clearer layouts.',
    highlights: [
      { icon: 'join', text: '<strong>Venn diagrams for SQL joins and overlapping sets.</strong> Add a Venn from Generic Shapes and choose what it shows. Join result: name two or three tables, pick a join such as LEFT JOIN, and the rows the join returns light up. Overlaps: name the things you compare, label what they have in common, and click any area to highlight it. Labels shrink to fit, and a double-click on any part of the Venn edits its words.' },
      { icon: 'icon-claude', text: '<strong>A much better Claude skill - update yours.</strong> The Claude skill and the spec it writes from had their biggest round of work yet. Diagrams Claude draws come out tidier: fan-outs leave from one side, labels stay off other lines, and each level sits on one row. Salesforce Flows convert with fewer gaps, data models link each foreign key to the right row, and Claude can now draw Venns and mark what changed on a Flow. Replace the skill in your Claude account with the latest one to get all of it. <a href="https://github.com/MateuszDabrowski/diagramforce/tree/main/claude-plugin/diagramforce" target="_blank" rel="noopener">Get the skill</a>.' },
      { icon: 'change_request', text: '<strong>Mark changes on any connector.</strong> Highlight State (Added, Changed, Removed, Deferred) now shows on Flow connectors, Gantt dependencies and sequence messages as a coloured band behind the line. The line keeps its own colour and style, so a Fault still looks like a Fault and a reply still looks like a reply. Pills now always sit on top of connectors, so a label on a line is never crossed out by it.' },
      { icon: 'table', text: '<strong>Move between the diagram and the Table view.</strong> In the Table view of a data model or data mapping, each row has a button that takes you to that object or connector on the canvas. On the canvas, Show in Table view on an object or connector takes you back to its rows. A Flow\'s Table view now also lists the records it reads, its screen components and its orchestration steps.' },
      { icon: 'layout', text: '<strong>Clearer diagrams and smarter Auto Layout.</strong> On architecture, process and org diagrams, connector labels slide along their own line to a clear spot instead of covering another line or label, and a label you moved stays where you put it. Connectors of the same colour from different shapes no longer run on top of each other. On data models, each join field gets its own lane, Auto Layout puts the most connected object in the middle, and Diagramforce offers once to give each join field its own colour.' },
      { icon: 'merge', text: '<strong>Snap to even spacing.</strong> While you drag a shape, it snaps into place when the gaps to its neighbours are equal, not only when their edges line up. Hold Option (Alt) to place it freely.' },
    ],
  },
  // 1.26.0 - covers EVERYTHING since 1.25.0: the 1.25.1-1.25.9 patches (never announced - the overlay fires on
  // major/minor only) and the 2026-10-15 full review. Owner calls at the cut (2026-10-15): connectors, Auto Layout,
  // Data Mapping for any pipeline, the skill's layout checks and the inclusive Gantt End Date. Left out: the
  // interface animations (a good change, not a highlight), the ~300 review fixes, the Slot changes (the release
  // check is untested in the real app), the update-reload toast, the per-tab Drive name, Help's Tabs group, labels
  // placed on open and the Mermaid ER layout. The speed figure is the router benchmark's worst case.
  // 1.26.0 never reached production, so 1.26.1 is where users first see this entry (the overlay keys on major.minor):
  // owner call at the 1.26.1 cut (2026-10-16) - add the device-only mark and the join lanes, the visible 1.26.1 work.
  {
    version: '1.26.0',
    title: "What's new in Diagramforce",
    intro: 'Connectors that read at a glance, an Auto Layout that tidies more of the canvas, and Data Mapping for any data pipeline. Plus a Claude skill that checks its own layout, and a heads-up for diagrams that live only on this device.',
    highlights: [
      { icon: 'merge', text: '<strong>Connectors that read at a glance.</strong> Links leaving one shape share a single trunk and split near their targets, on architecture, process and data model diagrams. Links of different colours or styles never run on top of each other, even with Distributed Connectors off. Large diagrams settle much faster: a 300-card test diagram went from about 40 seconds to under one.' },
      { icon: 'layout', text: '<strong>Auto Layout tidies more.</strong> Cards with no connectors are packed into a grid after the connected ones, instead of staying where they were. Shapes sitting inside a container or zone become its members first, so they move with it.' },
      { icon: 'data_mapping', text: '<strong>Data Mapping for any pipeline.</strong> Map how fields flow through any pipeline, not only Data Cloud: a warehouse\'s Raw, Staging and Mart layers, an ETL job, or a SQL view and the tables it reads. Name each layer yourself, and Auto Layout gives each one its own column in the order the data flows. Joins between source tables get their own lines, and joins on the same field share one, so you can see which fields join. The spec and the Claude skill draw lineage this way too.' },
      { icon: 'icon-claude', text: '<strong>The Claude skill checks its own layout.</strong> Its validator flags diagrams that load but read wrong: a label drawn through a connector, a fan-out too tight to draw, cards a few pixels off one grid, a frame too tight for its connectors. It tells you when diagramforce.com has a newer skill, and Data Cloud ERDs draw your org\'s object relationships. <a href="https://github.com/MateuszDabrowski/diagramforce/tree/main/claude-plugin/diagramforce" target="_blank" rel="noopener">Get the skill</a>.' },
      { icon: 'desktop', text: '<strong>Know what lives only on this device.</strong> A diagram not saved to Google Drive shows a small laptop mark on its tab, and after ten minutes of work Diagramforce offers once to save it to Drive, or to export it. Your browser can clear such diagrams after a few weeks without a visit.' },
      { icon: 'date_time', text: '<strong>Gantt End Date means the last day.</strong> A timeline\'s End Date is now the last day it draws, as you would read a plan, not the day after.' },
    ],
  },
  // 1.25.0 - Winter '27 Flow elements and the skill's image render lead, then the three features that shipped in
  // 1.24.x PATCHES and so were never announced (the overlay fires on major/minor only): role hierarchy import and
  // Flow CSV export (1.24.5), Replace current tab (1.24.7). Owner calls at the cut (2026-10-06): fixes stay out
  // (the Drive review, the Path Experiment import); the 1.24.11 system theme stays out because a new user sees it
  // straight away; one-click add and Copy diagnostics (1.24.3) stay out as chrome, the 1.24.0 rule.
  {
    version: '1.25.0',
    title: "What's new in Diagramforce",
    intro: "Flows saved in Salesforce's Winter '27 release draw with their new elements, the Claude skill turns diagrams into images, and three features that arrived quietly in the 1.24 updates.",
    highlights: [
      { icon: 'flow', text: '<strong>Winter \'27 Flow elements.</strong> Split by Date, Split by Field Value, Personalize Paths, Wait for Conditions, Apex Action and the Notify and Assign actions have their own cards, with the icons Flow Builder uses. Groups import as labelled zones around their elements.' },
      { icon: 'image', text: '<strong>Diagrams to images, no clicks.</strong> The Claude skill can now save a diagram as a PNG or SVG from Claude Code or a terminal, exactly as Save &rsaquo; Export makes it, ready for your documentation.' },
      { icon: 'org_chart', text: '<strong>Role hierarchy to an Org Chart.</strong> Run one UserRole query with the Salesforce CLI and paste the result into Load. You get a card per role, showing who holds it, how many people share it, or that it is vacant.' },
      { icon: 'replace', text: '<strong>Replace the open diagram.</strong> Tick Replace current tab in Load, or right-click a tab and choose Replace with JSON, to swap a diagram in place instead of opening a new tab.' },
      { icon: 'table', text: '<strong>Export a Flow as CSV.</strong> Save &rsaquo; Export as CSV writes a Flow diagram\'s table - every element, the fields the flow writes and each decision outcome - straight to a spreadsheet, without opening the Table view.' },
    ],
  },
  // 1.24.0 — covers EVERYTHING since 1.23.0: the 1.23.1 / 1.23.2 patches (never announced - the overlay fires on
  // major/minor only) plus the 1.23.3-1.23.7 dev builds that were bumped but never tagged, so every user-facing
  // "since" reference says 1.24.0 (never tagged, but 1.23.7 DID reach prod on 2026-09-13, deployed straight from the
  // working tree outside the tag/CI flow - users have had the features for days; a patch key never fires this
  // overlay, so it is still their first announcement). The theme, by owner brief: Diagramforce used FROM other tools - Slot, Google
  // Drive, Claude - so those three lead, in that order, each under its own mark (icon-slot / icon-gdrive /
  // icon-claude are inlined in index.html; the SLDS sprite has none of them), then the spec for everyone not on
  // Claude (owner wording, 2026-09-15). Deliberately OMITTED (owner call at
  // cut): the #new= address + PWA shortcuts (plumbing Slot uses, not a headline), 1.23.1's Auto-size-hugs-Zones
  // fix, and the tab title on its own (it is the visible half of the Slot item).
  {
    version: '1.24.0',
    title: "What's new in Diagramforce",
    intro: 'Diagramforce now works from where you already are: a tab in Slot on the Mac, a right-click in Google Drive, and a Claude skill that checks its own work harder. Plus Present for calls, and a Relationships table for data models.',
    highlights: [
      { icon: 'icon-slot', text: '<strong>Diagramforce in Slot.</strong> <a href="https://mateuszdabrowski.pl/slot/" target="_blank" rel="noopener">Slot</a> keeps every Google and Microsoft account in one native Mac app, each with its own isolated data - and Diagramforce can be a tab in it. Each account gets its own diagrams and Drive connection, and that connection stays signed in: restored when the tab opens, renewed before the token lapses. No more red icon.' },
      { icon: 'icon-gdrive', text: '<strong>Open with Diagramforce, from Google Drive.</strong> Diagramforce is a Google Workspace add-on: right-click a .dgf file in Drive and Open with Diagramforce. <a href="https://workspace.google.com/marketplace/app/diagramforce/873718407054" target="_blank" rel="noopener">Get it on the Google Marketplace</a>.' },
      { icon: 'icon-claude', text: '<strong>The Claude skill checks its work harder.</strong> Its validator now warns on what loads but reads wrong - a relationship with no crow\'s-foot, a connector on a card side with no port, a lane that owns only some of its shapes - and the bar is zero warnings. <a href="https://github.com/MateuszDabrowski/diagramforce/tree/main/claude-plugin/diagramforce" target="_blank" rel="noopener">Get the skill</a>.' },
      { icon: 'einstein', text: '<strong>Don\'t use the Claude skill?</strong> The universal LLM spec was updated too and has you covered - any model that writes JSON can draw from it. <a href="https://github.com/MateuszDabrowski/diagramforce/blob/main/DIAGRAM_JSON_SPEC.md" target="_blank" rel="noopener">Get the spec</a>.' },
      { icon: 'screen', text: '<strong>Present.</strong> You created a great diagram and now it is time to show it to the world? Click View &rsaquo; Present, or Cmd/Ctrl+Enter, and enter a full-screen mode focused on that diagram alone. You can still edit and extend it, but now it is the star of the show, with no other tabs or menus visible.' },
      { icon: 'relate', text: '<strong>Relationships, as a table.</strong> The Data Model table view has a second grid: one row per relationship, with both objects, the fields on each end, and the cardinality as drawn. Sort it, filter it, copy it as Markdown, or export it to its own CSV.' },
    ],
  },
  // 1.23.0 — covers EVERYTHING since 1.22.0, i.e. the 1.22.1 / .2 / .3 patches plus the unreleased 1.22.4 work,
  // (1.22.4 was bumped but never tagged, so no user ever saw it — every user-facing "since" reference says 1.23.0),
  // because `isNewerRelease` only fires on major/minor: a user last seen on 1.22.0 never got an overlay for any
  // of the patches, so this entry is their only sighting of Table View — which is why it leads. Deliberately
  // OMITTED (owner call, 1.23.0 cut): the tab-menu Rename and the connector-label collision pass. Both are real,
  // both are chrome, and a changelog that lists chrome next to Table View reads as if it ran out of substance.
  {
    version: '1.23.0',
    title: "What's new in Diagramforce",
    intro: 'A table view that reads a marketing flow back to you, one action that squares up a lane diagram, and frames that keep the shape you give them.',
    highlights: [
      { icon: 'rows', text: '<strong>Read a flow as a table.</strong> Flow diagrams gained a Table View: every element in execution order, the fields the flow writes and where a later step overwrites an earlier one, each decision with the condition that takes its branch, and every marketing asset it touches. Sections collapse and carry their own counts.' },
      { icon: 'apps', text: '<strong>Search the tables, jump back to the canvas.</strong> The Flow, Data Model and Data Mapping tables narrow to a search term and report how many of the total you are seeing. Click a row and the canvas focuses that shape.' },
      { icon: 'hierarchy', text: '<strong>Match Container Height.</strong> Right-click a container on a process diagram and every lane squares up to one top and one height, taken from the lane holding the most shapes - with the rows aligned across lanes, so each spine runs flat.' },
      { icon: 'layers', text: '<strong>Containers and zones keep the shape you give them.</strong> A frame you resize by hand stops shrinking back to hug its contents, and the setting travels with the diagram; Auto size hands it back. Frames also leave room now for a connector to arrive inside them instead of drawing over their own border.' },
      { icon: 'data_mapping', text: '<strong>Data Cloud imports got more accurate.</strong> A formula field derived from another field on the same card now draws that link. Converted diagrams carry data model object relationships, org-wide default badges and orchestration steps, in one palette that reads on both the light and dark canvas.' },
    ],
  },
  // 1.22.0 — the ORG IMPORT release. Four converters (objects / mappings / data graphs / richer flows) all
  // reached through the Claude skill's CLI scripts, so the copy deliberately leads with the capability rather
  // than an in-app button - there isn't one; the einstein item carries the install route. Final wording is the
  // owner's call at cut. Icons here come from the SLDS sprites (icons.js registers every symbol id):
  // database / data_mapping / hierarchy are sprite-verified, the rest were already in use above.
  {
    version: '1.22.0',
    title: "What's new in Diagramforce",
    intro: 'This one is about diagrams built from your own org instead of retyped out of it - real objects, Data Cloud mappings, data graphs and richer flows - plus a canvas that keeps up with them.',
    highlights: [
      { icon: 'database', text: '<strong>Turn real Salesforce objects into a data model.</strong> Name the objects you care about and the Diagramforce skill queries your org with the Salesforce CLI and drafts the ERD - primary and foreign keys inferred, relationships drawn only where both ends are on the canvas, and the field list curated to something readable - or ask for specific fields, or for every field, and get exactly that. Core objects and Data Cloud data model objects work the same.' },
      { icon: 'data_mapping', text: '<strong>Draw your Data Cloud mappings, end to end.</strong> The whole chain is laid out - data stream to data lake object to data model object, each in its own labelled lane - with one connector per mapped field. Formula fields show their expression on the connector, every unmapped field is accounted for instead of left ambiguous, and object-level connectors between card headers sum a mapping up when the field detail is more than the moment needs.' },
      { icon: 'hierarchy', text: '<strong>See a Data Cloud data graph as a diagram.</strong> Name a data graph and the skill fetches its definition and draws the tree - the root, every related object, the joining field named on each connector, and a facts card beside the tree recording what the graph is for. Pasting the definition JSON into Load &amp; Import draws the same diagram without the CLI.' },
      { icon: 'flow', text: '<strong>Flow imports read more like the org.</strong> Convert a flow with the skill\'s <strong>--org</strong> flag and the summary card links straight back to the flow in Flow Builder, marketing send steps show which CMS asset and which consent subscription their ids point to, and a wait names the event it is waiting for. Converted flows also gained a Resources summary, a left-hand annotation column, and false metadata flags folded into a disclosure instead of dropped.' },
      { icon: 'einstein', text: '<strong>All four org imports in one free skill.</strong> A flow, a data model, a mapping and a data graph can all come from the same org in the same session. Everything stays on your machine - the CLI runs locally and the skill writes a file you open here. <a href="https://github.com/MateuszDabrowski/diagramforce/tree/main/claude-plugin/diagramforce" target="_blank" rel="noopener">Get the skill</a>.' },
      { icon: 'edit', text: '<strong>The canvas kept up.</strong> Drop a diagram file anywhere on the window to open it. Tables and Data Objects collapse, and a collapsed card reports how many fields it hides. A relationship drawn by hand between two Data Model cards seeds real crow\'s-foot ends, self-relationships included. And the arrowheads and line styles you pick now survive a reload instead of being repainted.' },
    ],
  },
  // 1.21.0 — the DOMAIN MOVE release. This entry is the one users actually read on the new host: arriving
  // at diagramforce.com means an EMPTY localStorage (storage is per-origin), so `isNewerRelease` sees a null
  // lastSeen and the normal overlay never fires — `maybeShowMovedEntry()` force-shows THIS entry (index 0)
  // exactly once instead. So keep index 0 worth reading cold. The new-home highlight is AUTHORED here (it
  // deserves the same weight as its siblings); only the "Bring my diagrams over" BUTTON is appended to it at
  // runtime on the new host — see the domain-move block below. Also covers 1.20.1's external import, which
  // shipped as a PATCH and so was never announced (same catch-up reasoning as the 1.20.0 entry).
  {
    version: '1.21.0',
    // THE DOMAIN-MOVE ENTRY. Found by this flag, never by index or version, because it has a second job that
    // outlives its release: on diagramforce.com a first-time visitor is shown THIS card - whatever version they
    // land on - so the "bring my diagrams over" route can never go missing. Keep the flag on exactly one entry
    // (dev/tests/whats-new.test.js pins that) and do not prune this entry while the old host still redirects.
    domainMove: true,
    title: "What's new in Diagramforce",
    intro: 'Diagramforce has a new home at <strong>diagramforce.com</strong>. Your diagrams, Google Drive sync and shared links all keep working.',
    highlights: [
      // The "Bring my diagrams over" button is APPENDED to this item at runtime on the new host (see the
      // domain-move block below) - it is the only part that needs the new origin, so the item itself is
      // authored here and carries equal weight to its siblings.
      { icon: 'share_link', text: '<strong>A new home: diagramforce.com.</strong> Same app, shorter address. Every link you have already shared keeps working - the old address redirects here automatically. Diagrams in your Google Drive are already here. Diagrams saved only in your browser stay on the old address until you bring them across, which takes one click.' },
      // Flow import leads the feature items: it is the release's biggest new capability and the only one
      // that needs nothing installed. It sits ABOVE the Claude skill deliberately - the skill item also
      // mentions flows, so the in-app route should be read first or the two blur together.
      { icon: 'flow', text: '<strong>Turn a real Salesforce Flow into a diagram.</strong> Drop the flow into <strong>Load &amp; Import</strong> - either its <strong>.flow-meta.xml</strong> source file or the Tooling API response - and Diagramforce draws it from the org\'s own metadata: every element, decision outcome, fault path and Go To jump, positioned the way Flow Builder had it. Each card keeps the detail behind it - the fields a Create or Update actually writes, what a Get reads out and into which variable, a screen\'s components, the condition behind each outcome - and a summary card above Start records the flow\'s status, API version and resources. It all runs in your browser; the flow is never uploaded anywhere.' },
      { icon: 'einstein', text: '<strong>Build diagrams with Claude.</strong> There is now a free Diagramforce skill for Claude: describe what you want and it hands back a ready-to-open diagram - architecture, data model, Data Cloud field mapping, process, org chart, Gantt or sequence. It can rebuild a diagram from a screenshot too, and it converts a real Salesforce Flow the same way the app does. <a href="https://github.com/MateuszDabrowski/diagramforce/tree/main/claude-plugin/diagramforce" target="_blank" rel="noopener">Get the skill</a>.' },
      { icon: 'apps', text: '<strong>Open Diagramforce from another app.</strong> Any website can now add an "Open in Diagramforce" button that sends a diagram straight into a new tab here - no account, no file to download, and no size limit. Useful if you build a tool that generates flows, data models or mappings and want people to see them on a canvas. <a href="https://github.com/MateuszDabrowski/diagramforce/blob/main/how-to-use/web-integration.md" target="_blank" rel="noopener">Copy-paste snippet</a>.' },
    ],
  },
  // 1.20.0 — the catch-up entry: 1.19.2-1.19.5 were PATCH releases, so this overlay never fired for
  // them and users got no in-app notice of their user-facing changes. This entry deliberately covers
  // the best of the whole 1.19.x train PLUS 1.20.0. (The diagramforce.com domain may still join at cut.)
  {
    version: '1.20.0',
    title: "What's new in Diagramforce",
    intro: 'The headline is a whole new diagram type: <strong>Flow</strong>, for documenting Salesforce Flows. It is also a big catch-up - the recent 1.19.x updates shipped quietly, so this note covers the best of those too.',
    highlights: [
      { icon: 'flow', text: '<strong>New: Flow Diagrams.</strong> Document a Salesforce Flow with its real elements - Screen, Decision, Assignment, Loop, Get / Create / Update / Delete Records, Subflow and more. Connectors carry their role - a decision outcome, the default path, a fault path (shown in red), or a loop - and one-click <strong>Auto Layout</strong> straightens the whole flow into a clean vertical tree. Great for screen, record-triggered, and marketing / campaign flows.' },
      { icon: 'rows', text: '<strong>Readable field names.</strong> Data Object rows now show the field Label first (the API name fills in when there is no label). Need API names? Flip on <strong>API Names</strong> in the View menu to show them alongside - only where they differ.' },
      { icon: 'open_folder', text: '<strong>Seven official templates.</strong> Marketing Cloud Engagement Email and Mobile Data Views, Marketing Cloud Next Consent Data Model plus Email, Push and SMS Data Mappings, and Data 360 Contact Mapping. Open one from the New Diagram window, or drag it from the stencil straight into your current canvas - template tiles show the full name, a description, and an eye that previews the diagram.' },
      { icon: 'apps', text: '<strong>Ready-made objects.</strong> Official shape packs in the stencil: all MCE Data Views (verified field schemas) and the new MCN Data Model Objects - searchable, and one drag away in Data Model and Data Mapping diagrams.' },
      { icon: 'edit', text: '<strong>Save as Template from right-click.</strong> Select several shapes and the context menu offers Save as Template, right where Save Shape lives for a single shape. My Templates render one per row with a preview too.' },
      { icon: 'check', text: '<strong>Connector power-ups.</strong> Highlight State (Added / Changed / Removed / Deferred) now works on connectors, and selecting several connectors bulk-edits colours, line styles, widths, fonts and both arrowheads at once - fields that differ show "Mixed" instead of guessing.' },
      { icon: 'layers', text: '<strong>Grouping and layout that behave.</strong> Group and Ungroup on right-click, stickier drag-capture into containers, shapes no longer fall out of their container on drag, copy-paste keeps groups together (a copied container brings everything inside it), and Auto Layout lines things up more cleanly with connectors attaching on the facing side.' },
    ],
  },
  {
    version: '1.19.0',
    title: "What's new in Diagramforce",
    intro: 'This release adds ready-made templates, a way to review what changed between versions, one-click Markdown tables, cleaner automatic layouts and quicker editing - plus smoother mobile.',
    highlights: [
      { icon: 'open_folder', text: '<strong>Start from a template.</strong> The New Diagram window has a Templates tab with ready-made starting points. Open one and it becomes your own editable diagram. It starts with Data 360 Contact Mapping and Marketing Cloud Email Data Views, with more to come.' },
      { icon: 'check', text: '<strong>Compare with.</strong> Compare the current diagram with another open tab or a saved Google Drive version - what was added, changed or removed is tinted right on the canvas, without modifying anything. Apply it as Highlight States to keep the marks.' },
      { icon: 'rows', text: '<strong>Copy a table as Markdown.</strong> In the Table view, Copy as Markdown puts the table on your clipboard, ready to paste into Confluence, Jira, Notion or GitHub.' },
      { icon: 'layers', text: '<strong>Cleaner diagrams.</strong> Auto Layout now lines up children under their parents and straightens connectors for tidier Data Model, Architecture and Org charts - and when you save, any loose connectors (an end not attached to a shape) are flagged and framed on the canvas so you can fix them before you share.' },
      { icon: 'edit', text: '<strong>Quicker editing.</strong> A new Help menu gathers the guided tour, keyboard shortcuts and About in one place; double-click a Data Object to edit its fields in a table; and a selected connector now highlights clearly in every browser, ends and labels included.' },
      { icon: 'apps', text: '<strong>Smoother on mobile.</strong> The Table view bar stays reachable, long tab names no longer fill the screen, and Data Model diagrams can switch to the Table view on a phone.' },
    ],
  },
  {
    version: '1.18.0',
    title: "What's new in Diagramforce",
    intro: 'This release makes Gantt a full diagram type, adds new shapes, and lets you Copy as PNG straight to your clipboard.',
    highlights: [
      { icon: 'event', text: '<strong>Improved Gantt Chart.</strong> A 5-phase sample plan where dates drive the bars (drag to reschedule or reorder rows), with coloured task groups, a Timeline Summary lane, dependency arrows, day markers, assignees, and an editable Table view.' },
      { icon: 'apps', text: '<strong>New shapes.</strong> Table, Legend and Pill in every diagram type, a Highlight state for review/diff (added, changed, removed, deferred), and a reusable My Shapes palette.' },
      { icon: 'image', text: '<strong>Copy as PNG.</strong> Right-click or Cmd+C copies the selection as an image to paste into Slack, docs or chat. Cmd+Shift+C copies it with a transparent background.' },
      { icon: 'edit', text: '<strong>Right-click Actions.</strong> A canvas right-click menu with full per-shape and multi-select actions, plus copy/paste style, reverse or simplify a connector, one-click crow\'s-foot endings, release embedded shapes, and font size on any text.' },
      { icon: 'einstein', text: '<strong>Better LLM JSON spec.</strong> A validator (npm run validate), a which-diagram-type guide, and verified examples for all seven types.' },
    ],
  },
  {
    version: '1.17.0',
    title: "What's new in Diagramforce",
    intro: 'This release adds Google Drive sync as the headline, plus a refreshed interface and handy stencil upgrades. Everything still runs in your browser - no account is created and nothing leaves it unless you connect your own Google Drive.',
    highlights: [
      // Google Drive is the headline; its capabilities (sharing / history / conflict) nest UNDER it (children) so the
      // overlay groups all Drive features together instead of mixing them flat with the non-Drive ones.
      { icon: 'icon-gdrive', text: '<strong>Google Drive sync (optional).</strong> Connect your own Drive to auto-save every diagram and open it on any device.', children: [
        { icon: 'share_link', text: '<strong>Share via Drive.</strong> Share a diagram - or a whole tab group - as a view-only or editable link, and manage who has access.' },
        { icon: 'clock', text: '<strong>Version history.</strong> Browse, restore and pin past versions of any Drive-synced diagram, with a preview that highlights what changed.' },
        { icon: 'layers', text: '<strong>Conflict Review.</strong> If your edits clash with a Drive change, a side-by-side review highlights what differs and lets you keep yours, theirs, or both.' },
      ] },
      { icon: 'open_folder', text: '<strong>Save &amp; Export, Load &amp; Import, Close &amp; Delete.</strong> One place to see where each diagram lives - this browser and your Drive - and to export, reopen, or tidy up.' },
      { icon: 'palette', text: '<strong>A smarter stencil.</strong> Reuse your saved shapes (My Shapes) and templates, reach shapes from every other diagram type, and have your templates follow you across devices.' },
      { icon: 'brush', text: '<strong>A fresh look.</strong> A cleaner navbar, tabs and menus - plus a right-click menu on the canvas for quick actions.' },
    ],
  },
];

// Domain move (2026): on the NEW host only, append the "bring my diagrams over" button to the release's
// OWN new-home highlight, rather than unshifting a second near-duplicate item above it. The highlight already
// explains the move and carries the same weight as its siblings; only the BUTTON needs the new origin. Matched
// on content, not index, so a later release that pushes a different entry to the front can't collect the button
// by accident. The click handler is injected via setMigrationHandler (app.js) and wired in showWhatsNewModal -
// an inline onclick is CSP-blocked. Absent on the old host and in tests (the hostname never matches), so
// WHATS_NEW is unmutated there and the whats-new unit tests are unaffected.
if (typeof location !== 'undefined' && location.hostname === 'diagramforce.com') {
  // Search the DOMAIN-MOVE entry, not WHATS_NEW[0]. Index 0 is "the newest release", which stops being the move
  // entry the moment another release ships - at which point the button would have been appended to nothing and
  // the migration route would have silently vanished for every new arrival.
  const home = WHATS_NEW.find((e) => e.domainMove)?.highlights?.find((h) => h.text.includes('diagramforce.com'));
  if (home) {
    // Block-level, centred CTA rather than an inline button. Appended inline it wrapped onto a ragged
    // line after the last word ("...one click. [button]"), which buried the single action this card exists
    // to prompt. Its own centred line makes it read as the call to action it is.
    // The secondary "nothing to bring over" link is the EXIT. Without it the only way to retire this card was
    // to run a transfer, so anyone who never clicked - most fresh arrivals, who have nothing on the old origin
    // at all - saw it prepended to every later release's notes forever. Secondary styling on purpose: bringing
    // diagrams across is the action worth taking; this is for people it does not apply to.
    home.text += '<span class="df-whatsnew__cta">'
      + '<button class="df-modal__btn df-modal__btn--primary" data-action="df-migrate">Bring my diagrams over</button>'
      + '<button class="df-whatsnew__skip" data-action="df-migrate-skip">I have nothing to bring over</button>'
      + '</span>';
  }
}

// ── Pure decision helpers (unit-tested in tests/whats-new.test.js) ───────────

/** The [major, minor] of a version string, e.g. "1.17.0" -> [1, 17]. */
function majorMinor(v) {
  const p = String(v || '').split('.').map(Number);
  return [p[0] || 0, p[1] || 0];
}

/** True when `current` is a newer major-or-minor RELEASE than `lastSeen`. Patch
 *  and dev-build bumps don't count. A null/empty `lastSeen` (first visit) → false:
 *  there's nothing to announce a change *from*, and the walkthrough owns onboarding. */
export function isNewerRelease(lastSeen, current) {
  if (!lastSeen) return false;
  const [aMaj, aMin] = majorMinor(lastSeen);
  const [bMaj, bMin] = majorMinor(current);
  if (bMaj !== aMaj) return bMaj > aMaj;
  return bMin > aMin;
}

/** Changelog entries strictly newer than `lastSeen` and not newer than `current`,
 *  newest first (the order WHATS_NEW is authored in). Normally just the current
 *  release; covers the case where a user skipped one or more releases. */
export function entriesSince(lastSeen, current, log = WHATS_NEW) {
  return log.filter(e =>
    compareSemver(e.version, lastSeen) > 0 &&
    compareSemver(e.version, current) <= 0
  );
}

// ── Boot integration ─────────────────────────────────────────────────────────

let _appVersion = null;
export function init(appVersion) { _appVersion = appVersion; }

// Domain-move (2026): the "Bring my diagrams over" button in the current release entry (new host only) calls this
// handler, injected from app.js - so whats-new.js needs no import of the migration bridge. No-op until set.
let _migrationHandler = null;
let _migrationPending = null;
/** Wired from app.js to migrationBridge.isMigrationPending. Absent on the old host and in tests, where it stays
 *  null and the overlay behaves exactly as it always did. */
export function setMigrationPendingCheck(fn) { _migrationPending = fn; }

export function setMigrationHandler(fn) { _migrationHandler = fn; }

/** Wired from app.js to migrationBridge.dismissMigrationPrompt - the "nothing to bring over" exit. */
let _migrationDismiss = null;
export function setMigrationDismissHandler(fn) { _migrationDismiss = fn; }

/**
 * Decide (synchronously) whether to show the What's-New overlay this session and,
 * if so, render it on the next tick. Returns true when it WILL show, so the boot
 * sequence can skip other deferred overlays (the backup reminder) to avoid
 * stacking two dialogs on first paint.
 *
 * Always records the current RELEASE as "seen" so the overlay never re-appears
 * for this version — even on a reload moments later, and even if the user never
 * actually read it.
 */
/** Record the running release as seen without showing anything. A first visit gets the guided tour instead (owner,
 *  2026-11-29: What's New is for someone who has used an earlier release), and recording it means the NEXT release
 *  is the first one this browser hears about. */
export function markSeen() {
  if (_appVersion) { try { localStorage.setItem(SEEN_KEY, _appVersion); } catch { /* private mode */ } }
}

export function maybeShowWhatsNew(fallbackLastSeen = null) {
  const current = _appVersion;
  if (!current) return false;

  let lastSeen = null;
  try { lastSeen = localStorage.getItem(SEEN_KEY); } catch { /* private mode */ }
  // A user updating in from a release that predates this feature has NO seen-key yet - but they're RETURNING, not
  // brand-new. Fall back to the restored session's appVersion (their actual last-run release) so they still get the
  // overlay, instead of being mistaken for a first-ever visitor and recorded silently. (A TRUE first-ever visitor has
  // no session → caller passes no fallback → still silent.) Fixes "the old Session-Restored notice showed instead of
  // What's New after the 1.16→1.17 update".
  if (!lastSeen && fallbackLastSeen) lastSeen = fallbackLastSeen;

  const record = () => { try { localStorage.setItem(SEEN_KEY, current); } catch { /* ignore */ } };

  if (!isNewerRelease(lastSeen, current)) { record(); return false; }
  const entries = entriesSince(lastSeen, current);
  if (!entries.length) { record(); return false; }

  record();  // mark seen up front so a quick reload can't double-show it
  setTimeout(() => showWhatsNewModal(entries), 0);
  return true;
}

/** Force-show the What's-New overlay for the CURRENT release, ignoring the seen-state. Wired to the About modal's
 *  version chip so the release notes stay reachable (re-read anytime, and reviewable before a release). Falls back to
 *  the newest authored entry if the running version isn't listed yet. */
/** Which entries the Help-menu overlay should render, as a PURE function of the running version and whether a
 *  domain migration is still outstanding - extracted so it is unit-testable without a DOM (unit-tested in
 *  dev/tests/whats-new.test.js).
 *
 *  While a migration is pending the move card LEADS. That is the only permanent route to the "Bring my diagrams
 *  over" button: the boot prompt fires once per browser, so a user who dismissed it and then updated to a later
 *  release would otherwise have no way back to diagrams still sitting on the old origin. The current release's
 *  notes still follow it - the move card supplements the changelog rather than replacing it. */
export function overlayEntriesFor(appVersion, migrationPending) {
  const [cMaj, cMin] = majorMinor(appVersion);
  const current = WHATS_NEW.find((e) => { const [m, n] = majorMinor(e.version); return m === cMaj && n === cMin; }) || WHATS_NEW[0];
  const move = migrationPending ? WHATS_NEW.find((e) => e.domainMove) : null;
  return [move, current].filter((e, i, a) => e && a.indexOf(e) === i);
}

export function showWhatsNewNow() {
  const entries = overlayEntriesFor(_appVersion, !!_migrationPending?.());
  if (entries.length) showWhatsNewModal(entries);
}

/** The domain-move card, whatever release is running. Distinct from showWhatsNewNow, which shows the CURRENT
 *  release's notes - that is the wrong card for a first-time arrival on the new host, who needs the migration
 *  route rather than a changelog for a version they have never run. Returns false when no move entry is
 *  authored (the entry has been pruned), so the caller can fall back rather than show an empty modal. */
export function showDomainMoveNotice() {
  const entry = WHATS_NEW.find((e) => e.domainMove);
  if (!entry) return false;
  showWhatsNewModal([entry]);
  return true;
}

function showWhatsNewModal(entries) {
  const iconSvg = (icon) => icon ? `<svg class="df-whatsnew__icon" aria-hidden="true"><use href="#${icon}"></use></svg>` : '';
  const subItem = (c) => `<li class="df-whatsnew__item df-whatsnew__item--sub">${iconSvg(c.icon)}<span>${c.text}</span></li>`;
  // A highlight with `children` renders as a PARENT whose sub-features nest in an indented sub-list (e.g. all the
  // Google Drive capabilities under "Google Drive"), so Drive items don't sit flat alongside the non-Drive ones.
  const renderHighlight = (h) => h.children && h.children.length
    ? `<li class="df-whatsnew__item">${iconSvg(h.icon)}<div class="df-whatsnew__body"><span>${h.text}</span><ul class="df-whatsnew__sublist">${h.children.map(subItem).join('')}</ul></div></li>`
    : `<li class="df-whatsnew__item">${iconSvg(h.icon)}<span>${h.text}</span></li>`;
  // When the user skipped releases, MULTIPLE entries show at once - prefix each with a version subtitle so it's clear
  // which changes belong to which release. With a single entry the modal title already carries the version.
  const multi = entries.length > 1;
  const items = entries.map(e =>
    (multi ? `<li class="df-whatsnew__subtitle">v${e.version}</li>` : '') + e.highlights.map(renderHighlight).join(''),
  ).join('');
  const head = entries[0] || {};
  // Title carries the release version after "Diagramforce" (e.g. "What's new in Diagramforce v1.18.0") - but only when
  // a SINGLE entry shows; with multiple, the per-version subtitles carry the versions instead.
  const titleText = head.title ? `${head.title}${(!multi && head.version) ? ` v${head.version}` : ''}` : "What's new";
  const { body, footer, close } = buildModal({
    title: titleText,
    className: 'df-whatsnew-modal',
    // ABOVE the New Diagram picker (z-index 10000, css/tabs.css), BELOW toasts + the skip link (10100).
    // The two overlays collide on exactly one journey, and it is the one the domain move depends on: a
    // first arrival at diagramforce.com has an empty per-origin localStorage, so there are zero tabs, so
    // session-store opens the New Diagram picker during restore - and the "we've moved / bring your
    // diagrams over" card then rendered BEHIND it at buildModal's default 3000, invisible, while
    // maybeShowMovedEntry() had already burned its once-per-browser flag. The user never saw the card and
    // their old-origin diagrams had no route across. Dismissing the card now reveals the picker beneath,
    // which is the right order to meet them in. (A class rule cannot do this - buildModal sets the
    // z-index INLINE, so it must be passed here.)
    zIndex: 10050,
    width: '480px',
    bodyStyle: 'padding:16px 20px',
    bodyHtml: `
      ${head.intro ? `<p class="df-whatsnew__intro">${head.intro}</p>` : ''}
      <ul class="df-whatsnew__list">${items}</ul>`,
    // Amber accent, bottom-right, "Got it" - identical to Keyboard shortcuts and Diagram with AI. This was blue
    // and left-aligned in one of the three, so the ONE Help dropdown offered three different-looking exits.
    // "Got it" rather than "Done" because all three are modals you READ: downloading the spec or copying a
    // shortcut does not COMPLETE anything, you still dismiss afterwards. "Done" belongs on a modal where the
    // button ends a task the user started.
    footerHtml: '<button class="df-modal__btn df-modal__btn--accent" data-action="ok" style="margin-left:auto">Got it</button>',
  });
  footer.querySelector('[data-action="ok"]').addEventListener('click', () => close());
  // Domain-move: the "Bring my diagrams over" button only exists in the injected entry on the new host; the optional
  // chaining makes this a no-op for every other release/entry (and everywhere the button isn't present).
  body.querySelector('[data-action="df-migrate"]')?.addEventListener('click', () => { if (_migrationHandler) _migrationHandler(); });
  // Dismiss in place rather than closing the modal: the move card is usually shown ALONGSIDE the current
  // release's notes, and closing the whole overlay would yank away something the user was reading. The card
  // is gone on the next open. The confirmation names the old address, because that is what makes this
  // recoverable - the Worker serves /migrate there indefinitely, so nothing is actually lost by dismissing.
  body.querySelector('[data-action="df-migrate-skip"]')?.addEventListener('click', (e) => {
    if (_migrationDismiss && !_migrationDismiss()) return;
    const cta = e.target.closest('.df-whatsnew__cta');
    if (cta) {
      cta.innerHTML = '';
      cta.textContent = 'Hidden. If you change your mind, diagramforce.mateuszdabrowski.pl still has them.';
      cta.classList.add('df-whatsnew__cta--done');
    }
  });
}
