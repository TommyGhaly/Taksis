import React, { useState, useEffect, useCallback, useRef, useMemo } from "react";
import { View, Text, TouchableOpacity, ScrollView, Switch, StyleSheet } from "react-native";
import { makeStyles, useTheme, useTabBarInset, GlassSurface } from "../../theme";
import { MaterialCommunityIcons as Icon } from "@expo/vector-icons";
import { doc, getFirestore, onSnapshot, updateDoc } from "@react-native-firebase/firestore";
import { getAuth } from "@react-native-firebase/auth";
import PaschaReadingRow, {
  PaschaReadingName, readersOf, scaledType, useStackedRows,
} from "../../components/PaschaReadingRow";
import PaschaTextSize from "../../components/PaschaTextSize";
import SkeletonScreen from "../../components/Skeleton";
import useAfterInteractions from "../../hooks/useAfterInteractions";
import useResponsiveLayout from "../../hooks/useResponsiveLayout";
import useCenteredTab from "../../hooks/useCenteredTab";
import usePaschaToday from "../../hooks/usePaschaToday";
import * as avatarCache from "../../utils/avatarCache";
import {
  expandReadings, isAssignableSlot, isPsalmSlot, DEFAULT_FONT_MULTIPLIERS, resolvedFontScale,
} from "./PaschaReadingUtils";
import { DAY_SHORT_LABELS } from "./DayConstants";

// ── Tokens ────────────────────────────────────────────────────────────────────
// Dark values are this screen's original palette, unchanged. Light follows the
// app palette, with the blue accent darkened to read on white.
const DARK_TOKENS = {
  BG:      "#0f0f0f",
  CARD:    "#1c1c1e",
  SEP:     "rgba(255,255,255,0.07)",
  BLUE:    "#3b82f6",
  BLUE2:   "#60a5fa",
  BLUE_D:  "rgba(59,130,246,0.18)",
  T1:      "#f1f5f9",
  T2:      "rgba(241,245,249,0.68)",
};

const tokenCache = new Map();
function paschaTokens(t) {
  if (t.isDark) return DARK_TOKENS;
  let tk = tokenCache.get(t.key);
  if (!tk) {
    tk = {
      ...DARK_TOKENS,
      BG:      t.background,
      CARD:    t.surface,
      SEP:     "rgba(0,0,0,0.1)",
      BLUE:    "#2563eb",
      BLUE2:   "#2563eb",
      T1:      t.text,
      // A step past the shared 60%/30% greys: Pascha is read by older
      // servants, and those are hard to make out on white (matches Pascha Manager).
      T2:      t.textMuted,
    };
    tokenCache.set(t.key, tk);
  }
  return tk;
}
function usePaschaTokens() {
  return paschaTokens(useTheme());
}
// ── end tokens

// ── Day helpers ───────────────────────────────────────────────────────────────
function buildAllDays(shell) {
  if (!shell?.days) return [];
  return shell.days.map(d => ({
    id:           d.id,
    label:        d.label,
    easterOffset: d.easterOffset,
    shortLabel:   d.shortLabel ?? DAY_SHORT_LABELS[d.id] ?? d.label,
    hours:        d.hours ?? [],
  }));
}

// `today` marks the current date, so nobody has to work out where they are.
function dayDate(easter, offset) {
  if (!easter) return null;
  const d = new Date(easter);
  d.setDate(d.getDate() + offset);
  return {
    today: d.toDateString() === new Date().toDateString(),
    short: d.toLocaleDateString("en-US", { month: "short", day: "numeric" }),
    full:  d.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" }),
  };
}

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

// ── Slot helpers ──────────────────────────────────────────────────────────────
function getMySlots(hour, ha, uid) {
  if (!uid) return new Set();
  const slots = new Set();
  expandReadings(hour, ha).forEach(({ slotKey, rKey }) => {
    if (isPsalmSlot(rKey)) {
      if ((ha.psalm_readers || []).some(r => r.uid === uid)) slots.add(slotKey);
    } else if (isAssignableSlot(rKey)) {
      if (ha[slotKey]?.uid === uid) slots.add(slotKey);
    }
  });
  return slots;
}

