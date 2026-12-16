// Migration domain — schema/format fixups applied on diagram load. Extracted
// from canvas.js (Phase 4, Slice 4). migrateLinks/migrateNodes normalise legacy
// marker + shape formats; updateSimpleNodeLayout re-centres SimpleNode content.
// Reads the live graph/paper + refreshAllIconHrefs via the canvas context (cctx).
import { cctx } from './context.js?v=1.30.3';
import { flowLinkPorts } from '../persistence/flow-convert.js?v=1.30.3';
import { getVisibleDataObjectFields } from '../shapes.js?v=1.30.3';
import { applyMappingLinkStyle, drawsStateAsBand, applyStateBand, GANTT_DEP_STROKE, ganttDepSourceMarker } from './link-styles.js?v=1.30.3';
import { nodeContrastText } from '../util.js?v=1.30.3';
import { propAttrPlan } from '../persistence/diagram-schema.js?v=1.30.3';
import { buildSeqActivationPorts, buildSeqActorPorts, buildSeqParticipantPorts, lifelinePortCountOf } from '../shapes/ports.js?v=1.30.3';
import { getIconDataUri } from '../icons.js?v=1.30.3';
import { commentHeader, COMMENT_STYLE } from '../comments.js?v=1.30.3';
import { SVG as COMPONENT_SVG, getStencilSvgDataUri, contrastTextColor } from '../components.js?v=1.30.3';
import { resolveFlowLabelCollisions } from './flow-label-placement.js?v=1.30.3';
import { isSharedBusDiagram } from './router.js?v=1.30.3';
import { rerouteAllLinks } from './link-runtime.js?v=1.30.3';
import { Z_PILL, Z_TIER_SPAN } from './z-tiers.js?v=1.30.3';

// Types whose connector labels are resolved collision-only on load (see the end of migrateNodes).
const LOAD_LABEL_TYPES = new Set(['architecture', 'process', 'org']);
import { ganttTimelineFor, applyGanttGeometry, applyGanttMilestoneGeometry, deriveGanttMilestoneDate, applyGanttMarkerGeometry, deriveGanttMarkerDate, applyGanttGroupGeometry, backfillGanttDates, backfillGanttOrders, layoutTimelineTasks, migrateGanttTimeline, healTimelineEndDate } from '../gantt-layout.js?v=1.30.3';

// sf.Note default icon. A Note always shows a light-bulb UNLESS the user explicitly removed it (the persisted
// `iconCleared` flag). #5D4037 is the note text colour.
const NOTE_DEFAULT_ICON = 'light_bulb';
const NOTE_FOLD = 14;   // mirror of the flap size in shapes.js (label-indent maths)

/** Position the Note heading: indented past the icon when one is shown, flush-left (aligned with the
 *  description) when the icon is absent (item 1.2 - "if the icon is manually deleted, the label goes to the
 *  left to start at the same indent as the description"). Idempotent. */
export function updateNoteIconLayout(cell) {
  if (!cell || cell.get('type') !== 'sf.Note') return;
  const hasIcon = !!cell.attr('icon/href');
  if (hasIcon) {
    cell.attr('label/x', 36);
    cell.attr('label/textWrap', { width: `calc(w - ${48 + NOTE_FOLD})`, maxLineCount: 1, ellipsis: true });
  } else {
    cell.attr('label/x', 12);   // align with the subtitle (description) at x:12
    cell.attr('label/textWrap', { width: 'calc(w - 24)', maxLineCount: 1, ellipsis: true });
  }
}

// Legacy line-style dash strings → corrected standards. The line-style picklist
// previews advertise round dots and long-dashes, but pre-fix saves stored
// '3 4' (small dashes) for "dotted" and '16 8 2 8' (a dash-dot) for "breaks".
// Rewrite both on load so existing diagrams match the previews without the user
// having to re-pick the style. Applies to sf.Line elements (line/strokeDasharray)
// in migrateNodes and — defensively — to any legacy connector whose dasharray
// was hoisted onto lineStyle in migrateLinks.
const LEGACY_DASH_REMAP = Object.assign(Object.create(null), { '3 4': '0 6', '16 8 2 8': '16 8' });

// Links whose label POSITION the app seeded during this load, rather than the document carrying one.
//
// `migrateLinks()` fills it (it is the only pass that sees a label before `applyFlowLinkStyle` supplies a
// fallback position) and `migrateNodes()` reads it when it runs the label resolver. Module-scoped because the
// two are separate exported passes; `migrateLinks` clears it on entry, and the load path always runs links
// before nodes. If that order ever changes, the set is simply empty and the resolver falls back to preserving
// positions - the pre-1.22.0 behaviour, not a crash.
const appSeededLabels = new Set();

