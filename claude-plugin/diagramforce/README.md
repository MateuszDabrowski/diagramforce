# Diagramforce for Claude

Ask Claude for a Salesforce diagram and get back a file that opens, editable, in
[Diagramforce](https://diagramforce.com), a free browser editor for Salesforce and CRM diagrams. No account, no
backend: the diagram is a JSON file you open in the app or a link that carries the whole diagram.

The plugin teaches Claude the Diagramforce JSON format and gives it a validator, so a diagram opens with every shape
and connector in place. It covers architecture diagrams, data models (ERD), field mapping and lineage, process flows,
Salesforce Flows, org charts, Gantt timelines, UML sequence diagrams and SQL-join Venns.

## What you can ask for

- **From a description:** "Draw our Marketing Cloud to Data 360 integration."
- **From an existing diagram:** a screenshot, a whiteboard photo, a draw.io file or Mermaid, rebuilt as an editable
  Diagramforce diagram.
- **From your org's metadata:** a real Flow, objects into a data model, Data 360 (formerly Data Cloud) field mappings, a Data 360 batch transform, a data graph, a
  context definition's mappings, or the role hierarchy, read through the Salesforce CLI you already use.

## What it runs and what it reaches

Everything runs on your machine, with Node 22 or newer. The plugin has no server of its own and sends your diagrams
and org data nowhere.

- **Node scripts in `skills/diagramforce/scripts/`** convert metadata, validate diagram JSON and build share links.
  They read the files you point them at and write the diagram file next to them.
- **The Salesforce CLI (`sf`), only when you ask for a diagram from your org.** Claude runs read-only commands
  against the org you name: `sf data query`, `sf api request rest` (GET requests to the Tooling, Metadata and Data
  Cloud APIs, and the Context Service for a context definition), `sf project retrieve start` into a local folder, and `sf org display`, from which only the org's
  instance URL is kept. The CLI uses your own login. Nothing is written to the org.
- **diagramforce.com, for two optional checks.** `check-update.mjs` fetches the public `sw.js` file to see whether a
  newer release exists, and sends nothing. `render-diagram.mjs` turns a diagram into a PNG, SVG or WEBP by opening
  diagramforce.com (or a copy you name with `--app`) in a headless Chrome-family browser on your machine. The diagram
  goes into that local browser only: the app is static files with no backend.
- **Share links** put the whole diagram, compressed, in the part of a diagramforce.com URL after `#`, which browsers
  never send to a server.

## Install and update

**In the Claude app (recommended):** download `diagramforce.plugin` from
[the repository](https://github.com/MateuszDabrowski/diagramforce/tree/main/claude-plugin) or from the app's
**? Help > Diagram with AI**, then open **Plugins > Add > Upload plugin** and choose it. To update, upload the newer
file the same way: it replaces the old one. The skill says when a newer version is out.

**In Claude Code:** `claude plugin marketplace add MateuszDabrowski/claude`, then
`claude plugin install diagramforce@mateuszdabrowski`. Update with `claude plugin update diagramforce@mateuszdabrowski`,
or turn on auto-update for the marketplace in `/plugin` > Marketplaces. A marketplace added in the Claude app updates
from **Plugins**, the marketplace at the very bottom, **Add > Manage marketplaces**, **... > Check for updates**, then
**Update** on Diagramforce.

## Links

- App: [diagramforce.com](https://diagramforce.com)
- JSON format: [DIAGRAM_JSON_SPEC.md](https://github.com/MateuszDabrowski/diagramforce/blob/main/DIAGRAM_JSON_SPEC.md)
- [Privacy](https://diagramforce.com/privacy.html), [terms](https://diagramforce.com/terms.html) and
  [support](https://diagramforce.com/support.html)

Licensed under the EUPL-1.2, by [Mateusz Dąbrowski](https://mateuszdabrowski.pl).