function collectMyReadings(allDays, schedule, uid) {
  const result = [];
  allDays.forEach(day => {
    const ds = schedule[day.id] || {};
    const hours = [];
    (day.hours || []).forEach(h => {
      const ha = ds[h.id] || {};
      const slotSet = getMySlots(h, ha, uid);
      if (slotSet.size === 0) return;
      const rows = expandReadings(h, ha).filter(r =>
        (isAssignableSlot(r.rKey) || isPsalmSlot(r.rKey)) && slotSet.has(r.slotKey));
      if (rows.length > 0) hours.push({ hour: h, ha, rows });
    });
    if (hours.length > 0) result.push({ day, hours });
  });
  return result;
}

// ── Day tabs ──────────────────────────────────────────────────────────────────
const MINE = "mine";

const DayTabs = ({ allDays, selectedId, easterDate, myCounts, onSelect, gutter, fontScale }) => {
  const dt = useDt();
  const { barProps, tabLayout } = useCenteredTab(selectedId);
  const total = Object.values(myCounts).reduce((a, n) => a + n, 0);
  const tabs = [
    { id: MINE, label: "My Readings", sub: total > 0 ? String(total) : "None yet" },
    ...allDays.map(day => {
      const date = dayDate(easterDate, day.easterOffset);
      const when = date && (date.today ? "Today" : date.short);
      return {
        id: day.id,
        label: day.shortLabel,
        sub: [when, myCounts[day.id] > 0 && "You"].filter(Boolean).join(" · "),
      };
    }),
  ];
  return (
    <ScrollView {...barProps} horizontal showsHorizontalScrollIndicator={false}
      contentContainerStyle={[dt.content, { paddingHorizontal: gutter }]} style={dt.bar}>
      {tabs.map(({ id, label, sub }) => {
        const active = id === selectedId;
        return (
          <TouchableOpacity key={id} onPress={() => onSelect(id)} onLayout={tabLayout(id)}
            style={[dt.tab, active && dt.tabActive]} activeOpacity={0.75}
            accessibilityRole="tab" accessibilityState={{ selected: active }}>
            <Text style={[dt.label, active && dt.textActive, scaledType(14, fontScale)]} numberOfLines={1}>{label}</Text>
            {!!sub && (
              <Text style={[dt.sub, active && dt.textActive, scaledType(12, fontScale)]} numberOfLines={1}>{sub}</Text>
            )}
          </TouchableOpacity>
        );
      })}
    </ScrollView>
  );
};
const useDt = makeStyles((t) => {
  const P = paschaTokens(t);
  return {
  // A horizontal ScrollView flexes on the column axis by default; keep it
  // exactly as tall as its tabs.
  bar:        { flexGrow: 0, flexShrink: 0 },
  content:    { paddingVertical: 8, gap: 6, flexDirection: "row", flexGrow: 1 },
  tab:        { flexGrow: 1, paddingHorizontal: 12, paddingVertical: 7, borderRadius: 10, backgroundColor: P.CARD,
                borderWidth: 1, borderColor: "transparent", alignItems: "center", justifyContent: "center" },
  tabActive:  { backgroundColor: P.BLUE_D, borderColor: "rgba(59,130,246,0.4)" },
  label:      { fontWeight: "600", color: P.T2 },
  sub:        { color: P.T2 },
  textActive: { color: P.BLUE2 },
  };
});

