// Salesforce Flow elements (df.Flow*) — the 'flow' diagram type's primary shapes (S1). registerFlow() is called
// by shapes.js register() AFTER registerCore() (which creates the joint.shapes.df namespace these attach to).
//
// ONE declarative table (FLOW_ELEMENTS) drives BOTH surfaces so the roster can never drift:
//   - this leaf's joint.dia.Element.define() loop (the 45 shape classes)
//   - FLOW_CATEGORIES + createElementFromComponent in components.js (imports FLOW_ELEMENTS from here)
// The three parity registries (ALLOWED_CELL_TYPES in persistence/diagram-schema.js, TYPE_LABELS + DEFAULT_SIZES
// in properties/type-meta.js) MUST list every 'df.Flow<cls>' as LITERAL lines — the registry-sync test parses
// their SOURCE text, so they can't be generated from this table. Keep them in step by hand (dev/tests/registry-sync).
//
// Element taxonomy + metadata-element names verified verbatim against the Metadata API Flow reference (2026-07-18).
// Per-kind field KEYS use the real subtype field name where a 1:1 field exists (triggerType, object, filters,
// actionName, actionType, flowName, waitEvents, collectionReference, conditions, assignmentItems); the rest are
// pragmatic free-text summary keys (components, outcomes, transformTarget, message, template, activation) per
// decision #9. `fieldLabels` overrides a field's panel label per element (the messaging sends label `template`
// per channel: Email / SMS / Message / Push Notification Message / In-App Message, matching Flow Builder). Every card
// icon is a verified SLDS STANDARD-sprite symbol id read from real Flow Builder HTML exports (S5) and baked WHITE
// on the category chip (getIconDataUri returns '' for an unknown id → invisible blank).
// NB per-kind keys avoid JointJS built-in cell attributes (source/target/vertices/router) — `transformTarget`,
// not `target`, so a change-listener never misfires on a link's endpoint change (caught in S1 e2e).

import { portGroups, portItems } from './ports.js?v=1.28.2';
import { getIconDataUri } from '../icons.js?v=1.28.2';

// Uniform card size for every element (decision #8/S1: "Uniform default size for all classes"). MUST equal the
// DEFAULT_SIZES entries in properties/type-meta.js or "Auto Size" snaps to a different box.
export const FLOW_W = 210;
export const FLOW_H = 56;

// Category colours + per-element icon tokens are VERIFIED against two real Flow Builder HTML exports
// (2026-07-18): the icon `standard:*` token and the icon-chip background were read from the exported DOM's
// computed styles. Flow Builder colours by PALETTE SECTION (not metadata type) - e.g. Einstein Decision is an
// `actionCall` but sits in the Logic section, so it is orange, not navy. The chip holds a WHITE standard glyph
// (icons.js bakes `getIconDataUri(token, '#FFFFFF')`; standard sprites win the id-collision so the token resolves
// to the colourful-icon glyph rendered white). ~4 tokens marked (best-match) weren't in either export - the
// closest SLDS standard/utility glyph, swap-in-ready when a top-up export arrives.
const C = {
  start:       '#0B827C', // teal        (measured)
  end:         '#EA001E', // red         (measured)
  interaction: '#032D60', // navy        (measured) - most Interaction elements
  screen:      '#1B96FF', // bright blue (measured) - Screen renders its own lighter blue, not the navy
  logic:       '#DD7A01', // orange      (measured)
  data:        '#FF538A', // pink        (measured)
  // NOT measured - Placeholder has no Flow Builder counterpart to read a colour from. A deliberate neutral grey:
  // it must read as "no category yet", so it cannot borrow any section's colour without implying a section.
  placeholder: '#747474',
  // Data 360 batch TRANSFORM nodes (1.28.2), measured from the owner's screenshot of the transform canvas
  // (2026-11-30, averaged over several nodes of each kind). Update is not on that canvas: it borrows Aggregate's.
  dtInput:     '#3ABCC6', // teal circle
  dtFilter:    '#0A73AF', // dark blue square
  dtTransform: '#1785E5', // blue square
  dtAppend:    '#FA8868', // coral diamond
  dtJoin:      '#F8AF54', // amber diamond
  dtAggregate: '#5F84D8', // indigo square
  dtOutput:    '#A96BDE', // purple circle
};

