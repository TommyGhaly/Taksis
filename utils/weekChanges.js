/**
 * weekChanges — for each filled slot on a week, whether the person in it was
 * put there by the generator or by a later change, and the story of that change.
 *
 * Read entirely from churches/{church}/scheduleAudit (backend/functions/files/
 * audit.py). Each entry's `changes` is person-centric: {uid, name, from, to}
 * with role keys ("gospel", "altar", "extra", or null for off the sheet), so
 * "how did X get into gospel" is the latest entry with a change {uid: X,
 * to: "gospel"}. Weeks generated before the audit trail existed have no
 * creation entry; anyone in them who was never moved simply gets no badge.
 */
import { useEffect, useMemo, useState } from "react";
import {
  collection,
  getDocs,
  getFirestore,
  onSnapshot,
  query,
  where,
} from "@react-native-firebase/firestore";
import { REPEAT_ACCEPT_WINDOW_WEEKS } from "./fitScore";

const AUTOMATIC = new Set(["generated", "schedule_created"]);
const NOT_A_ROLE = new Set([null, undefined, "extra"]);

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
  altar: "the altar",
};
export const roleLabel = (role) => ROLE_NAMES[role] || role;

const firstName = (name) => (name || "").split(" ")[0] || "Someone";

/** The entry's own record of where this person stood just before it. */
const contextFor = (entry, uid) => entry.affected.find((p) => p.uid === uid) || null;

/** Did they tell us they couldn't come, as of this entry? */
const wasUnavailable = (person) =>
  !!person &&
  (person.status === "unavailable" || person.declaredUnavailable || !!person.unavailableRequest);

/**
 * The most recent "X marked unavailable" entry at or before `before` that
 * vacated `role`, optionally for a given person.
 */
function findVacate(entries, role, before, uid = null) {
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    if (e.at && before && e.at > before) continue;
    if (e.action !== "marked_unavailable") continue;
    const vacated = e.details?.vacated || [];
    const hit = vacated.find(
      (v) => v.role === role && (!uid || v.original?.uid === uid)
    );
    if (hit) return { entry: e, vacated: hit };
  }
  return null;
}

/**
 * Who was in `role` before `person` arrived in `entry`: someone who left that
 * role in the same entry, otherwise the last person to leave it before then.
 */
function findReplaced(entries, index, role, person, currentUids) {
  const entry = entries[index];
  if (entry.action === "approve_replacement" && entry.details?.originalUid) {
    const uid = entry.details.originalUid;
    const ctx = contextFor(entry, uid);
    return { uid, name: ctx?.name || null, context: ctx };
  }
  const leaving = (e) =>
    e.changes.find(
      (c) => c.from === role && c.to !== role && c.uid !== person && !currentUids.has(c.uid)
    );
  const same = leaving(entry);
  if (same) return { uid: same.uid, name: same.name, context: contextFor(entry, same.uid) };
  for (let i = index - 1; i >= 0; i--) {
    const c = leaving(entries[i]);
    if (c) return { uid: c.uid, name: c.name, context: contextFor(entries[i], c.uid) };
  }
  return null;
}

function reasonFor(entries, index, role, arrival, replaced) {
  const entry = entries[index];
  const actor = entry.actor?.name;
  const replacedName = replaced?.name ? firstName(replaced.name) : null;

  if (entry.action === "approve_replacement") {
    const vacate = replaced && findVacate(entries, role, entry.at, replaced.uid);
    let why = `${replacedName || "The original server"} couldn't make it`;
    if (vacate) {
      const self = vacate.entry.actor?.uid === replaced.uid || vacate.entry.actor?.kind === "self";
      why = self
        ? `${replacedName} marked themselves unavailable`
        : `${vacate.entry.actor?.name || "An admin"} marked ${replacedName} unavailable`;
    }
    const suggested = entry.details?.suggestedReplacement;
    if (entry.details?.acceptedSuggestion) return `${why}. ${actor || "An admin"} accepted the suggested replacement.`;
    if (suggested?.name && suggested.name !== "N/A")
      return `${why}. ${actor || "An admin"} chose them instead of the suggestion, ${firstName(suggested.name)}.`;
    return `${why}.`;
  }

  if (entry.action === "switch_server") {
    const moved = !NOT_A_ROLE.has(arrival.from) ? ` They moved over from ${roleLabel(arrival.from)}.` : "";
    if (replaced && wasUnavailable(replaced.context))
      return `${replacedName} said they were unavailable, so ${actor || "an admin"} swapped them out.${moved}`;
    return `${actor || "An admin"} swapped them in${replacedName ? ` for ${replacedName}` : ""}.${moved}`;
  }

  if (entry.action === "add_server") return `${actor || "An admin"} added an altar server for this week.`;
  if (entry.action === "rebalance") {
    const n = entry.details?.altarServers;
    return `The altar was resized${n != null ? ` to ${n} servers` : ""}, which brought them in.`;
  }
  if (entry.action === "set_altar_default") return "The standard number of altar servers changed.";
  return entry.summary || "The schedule was edited.";
}

