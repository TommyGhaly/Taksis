// ScheduleActivity.js
// Database Manager's dashboard over churches/{church}/scheduleAudit - the trail
// the functions write for every schedule change (backend/functions/files/audit.py).
// Read-only apart from deleting entries, and every deletion is itself recorded
// in `_admin_audit` like the rest of the Database Manager's writes.

import React, { useEffect, useMemo, useState, useCallback } from 'react';
import {
  View, Text, TextInput, TouchableOpacity, SectionList, ScrollView,
  ActivityIndicator, Alert, StyleSheet, Platform,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { makeStyles, useTheme, GlassSurface, useTabBarInset } from '../../theme';
import { getAuth } from '@react-native-firebase/auth';
import {
  addDoc,
  collection,
  doc,
  getDoc,
  getDocs,
  getFirestore,
  limit,
  orderBy,
  query,
  serverTimestamp,
  where,
  writeBatch,
} from '@react-native-firebase/firestore';
import { AUDIT_COLLECTION as ADMIN_AUDIT_COLLECTION } from '../../utils/databaseRegistry';
import {
  AUDIT_COLLECTION,
  AuditRow,
  STATUS,
  normalise,
  foldFollowOns,
  withFollowOns,
  CHANGE_GROUPS,
  OTHER_GROUP,
  groupOf,
  groupTint,
  withAlpha,
} from '../../components/ScheduleAuditModal';
import Icon from 'react-native-vector-icons/MaterialCommunityIcons';

// Groups that are an admin's doing, for "Who made changes".
const ADMIN_GROUPS = new Set(['swaps', 'reminders', 'altar']);

// Same roles as DatabaseManager's palette, resolved from the active theme.
const paletteCache = new Map();
const paletteFor = (t) => {
  let C = paletteCache.get(t.key);
  if (!C) {
    C = {
      bg: t.background,
      card: t.surface,
      accent: t.accent,
      accentSoft: t.accentText,
      danger: t.dangerText,
      hair: t.border,
      t1: t.text,
      t2: t.isDark ? 'rgba(255,255,255,0.75)' : t.textSecondary,
      t3: t.textSecondary,
      t4: t.textTertiary,
      t5: t.isDark ? 'rgba(255,255,255,0.2)' : 'rgba(60,60,67,0.18)',
      fill: t.fill,
      grid: t.border,
    };
    paletteCache.set(t.key, C);
  }
  return C;
};
const usePalette = () => paletteFor(useTheme());

const MAX_ENTRIES = 1000;
const DAY = 24 * 60 * 60 * 1000;

const RANGES = [
  { key: '7d', label: '7D', days: 7, bucketDays: 1 },
  { key: '30d', label: '30D', days: 30, bucketDays: 1 },
  { key: '90d', label: '90D', days: 90, bucketDays: 7 },
  { key: 'all', label: 'All', days: null, bucketDays: 7 },
];

const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());

const shortDate = (d) => d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

const dayTitle = (time) => {
  const today = startOfDay(new Date()).getTime();
  if (time === today) return 'Today';
  if (time === today - DAY) return 'Yesterday';
  return new Date(time).toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
};

// Everyone an entry touched: the endpoint's context plus the trigger's diff.
const peopleIn = (entry) => {
  const seen = new Map();
  [...entry.affected, ...entry.changes].forEach((p) => {
    if (p?.uid && !seen.has(p.uid)) seen.set(p.uid, p.name || 'Unknown');
  });
  return seen;
};

const matchesSearch = (entry, q) => {
  if (!q) return true;
  const hay = [
    entry.summary, entry.actor?.name, entry.week,
    ...Array.from(peopleIn(entry).values()),
  ].filter(Boolean).join(' ').toLowerCase();
  return hay.includes(q);
};

const recordAdminDeletion = async (entries) => {
  try {
    await addDoc(collection(getFirestore(), ADMIN_AUDIT_COLLECTION), {
      ts: serverTimestamp(),
      uid: getAuth().currentUser?.uid || null,
      action: entries.length === 1 ? 'delete' : 'bulkDelete',
      path: entries.length === 1 ? entries[0].path : entries[0].path.split('/').slice(0, -1).join('/'),
      before: entries.length === 1 ? entries[0].raw : null,
      after: null,
      meta: { source: 'scheduleActivity', count: entries.length, ids: entries.slice(0, 200).map((e) => e.id) },
    });
  } catch (e) { console.warn('audit write failed', e); }
};

