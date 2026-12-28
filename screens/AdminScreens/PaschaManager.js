import React, { useState, useCallback, useMemo, useEffect, useLayoutEffect, useRef } from "react";
import {
  View, Text, TouchableOpacity, TouchableWithoutFeedback,
  StyleSheet, ScrollView, Modal, TextInput, Switch,
  FlatList, Alert, Keyboard, KeyboardAvoidingView, Platform,
  ActivityIndicator, Pressable,
  useWindowDimensions,
} from "react-native";
import Icon from "react-native-vector-icons/MaterialCommunityIcons";
import { LIST_PERF } from "../../utils/listConfig";
import DateTimePicker from "@react-native-community/datetimepicker";
import {
  collection,
  deleteField,
  doc,
  getDoc,
  getFirestore,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from "@react-native-firebase/firestore";
import { getAuth } from "@react-native-firebase/auth";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import PaschaArchiveViewer from "../../components/PaschaArchiveViewer";
import Avatar from "../../components/Avatar";
import PaschaReaders from "../../components/PaschaReaders";
import PaschaReadingRow, { readersOf } from "../../components/PaschaReadingRow";
import PaschaTextSize from "../../components/PaschaTextSize";
import * as avatarCache from "../../utils/avatarCache";
import SkeletonScreen from "../../components/Skeleton";
import useAfterInteractions from "../../hooks/useAfterInteractions";
import useResponsiveLayout from "../../hooks/useResponsiveLayout";
import useCenteredTab from "../../hooks/useCenteredTab";
import usePaschaToday from "../../hooks/usePaschaToday";
import {
  expandReadings, countSlots, dayProgress, isAssignableSlot, isPsalmSlot,
  hasLanguagePicker, languageOptionsFor, effectiveLanguage, langDisplay,
  langFirestoreKey, psalmReadersKey, prophecyCopticToggleKey,
  ASSIGNABLE, READING_META, MAX_PSALM_READERS, readingDisplay, readingMetaFor,
  buildReaderTally, readerKey, DEFAULT_FONT_MULTIPLIERS, TEXT_SIZES, resolvedFontScale, readerTallyFor, readingRowText, readingColor, tallyTypes,
} from "../Pascha/PaschaReadingUtils";
import { DAY_SHORT_LABELS } from "../Pascha/DayConstants";
import { makeStyles, useTheme, GlassSurface, useTabBarInset } from "../../theme";

// ── Tokens ────────────────────────────────────────────────────────────────────
// This screen keeps its own iOS-grouped dark palette (MainContainer gives it a
// #0f0f0f column), so dark values stay exactly as they were; light follows the
// app palette. Built once per theme so object identities (AVATAR_BG) are
// stable and Avatar's React.memo still holds.
var tokenCache = new Map();
function paschaTokens(t) {
  var cached = tokenCache.get(t.key);
  if (cached) return cached;
  var d = t.isDark;
  var CARD2 = d ? "#2c2c2e" : t.surfaceElevated;
  var tokens = {
    THEME:   t,
    BG:      d ? "#0f0f0f" : t.background,
    CARD:    d ? "#1c1c1e" : t.surface,
    CARD2:   CARD2,
    CARD3:   d ? "#3a3a3c" : t.surfaceHighest,
    SEP:     d ? "rgba(255,255,255,0.08)" : t.border,
    BLUE:    d ? "#0a84ff" : t.accent,
    BLUEDIM: d ? "rgba(10,132,255,0.15)" : t.accentFill,
    // Pop-ups and their tinted buttons are drawn solid: the same colors the
    // translucent fills make over CARD, minus the see-through. A sheet tint
    // keeps the glass but washes it near-opaque so the screen behind stays out.
    SHEET_TINT:     d ? "rgba(28,28,30,0.85)" : "rgba(255,255,255,0.94)",
    BLUEDIM_SOLID:  d ? "#192C40" : "#D7E4F7",
    REDDIM_SOLID:   d ? "#332021" : "#F3E1E4",
    GREEN:   t.successText,
    RED:     t.dangerText,
    ORANGE:  t.warningText,
    T1:      t.text,
    // Light mode greys are a step past the shared tokens: this screen is read
    // by older servants, and 30%/60% grey on white is hard to make out.
    T2:      d ? "rgba(255,255,255,0.65)" : t.textMuted,
    T3:      d ? "rgba(255,255,255,0.30)" : "#8E8E93",
    ON:      t.onAccent, // text/icons on a BLUE/RED fill
    COPTIC_COLOR:  d ? "#f59e0b" : "#B45309",
    COPTIC_BG:     "rgba(245,158,11,0.10)",
    COPTIC_BORDER: "rgba(245,158,11,0.28)",
    COPTIC_TRACK:  "rgba(245,158,11,0.45)",
    // Background the old local Avatar painted behind the image.
    AVATAR_BG: { backgroundColor: CARD2 },
  };
  tokenCache.set(t.key, tokens);
  return tokens;
}
function usePaschaTokens() {
  return paschaTokens(useTheme());
}

// ── Font size multiplier ──────────────────────────────────────────────────────
function sf(base, multiplier) {
  return Math.round(base * multiplier * 10) / 10;
}

// A scaled font size together with a line box that scales with it. Scaling the
// size alone left each style's fixed lineHeight behind, so on Large the text
// outgrew its line: descenders clipped and two-line labels overlapped.
function tx(base, multiplier) {
  var size = sf(base, multiplier);
  return { fontSize: size, lineHeight: Math.ceil(size * 1.3) };
}

// ── Helpers ───────────────────────────────────────────────────────────────────
function buildAllDays(shell) {
  if (!shell || !shell.days) return [];
  return shell.days.map(function(d) {
    return {
      id:           d.id,
      label:        d.label,
      easterOffset: d.easterOffset,
      shortLabel:   d.shortLabel != null
        ? d.shortLabel
        : (DAY_SHORT_LABELS[d.id] != null
          ? DAY_SHORT_LABELS[d.id]
          : d.label.split(" ").slice(0, 2).join(" ")),
      hours: d.hours != null ? d.hours : [],
    };
  });
}

var TILE_GAP = 12;

function chunk(list, size) {
  var out = [];
  for (var i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

function calcDate(easter, offset) {
  if (!easter) return null;
  var d = new Date(easter);
  d.setDate(d.getDate() + offset);
  return d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
}

// Bottom sheet on phones. In a wide window (iPad, either orientation) a sheet
// stretched edge to edge put the close button a foot from the content and
// ran every row 1,000pt wide, so there it is a centered card instead.
var SHEET_CENTER = { justifyContent: "center", alignItems: "center" };
function useSheetPresentation(maxCardWidth) {
  var win = useWindowDimensions();
  var wide = win.width >= 700;
  return {
    wide:          wide,
    height:        win.height,
    animationType: wide ? "fade" : "slide",
    center:        wide ? SHEET_CENTER : null,
    card:          wide
      ? { width: Math.min(maxCardWidth, win.width - 48), borderRadius: 24, paddingBottom: 16 }
      : null,
  };
}


// ── Psalm reader row ──────────────────────────────────────────────────────────
var PsalmReadersRow = function(props) {
  var hm = useHmStyles();
  var readers = props.readers != null ? props.readers : [];
  var onOpen = props.onOpen;
  var fs = props.fontScale != null ? props.fontScale : 1;
  return (
    <TouchableOpacity style={hm.assignBtn} onPress={onOpen} activeOpacity={0.7}>
      <PaschaReaders readers={readers} empty="Assign readers" fontScale={fs}
        textStyle={[hm.assignTxt, tx(15, fs)]} emptyStyle={hm.assignTxtNone} />
    </TouchableOpacity>
  );
};

// ── Language pill ─────────────────────────────────────────────────────────────
var LanguagePill = function(props) {
  var { BLUE, T2 } = usePaschaTokens();
  var lp = useLpStyles();
  var fs = props.fontScale != null ? props.fontScale : 1;
  var row = props.row;
  var hourAssignments = props.hourAssignments;
  var onSave = props.onSave;
  var _a = useState(false), open = _a[0], setOpen = _a[1];
  if (!hasLanguagePicker(row.rKey)) return null;
  var current = effectiveLanguage(row, hourAssignments);
  var options = languageOptionsFor(row.rKey);
  return (
    <View style={{ position: "relative" }}>
      <TouchableOpacity style={lp.pill} onPress={function() { setOpen(function(v) { return !v; }); }} activeOpacity={0.7}>
        <Text style={[lp.pillTxt, tx(13, fs)]}>{langDisplay(current)}</Text>
        <Icon name="chevron-down" size={16} color={T2} />
      </TouchableOpacity>
      {open && (
        <View style={lp.dropdown}>
          {options.map(function(opt) {
            var active = opt.value === current;
            return (
              <TouchableOpacity key={opt.value}
                style={[lp.dropItem, active && lp.dropItemActive]}
                onPress={function() { onSave(row.slotKey, opt.value); setOpen(false); }}
                activeOpacity={0.7}>
                <Text style={[lp.dropTxt, active && lp.dropTxtActive, tx(15, fs)]}>{opt.label}</Text>
                {active && <Icon name="check" size={13} color={BLUE} />}
              </TouchableOpacity>
            );
          })}
        </View>
      )}
    </View>
  );
};
var useLpStyles = makeStyles(function(t) {
  var { BG, CARD, CARD2, CARD3, SEP, BLUE, BLUEDIM, GREEN, RED, ORANGE, T1, T2, T3, ON, COPTIC_COLOR, COPTIC_BG, COPTIC_BORDER, COPTIC_TRACK } = paschaTokens(t);
  return {
  pill:           { flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 10,
                    minHeight: 36, borderRadius: 8, backgroundColor: CARD2, borderWidth: 1, borderColor: SEP },
  pillTxt:        { color: T2 },
  dropdown:       { position: "absolute", top: "100%", right: 0, zIndex: 100, backgroundColor: CARD,
                    borderRadius: 12, borderWidth: 1, borderColor: SEP, paddingVertical: 4, minWidth: 120,
                    ...Platform.select({ ios: { shadowColor: t.shadow, shadowOffset: { width: 0, height: 4 },
                    shadowOpacity: 0.4, shadowRadius: 12 }, android: { elevation: 8 } }) },
  dropItem:       { flexDirection: "row", alignItems: "center", justifyContent: "space-between",
                    paddingHorizontal: 14, paddingVertical: 10 },
  dropItemActive: { backgroundColor: BLUEDIM },
  dropTxt:        { color: T2, fontWeight: "500" },
  dropTxtActive:  { color: BLUE, fontWeight: "600" },
};
});

// ── Prophecy Coptic Toggle ────────────────────────────────────────────────────
var ProphecyCopticToggle = function(props) {
  var { COPTIC_COLOR } = usePaschaTokens();
  var pct = usePctStyles();
  var vernacularSlotKey = props.vernacularSlotKey;
  var hourAssignments = props.hourAssignments;
  var onSave = props.onSave;
  var fs = props.fontScale != null ? props.fontScale : 1;
  var toggleKey = prophecyCopticToggleKey(vernacularSlotKey);
  var enabled = hourAssignments[toggleKey] === true;
  var handleChange = function(val) {
    if (val) { onSave(toggleKey, true); return; }
    // Turning Coptic off also clears whoever reads it, so ask before
    // throwing away a real assignment.
    var copticReader = hourAssignments[vernacularSlotKey + "_coptic"];
    if (!copticReader) { onSave(toggleKey, deleteField()); return; }
    Alert.alert(
      "Remove Coptic reading?",
      copticReader.name + " will be unassigned from the Coptic reading.",
      [
        { text: "Cancel", style: "cancel" },
        { text: "Remove", style: "destructive", onPress: function() { onSave(toggleKey, deleteField()); } },
      ]
    );
  };
  return (
    <View style={pct.row}>
      <View style={pct.labelRow}>
        <Text style={[pct.label, tx(14, fs)]}>Read in Coptic</Text>
      </View>
      <Switch
        value={enabled}
        onValueChange={handleChange}
        trackColor={{ true: COPTIC_COLOR }}
        style={pct.toggle}
      />
    </View>
  );
};
var usePctStyles = makeStyles(function(t) {
  var { BG, CARD, CARD2, CARD3, SEP, BLUE, BLUEDIM, GREEN, RED, ORANGE, T1, T2, T3, ON, COPTIC_COLOR, COPTIC_BG, COPTIC_BORDER, COPTIC_TRACK } = paschaTokens(t);
  return {
  row:      { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginTop: 8 },
  labelRow: { flexDirection: "row", alignItems: "center", flex: 1, marginRight: 8, gap: 6 },
  label:    { color: T2, fontWeight: "400", flex: 1 },
  toggle:   { transform: [{ scaleX: 0.88 }, { scaleY: 0.88 }], },
};
});

// ── Gospel grid ───────────────────────────────────────────────────────────────
var GospelGrid = function(props) {
  var gg = useGgStyles();
  var rows = props.rows;
  var hourAssignments = props.hourAssignments;
  var onOpenPicker = props.onOpenPicker;
  var fs = props.fontScale != null ? props.fontScale : 1;
  return (
    <View style={gg.grid}>
      {rows.map(function(row) {
        var assignee = hourAssignments[row.slotKey];
        return (
          <TouchableOpacity key={row.slotKey} style={[gg.cell, fs >= 1.4 && gg.cellWide]}
            onPress={function() { onOpenPicker(row); }} activeOpacity={0.7}>
            <View style={gg.cellTop}>
              <Text style={[gg.numTxt, tx(13, fs)]}>{(row.index + 1) + "."}</Text>
              <View style={{ flex: 1 }}>
                <Text style={[gg.ref, tx(13, fs)]}>{row.refText}</Text>
                {!!row.location && <Text style={[gg.loc, tx(12, fs)]}>{row.location}</Text>}
              </View>
            </View>
            <PaschaReaders readers={assignee ? [assignee] : []} empty="Assign" fontScale={fs}
              textStyle={[gg.reader, tx(14, fs)]} emptyStyle={gg.readerNone} />
          </TouchableOpacity>
        );
      })}
    </View>
  );
};
var useGgStyles = makeStyles(function(t) {
  var { BG, CARD, CARD2, CARD3, SEP, BLUE, BLUEDIM, GREEN, RED, ORANGE, T1, T2, T3, ON, COPTIC_COLOR, COPTIC_BG, COPTIC_BORDER, COPTIC_TRACK } = paschaTokens(t);
  return {
  grid:          { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 4 },
  cell:          { width: "48%", backgroundColor: CARD2, borderRadius: 12, padding: 10, gap: 6 },
  cellTop:       { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  cellWide:      { width: "100%" },
  numTxt:        { fontWeight: "600", color: T2 },
  ref:           { color: T1, fontWeight: "600" },
  loc:           { color: T2, marginTop: 2 },
  reader:        { color: T1 },
  readerNone:    { color: BLUE },
};
});

// ── HourModal ─────────────────────────────────────────────────────────────────
var HourModal = function(props) {
  var { BLUE, GREEN, RED, T1, T2, T3, COPTIC_COLOR, COPTIC_BG, AVATAR_BG, THEME, SHEET_TINT } = usePaschaTokens();
  var hm = useHmStyles();
  var isDark = useTheme().isDark;
  var pmS = usePmSStyles();
  props = props || {};
  var visible = !!props.visible;
  var hour = props.hour;
  var hourAssignments = props.hourAssignments;
  var deacons = props.deacons;
  var congregation = props.congregation;
  var loadingUsers = props.loadingUsers;
  var readerTally = props.readerTally;
  var onSaveReading = props.onSaveReading;
  var onSavePsalmReaders = props.onSavePsalmReaders;
  var onSaveLanguage = props.onSaveLanguage;
  var onSaveCopticToggle = props.onSaveCopticToggle;
  var onClose = props.onClose;
  var fs = props.fontScale != null ? props.fontScale : 1;
  // Set when a reading was tapped on an hour card: the sheet opens straight
  // into that reading's picker, and leaving the picker closes the sheet
  // instead of falling back to the hour's full list.
  var directRow = props.directRow || null;

  var sheet = useSheetPresentation(640);
  var screenH = sheet.height;
  var insets = useSafeAreaInsets();

  // single-reader picker state
  var _pickerSlot = useState(null); var pickerSlot = _pickerSlot[0]; var setPickerSlot = _pickerSlot[1];
  var _pickerRow_ = useState(null); var pickerRow_ = _pickerRow_[0]; var setPickerRow_ = _pickerRow_[1];
  var _sel = useState(null); var sel = _sel[0]; var setSel = _sel[1];

  // multi-reader (psalm) picker state
  var _psalmRow = useState(null); var psalmRow = _psalmRow[0]; var setPsalmRow = _psalmRow[1];
  var _psalmSelected = useState(new Set()); var psalmSelected = _psalmSelected[0]; var setPsalmSelected = _psalmSelected[1];
  var _psalmSelectedMap = useState({}); var psalmSelectedMap = _psalmSelectedMap[0]; var setPsalmSelectedMap = _psalmSelectedMap[1];

  // shared picker state
  var _tab = useState("deacons"); var tab = _tab[0]; var setTab = _tab[1];
  var _q = useState(""); var q = _q[0]; var setQ = _q[1];
  var _manual = useState(""); var manual = _manual[0]; var setManual = _manual[1];
  var _manualOpen = useState(false); var manualOpen = _manualOpen[0]; var setManualOpen = _manualOpen[1];

  // See PickerAvatar. Rows below `photoBudget` show their photo. It grows by
  // one only after the last photo has been drawn, plus a short breather, so
  // at most one resize is ever queued on the main thread. A fixed timer used
  // to queue them faster than the simulator could draw them, and the close
  // button's tap waited behind the whole backlog.
  var _photosReady = useState(false); var photosReady = _photosReady[0]; var setPhotosReady = _photosReady[1];
  var _photoBudget = useState(0); var photoBudget = _photoBudget[0]; var setPhotoBudget = _photoBudget[1];
  var shownRef         = useRef(false);
  var photoTimerRef    = useRef(null);

  var bodyScrollRef    = useRef(null);
  var bodyScrollYRef   = useRef(0);
  var restoreScrollRef = useRef(false);

  var inPicker      = !!pickerSlot;
  var inPsalmPicker = !!psalmRow;
  var inAnyPicker   = inPicker || inPsalmPicker;

  // People already typed in by hand this week sit among the members, so they
  // can be picked again and their count is visible.
  var everyone = useMemo(function() {
    var manualPeople = readerTally.manual;
    if (manualPeople.length === 0) return congregation;
    return congregation.concat(manualPeople)
      .sort(function(a, b) { return a.name.localeCompare(b.name); });
  }, [congregation, readerTally]);

  var pickerSource = useMemo(function() {
    var list = tab === "deacons" ? deacons : everyone;
    if (!q) return list;
    // `q.toLowerCase()` was inside the predicate, so it ran once per candidate.
    var needle = q.toLowerCase();
    return list.filter(function(u) { return u.name.toLowerCase().includes(needle); });
  }, [tab, deacons, everyone, q]);


  useEffect(function() {
    if (!visible) {
      shownRef.current = false; setPhotosReady(false);
      setPickerSlot(null); setPickerRow_(null); setSel(null);
      setPsalmRow(null); setPsalmSelected(new Set()); setPsalmSelectedMap({});
      setTab("deacons"); setQ(""); setManual(""); setManualOpen(false);
    }
  }, [visible]);

  // Layout effect so the picker is in place before the sheet first paints;
  // a plain effect would flash the hour list for a frame.
  useLayoutEffect(function() {
    if (!visible || directRow == null) return;
    setTab("deacons"); setQ(""); setManual(""); setManualOpen(false);
    if (isPsalmSlot(directRow.rKey)) {
      var map = {};
      var keys = new Set();
      (hourAssignments[psalmReadersKey(directRow)] || []).forEach(function(r) {
        var k = readerKey(r);
        keys.add(k);
        map[k] = r;
      });
      setPsalmSelected(keys);
      setPsalmSelectedMap(map);
      setPsalmRow(directRow);
    } else {
      setSel(hourAssignments[directRow.slotKey] || null);
      setPickerSlot(directRow.slotKey); setPickerRow_(directRow);
    }
    // Only on open: re-running when assignments update would discard the
    // selection being edited.
  }, [visible, directRow]);

  // Opening a picker inside a sheet that is already up: draw the list with
  // stubs first, then load the photos once that frame is on screen.
  useEffect(function() {
    if (!inAnyPicker) return;
    setPhotosReady(false);
    if (!shownRef.current) return;   // first open: onShow lets them in
    var t = setTimeout(function() { setPhotosReady(true); }, 250);
    return function() { clearTimeout(t); };
  }, [pickerSlot, psalmRow]);

  // A new list (another reading, or the other tab) starts from stubs again.
  useEffect(function() {
    clearTimeout(photoTimerRef.current);
    setPhotoBudget(0);
  }, [pickerSlot, psalmRow, tab, visible]);

  useEffect(function() {
    if (photosReady) setPhotoBudget(function(b) { return Math.max(b, 1); });
  }, [photosReady]);

  var handlePhotoShown = useCallback(function(index) {
    clearTimeout(photoTimerRef.current);
    photoTimerRef.current = setTimeout(function() {
      setPhotoBudget(function(b) { return Math.max(b, index + 2); });
    }, 120);
  }, []);

  // Fallback for a row that never draws (scrolled out of the render window,
  // or a load that fails), so the rest of the list isn't stuck on stubs.
  useEffect(function() {
    if (!photosReady || !inAnyPicker || photoBudget < 1) return;
    if (photoBudget >= pickerSource.length) return;
    var at = photoBudget;
    var t = setTimeout(function() {
      setPhotoBudget(function(b) { return b === at ? b + 1 : b; });
    }, 800);
    return function() { clearTimeout(t); };
  }, [photosReady, inAnyPicker, photoBudget, pickerSource.length]);

  useEffect(function() {
    return function() { clearTimeout(photoTimerRef.current); };
  }, []);

  useEffect(function() {
    if (inAnyPicker) return;
    if (!restoreScrollRef.current) return;
    restoreScrollRef.current = false;
    requestAnimationFrame(function() {
      if (bodyScrollRef.current && bodyScrollYRef.current > 0) {
        bodyScrollRef.current.scrollTo({ y: bodyScrollYRef.current, animated: false });
      }
    });
  }, [inAnyPicker]);

  var togglePsalm = function(item) {
    var k = readerKey(item);
    setPsalmSelected(function(prev) {
      var next = new Set(prev);
      if (next.has(k)) {
        next.delete(k);
        setPsalmSelectedMap(function(m) { var n = Object.assign({}, m); delete n[k]; return n; });
      } else {
        if (next.size >= MAX_PSALM_READERS) return prev;
        next.add(k);
        setPsalmSelectedMap(function(m) { return Object.assign({}, m, { [k]: item }); });
      }
      return next;
    });
  };

  // These three must stay ABOVE the `!visible` guard below. They used to sit
  // further down, which meant this component rendered 17 hooks while closed and
  // 20 once an hour was opened - React throws "Rendered more hooks than during
  // the previous render." the moment that count changes, and <HourModal> is
  // mounted unconditionally with visible={!!hourOpen}, so opening any hour hit
  // it. togglePsalm only closes over stable setters, so it moves up with them.
  var handlePickerToggle = useCallback(function(item, on) {
    // The banner for the person picked needs the room the keyboard takes.
    Keyboard.dismiss();
    setSel(on ? null : item);
  }, []);

  var renderPickerRow = useCallback(function(ri) {
    var item = ri.item;
    var on = sel != null && readerKey(sel) === readerKey(item);
    return <PickerRow item={item} on={on} onToggle={handlePickerToggle} showPhoto={ri.index < photoBudget}
      tally={readerTallyFor(readerTally, item)} showRole={tab === "all"} fontScale={fs} index={ri.index} onPhotoShown={handlePhotoShown} />;
  }, [sel, handlePickerToggle, photoBudget, handlePhotoShown, readerTally, tab, fs]);

  var renderPsalmRow = useCallback(function(ri) {
    var item = ri.item;
    var k = readerKey(item);
    var on = psalmSelected.has(k);
    return (
      <PsalmPickerRow
        item={item}
        on={on}
        atMax={psalmSelected.size >= MAX_PSALM_READERS && !on}
        onToggle={togglePsalm}
        tally={readerTallyFor(readerTally, item)}
        showRole={tab === "all"}
        fontScale={fs}
        showPhoto={ri.index < photoBudget}
        index={ri.index}
        onPhotoShown={handlePhotoShown}
      />
    );
  }, [psalmSelected, togglePsalm, photoBudget, handlePhotoShown, readerTally, tab, fs]);

  if (!visible || !hour) return null;

  var rows              = expandReadings(hour, hourAssignments);
  if (!hour.readings) {
    console.warn("HourModal: hour.readings is not defined for hour", hour.id, "hour object keys:", Object.keys(hour));
  }
  var counts            = countSlots(hour, hourAssignments);
  var total             = counts.total;
  var filled            = counts.filled;
  var complete          = total > 0 && filled === total;
  var pctVal            = total > 0 ? Math.round(filled / total * 100) : 0;
  var sheetMax          = screenH * (sheet.wide ? 0.86 : 0.92);

  var gospelGridRows = rows
    .filter(function(r) {
      return (r.rKey === "gospel" || r.rKey === "gospels") && r.location;
    })
    .sort(function(a, b) {
      var ai = a.index != null && !isNaN(a.index) ? a.index : 9999;
      var bi = b.index != null && !isNaN(b.index) ? b.index : 9999;
      return ai - bi;
    });
  var hasGospelGrid = gospelGridRows.length > 0;
  var firstGospelGridSlotKey = hasGospelGrid ? gospelGridRows[0].slotKey : null;

  // single-reader picker ───
  var openPicker = function(row) {
    setSel(hourAssignments[row.slotKey] || null);
    setTab("deacons"); setQ(""); setManual(""); setManualOpen(false);
    setPickerSlot(row.slotKey); setPickerRow_(row);
  };
  var closePicker  = function() {
    if (directRow != null) { onClose(); return; }
    restoreScrollRef.current = true; setPickerSlot(null); setPickerRow_(null);
  };
  var commitPicker = function() { onSaveReading(hour.id, pickerSlot, sel != null ? sel : null); closePicker(); };

  var currentReader = pickerSlot ? (hourAssignments[pickerSlot] || null) : null;
  var selIsCurrent  = sel != null && currentReader != null && readerKey(sel) === readerKey(currentReader);
  var removeReader  = function() {
    Alert.alert("Remove " + currentReader.name + "?", "This reading will have no reader.", [
      { text: "Cancel", style: "cancel" },
      { text: "Remove", style: "destructive", onPress: function() {
        onSaveReading(hour.id, pickerSlot, null);
        closePicker();
      } },
    ]);
  };

  // psalm (multi) picker ───
  var openPsalmPicker = function(row) {
    var currentReaders = hourAssignments[psalmReadersKey(row)] || [];
    var map = {};
    var keys = new Set();
    currentReaders.forEach(function(r) {
      var k = readerKey(r);
      keys.add(k);
      map[k] = r;
    });
    setPsalmSelected(keys);
    setPsalmSelectedMap(map);
    setTab("deacons"); setQ(""); setManual(""); setManualOpen(false);
    setPsalmRow(row);
  };
  var closePsalmPicker = function() {
    if (directRow != null) { onClose(); return; }
    restoreScrollRef.current = true; setPsalmRow(null);
  };
  var addPsalmManual = function() {
    var name = manual.trim();
    if (!name || psalmSelected.size >= MAX_PSALM_READERS) return;
    var item = { uid: "m_" + Date.now(), name: name, isManual: true };
    var k = readerKey(item);
    setPsalmSelected(function(prev) { return new Set(Array.from(prev).concat([k])); });
    setPsalmSelectedMap(function(m) { return Object.assign({}, m, { [k]: item }); });
    setManual("");
    setManualOpen(false);
  };
  var commitPsalm = function() {
    var readers = Object.values(psalmSelectedMap).map(function(r) {
      return { uid: r.uid || null, name: r.name };
    });
    onSavePsalmReaders(hour.id, psalmReadersKey(psalmRow), readers);
    closePsalmPicker();
  };

  var isCopticPicker = pickerRow_ != null && pickerRow_.isCoptic === true;

  var pickerLabel = "";
  if (pickerRow_ != null) {
    pickerLabel = readingRowText(pickerRow_, hourAssignments).title
      + (pickerRow_.rKey === "homily" ? " (" + (pickerRow_.author || pickerRow_.refText) + ")" : "");
  }

  var psalmLabel = psalmRow != null ? readingRowText(psalmRow, hourAssignments).title : "";
  var psalmSelectedList = Object.values(psalmSelectedMap);

  // The Coptic switch takes a row above the list on prophecies that have one.
  var pickerHasCoptic      = pickerRow_ != null && pickerRow_.rKey === "prophecies" && pickerRow_.hasCopticOption;

  return (
    <Modal visible={visible} animationType={sheet.animationType} transparent onRequestClose={onClose} statusBarTranslucent
      onShow={function() { shownRef.current = true; setPhotosReady(true); }}>
      <View style={[hm.backdrop, sheet.center]}>
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={inPicker ? closePicker : inPsalmPicker ? closePsalmPicker : onClose}
        />
        <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : "height"}
          // With the keyboard up the sheet fills all the space above it, so keep
          // that space clear of the clock and the Dynamic Island.
          style={[hm.kav, sheet.center, !sheet.wide && { paddingTop: insets.top }]} pointerEvents="box-none">
          <GlassSurface sheet tint={SHEET_TINT} style={[hm.sheet, sheet.card, { maxHeight: sheetMax }]}>
            {!sheet.wide && <View style={hm.handle} />}

            {/* ── MAIN HOUR VIEW ─────────────────────────────────────────── */}
            {!inAnyPicker && directRow == null && (
              <>
                <View style={hm.hdr}>
                  <View style={{ flex: 1 }}>
                    <Text style={[hm.title, tx(20, fs)]}>{hour.label}</Text>
                    <Text style={[hm.sub, complete && { color: GREEN }, tx(13, fs)]}>
                      {complete ? "All readings assigned" : (filled + " of " + total + " assigned")}
                    </Text>
                  </View>
                  <TouchableOpacity style={hm.xBtn} onPress={onClose} activeOpacity={0.7}>
                    <Icon name="close" size={17} color={T2} />
                  </TouchableOpacity>
                </View>
                <View style={hm.trackWrap}>
                  <View style={[hm.trackFill, { width: pctVal + "%" }, complete && { backgroundColor: GREEN }]} />
                </View>
                <ScrollView
                  ref={bodyScrollRef}
                  style={{ maxHeight: Math.max(220, sheetMax - 165) }}
                  contentContainerStyle={hm.body}
                  showsVerticalScrollIndicator
                  nestedScrollEnabled
                  scrollEventThrottle={16}
                  onScroll={function(e) { bodyScrollYRef.current = e != null && e.nativeEvent ? e.nativeEvent.contentOffset.y : 0; }}
                  keyboardShouldPersistTaps="handled">
                  {rows.map(function(row, i) {
                    var assignable  = isAssignableSlot(row.rKey);
                    var isPsalm     = isPsalmSlot(row.rKey);
                    var isGospelLoc = (row.rKey === "gospel" || row.rKey === "gospels") && row.location;
                    var isFirstGospelGrid = firstGospelGridSlotKey != null && row.slotKey === firstGospelGridSlotKey;
                    var isCopticRow = row.isCoptic === true;
                    var assignee    = !isPsalm ? (hourAssignments[row.slotKey] || null) : null;
                    var text        = readingRowText(row, hourAssignments);
                    var readers     = isPsalm ? (hourAssignments[psalmReadersKey(row)] || []) : [];

                    if (isGospelLoc && !isFirstGospelGrid) return null;

                    // The whole block opens its picker, not just the button. The
                    // Gospel grid has a picker per station, so it keeps its cells.
                    var openRow = isFirstGospelGrid ? null
                      : isPsalm ? function() { openPsalmPicker(row); }
                      : assignable ? function() { openPicker(row); }
                      : null;

                    return (
                      <Pressable key={row.slotKey} onPress={openRow} disabled={openRow == null}
                        style={function(state) {
                          return [hm.readingBlock,
                            i === rows.length - 1 && { borderBottomWidth: 0 },
                            state.pressed && hm.readingBlockPressed];
                        }}>
                        <View style={hm.readingTop}>
                          <View style={{ flex: 1 }}>
                            <Text style={[hm.readingLabel, { color: readingColor(row, isDark) }, tx(16, fs)]}>
                              {isFirstGospelGrid ? "Gospels" : text.title}
                              {isCopticRow && <Text style={hm.readingLang}> (Coptic)</Text>}
                            </Text>
                            {isFirstGospelGrid
                              ? <Text style={[hm.readingRef, tx(14, fs)]}>12 stations</Text>
                              : !!text.subtitle && <Text style={[hm.readingRef, tx(14, fs)]}>{text.subtitle}</Text>
                            }
                          </View>
                          <LanguagePill fontScale={fs} row={row} hourAssignments={hourAssignments}
                            onSave={function(slotKey, lang) { onSaveLanguage(hour.id, slotKey, lang); }} />
                        </View>

                        {isFirstGospelGrid && (
                          <GospelGrid rows={gospelGridRows} hourAssignments={hourAssignments}
                            onOpenPicker={openPicker} fontScale={fs} />
                        )}
                        {!isFirstGospelGrid && isPsalm && (
                          <PsalmReadersRow readers={readers}
                            fontScale={fs}
                            onOpen={function() { openPsalmPicker(row); }} />
                        )}
                        {!isFirstGospelGrid && !isPsalm && assignable && (
                          <TouchableOpacity onPress={function() { openPicker(row); }} activeOpacity={0.7}
                            style={hm.assignBtn}>
                            <PaschaReaders readers={assignee ? [assignee] : []} empty="Assign reader" fontScale={fs}
                              textStyle={[hm.assignTxt, tx(15, fs)]} emptyStyle={hm.assignTxtNone} />
                          </TouchableOpacity>
                        )}
                        {row.rKey === "prophecies" && row.hasCopticOption && (
                          <ProphecyCopticToggle
                            vernacularSlotKey={row.slotKey}
                            hourAssignments={hourAssignments}
                            fontScale={fs}
                            onSave={function(key, value) { onSaveCopticToggle(hour.id, key, value); }}
                          />
                        )}
                      </Pressable>
                    );
                  })}
                </ScrollView>
              </>
            )}

            {/* ── SINGLE-READER PICKER VIEW ──────────────────────────────── */}
            {inPicker && pickerRow_ != null && (
              <>
                <View style={hm.pickerHdr}>
                  <TouchableOpacity style={hm.backBtn} onPress={closePicker} activeOpacity={0.7}>
                    <Icon name={directRow != null ? "close" : "arrow-left"} size={19} color={T1} />
                  </TouchableOpacity>
                  <View style={{ flex: 1 }}>
                    <Text style={[hm.pickerType, { color: readingColor(pickerRow_, isDark) }, tx(18, fs)]}>
                      {pickerLabel}{isCopticPicker ? " (Coptic)" : ""}
                    </Text>
                    {!!pickerRow_.refText && pickerRow_.rKey !== "homily" && pickerRow_.rKey !== "exposition" && (
                      <Text style={[hm.pickerRef, tx(14, fs)]}>{pickerRow_.refText}</Text>
                    )}
                    {!!pickerRow_.location && (
                      <Text style={[hm.pickerRef, tx(14, fs)]}>{pickerRow_.location}</Text>
                    )}
                  </View>
                </View>
                {pickerHasCoptic && (
                  <View style={hm.pickerCoptic}>
                    <ProphecyCopticToggle
                      vernacularSlotKey={pickerRow_.slotKey}
                      hourAssignments={hourAssignments}
                      fontScale={fs}
                      onSave={function(key, value) { onSaveCopticToggle(hour.id, key, value); }}
                    />
                  </View>
                )}
                {!manualOpen && (
                <>
                <View style={hm.seg}>
                  <View style={[hm.segSlider, tab === "all" && { left: "50%" }]} />
                  {[["deacons", "Deacons"], ["all", "All Members"]].map(function(pair) {
                    var k = pair[0]; var l = pair[1];
                    return (
                      <TouchableOpacity key={k} onPress={function() { setTab(k); setQ(""); }}
                        style={hm.segBtn} activeOpacity={0.8}>
                        <Text style={[hm.segTxt, tab === k && hm.segTxtOn, tx(14, fs)]}>{l}</Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
                <View style={hm.searchRow}>
                  <Icon name="magnify" size={16} color={T3} />
                  <TextInput style={[hm.searchIn, { fontSize: sf(16, fs) }]} placeholder="Search by name" placeholderTextColor={THEME.isDark ? THEME.placeholder : T3} keyboardAppearance={THEME.keyboardAppearance}
                    value={q} onChangeText={setQ} returnKeyType="search" />
                  {q.length > 0 && (
                    <TouchableOpacity onPress={function() { setQ(""); }}
                      hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
                      <Icon name="close-circle" size={15} color={T3} />
                    </TouchableOpacity>
                  )}
                </View>
                {loadingUsers
                  ? <View style={hm.center}><ActivityIndicator color={BLUE} /></View>
                  : <FlatList
                      {...LIST_PERF}
                      data={pickerSource}
                      keyExtractor={pickerKeyExtractor}
                      style={hm.pickerList}
                      keyboardShouldPersistTaps="handled"
                      showsVerticalScrollIndicator
                      ListEmptyComponent={PickerEmpty}
                      renderItem={renderPickerRow}
                    />
                }
                </>
                )}
                {manualOpen ? (
                  <View style={hm.manualBox}>
                    <TextInput style={[hm.manualIn, { fontSize: sf(16, fs) }]} placeholder="Full name" placeholderTextColor={THEME.isDark ? THEME.placeholder : T3} keyboardAppearance={THEME.keyboardAppearance}
                      value={manual} onChangeText={setManual} autoFocus returnKeyType="done"
                      onSubmitEditing={function() {
                        var n = manual.trim();
                        if (n) {
                          setSel({ uid: "m_" + Date.now(), name: n, isManual: true });
                          setManual(""); setManualOpen(false);
                        }
                      }} />
                    {readerTallyFor(readerTally, { name: manual }) != null && (
                      <View style={hm.manualTally}>
                        <Text style={[hm.tallyNone, tx(14, fs)]}>{manual.trim() + " already has"}</Text>
                        <ReaderTally tally={readerTallyFor(readerTally, { name: manual })} fontScale={fs} />
                      </View>
                    )}
                    <View style={hm.manualBtns}>
                      <TouchableOpacity style={hm.mCancel}
                        onPress={function() { setManualOpen(false); setManual(""); }}>
                        <Text style={[hm.mCancelTxt, tx(15, fs)]}>Cancel</Text>
                      </TouchableOpacity>
                      <TouchableOpacity style={hm.mAdd} onPress={function() {
                        var n = manual.trim();
                        if (n) {
                          setSel({ uid: "m_" + Date.now(), name: n, isManual: true });
                          setManual(""); setManualOpen(false);
                        }
                      }}>
                        <Text style={[hm.mAddTxt, tx(15, fs)]}>Add</Text>
                      </TouchableOpacity>
                    </View>
                  </View>
                ) : (
                  <TouchableOpacity style={hm.addManual}
                    onPress={function() { setManualOpen(true); }} activeOpacity={0.7}>
                    <Text style={[hm.addManualTxt, tx(15, fs)]}>Type a name instead</Text>
                  </TouchableOpacity>
                )}
                {!manualOpen && sel != null && !selIsCurrent && (
                  <View style={hm.pickerFooter}>
                    <TouchableOpacity style={hm.saveBtn} onPress={commitPicker} activeOpacity={0.8}>
                      <Text style={[hm.saveBtnTxt, tx(16, fs)]}>{"Assign " + sel.name}</Text>
                    </TouchableOpacity>
                  </View>
                )}
                {!manualOpen && currentReader != null && (sel == null || selIsCurrent) && (
                  <View style={hm.pickerFooter}>
                    <TouchableOpacity style={hm.removeBtn} onPress={removeReader} activeOpacity={0.7}>
                      <Text style={[hm.removeBtnTxt, tx(16, fs)]}>{"Remove " + currentReader.name}</Text>
                    </TouchableOpacity>
                  </View>
                )}
              </>
            )}

            {/* ── PSALM (MULTI) PICKER VIEW ──────────────────────────────── */}
            {inPsalmPicker && psalmRow != null && (
              <>
                <View style={hm.pickerHdr}>
                  <TouchableOpacity style={hm.backBtn} onPress={closePsalmPicker} activeOpacity={0.7}>
                    <Icon name={directRow != null ? "close" : "arrow-left"} size={19} color={T1} />
                  </TouchableOpacity>
                  <View style={{ flex: 1 }}>
                    <Text style={[hm.pickerType, { color: readingColor(psalmRow, isDark) }, tx(18, fs)]}>{psalmLabel}</Text>
                    {!!psalmRow.refText && (
                      <Text style={[hm.pickerRef, tx(14, fs)]}>{psalmRow.refText}</Text>
                    )}
                  </View>
                  <View style={pmS.counter}>
                    <Text style={[pmS.counterTxt, tx(14, fs)]}>{psalmSelected.size + " of " + MAX_PSALM_READERS}</Text>
                  </View>
                </View>
                {psalmSelectedList.length > 0 && (
                  <ScrollView horizontal showsHorizontalScrollIndicator={false}
                    style={pmS.chipScroll} contentContainerStyle={pmS.chipRow}>
                    {psalmSelectedList.map(function(r) {
                      var k = readerKey(r);
                      return (
                        <TouchableOpacity key={k} style={pmS.chip}
                          onPress={function() { togglePsalm(r); }} activeOpacity={0.7}>
                          <Avatar uid={r.uid} user={r} size={20} showBorder={false} style={AVATAR_BG} />
                          <Text style={[pmS.chipName, tx(14, fs)]} numberOfLines={1}>{r.name}</Text>
                          <Icon name="close-circle" size={14} color={T2} />
                        </TouchableOpacity>
                      );
                    })}
                  </ScrollView>
                )}
                {!manualOpen && (
                <>
                <View style={hm.seg}>
                  <View style={[hm.segSlider, tab === "all" && { left: "50%" }]} />
                  {[["deacons", "Deacons"], ["all", "All Members"]].map(function(pair) {
                    var k = pair[0]; var l = pair[1];
                    return (
                      <TouchableOpacity key={k} onPress={function() { setTab(k); setQ(""); }}
                        style={hm.segBtn} activeOpacity={0.8}>
                        <Text style={[hm.segTxt, tab === k && hm.segTxtOn, tx(14, fs)]}>{l}</Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
                <View style={hm.searchRow}>
                  <Icon name="magnify" size={16} color={T3} />
                  <TextInput style={[hm.searchIn, { fontSize: sf(16, fs) }]} placeholder="Search by name" placeholderTextColor={THEME.isDark ? THEME.placeholder : T3} keyboardAppearance={THEME.keyboardAppearance}
                    value={q} onChangeText={setQ} returnKeyType="search" />
                  {q.length > 0 && (
                    <TouchableOpacity onPress={function() { setQ(""); }}
                      hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
                      <Icon name="close-circle" size={15} color={T3} />
                    </TouchableOpacity>
                  )}
                </View>
                {loadingUsers
                  ? <View style={hm.center}><ActivityIndicator color={BLUE} /></View>
                  : <FlatList
                      {...LIST_PERF}
                      data={pickerSource}
                      keyExtractor={pickerKeyExtractor}
                      style={hm.pickerList}
                      keyboardShouldPersistTaps="handled"
                      showsVerticalScrollIndicator
                      ListEmptyComponent={PickerEmpty}
                      renderItem={renderPsalmRow}
                    />
                }
                </>
                )}
                {manualOpen ? (
                  <View style={hm.manualBox}>
                    <TextInput style={[hm.manualIn, { fontSize: sf(16, fs) }]} placeholder="Full name" placeholderTextColor={THEME.isDark ? THEME.placeholder : T3} keyboardAppearance={THEME.keyboardAppearance}
                      value={manual} onChangeText={setManual} autoFocus returnKeyType="done"
                      onSubmitEditing={addPsalmManual} />
                    {readerTallyFor(readerTally, { name: manual }) != null && (
                      <View style={hm.manualTally}>
                        <Text style={[hm.tallyNone, tx(14, fs)]}>{manual.trim() + " already has"}</Text>
                        <ReaderTally tally={readerTallyFor(readerTally, { name: manual })} fontScale={fs} />
                      </View>
                    )}
                    <View style={hm.manualBtns}>
                      <TouchableOpacity style={hm.mCancel}
                        onPress={function() { setManualOpen(false); setManual(""); }}>
                        <Text style={[hm.mCancelTxt, tx(15, fs)]}>Cancel</Text>
                      </TouchableOpacity>
                      <TouchableOpacity style={hm.mAdd} onPress={addPsalmManual}>
                        <Text style={[hm.mAddTxt, tx(15, fs)]}>Add</Text>
                      </TouchableOpacity>
                    </View>
                  </View>
                ) : psalmSelected.size < MAX_PSALM_READERS && (
                  <TouchableOpacity style={hm.addManual}
                    onPress={function() { setManualOpen(true); }} activeOpacity={0.7}>
                    <Text style={[hm.addManualTxt, tx(15, fs)]}>Type a name instead</Text>
                  </TouchableOpacity>
                )}
                {(psalmSelected.size > 0 || (hourAssignments[psalmReadersKey(psalmRow)] || []).length > 0) && (
                <View style={hm.pickerFooter}>
                  <TouchableOpacity
                    style={psalmSelected.size === 0 ? hm.removeBtn : hm.saveBtn}
                    onPress={commitPsalm} activeOpacity={0.8}>
                    <Text style={[psalmSelected.size === 0 ? hm.removeBtnTxt : hm.saveBtnTxt, tx(16, fs)]}>
                      {psalmSelected.size === 0
                        ? "Remove all readers"
                        : ("Save " + psalmSelected.size + (psalmSelected.size > 1 ? " readers" : " reader"))}
                    </Text>
                  </TouchableOpacity>
                </View>
                )}
              </>
            )}

          </GlassSurface>
        </KeyboardAvoidingView>
      </View>
    </Modal>
  );
};

var useHmStyles = makeStyles(function(t) {
  var { BG, CARD, CARD2, CARD3, SEP, BLUE, BLUEDIM, GREEN, RED, ORANGE, T1, T2, T3, ON, COPTIC_COLOR, COPTIC_BG, COPTIC_BORDER, COPTIC_TRACK, BLUEDIM_SOLID, REDDIM_SOLID } = paschaTokens(t);
  return {
  backdrop:           { flex: 1, backgroundColor: t.isDark ? "rgba(0,0,0,0.65)" : t.overlay, justifyContent: "flex-end" },
  kav:                { flex: 1, width: "100%", justifyContent: "flex-end" },
  sheet:              { backgroundColor: CARD, borderTopLeftRadius: 26, borderTopRightRadius: 26,
                        paddingBottom: Platform.OS === "ios" ? 34 : 20, flexShrink: 1 },
  handle:             { width: 38, height: 4, borderRadius: 2, backgroundColor: SEP,
                        alignSelf: "center", marginTop: 12 },
  hdr:                { flexDirection: "row", alignItems: "flex-start", gap: 12,
                        paddingHorizontal: 20, paddingTop: 16, paddingBottom: 12 },
  title:              { fontSize: 20, fontWeight: "800", color: T1, letterSpacing: -0.3 },
  sub:                { fontSize: 13, color: T2, marginTop: 2 },
  xBtn:               { width: 32, height: 32, borderRadius: 16, backgroundColor: CARD2,
                        justifyContent: "center", alignItems: "center" },
  trackWrap:          { height: 2, backgroundColor: SEP, marginHorizontal: 20, borderRadius: 2, marginBottom: 6 },
  trackFill:          { height: 2, backgroundColor: BLUE, borderRadius: 2 },
  body:               { paddingHorizontal: 20, paddingBottom: 16 },
  readingBlock:       { paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: SEP },
  // Bleeds past the body's 20pt inset so the highlight spans the sheet.
  readingBlockPressed: { backgroundColor: t.isDark ? "rgba(255,255,255,0.05)" : t.fill, marginHorizontal: -20, paddingHorizontal: 20 },
  readingTop:         { flexDirection: "row", gap: 12, marginBottom: 8, alignItems: "flex-start" },
  readingLabel:       { fontWeight: "600", color: T1 },
  readingLang:        { fontWeight: "400", color: T2 },
  readingRef:         { color: T2 },
  assignBtn:          { minHeight: 44, justifyContent: "center", backgroundColor: CARD2,
                        borderRadius: 10, paddingHorizontal: 14, paddingVertical: 8 },
  assignTxt:          { color: T1 },
  assignTxtNone:      { color: BLUE },
  pickerHdr:          { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 20,
                        paddingTop: 16, paddingBottom: 14, borderBottomWidth: 1, borderBottomColor: SEP },
  backBtn:            { width: 36, height: 36, borderRadius: 18, backgroundColor: CARD2,
                        justifyContent: "center", alignItems: "center" },
  pickerType:         { fontWeight: "700", color: T1 },
  pickerRef:          { color: T2, marginTop: 2 },
  pickerCoptic:       { marginHorizontal: 20, marginTop: 6 },
  seg:                { flexDirection: "row", marginHorizontal: 20, marginTop: 14, backgroundColor: CARD2,
                        borderRadius: 12, padding: 3, position: "relative" },
  segSlider:          { position: "absolute", top: 3, bottom: 3, left: 3, width: "50%",
                        backgroundColor: CARD3, borderRadius: 10 },
  segBtn:             { flex: 1, paddingVertical: 9, alignItems: "center", zIndex: 1 },
  segTxt:             { fontSize: 13, fontWeight: "600", color: T2 },
  segTxtOn:           { color: T1 },
  searchRow:          { flexDirection: "row", alignItems: "center", backgroundColor: CARD2,
                        borderRadius: 11, paddingHorizontal: 12, marginHorizontal: 20,
                        marginTop: 10, marginBottom: 6 },
  searchIn:           { flex: 1, color: T1, fontSize: 14, paddingVertical: 11, marginLeft: 8 },
  center:             { height: 100, justifyContent: "center", alignItems: "center" },
  empty:              { textAlign: "center", color: T3, fontSize: 14, paddingVertical: 24 },
  pRow:               { flexDirection: "row", alignItems: "center", paddingVertical: 10,
                        borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: SEP },
  pRowOn:             { backgroundColor: BLUEDIM },
  pRowName:           { color: T1, fontWeight: "600" },
  pRowRole:           { color: T2, fontWeight: "400" },
  // Hoisted out of the JSX, where they were fresh object literals every render.
  pRowBody:           { flex: 1, marginLeft: 12 },
  pAvatarStub:        { width: 38, height: 38, borderRadius: 19, justifyContent: "center", alignItems: "center" },
  pRowAtMax:          { opacity: 0.4 },
  pickerList:         { paddingHorizontal: 20 },
  tally:              { color: T1, marginTop: 1 },
  tallyNone:          { color: T2, marginTop: 1 },
  radio:              { width: 22, height: 22, borderRadius: 11, borderWidth: 2, borderColor: T3,
                        justifyContent: "center", alignItems: "center" },
  radioOn:            { borderColor: BLUE },
  radioDot:           { width: 10, height: 10, borderRadius: 5, backgroundColor: BLUE },
  addManual:          { marginHorizontal: 20, paddingVertical: 14 },
  addManualTxt:       { color: BLUE },
  manualBox:          { marginHorizontal: 20, marginTop: 6, marginBottom: 8 },
  manualIn:           { backgroundColor: CARD2, borderRadius: 11, paddingHorizontal: 14,
                        paddingVertical: 12, color: T1, fontSize: 14, marginBottom: 8 },
  manualTally:        { marginBottom: 10 },
  manualBtns:         { flexDirection: "row", gap: 8 },
  mCancel:            { flex: 1, paddingVertical: 12, borderRadius: 11, backgroundColor: CARD2, alignItems: "center" },
  mCancelTxt:         { fontSize: 14, fontWeight: "600", color: T2 },
  mAdd:               { flex: 1, paddingVertical: 12, borderRadius: 11, backgroundColor: BLUE, alignItems: "center" },
  mAddTxt:            { fontSize: 14, fontWeight: "700", color: ON },
  pickerFooter:       { paddingHorizontal: 20, paddingTop: 10, borderTopWidth: 1, borderTopColor: SEP },
  saveBtn:            { backgroundColor: BLUE, paddingVertical: 15, borderRadius: 14, alignItems: "center" },
  removeBtn:          { paddingVertical: 14, alignItems: "center" },
  removeBtnTxt:       { fontWeight: "600", color: RED },
  saveBtnTxt:         { fontSize: 15, fontWeight: "700", color: ON },
};
});

var usePmSStyles = makeStyles(function(t) {
  var { BG, CARD, CARD2, CARD3, SEP, BLUE, BLUEDIM, GREEN, RED, ORANGE, T1, T2, T3, ON, COPTIC_COLOR, COPTIC_BG, COPTIC_BORDER, COPTIC_TRACK } = paschaTokens(t);
  return {
  counter:    { paddingHorizontal: 4 },
  counterTxt: { color: T2 },
  chipScroll: { flexGrow: 0, flexShrink: 0, marginHorizontal: 20, marginTop: 10 },
  chipRow:    { flexDirection: "row", gap: 6, alignItems: "center" },
  chip:       { flexDirection: "row", alignItems: "center", gap: 6, backgroundColor: CARD2,
                borderRadius: 10, paddingVertical: 8, paddingHorizontal: 10 },
  chipName:   { color: T1 },
  checkbox:   { width: 22, height: 22, borderRadius: 6, borderWidth: 2, borderColor: T3,
                justifyContent: "center", alignItems: "center" },
  checkboxOn: { backgroundColor: BLUE, borderColor: BLUE },
};
});

// ── Day tab bar ───────────────────────────────────────────────────────────────
var DayTabBar = function(props) {
  var dt = useDtStyles();
  var allDays = props.allDays;
  var selectedId = props.selectedId;
  var easterDate = props.easterDate;
  var onSelect = props.onSelect;
  var fs = props.fontScale != null ? props.fontScale : 1;
  var gutter = props.gutter != null ? props.gutter : 12;
  var { barProps, tabLayout } = useCenteredTab(selectedId);

  var labelType = tx(14, fs);
  var dateType  = tx(12, fs);

  return (
    <ScrollView {...barProps} horizontal showsHorizontalScrollIndicator={false}
      contentContainerStyle={[dt.content, { paddingHorizontal: gutter }]} style={dt.bar}>
      {allDays.map(function(day) {
        var active   = day.id === selectedId;
        var dateStr  = easterDate
          ? new Date(new Date(easterDate).setDate(new Date(easterDate).getDate() + day.easterOffset))
              .toLocaleDateString("en-US", { month: "short", day: "numeric" })
          : null;
        return (
          <TouchableOpacity key={day.id}
            onPress={function() { onSelect(day.id); }}
            onLayout={tabLayout(day.id)}
            style={[dt.tab, { minWidth: Math.round(66 * fs) }, active && dt.tabActive]} activeOpacity={0.75}>
            {/*
              One line, shrinking to fit: the tab used to be a fixed 58pt box
              around a two-line label, so on Large the date fell out the bottom.
              Now the tab sizes to its content and every tab is the same height.
            */}
            <Text style={[dt.label, active && dt.labelActive, labelType]}
              numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75}>
              {day.shortLabel}
            </Text>
            {dateStr && <Text style={[dt.date, active && dt.dateActive, dateType]} numberOfLines={1}>{dateStr}</Text>}
          </TouchableOpacity>
        );
      })}
    </ScrollView>
  );
};
var useDtStyles = makeStyles(function(t) {
  var { BG, CARD, CARD2, CARD3, SEP, BLUE, BLUEDIM, GREEN, RED, ORANGE, T1, T2, T3, ON, COPTIC_COLOR, COPTIC_BG, COPTIC_BORDER, COPTIC_TRACK } = paschaTokens(t);
  return {
  // A horizontal ScrollView flexes on the column axis by default: it would
  // either grow to share height with the hour list below or give height up to
  // it and squash the tabs. Neither — it is exactly as tall as its tabs.
  bar:        { backgroundColor: BG, flexGrow: 0, flexShrink: 0 },
  // flexGrow 1 on the content and the tabs lets the strip fill the width when
  // every day fits (iPad landscape); when it does not, it scrolls as before.
  content:     { paddingVertical: 8, gap: 6, flexDirection: "row", flexGrow: 1 },
  tab:         { flexGrow: 1, paddingHorizontal: 10, paddingVertical: 7, borderRadius: 10,
                 backgroundColor: CARD, alignItems: "center", justifyContent: "center",
                 borderWidth: 1, borderColor: "transparent" },
  tabActive:   { backgroundColor: BLUEDIM, borderColor: "rgba(10,132,255,0.35)" },
  label:       { fontWeight: "600", color: T2, textAlign: "center" },
  labelActive: { color: BLUE },
  date:        { color: T2 },
  dateActive:  { color: BLUE },
};
});

// ── Hour tile ─────────────────────────────────────────────────────────────────
/**
 * Picker rows, memoized.
 *
 * Both pickers used an inline `function(ri){...}` renderItem, so every keystroke in
 * the search field rebuilt every mounted row — and each row mounts an <Avatar>,
 * which carries a useSyncExternalStore subscription plus two effects.
 */
// Profile photos are stored at camera resolution, and expo-image shrinks each
// one on the main thread as it mounts. Ten of those used to hold the sheet
// back for seconds, so rows draw a plain circle first and the photos are let
// in one at a time once the sheet is on screen (see `photoBudget`). Each row
// reports when its photo is actually drawn so the next one can follow.
var PickerAvatar = function(props) {
  var { T3, AVATAR_BG } = usePaschaTokens();
  var hm = useHmStyles();
  if (!props.showPhoto) {
    return (
      <View style={[hm.pAvatarStub, AVATAR_BG]}>
        <Icon name="account" size={20} color={T3} />
      </View>
    );
  }
  var onPhotoShown = props.onPhotoShown, index = props.index;
  return (
    <Avatar uid={props.item.uid} user={props.item} size={38} showBorder={false} style={AVATAR_BG}
      onDisplay={onPhotoShown ? function() { onPhotoShown(index); } : undefined} />
  );
};

// How many readings someone already has, each type in its own color.
var ReaderTally = function(props) {
  var { THEME } = usePaschaTokens();
  var hm = useHmStyles();
  var tally = props.tally;
  var size = tx(14, props.fontScale);
  if (!tally) return <Text style={[hm.tallyNone, size]}>No readings yet</Text>;
  var metas = readingMetaFor(THEME.isDark);
  return (
    <Text style={[hm.tally, size]}>
      {tally.total + (tally.total === 1 ? " reading: " : " readings: ")}
      {tallyTypes(tally).map(function(type, i) {
        return (
          <Text key={type.label}>
            {i > 0 ? ", " : ""}
            <Text style={{ color: metas[type.rKey].color }}>{type.count + " " + type.label}</Text>
          </Text>
        );
      })}
    </Text>
  );
};

// Name and count, shared by both pickers.
var PickerPerson = function(props) {
  var hm = useHmStyles();
  var item = props.item;
  var role = !props.showRole ? null : item.isDeacon ? "deacon" : item.isManual ? "typed in" : null;
  return (
    <View style={hm.pRowBody}>
      <Text style={[hm.pRowName, tx(16, props.fontScale)]}>
        {item.name.trim()}
        {role != null && <Text style={hm.pRowRole}>{" (" + role + ")"}</Text>}
      </Text>
      <ReaderTally tally={props.tally} fontScale={props.fontScale} />
    </View>
  );
};

var PickerRow = React.memo(function(props) {
  var hm = useHmStyles();
  var item = props.item, on = props.on;
  return (
    <TouchableOpacity style={[hm.pRow, on && hm.pRowOn]}
      onPress={function() { props.onToggle(item, on); }} activeOpacity={0.65}>
      <PickerAvatar item={item} showPhoto={props.showPhoto} index={props.index} onPhotoShown={props.onPhotoShown} />
      <PickerPerson item={item} tally={props.tally} showRole={props.showRole} fontScale={props.fontScale} />
      <View style={[hm.radio, on && hm.radioOn]}>
        {on && <View style={hm.radioDot} />}
      </View>
    </TouchableOpacity>
  );
});
PickerRow.displayName = "PickerRow";

var PsalmPickerRow = React.memo(function(props) {
  var { ON } = usePaschaTokens();
  var hm = useHmStyles();
  var pmS = usePmSStyles();
  var item = props.item, on = props.on, atMax = props.atMax;
  return (
    <TouchableOpacity
      style={[hm.pRow, on && hm.pRowOn, atMax && hm.pRowAtMax]}
      onPress={function() { if (!atMax) props.onToggle(item); }}
      activeOpacity={0.65}>
      <PickerAvatar item={item} showPhoto={props.showPhoto} index={props.index} onPhotoShown={props.onPhotoShown} />
      <PickerPerson item={item} tally={props.tally} showRole={props.showRole} fontScale={props.fontScale} />
      <View style={[pmS.checkbox, on && pmS.checkboxOn]}>
        {on && <Icon name="check" size={13} color={ON} />}
      </View>
    </TouchableOpacity>
  );
});
PsalmPickerRow.displayName = "PsalmPickerRow";

var pickerKeyExtractor = readerKey;
var PickerEmpty = function() {
  var hm = useHmStyles(); return <Text style={hm.empty}>No results</Text>; };

var HourTile = React.memo(function(props) {
  var ht = useHtStyles();
  var hour = props.hour;
  var hourAssignments = props.hourAssignments;
  var onOpenHour = props.onOpenHour;
  var onOpenReading = props.onOpenReading;
  var fs = props.fontScale != null ? props.fontScale : 1;
  var rows = expandReadings(hour, hourAssignments)
    .filter(function(r) { return isAssignableSlot(r.rKey) || isPsalmSlot(r.rKey); });
  var counts   = countSlots(hour, hourAssignments);
  var complete = counts.total > 0 && counts.filled === counts.total;
  var refType   = tx(13, fs);

  return (
    <TouchableOpacity onPress={function() { if (onOpenHour) onOpenHour(hour); }} activeOpacity={0.72}
      style={props.style}>
     <GlassSurface style={[ht.tile, ht.tileFill]} interactive>
      <View style={ht.titleRow}>
        <Text style={[ht.name, tx(17, fs)]}>{hour.label}</Text>
        <Text style={[ht.count, complete && ht.countDone, refType]}>
          {complete ? "All assigned" : (counts.filled + " of " + counts.total)}
        </Text>
      </View>
      {rows.map(function(row) {
        var text    = readingRowText(row, hourAssignments);
        var readers = readersOf(row, hourAssignments);
        var names   = readers.map(function(r) { return r.name.trim(); }).join(", ");
        return (
          <Pressable key={row.slotKey}
            onPress={function() { if (onOpenReading) onOpenReading(hour, row); }}
            accessibilityRole="button"
            accessibilityLabel={text.title + (text.langTag ? ", " + text.langTag : "") + ", " + text.subtitle
              + ", " + (names || "no reader yet")}
            style={function(state) { return state.pressed && ht.rowPressed; }}>
            <PaschaReadingRow row={row} hourAssignments={hourAssignments} readers={readers}
              empty="Assign" emptyStyle={ht.assign} fontScale={fs} />
          </Pressable>
        );
      })}
     </GlassSurface>
    </TouchableOpacity>
  );
});

var useHtStyles = makeStyles(function(t) {
  var { CARD, SEP, BLUE, GREEN, T1, T2 } = paschaTokens(t);
  return {
  tileFill:     { flexGrow: 1 },
  tile:         { backgroundColor: CARD, borderRadius: 12, borderWidth: 1, borderColor: SEP,
                  overflow: "hidden", paddingHorizontal: 14, paddingTop: 12, paddingBottom: 4 },
  titleRow:     { flexDirection: "row", alignItems: "baseline", gap: 10, paddingBottom: 8 },
  name:         { fontWeight: "700", color: T1, flex: 1 },
  count:        { color: T2 },
  countDone:    { color: GREEN },
  // Bleeds to the card edges so the press highlight spans the card.
  rowPressed:   { backgroundColor: t.isDark ? "rgba(255,255,255,0.06)" : t.fill, marginHorizontal: -14, paddingHorizontal: 14 },
  // Blue means "tap here" and nothing else on this card.
  assign:       { color: BLUE },
};
});

// ── Settings sheet ────────────────────────────────────────────────────────────
var SettingsSheet = function(props) {
  var fs = props.fontScale != null ? props.fontScale : 1;
  var { BLUE, BLUEDIM, GREEN, RED, T2, T3, THEME, SHEET_TINT } = usePaschaTokens();
  var ss = useSsStyles();
  var visible = props.visible;
  var myReadingsVisible = props.myReadingsVisible;
  var fullScheduleVisible = props.fullScheduleVisible;
  var easterDate = props.easterDate;
  var year = props.year;
  var fontSizeScale = props.fontSizeScale;
  var onSetFontSize = props.onSetFontSize;
  var onToggleMyReadings = props.onToggleMyReadings;
  var onToggleFullSchedule = props.onToggleFullSchedule;
  var onDateSave = props.onDateSave;
  var onArchivePress = props.onArchivePress;
  var onViewArchives = props.onViewArchives;
  var onClose = props.onClose;

  var sheet = useSheetPresentation(560);
  var _pickerDate = useState(new Date()); var pickerDate = _pickerDate[0]; var setPickerDate = _pickerDate[1];
  var _pickerOpen = useState(false); var pickerOpen = _pickerOpen[0]; var setPickerOpen = _pickerOpen[1];

  useEffect(function() {
    if (visible) {
      setPickerOpen(false);
      setPickerDate(easterDate ? new Date(easterDate) : new Date());
    }
  }, [visible, easterDate]);

  var handleChange = function(event, selected) {
    if (Platform.OS === "android") {
      setPickerOpen(false);
      if (event.type !== "dismissed" && selected) onDateSave(selected);
    } else if (selected) {
      setPickerDate(selected);
    }
  };

  var keyDays = [
    { label: "Last Friday of Lent", offset: -9 },
    { label: "Palm Sunday",         offset: -7 },
    { label: "Holy Monday",         offset: -6 },
    { label: "Good Friday Eve",     offset: -2 },
    { label: "Easter Sunday",       offset:  0 },
  ];

  return (
    <Modal visible={visible} animationType={sheet.animationType} transparent onRequestClose={onClose}>
      <View style={[ss.backdrop, sheet.center]}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />
        <GlassSurface sheet tint={SHEET_TINT} style={[ss.sheet, sheet.card, sheet.wide && { maxHeight: sheet.height * 0.86 }]}>
          {!sheet.wide && <View style={ss.handle} />}
          <View style={ss.hdr}>
            <Text style={[ss.hdrTitle, tx(20, fs)]}>Settings</Text>
            <TouchableOpacity style={ss.xBtn} onPress={onClose} activeOpacity={0.7}>
              <Icon name="close" size={17} color={T2} />
            </TouchableOpacity>
          </View>
          <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ padding: 20, gap: 12 }}>

            <View style={ss.card}>
              <View style={ss.row}>
                <View style={[ss.iconBox, { backgroundColor: "rgba(48,209,88,0.12)" }]}>
                  <Icon name="account-outline" size={19} color={GREEN} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={[ss.label, tx(15, fs)]}>My Readings</Text>
                  <Text style={[ss.desc, tx(13, fs)]}>{myReadingsVisible ? "Members can see their assignments" : "Hidden from members"}</Text>
                </View>
                <Switch
                  value={myReadingsVisible}
                  onValueChange={onToggleMyReadings}
                  trackColor={{ true: GREEN }}
                />
              </View>
            </View>

            <View style={ss.card}>
              <View style={ss.row}>
                <View style={[ss.iconBox, { backgroundColor: "rgba(10,132,255,0.12)" }]}>
                  <Icon name="calendar-text-outline" size={19} color={BLUE} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={[ss.label, tx(15, fs)]}>Full Schedule</Text>
                  <Text style={[ss.desc, tx(13, fs)]}>{fullScheduleVisible ? "Everyone can see all assignments" : "Hidden from members"}</Text>
                </View>
                <Switch
                  value={fullScheduleVisible}
                  onValueChange={onToggleFullSchedule}
                  trackColor={{ true: BLUE }}
                />
              </View>
            </View>

            <View style={ss.card}>
              <View style={ss.row}>
                <View style={[ss.iconBox, { backgroundColor: "rgba(167,139,250,0.12)" }]}>
                  <Icon name="format-size" size={19} color={THEME.isDark ? "#a78bfa" : "#7C3AED"} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={[ss.label, tx(15, fs)]}>Font Size</Text>
                  <Text style={[ss.desc, tx(13, fs)]}>{(TEXT_SIZES.find(function(o) { return o.key === fontSizeScale; }) || TEXT_SIZES[1]).label}</Text>
                </View>
              </View>
              <View style={ss.fontSizeRow}>
                <PaschaTextSize value={fontSizeScale} onChange={onSetFontSize} />
              </View>
            </View>

            <View style={ss.card}>
              <View style={ss.row}>
                <View style={[ss.iconBox, { backgroundColor: BLUEDIM }]}>
                  <Icon name="calendar-star" size={19} color={BLUE} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={[ss.label, tx(15, fs)]}>Easter Sunday</Text>
                  <Text style={[ss.desc, tx(13, fs)]}>{easterDate ? calcDate(easterDate, 0) : "Not set \u2014 tap Edit"}</Text>
                </View>
                <Pressable style={ss.editBtn} onPress={function() {
                  if (pickerOpen && Platform.OS === "ios") { onDateSave(pickerDate); setPickerOpen(false); }
                  else setPickerOpen(function(v) { return !v; });
                }}>
                  <Text style={[ss.editTxt, tx(13, fs)]}>{pickerOpen ? "Done" : "Edit"}</Text>
                </Pressable>
              </View>
              {pickerOpen && (
                <DateTimePicker value={pickerDate} mode="date"
                  display={Platform.OS === "ios" ? "spinner" : "default"}
                  onChange={handleChange}
                  minimumDate={new Date(2020, 0, 1)} maximumDate={new Date(2050, 11, 31)}
                  style={{ width: "100%", height: Platform.OS === "ios" ? 150 : 180, marginTop: 8 }}
                  {...(Platform.OS === "ios" ? { textColor: THEME.isDark ? "#E0E0E0" : THEME.text, accentColor: BLUE } : {})} />
              )}
              {easterDate && !pickerOpen && (
                <>
                  <View style={ss.divider} />
                  {keyDays.map(function(kd) {
                    return (
                      <View key={kd.label} style={ss.dateRow}>
                        <Text style={[ss.dateLabel, tx(13, fs)]}>{kd.label}</Text>
                        <Text style={[ss.dateVal, kd.offset === 0 && { color: BLUE, fontWeight: "700" }, tx(13, fs)]}>
                          {calcDate(easterDate, kd.offset)}
                        </Text>
                      </View>
                    );
                  })}
                </>
              )}
            </View>

            <TouchableOpacity style={ss.archivesBtn} onPress={onViewArchives} activeOpacity={0.8}>
              <Icon name="archive-eye-outline" size={18} color={BLUE} />
              <Text style={[ss.archivesBtnTxt, tx(15, fs)]}>View Archived Schedules</Text>
              <Icon name="chevron-right" size={15} color={T3} style={{ marginLeft: "auto" }} />
            </TouchableOpacity>
            <TouchableOpacity style={ss.archiveBtn} onPress={onArchivePress} activeOpacity={0.8}>
              <Icon name="archive-outline" size={18} color={RED} />
              <Text style={[ss.archiveTxt, tx(15, fs)]}>{"Archive " + year + " Schedule"}</Text>
            </TouchableOpacity>
          </ScrollView>
        </GlassSurface>
      </View>
    </Modal>
  );
};
var useSsStyles = makeStyles(function(t) {
  var { BG, CARD, CARD2, CARD3, SEP, BLUE, BLUEDIM, GREEN, RED, ORANGE, T1, T2, T3, ON, COPTIC_COLOR, COPTIC_BG, COPTIC_BORDER, COPTIC_TRACK } = paschaTokens(t);
  return {
  backdrop:             { flex: 1, backgroundColor: t.isDark ? "rgba(0,0,0,0.72)" : t.overlay, justifyContent: "flex-end" },
  sheet:                { backgroundColor: CARD, borderTopLeftRadius: 26, borderTopRightRadius: 26,
                          maxHeight: "90%", paddingBottom: Platform.OS === "ios" ? 34 : 20 },
  handle:               { width: 38, height: 4, borderRadius: 2, backgroundColor: SEP,
                          alignSelf: "center", marginTop: 12 },
  hdr:                  { flexDirection: "row", alignItems: "center", justifyContent: "space-between",
                          paddingHorizontal: 20, paddingVertical: 16, borderBottomWidth: 1, borderBottomColor: SEP },
  hdrTitle:             { fontSize: 20, fontWeight: "700", color: T1 },
  xBtn:                 { width: 32, height: 32, borderRadius: 16, backgroundColor: CARD2,
                          justifyContent: "center", alignItems: "center" },
  card:                 { backgroundColor: CARD2, borderRadius: 14, padding: 16 },
  row:                  { flexDirection: "row", alignItems: "center", gap: 12, paddingRight: 4 },
  iconBox:              { width: 40, height: 40, borderRadius: 11, justifyContent: "center", alignItems: "center" },
  label:                { fontSize: 15, fontWeight: "600", color: T1 },
  desc:                 { fontSize: 13, color: T2, marginTop: 2 },
  fontSizeRow:          { flexDirection: "row", gap: 10, marginTop: 12 },
  editBtn:              { paddingHorizontal: 14, paddingVertical: 7, borderRadius: 9, backgroundColor: CARD },
  editTxt:              { fontSize: 13, fontWeight: "600", color: BLUE },
  divider:              { height: 1, backgroundColor: SEP, marginVertical: 12 },
  dateRow:              { flexDirection: "row", justifyContent: "space-between", marginBottom: 8 },
  dateLabel:            { fontSize: 13, color: T2 },
  dateVal:              { fontSize: 13, color: T1, fontWeight: "500" },
  archivesBtn:          { flexDirection: "row", alignItems: "center", gap: 10, padding: 15, borderRadius: 14,
                          borderWidth: 1, borderColor: "rgba(10,132,255,0.22)", backgroundColor: "rgba(10,132,255,0.07)" },
  archivesBtnTxt:       { fontSize: 15, fontWeight: "600", color: BLUE },
  archiveBtn:           { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8,
                          padding: 15, borderRadius: 14, borderWidth: 1, borderColor: "rgba(255,69,58,0.22)",
                          backgroundColor: "rgba(255,69,58,0.06)" },
  archiveTxt:           { fontSize: 15, fontWeight: "600", color: RED },
};
});

// ── Archive confirm ───────────────────────────────────────────────────────────
var ArchiveConfirm = function(props) {
  var { GREEN, ORANGE, ON, SHEET_TINT } = usePaschaTokens();
  var arc = useArcStyles();
  var visible = props.visible;
  var year = props.year;
  var onConfirm = props.onConfirm;
  var onClose = props.onClose;

  var sheet = useSheetPresentation(460);
  var _archiving = useState(false); var archiving = _archiving[0]; var setArchiving = _archiving[1];
  var _progress = useState(0); var progress = _progress[0]; var setProgress = _progress[1];
  var _done = useState(false); var done = _done[0]; var setDone = _done[1];

  useEffect(function() {
    if (!visible) { setArchiving(false); setProgress(0); setDone(false); }
  }, [visible]);

  var handleConfirm = function() {
    setArchiving(true); setProgress(0);
    var steps = [15, 35, 55, 72, 88];
    var idx = 0;
    var tick = setInterval(function() {
      if (idx < steps.length) { setProgress(steps[idx]); idx++; }
      else clearInterval(tick);
    }, 350);
    onConfirm().then(function() {
      clearInterval(tick);
      setProgress(100); setDone(true);
    }).catch(function(_err) {
      clearInterval(tick);
    });
  };

  return (
    <Modal visible={visible} animationType="fade" transparent
      onRequestClose={!archiving ? onClose : undefined} statusBarTranslucent>
      <View style={[arc.overlay, sheet.center]}>
        <GlassSurface sheet tint={SHEET_TINT} style={[arc.sheet, sheet.card, sheet.wide && arc.sheetCard]}>
          {!sheet.wide && <View style={arc.handle} />}
          <View style={arc.iconWrap}>
            <Icon name={done ? "check-circle-outline" : "archive-clock-outline"} size={32}
              color={done ? GREEN : ORANGE} />
          </View>
          <Text style={arc.title}>{done ? "Archived!" : ("Archive " + year + "?")}</Text>
          <Text style={arc.body}>
            {done
              ? ("The " + year + " schedule has been saved and assignees cleared.")
              : "Reader assignments will be saved to an archive. The schedule structure stays intact for next year."}
          </Text>
          <View style={arc.divider} />
          {archiving ? (
            <View style={arc.progressSection}>
              <View style={arc.progressHeader}>
                <Icon name="archive-arrow-down-outline" size={14} color={done ? GREEN : ORANGE} />
                <Text style={arc.progressLabel}>{done ? "Complete" : "Saving archive\u2026"}</Text>
                <Text style={[arc.progressPct, done && { color: GREEN }]}>{progress + "%"}</Text>
              </View>
              <View style={arc.progressTrack}>
                <View style={[arc.progressFill, { width: progress + "%", backgroundColor: done ? GREEN : ORANGE }]} />
              </View>
            </View>
          ) : (
            <View style={arc.actions}>
              <TouchableOpacity style={arc.cancelBtn} onPress={onClose} activeOpacity={0.7}>
                <Text style={arc.cancelTxt}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity style={arc.confirmBtn} onPress={handleConfirm} activeOpacity={0.8}>
                <Icon name="archive-arrow-down-outline" size={16} color={ON} />
                <Text style={arc.confirmTxt}>Archive &amp; Clear</Text>
              </TouchableOpacity>
            </View>
          )}
        </GlassSurface>
      </View>
    </Modal>
  );
};
var useArcStyles = makeStyles(function(t) {
  var { BG, CARD, CARD2, CARD3, SEP, BLUE, BLUEDIM, GREEN, RED, ORANGE, T1, T2, T3, ON, COPTIC_COLOR, COPTIC_BG, COPTIC_BORDER, COPTIC_TRACK } = paschaTokens(t);
  return {
  overlay:         { flex: 1, backgroundColor: t.isDark ? "rgba(0,0,0,0.82)" : t.overlay, justifyContent: "flex-end" },
  sheet:           { backgroundColor: CARD, borderTopLeftRadius: 26, borderTopRightRadius: 26,
                     paddingHorizontal: 24, paddingBottom: Platform.OS === "ios" ? 44 : 28,
                     paddingTop: 12, alignItems: "center" },
  handle:          { width: 38, height: 4, borderRadius: 2, backgroundColor: SEP,
                     alignSelf: "center", marginBottom: 20 },
  sheetCard:       { paddingTop: 28, paddingBottom: 24 },
  iconWrap:        { width: 60, height: 60, borderRadius: 30, backgroundColor: "rgba(255,159,10,0.1)",
                     justifyContent: "center", alignItems: "center", marginBottom: 14 },
  title:           { fontSize: 20, fontWeight: "800", color: T1, marginBottom: 8, letterSpacing: -0.3 },
  body:            { fontSize: 14, color: T2, textAlign: "center", lineHeight: 21, marginBottom: 20 },
  divider:         { width: "100%", height: 1, backgroundColor: SEP, marginBottom: 20 },
  actions:         { flexDirection: "row", gap: 10, width: "100%" },
  cancelBtn:       { flex: 1, paddingVertical: 14, borderRadius: 14, backgroundColor: CARD2, alignItems: "center" },
  cancelTxt:       { fontSize: 15, fontWeight: "600", color: T2 },
  confirmBtn:      { flex: 2, flexDirection: "row", alignItems: "center", justifyContent: "center",
                     gap: 8, paddingVertical: 14, borderRadius: 14, backgroundColor: RED },
  confirmTxt:      { fontSize: 15, fontWeight: "700", color: ON },
  progressSection: { width: "100%" },
  progressHeader:  { flexDirection: "row", alignItems: "center", gap: 6, marginBottom: 10 },
  progressLabel:   { flex: 1, fontSize: 13, color: T2, fontWeight: "500" },
  progressPct:     { fontSize: 13, fontWeight: "700", color: T1 },
  progressTrack:   { height: 5, backgroundColor: CARD2, borderRadius: 3, overflow: "hidden" },
  progressFill:    { height: 5, borderRadius: 3 },
};
});

// ── Main ──────────────────────────────────────────────────────────────────────
export default function PaschaManager() {
  var tabBarInset = useTabBarInset();
  var { ORANGE, T1 } = usePaschaTokens();
  var mn = useMnStyles();
  var isMounted = useRef(true);

  // Hold the six Firestore listeners below until the drawer/stack transition
  // has finished animating — they otherwise stall it mid-slide.
  var ready = useAfterInteractions();

  var _uid = useState(null); var uid = _uid[0]; var setUid = _uid[1];
  var _churchId = useState(null); var churchId = _churchId[0]; var setChurchId = _churchId[1];
  var _scheduleShell = useState(null); var scheduleShell = _scheduleShell[0]; var setScheduleShell = _scheduleShell[1];
  var _assignees = useState({}); var assignees = _assignees[0]; var setAssignees = _assignees[1];
  var _myReadingsVisible = useState(false); var myReadingsVisible = _myReadingsVisible[0]; var setMyReadingsVisible = _myReadingsVisible[1];
  var _fullScheduleVisible = useState(false); var fullScheduleVisible = _fullScheduleVisible[0]; var setFullScheduleVisible = _fullScheduleVisible[1];
  // The day to open on depends on the Easter date, so wait for it to be read.
  var _configLoaded = useState(false); var configLoaded = _configLoaded[0]; var setConfigLoaded = _configLoaded[1];
  var _easterDate = useState(null); var easterDate = _easterDate[0]; var setEasterDate = _easterDate[1];
  var _deacons = useState([]); var deacons = _deacons[0]; var setDeacons = _deacons[1];
  var _congregation = useState([]); var congregation = _congregation[0]; var setCongregation = _congregation[1];
  // Starts true so the people picker shows its spinner rather than "No results"
  // in the window before the congregation snapshot has delivered.
  var _loadingUsers = useState(true); var loadingUsers = _loadingUsers[0]; var setLoadingUsers = _loadingUsers[1];
  var _settingsOpen = useState(false); var settingsOpen = _settingsOpen[0]; var setSettingsOpen = _settingsOpen[1];
  var _archiveOpen = useState(false); var archiveOpen = _archiveOpen[0]; var setArchiveOpen = _archiveOpen[1];
  var _archiveViewOpen = useState(false); var archiveViewOpen = _archiveViewOpen[0]; var setArchiveViewOpen = _archiveViewOpen[1];
  var _selectedId = useState(null); var selectedId = _selectedId[0]; var setSelectedId = _selectedId[1];
  var _fontSizeScale = useState("medium"); var fontSizeScale = _fontSizeScale[0]; var setFontSizeScale = _fontSizeScale[1];
  var _fontSizeMultipliers = useState(DEFAULT_FONT_MULTIPLIERS);
  var fontSizeMultipliers = _fontSizeMultipliers[0]; var setFontSizeMultipliers = _fontSizeMultipliers[1];
  var _sizeOpen = useState(false); var sizeOpen = _sizeOpen[0]; var setSizeOpen = _sizeOpen[1];
  var _hourOpen = useState(null); var hourOpen = _hourOpen[0]; var setHourOpen = _hourOpen[1];
  var _hourOpenRow = useState(null); var hourOpenRow = _hourOpenRow[0]; var setHourOpenRow = _hourOpenRow[1];

  var allDays  = useMemo(function() { return buildAllDays(scheduleShell); }, [scheduleShell]);
  var daysById = useMemo(function() {
    var map = {};
    allDays.forEach(function(d) { map[d.id] = d; });
    return map;
  }, [allDays]);

  var schedule = useMemo(function() {
    var merged = {};
    allDays.forEach(function(day) {
      merged[day.id] = {};
      (day.hours || []).forEach(function(h) {
        var ha = assignees[day.id];
        merged[day.id][h.id] = Object.assign({}, ha != null && ha[h.id] != null ? ha[h.id] : {});
      });
    });
    return merged;
  }, [allDays, assignees]);

  var readerTally = useMemo(function() {
    return buildReaderTally(allDays, schedule, congregation.concat(deacons));
  }, [allDays, schedule, congregation, deacons]);

  var year        = easterDate ? new Date(easterDate).getFullYear() : new Date().getFullYear();
  var selectedDay = selectedId != null ? (daysById[selectedId] || null) : null;
  var activeFontMultiplier = resolvedFontScale(fontSizeScale, fontSizeMultipliers);

  // Live window metrics, so rotating the iPad (or resizing it in Split View)
  // re-lays out the grid instead of keeping the width it mounted with.
  var layout = useResponsiveLayout({ maxContentWidth: 1180 });
  var gutter = layout.isWide ? layout.gutter : 12;
  // How many hour cards fit side by side. A card wants ~290pt at 1x type and
  // grows with the font setting, so a bigger setting gives up a column before
  // its text truncates. With the multipliers in use today (1 / 1.15 / 1.3) an
  // 11" iPad shows 2 across in portrait at every size, and in landscape 3 at
  // Small and Medium, 2 at Large.
  var columns = layout.isWide
    ? Math.max(1, Math.min(3, Math.floor((layout.contentWidth + TILE_GAP) / (290 * activeFontMultiplier + TILE_GAP))))
    : 1;

  useEffect(function() {
    if (!ready) return;
    isMounted.current = true;
    var user = getAuth().currentUser;
    if (!user) return function() { isMounted.current = false; };
    setUid(user.uid);
    var unsub = onSnapshot(doc(getFirestore(), "users", user.uid), function(doc) {
      if (isMounted.current && doc.exists) {
        setChurchId(doc.data().church || null);
        setFontSizeScale(doc.data().paschaFontSize != null ? doc.data().paschaFontSize : "medium");
      }
    }, function(err) { console.warn("Pascha manager user listener failed:", err); });
    return function() { isMounted.current = false; unsub(); };
  }, [ready]);

  useEffect(function() {
    if (!ready) return;
    if (!churchId) return;
    isMounted.current = true;
    var unsubShell = onSnapshot(
      doc(getFirestore(), "churches", churchId, "pascha", "schedule_config"),
      function(doc) {
        if (!isMounted.current) return;
        if (doc.exists) {
          setScheduleShell(doc.data());
          setSelectedId(function(prev) {
            if (prev != null) return prev;
            var days = doc.data().days;
            return days != null && days[0] != null ? days[0].id : null;
          });
        }
      },
      function(err) { console.warn("Pascha schedule_config listener failed:", err); }
    );
    var unsubConfig = onSnapshot(
      doc(getFirestore(), "churches", churchId, "pascha", "config"),
      function(doc) {
        if (!isMounted.current) return;
        setConfigLoaded(true);
        if (!doc.exists) return;
        var d = doc.data();
        setMyReadingsVisible(d.myReadingsVisible != null ? d.myReadingsVisible : false);
        setFullScheduleVisible(d.fullScheduleVisible != null ? d.fullScheduleVisible : false);
        setEasterDate(d.easterDate != null ? d.easterDate : null);
        if (d.fontSizeMultipliers) setFontSizeMultipliers(d.fontSizeMultipliers);
      },
      function(err) {
        console.warn("Pascha config listener failed:", err);
        if (isMounted.current) setConfigLoaded(true);
      }
    );
    var unsubSchedule = onSnapshot(
      doc(getFirestore(), "churches", churchId, "pascha", "schedule"),
      function(doc) {
        if (!isMounted.current) return;
        setAssignees(doc.exists ? doc.data() : {});
      },
      function(err) { console.warn("Pascha schedule listener failed:", err); }
    );
    return function() { unsubShell(); unsubConfig(); unsubSchedule(); };
  }, [churchId, ready]);

  useEffect(function() {
    if (!ready) return;
    if (!churchId) return;
    setLoadingUsers(true);
    var unsubC = onSnapshot(doc(getFirestore(), "churches", churchId), function(doc) {
      if (!isMounted.current || !doc.exists) return;
      setDeacons(
        (doc.data().deacons || [])
          .filter(function(d) { return d.name && d.uid; })
          .map(function(d) { return Object.assign({}, d, { isDeacon: true }); })
          .sort(function(a, b) { return a.name.localeCompare(b.name); })
      );
    }, function(err) { console.warn("Pascha manager church listener failed:", err); });
    var unsubU = onSnapshot(
      query(collection(getFirestore(), "users"), where("church", "==", churchId)),
      function(snap) {
        if (!isMounted.current) return;
        var users = snap.docs.map(function(d) { return Object.assign({ uid: d.id }, d.data()); })
          .filter(function(u) { return u.name; })
          .sort(function(a, b) { return a.name.localeCompare(b.name); });
        // Free: these docs are already loaded, so their photoURLs cost nothing.
        avatarCache.primeMany(users);
        setCongregation(users);
        setLoadingUsers(false);
      },
      function(err) {
        console.warn("Pascha manager users listener failed:", err);
        if (isMounted.current) setLoadingUsers(false);
      }
    );
    return function() { unsubC(); unsubU(); };
  }, [churchId, ready]);

  var writeConfig = useCallback(function(fields) {
    if (!churchId) return Promise.resolve();
    var ref = doc(getFirestore(), "churches", churchId, "pascha", "config");
    return updateDoc(ref, fields).catch(function(err) {
      if (err.code === "firestore/not-found") return setDoc(ref, fields);
      Alert.alert("Error", "Failed to save.");
      return Promise.resolve();
    });
  }, [churchId]);

  var writeSchedule = useCallback(function(fields) {
    if (!churchId) return Promise.resolve();
    var ref = doc(getFirestore(), "churches", churchId, "pascha", "schedule");
    return updateDoc(ref, fields).catch(function(err) {
      if (err.code === "firestore/not-found") return setDoc(ref, fields);
      Alert.alert("Error", "Failed to save.");
      return Promise.resolve();
    });
  }, [churchId]);

  var saveReading = useCallback(function(dayId, hourId, slotKey, person) {
    var value = person
      ? { uid: person.uid != null ? person.uid : null, name: person.name }
      : deleteField();
    return writeSchedule({ [dayId + "." + hourId + "." + slotKey]: value });
  }, [writeSchedule]);

  var savePsalmReaders = useCallback(function(dayId, hourId, readersKey, readers) {
    var value = readers.length > 0
      ? readers.map(function(r) { return { uid: r.uid != null ? r.uid : null, name: r.name }; })
      : deleteField();
    return writeSchedule({ [dayId + "." + hourId + "." + readersKey]: value });
  }, [writeSchedule]);

  var saveLanguage = useCallback(function(dayId, hourId, slotKey, lang) {
    return writeSchedule({ [dayId + "." + hourId + "." + langFirestoreKey(slotKey)]: lang });
  }, [writeSchedule]);

  var saveCopticToggle = useCallback(function(dayId, hourId, toggleKey, value) {
    var fields = {};
    fields[dayId + "." + hourId + "." + toggleKey] = value;
    if (value !== true) {
      var vernacularSlot = toggleKey.replace(/_coptic_enabled$/, "");
      fields[dayId + "." + hourId + "." + vernacularSlot + "_coptic"] = deleteField();
    }
    return writeSchedule(fields);
  }, [writeSchedule]);

  var doArchive = useCallback(function() {
    return getDoc(doc(getFirestore(), "churches", churchId, "pascha", "schedule_config"))
      .then(function(shellSnap) {
        var shellData = shellSnap.exists ? shellSnap.data() : null;
        return setDoc(
          doc(getFirestore(), "churches", churchId, "pascha", "archive_" + year),
          {
            schedule:      schedule,
            scheduleShell: shellData,
            easterDate:    easterDate,
            archivedAt:    serverTimestamp(),
          }
        );
      })
      .then(function() {
        return setDoc(doc(getFirestore(), "churches", churchId, "pascha", "schedule"), {});
      })
      .then(function() {
        return new Promise(function(resolve) { setTimeout(resolve, 600); });
      })
      .then(function() {
        setArchiveOpen(false);
        setSettingsOpen(false);
      })
      .catch(function(_err) {
        Alert.alert("Error", "Archive failed.");
      });
  }, [churchId, year, schedule, easterDate]);

  var changeTextSize = function(size) {
    setFontSizeScale(size);
    if (uid) {
      updateDoc(doc(getFirestore(), "users", uid), { paschaFontSize: size }).catch(function(_err) {});
    }
  };

  usePaschaToday({
    days: allDays,
    easterDate: easterDate,
    ready: configLoaded && allDays.length > 0,
    open: function(dayId) {
      // An open sheet saves to the selected day, so never switch under it.
      if (hourOpen) return false;
      setSelectedId(dayId);
    },
  });

  var ds = selectedId != null ? (schedule[selectedId] || {}) : {};
  var dayCounts = selectedDay != null ? dayProgress(selectedDay, ds) : null;

  return (
    <View style={mn.container}>
      {(!ready || !scheduleShell || !configLoaded) ? (
        <SkeletonScreen
          variant="cards"
          count={6}
          showHeader={false}
          paddingTop={0}
          paddingHorizontal={0}
          bodyStyle={{ paddingHorizontal: gutter }}
        />
      ) : (
        <>
          {!easterDate && (
            <TouchableOpacity style={[mn.nudge, { marginHorizontal: gutter }]} onPress={function() { setSettingsOpen(true); }} activeOpacity={0.8}>
              <Icon name="alert-circle-outline" size={14} color={ORANGE} />
              <Text style={mn.nudgeTxt}>Set Easter date in Settings</Text>
              <Icon name="chevron-right" size={13} color={ORANGE} />
            </TouchableOpacity>
          )}

          <DayTabBar
            allDays={allDays}
            selectedId={selectedId}
            easterDate={easterDate}
            onSelect={setSelectedId}
            fontScale={activeFontMultiplier}
            gutter={gutter}
          />

          {/* The day title scrolls away with the list, since at the largest text
              size it fills a third of a phone. Keyed by day so each one opens
              at the top, with its title showing. */}
          <ScrollView key={selectedId} showsVerticalScrollIndicator={false}
            contentContainerStyle={[mn.scroll, { paddingHorizontal: gutter, paddingBottom: 48 + tabBarInset }]}>
            {selectedDay != null && (
              <View style={mn.dayHdr}>
                <View style={mn.dayHdrTop}>
                  <View style={{ flex: 1 }}>
                    <Text style={[mn.dayTitle, tx(20, activeFontMultiplier)]}>{selectedDay.label}</Text>
                    <Text style={[mn.dayDate, tx(14, activeFontMultiplier)]}>
                      {(easterDate ? calcDate(easterDate, selectedDay.easterOffset) + ", " : "")
                        + dayCounts.filled + " of " + dayCounts.total + " assigned"}
                    </Text>
                  </View>
                  <TouchableOpacity style={mn.hdrBtn} onPress={function() { setSizeOpen(function(v) { return !v; }); }}
                    activeOpacity={0.7} accessibilityRole="button" accessibilityLabel="Text size">
                    <Text style={mn.hdrBtnTxt} allowFontScaling={false}>Aa</Text>
                  </TouchableOpacity>
                  <TouchableOpacity style={mn.hdrBtn} onPress={function() { setSettingsOpen(true); }}
                    activeOpacity={0.7} accessibilityRole="button" accessibilityLabel="Pascha settings">
                    <Icon name="cog-outline" size={22} color={T1} />
                  </TouchableOpacity>
                </View>
                {sizeOpen && (
                  <View style={mn.sizeRow}><PaschaTextSize value={fontSizeScale} onChange={changeTextSize} /></View>
                )}
              </View>
            )}
            {chunk(selectedDay != null ? (selectedDay.hours || []) : [], columns).map(function(rowHours) {
              return (
                <View key={rowHours[0].id} style={mn.tileRow}>
                  {rowHours.map(function(hour) {
                    return (
                      <HourTile
                        key={hour.id}
                        style={mn.tileCell}
                        hour={hour}
                        hourAssignments={ds[hour.id] || {}}
                        fontScale={activeFontMultiplier}
                        onOpenHour={function(hour) { setHourOpenRow(null); setHourOpen(hour); }}
                        onOpenReading={function(hour, row) { setHourOpenRow(row); setHourOpen(hour); }}
                      />
                    );
                  })}
                  {/* Keeps a short last row's cards the same width as the rows above. */}
                  {Array.from({ length: columns - rowHours.length }, function(_, k) {
                    return <View key={"pad" + k} style={mn.tileCell} />;
                  })}
                </View>
              );
            })}
          </ScrollView>
        </>
      )}

      <HourModal
        visible={!!hourOpen}
        hour={hourOpen}
        directRow={hourOpenRow}
        hourAssignments={hourOpen ? (ds[hourOpen.id] || {}) : {}}
        dayId={selectedId}
        deacons={deacons}
        congregation={congregation}
        loadingUsers={loadingUsers}
        readerTally={readerTally}
        fontScale={activeFontMultiplier}
        onSaveReading={function(hourId, slotKey, person) { return saveReading(selectedId, hourId, slotKey, person); }}
        onSavePsalmReaders={function(hourId, readersKey, readers) { return savePsalmReaders(selectedId, hourId, readersKey, readers); }}
        onSaveLanguage={function(hourId, slotKey, lang) { return saveLanguage(selectedId, hourId, slotKey, lang); }}
        onSaveCopticToggle={function(hourId, toggleKey, value) { return saveCopticToggle(selectedId, hourId, toggleKey, value); }}
        onClose={function() { setHourOpen(null); setHourOpenRow(null); }}
      />

      <SettingsSheet
        visible={settingsOpen}
        myReadingsVisible={myReadingsVisible}
        fullScheduleVisible={fullScheduleVisible}
        easterDate={easterDate}
        year={year}
        fontSizeScale={fontSizeScale}
        onSetFontSize={changeTextSize}
        fontScale={activeFontMultiplier}
        onToggleMyReadings={function(v) { setMyReadingsVisible(v); writeConfig({ myReadingsVisible: v }); }}
        onToggleFullSchedule={function(v) { setFullScheduleVisible(v); writeConfig({ fullScheduleVisible: v }); }}
        onDateSave={function(date) {
          var iso = date.toISOString();
          setEasterDate(iso);
          writeConfig({ easterDate: iso });
        }}
        onViewArchives={function() { setSettingsOpen(false); setArchiveViewOpen(true); }}
        onArchivePress={function() { setSettingsOpen(false); setArchiveOpen(true); }}
        onClose={function() { setSettingsOpen(false); }}
      />

      <ArchiveConfirm
        visible={archiveOpen}
        year={year}
        onConfirm={doArchive}
        onClose={function() { setArchiveOpen(false); }}
      />

      <PaschaArchiveViewer
        visible={archiveViewOpen}
        churchId={churchId}
        fontScale={activeFontMultiplier}
        onClose={function() { setArchiveViewOpen(false); }}
      />
    </View>
  );
}

var useMnStyles = makeStyles(function(t) {
  var { BG, CARD, CARD2, CARD3, SEP, BLUE, BLUEDIM, GREEN, RED, ORANGE, T1, T2, T3, ON, COPTIC_COLOR, COPTIC_BG, COPTIC_BORDER, COPTIC_TRACK } = paschaTokens(t);
  return {
  container:   { flex: 1, backgroundColor: BG },
  loadingWrap: { flex: 1, backgroundColor: BG, justifyContent: "center", alignItems: "center" },
  hdrBtn:      { width: 44, height: 44, borderRadius: 22, backgroundColor: CARD,
                 justifyContent: "center", alignItems: "center" },
  hdrBtnTxt:   { fontSize: 18, fontWeight: "600", color: T1 },
  sizeRow:     { flexDirection: "row", marginTop: 10 },
  nudge:       { flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 6, padding: 12, borderRadius: 12,
                 backgroundColor: "rgba(255,159,10,0.08)", borderWidth: 1,
                 borderColor: "rgba(255,159,10,0.18)" },
  nudgeTxt:    { flex: 1, fontSize: 13, color: ORANGE, fontWeight: "500" },
  dayHdr:      { paddingTop: 4, paddingBottom: 10 },
  dayHdrTop:   { flexDirection: "row", alignItems: "center", gap: 8 },
  dayTitle:    { fontWeight: "700", color: T1 },
  dayDate:     { color: T2 },
  scroll:      { paddingBottom: 48, paddingTop: 4 },
  tileRow:     { flexDirection: "row", gap: TILE_GAP, marginBottom: TILE_GAP },
  // flexBasis 0 so every card in a row is the same width whatever its content;
  // the row's default stretch makes them the same height too.
  tileCell:    { flex: 1, flexBasis: 0 },
};
});