// ── Migrate link labels to use canvas-bg rect + connector-colored text ──
export function migrateLinks() {
  appSeededLabels.clear();   // fresh per load - a stale id from the previous document must not leak in
  const { graph, paper } = cctx;
  // ── Strip DANGLING parent / embeds refs (v1.19.0) ──
  // A cell (most often a LINK authored by an LLM or template) can carry a `parent` attribute pointing at a cell
  // id that ISN'T in this graph (e.g. "zone-orchestration", "container-…"). JointJS's embed() reads that
  // ATTRIBUTE: on a node drag it re-homes the node's connected links to their endpoints' common ancestor
  // (link.reparent → ancestor.embed(link)); a link whose parent CELL is missing makes getParentCell() null, so
  // reparent SKIPS the unembed yet still calls embed() → it throws "Embedding of already embedded cells is not
  // allowed." UNCAUGHT on pointerup, that wedges JointJS's drag state → the canvas freezes (no selection, no
  // Cmd+A) until reload (reported: "moving a node over a container that is over a zone freezes"). sanitizeGraphJSON
  // strips these for the JSON load paths, but SESSION-RESTORE goes fromJSON→migrate WITHOUT sanitize, so we also
  // clean the LIVE graph here — this runs on every load. Idempotent; load guard suppresses history/auto-fit.
  for (const cell of graph.getCells()) {
    const pid = cell.get('parent');
    if (pid != null && !graph.getCell(pid)) cell.unset('parent');
    const embeds = cell.get('embeds');
    if (Array.isArray(embeds)) {
      const kept = embeds.filter((id) => graph.getCell(id));
      if (kept.length !== embeds.length) cell.set('embeds', kept);
    }
  }
  for (const link of graph.getLinks()) {
    // ── A Highlight State saved before 1.27.0 on a connector whose style means something ──
    // It recoloured the line like any other connector's, so a Flow Fault read as a Standard, a Gantt dependency lost
    // its state to the amber heal below, and a reply message lost its dash. The connector's own style survives in the
    // state's `_origBorder` stash: put it back before the Flow type is read from the stroke and before the Gantt heal.
    // The state itself stays and is painted as a band after this loop (link-styles.js applyStateBand).
    const orig = drawsStateAsBand(link) ? link.get('_origBorder') : null;
    if (orig) {
      if (orig.stroke) link.attr('line/stroke', orig.stroke);
      if (orig.strokeWidth != null) link.attr('line/strokeWidth', orig.strokeWidth);
      link.prop('lineStyle', orig.lineStyle && orig.lineStyle !== 'none' ? orig.lineStyle : null);
      link.unset('_origBorder');
    }
    // ── A label position written as a bare number → { distance } ──
    // JointJS reads `position: 0.5` as `{ distance: 0.5 }`, and saves from 1.19 (and every Mermaid import until
    // 2026-10-16) carry it. The label passes read `position.distance`: the collision pass that runs on open since
    // 1.25.9 turned 0.5 into `{}` and JointJS threw "invalid label position distance", so an architecture diagram
    // with such a label could not be opened at all (the owner's July architecture diagram, 2026-10-16). Same meaning,
    // inside the load guard: no undo entry, no dirty mark. Before the seeded-label check below, which reads a
    // `position: 0` as no position.
    const authored = link.labels() || [];
    if (authored.some((l) => typeof l?.position === 'number')) {
      link.labels(authored.map((l) => (typeof l?.position === 'number' ? { ...l, position: { distance: l.position } } : l)));
    }
    // ── Re-key legacy positional field ports → stable fid ports ──
    // Pre-1.15.0 saves bound a DataObject link to the field's ARRAY INDEX
    // (`field-left-2`); reordering/deleting a field then drifted the link.
    // Fields now carry an immutable `fid` (assigned in sf.DataObject.initialize,
    // so it exists by the time this runs) and `fields[i].fid` is the id of the
    // field saved at index i. Minted fid ports don't match the numeric form, so this
    // is idempotent on already-migrated diagrams. A hand-authored all-digit fid
    // ("1", "2") does match it: when a field owns the number, the port is already a
    // fid port. Re-keying it moved the link one field down on every load (K3).
    for (const end of ['source', 'target']) {
      const ep = link.get(end);
      const m = typeof ep?.port === 'string' ? /^field-(left|right)-(\d+)$/.exec(ep.port) : null;
      if (!m) continue;
      const cell = graph.getCell(ep.id);
      if (cell?.get('type') !== 'sf.DataObject') continue;
      const fields = cell.get('fields') || [];
      if (fields.some((f) => f?.fid != null && String(f.fid) === m[2])) continue;
      const field = fields[Number(m[2])];
      if (field?.fid) link.set(end, { ...ep, port: `field-${m[1]}-${field.fid}` });
    }

    // Smooth left→right flow for Data Cloud mapping links — bypass the orthogonal
    // sfManhattan router and use a horizontal-tangent bezier (matches the SF
    // mapping canvas). Idempotent.
    if (link.prop('linkKind') === 'mapping') {
      // A mapping link authored MINIMALLY (just `linkKind` + endpoints — LLM JSON, or the Data Cloud CLI
      // converter) carries no `attrs`, so it would render as a default grey 2px standard.Link with mapping
      // ROUTING: right shape, wrong colour. Give it the canonical amber line, matching what the ganttDep
      // branch below does for the same authoring style.
      // Gated on the line still being standard.Link's UNTOUCHED default rather than healed unconditionally:
      // unlike a dep, a mapping link's colour is user-editable, so a deliberate recolour must survive a reload.
      // The gate cannot test for an ABSENT stroke — JointJS merges its `defaults` into the model on
      // construction, so `attr('line/stroke')` reads '#333333' whether or not the JSON authored one. Matching
      // BOTH the default colour and the default 2px width is the available signal: applyMappingLinkStyle always
      // leaves (MAPPING_LINK_COLOR, 1), so this is a no-op on anything the app itself saved. Named rather than
      // quoted since that constant moved off #F6B355 for contrast - the gate reads the JointJS default, never the
      // amber, so it survived the move untouched, and a diagram saved with the OLD amber keeps it (that is the
      // user-recolour rule doing its job, not a miss).
      // Must stay ahead of the generic "ensure a sourceMarker" fill-in further down, which would otherwise bake
      // the grey default into the marker too.
      if (link.attr('line/stroke') === '#333333' && link.attr('line/strokeWidth') === 2) applyMappingLinkStyle(link);
      if (link.router()?.name !== 'sfMappingRouter') link.router({ name: 'sfMappingRouter' });
      if (link.connector()?.name !== 'sfMappingConnector') link.connector('sfMappingConnector');
      // Pin to the field-port anchor with a small outward offset (port-hit + 90°
      // entry + arrow tip at the edge) — see applyMappingLinkStyle.
      if (link.prop('source/connectionPoint')?.args?.offset !== 12) link.prop('source/connectionPoint', { name: 'anchor', args: { offset: 12 } });
      if (link.prop('target/connectionPoint')?.args?.offset !== 12) link.prop('target/connectionPoint', { name: 'anchor', args: { offset: 12 } });
      // Heal a mapping arrow that leaked the relationship style's explicit fill/stroke
      // (the old Connection-type switch merged markers, baking a hollow grey arrow).
      // A mapping arrow must auto-inherit the line colour → strip fill/stroke back to
      // the canonical solid arrowhead.
      const tm = link.attr('line/targetMarker');
      if (tm && (tm.fill != null || tm.stroke != null)) {
        link.removeAttr('line/targetMarker');
        link.attr('line/targetMarker', { type: 'path', d: 'M 0 -6 L -14 0 L 0 6 z' });
      }
      // Ensure the mapping-type token label exists (older saves predate it; the badge
      // defaults to 'S' for an unset/Standard type). Idempotent — rebuilds in place.
      cctx.syncMappingTypeBadge?.(link);
    }

    // A record's path through a schedule: milestone to milestone, dashed amber. Until 1.30.2 the spec, the latency
    // importer and the template drew it as a straight diagonal 16 px short of both diamonds, so on a steep step the
    // arrowhead landed in the time above the diamond, and on a 30-minute step it pointed backwards (owner, 2026-12-16).
    // It is a dependency now, its dashes kept. The panel offers no straight connector, so only that recipe matches, and
    // the kind it gets here keeps it from matching twice.
    if (!link.prop('linkKind') && link.connector()?.name === 'straight' && !link.vertices().length
      && String(link.attr('line/stroke')).includes('--brand-amber-line')
      && ['source', 'target'].every((end) => graph.getCell(link.get(end)?.id)?.get('type') === 'sf.GanttMilestone')) {
      link.prop('linkKind', 'ganttDep');
    }

    // Gantt dependency link (Phase 3): a `ganttDep` link authored minimally (just `linkKind` + endpoints,
    // e.g. LLM JSON) gets the full slate-arrow style + sfManhattan router on load, so authoring needs only
    // the kind + endpoints (+ optional depType/lag). Idempotent — a fully-styled saved dep is left alone.
    if (link.prop('linkKind') === 'ganttDep') {
      const stroke = GANTT_DEP_STROKE;   // the line amber (a theme variable) - heals a legacy slate or #F6B355 dep too
      const source = ganttDepSourceMarker(link);
      const sm = link.attr('line/sourceMarker');
      const tm = link.attr('line/targetMarker');
      // Heal the colour + the "one" tick source marker (item 2 — older deps had a plain stub source).
      if (!tm || tm.d !== 'M 0 -6 L -14 0 L 0 6 z' || link.attr('line/stroke') !== stroke || !sm || sm.d !== source.d) {
        link.removeAttr('line/targetMarker');
        link.attr('line/stroke', stroke);
        if (link.attr('line/strokeWidth') == null) link.attr('line/strokeWidth', 1.5);
        link.attr('line/sourceMarker', source);
        link.attr('line/targetMarker', { type: 'path', d: 'M 0 -6 L -14 0 L 0 6 z' });
      }
      // Orthogonal dependency elbow (heal a legacy sfManhattan / bézier dep too → the standard Gantt step look).
      if (link.connector()?.name !== 'sfGanttDepConnector') { link.router('normal'); link.connector('sfGanttDepConnector'); }
      // Anchor at the PORT with no outward offset → endpoints land on the bars' edge midpoints (item 2).
      if (link.prop('source/connectionPoint')?.name !== 'anchor' || link.prop('target/connectionPoint')?.args) {
        link.prop('source/connectionPoint', { name: 'anchor' });
        link.prop('target/connectionPoint', { name: 'anchor' });
      }
      // Render BELOW the bars and ABOVE the timeline (z 1900 = Z_GANTT_DEP, timeline 1000) so a crossing tucks behind a
      // bar and the line still shows. Any other z is healed, not only the legacy link tier (3000+): a dep authored
      // minimally in JSON (the spec's Gantt example, LLM output) arrives with NO z, sorted under the timeline's opaque
      // body, and drew invisibly (found 2026-10-08 rendering that example). A dep's z is not user-editable (z-tiers.js
      // skips ganttDep). The load guard suppresses the z-tier listeners, so this set sticks.
      if (link.get('z') !== 1900) link.set('z', 1900);
    }

    // Flow connector: re-apply the connector style on load so the "None" stub ends bridge the sfConnectionPoint
    // offset and the line TOUCHES the cards (a slim save can drop the end markers). Standard/Fault/Go To derives from
    // the persisted (stroke, dash) via flowConnectorType. A legacy pre-1.20.0 `connectorKind` (a since-removed prop)
    // → derive fault from it, then drop it. Identify a flow connector by its endpoints (no dedicated linkKind).
    {
      const sCell = graph.getCell(link.get('source')?.id), tCell = graph.getCell(link.get('target')?.id);
      const isFlowLink = String(sCell?.get('type') || '').startsWith('df.Flow') || String(tCell?.get('type') || '').startsWith('df.Flow');
      const legacyKind = link.prop('connectorKind');
      if (isFlowLink || legacyKind != null) {
        const type = legacyKind != null ? (legacyKind === 'fault' ? 'fault' : 'standard') : (cctx.flowConnectorType?.(link) || 'standard');
        // Note whether the DOCUMENT carried a label position, BEFORE applyFlowLinkStyle fills one in. A converted
        // or LLM-authored flow authors none - deliberately, so the app can place it against the resolved route -
        // and `defaultFlowLabelPosition` then seeds an index stagger. That stagger is the app's own default, not
        // a choice anyone made, so the collision pass must not treat it as one worth preserving. See
        // flow-label-placement.js `preferTargetCentre`.
        if (isFlowLink && (link.labels() || []).some((l) => l && !l.position)) appSeededLabels.add(link.id);
        cctx.applyFlowLinkStyle?.(link, { type, preserveAuthored: true });
        if (legacyKind != null) link.removeProp('connectorKind');
        // Default to ORTHOGONAL routing — a drawn flow link gets sfManhattan from the link factory, but a spec/LLM
        // link that omits `router` would otherwise render as a diagonal straight line. Idempotent.
        if (link.router()?.name !== 'sfManhattan') link.router({ name: 'sfManhattan' });
        if (link.connector()?.name !== 'rounded') link.connector('rounded', { radius: 8 });
        // Default the PORTS the same way, and for the same reason as the router above. Without a port JointJS
        // anchors to the element CENTRE, so sfManhattan has nothing to work against and the line cuts diagonally
        // straight across the cards - the diagram validates, loads, and looks broken. It failed exactly that way
        // in real use: DIAGRAM_JSON_SPEC.md said to use the baked-in ports in one line, while its own three
        // connector examples omitted them, so the examples won. The spec is fixed, but that only helps diagrams
        // authored AFTER it; this repairs the ones already in the wild, on every load.
        //
        // flowLinkPorts is the CONVERTER's own rule, imported rather than reimplemented, so a repaired link is
        // identical to a converted one instead of merely similar. Only fills a MISSING port - an explicit choice
        // (the converter's, or one the user made by dragging an end onto a specific port) is never overwritten.
        const sEnd = link.get('source'), tEnd = link.get('target');
        if (sCell && tCell && (!sEnd?.port || !tEnd?.port)) {
          const [sPort, tPort] = flowLinkPorts(sCell.position(), tCell.position(), type);
          if (!sEnd.port) link.set('source', { ...sEnd, port: sPort });
          if (!tEnd.port) link.set('target', { ...tEnd, port: tPort });
        }
      }
    }

    // Rebuild the Architecture connection-frequency overlay from its prop. A JSON/LLM
    // spec may set `connectionFrequency` without the derived clock label, so derive it
    // here. Idempotent + a no-op when the prop is unset (keeps non-freq labels intact).
    cctx.syncFrequencyLabel?.(link);

    // Ensure links have a sourceMarker (older diagrams may lack one). The plain
    // stub tracks the line width so a "None" end never reads thicker than the line.
    if (!link.attr('line/sourceMarker')) {
      const stroke = link.attr('line/stroke') || '#888888';
      link.attr('line/sourceMarker', {
        type: 'path',
        d: 'M 0 0 L -12 0',
        fill: 'none',
        stroke,
        'stroke-width': link.attr('line/strokeWidth') ?? 2,
      });
    }

    // Migrate old arrow markers to native JointJS convention
    //
    // Skip migration for paths already in the current canonical form —
    // the old-format heuristics (especially hasCrowFoot) can misidentify
    // canonical paths that happen to share substring patterns (e.g. the
    // canonical "one" path contains both `L 0 0` and `L -12 8`, which
    // would otherwise be re-written to "many" on every load).
    const CANONICAL_MARKER_PATHS = new Set([
      'M 0 0 L -12 0',
      'M 0 -6 L -14 0 L 0 6 z',
      'M 0 -6 L -14 0 L 0 6',
      'M -14 -6 L 0 0 L -14 6', // legacy reversed form shipped in an earlier 1.6.0 build
      'M -12 -8 L -12 8 M -12 0 L 0 0',
      'M 2 0 a 5 5 0 1 1 -10 0 a 5 5 0 1 1 10 0 Z M -8 0 L -12 0 M -12 -8 L -12 8',
      'M -12 -8 L 0 0 L -12 8 M 0 0 L -12 0',
      'M -12 -8 L 0 0 L -12 8 M 0 0 L -12 0 M 3 -8 L 3 8',
      'M 4 0 a 5 5 0 1 1 10 0 a 5 5 0 1 1 -10 0 Z M -12 -8 L 0 0 M 0 0 L -12 8 M 0 0 L -12 0',
    ]);

    for (const key of ['sourceMarker', 'targetMarker']) {
      const m = link.attr(`line/${key}`);
      if (!m?.d) continue;
      const d = m.d;
      if (CANONICAL_MARKER_PATHS.has(d)) continue; // already up to date
      // Old arrow: M 14 -6 0 0 14 6 z → new: M 0 -6 L -14 0 L 0 6 z
      if (d.includes('14 -6') && d.includes('z')) {
        link.attr(`line/${key}`, { type: 'path', d: 'M 0 -6 L -14 0 L 0 6 z' });
      }
      // Old ER markers: convert to canonical new paths
      else if (m.fill === 'none' || m.fill?.startsWith('var(')) {
        const stroke = m.stroke || link.attr('line/stroke') || '#888888';
        const hasCrowFoot = (d.includes('L 0 0') && /L\s*-12\s+8/.test(d)) || d.includes('L 12 0');
        const hasCircle = /a [345] [345]/.test(d);
        const hasBar = /M\s*-?15\s/.test(d) || /M\s*[3-9]\s+-8/.test(d)
          || /M\s*0\s+-8\s*L\s*0\s+8/.test(d) || /M\s*-1[14]\s+-8/.test(d);
        let newD;
        if (hasCrowFoot && hasCircle) {
          newD = 'M 4 0 a 5 5 0 1 1 10 0 a 5 5 0 1 1 -10 0 Z M -12 -8 L 0 0 M 0 0 L -12 8 M 0 0 L -12 0'; // zeroMany
        } else if (hasCrowFoot && hasBar) {
          newD = 'M -12 -8 L 0 0 L -12 8 M 0 0 L -12 0 M 3 -8 L 3 8'; // oneMany
        } else if (hasCrowFoot) {
          newD = 'M -12 -8 L 0 0 L -12 8 M 0 0 L -12 0'; // many
        } else if (hasCircle) {
          newD = 'M 2 0 a 5 5 0 1 1 -10 0 a 5 5 0 1 1 10 0 Z M -8 0 L -12 0 M -12 -8 L -12 8'; // zeroOne
        } else if (/M\s*-?\d+\s+-8\s*L\s*-?\d+\s+8/.test(d)) {
          newD = 'M -12 -8 L -12 8 M -12 0 L 0 0'; // one (bar at entity end)
        } else {
          continue;
        }
        const sw = 2;
        const markerFill = hasCircle ? 'var(--bg-canvas, #1A1A1A)' : 'none';
        link.attr(`line/${key}`, { type: 'path', d: newD, fill: markerFill, stroke, 'stroke-width': sw });
      }
      // Any OTHER (unrecognised) TARGET marker — most commonly the JointJS standard.Link
      // built-in arrow that leaks in when imported / LLM JSON sets `line.stroke` but OMITS
      // `targetMarker`: the deep-merge keeps JointJS's default `M 10 -5 0 0 10 5 z`, a short
      // filled arrow that is none of the app's marker options. Normalise it to the app's
      // canonical arrowhead so every connector ends exactly like a UI-drawn one. Target end
      // only (source ends default to the plain stub above). An explicit arrow-LESS end is
      // `{ type: 'none' }` (no `d`) and is skipped by the `!m?.d` guard, so it stays bare.
      else if (key === 'targetMarker') {
        link.attr('line/targetMarker', { type: 'path', d: 'M 0 -6 L -14 0 L 0 6 z' });
      }
    }

    // Pin `stroke-dasharray: 'none'` on every marker as defence in depth
    // (handles browsers that respect marker-level attribute overrides —
    // Chrome, Firefox).  Safari ignores this because it propagates the
    // line's dasharray into marker content at the renderer level; for
    // Safari we also render a bg-coloured overlay (startLineStyleOverlays)
    // so the real line never carries a dasharray in the first place.
    for (const key of ['sourceMarker', 'targetMarker']) {
      const m = link.attr(`line/${key}`);
      if (m && m['stroke-dasharray'] !== 'none') {
        link.attr(`line/${key}`, { ...m, 'stroke-dasharray': 'none' });
      }
    }

    // Legacy migration: move `line/strokeDasharray` onto `cell.prop('lineStyle')`
    // so the real line renders solid (markers stay crisp) while the overlay
    // manager paints the dashes.  Skip links that are already migrated.
    const legacyDash = link.attr('line/strokeDasharray');
    if (legacyDash && typeof legacyDash === 'string' && legacyDash !== 'none' && !link.prop('lineStyle')) {
      link.prop('lineStyle', legacyDash);
      link.attr('line/strokeDasharray', null);
    } else if (legacyDash && link.prop('lineStyle')) {
      // Belt-and-suspenders: if both are set (shouldn't happen), clear the line attr.
      link.attr('line/strokeDasharray', null);
    }

    // Re-map a legacy dash string that ended up on lineStyle (via the hoist
    // above on a pre-overlay connector) to the corrected standard.
    const ls = link.prop('lineStyle');
    if (ls && LEGACY_DASH_REMAP[ls]) link.prop('lineStyle', LEGACY_DASH_REMAP[ls]);

    const labels = link.labels();
    if (!labels || !labels.length) continue;
    // Flow connectors already got their bordered PILL labels from the flow block above (applyFlowLinkStyle) — skip
    // the generic white-rect normalization so it doesn't clobber the pill back to a borderless body.
    const lblSrc = graph.getCell(link.get('source')?.id), lblTgt = graph.getCell(link.get('target')?.id);
    if (String(lblSrc?.get('type') || '').startsWith('df.Flow') || String(lblTgt?.get('type') || '').startsWith('df.Flow')) continue;
    // A custom Label color (the `fontColor` prop, link-props.js applyLinkFontColor) wins over the line colour, or
    // every load, tab switch and template insert would repaint the label back to the line colour (review H1-2).
    const textColor = link.prop('fontColor') || link.attr('line/stroke') || '#888888';
    const newLabels = labels.map(lbl => {
      const text = lbl.attrs?.text?.text || lbl.attrs?.label?.text || '';
      if (!text) return lbl;
      const fontSize = lbl.attrs?.text?.fontSize ?? 13;
      return {
        markup: [
          { tagName: 'rect', selector: 'body' },
          { tagName: 'text', selector: 'text' },
        ],
        attrs: {
          text: { text, fill: textColor, fontSize, fontWeight: 600, fontFamily: 'system-ui, -apple-system, sans-serif', textAnchor: 'middle', textVerticalAnchor: 'middle' },
          body: { ref: 'text', refWidth: 12, refHeight: 4, refX: -6, refY: -2, fill: 'var(--bg-canvas, #FFFFFF)', stroke: 'none', rx: 2, ry: 2 },
        },
        position: lbl.position || { distance: 0.5 },
      };
    });
    link.labels(newLabels);
  }
  // A Highlight State band, re-derived from `borderStyle` after every heal above has settled the line and its ends.
  for (const link of graph.getLinks()) if (drawsStateAsBand(link)) applyStateBand(link);

  // Force all link views to re-render (clears stale routing/connection-point caches)
  paper.updateViews();
}