// ── Pieces ───────────────────────────────────────────────────────────────────

function Chip({ label, active, onPress, icon, mdi, tint }) {
  const s = useS();
  const C = usePalette();
  const t = useTheme();
  return (
    <TouchableOpacity
      style={[s.chip, active && s.chipActive, active && tint && { backgroundColor: tint, borderColor: tint }]}
      onPress={onPress}
      activeOpacity={0.8}
    >
      {icon && mdi ? (
        <Icon name={icon} size={14} color={active ? t.onAccent : tint || C.t3} style={{ marginRight: 5 }} />
      ) : icon ? (
        <Ionicons name={icon} size={13} color={active ? t.onAccent : C.t3} style={{ marginRight: 5 }} />
      ) : null}
      <Text style={[s.chipText, active && s.chipTextActive]} numberOfLines={1}>{label}</Text>
    </TouchableOpacity>
  );
}

// `tint` colours a group's tile the way History colours that group.
function StatTile({ label, value, icon, mdi, tint, active, onPress }) {
  const s = useS();
  const C = usePalette();
  const t = useTheme();
  const color = tint || C.accentSoft;
  return (
    <TouchableOpacity style={s.tileHit} onPress={onPress} activeOpacity={0.85}>
      <GlassSurface
        style={[s.tile, active && s.tileActive, active && tint && { borderColor: tint }]}
        interactive
        tint={active ? (tint ? withAlpha(tint, 0.14) : t.accentFill) : undefined}
      >
        {/* Icon beside the figures rather than above them, to keep the grid short. */}
        <View style={[s.tileIcon, tint && { backgroundColor: withAlpha(tint, 0.15) }]}>
          {mdi ? <Icon name={icon} size={16} color={color} /> : <Ionicons name={icon} size={15} color={color} />}
        </View>
        <View style={s.tileText}>
          <Text style={s.tileValue}>{value}</Text>
          <Text style={s.tileLabel} numberOfLines={1}>{label}</Text>
        </View>
      </GlassSurface>
    </TouchableOpacity>
  );
}

/**
 * Changes over time. One series, so one hue and no legend - the card title names
 * it. Tapping a bar reads it out and filters the timeline to that span; tapping
 * it again clears the filter.
 */
function ActivityChart({ buckets, bucketDays, selected, onSelect }) {
  const s = useS();
  const max = Math.max(1, ...buckets.map((b) => b.count));
  const active = buckets.find((b) => b.start === selected);
  const span = (b) => (bucketDays === 1
    ? shortDate(new Date(b.start))
    : `Week of ${shortDate(new Date(b.start))}`);
  return (
    <GlassSurface style={s.card}>
      <View style={s.cardHeader}>
        <Text style={s.cardTitle}>Changes over time</Text>
        <Text style={s.cardMeta}>
          {active ? `${span(active)} · ${active.count} change${active.count === 1 ? '' : 's'}` : `per ${bucketDays === 1 ? 'day' : 'week'}`}
        </Text>
      </View>
      <View style={s.chartArea}>
        <View style={[s.gridLine, { top: 0 }]} />
        <Text style={s.gridLabel}>{max}</Text>
        <View style={[s.gridLine, { top: '50%' }]} />
        <View style={s.bars}>
          {buckets.map((b) => {
            const isSel = b.start === selected;
            const dim = selected != null && !isSel;
            return (
              <TouchableOpacity
                key={b.start}
                style={s.barHit}
                onPress={() => onSelect(isSel ? null : b.start)}
                activeOpacity={0.7}
                accessibilityLabel={`${span(b)}, ${b.count} changes`}
              >
                <View style={[
                  s.bar,
                  { height: b.count ? `${Math.max(4, (b.count / max) * 100)}%` : 0 },
                  isSel && s.barSelected,
                  dim && s.barDim,
                ]} />
              </TouchableOpacity>
            );
          })}
        </View>
      </View>
      <View style={s.axisRow}>
        <Text style={s.axisLabel}>{buckets.length ? shortDate(new Date(buckets[0].start)) : ''}</Text>
        <Text style={s.axisLabel}>{buckets.length ? shortDate(new Date(buckets[buckets.length - 1].start)) : ''}</Text>
      </View>
    </GlassSurface>
  );
}

