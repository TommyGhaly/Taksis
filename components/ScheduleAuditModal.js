import React, { useState, useEffect, useCallback, useMemo } from "react";
import {
  View,
  Text,
  TouchableOpacity,
  Modal,
  SectionList,
  ActivityIndicator,
  Platform,
  StyleSheet,
} from "react-native";
import {
  collection,
  getDocs,
  getFirestore,
  limit,
  orderBy,
  query,
  where,
} from "@react-native-firebase/firestore";
import Icon from "react-native-vector-icons/MaterialCommunityIcons";
import { LIST_PERF } from "../utils/listConfig";
import Avatar from "./Avatar";
import { TourHost, useTourTarget } from "./SpotlightTour";
import { makeStyles, useTheme } from "../theme";
import { longDateLabelWithYear, parseDateKey } from "../utils/dateKeys";

// Written by the functions - see backend/functions/files/audit.py for the shape.
export const AUDIT_COLLECTION = "scheduleAudit";
const ALL_WEEKS_LIMIT = 150;

export const ACTION_LABELS = {
  switch_server: "Swapped servers",
  remove_server: "Removed from altar",
  add_server: "Added to altar",
  set_altar_default: "Standard altar count changed",
  approve_replacement: "Replacement assigned",
  marked_unavailable: "Marked unavailable",
  left_schedules: "Left the schedule",
  rebalance: "Altar resized",
  generated: "Week generated",
  schedule_created: "Week generated",
  schedule_archived: "Week archived",
  availability_response: "Availability answer",
  reminder_sent: "Reminder sent",
  schedule_changed: "Schedule changed",
};

// How changes are grouped, by Schedule History and the Activity dashboard
// alike. There used to be one "Admin edits" group that lumped swaps,
// reminders and altar resizes together and buried the swaps that matter
// most. In display order, most actionable first.
export const CHANGE_GROUPS = {
  swaps: {
    label: "Swaps & replacements",
    short: "Swaps", // where space is tight, like the Activity tiles
    mdiIcon: "swap-horizontal",
    actions: ["switch_server", "approve_replacement"],
  },
  unavailable: {
    label: "Unavailable",
    mdiIcon: "account-cancel",
    actions: ["marked_unavailable", "left_schedules"],
  },
  availability: {
    label: "Availability answers",
    mdiIcon: "message-reply-text",
    actions: ["availability_response"],
  },
  reminders: {
    label: "Reminders sent",
    mdiIcon: "bell-ring",
    actions: ["reminder_sent"],
  },
  altar: {
    label: "Altar size",
    mdiIcon: "tune-vertical",
    actions: ["add_server", "remove_server", "set_altar_default", "rebalance"],
  },
  automatic: {
    label: "Automatic",
    mdiIcon: "sync",
    actions: ["generated", "schedule_created", "schedule_archived"],
  },
};
export const OTHER_GROUP = { label: "Other changes", mdiIcon: "pencil" };
const HISTORY_ORDER = [...Object.keys(CHANGE_GROUPS), "other"];

export const groupOf = (action) =>
  Object.keys(CHANGE_GROUPS).find((k) => CHANGE_GROUPS[k].actions.includes(action)) || "other";

// Each group's colour, used for its header icon and count and for the icon
// circle on every entry in it, so a glance says what kind of change it was.
export const groupTint = (t, group) =>
  ({
    swaps: t.accentText,
    unavailable: t.dangerText,
    availability: t.successText,
    reminders: t.warningText,
    altar: t.purple,
  })[group] || t.textSecondary;