// ── SimpleNode dynamic layout ───────────────────────────────────────
// Adjusts icon/label/subtitle positioning based on content:
//  - Text only (no icon): label centered
//  - Icon + text (no description): icon+text pair centered
//  - With description: icon+text top-left, description below full-width

export function updateSimpleNodeLayout(cell) {
  // df.Placeholder copies the SimpleNode geometry and always carries its ? glyph, so it takes the same pass: without
  // it a Description printed over the glyph (K8, 2026-10-15).
  const type = cell.get('type');
  if (type !== 'sf.SimpleNode' && type !== 'df.Placeholder') return;
  if (cell.get('iconMode')) return;

  const hasIcon = !!cell.attr('icon/href');
  const hasDescription = !!(cell.attr('subtitle/text'));

  // The title is left-aligned whenever the node has an icon or a description, and centred only on a plain text node
  // (1.30.0; owner, 2026-12-07). With an icon it starts 8 px after it (x 52), so icon and title read as one header
  // row; it used to centre in the space right of the icon, floating mid-card on a wide node while the description
  // under it started at the left edge. A node with a description and no icon already started its title at x 12.
  if (hasDescription) {
    // Icon + title in the header row, the description below across the full width
    if (hasIcon) {
      cell.attr({
        icon: { x: 12, y: 8, width: 32, height: 32 },
        label: {
          x: 52, y: 24,
          textAnchor: 'start', textVerticalAnchor: 'middle',
          textWrap: { width: 'calc(w - 64)', maxLineCount: 1, ellipsis: true },
        },
        subtitle: {
          // The wrap budget runs to the card's foot (1.30.0; a handoff from the diagram sessions, 2026-12-08: gap 12).
          // JointJS's textWrap reserves about 1.2 em a line while the lines draw 1 em apart, so a 6 px margin made an
          // 80 px card drop a second 14 px line it had room for. The description starts 4 px lower than it did (1.30.1;
          // owner, 2026-12-11: "quite tight now"): it touched the icon's foot (0 px) and sat 7 px under the title. +4
          // is the most that keeps both lines on an 80 px card; +6 cut the second to an ellipsis. Measured: 4 px under
          // the icon, 11 under the title, the two lines 6 px clear of the foot.
          x: 12, y: 46, visibility: 'visible',
          textAnchor: 'start', textVerticalAnchor: 'top',
          textWrap: { width: 'calc(w - 24)', height: 'calc(h - 46)', ellipsis: true },
        },
      });
    } else {
      cell.attr({
        icon: { width: 0, height: 0 },
        label: {
          x: 12, y: 16,
          textAnchor: 'start', textVerticalAnchor: 'middle',
          textWrap: { width: 'calc(w - 24)', maxLineCount: 1, ellipsis: true },
        },
        subtitle: {
          // 4 px lower than it was (1.30.1), as with an icon: 9 px under the title instead of 5.
          x: 12, y: 36, visibility: 'visible',
          textAnchor: 'start', textVerticalAnchor: 'top',
          textWrap: { width: 'calc(w - 24)', height: 'calc(h - 36)', ellipsis: true },
        },
      });
    }
  } else if (hasIcon) {
    // Icon left, the title starting after it, both centred vertically
    cell.attr({
      icon: { x: 12, y: 'calc(0.5*h - 16)', width: 32, height: 32 },
      label: {
        x: 52, y: 'calc(0.5*h)',
        textAnchor: 'start', textVerticalAnchor: 'middle',
        textWrap: { width: 'calc(w - 64)', maxLineCount: 4, ellipsis: true },
      },
      subtitle: { visibility: 'hidden' },
    });
  } else {
    // Text only — centered
    cell.attr({
      icon: { width: 0, height: 0 },
      label: {
        x: 'calc(0.5*w)', y: 'calc(0.5*h)',
        textAnchor: 'middle', textVerticalAnchor: 'middle',
        textWrap: { width: 'calc(w - 24)', maxLineCount: 4, ellipsis: true },
      },
      subtitle: { visibility: 'hidden' },
    });
  }
}

