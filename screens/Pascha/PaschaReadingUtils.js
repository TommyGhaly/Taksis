/**
 * PaschaReadingUtils.js
 *
 * Canonical reading order:
 *   Prophecies (Coptic then Vernacular per reading) → Homily → Pauline → Catholic → Praxis
 *   → Psalm (Coptic only if rf.psalm.coptic exists, multi-reader)
 *   → Gospel (Coptic fixed) → Gospel (Vernacular, language picker)
 *   → Exposition → Litanies
 *
 * Coptic prophecy rows are gated by a per-slot toggle stored in hourAssignments.
 * They default to OFF and must be explicitly enabled by the admin.
 */

export const MAX_PSALM_READERS = 4;

// ─── Text size ────────────────────────────────────────────────────────────────
/** The sizes a person can pick, stored on their user doc as paschaFontSize. */
export const TEXT_SIZES = [
  { key: "small",  label: "Small" },
  { key: "medium", label: "Medium" },
  { key: "large",  label: "Large" },
  { key: "xlarge", label: "Extra Large" },
];

// A church can override these in pascha/config. Its map may predate a size, so
// it is laid over the defaults rather than replacing them.
export const DEFAULT_FONT_MULTIPLIERS = { small: 0.85, medium: 1.0, large: 1.18, xlarge: 1.45 };

export function resolvedFontScale(size, multipliers) {
  return { ...DEFAULT_FONT_MULTIPLIERS, ...multipliers }[size] ?? 1.0;
}

export const VERNACULAR_OPTIONS = [
  { value: "english", label: "English", short: "ENGLISH" },
  { value: "arabic",  label: "Arabic",  short: "ARABIC"  },
];

export const READING_META = {
  prophecies:         { label: "Prophecy",              icon: "fire",                color: "#e5c46b" },
  prophecies_coptic:  { label: "Prophecy (Coptic)",     icon: "fire",                color: "#f59e0b" },
  homily:             { label: "Homily",                icon: "microphone-outline",  color: "#f87171" },
  pauline:            { label: "Pauline",               icon: "feather",             color: "#c084fc" },
  catholic:           { label: "Catholic",              icon: "bookshelf",           color: "#67d3cb" },
  praxis:             { label: "Praxis",                icon: "script-text-outline", color: "#fb923c" },
  psalm:              { label: "Psalm",                 icon: "music-note",          color: "#7ec8a0" },
  gospel:             { label: "Gospel",                icon: "book-cross",          color: "#38bdf8" },
  gospel_coptic:      { label: "Gospel (Coptic)",       icon: "book-cross",          color: "#f59e0b" },
  gospel_vernacular:  { label: "Gospel",                icon: "book-cross",          color: "#7dd3fc" },
  gospels:            { label: "Gospel",                icon: "book-cross",          color: "#38bdf8" },
  gospels_coptic:     { label: "Gospel (Coptic)",       icon: "book-cross",          color: "#f59e0b" },
  gospels_vernacular: { label: "Gospel",                icon: "book-cross",          color: "#7dd3fc" },
  exposition:         { label: "Exposition",            icon: "comment-text-outline", color: "#a78bfa" },
  litanies:           { label: "Litanies",              icon: "hands-pray",          color: "rgba(255,255,255,0.65)" },
};

// Light-mode variant: same hues, darkened so the labels hold contrast on white.
// Hex only — callers append alpha suffixes (`meta.color + "1a"`).
const LIGHT_META_COLORS = {
  prophecies:         "#a16207",
  prophecies_coptic:  "#b45309",
  homily:             "#dc2626",
  pauline:            "#9333ea",
  catholic:           "#0f766e",
  praxis:             "#c2410c",
  psalm:              "#15803d",
  gospel:             "#0369a1",
  gospel_coptic:      "#b45309",
  gospel_vernacular:  "#0284c7",
  gospels:            "#0369a1",
  gospels_coptic:     "#b45309",
  gospels_vernacular: "#0284c7",
  exposition:         "#7c3aed",
  litanies:           "#6c6c70",
};

