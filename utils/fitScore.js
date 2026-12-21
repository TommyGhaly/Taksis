/**
 * fitScore — how good a choice each candidate is for one slot, as a 0..1
 * "temperature" for the switching modal in Edit Schedule.
 *
 * This is a port of the backend's scoring, so the colour agrees with what the
 * replacement picker would suggest:
 *
 *   score_for_role + memory_bonus      backend/functions/files/schedule_generation.py
 *   role_gap_bonus, OLDER_ALTAR_AGE    same file, "Replacement-only terms"
 *
 * Keep the constants and ROLE_RULES in step with that file. The inputs come
 * from the church document's `deacons` roster — the same entries the backend
 * scores — plus `scheduleWeights` and `reliableUids` from that document.
 */

import { weeksBetween } from "./dateKeys";

const RANK_CHANTER = "Chanter (Epsaltos)";
const ROTATION_WEIGHT = 4;
const AGE_WINDOW_BONUS = 30;
const ROLE_HISTORY_WINDOW = 8;
const RELIABILITY_PENALTY = 40;
const ROLE_GAP_BONUS = 10;
// find_replacement's repeat rule: points per recently accepted suggestion.
const REPEAT_ACCEPT_PENALTY = 15;
const REPEAT_ACCEPT_CAP = 3;
export const REPEAT_ACCEPT_WINDOW_WEEKS = 8;
export const OLDER_ALTAR_AGE = 16;
const WILSON_Z = 1.96;

const DEFAULT_WEIGHTS = { reliability: 0.8, famine: 8.0, role_repeat: 10.0 };

const ROLE_RULES = {
  matins: { ageWindow: [13, 25], frequency: [3, 0.4], experience: [4, 0.12], chanter: null, ageFloor: null, cooldown: 2 },
  third: { ageWindow: [9, 18], frequency: [3, 0.4], experience: null, chanter: { bonus: 12 }, ageFloor: null, cooldown: 2 },
  sixth: { ageWindow: [9, 18], frequency: [3, 0.4], experience: null, chanter: { bonus: 12 }, ageFloor: null, cooldown: 2 },
  pauline: { ageWindow: [14, 45], frequency: [3, 0.4], experience: null, chanter: { exclude: true, nonChanter: 2.4 }, ageFloor: 12, cooldown: 2 },
  catholic: { ageWindow: [14, 45], frequency: [3, 0.4], experience: null, chanter: { exclude: true, nonChanter: 2.4 }, ageFloor: 12, cooldown: 2 },
  praxis: { ageWindow: [16, 45], frequency: [3, 0.4], experience: null, chanter: { exclude: true, nonChanter: 2.4 }, ageFloor: 12, cooldown: 3 },
  gospel: { ageWindow: [18, 55], frequency: [5, 5], experience: [5, 5], chanter: { exclude: true, nonChanter: 5 }, ageFloor: 15, cooldown: 3 },
  water: { ageWindow: [16, 40], frequency: [6, 0.4], experience: [7, 0.23], chanter: null, ageFloor: 10, cooldown: 2 },
  wine: { ageWindow: [26, 60], frequency: [7, 0.4], experience: [8.4, 0.23], chanter: null, ageFloor: 18, cooldown: 2 },
  altar: { ageWindow: [11, 25], frequency: [4, 0.4], experience: null, chanter: null, ageFloor: null, cooldown: 2 },
};

/**
 * Why someone is a poor pick regardless of score. Ordered most severe first,
 * matching the backend's fallback tiers (and, last, the altar rule).
 */
export const BLOCKERS = {
  away: "Said they're away",
  underAge: "Too young for this role",
  chanter: "Chanters don't read this",
  cooldown: "Served too recently",
  needsOlder: "Altar needs someone 16+",
};

const num = (v, fallback = 0) => {
  const n = typeof v === "number" ? v : parseFloat(v);
  return Number.isFinite(n) ? n : fallback;
};

export const ageOf = (deacon) => Math.trunc(num(deacon?.age));

function wilsonLowerBound(successes, trials) {
  if (!trials) return null;
  const p = successes / trials;
  const z2 = WILSON_Z * WILSON_Z;
  const denominator = 1 + z2 / trials;
  const centre = p + z2 / (2 * trials);
  const margin = WILSON_Z * Math.sqrt((p * (1 - p) + z2 / (4 * trials)) / trials);
  return Math.max(0, (centre - margin) / denominator) * 100;
}