// ── Authored props -> the attrs that render them (owner call, 2026-09-25) ──────────────────────────────────────
// A shape's descriptive prop (`headerColor`, `lineStyle`, `eventType`, `fragmentLabel`, ...) renders only through its
// attrs, and only the stencil and the panel wrote both. propAttrPlan (diagram-schema.js) is the ONE table the
// validator reads too: it applies an authored prop to attrs still at their class default and leaves authored attrs
// alone, so anything saved from the app - where the two always agree - is untouched. Idempotent; non-silent like
// the heals above so the view repaints (the load guard records no history).
/** True when a sequence lane's saved port list is exactly what its builder makes from the lane's count and ratios: the
 *  same ids in the same order, groups and positions. The builders are deterministic `calc()` expressions, so an app
 *  save always matches and the loader leaves it alone. */
function lanePortsMatch(have, want) {
  return Array.isArray(have) && have.length === want.length && want.every((p, i) => {
    const h = have[i];
    return !!h && h.id === p.id && h.group === p.group && h.args?.x === p.args.x && h.args?.y === p.args.y;
  });
}

function applyAuthoredProps(el) {
  const type = el.get('type');
  const { patches } = propAttrPlan(type, (k) => el.get(k), (p) => el.attr(p));
  const paths = Object.keys(patches);
  for (const p of paths) el.attr(p, patches[p]);
  // The fragment's title TAB is a path sized to its text; the panel resizes it on every label edit.
  if (type === 'sf.SequenceFragment' && paths.includes('titleText/text')) joint.shapes.sf.updateFragmentTitleTab?.(el);
  // A Gantt bar takes its GROUP's colour, but the view recolours only on a groupId CHANGE, never on load - so a bar
  // authored into a group rendered the default blue. Same gate as the table: only a bar still on the default fill,
  // and never one the user coloured by hand (`colorManual`).
  if (type === 'sf.GanttTask' && el.get('groupId') && !el.get('colorManual') && el.attr('progressBar/fill') === '#1D73C9') {
    const tl = ganttTimelineFor(el);
    const grp = tl && (tl.get('groups') || []).find((g) => g && g.id === el.get('groupId'));
    if (grp && grp.color && grp.color !== '#1D73C9') el.attr('progressBar/fill', grp.color);
  }
}