/** Ranked list with a proportional bar behind each count. */
function RankedList({ title, rows, onPick, emptyText }) {
  const s = useS();
  const max = Math.max(1, ...rows.map((r) => r.count));
  return (
    <GlassSurface style={s.card}>
      <Text style={[s.cardTitle, { marginBottom: 10 }]}>{title}</Text>
      {rows.length === 0 ? <Text style={s.cardMeta}>{emptyText}</Text> : rows.map((r) => (
        <TouchableOpacity key={r.key} style={s.rankRow} onPress={() => onPick?.(r)} activeOpacity={0.75}>
          <View style={s.rankText}>
            <Text style={s.rankName} numberOfLines={1}>{r.name}</Text>
            {r.sub ? <Text style={s.rankSub} numberOfLines={1}>{r.sub}</Text> : null}
          </View>
          <View style={s.rankBarTrack}>
            <View style={[s.rankBar, { width: `${(r.count / max) * 100}%` }]} />
          </View>
          <Text style={s.rankCount}>{r.count}</Text>
        </TouchableOpacity>
      ))}
    </GlassSurface>
  );
}

/** Latest answer counts. Status colours come with their label, never alone. */
function AnswerBreakdown({ counts }) {
  const s = useS();
  const total = counts.confirmed + counts.unsure + counts.unavailable;
  return (
    <GlassSurface style={s.card}>
      <View style={s.cardHeader}>
        <Text style={s.cardTitle}>Availability answers</Text>
        <Text style={s.cardMeta}>{total} total</Text>
      </View>
      {total > 0 && (
        <View style={s.stackTrack}>
          {['confirmed', 'unsure', 'unavailable'].map((k) => counts[k] > 0 && (
            <View key={k} style={{ flex: counts[k], backgroundColor: STATUS[k].color, marginHorizontal: 1 }} />
          ))}
        </View>
      )}
      <View style={s.answerRow}>
        {['confirmed', 'unsure', 'unavailable'].map((k) => (
          <View key={k} style={s.answerItem}>
            <View style={[s.answerDot, { backgroundColor: STATUS[k].color }]} />
            <Text style={s.answerLabel}>{STATUS[k].label}</Text>
            <Text style={s.answerCount}>{counts[k]}</Text>
          </View>
        ))}
      </View>
    </GlassSurface>
  );
}

// ── Screen ───────────────────────────────────────────────────────────────────