export function reliabilityScore(deacon) {
  const assigned = deacon?.assignedCount || 0;
  const declined = deacon?.declinedCount || 0;
  return wilsonLowerBound(Math.max(0, assigned - declined), assigned);
}

function median(values) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Roster-level values, computed once per roster (build_context). */
export function buildFitContext(roster = [], scheduleWeights = null, reliableUids = [], recentAccepts = {}) {
  const weights = { ...DEFAULT_WEIGHTS };
  Object.entries(scheduleWeights || {}).forEach(([key, value]) => {
    if (key in weights && Number.isFinite(parseFloat(value))) weights[key] = parseFloat(value);
  });
  const byUid = new Map();
  roster.forEach((d) => d?.uid && byUid.set(d.uid, d));
  return {
    weights,
    medianAssigned: median(roster.map((d) => d?.assignedCount || 0)),
    byUid,
    reliable: new Set(reliableUids || []),
    // uid -> accepted replacement suggestions in the last few weeks.
    recentAccepts: recentAccepts || {},
  };
}

/**
 * The backend score for one person in one role, before the fallback tiers,
 * plus the blocker that would put them in one. `weeksSince` is passed in
 * because the roster's value is "as of today", not as of the week being edited.
 */
export function rawScore(deacon, role, weeksSince, ctx) {
  const rule = ROLE_RULES[role];
  const age = ageOf(deacon);
  const { weights } = ctx;
  const reliability = reliabilityScore(deacon);

  let rotation = 1;
  if (weights.reliability && reliability !== null) {
    rotation = 1 - weights.reliability * (1 - reliability / 100);
  }

  let value = weeksSince * ROTATION_WEIGHT * rotation;
  if (age >= rule.ageWindow[0] && age < rule.ageWindow[1]) value += AGE_WINDOW_BONUS;
  value += (num(deacon.frequency, 1) - rule.frequency[0]) * rule.frequency[1];
  if (rule.experience) {
    value += (Math.trunc(num(deacon.experience)) - rule.experience[0]) * rule.experience[1];
  }

  let blocker = null;
  if (rule.chanter) {
    if (deacon.rank === RANK_CHANTER) {
      if (rule.chanter.exclude) blocker = "chanter";
      else value += rule.chanter.bonus || 0;
    } else {
      value += rule.chanter.nonChanter || 0;
    }
  }

  // memory_bonus
  if (weights.reliability && reliability !== null) {
    value -= (1 - reliability / 100) * weights.reliability * RELIABILITY_PENALTY;
  }
  if (weights.famine && ctx.medianAssigned > 0) {
    const deficit = ctx.medianAssigned - (deacon.assignedCount || 0);
    if (deficit > 0) value += Math.min(1, deficit / ctx.medianAssigned) * weights.famine;
  }
  const history = (deacon.roleHistory || []).slice(0, ROLE_HISTORY_WINDOW);
  if (weights.role_repeat && history.length) {
    const repeats = history.filter((r) => r === role).length;
    value -= (repeats / ROLE_HISTORY_WINDOW) * weights.role_repeat;
  }
  // role_gap_bonus and repeat_accept_penalty (replacement-only)
  if (history.length && !history.includes(role)) value += ROLE_GAP_BONUS;
  const accepts = ctx.recentAccepts?.[deacon.uid] || 0;
  value -= Math.min(accepts, REPEAT_ACCEPT_CAP) * REPEAT_ACCEPT_PENALTY;

  if (!blocker && rule.ageFloor !== null && age < rule.ageFloor) blocker = "underAge";
  if (!blocker && weeksSince < rule.cooldown) blocker = "cooldown";
  return { value, blocker, reliability, accepts, roleGap: history.length > 0 && !history.includes(role) };
}

/**
 * Python's weeksSince counts whole weeks between Sundays minus one (served
 * last Sunday -> 0). The modal's weeksBetween does not subtract, hence the -1.
 * A serve *after* the week being edited counts too: being on the sheet the
 * week after is as much a rest-period problem as the week before.
 */
function effectiveWeeksSince(deacon, selectedWeek, lastServe, nextServe) {
  const sinceLast = lastServe ? weeksBetween(lastServe, selectedWeek) : null;
  const untilNext = nextServe ? weeksBetween(selectedWeek, nextServe) : null;
  const gaps = [];
  if (sinceLast !== null && sinceLast >= 0) gaps.push(Math.max(0, sinceLast - 1));
  if (untilNext !== null && untilNext > 0) gaps.push(Math.max(0, untilNext - 1));
  if (gaps.length) return Math.min(...gaps);
  return Math.max(0, Math.trunc(num(deacon.weeksSince, 4)));
}