export const READING_META_LIGHT = Object.fromEntries(
  Object.entries(READING_META).map(([k, m]) => [k, { ...m, color: LIGHT_META_COLORS[k] ?? m.color }])
);

/** READING_META for the active scheme (`useTheme().isDark`). */
export function readingMetaFor(isDark) {
  return isDark ? READING_META : READING_META_LIGHT;
}

/** The color for a reading's title, the same one its type has in the counts. */
export function readingColor(row, isDark) {
  return readingMetaFor(isDark)[row.rKey]?.color;
}

export const ASSIGNABLE = [
  "prophecies",
  "prophecies_coptic",
  "homily",
  "pauline", "catholic", "praxis",
  "psalm",
  "gospel", "gospel_coptic", "gospel_vernacular",
  "gospels", "gospels_coptic", "gospels_vernacular",
  "exposition",
];

const COPTIC_FIXED_KEYS = new Set(["gospel_coptic", "gospels_coptic", "prophecies_coptic"]);

export function isAssignableSlot(rKey) {
  return ASSIGNABLE.includes(rKey) && rKey !== "psalm";
}

export function isPsalmSlot(rKey) {
  return rKey === "psalm";
}

export function isExpositionSlot(rKey) {
  return rKey === "exposition";
}

export function hasLanguagePicker(rKey) {
  if (rKey === "psalm")        return false;
  if (rKey === "litanies")     return false;
  if (COPTIC_FIXED_KEYS.has(rKey)) return false;
  return ASSIGNABLE.includes(rKey);
}

export function isCopticFixed(rKey) {
  return COPTIC_FIXED_KEYS.has(rKey) || rKey === "psalm";
}

export function languageOptionsFor() {
  return VERNACULAR_OPTIONS;
}

export function psalmReadersKey() {
  return "psalm_readers";
}

export function langFirestoreKey(slotKey) {
  return `${slotKey}_lang`;
}

/** Key under which the admin's coptic-toggle boolean is stored in hourAssignments */
export function prophecyCopticToggleKey(vernacularSlotKey) {
  return `${vernacularSlotKey}_coptic_enabled`;
}

export function effectiveLanguage(row, hourAssignments) {
  if (COPTIC_FIXED_KEYS.has(row.rKey)) return "coptic";
  if (row.rKey === "psalm" && row.isCoptic) return "coptic";
  const override = hourAssignments[langFirestoreKey(row.slotKey)];
  if (override) return override;
  return row.language || "english";
}

export function langDisplay(lang) {
  if (!lang) return "";
  return lang.charAt(0).toUpperCase() + lang.slice(1);
}

export function langShort(lang) {
  if (!lang) return "";
  const map = { english: "ENGLISH", arabic: "ARABIC", coptic: "COPTIC" };
  return map[lang] || lang.slice(0, 2).toUpperCase();
}

/**
 * What a reading row says in a schedule list: a short title, the reference (or
 * a homily's author) under it, and a language tag only when it isn't English,
 * which is nearly every row.
 */
export function readingRowText(row, hourAssignments) {
  const label = (READING_META[row.rKey]?.label || row.rKey).replace(" (Coptic)", "");
  const lang = row.isCoptic ? "coptic"
    : hasLanguagePicker(row.rKey) ? effectiveLanguage(row, hourAssignments) : "english";
  return {
    title: row.index != null ? `${label} ${row.index + 1}` : label,
    subtitle: row.rKey === "homily" ? (row.author || row.refText || "") : (row.refText || ""),
    langTag: lang === "english" ? null : langDisplay(lang),
  };
}

// ─── Today in Holy Week ───────────────────────────────────────────────────────
// Each date holds a morning service and then the next day's eve. From this hour
// the eve is the one people are coming for.
const EVE_STARTS_HOUR = 16;

/**
 * Id of the day whose service is on now, or null outside Holy Week. `days` is
 * in service order, each with its `easterOffset`. Uses the phone's own date,
 * as the dates on the day tabs do.
 */