// ── Theme-aware text contrast for hardcoded node colours ──────────────────────
// LLM-generated / imported diagrams routinely hardcode a light `body.fill` (e.g. #FFFFFF)
// tuned for light mode but leave label/subtitle on the theme default (var(--node-text)).
// In dark mode the theme text flips to light → invisible on the still-light body. When a
// SimpleNode's body is an explicit SOLID colour, bake a contrasting text colour (via util's
// nodeContrastText) for any label/subtitle still on the theme default — readable in BOTH
// themes, because an explicit body is theme-independent so the contrast is valid in light and
// dark alike. Explicit text colours (the author's choice) and theme-adaptive / translucent
// bodies are left untouched (the latter show the canvas, so the theme default is correct).

// A fill is "theme default" (safe to recolour) when it's absent or a CSS var() reference.
function isThemeDefaultFill(c) {
  return !c || (typeof c === 'string' && c.trim().startsWith('var('));
}

// Bake contrasting label/subtitle colours onto a SimpleNode whose body is an explicit solid
// colour, for any text still on the theme default. No-op for theme-adaptive bodies (text keeps
// adapting) and for explicitly-coloured text. Runs on load (migrateNodes); idempotent.
/** A Container whose header (`accent/fill`) is an explicit light colour keeps the default WHITE title, which vanishes on
 *  it (an authored or converted diagram, 1.30.0): the title turns dark, and the header icon follows it on the icon
 *  repaint. Only the default white is touched; a title colour the author chose stays. */