export default function ScheduleActivity() {
  const s = useS();
  const C = usePalette();
  const t = useTheme();
  const tabBarInset = useTabBarInset();
  const [churches, setChurches] = useState([]);
  const [churchId, setChurchId] = useState(null);
  const [range, setRange] = useState('30d');
  const [entries, setEntries] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [category, setCategory] = useState(null);
  const [bucket, setBucket] = useState(null);
  const [search, setSearch] = useState('');

  const rangeDef = RANGES.find((r) => r.key === range);

  // Churches, defaulting to the viewer's own.
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const db = getFirestore();
        const [snap, me] = await Promise.all([
          getDocs(collection(db, 'churches')),
          getDoc(doc(db, 'users', getAuth().currentUser?.uid || '_')),
        ]);
        if (!alive) return;
        const mine = me.exists ? me.data()?.church : null;
        // The viewer's own church leads the row, so the selected chip is in view.
        const ids = snap.docs.map((d) => d.id).sort((a, b) =>
          (a === mine ? -1 : b === mine ? 1 : a.localeCompare(b)));
        setChurches(ids);
        setChurchId(ids.includes(mine) ? mine : ids[0] || null);
      } catch (e) {
        console.error('Error loading churches:', e);
        if (alive) setError("Couldn't load churches.");
      }
    })();
    return () => { alive = false; };
  }, []);

  const load = useCallback(async () => {
    if (!churchId) return;
    setLoading(true);
    setError(null);
    try {
      const ref = collection(getFirestore(), 'churches', churchId, AUDIT_COLLECTION);
      // Range and order on the same field: no composite index needed.
      const q = rangeDef.days
        ? query(ref, where('at', '>=', new Date(startOfDay(new Date()).getTime() - (rangeDef.days - 1) * DAY)), orderBy('at', 'desc'), limit(MAX_ENTRIES))
        : query(ref, orderBy('at', 'desc'), limit(MAX_ENTRIES));
      const snap = await getDocs(q);
      setEntries(foldFollowOns(snap.docs.map(normalise).filter((e) => e.at)));
    } catch (e) {
      console.error('Error loading schedule activity:', e);
      setError("Couldn't load activity.");
    } finally {
      setLoading(false);
    }
  }, [churchId, rangeDef]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => { setBucket(null); }, [churchId, range]);

  // ── Derived ────────────────────────────────────────────────────────────────

  const buckets = useMemo(() => {
    const size = rangeDef.bucketDays * DAY;
    const today = startOfDay(new Date()).getTime();
    const oldest = entries.length ? startOfDay(entries[entries.length - 1].at).getTime() : today;
    const spanDays = rangeDef.days || Math.min(365, Math.max(28, Math.ceil((today - oldest) / DAY) + 1));
    const count = Math.ceil(spanDays / rangeDef.bucketDays);
    const first = today - (count - 1) * size;
    const list = Array.from({ length: count }, (_, i) => ({ start: first + i * size, count: 0 }));
    entries.forEach((e) => {
      const i = Math.floor((startOfDay(e.at).getTime() - first) / size);
      if (i >= 0 && i < list.length) list[i].count += 1;
    });
    return list;
  }, [entries, rangeDef]);

  const stats = useMemo(() => {
    const out = { total: entries.length };
    Object.keys(CHANGE_GROUPS).forEach((k) => { out[k] = 0; });
    entries.forEach((e) => { const g = groupOf(e.action); if (g in out) out[g] += 1; });
    return out;
  }, [entries]);

  const answers = useMemo(() => {
    const out = { confirmed: 0, unsure: 0, unavailable: 0 };
    entries.forEach((e) => {
      if (e.action !== 'availability_response') return;
      e.changes.forEach((c) => { if (c.statusAfter in out) out[c.statusAfter] += 1; });
    });
    return out;
  }, [entries]);

  const topAffected = useMemo(() => {
    const counts = new Map();
    // Entries can carry a person without a name (someone not on the sheet at
    // the time), so take the name from wherever it is known: the entry itself,
    // its actor when they acted on themselves, or any other entry.
    const known = new Map();
    entries.forEach((e) => {
      peopleIn(e).forEach((name, uid) => { if (name !== 'Unknown' && !known.has(uid)) known.set(uid, name); });
      if (e.actor?.uid && e.actor?.name && !known.has(e.actor.uid)) known.set(e.actor.uid, e.actor.name);
    });
    entries.forEach((e) => {
      if (groupOf(e.action) === 'automatic') return; // generation touches everyone
      // A replacement entry also carries the person being replaced. They were
      // already counted when they were marked unavailable.
      const skip = e.action === 'approve_replacement' ? e.details?.originalUid : null;
      peopleIn(e).forEach((_, uid) => {
        if (uid === skip) return;
        const name = known.get(uid);
        if (!name) return; // never resolvable: not a person we can report on
        const row = counts.get(uid) || { key: uid, name, count: 0 };
        row.count += 1;
        counts.set(uid, row);
      });
    });
    return [...counts.values()].sort((a, b) => b.count - a.count).slice(0, 5);
  }, [entries]);

  const topActors = useMemo(() => {
    const counts = new Map();
    entries.forEach((e) => {
      if (!ADMIN_GROUPS.has(groupOf(e.action)) || !e.actor?.uid) return;
      const row = counts.get(e.actor.uid) || { key: e.actor.uid, name: e.actor.name || 'Unknown', count: 0 };
      row.count += 1;
      counts.set(e.actor.uid, row);
    });
    return [...counts.values()]
      .sort((a, b) => b.count - a.count)
      .slice(0, 5)
      .map((r) => ({ ...r, sub: `${r.count} edit${r.count === 1 ? '' : 's'}` }));
  }, [entries]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const size = rangeDef.bucketDays * DAY;
    return entries.filter((e) => {
      if (category && groupOf(e.action) !== category) return false;
      if (bucket != null) {
        const t = startOfDay(e.at).getTime();
        if (t < bucket || t >= bucket + size) return false;
      }
      return matchesSearch(e, q);
    });
  }, [entries, category, bucket, search, rangeDef]);

  const sections = useMemo(() => {
    const byDay = new Map();
    filtered.forEach((e) => {
      const key = startOfDay(e.at).getTime();
      if (!byDay.has(key)) byDay.set(key, []);
      byDay.get(key).push(e);
    });
    return [...byDay.entries()].map(([time, data]) => ({ key: String(time), title: dayTitle(time), data }));
  }, [filtered]);

  const isFiltered = !!(category || bucket != null || search.trim());

  // ── Deletion ───────────────────────────────────────────────────────────────

  const removeLocally = (ids) => setEntries((list) => list.filter((e) => !ids.has(e.id)));

  const deleteEntries = useCallback(async (shown) => {
    const list = withFollowOns(shown);
    const db = getFirestore();
    for (let i = 0; i < list.length; i += 450) {
      const batch = writeBatch(db);
      list.slice(i, i + 450).forEach((e) => batch.delete(doc(db, e.path)));
      await batch.commit();
    }
    await recordAdminDeletion(list);
    removeLocally(new Set(list.map((e) => e.id)));
  }, []);

  const confirmDeleteOne = useCallback((entry) => {
    Alert.alert(
      'Delete this entry?',
      `${entry.summary || 'This change'} will be removed from the history. This can't be undone.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete', style: 'destructive',
          onPress: () => deleteEntries([entry]).catch((e) => {
            console.error('Delete failed:', e);
            Alert.alert('Error', "Couldn't delete the entry.");
          }),
        },
      ],
    );
  }, [deleteEntries]);

  const confirmDeleteShown = useCallback(() => {
    if (!filtered.length) return;
    Alert.alert(
      `Delete ${filtered.length} entr${filtered.length === 1 ? 'y' : 'ies'}?`,
      `Everything currently shown for ${churchId} will be removed from the history. This can't be undone.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete all shown', style: 'destructive',
          onPress: () => deleteEntries(filtered).catch((e) => {
            console.error('Bulk delete failed:', e);
            Alert.alert('Error', "Some entries couldn't be deleted.");
            load();
          }),
        },
      ],
    );
  }, [filtered, churchId, deleteEntries, load]);

  // ── Render ─────────────────────────────────────────────────────────────────

  const header = (
    <View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.chipRow}>
        {churches.map((id) => (
          <Chip key={id} label={id} active={id === churchId} onPress={() => setChurchId(id)} icon="business" />
        ))}
      </ScrollView>

      <View style={s.segment}>
        {RANGES.map((r) => (
          <TouchableOpacity key={r.key} style={[s.segmentBtn, range === r.key && s.segmentActive]} onPress={() => setRange(r.key)}>
            <Text style={[s.segmentText, range === r.key && s.segmentTextActive]}>{r.label}</Text>
          </TouchableOpacity>
        ))}
      </View>

      <View style={s.tiles}>
        <StatTile label="All changes" value={stats.total} icon="pulse" active={!category} onPress={() => setCategory(null)} />
        {Object.entries(CHANGE_GROUPS).filter(([k]) => k !== 'automatic').map(([k, g]) => (
          <StatTile key={k} label={g.short || g.label} value={stats[k]} icon={g.mdiIcon} mdi tint={groupTint(t, k)}
            active={category === k} onPress={() => setCategory(category === k ? null : k)} />
        ))}
      </View>

      <ActivityChart buckets={buckets} bucketDays={rangeDef.bucketDays} selected={bucket} onSelect={setBucket} />
      <AnswerBreakdown counts={answers} />
      <RankedList
        title="Most affected"
        rows={topAffected}
        emptyText="Nobody has been moved yet."
        onPick={(r) => setSearch(r.name)}
      />
      <RankedList
        title="Who made changes"
        rows={topActors}
        emptyText="No admin edits in this range."
        onPick={(r) => setSearch(r.name)}
      />

      <Text style={s.sectionLabel}>Timeline</Text>
      <View style={s.searchBox}>
        <Ionicons name="search" size={16} color={C.t4} />
        <TextInput
          style={s.searchInput}
          placeholder="Search people, admins, weeks…"
          placeholderTextColor={t.placeholder}
          keyboardAppearance={t.keyboardAppearance}
          value={search}
          onChangeText={setSearch}
          autoCorrect={false}
          autoCapitalize="none"
          clearButtonMode="while-editing"
        />
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.chipRow}>
        <Chip label="Everything" active={!category} onPress={() => setCategory(null)} />
        {Object.entries(CHANGE_GROUPS).map(([k, g]) => (
          <Chip key={k} label={g.label} icon={g.mdiIcon} mdi tint={groupTint(t, k)} active={category === k}
            onPress={() => setCategory(category === k ? null : k)} />
        ))}
        <Chip label={OTHER_GROUP.label} icon={OTHER_GROUP.mdiIcon} mdi active={category === 'other'}
          onPress={() => setCategory(category === 'other' ? null : 'other')} />
      </ScrollView>

      <View style={s.resultBar}>
        <Text style={s.resultText}>
          {filtered.length} entr{filtered.length === 1 ? 'y' : 'ies'}
          {entries.length >= MAX_ENTRIES ? ` · latest ${MAX_ENTRIES}` : ''}
        </Text>
        <View style={{ flexDirection: 'row', gap: 14 }}>
          {isFiltered && (
            <TouchableOpacity onPress={() => { setCategory(null); setBucket(null); setSearch(''); }}>
              <Text style={s.clearText}>Clear filters</Text>
            </TouchableOpacity>
          )}
          {filtered.length > 0 && (
            <TouchableOpacity onPress={confirmDeleteShown} style={s.deleteShown}>
              <Ionicons name="trash-outline" size={14} color={C.danger} />
              <Text style={s.deleteShownText}>Delete shown</Text>
            </TouchableOpacity>
          )}
        </View>
      </View>
    </View>
  );

  if (!churchId && !error) {
    return <View style={s.center}><ActivityIndicator color={C.accent} /></View>;
  }

  return (
    <SectionList
      style={s.screen}
      contentContainerStyle={[s.content, { paddingBottom: 60 + tabBarInset }]}
      sections={sections}
      keyExtractor={(e) => e.id}
      ListHeaderComponent={header}
      renderSectionHeader={({ section }) => (
        <View style={s.dayHeader}>
          <Text style={s.dayTitle}>{section.title}</Text>
          <Text style={s.dayCount}>{section.data.length}</Text>
        </View>
      )}
      renderItem={({ item }) => <AuditRow entry={item} showWeek compact onDelete={confirmDeleteOne} />}
      stickySectionHeadersEnabled={false}
      refreshing={loading}
      onRefresh={load}
      keyboardShouldPersistTaps="handled"
      ListEmptyComponent={loading ? null : (
        <View style={s.empty}>
          <Ionicons name="time-outline" size={36} color={C.t5} />
          <Text style={s.emptyText}>{error || (isFiltered ? 'Nothing matches these filters.' : 'No schedule changes recorded in this range.')}</Text>
        </View>
      )}
    />
  );
}