/**
 * Temperature for every candidate, keyed by uid: { temp (0..1), blocker,
 * label }. Blocked candidates sit near 0; everyone else is spread across the
 * warm-to-green range by score, relative to the others on offer, since the
 * raw scores differ in scale from role to role.
 *
 * `altarOthers` is the uids on the altar apart from the slot being filled
 * (altar slots only). When none of them is OLDER_ALTAR_AGE or over and an
 * older candidate is on offer, younger candidates are blocked — the same rule
 * find_replacement applies.
 */
export function scoreCandidates({
  candidates, role, ctx, selectedWeek, lastServeData = {}, nextServeData = {}, altarOthers = null,
  awayUids = null,
}) {
  const out = {};
  if (!ctx || !ROLE_RULES[role]) return out;

  const rows = candidates.map((c) => {
    const deacon = ctx.byUid.get(c.uid);
    if (!deacon) return { uid: c.uid, missing: true };
    const weeksSince = effectiveWeeksSince(deacon, selectedWeek, lastServeData[c.uid], nextServeData[c.uid]);
    const scored = rawScore(deacon, role, weeksSince, ctx);
    if (awayUids?.has(c.uid)) scored.blocker = "away";
    return { uid: c.uid, age: ageOf(deacon), ...scored };
  });

  if (role === "altar" && altarOthers) {
    const hasOlder = altarOthers.some((uid) => ageOf(ctx.byUid.get(uid)) >= OLDER_ALTAR_AGE);
    const olderOnOffer = rows.some((r) => !r.missing && !r.blocker && r.age >= OLDER_ALTAR_AGE);
    if (!hasOlder && olderOnOffer) {
      rows.forEach((r) => {
        if (!r.missing && !r.blocker && r.age < OLDER_ALTAR_AGE) r.blocker = "needsOlder";
      });
    }
  }

  const eligible = rows.filter((r) => !r.missing && !r.blocker);
  const values = eligible.map((r) => r.value);
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  // Below this spread the candidates are effectively tied; don't paint the
  // last of them red over a few points.
  const spread = Math.max(hi - lo, 30);

  rows.forEach((r) => {
    if (r.missing) {
      out[r.uid] = { temp: null, blocker: null, label: null };
      return;
    }
    if (r.blocker) {
      out[r.uid] = { temp: r.blocker === "needsOlder" ? 0.12 : 0.04, blocker: r.blocker, label: BLOCKERS[r.blocker] };
      return;
    }
    let temp = 0.3 + 0.7 * ((r.value - (hi - spread)) / spread);
    const assigned = ctx.byUid.get(r.uid)?.assignedCount || 0;
    if (r.reliability !== null && r.reliability < UNRELIABLE_BELOW && assigned >= UNRELIABLE_MIN_ASSIGNED) {
      temp = Math.min(temp, UNRELIABLE_CAP);
      out[r.uid] = { temp, blocker: null, label: "Often drops out", value: r.value };
      return;
    }
    // Say why they rank lower than their record alone would suggest.
    const label = r.accepts > 0 && temp < 0.85 ? "Stepped in recently" : fitLabel(temp);
    out[r.uid] = { temp, blocker: null, label, value: r.value };
  });
  return out;
}

// The meter's one deliberate departure from the backend score. The backend's
// reliability terms are sample-size aware, so at ~10 assignments a perfect
// record and an 8-in-10 no-show score within a few points of each other - and
// the in-window age bonus can flip them. An admin reading the meter should
// still see "this person usually drops out", so a poor record caps the
// temperature regardless of rank.
const UNRELIABLE_BELOW = 35;
const UNRELIABLE_MIN_ASSIGNED = 4;
const UNRELIABLE_CAP = 0.4;

export const fitLabel = (temp) =>
  temp >= 0.85 ? "Great fit" : temp >= 0.65 ? "Good fit" : temp >= 0.45 ? "OK" : "Weak fit";

// Same hues as the weeks-since dot in ServerSelectionModal.
const TEMP_STOPS = [
  [0.2, "#ff3b30"],
  [0.45, "#ff9500"],
  [0.6, "#ffcc00"],
  [0.75, "#c7dc00"],
  [0.85, "#76d600"],
  [Infinity, "#34c759"],
];

export const tempColor = (temp) => {
  if (temp === null || temp === undefined) return "#666";
  return TEMP_STOPS.find(([edge]) => temp < edge)[1];
};