function applyContainerHeaderContrast(cell) {
  if (cell.get('type') !== 'sf.Container') return;
  const accent = String(cell.attr('accent/fill') || '');
  const ink = String(cell.attr('headerLabel/fill') || '#FFFFFF');
  if (!/^#[0-9a-f]{6}$/i.test(accent) || !/^#f{3}(f{3})?$/i.test(ink)) return;
  if (contrastTextColor(accent) === '#1C1E21') cell.attr('headerLabel/fill', '#1C1E21');
}

function applyNodeTextContrast(cell) {
  if (cell.get('type') !== 'sf.SimpleNode') return;
  const contrast = nodeContrastText(cell.attr('body/fill'));
  if (!contrast) return;
  if (isThemeDefaultFill(cell.attr('label/fill'))) cell.attr('label/fill', contrast.label);
  if (isThemeDefaultFill(cell.attr('subtitle/fill'))) cell.attr('subtitle/fill', contrast.subtitle);
}

// Optional header icon for a DataObject (Data Model / Data Mapping). Empty by
// default; when an icon is picked, show it on the LEFT of the header bar and shift
// the object-name label right to clear it. Mirrors updateSimpleNodeLayout — a
// standalone pass called on icon-pick (properties.js) + on load (migrateNodes),
// never from the view's update loop, so it sets attrs non-silently without churn.
/** An `sf.Link` authored as raw JSON - by an LLM, or by the flow converter's "Open in Salesforce" card - has
 *  no `iconImage/href`, because the data URI is generated at drop time by createElementFromComponent. The
 *  shape's default is an empty string, so the pill renders with a blank right end that reads as an empty
 *  circle. Fill it on load from the label colour, the same way the stencil would. Idempotent: an authored or
 *  recoloured icon is left alone. */
/** Every selector a shipped 1.22.0 build ever wrote a native `<title>` onto. See healLinkSublabel. */
const LINK_TITLE_TARGETS = ['root', 'body', 'label', 'iconImage', 'iconHit'];

/** Retire the sf.Link URL sublabel on load (1.22.0). At 10px inside a 220px pill it truncated to noise
 *  ("ma1781552930809. ...") and pushed the label off centre, so it is gone - the full URL is a native `<title>`
 *  tooltip on the body instead. A diagram saved before this still carries `domain/text`, and the selector is
 *  still in the markup, so it would keep rendering the old line forever without this. */
export function healLinkSublabel(cell) {
  if (cell.get('type') !== 'sf.Link') return;
  if (cell.attr('domain/text')) cell.attr('domain/text', '');
  // Hidden rather than empty: `textWrap` + `ellipsis` paints a lone "-" for an empty string.
  if (cell.attr('domain/visibility') !== 'hidden') cell.attr('domain/visibility', 'hidden');
  if (cell.attr('label/y') !== 'calc(0.5 * h)') cell.attr('label/y', 'calc(0.5 * h)');
  // Strip any native `<title>` a diagram carries from the two shipped attempts at this. The URL is an
  // app-owned tooltip now (js/canvas/cell-tooltip.js) and a native one alongside it would show twice.
  for (const sel of LINK_TITLE_TARGETS) {
    if (cell.attr(`${sel}/title`)) cell.attr(`${sel}/title`, '');
  }
}

export function healLinkIcon(cell) {
  if (cell.get('type') !== 'sf.Link' || cell.attr('iconImage/href')) return;
  const color = cell.attr('label/fill') || '#1D73C9';
  cell.attr('iconImage/href', getStencilSvgDataUri(COMPONENT_SVG.linkIcon, color, 20));
}

export function updateDataObjectHeaderLayout(cell) {
  if (cell.get('type') !== 'sf.DataObject') return;
  const hasIcon = !!cell.attr('headerIcon/href');
  // The wrap width moves WITH the x inset, or the label truncates at the wrong place: at x:32 a
  // `calc(w - 24)` box still starts 32px in and so overruns the card's right edge by 20px.
  if (hasIcon) {
    cell.attr({
      headerIcon: { x: 10, y: 8, width: 16, height: 16 },
      headerLabel: { x: 32, textWrap: { width: 'calc(w - 74)', maxLineCount: 1, ellipsis: true } },
    });
  } else {
    cell.attr({
      headerIcon: { width: 0, height: 0 },
      headerLabel: { x: 12, textWrap: { width: 'calc(w - 54)', maxLineCount: 1, ellipsis: true } },
    });
  }
}

// Optional header icon for a Container. The same icon-present / icon-absent layout switch as
// updateDataObjectHeaderLayout (and updateSimpleNodeLayout): with an icon, keep the 24px glyph at
// x:12 and the title clear of it at x:44; WITHOUT an icon, collapse the glyph and flush the title to
// x:12 (aligned with the description) so no empty whitespace is reserved where the icon would sit.
// Called on icon-pick (properties.js), stencil drop (stencil.js), and load (migrateNodes, AFTER
// migrateContainer so a legacy top-bar migration can't re-indent an icon-less container back to 44).
export function updateContainerHeaderLayout(cell) {
  if (cell.get('type') !== 'sf.Container') return;
  const hasIcon = !!cell.attr('headerIcon/href');
  if (hasIcon) {
    cell.attr({
      headerIcon: { x: 12, y: 9, width: 24, height: 24 },
      headerLabel: { x: 44 },
    });
  } else {
    cell.attr({
      headerIcon: { width: 0, height: 0 },
      headerLabel: { x: 12 },
    });
  }
}

// Gap between the two annotation tables in the flow diagram's left-hand column. Must match the converter's,
// which lays the column out from an ESTIMATE (see js/persistence/flow-convert.js).
const FLOW_COL_GAP = 40;

/**
 * Re-seat the Resources card against the flow card's MEASURED height.
 *
 * The converter has to guess how tall `__flowmeta` will render - it is a df.Table, and only the view can
 * measure wrapped text - so it estimates, then places `__flowresources` one gap below the estimate. df.TableView
 * then measures for real and resizes the model, and any shortfall in the estimate is taken straight out of that
 * gap: measured at 40px short on a flow with a long Description, which left the two tables touching with zero
 * clearance. One more wrapped line and they overlap.
 *
 * Estimating better only moves the threshold, so this stops estimating: once the view has resized the card, the
 * true height is known and Resources is placed against THAT. Load-time only (the pass runs under the JSON-load
 * guard, so no history entry and no dirty flag), and it never fires again - a user who drags the card afterwards
 * keeps their placement.
 */
export function alignFlowAnnotationColumn() {
  const { graph } = cctx;
  const meta = graph.getCell('__flowmeta');
  const res = graph.getCell('__flowresources');
  if (!meta || !res) return;
  const seat = () => {
    const y = meta.position().y + meta.size().height + FLOW_COL_GAP;
    if (Math.abs(res.position().y - y) > 0.5) res.position(res.position().x, y);
  };
  seat();
  // The paper renders synchronously, so by the time this pass runs the table has normally measured itself and
  // the call above is the one that does the work (removing it fails dev/tests/e2e/flow-card-height.spec.js).
  // The listener covers the OTHER branch in df.TableView: a first measurement of 0 - foreignObjects not laid out
  // yet - defers to requestAnimationFrame (`_mdRetry`) and resizes up to 8 frames later. Arm it only then, and
  // disarm it after that window: armed after a measurement had landed, it fired on the user's first collapse or
  // edit, moved Resources, and the next expand overlapped it (review H1-9). That path is not exercised by a test.
  const view = cctx.paper?.findViewByModel?.(meta);
  if (view && !view._mdRetry) return;
  meta.once('change:size', seat);
  setTimeout(() => meta.off('change:size', seat), 1000);
}

/** Put every Pill in its tier above the connectors (Z_PILL). A save before 1.27.0 holds 2400, and an authored file
 *  can hold anything - the reported one gave a Flow outcome pill its card's 2001, so its own connector ran through
 *  the text. The load guard keeps the z-tier listeners out, so this pass is the only way in. Re-ranks all pills when
 *  any is out of the tier, keeping their order among themselves. Idempotent. */
function liftPills(graph) {
  const inTier = (z) => z >= Z_PILL && z < Z_PILL + Z_TIER_SPAN;
  const pills = graph.getElements().filter((el) => el.get('type') === 'df.Pill');
  if (pills.every((p) => inTier(p.get('z')))) return;
  pills.map((p, i) => ({ p, i, z: p.get('z') ?? 0 }))
    .sort((a, b) => a.z - b.z || a.i - b.i)
    .forEach(({ p }, rank) => p.set('z', Z_PILL + Math.min(rank, Z_TIER_SPAN - 1)));
}

export function migrateNodes() {
  const { graph, refreshAllIconHrefs } = cctx;
  liftPills(graph);
  // Phase 4.5: convert legacy tasks[]-only Gantt timelines into real bars BEFORE the per-element pass. The new
  // dated bars appear in the snapshot below and re-run applyGanttGeometry idempotently (no move). No-op for a
  // timeline that already has bars (idempotent) or is group-bearing (kept on the legacy path).
  for (const tl of graph.getElements()) {
    if (tl.get('type') !== 'sf.GanttTimeline') continue;
    migrateGanttTimeline(tl);
    healTimelineEndDate(tl);   // the End Date is the last drawn day (review L2); the axis is unchanged
  }
  for (const el of graph.getElements()) {
    healLinkIcon(el);
    healLinkSublabel(el);
    applyAuthoredProps(el);
    if (el.get('type') === 'sf.SimpleNode' && !el.get('iconMode')) {
      updateSimpleNodeLayout(el);
      // Keep hardcoded light "cards" (common in LLM/imported diagrams) legible in dark mode:
      // bake a contrasting text colour when the body is an explicit solid but the text is the
      // theme default (which would otherwise flip to light and vanish on the light body).
      applyNodeTextContrast(el);
    } else if (el.get('type') === 'df.Placeholder') {
      updateSimpleNodeLayout(el);
    }
    // The Note dog-ear fold now tracks the border colour (#8). Reconcile older notes whose fold still carries
    // the legacy fixed tint so a custom border shows on the flipped corner. Idempotent + silent (no history).
    if (el.get('type') === 'sf.Note') {
      const border = el.attr('body/stroke');
      if (border && (el.attr('fold/fill') !== border || el.attr('fold/stroke') !== border)) {
        // Non-silent (like migrateLinks above) so the view repaints the fold; load is wrapped in the
        // JSON-loading guard, so this records no history entry.
        el.attr('fold/fill', border);
        el.attr('fold/stroke', border);
      }
      // A review comment (1.29.0) is a Note with a `comment`: its header is the author and date and its icon the comments
      // glyph. comments.js writes both when a comment is added or changed, but nothing did on load, so a comment authored
      // in JSON (the spec leaves its label to the app) read "Note" under a light bulb (latency importer, 2026-12-04).
      if (el.get('comment')) {
        const header = commentHeader(el.get('comment'));
        if (el.attr('label/text') !== header) el.attr('label/text', header);
        if (!el.attr('icon/href') && !el.get('iconCleared')) el.attr('icon/href', getIconDataUri('comments', el.attr('label/fill') || COMMENT_STYLE.ink, 20));
      }
      // Self-heal the default light-bulb icon (item 1.2). A Note with NO icon - an old note from before the
      // default, NOT one whose icon was a slim share-codec placeholder (those keep a data-icon-id and are
      // re-resolved by refreshAllIconHrefs) - heals back to the light-bulb, UNLESS the user explicitly removed
      // it (the persisted `iconCleared` flag). Idempotent + silent (load guard suppresses history/dirty).
      if (!el.attr('icon/href') && !el.get('iconCleared')) {
        el.attr('icon/href', getIconDataUri(NOTE_DEFAULT_ICON, el.attr('label/fill') || '#5D4037', 20));
      }
      // Keep the heading indent in sync with icon presence (flush-left when the user cleared the icon).
      updateNoteIconLayout(el);
    }
    // The field "Decommissioned" flag was renamed to "Deprecated" — carry the old
    // `decommissioned` property forward to `deprecated` so pre-rename diagrams keep
    // their marked fields. Silent (pure normalization, no history entry). Idempotent.
    if (el.get('type') === 'sf.DataObject') {
      const fields = el.get('fields');
      if (Array.isArray(fields) && fields.some(f => f && 'decommissioned' in f)) {
        el.set('fields', fields.map(f => {
          if (!f || !('decommissioned' in f)) return f;
          const { decommissioned, ...rest } = f;
          return { ...rest, deprecated: rest.deprecated ?? decommissioned };
        }), { silent: true });
      }
      // Re-apply the optional header-icon layout so a loaded object with an icon keeps
      // its right-shifted label (and one without stays left-aligned). Idempotent.
      updateDataObjectHeaderLayout(el);
      // Self-heal height for the v1.15.5 collapse toggle row: pre-1.15.5 saves sized the
      // object with a 4px bottom pad (`+ 4`); the persistent toggle row is now 18px, so an
      // un-migrated object would render the chevron overhanging its body by 14px. Recompute
      // to the canonical `HEADER_H + rows·ROW_H + TOGGLE_H` (rows=0 when collapsed) so the
      // body background contains the toggle. Idempotent: a no-op once heights already match.
      // Must be non-silent: the body rect (height = calc(h)) only repaints on a real change:size
      // — a silent resize leaves the stale height painted (verified — the async render does not
      // pick up a silent size change). Runs inside the load's setLoadingJSON guard, so it doesn't
      // count as a user edit (the autosave/dirty listener is wired after the initial restore).
      const HEADER_H = 32, ROW_H = 22, TOGGLE_H = 18;
      const rows = el.get('collapsed') ? 0 : Math.max(getVisibleDataObjectFields(el).length, 1);
      const wantH = HEADER_H + rows * ROW_H + TOGGLE_H;
      if (el.size().height !== wantH) el.resize(el.size().width, wantH);
    }
    // sf.Line stores its dash string directly on line/strokeDasharray; older
    // saves carry the pre-fix '3 4'/'16 8 2 8' values that no longer match the
    // picklist previews. Rewrite to the corrected '0 6'/'16 8' standards.
    if (el.get('type') === 'sf.Line') {
      const dash = el.attr('line/strokeDasharray');
      if (dash && LEGACY_DASH_REMAP[dash]) el.attr('line/strokeDasharray', LEGACY_DASH_REMAP[dash]);
    }
    // Migrate Container from old left-accent to new top-bar accent
    if (el.get('type') === 'sf.Container') {
      migrateContainer(el);
      // AFTER migrateContainer (which writes headerLabel x:44 for legacy top-bar migration): flush an
      // icon-less container's title to x:12 so older saves stop reserving empty icon whitespace. Idempotent.
      updateContainerHeaderLayout(el);
      applyContainerHeaderContrast(el);
    }
    // Migrate SequenceFragment: condition used to sit beside the title tab at
    // (x=72, y=14); it now sits below the tab at (x=8, y=34) on its own line.
    // Also recompute the trapezoid path so it adapts to the current label.
    if (el.get('type') === 'sf.SequenceFragment') {
      const cx = el.attr('conditionText/x');
      const cy = el.attr('conditionText/y');
      if (cx === 72 || cy === 14 || cx == null || cy == null) {
        el.attr('conditionText/x', 8);
        el.attr('conditionText/y', 34);
        el.attr('conditionText/textAnchor', 'start');
        el.attr('conditionText/textVerticalAnchor', 'middle');
      }
      joint.shapes.sf.updateFragmentTitleTab?.(el);
    }
    // Migrate SequenceParticipant: older saves have no bottom header/label
    // attrs and no showBottomLabel property. New diagrams default showBottom
    // to true; existing diagrams inherit true as well so the label mirror
    // appears on load — users can hide via the properties panel.
    if (el.get('type') === 'sf.SequenceParticipant') {
      const hasBottomAttrs = el.attr('labelBottom/text') !== undefined;
      // Always sync label text and accent/fill in case the top changed while
      // this diagram was open without syncing.
      joint.shapes.sf.syncParticipantBottomLabel?.(el);
      if (!hasBottomAttrs && el.get('showBottomLabel') === undefined) {
        el.set('showBottomLabel', true);
      }
      const show = el.get('showBottomLabel') !== false;
      const v = show ? 'visible' : 'hidden';
      el.attr('headerBottom/visibility', v);
      el.attr('headerBottomAccent/visibility', v);
      el.attr('labelBottom/visibility', v);
      el.attr('underlineBottom/visibility', v);
      // Ports follow the lane's count and its custom row positions (`lifelinePortRatios`), rebuilt when the saved list
      // is anything else (lanePortsMatch): an older participant saved with the top-only spacing gets the symmetric
      // [headerOffset, h - bottomOffset] one. A lane WITH ratios used to skip this "so we don't trample edits", but
      // the rebuild keeps the ratios, so all the skip did was keep the class's default ports for JSON that set ratios
      // and shipped no port list: links to a higher index dangled and the arrows collapsed (a report from another
      // session, 2026-12-07). An app save matches and is left as it is.
      {
        const n = lifelinePortCountOf(el.get('lifelinePortCount') || 5);
        const ratios = el.get('lifelinePortRatios');
        if (!lanePortsMatch(el.prop('ports/items'), buildSeqParticipantPorts(n, ratios))) joint.shapes.sf.rebuildSeqParticipantPorts?.(el, n, ratios);
      }
    }
    // SequenceActor: the shape defaults hide the lifeline + its hitbox and
    // ship with an empty port list, so importing a JSON that sets
    // `showLifeline: true` leaves the actor stuck looking collapsed until the
    // user toggles visibility in the properties panel — and that toggle
    // rewrites the port list, which can detach any links still pointing at
    // the original port IDs. Realize the stored state here so imports and
    // session restores match what the author saved.
    if (el.get('type') === 'sf.SequenceActor' && el.get('showLifeline')) {
      el.attr('lifeline/visibility', 'visible');
      el.attr('lifelineHitbox/visibility', 'visible');
      el.attr('lifelineHitbox/magnet', true);
      // The panel's toggle also RESIZES a collapsed actor (the stick figure alone is 92 tall, so its lifeline would
      // have no length); an actor authored with `showLifeline: true` at the default size needs the same.
      if (el.size().height < 120) el.resize(el.size().width, 340);
      // Ports follow the count and ratios, as a participant's do: rebuilt when the saved list is anything else (none
      // saved, or a list for another count). Port ids are index-based, so a rebuild keeps every link's endpoint.
      {
        const n = lifelinePortCountOf(el.get('lifelinePortCount') || 5);
        const ratios = el.get('lifelinePortRatios');
        if (!lanePortsMatch(el.prop('ports/items'), buildSeqActorPorts(n, ratios))) joint.shapes.sf.rebuildSeqActorPorts?.(el, n, ratios);
      }
    }
    // SequenceActivation: `lifelinePortCount` is what the panel edits, but only Participant and Actor ports were
    // rebuilt on load - an activation authored with 4 kept the class's own count, and a link to `seq-port-left-3`
    // dangled. Rebuild when the saved port list is not what the count and ratios build (an app save always is, so it
    // is untouched). Comparing positions, not only the count (1.30.0): ratios at the class's own count kept the even
    // default ports.
    if (el.get('type') === 'sf.SequenceActivation' && el.get('lifelinePortCount')) {
      const n = lifelinePortCountOf(el.get('lifelinePortCount'));
      const ratios = el.get('lifelinePortRatios');
      if (!lanePortsMatch(el.prop('ports/items'), buildSeqActivationPorts(n, ratios))) joint.shapes.sf.rebuildSeqActivationPorts?.(el, n, ratios);
    }
    // Gantt rework: a task bar's x + width DERIVE from its start/end dates against its timeline. (Load guard
    // suppresses history + markDirty for all of this.)
    //   v1.17.1 (Phase 1b): an explicitly-DATED bar is POSITIONED from its dates, so an LLM-authored (or
    //     table-edited) schedule lands on the right columns.
    //   v1.17.2 (Phase 2): a DATELESS bar (old, pre-dates diagram) is BACK-FILLED with dates derived from its
    //     current pixels - so it becomes real schedule data for the Table view / LLM, WITHOUT moving on screen.
    if (el.get('type') === 'sf.GanttTask') {
      // The BAR text is `attrs/label/text`; the panel/table use the `taskLabel` prop. The editor keeps them in
      // sync, but an LLM/JSON author commonly sets only `taskLabel` - so the bar would render the default "Task".
      // Fill the bar label from taskLabel when the author left it at the default (never clobber a real bar label).
      const tlbl = el.get('taskLabel');
      const cur = el.attr('label/text');
      if (tlbl && tlbl !== 'Task' && (!cur || cur === 'Task')) el.attr('label/text', tlbl);
      if (el.get('startDate') && el.get('endDate')) applyGanttGeometry(el);
      else backfillGanttDates(el);
    }
    // Milestones follow the same date-first rule (Phase B1): a DATED diamond is positioned from its date; a
    // DATELESS (legacy) one is back-filled with the date its current x implies — gaining data without moving.
    if (el.get('type') === 'sf.GanttMilestone') {
      if (el.get('milestoneDate')) applyGanttMilestoneGeometry(el);
      else { const d = deriveGanttMilestoneDate(el); if (d) el.set('milestoneDate', d); }
    }
    // Phase 6: a dated marker snaps to its column; a legacy dateless marker back-fills markerDate from its pixels.
    if (el.get('type') === 'sf.GanttMarker') {
      if (el.get('markerDate')) applyGanttMarkerGeometry(el);
      else { const d = deriveGanttMarkerDate(el); if (d) el.set('markerDate', d); }
    }
    // Phase 6: a GROUP-LINKED summary bar spans its tasks on load (an unlinked one keeps its manual pixels).
    if (el.get('type') === 'sf.GanttGroup' && el.get('groupId')) applyGanttGroupGeometry(el);
  }
  // Heal orderless bars: a GanttTask with no `order` (stencil drops carry none; legacy diagrams predate it) keeps
  // its manual Y while the panel rows it by `order` — so it paints in the wrong row vs its label (the "dragging
  // scrambles / bars don't match labels" report). Back-fill `order` from each timeline's current visual (Y) order,
  // then re-lay-out so every bar snaps to its panel row. Per-timeline, after the per-element geometry above.
  for (const tl of graph.getElements()) {
    if (tl.get('type') !== 'sf.GanttTimeline') continue;
    if (backfillGanttOrders(tl)) layoutTimelineTasks(tl);
  }
  // The flow diagram's annotation column, once the tables above have had a chance to measure themselves.
  alignFlowAnnotationColumn();
  // Shared-bus types: one full reroute pass at load - the column buses and the separation of different-looking links
  // both need every route - BEFORE the labels below are placed on the routes. One synchronous render at load.
  if (isSharedBusDiagram() && cctx.paper) rerouteAllLinks();   // flushes pending view updates first
  // ...and the connector labels, which can only be resolved once the links have a resolved ROUTE. Inside the
  // JSON-loading guard on purpose: history.js skips change:labels while it is set, so this costs no undo entry.
  resolveFlowLabelCollisions(cctx, { seededLabels: appSeededLabels });
  // Architecture, process and org (1.25.9): the collision-only pass Auto Layout runs, now on open too. A label that
  // collides with nothing stays exactly where the file put it; one on a card or on another label moves to the nearest
  // clear point of its own line. Before, these types opened with labels as authored, and a routing change could put
  // two midpoints on one spot until the next Auto Layout. Data models keep theirs: a join label describes its target.
  if (LOAD_LABEL_TYPES.has(cctx.getDiagramType?.())) resolveFlowLabelCollisions(cctx, { scope: 'any', collisionOnly: true });
  // Regenerate icon data URIs so all icons use current normalized viewBoxes
  refreshAllIconHrefs();
}

function migrateContainer(el) {
  const accentW = el.attr('accent/width');
  // Old containers had accent width=4 (left bar) — migrate to top bar
  if (accentW === 4 || accentW === '4') {
    const accentColor = el.attr('accent/fill') || 'var(--color-primary)';
    el.attr({
      accent: { x: 1, y: 1, width: 'calc(w - 2)', height: 40, rx: 11, ry: 11, fill: accentColor },
      accentFill: { x: 1, y: 20, width: 'calc(w - 2)', height: 21, fill: accentColor },
      headerIcon: { x: 12, y: 9 },
      headerLabel: { x: 44, y: 21, fill: '#FFFFFF' },
      headerSubtitle: { y: 50 },
    });
  }
  // Ensure accentFill exists for containers that don't have it yet
  if (!el.attr('accentFill/fill')) {
    const accentColor = el.attr('accent/fill') || 'var(--color-primary)';
    el.attr('accentFill/fill', accentColor);
  }
}
