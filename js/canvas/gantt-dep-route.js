// Gantt dependency route: the corner points of one dependency line, from plain boxes (1.30.2). Pure (no DOM, no graph),
// so the geometry is unit-tested (dev/tests/gantt-dep-route.test.js); sfGanttDepConnector (link-styles.js) feeds it the
// live boxes and rounds the corners.
//
// Until 1.30.2 every line took 14 px out of the predecessor and 27 px into the successor (a stub plus the arrowhead), so
// any gap under 41 px doubled back in an S, and the S ran down the edge of whatever bar started 27 px earlier. An hour
// column is 54 px: on an hour-view schedule (owner, 2026-12-16) nearly every dependency did.

const STUB = 14;         // a straight run out of the predecessor, and into the arrowhead, when there is room
export const ARROW = 13; // the line ends this far off the successor: the 14 px arrowhead's tip lands on its edge
const MIN_FREE = 8;      // the least room, besides the arrowhead, for one clean step between two bars
const INSET = 10;        // how far inside the successor's near end a line coming from above or below lands
const CLEAR = 3;         // a drop this close to a bar's side still reads as touching it

/** How far from its ends a line turns: half the room between the two bars when that is tight, else the full stub. Null
 *  when there is no room for a step at all, or the two ends do not face each other. */
function turn(sb, tb, sDir, tDir) {
  if (sDir !== -tDir || Math.abs(sb.y + sb.height / 2 - tb.y - tb.height / 2) < 1) return null;
  const free = ((tDir > 0 ? tb.x + tb.width : tb.x) - (sDir > 0 ? sb.x + sb.width : sb.x)) * sDir - ARROW;
  return free >= MIN_FREE ? Math.min(STUB, free / 2) : null;
}

/** Lines that leave one bar, or enter one, turn at the same distance from it, so they run as one trunk: the tightest
 *  line's distance. `family` is every line at that end, this one included, as { sb, tb, sDir, tDir }. */
export const trunkTurn = (family) => Math.min(STUB, ...family.map((l) => turn(l.sb, l.tb, l.sDir, l.tDir)).filter((v) => v != null));

/**
 * @param {{x:number,y:number,width:number,height:number}} sb  the predecessor's box
 * @param {{x:number,y:number,width:number,height:number}} tb  the successor's box
 * @param {object} [o]
 * @param {1|-1} [o.sDir]  the side the line leaves from: 1 right, -1 left
 * @param {1|-1} [o.tDir]  the side it enters: -1 left, 1 right
 * @param {boolean} [o.fromMilestone]  the predecessor is a diamond: no duration, so its moment is its centre
 * @param {boolean} [o.toMilestone]    the successor is a diamond, with its name above it
 * @param {Array<{x:number,y:number,width:number,height:number}>} [o.bars]  the other bars, to keep a drop off them
 * @param {number} [o.out]  where lines leaving the predecessor turn (trunkTurn of them)
 * @param {number} [o.into] where lines entering the successor turn (trunkTurn of them)
 * @param {boolean} [o.fansOut]  other lines leave the predecessor from the same side
 * @returns {Array<{x:number,y:number}>}
 */