/**
 * slot key -> provenance, for slots whose occupant arrived after generation.
 *
 * Slot keys are the reading role ("gospel") or `altar:<uid>` — altar changes
 * are recorded by role, not index, since indexes shift as people are removed.
 */
export function slotProvenance(entries, readers, altar) {
  const out = {};
  if (!entries?.length) return out;
  const ordered = [...entries].sort((a, b) => (a.at?.getTime() || 0) - (b.at?.getTime() || 0));

  const creation = ordered.find((e) => AUTOMATIC.has(e.action));
  const originalIn = (role) =>
    creation
      ? creation.changes.filter((c) => c.to === role).map((c) => ({ uid: c.uid, name: c.name }))
      : null;

  const slots = [];
  Object.entries(readers || {}).forEach(([role, p]) => {
    if (p?.uid && p.name !== "N/A") slots.push({ key: role, role, uid: p.uid, name: p.name });
  });
  (altar || []).forEach((p) => {
    if (p?.uid && p.name !== "N/A") slots.push({ key: `altar:${p.uid}`, role: "altar", uid: p.uid, name: p.name });
  });
  const currentUids = new Set(slots.map((s) => s.uid));

  slots.forEach((slot) => {
    let index = -1;
    let arrival = null;
    for (let i = ordered.length - 1; i >= 0; i--) {
      // A move *into* the role. An availability answer is also recorded as a
      // change to the role (from it, to it, status only) and must not count,
      // or confirming would credit the person with swapping themselves in.
      const c = ordered[i].changes.find(
        (ch) => ch.uid === slot.uid && ch.to === slot.role && ch.from !== slot.role
      );
      if (c) {
        index = i;
        arrival = c;
        break;
      }
    }
    if (index === -1 || AUTOMATIC.has(ordered[index].action)) return;

    const entry = ordered[index];
    const replaced = findReplaced(ordered, index, slot.role, slot.uid, currentUids);
    const originals = originalIn(slot.role);
    // The generated occupant, when it was someone other than the person this
    // change replaced (i.e. the slot changed hands more than once).
    let original = null;
    if (slot.role !== "altar" && originals?.length) {
      const o = originals[0];
      if (o.uid !== slot.uid && o.uid !== replaced?.uid) original = o;
    }
    // Taken out and put back: they are where generation put them, so it is
    // not a change from the original schedule.
    if (originals?.some((o) => o.uid === slot.uid)) return;

    out[slot.key] = {
      action: entry.action,
      at: entry.at,
      actor: entry.actor,
      summary: entry.summary,
      title:
        replaced?.name
          ? `Replaced ${firstName(replaced.name)}`
          : slot.role === "altar"
            ? "Added to the altar"
            : `Moved into ${roleLabel(slot.role)}`,
      reason: reasonFor(ordered, index, slot.role, arrival, replaced),
      replaced: replaced ? { uid: replaced.uid, name: replaced.name } : null,
      original,
      from: arrival.from ?? null,
    };
  });
  return out;
}

/**
 * uid -> how many of their replacement suggestions an admin accepted lately.
 * Mirrors recently_accepted_counts in schedule_generation.py: a time-range
 * query (single-field, no composite index), filtered here.
 */
export async function fetchRecentAccepts(churchId, auditCollection = "scheduleAudit") {
  if (!churchId) return {};
  const cutoff = new Date(Date.now() - REPEAT_ACCEPT_WINDOW_WEEKS * 7 * 24 * 60 * 60 * 1000);
  try {
    const snap = await getDocs(
      query(collection(getFirestore(), "churches", churchId, auditCollection), where("at", ">=", cutoff))
    );
    const counts = {};
    snap.docs.forEach((d) => {
      const data = d.data() || {};
      const uid = data.details?.suggestedReplacement?.uid;
      if (data.action === "approve_replacement" && data.details?.acceptedSuggestion && uid) {
        counts[uid] = (counts[uid] || 0) + 1;
      }
    });
    return counts;
  } catch (err) {
    console.warn("could not load recent replacements", err);
    return {};
  }
}

/** Live audit entries for one week, normalised by the caller's `normalise`. */
export function useWeekAudit(churchId, week, normalise, auditCollection) {
  const [entries, setEntries] = useState([]);
  useEffect(() => {
    setEntries([]);
    if (!churchId || !week) return undefined;
    const ref = collection(getFirestore(), "churches", churchId, auditCollection);
    // Equality only, so no composite index; ordering happens in slotProvenance.
    return onSnapshot(
      query(ref, where("week", "==", week)),
      (snap) => setEntries(snap.docs.map(normalise)),
      (err) => console.warn("week audit listener failed", err)
    );
  }, [churchId, week, normalise, auditCollection]);
  return entries;
}

export function useSlotProvenance(entries, readers, altar) {
  return useMemo(() => slotProvenance(entries, readers, altar), [entries, readers, altar]);
}