// The same colour as a translucent fill, for circles and pills.
export const withAlpha = (color, alpha) => {
  if (!color) return undefined;
  if (color.startsWith("#") && color.length === 7) {
    const n = parseInt(color.slice(1), 16);
    return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${alpha})`;
  }
  const m = color.match(/rgba?\(([^)]+)\)/);
  if (m) {
    const [r, g, b] = m[1].split(",").map((v) => v.trim());
    return `rgba(${r},${g},${b},${alpha})`;
  }
  return color;
};
export 
/**
 * Entries (newest first) as SectionList sections: one per category, and in
 * the all-weeks view one per week *and* category, weeks newest first. Each
 * section knows whether it opens a new week so the header can say which.
 */
const buildSections = (entries, byWeek) => {
  const groups = new Map();
  entries.forEach((e) => {
    const week = byWeek ? e.week || "" : "";
    const key = `${week}|${groupOf(e.action)}`;
    if (!groups.has(key)) groups.set(key, { key, week, category: groupOf(e.action), entries: [] });
    groups.get(key).entries.push(e);
  });
  const weekTime = (w) => parseDateKey(w)?.getTime() ?? -Infinity;
  const sections = [...groups.values()].sort(
    (a, b) =>
      weekTime(b.week) - weekTime(a.week) ||
      HISTORY_ORDER.indexOf(a.category) - HISTORY_ORDER.indexOf(b.category)
  );
  sections.forEach((sec, i) => {
    sec.firstOfWeek = byWeek && (i === 0 || sections[i - 1].week !== sec.week);
  });
  return sections;
};

export const ACTION_ICONS = {
  switch_server: "swap-horizontal",
  remove_server: "account-minus",
  add_server: "account-plus",
  set_altar_default: "tune-variant",
  approve_replacement: "account-check",
  marked_unavailable: "account-cancel",
  left_schedules: "exit-run",
  rebalance: "tune-vertical",
  generated: "calendar-plus",
  schedule_created: "calendar-plus",
  schedule_archived: "archive",
  availability_response: "message-reply-text",
  reminder_sent: "bell-ring",
  schedule_changed: "pencil",
};

const ROLE_NAMES = {
  matins: "Matins Gospel",
  third: "Third Hour",
  sixth: "Sixth Hour",
  pauline: "Pauline",
  catholic: "Catholic",
  praxis: "Praxis",
  gospel: "Gospel",
  water: "Water",
  wine: "Wine",
  altar: "Altar",
  extra: "Not serving",
};

export const STATUS = {
  confirmed: { label: "Confirmed", color: "#34c759" },
  unsure: { label: "Unsure", color: "#ff9500" },
  unavailable: { label: "Unavailable", color: "#ff3b30" },
};

const ACTOR_KINDS = {
  admin: "Admin",
  user: "User",
  self: "Self",
  system: "Automatic",
  unknown: "Unknown",
};

const roleName = (role) =>
  role ? ROLE_NAMES[role] || role : "Off the schedule";

export const statusLabel = (status) => STATUS[status]?.label || "No answer";

export const weekLabel = (week) =>
  week && parseDateKey(week) ? longDateLabelWithYear(week) : week || "All weeks";

const formatWhen = (date) =>
  date
    ? date.toLocaleString(undefined, {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      })
    : "Pending";

/**
 * One entry, normalised from the two halves the functions write: the
 * endpoint's (action, actor, summary, affected) and the trigger's (changes,
 * inferredAction, inferredActor). Either may be missing.
 */
// The functions write the triggering action's id into rebalance summaries
// ("after remove_server"); say it in words instead, for old entries too.
const REBALANCE_CAUSES = {
  add_server: "an altar server was added",
  remove_server: "an altar server was removed",
  set_altar_default: "the standard count changed",
};

const summaryFor = (action, data) => {
  if (action === "rebalance" && data.details?.altarServers != null) {
    const cause = REBALANCE_CAUSES[data.details.cause] || "an edit";
    return `Altar set to ${data.details.altarServers} servers after ${cause}`;
  }
  return data.summary;
};

export const normalise = (snap) => {
  const data = snap.data() || {};
  const action = data.action || data.inferredAction || "schedule_changed";
  const actor = data.actor || data.inferredActor || null;
  return {
    id: snap.id,
    path: snap.ref?.path,
    raw: data,
    week: data.week,
    at: data.at?.toDate ? data.at.toDate() : null,
    action,
    actor,
    summary: summaryFor(action, data),
    affected: data.affected || [],
    changes: data.changes || [],
    details: data.details || {},
    parent: data.parent || null,
    followOns: [],
  };
};

// Entries written before rebalances carried `parent` are matched to their
// add/remove by actor and cause: the follow-ons land within seconds of it.
const LEGACY_FOLLOW_ON_WINDOW_MS = 30 * 1000;

const legacyParentOf = (entry, list) => {
  if (entry.action !== "rebalance" || !entry.at || !entry.details?.cause) return null;
  const t = entry.at.getTime();
  let best = null;
  list.forEach((p) => {
    if (p.action !== entry.details.cause || !p.at) return;
    if (p.actor?.uid !== entry.actor?.uid) return;
    const gap = t - p.at.getTime();
    if (gap < 0 || gap > LEGACY_FOLLOW_ON_WINDOW_MS) return;
    if (!best || p.at > best.at) best = p;
  });
  return best;
};

/**
 * Adding or removing an altar server re-slices every later week, and each of
 * those weeks has its own entry. Across weeks that reads as one action, so
 * fold them into the entry that caused them (`followOns`). A follow-on whose
 * parent isn't in `list` - another week's view, or outside the loaded range -
 * stays a row of its own.
 */
export const foldFollowOns = (list) => {
  const byId = new Map(list.map((e) => [e.id, { ...e, followOns: [] }]));
  const out = [];
  list.forEach((e) => {
    const parent = e.parent ? byId.get(e.parent) : legacyParentOf(e, list);
    const target = parent && byId.get(parent.id);
    if (target && target.id !== e.id) target.followOns.push(byId.get(e.id));
    else out.push(byId.get(e.id));
  });
  out.forEach((e) => e.followOns.sort((a, b) => (a.week || "").localeCompare(b.week || "")));
  return out;
};

/** An entry plus the follow-ons folded into it, for deleting together. */
export const withFollowOns = (entries) =>
  entries.flatMap((e) => [e, ...(e.followOns || [])]);

// STATUS colors are tuned for dark; as text on white they need the darker
// light-mode variants.
const STATUS_LIGHT_TEXT = {
  confirmed: "successText",
  unsure: "warningText",
  unavailable: "dangerText",
};

const StatusPill = ({ status }) => {
  const styles = useStyles();
  const t = useTheme();
  const color = t.isDark
    ? STATUS[status]?.color
    : STATUS_LIGHT_TEXT[status] && t[STATUS_LIGHT_TEXT[status]];
  return (
    <View
      style={[
        styles.pill,
        { borderColor: color || (t.isDark ? "#555" : t.borderStrong) },
      ]}
    >
      <Text style={[styles.pillText, { color: color || t.textMuted }]}>
        {statusLabel(status)}
      </Text>
    </View>
  );
};

const actorLine = (actor) => {
  if (!actor) return "Unknown";
  if (actor.inferred) return `${actor.name} (or their parent)`;
  return actor.name || "Unknown";
};

const fallbackSummary = (entry) => {
  const { changes, action } = entry;
  if (action === "availability_response" && changes.length === 1) {
    return `${changes[0].name} answered ${statusLabel(changes[0].statusAfter)}`;
  }
  if (action === "schedule_archived") return "Moved to the archive after Sunday";
  if (changes.length) return `${changes.length} ${changes.length === 1 ? "person" : "people"} affected`;
  return "";
};

// Summaries are written by the functions with raw role keys - "swapped Tony
// (gospel) with Wagdy (extra)". Say them the way the rest of the app does.
const ROLE_KEY_IN_PARENS = /\((matins|third|sixth|pauline|catholic|praxis|gospel|water|wine|altar|extra)\)/g;
// A Firebase uid where a name should be: written when the person's account
// has no name on it.
const BARE_UID = /\b[A-Za-z0-9]{28}\b/g;
const NOT_ON = new Set([null, undefined, "extra"]);
// The same, for a whole name. Not /g, so .test() keeps no state between calls.
const IS_UID = /^[A-Za-z0-9]{28}$/;

/**
 * A swap between someone serving and someone who wasn't is a replacement, so
 * say it as one: "Maged replaced Tony with Wagdy on Gospel".
 */
const swapSummary = (entry) => {
  if (entry.action !== "switch_server" || entry.changes.length !== 2) return null;
  const out = entry.changes.find((c) => !NOT_ON.has(c.from) && NOT_ON.has(c.to));
  const inn = entry.changes.find((c) => NOT_ON.has(c.from) && !NOT_ON.has(c.to));
  if (!out || !inn || out.from !== inn.to) return null;
  const who = entry.actor?.name && !entry.actor.name.includes("@") ? entry.actor.name : "An admin";
  const incoming = entry.actor?.uid && entry.actor.uid === inn.uid ? "themselves" : inn.name;
  return `${who} replaced ${out.name} with ${incoming} on ${roleName(out.from)}`;
};

const readableSummary = (text, entry) =>
  ((entry && swapSummary(entry)) || text || "")
    .replace(ROLE_KEY_IN_PARENS, (_, key) => `(${key === "extra" ? "not serving" : roleName(key)})`)
    .replace(BARE_UID, "Someone")
    .replace(/\s{2,}/g, " ");

const timeOnly = (date) =>
  date ? date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }) : "Pending";

// "for Dec 27": which Sunday a change was for, short enough to share a line
// with who and when.
const shortWeekLabel = (week) => {
  const d = parseDateKey(week);
  return d ? `for ${d.toLocaleDateString(undefined, { month: "short", day: "numeric" })}` : null;
};

const cleanName = (name) => (name || "").replace(/\s+/g, " ").trim();

/** Who made the change, for the line under the title. */
const actorShort = (entry) => {
  const name = cleanName(entry.actor?.name);
  if (!name || name.includes("@") || IS_UID.test(name)) return null;
  return name;
};

/** The swap's two sides, when one person came off a role and another went on. */
const swapSides = (entry) => {
  if (!["switch_server", "approve_replacement"].includes(entry.action)) return null;
  const inn = entry.changes.find((c) => NOT_ON.has(c.from) && !NOT_ON.has(c.to));
  if (!inn) return null;
  let out = entry.changes.find((c) => !NOT_ON.has(c.from) && NOT_ON.has(c.to) && c.from === inn.to);
  if (!out && entry.details?.originalUid) {
    const p = entry.affected.find((a) => a.uid === entry.details.originalUid);
    out = { uid: entry.details.originalUid, name: p?.name || "Original server" };
  }
  return out ? { out, inn, role: inn.to } : null;
};

/** A short headline for the card; the people strip carries the rest. */
const visualTitle = (entry) => {
  const swap = swapSides(entry);
  if (swap) return `${entry.action === "approve_replacement" ? "Replacement" : "Replaced"} on ${roleName(swap.role)}`;
  if (entry.action === "availability_response" && entry.changes.length === 1)
    return `Answered ${statusLabel(entry.changes[0].statusAfter)}`;
  if (entry.action === "rebalance" && entry.details?.altarServers != null)
    return `Altar resized to ${entry.details.altarServers}`;
  return ACTION_LABELS[entry.action] || "Schedule changed";
};

const firstNameOf = (name) => cleanName(name).split(" ")[0] || "Someone";

const Person = ({ uid, name, faded, children }) => {
  const styles = useStyles();
  return (
    <View style={styles.vPerson}>
      <View style={faded && styles.vFaded}>
        <Avatar uid={uid} user={{ uid, name }} size={40} borderRadius={20} showBorder={false} />
      </View>
      <Text style={[styles.vPersonName, faded && styles.vPersonNameFaded]} numberOfLines={1}>
        {IS_UID.test(cleanName(name)) ? "Someone" : firstNameOf(name)}
      </Text>
      {children}
    </View>
  );
};

const Pill = ({ label, color }) => {
  const styles = useStyles();
  return (
    <View style={[styles.vPill, { backgroundColor: withAlpha(color, 0.14) }]}>
      <Text style={[styles.vPillText, { color }]} numberOfLines={1}>{label}</Text>
    </View>
  );
};

const statusColor = (t, status) =>
  ({ confirmed: t.successText, unsure: t.warningText, unavailable: t.dangerText })[status] || t.textTertiary;

/**
 * The people an entry is about, drawn rather than written: a swap as
 * "Tony → Wagdy", an absence or an answer as the person with a pill.
 * Null when the entry is not about particular people (an altar resize).
 */
const PeopleStrip = ({ entry, tint }) => {
  const styles = useStyles();
  const t = useTheme();
  const swap = swapSides(entry);
  if (swap) {
    return (
      <View style={styles.vStrip}>
        <Person uid={swap.out.uid} name={swap.out.name} faded />
        <View style={styles.vArrow}>
          <Icon name="arrow-right" size={18} color={tint} />
        </View>
        <Person uid={swap.inn.uid} name={swap.inn.name} />
      </View>
    );
  }
  if (entry.action === "availability_response" && entry.changes.length === 1) {
    const c = entry.changes[0];
    return (
      <View style={styles.vStrip}>
        <Person uid={c.uid} name={c.name}>
          <Pill label={statusLabel(c.statusAfter)} color={statusColor(t, c.statusAfter)} />
        </Person>
      </View>
    );
  }
  if (["marked_unavailable", "left_schedules"].includes(entry.action) && entry.affected.length) {
    const shown = entry.affected.slice(0, 4);
    return (
      <View style={styles.vStrip}>
        {shown.map((p) => (
          <Person key={p.uid} uid={p.uid} name={p.name}>
            <Pill label={p.role && p.role !== "extra" ? roleName(p.role) : "Not serving"} color={t.dangerText} />
          </Person>
        ))}
        {entry.affected.length > shown.length && (
          <Text style={styles.vMore}>+{entry.affected.length - shown.length}</Text>
        )}
      </View>
    );
  }
  if (["add_server", "remove_server"].includes(entry.action) && entry.changes.length === 1) {
    const c = entry.changes[0];
    const added = entry.action === "add_server";
    return (
      <View style={styles.vStrip}>
        <Person uid={c.uid} name={c.name} faded={!added}>
          <Pill label={added ? "Added" : "Removed"} color={added ? t.successText : t.dangerText} />
        </Person>
      </View>
    );
  }
  return null;
};

export const AuditRow = React.memo(({ entry, showWeek, onDelete, compact = false, tourName }) => {
  const tourRef = useTourTarget(tourName);
  const styles = useStyles();
  const t = useTheme();
  const [open, setOpen] = useState(false);
  const followOns = entry.followOns || [];
  const hasDetail =
    entry.affected.length > 0 || entry.changes.length > 0 || followOns.length > 0;
  const replacement = entry.details?.suggestedReplacement;

  const summary = readableSummary(entry.summary || fallbackSummary(entry), entry);

  const tint = groupTint(t, groupOf(entry.action));
  const strip = compact ? <PeopleStrip entry={entry} tint={tint} /> : null;
  const who = actorShort(entry);

  const compactHeader = compact ? (
    <>
      <View style={styles.vHeader}>
        <View style={[styles.vIcon, { backgroundColor: withAlpha(tint, 0.15) }]}>
          <Icon name={ACTION_ICONS[entry.action] || "pencil"} size={17} color={tint} />
        </View>
        <View style={styles.cText}>
          <Text style={styles.vTitle}>{visualTitle(entry)}</Text>
          <Text style={styles.cMeta}>
            {/* With showWeek (the Activity timeline) the list is already grouped
                by day, so the time alone is enough there. */}
            {[
              who,
              showWeek ? timeOnly(entry.at) : formatWhen(entry.at),
              showWeek && entry.week ? shortWeekLabel(entry.week) : null,
            ]
              .filter(Boolean)
              .join(" · ")}
          </Text>
        </View>
        {onDelete && (
          <TouchableOpacity
            onPress={() => onDelete(entry)}
            hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
            style={styles.deleteButton}
            accessibilityLabel="Delete entry"
          >
            <Icon name="trash-can-outline" size={18} color={t.dangerText} />
          </TouchableOpacity>
        )}
        {hasDetail && (
          <Icon name={open ? "chevron-up" : "chevron-down"} size={18} color={t.textTertiary} style={styles.cChevron} />
        )}
      </View>
      {strip || <Text style={styles.vBody}>{summary}</Text>}
      {followOns.length > 0 && (
        <Text style={styles.cMeta}>
          Also resized the altar on {followOns.length} other week
          {followOns.length === 1 ? "" : "s"}
        </Text>
      )}
    </>
  ) : null;

  return (
    <TouchableOpacity
      ref={tourRef}
      style={compact ? styles.vCard : styles.row}
      activeOpacity={hasDetail ? 0.7 : 1}
      onPress={() => hasDetail && setOpen((o) => !o)}
    >
      {compactHeader}
      {!compact && (
      <>
      <View style={styles.rowHeader}>
        <View style={styles.iconCircle}>
          <Icon name={ACTION_ICONS[entry.action] || "pencil"} size={18} color={t.accentText} />
        </View>
        <View style={styles.rowTitleBlock}>
          <Text style={styles.rowTitle}>{ACTION_LABELS[entry.action] || entry.action}</Text>
          <Text style={styles.rowMeta}>
            {formatWhen(entry.at)}
            {showWeek && entry.week ? ` · ${weekLabel(entry.week)}` : ""}
          </Text>
        </View>
        {onDelete && (
          <TouchableOpacity
            onPress={() => onDelete(entry)}
            hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
            style={styles.deleteButton}
            accessibilityLabel="Delete entry"
          >
            <Icon name="trash-can-outline" size={19} color={t.dangerText} />
          </TouchableOpacity>
        )}
        {hasDetail && (
          <Icon name={open ? "chevron-up" : "chevron-down"} size={20} color={t.isDark ? "#666" : t.textMuted} />
        )}
      </View>

      <Text style={styles.summary}>{summary}</Text>

      {followOns.length > 0 && (
        <Text style={styles.personMeta}>
          Also resized the altar on {followOns.length} other week
          {followOns.length === 1 ? "" : "s"}
        </Text>
      )}

      <Text style={styles.actor}>
        By {actorLine(entry.actor)}
        {entry.actor?.kind ? ` · ${ACTOR_KINDS[entry.actor.kind] || entry.actor.kind}` : ""}
      </Text>
      </>
      )}

      {open && entry.affected.length > 0 && (
        <View style={[styles.section, compact && styles.cSection]}>
          <Text style={[styles.sectionLabel, compact && styles.cSectionLabel]}>Before this change</Text>
          {entry.affected.map((p) => (
            <View key={`a-${p.uid}`} style={styles.personBlock}>
              <View style={styles.personRow}>
                <Text style={styles.personName}>{p.name || "Unknown"}</Text>
                <StatusPill status={p.status} />
              </View>
              <Text style={styles.personMeta}>{roleName(p.role)}</Text>
              {p.declaredUnavailable && (
                <Text style={styles.flag}>Had marked this week as unavailable</Text>
              )}
              {p.unavailableRequest && (
                <Text style={styles.flag}>
                  Open unavailable request for {roleName(p.unavailableRequest.role)}
                  {p.unavailableRequest.suggestedReplacement?.name
                    ? ` · suggested ${p.unavailableRequest.suggestedReplacement.name}`
                    : ""}
                </Text>
              )}
            </View>
          ))}
          {entry.action === "approve_replacement" && replacement?.name && (
            <Text style={styles.personMeta}>
              {entry.details.acceptedSuggestion
                ? `Took the suggested replacement (${replacement.name})`
                : `Chose someone other than the suggestion (${replacement.name})`}
            </Text>
          )}
        </View>
      )}

      {open && entry.changes.length > 0 && (
        <View style={[styles.section, compact && styles.cSection]}>
          <Text style={[styles.sectionLabel, compact && styles.cSectionLabel]}>What changed</Text>
          {entry.changes.map((c) => (
            <View key={`c-${c.uid}`} style={styles.changeRow}>
              <Text style={styles.personName}>{c.name}</Text>
              <Text style={styles.changeText}>
                {c.from === c.to
                  ? `${statusLabel(c.statusBefore)} → ${statusLabel(c.statusAfter)}`
                  : `${roleName(c.from)} → ${roleName(c.to)}`}
              </Text>
            </View>
          ))}
        </View>
      )}

      {open && followOns.length > 0 && (
        <View style={[styles.section, compact && styles.cSection]}>
          <Text style={[styles.sectionLabel, compact && styles.cSectionLabel]}>Other weeks</Text>
          {followOns.map((f) => (
            <View key={`f-${f.id}`} style={styles.personBlock}>
              <Text style={styles.personMeta}>{weekLabel(f.week)}</Text>
              {f.changes.map((c) => (
                <View key={`fc-${f.id}-${c.uid}`} style={styles.changeRow}>
                  <Text style={styles.personName}>{c.name}</Text>
                  <Text style={styles.changeText}>
                    {`${roleName(c.from)} → ${roleName(c.to)}`}
                  </Text>
                </View>
              ))}
            </View>
          ))}
        </View>
      )}

      {open && entry.action === "reminder_sent" && entry.details?.message && (
        <View style={[styles.section, compact && styles.cSection]}>
          <Text style={[styles.sectionLabel, compact && styles.cSectionLabel]}>Message</Text>
          <Text style={styles.personMeta}>{entry.details.message}</Text>
        </View>
      )}
    </TouchableOpacity>
  );
});
AuditRow.displayName = "AuditRow";

const keyExtractor = (entry) => entry.id;

const SectionHeader = ({ section, collapsed, onToggle, tourName }) => {
  const tourRef = useTourTarget(tourName);
  const styles = useStyles();
  const t = useTheme();
  const cat = CHANGE_GROUPS[section.category] || OTHER_GROUP;
  return (
    <View>
      {section.firstOfWeek ? (
        <Text style={styles.weekHeading}>{weekLabel(section.week)}</Text>
      ) : null}
      <TouchableOpacity
        ref={tourRef}
        style={styles.groupHeader}
        onPress={() => onToggle(section.key)}
        activeOpacity={0.7}
        accessibilityRole="button"
        accessibilityState={{ expanded: !collapsed }}
      >
        <View style={[styles.groupIcon, { backgroundColor: withAlpha(groupTint(t, section.category), 0.15) }]}>
          <Icon name={cat.mdiIcon} size={15} color={groupTint(t, section.category)} />
        </View>
        <Text style={styles.groupLabel}>{cat.label}</Text>
        <View style={[styles.groupCountPill, { backgroundColor: withAlpha(groupTint(t, section.category), 0.15) }]}>
          <Text style={[styles.groupCountText, { color: groupTint(t, section.category) }]}>
            {section.entries.length}
          </Text>
        </View>
        <Icon
          name={collapsed ? "chevron-right" : "chevron-down"}
          size={18}
          color={t.textTertiary}
        />
      </TouchableOpacity>
    </View>
  );
};

const ScheduleAuditModal = ({ visible, onClose, churchId, week }) => {
  const styles = useStyles();
  const t = useTheme();
  const [scope, setScope] = useState("week");
  const [entries, setEntries] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const segmentRef = useTourTarget("history.segment");
  // Section keys the admin has folded away. Kept across reloads and scope
  // switches; keys include the week, so folding one week leaves others open.
  const [collapsed, setCollapsed] = useState(() => new Set());
  const toggle = useCallback((key) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const sections = useMemo(
    () =>
      buildSections(entries, scope === "all").map((sec) => ({
        ...sec,
        data: collapsed.has(sec.key) ? [] : sec.entries,
      })),
    [entries, scope, collapsed]
  );

  const load = useCallback(async () => {
    if (!churchId) return;
    setLoading(true);
    setError(null);
    try {
      const ref = collection(getFirestore(), "churches", churchId, AUDIT_COLLECTION);
      // Week view filters on equality only and sorts here, so it needs no
      // composite index.
      const snap = await getDocs(
        scope === "week" && week
          ? query(ref, where("week", "==", week))
          : query(ref, orderBy("at", "desc"), limit(ALL_WEEKS_LIMIT))
      );
      const list = snap.docs.map(normalise);
      list.sort((a, b) => (b.at?.getTime() || 0) - (a.at?.getTime() || 0));
      setEntries(foldFollowOns(list));
    } catch (err) {
      console.error("Error loading schedule audit:", err);
      setError("Couldn't load the history.");
    } finally {
      setLoading(false);
    }
  }, [churchId, week, scope]);

  useEffect(() => {
    if (visible) load();
  }, [visible, load]);

  // The week is in the section heading now, so rows never repeat it.
  // Compact rows, drawn as one rounded card per section.
  // Visual cards: a coloured icon, a short headline, and the people involved.
  // The first section's header and first card are the walkthrough's targets.
  const firstSectionKey = sections[0]?.key;
  const renderItem = useCallback(
    ({ item, index, section }) => (
      <AuditRow
        entry={item}
        showWeek={false}
        compact
        tourName={index === 0 && section.key === firstSectionKey ? "history.card" : undefined}
      />
    ),
    [firstSectionKey]
  );
  const renderSectionHeader = useCallback(
    ({ section }) => (
      <SectionHeader
        section={section}
        collapsed={collapsed.has(section.key)}
        onToggle={toggle}
        tourName={section.key === firstSectionKey ? "history.group" : undefined}
      />
    ),
    [collapsed, toggle, firstSectionKey]
  );

  const empty = useMemo(
    () =>
      loading ? null : (
        <View style={styles.empty}>
          <Text style={styles.emptyText}>
            {error || "Nothing recorded yet. Changes are logged from now on."}
          </Text>
        </View>
      ),
    [loading, error, styles]
  );

  return (
    <Modal
      visible={visible}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={onClose}
    >
      <View style={styles.container}>
        <View style={styles.header}>
          <View>
            <Text style={styles.title}>Schedule History</Text>
            <Text style={styles.subtitle}>
              {scope === "week" ? weekLabel(week) : `Latest ${ALL_WEEKS_LIMIT} changes`}
            </Text>
          </View>
          <TouchableOpacity style={styles.closeButton} onPress={onClose}>
            <Text style={styles.closeX}>×</Text>
          </TouchableOpacity>
        </View>

        <View ref={segmentRef} collapsable={false} style={styles.segment}>
          {[
            ["week", "This week"],
            ["all", "All weeks"],
          ].map(([key, label]) => (
            <TouchableOpacity
              key={key}
              style={[styles.segmentButton, scope === key && styles.segmentActive]}
              onPress={() => setScope(key)}
            >
              <Text style={[styles.segmentText, scope === key && styles.segmentTextActive]}>
                {label}
              </Text>
            </TouchableOpacity>
          ))}
        </View>

        {loading && entries.length === 0 ? (
          <ActivityIndicator style={styles.spinner} color={t.accentText} />
        ) : (
          <SectionList
            {...LIST_PERF}
            sections={sections}
            keyExtractor={keyExtractor}
            renderItem={renderItem}
            renderSectionHeader={renderSectionHeader}
            stickySectionHeadersEnabled={false}
            ListEmptyComponent={empty}
            onRefresh={load}
            refreshing={loading}
            contentContainerStyle={styles.listContent}
          />
        )}
      </View>
      {/* The Edit Schedule walkthrough draws here while it explains this sheet. */}
      <TourHost scene="history" />
    </Modal>
  );
};

const useStyles = makeStyles((t) => ({
  container: {
    flex: 1,
    backgroundColor: t.background,
    paddingTop: Platform.OS === "android" ? 24 : 0,
  },
  header: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingHorizontal: 20,
    paddingVertical: 16,
    borderBottomWidth: 1,
    borderBottomColor: t.border,
  },
  title: { color: t.text, fontSize: 20, fontWeight: "700", letterSpacing: -0.3 },
  subtitle: { color: t.textMuted, fontSize: 14, marginTop: 2 },
  closeButton: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: t.fill,
    alignItems: "center",
    justifyContent: "center",
  },
  closeX: { color: t.textSecondary, fontSize: 22, lineHeight: 24 },
  segment: {
    flexDirection: "row",
    margin: 16,
    backgroundColor: t.isDark ? t.surface : t.fillStrong,
    borderRadius: 10,
    padding: 3,
  },
  segmentButton: { flex: 1, paddingVertical: 8, borderRadius: 8, alignItems: "center" },
  segmentActive: { backgroundColor: t.isDark ? t.surfaceElevated : t.surface },
  segmentText: { color: t.textMuted, fontSize: 14, fontWeight: "600" },
  segmentTextActive: { color: t.text },
  spinner: { marginTop: 40 },
  listContent: { paddingHorizontal: 16, paddingBottom: 40 },
  row: {
    backgroundColor: t.surface,
    borderRadius: 14,
    padding: 14,
    marginBottom: 10,
  },
  rowHeader: { flexDirection: "row", alignItems: "center" },
  iconCircle: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: t.accentFill,
    alignItems: "center",
    justifyContent: "center",
    marginRight: 12,
  },
  rowTitleBlock: { flex: 1 },
  deleteButton: { paddingHorizontal: 6, marginRight: 4 },
  rowTitle: { color: t.text, fontSize: 16, fontWeight: "600" },
  rowMeta: { color: t.textMuted, fontSize: 13, marginTop: 1 },
  summary: { color: t.isDark ? "#e5e5ea" : "#1C1C1E", fontSize: 15, marginTop: 10, lineHeight: 20 },
  actor: { color: t.textMuted, fontSize: 13, marginTop: 6 },
  section: {
    marginTop: 12,
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: t.border,
  },
  sectionLabel: {
    color: t.accentText,
    fontSize: 12,
    fontWeight: "700",
    textTransform: "uppercase",
    letterSpacing: 0.6,
    marginBottom: 8,
  },
  personBlock: { marginBottom: 10 },
  personRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  personName: { color: t.text, fontSize: 15, fontWeight: "500", flexShrink: 1 },
  personMeta: { color: t.isDark ? "#aeaeb2" : t.textSecondary, fontSize: 13, marginTop: 2 },
  flag: { color: t.warningText, fontSize: 13, marginTop: 3 },
  pill: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 8, paddingVertical: 2, marginLeft: 8 },
  pillText: { fontSize: 12, fontWeight: "600" },
  changeRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 6 },
  changeText: { color: t.isDark ? "#aeaeb2" : t.textSecondary, fontSize: 14, marginLeft: 8, flexShrink: 1, textAlign: "right" },
  weekHeading: {
    color: t.text,
    fontSize: 17,
    fontWeight: "700",
    letterSpacing: -0.3,
    marginTop: 14,
    marginBottom: 2,
  },
  groupHeader: {
    flexDirection: "row",
    alignItems: "center",
    paddingTop: 18,
    paddingBottom: 8,
    paddingHorizontal: 4,
    gap: 8,
  },
  groupLabel: {
    flex: 1,
    color: t.text,
    fontSize: 16,
    fontWeight: "600",
  },
  groupCountText: { fontSize: 12, fontWeight: "700" },
  groupIcon: {
    width: 28,
    height: 28,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
  },
  groupCountPill: {
    minWidth: 24,
    height: 22,
    paddingHorizontal: 7,
    borderRadius: 11,
    alignItems: "center",
    justifyContent: "center",
  },
  // Visual entry cards.
  vCard: {
    backgroundColor: t.surface,
    borderRadius: 16,
    padding: 14,
    marginBottom: 10,
    borderWidth: t.isDark ? 0 : StyleSheet.hairlineWidth,
    borderColor: t.border,
  },
  vHeader: { flexDirection: "row", alignItems: "center" },
  vIcon: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
    marginRight: 12,
  },
  vTitle: { color: t.text, fontSize: 16, fontWeight: "600", letterSpacing: -0.2 },
  vBody: { color: t.textSecondary, fontSize: 15, lineHeight: 20, marginTop: 10, marginLeft: 48 },
  vStrip: {
    flexDirection: "row",
    alignItems: "flex-start",
    flexWrap: "wrap",
    gap: 14,
    marginTop: 12,
    marginLeft: 48,
  },
  vPerson: { alignItems: "center", maxWidth: 84 },
  vFaded: { opacity: 0.45 },
  vPersonName: { color: t.text, fontSize: 13, fontWeight: "500", marginTop: 5 },
  vPersonNameFaded: { color: t.textTertiary, textDecorationLine: "line-through" },
  vArrow: { height: 40, justifyContent: "center" },
  vPill: { borderRadius: 8, paddingHorizontal: 7, paddingVertical: 2, marginTop: 4 },
  vPillText: { fontSize: 11, fontWeight: "700" },
  vMore: { color: t.textTertiary, fontSize: 13, fontWeight: "600", alignSelf: "center" },
  cText: { flex: 1 },
  cMeta: { color: t.textTertiary, fontSize: 13, marginTop: 2 },
  cChevron: { marginLeft: 8 },
  cSection: { marginLeft: 48, borderTopWidth: StyleSheet.hairlineWidth },
  cSectionLabel: {
    color: t.textTertiary,
    fontSize: 13,
    fontWeight: "600",
    textTransform: "none",
    letterSpacing: 0,
  },
  empty: { paddingTop: 60, paddingHorizontal: 30, alignItems: "center" },
  emptyText: { color: t.textMuted, fontSize: 15, textAlign: "center" },
}));

export default ScheduleAuditModal;