// The single source of truth. cls → class suffix (df.Flow<cls>); icon → SLDS symbol id (standard sprite unless
// noted); accent → chip colour (palette section); meta → the Flow metadata element (documentation only);
// fields → per-kind free-text prop keys.
export const FLOW_ELEMENTS = [
  // ── Start / End ── (round: the two terminal nodes use a CIRCLE chip in Flow Builder, not the element squircle)
  { cls: 'Start',                label: 'Start',                            icon: 'df-flow-start',        accent: C.start,       meta: 'start',              fields: ['processType', 'triggerType', 'object', 'filters', 'configuration'], round: true, iconDx: 2 }, // teal circle + custom EQUILATERAL play triangle (nudged right to optically centre the centroid)
  { cls: 'End',                  label: 'End',                              icon: 'stop',                 accent: C.end,         meta: '(UI-only)',          fields: [], round: true },                                     // red circle + stop square
  // ── Interaction (navy) ───────────────────────────────────────────────────
  { cls: 'Screen',               label: 'Screen',                           icon: 'screen',               accent: C.screen,      meta: 'screens',            fields: ['components'] },                                       // Screen uses its own bright blue (measured)
  { cls: 'Action',               label: 'Action',                           icon: 'custom_notification',  accent: C.interaction, meta: 'actionCalls',        fields: ['actionName', 'actionType'] },
  { cls: 'Apex',                 label: 'Apex Action',                      icon: 'apex',                 accent: C.interaction, meta: 'actionCalls (apex)', fields: ['actionName'] },  // own palette entry + standard:apex since Winter '27 (captured 2026-10-06)
  { cls: 'Subflow',              label: 'Subflow',                          icon: 'flow',                 accent: C.interaction, meta: 'subflows',           fields: ['flowName'] },
  { cls: 'SendToFlow',           label: 'Send to a Flow',                   icon: 'sales_cadence',        accent: C.interaction, meta: 'subflows (SendToFlow)', fields: ['flowName'] },
  // The messaging sends reference CMS/Marketing CONTENT: the primary field is labelled per channel in Flow Builder
  // (Email / SMS / Message / Push Notification Message / In-App Message) via `fieldLabels`, over a shared `template`
  // key. Send to Data 360 references an ACTIVATION definition (not content) → its own `activation` key.
  { cls: 'SendEmail',            label: 'Send Email Message',               icon: 'email',                accent: C.interaction, meta: 'actionCalls',        fields: ['template'], fieldLabels: { template: 'Email' } },
  { cls: 'SendSms',              label: 'Send SMS Message',                 icon: 'sms',                  accent: C.interaction, meta: 'actionCalls',        fields: ['template'], fieldLabels: { template: 'SMS' } },
  { cls: 'SendWhatsApp',         label: 'Send WhatsApp Message',            icon: 'whatsapp',             accent: C.interaction, meta: 'actionCalls',        fields: ['template'], fieldLabels: { template: 'Message' } },   // Flow Builder labels it 'Message' (owner-confirmed; help doc says 'WhatsApp')
  { cls: 'SendToData360',        label: 'Send to Data 360 Activation',      icon: 'custom_notification',  accent: C.interaction, meta: 'actionCalls (cdpSendToActivation)', fields: ['activation'] },                                       // references an API activation definition, not message content
  { cls: 'SendMobileApp',        label: 'Send Mobile App Message',          icon: 'custom_notification',  accent: C.interaction, meta: 'actionCalls',        fields: ['template'], fieldLabels: { template: 'Push Notification Message' } },
  { cls: 'SendMobileInApp',      label: 'Send Mobile In-App Message',       icon: 'custom_notification',  accent: C.interaction, meta: 'actionCalls',        fields: ['template'], fieldLabels: { template: 'In-App Message' } },  // best-match icon (same action family)
  { cls: 'ForwardToBot',         label: 'Forward to Bot or Agent',          icon: 'bot',                  accent: C.interaction, meta: 'actionCalls',        fields: ['actionName'] },
  { cls: 'RunAgent',             label: 'Run Agent',                        icon: 'agent_astro',          accent: C.interaction, meta: 'actionCalls (generateAiAgentResponse)', fields: ['actionName'] },
  { cls: 'CreateCampaignMember', label: 'Create Campaign Member',           icon: 'custom_notification',  accent: C.interaction, meta: 'actionCalls (addToCampaign)', fields: ['actionName', 'object'] },
  { cls: 'CreateTask',           label: 'Create Task',                      icon: 'custom_notification',  accent: C.interaction, meta: 'actionCalls (createTask)', fields: ['actionName'] },
  // Marketing completion actions (Winter '27 palette, captured 2026-10-06): the same navy action chip as Create Task.
  { cls: 'NotifyUser',           label: 'Notify User',                      icon: 'custom_notification',  accent: C.interaction, meta: 'actionCalls (notifyUser)', fields: ['actionName'] },
  { cls: 'AssignToUser',         label: 'Assign to User',                   icon: 'custom_notification',  accent: C.interaction, meta: 'actionCalls (assignToUser)', fields: ['actionName'] },
  { cls: 'AssignToQueue',        label: 'Assign to Queue',                  icon: 'custom_notification',  accent: C.interaction, meta: 'actionCalls (assignToQueue)', fields: ['actionName'] },
  { cls: 'NotifyAssignedUser',   label: 'Notify Assigned User',             icon: 'custom_notification',  accent: C.interaction, meta: 'actionCalls (notifyAssignedUser)', fields: ['actionName'] },
  { cls: 'Exit',                 label: 'Exit from a Flow',                 icon: 'outcome',              accent: C.interaction, meta: 'actionCalls (exitIndividualsFromFlow)', fields: [] },
  // Orchestrator / ApprovalWorkflow. Filed under Interaction because a stage is a container of HUMAN steps
  // (stepApproval / stepInteractive) - it belongs with Screen and Action, not with Decision and Loop. There is
  // still deliberately no df.FlowStageStep sibling, but no longer because a step does not deserve a card: the
  // converter's opt-in `--expand-stages` draws one per step (see js/persistence/flow-convert.js). It reuses the
  // shapes above instead, because an approval step IS an action call, a background step invokes a flow, and an
  // interactive step puts a screen in front of a person - a fourth class would only rename what these already say.
  { cls: 'Stage',                label: 'Stage',                            icon: 'stage',                accent: C.interaction, meta: 'orchestratedStages', fields: ['stageSteps'] },
  // ── Logic (orange) ───────────────────────────────────────────────────────
  { cls: 'Assignment',           label: 'Assignment',                       icon: 'assignment',           accent: C.logic,       meta: 'assignments',        fields: ['assignmentItems'] },
  { cls: 'Decision',             label: 'Decision',                         icon: 'decision',             accent: C.logic,       meta: 'decisions',          fields: ['outcomes'] },
  // Decision variants (Winter '27): own palette entries and icons, `decisions` with an elementSubtype.
  { cls: 'SplitByDate',          label: 'Split by Date',                    icon: 'event',                accent: C.logic,       meta: 'decisions (SplitPathByDate)', fields: ['outcomes'] },
  { cls: 'SplitByFieldValue',    label: 'Split by Field Value',             icon: 'textbox',              accent: C.logic,       meta: 'decisions (SplitPathByField)', fields: ['outcomes'] },
  { cls: 'Loop',                 label: 'Loop',                             icon: 'loop',                 accent: C.logic,       meta: 'loops',              fields: ['collectionReference'] },
  { cls: 'Transform',            label: 'Transform',                        icon: 'data_mapping',         accent: C.logic,       meta: 'transforms',         fields: ['transformTarget'] },
  { cls: 'PathExperiment',       label: 'Path Experiment',                  icon: 'path_experiment',      accent: C.logic,       meta: 'experiments',        fields: ['outcomes'] },
  { cls: 'PersonalizePaths',     label: 'Personalize Paths',                icon: 'aggregate',            accent: C.logic,       meta: 'experiments (PersonalizedPaths)', fields: ['outcomes'] },
  { cls: 'CollectionSort',       label: 'Collection Sort',                  icon: 'sort',                 accent: C.logic,       meta: 'collectionProcessors', fields: ['collectionReference'] },
  { cls: 'CollectionFilter',     label: 'Collection Filter',                icon: 'filter',               accent: C.logic,       meta: 'collectionProcessors', fields: ['collectionReference', 'conditions'] },
  { cls: 'Wait',                 label: 'Wait for Amount of Time',          icon: 'today',                accent: C.logic,       meta: 'waits',              fields: ['waitEvents'] },
  { cls: 'WaitUntilDate',        label: 'Wait Until Date',                  icon: 'today',                accent: C.logic,       meta: 'waits',              fields: ['waitEvents'] },
  { cls: 'WaitUntilEvent',       label: 'Wait Until Event',                 icon: 'today',                accent: C.logic,       meta: 'waits',              fields: ['waitEvents'] },
  { cls: 'WaitForConditions',    label: 'Wait for Conditions',              icon: 'today',                accent: C.logic,       meta: 'waits (no elementSubtype)', fields: ['waitEvents'] },  // the original Wait (Pause) element, renamed
  { cls: 'EinsteinDecision',     label: 'Einstein Decision',                icon: 'story',                accent: C.logic,       meta: 'actionCalls (einsteinDecidePath)', fields: ['actionName'] },
  { cls: 'DetermineCrmRecord',   label: 'Determine CRM Record for Individual', icon: 'record',            accent: C.logic,       meta: 'actionCalls (determineCrmRecordForIndv)', fields: ['actionName'] },
  // ── Data (pink) ──────────────────────────────────────────────────────────
  { cls: 'GetRecords',           label: 'Get Records',                      icon: 'record_lookup',        accent: C.data,        meta: 'recordLookups',      fields: ['object', 'filters'] },
  { cls: 'CreateRecords',        label: 'Create Records',                   icon: 'record_create',        accent: C.data,        meta: 'recordCreates',      fields: ['object'] },
  { cls: 'UpdateRecords',        label: 'Update Records',                   icon: 'record_update',        accent: C.data,        meta: 'recordUpdates',      fields: ['object', 'filters'] },
  { cls: 'DeleteRecords',        label: 'Delete Records',                   icon: 'record_delete',        accent: C.data,        meta: 'recordDeletes',      fields: ['object', 'filters'] },
  { cls: 'Rollback',             label: 'Roll Back Records',                icon: 'recent',               accent: C.data,        meta: 'recordRollbacks',    fields: [] },                                                  // standard:recent (export-verified)
  // ── Planning (grey) - UI-only, no Flow metadata counterpart ───────────────
  // A step the author knows belongs here but has not defined yet. `dashed` is the only visual signal that
  // separates it from a real card, and it is why the row carries a flag the define() loop reads rather than a
  // one-off class. Deliberately NOT emitted by the flow converter: an empty branch in a real org means "do
  // nothing and continue", not "undefined", and inventing an element that is absent from the org would
  // misrepresent the very thing an imported diagram exists to document.
  { cls: 'Placeholder',          label: 'Placeholder',                      icon: 'question_mark',        accent: C.placeholder, meta: '(UI-only)',          fields: [], dashed: true },
  // ── Data 360 batch transform (1.28.2) ────────────────────────────────────
  // Not Flow Builder elements: the nodes of a Data 360 batch data transform, drawn on the Flow canvas because a
  // transform is the same kind of picture (typed steps joined by connectors). Shape, colour and glyph follow the
  // transform canvas: circles for Input and Output, diamonds for Append and Join, squares for the rest. `utility-*`
  // icons are the utility sprite's glyph where the standard sprite holds the same id (js/icons.js).
  { cls: 'DtInput',              label: 'Input',                            icon: 'utility-data_lake_objects', accent: C.dtInput, meta: 'transform: load', fields: ['object'], round: true, iconSize: 18 },
  { cls: 'DtFilter',             label: 'Filter',                           icon: 'filter',               accent: C.dtFilter,    meta: 'transform: filter', fields: [] },
  { cls: 'DtTransform',          label: 'Transform',                        icon: 'magicwand',            accent: C.dtTransform, meta: 'transform: formula and other transformations', fields: [] },
  { cls: 'DtAppend',             label: 'Append',                           icon: 'jump_to_right',        accent: C.dtAppend,    meta: 'transform: appendV2', fields: [], diamond: true },
  { cls: 'DtJoin',               label: 'Join',                             icon: 'join',                 accent: C.dtJoin,      meta: 'transform: join',   fields: [], diamond: true },
  { cls: 'DtAggregate',          label: 'Aggregate',                        icon: 'utility-aggregate',    accent: C.dtAggregate, meta: 'transform: aggregate', fields: [] },
  { cls: 'DtUpdate',             label: 'Update',                           icon: 'replace',              accent: C.dtAggregate, meta: 'transform: update', fields: [] },
  { cls: 'DtOutput',             label: 'Output',                           icon: 'utility-data_lake_objects', accent: C.dtOutput, meta: 'transform: outputD360', fields: ['object'], round: true, iconSize: 18 },
  // NB: Recommendation Assignment + Custom Error were REMOVED (2026-07-19, owner) - their icons couldn't be found
  // in Salesforce to verify; re-add when a real export confirms them.
];