// ── Hour card ─────────────────────────────────────────────────────────────────
const HourCard = ({ hour, ha, uid, showAllNames, showMyRowNames, fontScale, onLayout }) => {
  const hc = useHc();
  const mine = getMySlots(hour, ha, uid);
  const rows = expandReadings(hour, ha).filter(r => isAssignableSlot(r.rKey) || isPsalmSlot(r.rKey));
  if (rows.length === 0) return null;
  return (
    <View onLayout={onLayout}>
      <GlassSurface style={hc.card}>
        <View style={hc.top}>
          <Text style={[hc.hour, scaledType(17, fontScale)]}>{hour.label}</Text>
          {mine.size > 0 && <Text style={[hc.forYou, scaledType(13, fontScale)]}>{mine.size} for you</Text>}
        </View>
        {rows.map(row => {
          const isMine = mine.has(row.slotKey);
          // Your own name always shows, whatever is hidden: it is how you know
          // the reading is yours.
          const readers = readersOf(row, ha)
            .filter(r => showAllNames || (isMine && showMyRowNames) || r.uid === uid)
            .map(r => (r.uid === uid ? { ...r, name: "You" } : r));
          return (
            <PaschaReadingRow key={row.slotKey} row={row} hourAssignments={ha} readers={readers}
              note={row.location} fontScale={fontScale} style={isMine && hc.mine} />
          );
        })}
      </GlassSurface>
    </View>
  );
};
const useHc = makeStyles((t) => {
  const P = paschaTokens(t);
  return {
  card:   { backgroundColor: P.CARD, borderRadius: 12, borderWidth: 1, borderColor: P.SEP, overflow: "hidden",
            marginBottom: 12, paddingHorizontal: 14, paddingTop: 12, paddingBottom: 4 },
  top:    { flexDirection: "row", alignItems: "baseline", gap: 10, paddingBottom: 8 },
  hour:   { flex: 1, fontWeight: "700", color: P.T1 },
  forYou: { fontWeight: "600", color: P.BLUE2 },
  // Bleeds to the card edges.
  mine:   { backgroundColor: P.BLUE_D, marginHorizontal: -14, paddingHorizontal: 14 },
  };
});

// ── My readings: one card per day ─────────────────────────────────────────────
const MyDayCard = ({ day, hours, easterDate, onOpen, fontScale }) => {
  const hc = useHc();
  const my = useMy();
  const P = usePaschaTokens();
  const stacked = useStackedRows(fontScale);
  const date = dayDate(easterDate, day.easterOffset);
  return (
    <GlassSurface style={hc.card}>
      <View style={my.top}>
        <Text style={[my.day, scaledType(17, fontScale)]}>{day.label}</Text>
        {date && (
          <Text style={[my.date, scaledType(14, fontScale)]}>{date.today ? `Today, ${date.full}` : date.full}</Text>
        )}
      </View>
      {hours.flatMap(({ hour, ha, rows }) => rows.map(row => (
        <TouchableOpacity key={`${hour.id}_${row.slotKey}`} style={my.row} activeOpacity={0.6}
          onPress={() => onOpen(day.id, hour.id)} accessibilityRole="button">
          <View style={[my.body, stacked && my.bodyStacked]}>
            <View style={!stacked && my.reading}>
              <PaschaReadingName row={row} hourAssignments={ha} note={row.location} fontScale={fontScale} />
            </View>
            <Text style={[my.hour, scaledType(15, fontScale)]}>{hour.label}</Text>
          </View>
          <Icon name="chevron-right" size={20} color={P.T2} />
        </TouchableOpacity>
      )))}
    </GlassSurface>
  );
};
const useMy = makeStyles((t) => {
  const P = paschaTokens(t);
  return {
  top:         { paddingBottom: 8 },
  day:         { fontWeight: "700", color: P.T1 },
  date:        { color: P.T2 },
  row:         { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 48, paddingVertical: 8,
                 borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: P.SEP },
  body:        { flex: 1, flexDirection: "row", alignItems: "center", gap: 12 },
  bodyStacked: { flexDirection: "column", alignItems: "stretch", gap: 2 },
  reading:     { flex: 1 },
  hour:        { flexShrink: 1, color: P.T1 },
  };
});