export function ganttDepPoints(sb, tb, { sDir = 1, tDir = -1, fromMilestone = false, toMilestone = false, bars = [], out = STUB, into = STUB, fansOut = false } = {}) {
  const s = { x: sDir > 0 ? sb.x + sb.width : sb.x, y: sb.y + sb.height / 2 };
  const edge = tDir > 0 ? tb.x + tb.width : tb.x;
  const ty = tb.y + tb.height / 2;
  const t = { x: edge + tDir * ARROW, y: ty };
  const dir = Math.sign(ty - s.y);      // 1 the successor is below, -1 above, 0 on the same row
  const facing = sDir === -tDir;        // finish-to-start and start-to-finish: the two ends look at each other
  const gap = (edge - s.x) * sDir;      // the room between them; negative when they overlap
  const passes = (x) => !bars.some((b) => x > b.x - CLEAR && x < b.x + b.width + CLEAR
    && b.y + b.height / 2 > Math.min(s.y, ty) && b.y + b.height / 2 < Math.max(s.y, ty));

  // From a milestone to anything below: straight down from the diamond at its own moment, then along the successor's row
  // to it. The time between the two is the wait, drawn where the wait happens, and the line enters level with the
  // diamond, clear of the name above it.
  if (fromMilestone && facing && dir > 0) {
    const cx = sb.x + sb.width / 2, foot = { x: cx, y: sb.y + sb.height };
    // The last diamond of a path sits on the end of a bar that fills its row, so the row has no room for the line. It
    // steps over to the diamond just above that bar and enters it from the top (its name is beside it there, not above).
    // Until 1.30.3 it landed on the bar where it reached it, short of the diamond with no arrowhead in sight (owner,
    // 2026-12-16).
    const under = bars.find((b) => b.y <= ty && b.y + b.height >= ty && cx >= b.x + CLEAR && cx <= b.x + b.width - CLEAR);
    if (under) {
      const tcx = tb.x + tb.width / 2, top = tb.y - ARROW;
      if (top - foot.y >= 4) {
        if (Math.abs(tcx - cx) < 2) return [foot, { x: tcx, y: top }];
        const lane = foot.y + Math.max(2, Math.min(STUB, (top - foot.y) / 2));
        return [foot, { x: cx, y: lane }, { x: tcx, y: lane }, { x: tcx, y: top }];
      }
      return [foot, { x: cx, y: under.y - ARROW }];
    }
    if ((edge - cx) * sDir >= ARROW + 1) return [foot, { x: cx, y: ty }, t];
  }

  if (facing && dir === 0 && gap >= ARROW) return [s, t];

  if (facing && dir !== 0) {
    // One step in the room there is: in its middle, or on the trunk its siblings share. From 41 px up the older route
    // below has its full stubs.
    const free = gap - ARROW;
    // The step's column must not run through a bar in a row between the two (2026-12-16: a ledger bar one row down
    // filled the whole gap, and the step drew straight through it). Then it lands on the successor from above instead.
    const stepX = free >= MIN_FREE && free < 2 * STUB ? (fansOut ? s.x + sDir * out : t.x + tDir * into) : null;
    if (stepX != null && passes(stepX)) return [s, { x: stepX, y: s.y }, { x: stepX, y: ty }, t];
    // Back to back, or a few pixels apart: no room for the arrowhead between them, so it lands on the successor's top
    // (or foot), just inside its start. Not through a bar in between: two tasks that start together after one
    // predecessor would read as a chain. Not onto a milestone, whose name is there. And only for a predecessor's one
    // line: beside the trunk of a fan, the drop tangled with it.
    if ((free < MIN_FREE || stepX != null) && !toMilestone && !fansOut) {
      const x = edge + sDir * Math.min(INSET, tb.width / 2);
      const end = (dir > 0 ? tb.y : tb.y + tb.height) - dir * ARROW;
      if ((x - s.x) * sDir >= 6 && (end - s.y) * dir >= 6 && passes(x)) return [s, { x, y: s.y }, { x, y: end }];
    }
  }

  // Everything else: out on a stub, along the predecessor's near border, one jump to the successor's row, in on a stub.
  // The long run hugs the predecessor's own row instead of crossing the bars between the two, and when they overlap the
  // same four corners wrap back between the rows.
  const A = { x: s.x + sDir * out, y: s.y };
  const D = { x: t.x + tDir * into, y: ty };
  if (dir === 0) return [s, A, D, t];
  const border = dir > 0 ? sb.y + sb.height + 6 : sb.y - 6;
  return [s, A, { x: A.x, y: border }, { x: D.x, y: border }, D, t];
}