export function paschaDayNow(days, easterDate, now = new Date()) {
  if (!easterDate || !days.length) return null;
  const midnight = (d) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  const today = Math.round((midnight(now) - midnight(new Date(easterDate))) / 86400000);
  const last = days[days.length - 1];
  if (today < days[0].easterOffset || today > last.easterOffset + 1) return null;

  const onToday = days.filter((d) => d.easterOffset === today);
  if (onToday.length > 0) {
    return onToday[now.getHours() >= EVE_STARTS_HOUR ? onToday.length - 1 : 0].id;
  }
  // Nothing today: Lazarus Saturday looks ahead to Palm Sunday, and the day
  // after Good Friday stays on Good Friday.
  return (days.find((d) => d.easterOffset > today) || last).id;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function refOf(v) {
  if (!v) return "";
  if (typeof v === "string") return v;
  if (v.reference) return v.reference;
  return String(v);
}

function langOf(v) {
  if (!v || typeof v === "string") return null;
  return v.language || null;
}

function psalmRef(v) {
  if (!v) return "";
  if (typeof v === "string") return v;
  if (v.reference) return v.reference;
  return "";
}

function isPairedPsalmArray(v) {
  return Array.isArray(v) && v.length > 0 && v[0]?.beforeGospel !== undefined;
}

function gospelRef(v) {
  if (!v) return "";
  if (typeof v === "string") return v;
  if (v.reference) return v.reference;
  return String(v);
}

export function readingDisplay(value) {
  if (!value) return "";
  if (typeof value === "string") return value;
  if (value.reference) {
    const parts = [value.reference];
    if (value.location) parts.push(`— ${value.location}`);
    return parts.join(" ");
  }
  if (Array.isArray(value))
    return value
      .map(v => {
        if (typeof v === "string") return v;
        if (v.reference) return v.location ? `${v.reference} — ${v.location}` : v.reference;
        return "";
      })
      .filter(Boolean)
      .join("\n");
  return String(value);
}

function sanitizeKey(ref) {
  return ref.replace(/[^a-zA-Z0-9]/g, "_").toLowerCase();
}

// ─── expandReadings ───────────────────────────────────────────────────────────
/**
 * @param {object} hour
 * @param {object} hourAssignments - the live assignment map for this hour.
 *   Used to gate coptic prophecy rows on the admin toggle.
 *   Defaults to {} so read-only callers (archive viewer) don't need to change.
 */
export function expandReadings(hour, hourAssignments = {}) {
  const r  = hour.readings || {};
  const rf = hour.readings_format || {};
  const rows = [];

  // ── 1. Prophecies (Coptic then vernacular per prophecy)
  const prophecies = r.prophecies
    ? Array.isArray(r.prophecies) ? r.prophecies : [r.prophecies]
    : [];

  prophecies.forEach((p, i) => {
    const slotBase = prophecies.length === 1 ? "prophecy" : `prophecy_${i}`;
    const idx = prophecies.length === 1 ? null : i;
    const hasCopticOption = p && typeof p === "object" && typeof p.reference === "string";

    // Coptic is read first. Only listed when an admin turns its toggle on.
    if (hasCopticOption && hourAssignments[prophecyCopticToggleKey(slotBase)] === true) {
      rows.push({
        rKey: "prophecies_coptic",
        slotKey: `${slotBase}_coptic`,
        index: idx, refText: refOf(p), language: "coptic", location: "",
        isCoptic: true,
      });
    }

    // Vernacular row — this is where the toggle lives.
    rows.push({
      rKey: "prophecies",
      slotKey: slotBase,
      hasCopticOption,
      index: idx, refText: refOf(p), language: langOf(p) || "english", location: "",
      isCoptic: false,
    });
  });

  // ── 2. Homily
  if (r.homily) {
    const homilies = Array.isArray(r.homily) ? r.homily : [r.homily];
    homilies.forEach((h, i) => {
      rows.push({
        rKey: "homily",
        slotKey: homilies.length === 1 ? "homily" : `homily_${i}`,
        index: homilies.length === 1 ? null : i,
        refText: h.author, language: langOf(h), location: "",
        author: h.author, isCoptic: false,
      });
    });
  }

  // ── 3. Pauline
  if (r.pauline) {
    rows.push({
      rKey: "pauline", slotKey: "pauline", index: null,
      refText: refOf(r.pauline), language: langOf(r.pauline), location: "",
      isCoptic: false,
    });
  }

  // ── 4. Catholic
  if (r.catholic) {
    rows.push({
      rKey: "catholic", slotKey: "catholic", index: null,
      refText: refOf(r.catholic), language: langOf(r.catholic), location: "",
      isCoptic: false,
    });
  }

  // ── 5. Praxis
  if (r.praxis) {
    rows.push({
      rKey: "praxis", slotKey: "praxis", index: null,
      refText: refOf(r.praxis), language: langOf(r.praxis), location: "",
      isCoptic: false,
    });
  }

  // ── 6. Psalm
  const hasPairedPsalms = isPairedPsalmArray(r.psalm);

  if (hasPairedPsalms) {
    const gospels = Array.isArray(r.gospel)
      ? r.gospel.map(g => gospelRef(g))
      : [gospelRef(r.gospel)].filter(Boolean);
    const hasGospelFormat = rf.gospel != null;

    gospels.forEach((gRef, i) => {
      const paired = r.psalm.find(p => p.beforeGospel === gRef);
      if (paired) {
        const isCopticPsalm = rf.psalm?.coptic != null;
        rows.push({
          rKey: "psalm",
          slotKey: `psalm_before_${sanitizeKey(gRef)}`,
          index: null, refText: psalmRef(paired),
          language: isCopticPsalm ? "coptic" : "english",
          location: "", isCoptic: isCopticPsalm,
        });
      }
      if (hasGospelFormat && rf.gospel.coptic) {
        rows.push({
          rKey: "gospel_coptic",
          slotKey: `gospel_coptic_${sanitizeKey(gRef)}`,
          index: i, refText: gRef, language: "coptic", location: "",
          isCoptic: true,
        });
      }
      if (!hasGospelFormat) {
        rows.push({
          rKey: "gospel",
          slotKey: `gospel_${sanitizeKey(gRef)}`,
          index: i, refText: gRef, language: null, location: "",
          isCoptic: false,
        });
      }
    });
    if (hasGospelFormat && rf.gospel.vernacular) {
      rows.push({
        rKey: "gospel_vernacular",
        slotKey: "gospel_vernacular_combined",
        index: null, refText: gospels.join(", "),
        language: rf.gospel.vernacular?.language || "english",
        location: "", isCoptic: false,
      });
    }
  } else {
    if (r.psalm) {
      const pRef = typeof r.psalm === "string" ? r.psalm
        : r.psalm?.reference ? r.psalm.reference : psalmRef(r.psalm);
      if (pRef) {
        const isCopticPsalm = rf.psalm?.coptic != null;
        rows.push({
          rKey: "psalm", slotKey: "psalm", index: null,
          refText: pRef,
          language: isCopticPsalm ? "coptic" : "english",
          location: "", isCoptic: isCopticPsalm,
        });
      }
    }

    const hasGospelFormat = rf.gospel != null;
    if (hasGospelFormat) {
      if (rf.gospel.coptic) {
        const copticEntries = Array.isArray(rf.gospel.coptic)
          ? rf.gospel.coptic : [rf.gospel.coptic];
        if (copticEntries.length > 1 || (Array.isArray(r.gospels) && r.gospels.length > 0)) {
          copticEntries.forEach((c, i) => {
            const ref = c.reference || gospelRef(
              Array.isArray(r.gospel) ? r.gospel[i] :
              Array.isArray(r.gospels) ? r.gospels[i] : r.gospel
            );
            rows.push({
              rKey: Array.isArray(r.gospels) ? "gospels_coptic" : "gospel_coptic",
              slotKey: `gospel_coptic_${i}`,
              index: i, refText: ref, language: "coptic", location: "",
              isCoptic: true,
            });
          });
        } else {
          rows.push({
            rKey: "gospel_coptic", slotKey: "gospel_coptic",
            index: null, refText: copticEntries[0]?.reference || gospelRef(r.gospel),
            language: "coptic", location: "", isCoptic: true,
          });
        }
      }
      if (rf.gospel.vernacular) {
        if (Array.isArray(rf.gospel.vernacular)) {
          rf.gospel.vernacular.forEach((v, i) => {
            const ref = v.reference || gospelRef(
              Array.isArray(r.gospel) ? r.gospel[i] :
              Array.isArray(r.gospels) ? r.gospels[i] : r.gospel
            );
            rows.push({
              rKey: Array.isArray(r.gospels) ? "gospels_vernacular" : "gospel_vernacular",
              slotKey: `gospel_vernacular_${i}`,
              index: i, refText: ref,
              language: v.language || "english",
              location: "", isCoptic: false,
            });
          });
        } else {
          const allRefs = Array.isArray(r.gospel)
            ? r.gospel.map(g => gospelRef(g))
            : Array.isArray(r.gospels)
              ? r.gospels.map(g => refOf(g))
              : [gospelRef(r.gospel)].filter(Boolean);
          rows.push({
            rKey: Array.isArray(r.gospels) ? "gospels_vernacular" : "gospel_vernacular",
            slotKey: "gospel_vernacular",
            index: null, refText: allRefs.length > 1 ? allRefs.join(", ") : allRefs[0] || "",
            language: rf.gospel.vernacular?.language || "english",
            location: "", isCoptic: false,
          });
        }
      }
    } else {
      if (r.gospel && !Array.isArray(r.gospel)) {
        rows.push({
          rKey: "gospel", slotKey: "gospel", index: null,
          refText: gospelRef(r.gospel), language: langOf(r.gospel), location: "",
          isCoptic: false,
        });
      }
      if (Array.isArray(r.gospel)) {
        r.gospel.forEach((g, i) => {
          rows.push({
            rKey: "gospel", slotKey: `gospel_${i}`, index: i,
            refText: gospelRef(g), language: langOf(g), location: "",
            isCoptic: false,
          });
        });
      }
      if (Array.isArray(r.gospels)) {
        r.gospels.forEach(g => {
          rows.push({
            rKey: "gospels", slotKey: `gospel_${g.number}`,
            index: g.number - 1, refText: refOf(g),
            language: langOf(g), location: g.location || "",
            isCoptic: false,
          });
        });
      }
    }
  }

  // ── 7. Exposition
  if (r.exposition !== undefined) {
    rows.push({
      rKey: "exposition", slotKey: "exposition", index: null,
      refText: "",
      language: (r.exposition && r.exposition.language) || "english",
      location: "",
      isCoptic: false,
    });
  }

  return rows;
}

// ─── countSlots ───────────────────────────────────────────────────────────────
export function countSlots(hour, ha) {
  let total = 0, filled = 0;
  const rows = expandReadings(hour, ha);
  const hasPsalm = rows.some(r => r.rKey === "psalm");
  rows.forEach(({ slotKey, rKey }) => {
    if (rKey === "psalm") return;
    if (!isAssignableSlot(rKey)) return;
    total++;
    if (ha[slotKey]) filled++;
  });
  if (hasPsalm) {
    total++;
    if ((ha.psalm_readers || []).length > 0) filled++;
  }
  return { total, filled };
}

// ─── dayProgress ──────────────────────────────────────────────────────────────
export function dayProgress(day, ds) {
  let total = 0, filled = 0;
  (day.hours || []).forEach(h => {
    const s = countSlots(h, ds[h.id] || {});
    total += s.total;
    filled += s.filled;
  });
  return { total, filled };
}

// ─── Reader tallies ───────────────────────────────────────────────────────────
const normName = (name) => (name || "").trim().replace(/\s+/g, " ").toLowerCase();

/** Typed in by hand in the Pascha picker, so not an app account. */
export function isManualReader(person) {
  return !!person && (!person.uid || String(person.uid).startsWith("m_"));
}

/**
 * Identity of a reader. Every hand-typed name is saved with a fresh
 * "m_<timestamp>" uid, so manual people are the same person when their names
 * match, not their uids.
 */
export function readerKey(person) {
  return isManualReader(person) ? `name:${normName(person?.name)}` : person.uid;
}

/**
 * How many readings each person has across the whole week, by reading type.
 *
 * A manual name that exactly matches one member's name counts toward that
 * member. `manual` lists the remaining manual people, one entry per name, so a
 * picker can offer them again.
 *
 * @param {object[]} days - days with their hours
 * @param {object} schedule - assignments as schedule[dayId][hourId]
 * @param {object[]} members - app accounts, as {uid, name}
 */
export function buildReaderTally(days, schedule, members) {
  const memberByName = {};
  members.forEach(({ uid, name }) => {
    const n = normName(name);
    // null marks a name shared by two accounts, which can't be matched safely.
    memberByName[n] = memberByName[n] === undefined || memberByName[n] === uid ? uid : null;
  });

  const tally = { memberByName, byKey: {}, manual: [] };
  const add = (person, rKey) => {
    if (!person?.name) return;
    const key = tallyKey(tally, person);
    if (!tally.byKey[key]) {
      tally.byKey[key] = { total: 0, types: {} };
      if (key.startsWith("name:")) {
        tally.manual.push({ uid: person.uid || null, name: person.name.trim(), isManual: true });
      }
    }
    const entry = tally.byKey[key];
    const label = READING_META[rKey]?.label || rKey;
    entry.total++;
    entry.types[label] = (entry.types[label] || 0) + 1;
  };

  days.forEach((day) => {
    (day.hours || []).forEach((hour) => {
      const ha = schedule[day.id]?.[hour.id] || {};
      const rows = expandReadings(hour, ha);
      rows.forEach(({ rKey, slotKey }) => {
        if (isAssignableSlot(rKey)) add(ha[slotKey], rKey);
      });
      // One reader list per hour, however many psalm rows the hour has.
      if (rows.some((r) => isPsalmSlot(r.rKey))) {
        (ha[psalmReadersKey()] || []).forEach((p) => add(p, "psalm"));
      }
    });
  });
  return tally;
}

function tallyKey(tally, person) {
  const memberUid = isManualReader(person) ? tally.memberByName[normName(person.name)] : null;
  return memberUid || readerKey(person);
}

/** {total, types: {label: count}} for one person, or null if they have none. */
export function readerTallyFor(tally, person) {
  return (person && tally?.byKey[tallyKey(tally, person)]) || null;
}

// Several keys share a label (gospel, gospels, gospel_vernacular); the first one
// stands for them all, so a type always gets the same color.
const KEY_BY_LABEL = {};
Object.entries(READING_META).forEach(([rKey, { label }]) => {
  if (!KEY_BY_LABEL[label]) KEY_BY_LABEL[label] = rKey;
});

/** A tally's reading types, most read first: [{label, count, rKey}]. */
export function tallyTypes(entry) {
  return Object.entries(entry.types)
    .map(([label, count]) => ({ label, count, rKey: KEY_BY_LABEL[label] || label }))
    .sort((a, b) => b.count - a.count);
}

// ─── Old Gospel slots ─────────────────────────────────────────────────────────
/**
 * Hours whose Gospel was later split into Coptic and vernacular rows can still
 * hold a reader saved before the split, under "gospel" or "gospel_<number>".
 * No row reads those keys, so the reader vanishes. Returns the schedule with
 * them moved to the matching vernacular row, unless that row has its own
 * reader. For display only: the input is not modified.
 */
export function withOldGospelReaders(days, schedule) {
  const out = { ...schedule };
  days.forEach((day) => {
    (day.hours || []).forEach((hour) => {
      const ha = schedule[day.id]?.[hour.id];
      if (!ha) return;
      const slotKeys = new Set(expandReadings(hour, ha).map((r) => r.slotKey));
      const moved = {};
      Object.keys(ha).forEach((key) => {
        const match = /^gospel(?:_(\d+))?$/.exec(key);
        if (!match || !ha[key]?.name || slotKeys.has(key)) return;
        // Old numbered slots count from 1, the vernacular rows from 0.
        const target = match[1] ? `gospel_vernacular_${match[1] - 1}` : "gospel_vernacular";
        if (slotKeys.has(target) && !ha[target]) moved[target] = ha[key];
      });
      if (Object.keys(moved).length > 0) {
        out[day.id] = { ...out[day.id], [hour.id]: { ...ha, ...moved } };
      }
    });
  });
  return out;
}