const useS = makeStyles((t) => {
  const C = paletteFor(t);
  return {
  screen: { flex: 1, backgroundColor: C.bg },
  content: { padding: 16, paddingBottom: 60 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: C.bg },

  chipRow: { gap: 8, paddingBottom: 12 },
  chip: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, paddingVertical: 8, borderRadius: 18, backgroundColor: C.card, borderWidth: 1, borderColor: C.hair, maxWidth: 260 },
  chipActive: { backgroundColor: C.accent, borderColor: C.accent },
  chipText: { color: C.t2, fontSize: 13, fontWeight: '600' },
  chipTextActive: { color: t.onAccent },

  segment: { flexDirection: 'row', backgroundColor: C.card, borderRadius: 10, padding: 3, marginBottom: 14, borderWidth: 1, borderColor: C.hair },
  segmentBtn: { flex: 1, paddingVertical: 7, borderRadius: 8, alignItems: 'center' },
  segmentActive: { backgroundColor: t.fillStrong },
  segmentText: { color: C.t3, fontSize: 13, fontWeight: '700' },
  segmentTextActive: { color: C.t1 },

  tiles: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 12 },
  tileHit: { flexGrow: 1, flexBasis: '45%' },
  tile: { flexGrow: 1, flexDirection: 'row', alignItems: 'center', backgroundColor: C.card, borderRadius: 12, paddingVertical: 10, paddingHorizontal: 12, borderWidth: 1, borderColor: C.hair },
  tileActive: { borderColor: C.accentSoft, backgroundColor: t.accentFill },
  tileIcon: { width: 30, height: 30, borderRadius: 15, backgroundColor: t.accentFill, alignItems: 'center', justifyContent: 'center', marginRight: 10 },
  tileText: { flex: 1, minWidth: 0 },
  tileValue: { color: C.t1, fontSize: 20, fontWeight: '700', letterSpacing: -0.4, fontVariant: ['tabular-nums'] },
  tileLabel: { color: C.t3, fontSize: 12, marginTop: 1 },

  card: { backgroundColor: C.card, borderRadius: 14, padding: 16, marginBottom: 12, borderWidth: 1, borderColor: C.hair },
  cardHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 12 },
  cardTitle: { color: C.t1, fontSize: 15, fontWeight: '600' },
  cardMeta: { color: C.t3, fontSize: 12, fontVariant: ['tabular-nums'] },

  chartArea: { height: 120, position: 'relative' },
  gridLine: { position: 'absolute', left: 0, right: 0, height: StyleSheet.hairlineWidth, backgroundColor: C.grid },
  gridLabel: { position: 'absolute', top: 2, left: 0, color: C.t4, fontSize: 10, fontVariant: ['tabular-nums'] },
  bars: { flex: 1, flexDirection: 'row', alignItems: 'flex-end', borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: C.t5 },
  barHit: { flex: 1, height: '100%', justifyContent: 'flex-end', paddingHorizontal: 1 },
  bar: { backgroundColor: C.accentSoft, borderTopLeftRadius: 4, borderTopRightRadius: 4 },
  barSelected: { backgroundColor: t.isDark ? '#8ec1ff' : '#0550B0' },
  barDim: { opacity: 0.35 },
  axisRow: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 6 },
  axisLabel: { color: C.t4, fontSize: 11 },

  stackTrack: { flexDirection: 'row', height: 10, borderRadius: 5, overflow: 'hidden', marginBottom: 12, marginHorizontal: -1 },
  answerRow: { flexDirection: 'row', justifyContent: 'space-between' },
  answerItem: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  answerDot: { width: 8, height: 8, borderRadius: 4 },
  answerLabel: { color: C.t2, fontSize: 13 },
  answerCount: { color: C.t1, fontSize: 13, fontWeight: '700', fontVariant: ['tabular-nums'] },

  rankRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 7, gap: 10 },
  rankText: { width: '38%' },
  rankName: { color: C.t1, fontSize: 14, fontWeight: '500' },
  rankSub: { color: C.t4, fontSize: 11, marginTop: 1 },
  rankBarTrack: { flex: 1, height: 8, borderRadius: 4, backgroundColor: C.fill, overflow: 'hidden' },
  rankBar: { height: '100%', borderRadius: 4, backgroundColor: C.accentSoft },
  rankCount: { color: C.t2, fontSize: 13, fontWeight: '600', width: 28, textAlign: 'right', fontVariant: ['tabular-nums'] },

  sectionLabel: { color: C.t4, fontSize: 12, fontWeight: '700', letterSpacing: 0.5, textTransform: 'uppercase', marginTop: 10, marginBottom: 10, marginLeft: 4 },
  searchBox: { flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: C.card, borderRadius: 12, paddingHorizontal: 12, paddingVertical: Platform.OS === 'ios' ? 10 : 4, marginBottom: 10, borderWidth: 1, borderColor: C.hair },
  searchInput: { flex: 1, color: C.t1, fontSize: 15 },

  resultBar: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6, paddingHorizontal: 4 },
  resultText: { color: C.t3, fontSize: 13 },
  clearText: { color: C.accentSoft, fontSize: 13, fontWeight: '600' },
  deleteShown: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  deleteShownText: { color: C.danger, fontSize: 13, fontWeight: '600' },

  dayHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingTop: 14, paddingBottom: 8, paddingHorizontal: 4 },
  dayTitle: { color: C.t1, fontSize: 15, fontWeight: '700' },
  dayCount: { color: C.t4, fontSize: 12, fontVariant: ['tabular-nums'] },

  empty: { alignItems: 'center', paddingVertical: 40, gap: 10 },
  emptyText: { color: C.t3, fontSize: 14, textAlign: 'center', paddingHorizontal: 30 },
  };
});