// Every per-kind field key across the roster, plus the uniform trio — imported by history.js CONTENT_PROPS
// (so edits are undoable) and by the property renderer. De-duplicated + stable-ordered.
export const FLOW_CONTENT_PROPS = [
  'name', 'apiName', 'description',
  ...[...new Set(FLOW_ELEMENTS.flatMap((e) => e.fields))],
];

export function registerFlow() {
  for (const el of FLOW_ELEMENTS) {
    // The 32px chip sits at x=8 (centre x=24). Square element icons fill a 24px box; the ROUND terminal nodes
    // (Start/End) take a SMALLER 14px glyph so the white shape reads as a small square/triangle inside the circle
    // (matching Flow Builder), and `iconDx` optically re-centres an asymmetric glyph (the play triangle).
    // A DIAMOND chip (Data 360 Append / Join) is a 24px square turned 45 degrees, so its glyph is smaller too.
    const iconSz = el.iconSize || (el.round ? 14 : el.diamond ? 16 : 24);
    const iconX = 24 - iconSz / 2 + (el.iconDx || 0);
    const iconY = `calc(0.5 * h - ${iconSz / 2})`;
    joint.dia.Element.define(
      'df.Flow' + el.cls,
      {
        size: { width: FLOW_W, height: FLOW_H },
        z: 2000, // Node tier (2000-2499) — same as every other primary card
        // Top-level content props (the persisted schema; a future flow-import extension maps onto these).
        // `name` seeds the visible label; apiName/description/per-kind fields default empty so they don't
        // bloat saves until authored.
        name: el.label,
        attrs: {
          body: {
            width: 'calc(w)', height: 'calc(h)', rx: 8, ry: 8,
            fill: 'var(--node-bg)', stroke: 'var(--node-border)', strokeWidth: 1,
            // A DASHED body is the whole visual grammar of "not defined yet". It is a default attr, not a hard
            // override, so the Shape state control (Added/Changed/Removed/Deferred) still stashes it into
            // `_origBorder` and restores it losslessly on None - see SHAPE_STATE_STYLES in properties.js.
            ...(el.dashed ? { strokeDasharray: '6 4' } : {}),
          },
          iconChip: el.diamond ? {
            // Turned about its OWN centre (transform-box), so it stays centred whatever height the card is given.
            x: 12, y: 'calc(0.5 * h - 12)', width: 24, height: 24, rx: 3, ry: 3, fill: el.accent,
            style: { transformBox: 'fill-box', transformOrigin: 'center', transform: 'rotate(45deg)' },
          } : {
            x: 8, y: 'calc(0.5 * h - 16)', width: 32, height: 32,
            rx: el.round ? 16 : 8, ry: el.round ? 16 : 8,   // round → full circle (Start/End); else element squircle
            fill: el.accent,
          },
          icon: {
            x: iconX, y: iconY, width: iconSz, height: iconSz, href: '',
          },
          label: {
            x: 52, y: 'calc(0.5 * h)',
            textAnchor: 'start', textVerticalAnchor: 'middle',
            fontSize: 13, fontFamily: 'system-ui, -apple-system, sans-serif',
            fill: 'var(--node-text)', text: el.label,
            textWrap: { width: 'calc(w - 64)', maxLineCount: 2, ellipsis: true },
          },
          subtitle: {
            x: 52, y: 'calc(0.5 * h + 14)',
            textAnchor: 'start', textVerticalAnchor: 'middle',
            fontSize: 11, fontFamily: 'system-ui, -apple-system, sans-serif',
            fill: 'var(--node-subtitle)', text: '', visibility: 'hidden',
            textWrap: { width: 'calc(w - 64)', maxLineCount: 1, ellipsis: true },
          },
        },
        ports: { groups: portGroups, items: portItems },
      },
      {
        markup: [
          { tagName: 'rect', selector: 'body' },
          { tagName: 'rect', selector: 'iconChip' },
          { tagName: 'image', selector: 'icon' },
          { tagName: 'text', selector: 'label' },
          { tagName: 'text', selector: 'subtitle' },
        ],
        // Model-level binding (df.Pill pattern — NEVER a view render(), which the async paper drops; gotcha 11.50).
        // `name` → the visible label (top); the ELEMENT TYPE → the grey subtitle below it, mirroring the Flow
        // Builder canvas (Name on top, element type underneath). apiName is an editable panel field for
        // documentation but is NOT shown on the card. When name is re-centred by S3 layout or edited in the panel,
        // the card repaints from the model.
        // The icon is INTRINSIC to the element type, so bake the canonical white SLDS glyph onto the chip whenever
        // it's missing — this makes an LLM-authored cell (which never sets icon/href) self-iconize, exactly like a
        // stencil drop. This is the FRESH-DROP path (empty href). A RELOAD restores a slimmed `data-icon-id`
        // placeholder (non-empty), so this guard skips it; icon-refresh.js's df.Flow* branch re-resolves that
        // placeholder to the white glyph on load (missing that branch broke every flow icon on refresh).
        initialize() {
          joint.dia.Element.prototype.initialize.apply(this, arguments);
          this.on('change:name', () => this._syncFlowText());
          this._syncFlowText();
          if (!this.attr('icon/href')) {
            const href = getIconDataUri(el.icon, '#FFFFFF', 24);
            if (href) this.attr('icon/href', href);
          }
        },
        _syncFlowText() {
          const typeLabel = el.label;
          const name = this.get('name');
          const nameStr = typeof name === 'string' ? name.trim() : '';
          // A DISTINCT name shows on top with the element TYPE beneath it ("Segment Flow / Start"). An EMPTY name
          // (or a name equal to the type) shows the TYPE as the single line — the card is NEVER blank (it used to
          // go fully empty when the Name field was cleared, since the subtitle also hid).
          const named = nameStr !== '' && nameStr !== typeLabel;
          this.attr('label/text', named ? name : typeLabel);
          this.attr('subtitle/text', typeLabel);
          this.attr('subtitle/visibility', named ? 'visible' : 'hidden');
          // Nudge the label up when the type line shows so the pair stays visually centred.
          this.attr('label/y', named ? 'calc(0.5 * h - 8)' : 'calc(0.5 * h)');
        },
      }
    );
  }
}