// ── Main ──────────────────────────────────────────────────────────────────────
export default function PaschaHomePage() {
  const mn = useMn();
  const P = usePaschaTokens();
  const tabBarInset = useTabBarInset();
  const isMounted = useRef(true);

  // Hold the four Firestore listeners below until the drawer/stack transition
  // has finished animating — they otherwise stall it mid-slide.
  const ready = useAfterInteractions();

  const [uid, setUid]               = useState(null);
  const [churchId, setChurchId]     = useState(null);
  const [loading, setLoading]       = useState(true);
  const [scheduleShell, setScheduleShell] = useState(null);
  const [assignees, setAssignees]   = useState({});
  // `assignees` is {} both before the schedule doc is read and when nobody is
  // assigned, so track the read separately — otherwise "Not yet scheduled"
  // paints while the snapshot is still in flight.
  const [assigneesLoaded, setAssigneesLoaded] = useState(false);
  const [easterDate, setEasterDate] = useState(null);
  const [fullScheduleOn, setFullScheduleOn] = useState(false);
  const [myReadingsOn, setMyReadingsOn]     = useState(false);
  const [hideNames, setHideNames]   = useState(false);
  // {dayId, hourId}: dayId is a day or MINE; hourId is an hour to scroll to.
  // Null until something is picked.
  const [nav, setNav]               = useState(null);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [fontSizeScale, setFontSizeScale] = useState("medium");
  const [fontSizeMultipliers, setFontSizeMultipliers] = useState(DEFAULT_FONT_MULTIPLIERS);

  const isFullSchedule = fullScheduleOn;
  const fontScale = resolvedFontScale(fontSizeScale, fontSizeMultipliers);

  const allDays  = useMemo(() => buildAllDays(scheduleShell), [scheduleShell]);
  const daysById = useMemo(() => Object.fromEntries(allDays.map(d => [d.id, d])), [allDays]);
  const schedule = useMemo(() => {
    const merged = {};
    allDays.forEach(day => {
      merged[day.id] = {};
      (day.hours || []).forEach(h => {
        merged[day.id][h.id] = { ...(assignees[day.id]?.[h.id] ?? {}) };
      });
    });
    return merged;
  }, [allDays, assignees]);

  useEffect(() => {
    if (!ready) return;
    isMounted.current = true;
    const user = getAuth().currentUser;
    if (!user) return;
    setUid(user.uid);
    const unsub = onSnapshot(doc(getFirestore(), "users", user.uid), doc => {
      if (!isMounted.current || !doc.exists) return;
      const data = doc.data();
      // Free: this doc is already being read, so adopt its photoURL.
      avatarCache.primeFromUser({ uid: user.uid, ...data });
      setChurchId(data.church || null);
      setHideNames(data.paschaHideNames ?? false);
      setFontSizeScale(data.paschaFontSize ?? "medium");
    }, err => console.warn("Pascha user listener failed:", err));
    return () => { isMounted.current = false; unsub(); };
  }, [ready]);

  useEffect(() => {
    if (!ready) return;
    if (!churchId) return;
    const unsubShell = onSnapshot(
      doc(
        getFirestore(),
        "churches",
        churchId,
        "pascha",
        "schedule_config"
      ),
      doc => {
        if (!isMounted.current) return;
        if (doc.exists) setScheduleShell(doc.data());
      },
      err => console.warn("Pascha schedule_config listener failed:", err)
    );
    const unsubConfig = onSnapshot(
      doc(getFirestore(), "churches", churchId, "pascha", "config"),
      doc => {
        if (!isMounted.current) return;
        setLoading(false);
        if (!doc.exists) return;
        const d = doc.data();
        setFullScheduleOn(d.fullScheduleVisible ?? false);
        setMyReadingsOn(d.myReadingsVisible ?? false);
        setEasterDate(d.easterDate ?? null);
        if (d.fontSizeMultipliers) setFontSizeMultipliers(d.fontSizeMultipliers);
      },
      // Without this a failed read left the screen on its loading state forever.
      err => {
        console.warn("Pascha config listener failed:", err);
        if (isMounted.current) setLoading(false);
      }
    );
    const unsubSchedule = onSnapshot(
      doc(getFirestore(), "churches", churchId, "pascha", "schedule"),
      doc => {
        if (!isMounted.current) return;
        setAssignees(doc.exists ? doc.data() : {});
        setAssigneesLoaded(true);
      },
      err => {
        console.warn("Pascha schedule listener failed:", err);
        if (isMounted.current) setAssigneesLoaded(true);
      }
    );
    return () => { unsubShell(); unsubConfig(); unsubSchedule(); };
  }, [churchId, ready]);

  const persistHideNames = useCallback(async (next) => {
    setHideNames(next);
    if (uid) {
      await updateDoc(doc(getFirestore(), "users", uid), { paschaHideNames: next }).catch(() => {});
    }
  }, [uid]);

  const persistFontSize = useCallback(async (size) => {
    setFontSizeScale(size);
    if (uid) {
      await updateDoc(doc(getFirestore(), "users", uid), { paschaFontSize: size }).catch(() => {});
    }
  }, [uid]);

  const myReadingsData = useMemo(
    () => collectMyReadings(allDays, schedule, uid),
    [allDays, schedule, uid]
  );
  const myCounts = useMemo(() => Object.fromEntries(myReadingsData.map(({ day, hours }) =>
    [day.id, hours.reduce((a, h) => a + h.rows.length, 0)])), [myReadingsData]);
  const hasMine = myReadingsData.length > 0;

  const showContent = isFullSchedule || myReadingsOn;
  const layout = useResponsiveLayout({ phoneGutter: 12 });

  const scrollRef = useRef(null);
  // The tap already scrolled to, so changing text size later does not jump.
  const scrolledTo = useRef(null);
  const openDay = useCallback((dayId, hourId = null) => setNav({ dayId, hourId }), []);

  usePaschaToday({
    days: allDays,
    easterDate,
    ready: showContent && !loading && assigneesLoaded && allDays.length > 0,
    // Someone who only sees their own readings gets their list on a day they
    // have none, rather than a day with nothing of theirs on it.
    open: (dayId) => openDay(isFullSchedule || myCounts[dayId] > 0 ? dayId : MINE),
  });

  if (!ready || loading || !scheduleShell || !assigneesLoaded) {
    // A stack of day cards — the same shape the schedule lands in.
    return <SkeletonScreen variant="cards" count={6} />;
  }

  if (!showContent) {
    return (
      <View style={[mn.container, mn.empty]}>
        <Text style={[mn.title, scaledType(20, fontScale)]}>The schedule isn't out yet</Text>
        <Text style={[mn.muted, mn.centered, scaledType(16, fontScale)]}>Check back closer to Holy Week.</Text>
      </View>
    );
  }

  // Start on their own readings; with none, on the first day of the schedule.
  const fallbackId = hasMine || !isFullSchedule || !allDays.length ? MINE : allDays[0].id;
  const day        = daysById[nav?.dayId];
  const selectedId = day || nav?.dayId === MINE ? nav.dayId : fallbackId;
  const shownDay   = daysById[selectedId];
  const date       = shownDay ? dayDate(easterDate, shownDay.easterOffset) : null;
  const mineToday  = myCounts[selectedId] || 0;
  const subtitle   = shownDay
    ? date && (date.today ? `Today, ${date.full}` : date.full)
    : hasMine
      ? `${plural(Object.values(myCounts).reduce((a, n) => a + n, 0), "reading")} on ${plural(myReadingsData.length, "day")}`
      : null;

  return (
    <View style={mn.container}>
      <DayTabs allDays={allDays} selectedId={selectedId} easterDate={easterDate} myCounts={myCounts}
        onSelect={openDay} gutter={layout.gutter} fontScale={fontScale} />
      {/* Keyed so each day opens at the top, or at the hour that was tapped. */}
      <ScrollView key={`${selectedId}_${nav?.hourId ?? ""}`} ref={scrollRef} showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingHorizontal: layout.gutter, paddingBottom: 48 + tabBarInset }}>
        <View style={mn.header}>
          <View style={{ flex: 1 }}>
            <Text style={[mn.title, scaledType(20, fontScale)]}>
              {shownDay ? shownDay.label : "My Readings"}
            </Text>
            {!!subtitle && <Text style={[mn.muted, scaledType(14, fontScale)]}>{subtitle}</Text>}
            {mineToday > 0 && (
              <Text style={[mn.yours, scaledType(14, fontScale)]}>You have {plural(mineToday, "reading")}</Text>
            )}
          </View>
          <TouchableOpacity style={mn.optionsBtn} onPress={() => setOptionsOpen(v => !v)} activeOpacity={0.7}
            accessibilityRole="button" accessibilityLabel="Text size and names" accessibilityState={{ expanded: optionsOpen }}>
            <Text style={mn.optionsTxt} allowFontScaling={false}>Aa</Text>
          </TouchableOpacity>
        </View>

        {optionsOpen && (
          <View style={mn.options}>
            <View style={mn.sizes}><PaschaTextSize value={fontSizeScale} onChange={persistFontSize} /></View>
            <View style={mn.namesRow}>
              <Text style={[mn.namesTxt, scaledType(15, fontScale)]}>Show other readers' names</Text>
              <Switch value={!hideNames} onValueChange={(show) => persistHideNames(!show)} trackColor={{ true: P.BLUE }}
                accessibilityLabel="Show other readers' names" />
            </View>
          </View>
        )}

        {shownDay ? (
          shownDay.hours.map(hour => (
            <HourCard
              key={hour.id}
              hour={hour}
              ha={schedule[shownDay.id]?.[hour.id] || {}}
              uid={uid}
              showAllNames={isFullSchedule && !hideNames}
              showMyRowNames={!hideNames}
              fontScale={fontScale}
              onLayout={hour.id === nav?.hourId && scrolledTo.current !== nav ? (e) => {
                scrolledTo.current = nav;
                scrollRef.current?.scrollTo({ y: e.nativeEvent.layout.y, animated: false });
              } : undefined}
            />
          ))
        ) : hasMine ? (
          myReadingsData.map(({ day: d, hours }) => (
            <MyDayCard key={d.id} day={d} hours={hours} easterDate={easterDate} onOpen={openDay} fontScale={fontScale} />
          ))
        ) : (
          <Text style={[mn.muted, mn.none, scaledType(16, fontScale)]}>
            {isFullSchedule
              ? "You don't have any readings yet. Tap a day above to see its schedule."
              : "You don't have any readings yet. They'll show up here once you're assigned."}
          </Text>
        )}
      </ScrollView>
    </View>
  );
}

const useMn = makeStyles((t) => {
  const P = paschaTokens(t);
  return {
  container:  { flex: 1, backgroundColor: P.BG },
  header:     { flexDirection: "row", alignItems: "center", gap: 12, paddingTop: 6, paddingBottom: 12 },
  title:      { fontWeight: "700", color: P.T1 },
  muted:      { color: P.T2 },
  yours:      { color: P.BLUE2, fontWeight: "600" },
  optionsBtn: { width: 44, height: 44, borderRadius: 22, backgroundColor: P.CARD, justifyContent: "center", alignItems: "center" },
  optionsTxt: { fontSize: 18, fontWeight: "600", color: P.T1 },
  options:    { paddingBottom: 14, gap: 10 },
  sizes:      { flexDirection: "row" },
  namesRow:   { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 44 },
  namesTxt:   { flex: 1, color: P.T1 },
  none:       { paddingVertical: 24 },
  empty:      { alignItems: "center", justifyContent: "center", padding: 32, gap: 8 },
  centered:   { textAlign: "center" },
  };
});
