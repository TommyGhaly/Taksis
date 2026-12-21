import React, { useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo } from "react";
import { useNavigation } from "@react-navigation/native";
import {
  View,
  Text,
  SectionList,
  TouchableOpacity,
  StyleSheet,
  ActivityIndicator,
  Modal,
  Switch,
  Alert,
  FlatList,
  Dimensions,
  Platform,
  ScrollView,
  RefreshControl,
  TextInput,
  Keyboard,
  Animated,
  PixelRatio,
} from "react-native";
import { BlurView } from "expo-blur";
import { makeStyles, useTheme, GlassSurface, useTabBarInset, floatingBottom } from "../../theme";
import { Ionicons } from "@expo/vector-icons";
import {
  collection,
  doc as firestoreDoc,
  getDoc,
  getDocs,
  getFirestore,
  onSnapshot,
  query,
  where,
  writeBatch,
  updateDoc,
  arrayUnion,
  arrayRemove,
} from "@react-native-firebase/firestore";
import { getAuth } from "@react-native-firebase/auth";
import ReactNativeHapticFeedback from "react-native-haptic-feedback";
import Slider from "@react-native-community/slider";
import IndividualProfile from "../../components/individualProfile";
import AlphabetIndexBar from "../../components/AlphabetIndexBar";
import SpotlightTour, { TourHelpButton, useFirstVisitTour } from "../../components/SpotlightTour";
import UnavailableAlertsBell from "../../components/UnavailableAlertsBell";

const TOUR_TARGETS = ["row", "search", "letters", "sync", "attendance", "pills", "sliders", "rank", "reliable", "save", "help"];
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
import DeaconSyncModal from "../../components/DeaconSyncModal";
import Avatar from "../../components/Avatar";
import SkeletonScreen from "../../components/Skeleton";
import * as avatarCache from "../../utils/avatarCache";
import { LIST_PERF } from "../../utils/listConfig";
import {
  makeSectionListGetItemLayout,
  makeRowHeightAudit,
} from "../../utils/sectionListLayout";
import { getDocsByIds, watchDocsByIds } from "../../utils/firestoreBatch";
import {
  dateKeyToSortable,
  fullDateLabel,
  sortableCutoffWeeksAgo,
} from "../../utils/dateKeys";

import { useFirestoreDocument } from "../../hooks/useFirebaseCache";
import { useAfterInteractions } from "../../hooks/useAfterInteractions";
import useDeferredSearch from "../../hooks/useDeferredSearch";

const hapticOptions = {
  enableVibrateFallback: true,
  ignoreAndroidSystemSettings: false,
};

const formatNumber = (num) => {
  if (!num && num !== 0) return "N/A";
  if (num % 1 === 0) return num.toString();
  return num.toFixed(2).replace(/\.?0+$/, "");
};

/**
 * How many weeks back counts as "recent" (12 weeks ≈ 3 months).
 *
 * This window applies to `unavailableWeeks` only. The switched tally is
 * deliberately all-time: being switched off a week is a one-off event an admin
 * caused, not a rolling pattern the deacon can age out of, so it is counted from
 * the whole history. `EditSchedule` keeps that history honest by removing the week
 * again when the same deacon is put back on the schedule.
 *
 * The `filterRecent` helper that used to live here is gone: it allocated a cutoff
 * Date plus one Date per entry, and it was being called from inside render bodies.
 * Recency is now decided by comparing integer date keys against
 * `sortableCutoffWeeksAgo(RECENT_WEEKS)`, computed once per data pass.
 *
 * One deliberate semantic change: the cutoff is now day-granular rather than
 * carrying the current time of day, so an entry dated exactly 12 weeks ago counts
 * as recent all day instead of expiring partway through it. That is the more
 * defensible reading of a date-only key.
 *
 * The date label formatter also moved out, to `fullDateLabel` in utils/dateKeys.js,
 * which caches per date instead of re-running Intl per row per render.
 */
const RECENT_WEEKS = 12;

// Returns { color, bg, border } based on 0-1=neutral, 2-3=amber, 4+=red
const pillTheme = (count, t) => {
  if (count >= 4) return { color: t.isDark ? "#ff3b30" : t.dangerText, bg: "rgba(255,59,48,0.12)", border: "rgba(255,59,48,0.3)" };
  if (count >= 2) return { color: t.warningText, bg: "rgba(255,159,10,0.12)", border: "rgba(255,159,10,0.28)" };
  return { color: t.textTertiary, bg: t.fill, border: t.borderStrong };
};

const { width, height } = Dimensions.get("window");
const isTablet = Platform.isPad || (width >= 768 && height >= 768);
const scale = isTablet ? 1.2 : 1;
const paddingHorizontal = isTablet ? 32 : 16;

// ---------- Fixed row metrics ----------
//
// This screen has two row types and swaps between them on `attendanceMode`, so
// there are two row constants (ROW_H / ATT_CARD_H below) and the getItemLayout
// is built per mode.
//
// Explicit line heights, because a Text with no lineHeight gets the font's
// natural line box, which JS cannot compute and which differs across platforms.
// PILL_H and SAVE_BTN_H are pinned because their tallest children are an Ionicons
// glyph and an ActivityIndicator respectively — neither is computable, and the
// save button in particular swapped between a 13pt Text and a "small" spinner,
// which made the card change height mid-save.
//
// Note `styles` scales with device class but `aStyles` does not, so the deacon
// row is scale-dependent and the attendance card is one flat number.
// Line boxes are ~1.3x their font size. At ~1.2x (their old values) iOS
// clipped the descenders of g/y/p/j, most visibly in names.
const NAME_LINE = 23;
const DETAIL_LINE = 19;
const HEADER_LINE = 29;
const CARD_NAME_LINE = 19;
const PILL_H = 22;
const SLIDER_LABEL_LINE = 15;
const SAVE_BTN_TEXT_LINE = 18;
const SAVE_BTN_H = 30;
// What a <Slider> actually occupies, which is NOT what aStyles.slider asks for.
// That style says `height: 28`; the rendered view measures 40 — the component
// has its own intrinsic height and the declared one does not win. Measured on
// device rather than derived, because there is no way to compute it from here.
// The declared 28 is left alone deliberately: it is already being ignored, and
// changing it would be a visual change to chase a number that has no effect.
//
// Except on iOS 26+, where the redesigned UISlider honours the declared 28. Using
// 40 there made getItemLayout overestimate every attendance card by 24px (the dev
// audit reported 264 predicted vs 240 measured), so the list's idea of where each
// row sits drifted further with every card: sticky headers landed on top of cards
// and cells mounted for the wrong scroll offset while scrolling.
const SLIDER_H = Platform.OS === "ios" && parseInt(String(Platform.Version), 10) >= 26 ? 28 : 40;
// Rank chip + Reliable switch. Pinned: a UISwitch is 31pt and not computable.
const CONTROLS_ROW_H = 32;

// Same titles as components/rank.js; scheduling compares against these strings.
const RANKS = [
  "Chanter (Epsaltos)",
  "Reader (Ognostis)",
  "Subdeacon (Epideacon)",
  "Deacon (Full Deacon)",
];
const shortRank = (rank) => (rank ? rank.split(" (")[0] : "Set rank");

// RN scales a declared lineHeight by the OS font scale (allowFontScaling defaults
// to on), so the height arithmetic has to scale it too or every constant below is
// wrong for anyone using large text.
//
// The ceil-to-whole-pixel is not cosmetic either. Native rounds a scaled line box
// UP to the device pixel grid, and modelling that as plain multiplication (or as
// roundToNearestPixel) leaves each row a fraction of a point short — which then
// accumulates down the list. Verified on device: at a 0.94 font scale a declared
// 20pt line renders as exactly 19.0, and 14pt as 13.333, which is what ceil gives
// and rounding does not.
const FONT_SCALE = PixelRatio.getFontScale();
const PX = PixelRatio.get();
const LH = (v) => Math.ceil(v * FONT_SCALE * PX) / PX;

// deaconItem: 1px border top and bottom, 16*scale padding all round, then the
// tallest of the avatar, the five-line info block and the pencil icon, then its
// own margin. The info block normally wins by a wide margin.
const DEACON_INFO_H =
  LH(NAME_LINE * scale) + 4 * (4 * scale + LH(DETAIL_LINE * scale));
const DEACON_ROW_H =
  2 + 32 * scale + Math.max(48 * scale, DEACON_INFO_H) + 12 * scale;

// The attendance card uses aStyles, which does not scale with device class, so
// this is one flat number on phone and tablet alike.
//   topRow      = paddingTop 10 + max(avatar 36, nameBlock) + paddingBottom 8
//   nameBlock   = name line + its 4px margin + the pill row
//   sliderBlock = 1px top border + paddingTop 6 + (label + slider) x2
//                 + save button + its margin + paddingBottom 8
const ATT_TOP_ROW_H =
  10 + Math.max(36, LH(CARD_NAME_LINE) + 4 + PILL_H) + 8;
const ATT_SLIDER_BLOCK_H =
  1 + 6 + 2 * (LH(SLIDER_LABEL_LINE) + SLIDER_H) + CONTROLS_ROW_H + 4 + SAVE_BTN_H + 8;
const ATT_CARD_H = 2 + ATT_TOP_ROW_H + ATT_SLIDER_BLOCK_H + 8;

// sectionHeader: 8*scale padding top and bottom around one 22*scale line. Shared
// by both modes — only the row swaps.
const HDR_H = 16 * scale + LH(HEADER_LINE * scale);

const auditDeaconRow = makeRowHeightAudit("DeaconRow", DEACON_ROW_H, 12 * scale);
const auditAttendanceCard = makeRowHeightAudit("AttendanceCard", ATT_CARD_H, 8);

// ─── Attendance card ──────────────────────────────────────────────────────────
const AttendanceCard = React.memo(({ deacon, reliable, onPillPress, onProfilePress, tourRefs }) => {
  const aStyles = useAStyles();
  const t = useTheme();
  const [tempExp, setTempExp] = useState(deacon.experience ?? 0);
  const [tempFreq, setTempFreq] = useState(deacon.frequency ?? 0);
  const [saving, setSaving] = useState(false);
  const pulseAnim = useRef(new Animated.Value(1)).current;

  // Counts arrive precomputed from `deaconsWithAttendance`. They used to be two
  // `filterRecent` calls in this render body, each allocating a cutoff Date plus
  // one Date per entry — for every mounted card, on every render.
  //
  // Only the unavailable count is windowed to RECENT_WEEKS; `switchedCount` is the
  // full history. See the note on RECENT_WEEKS.
  const recentUnavailableCount = deacon.recentUnavailableCount ?? 0;
  const switchedCount = deacon.switchedCount ?? 0;
  const unavailTheme = pillTheme(recentUnavailableCount, t);
  const switchedTheme = pillTheme(switchedCount, t);

  // Reliable deacons are who the replacement picker draws from when someone
  // marks themselves unavailable (find_replacement in schedule_generation.py).
  // Kept as a list on the church, not on the roster entry, so the many
  // roster rewrites cannot drop it and children work the same as adults.
  const toggleReliable = async () => {
    try {
      await updateDoc(firestoreDoc(getFirestore(), "churches", deacon.churchId), {
        reliableUids: reliable ? arrayRemove(deacon.uid) : arrayUnion(deacon.uid),
      });
      ReactNativeHapticFeedback.trigger("impactLight", hapticOptions);
    } catch {
      Alert.alert("Error", "Failed to update. Please try again.");
    }
  };

  // Rank lives on the user doc (or the child entry on the parent's doc) and is
  // mirrored on the church roster, which is what scheduling reads.
  const setRank = async (rank) => {
    if (rank === deacon.rank) return;
    try {
      const db = getFirestore();
      const batch = writeBatch(db);
      const churchRef = firestoreDoc(db, "churches", deacon.churchId);
      const churchDoc = await getDoc(churchRef);
      const roster = (churchDoc.data()?.deacons || []).map((d) =>
        d.uid === deacon.uid ? { ...d, rank } : d
      );
      const userRef = firestoreDoc(db, "users", deacon.uid);
      const userDoc = await getDoc(userRef);
      if (userDoc.exists) {
        batch.update(userRef, { rank });
      } else {
        const parents = await getDocs(query(
          collection(db, "users"), where("church", "==", deacon.churchId)
        ));
        const parent = parents.docs.find((d) =>
          (d.data().children || []).some((c) => c.uid === deacon.uid)
        );
        if (parent) {
          batch.update(parent.ref, {
            children: parent.data().children.map((c) =>
              c.uid === deacon.uid ? { ...c, rank } : c
            ),
          });
        }
      }
      batch.update(churchRef, { deacons: roster });
      await batch.commit();
      ReactNativeHapticFeedback.trigger("notificationSuccess", hapticOptions);
    } catch {
      Alert.alert("Error", "Failed to change rank. Please try again.");
    }
  };

  const pickRank = () =>
    Alert.alert(`Rank for ${deacon.name || "this deacon"}`, undefined, [
      ...RANKS.map((r) => ({ text: r + (r === deacon.rank ? "  ✓" : ""), onPress: () => setRank(r) })),
      { text: "Cancel", style: "cancel" },
    ]);

  const triggerPulse = () => {
    Animated.sequence([
      Animated.timing(pulseAnim, { toValue: 0.88, duration: 100, useNativeDriver: true }),
      Animated.spring(pulseAnim, { toValue: 1, friction: 4, useNativeDriver: true }),
    ]).start();
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      const batch = writeBatch(getFirestore());
      const churchRef = firestoreDoc(getFirestore(), "churches", deacon.churchId);
      const churchDoc = await getDoc(churchRef);
      if (!churchDoc.exists) throw new Error("Church not found");
      const churchData = churchDoc.data();
      const deacons = churchData.deacons || [];

      const syncDeacon = (uid, experience, frequency) => {
        const idx = deacons.findIndex((d) => d.uid === uid);
        if (idx !== -1) deacons[idx] = { ...deacons[idx], experience, frequency };
      };

      // Check if this is a child (no own user doc — parent has children[])
      const userDoc = await getDoc(firestoreDoc(getFirestore(), "users", deacon.uid));
      const isChild = !userDoc.exists;

      if (isChild) {
        // Find parent
        const allUsersSnap = await getDocs(query(
          collection(getFirestore(), "users"),
          where("church", "==", deacon.churchId)
        ));
        let parentRef = null, parentData = null;
        for (const doc of allUsersSnap.docs) {
          const d = doc.data();
          if ((d.children || []).some((c) => c.uid === deacon.uid)) {
            parentRef = doc.ref;
            parentData = d;
            break;
          }
        }
        if (parentRef && parentData) {
          const updatedChildren = (parentData.children || []).map((c) =>
            c.uid === deacon.uid
              ? { ...c, experience: tempExp ?? 0, frequency: tempFreq ?? 0 }
              : c
          );
          // If frequency changed, sync across parent + all siblings
          if ((deacon.frequency ?? 0) !== tempFreq) {
            const syncedChildren = updatedChildren.map((c) => ({ ...c, frequency: tempFreq ?? 0 }));
            batch.update(parentRef, { frequency: tempFreq ?? 0, children: syncedChildren });
            syncDeacon(parentData.uid || parentRef.id, deacons.find(d => d.uid === (parentData.uid || parentRef.id))?.experience ?? 0, tempFreq ?? 0);
            syncedChildren.forEach((c) => syncDeacon(c.uid, c.experience ?? 0, tempFreq ?? 0));
          } else {
            batch.update(parentRef, { children: updatedChildren });
          }
          syncDeacon(deacon.uid, tempExp ?? 0, tempFreq ?? 0);
        }
      } else {
        // Regular user
        const userRef = firestoreDoc(getFirestore(), "users", deacon.uid);
        batch.update(userRef, { experience: tempExp ?? 0, frequency: tempFreq ?? 0 });

        // Sync children if frequency changed
        const userData = userDoc.data();
        if ((userData.children?.length > 0) && (deacon.frequency ?? 0) !== tempFreq) {
          const syncedChildren = (userData.children || []).map((c) => ({ ...c, frequency: tempFreq ?? 0 }));
          batch.update(userRef, { children: syncedChildren });
          syncedChildren.forEach((c) => syncDeacon(c.uid, c.experience ?? 0, tempFreq ?? 0));
        }
        syncDeacon(deacon.uid, tempExp ?? 0, tempFreq ?? 0);
      }

      batch.update(churchRef, { deacons });
      await batch.commit();
      ReactNativeHapticFeedback.trigger("notificationSuccess", hapticOptions);
      triggerPulse();
    } catch {
      Alert.alert("Error", "Failed to save. Please try again.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <View style={aStyles.card} onLayout={auditAttendanceCard}>
      {/* Top row: avatar + name + pills */}
      <View style={aStyles.topRow}>
        {/* Tapping the avatar or the name opens the profile, same destination
            as the whole-row tap in non-attendance mode. */}
        <Avatar
          uid={deacon.uid}
          user={deacon}
          size={36}
          borderRadius={18}
          style={aStyles.avatar}
          showBorder={false}
          onPress={onProfilePress ? () => onProfilePress(deacon) : undefined}
        />
        <View style={aStyles.nameBlock}>
          <TouchableOpacity
            onPress={() => onProfilePress?.(deacon)}
            activeOpacity={0.7}
            disabled={!onProfilePress}
          >
            <Text style={aStyles.name} numberOfLines={1}>{deacon.name || "Unknown"}</Text>
          </TouchableOpacity>
          <View ref={tourRefs?.pills} collapsable={false} style={aStyles.pillRow}>
            <TouchableOpacity
              style={[aStyles.pill, { backgroundColor: unavailTheme.bg, borderColor: unavailTheme.border }]}
              onPress={() => onPillPress("unavailable", deacon)}
              activeOpacity={0.75}
            >
              <Ionicons name="close-circle-outline" size={12} color={unavailTheme.color} />
              <Text style={[aStyles.pillText, { color: unavailTheme.color }]}>
                {recentUnavailableCount} unavailable
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[aStyles.pill, { backgroundColor: switchedTheme.bg, borderColor: switchedTheme.border }]}
              onPress={() => onPillPress("switched", deacon)}
              activeOpacity={0.75}
            >
              <Ionicons name="swap-horizontal-outline" size={12} color={switchedTheme.color} />
              <Text style={[aStyles.pillText, { color: switchedTheme.color }]}>
                {switchedCount} switched
              </Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>

      {/* Sliders */}
      <View style={aStyles.sliderBlock}>
        <View ref={tourRefs?.sliders} collapsable={false}>
        <View style={aStyles.sliderRow}>
          <Text style={aStyles.sliderLabel}>Experience</Text>
          <Text style={aStyles.sliderValue}>{formatNumber(tempExp)}</Text>
        </View>
        <Slider
          value={tempExp}
          onValueChange={setTempExp}
          minimumValue={0}
          maximumValue={10}
          step={0.25}
          thumbTintColor={t.accent}
          minimumTrackTintColor={t.accent}
          maximumTrackTintColor={t.surfaceHighest}
          style={aStyles.slider}
        />
        <View style={aStyles.sliderRow}>
          <Text style={aStyles.sliderLabel}>Frequency</Text>
          <Text style={aStyles.sliderValue}>{formatNumber(tempFreq)}</Text>
        </View>
        <Slider
          value={tempFreq}
          onValueChange={setTempFreq}
          minimumValue={0}
          maximumValue={10}
          step={0.25}
          thumbTintColor={t.accent}
          minimumTrackTintColor={t.accent}
          maximumTrackTintColor={t.surfaceHighest}
          style={aStyles.slider}
        />
        </View>
        <View style={aStyles.controlsRow}>
          <TouchableOpacity
            ref={tourRefs?.rank}
            style={aStyles.rankChip}
            onPress={pickRank}
            activeOpacity={0.75}
            accessibilityLabel={`Rank: ${deacon.rank || "not set"}. Change rank`}
          >
            <Ionicons name="ribbon-outline" size={13} color={t.accentText} />
            <Text style={aStyles.rankText} numberOfLines={1}>
              {shortRank(deacon.rank)}
            </Text>
            <Ionicons name="chevron-down" size={12} color={t.textTertiary} />
          </TouchableOpacity>
          <View ref={tourRefs?.reliable} collapsable={false} style={aStyles.reliableRow}>
            <Text style={aStyles.reliableLabel}>Reliable</Text>
            <Switch
              value={!!reliable}
              onValueChange={toggleReliable}
              trackColor={{ false: t.isDark ? "#3a3a3c" : "#E9E9EB", true: t.success }}
              style={aStyles.reliableSwitch}
              accessibilityLabel="Reliable replacement"
            />
          </View>
        </View>
        <Animated.View style={{ transform: [{ scale: pulseAnim }] }}>
          <TouchableOpacity
            ref={tourRefs?.save}
            style={[aStyles.saveBtn, saving && { opacity: 0.5 }]}
            onPress={handleSave}
            disabled={saving}
            activeOpacity={0.8}
          >
            {saving ? (
              <ActivityIndicator size="small" color={t.onAccent} />
            ) : (
              <Text style={aStyles.saveBtnText}>Save</Text>
            )}
          </TouchableOpacity>
        </Animated.View>
      </View>
    </View>
  );
});
AttendanceCard.displayName = "AttendanceCard";

// ─── Pill detail modal ────────────────────────────────────────────────────────

/**
 * One date row in the pill sheet.
 *
 * `isRecent` and `label` are computed once per row when the list is built, not per
 * render. The label especially: it was `formatDateStr(item)` inline, which goes
 * through Intl's toLocaleDateString for every row on every render.
 *
 * `showRecency` is off for the switched sheet, which has no time window at all —
 * every row there is equally current, so none of them are dimmed or badged.
 */
const PillDateRow = React.memo(({ label, isRecent, showRecency, accentColor }) => {
  const pmStyles = usePmStyles();
  const t = useTheme();
  const dotColor = !showRecency || isRecent ? accentColor : t.isDark ? "rgba(255,255,255,0.2)" : "rgba(60,60,67,0.3)";
  return (
    <View style={pmStyles.dateRow}>
      <View style={[pmStyles.dot, { backgroundColor: dotColor }]} />
      <Text style={[pmStyles.dateText, showRecency && !isRecent && pmStyles.dateTextOld]}>{label}</Text>
      {showRecency && isRecent && (
        <View
          style={[
            pmStyles.recentBadge,
            { backgroundColor: `${accentColor}18`, borderColor: `${accentColor}35` },
          ]}
        >
          <Text style={[pmStyles.recentText, { color: accentColor }]}>recent</Text>
        </View>
      )}
    </View>
  );
});
PillDateRow.displayName = "PillDateRow";

const PillSeparator = () => {
  const pmStyles = usePmStyles();
  return <View style={pmStyles.sep} />;
};
// Index-suffixed on purpose. `unavailableWeeks` is a plain array that could in
// principle hold the same date twice, and unlike the attendance-history lists this
// one is a static snapshot of the deacon taken when the sheet opened — it never
// reorders or grows while mounted, so the index is stable and can't mismatch rows.
const pillKeyExtractor = (item, index) => `${item.date}-${index}`;

const PillModal = React.memo(({ visible, type, deacon, onClose }) => {
  const pmStyles = usePmStyles();
  const t = useTheme();
  const isUnavail = type === "unavailable";

  /**
   * Rows, newest first, with recency and label resolved up front.
   *
   * Previously this sorted in the render body with two Date allocations per
   * comparison, and `filterRecent` was called twice on the same array in both arms
   * of a ternary whose arms were identical.
   */
  const rows = useMemo(() => {
    if (!deacon) return [];
    const dates = (isUnavail ? deacon.unavailableWeeks : deacon.switched_weeks) || [];
    // Only the unavailable sheet is windowed; the switched sheet is all-time, so no
    // cutoff is computed for it and no row is marked stale.
    const cutoff = isUnavail ? sortableCutoffWeeksAgo(RECENT_WEEKS) : null;
    return dates
      .map((date) => {
        const sortKey = dateKeyToSortable(date);
        return {
          date,
          sortKey,
          isRecent: cutoff !== null && sortKey >= cutoff,
          label: fullDateLabel(date),
        };
      })
      .sort((a, b) => b.sortKey - a.sortKey);
  }, [deacon, isUnavail]);

  // Drives the accent colour, so it has to match the pill the sheet was opened
  // from: the recent slice for unavailable, the whole list for switched.
  const accentCount = useMemo(
    () => (isUnavail ? rows.reduce((n, r) => (r.isRecent ? n + 1 : n), 0) : rows.length),
    [rows, isUnavail]
  );
  const accentColor = pillTheme(accentCount, t).color;

  const renderPillRow = useCallback(
    ({ item }) => (
      <PillDateRow
        label={item.label}
        isRecent={item.isRecent}
        showRecency={isUnavail}
        accentColor={accentColor}
      />
    ),
    [accentColor, isUnavail]
  );

  if (!deacon) return null;
  const sorted = rows;

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={pmStyles.overlay}>
        <TouchableOpacity style={pmStyles.dismissArea} activeOpacity={1} onPress={onClose} />
        <GlassSurface sheet style={pmStyles.sheet}>
          {/* Drag handle */}
          <View style={pmStyles.handle} />

          <View style={pmStyles.header}>
            <View style={pmStyles.headerLeft}>
              <Ionicons
                name={isUnavail ? "close-circle-outline" : "swap-horizontal-outline"}
                size={18}
                color={accentColor}
              />
              <Text style={pmStyles.title}>
                {isUnavail ? "Marked Unavailable" : "Switched Off"}
              </Text>
            </View>
            <TouchableOpacity style={pmStyles.closeBtn} onPress={onClose}>
              <Text style={pmStyles.closeX}>×</Text>
            </TouchableOpacity>
          </View>

          <View style={pmStyles.subtitleRow}>
            <Text style={pmStyles.subtitle}>{deacon.name}</Text>
            <View style={[pmStyles.countBadge, { backgroundColor: `${accentColor}20`, borderColor: `${accentColor}40` }]}>
              <Text style={[pmStyles.countText, { color: accentColor }]}>{sorted.length} total</Text>
            </View>
          </View>

          {sorted.length === 0 ? (
            <Text style={pmStyles.empty}>No records found.</Text>
          ) : (
            <FlatList
              {...LIST_PERF}
              data={sorted}
              keyExtractor={pillKeyExtractor}
              showsVerticalScrollIndicator={true}
              bounces={true}
              style={pmStyles.list}
              contentContainerStyle={pmStyles.listContent}
              renderItem={renderPillRow}
              ItemSeparatorComponent={PillSeparator}
            />
          )}
        </GlassSurface>
      </View>
    </Modal>
  );
});
PillModal.displayName = "PillModal";

// ─── Main screen ──────────────────────────────────────────────────────────────
/**
 * One roster row, memoized on the deacon record.
 *
 * The row used to be an inline closure rebuilt on every parent render, so any
 * unrelated state change re-rendered every mounted cell — with a 48px avatar in
 * each one, that showed up as a stutter mid-scroll.
 */
const DeaconRow = React.memo(({ item, onPress, tourRef }) => {
  const styles = useStyles();
  const t = useTheme();
  return (
  <TouchableOpacity ref={tourRef} style={styles.deaconItem} onPress={() => onPress(item)} activeOpacity={0.7} onLayout={auditDeaconRow}>
    <View style={styles.deaconImageContainer}>
      <Avatar
        uid={item.uid}
        user={item}
        size={48 * scale}
        borderRadius={24 * scale}
        style={styles.deaconImage}
        showBorder={false}
      />
    </View>
    {/* All five capped to one line so the card height is a constant. See ROW_H. */}
    <View style={styles.deaconInfo}>
      <Text style={styles.deaconName} numberOfLines={1}>{item.name || "Unknown"}</Text>
      <Text style={styles.deaconDetail} numberOfLines={1}>Age: {formatNumber(item.age)}</Text>
      <Text style={styles.deaconDetail} numberOfLines={1}>Phone: {item.phone !== undefined && item.phone !== null ? item.phone : "Not provided"}</Text>
      <Text style={styles.deaconDetail} numberOfLines={1}>Experience: {formatNumber(item.experience)}</Text>
      <Text style={styles.deaconDetail} numberOfLines={1}>Frequency: {formatNumber(item.frequency)}</Text>
    </View>
    <Ionicons name="pencil" size={20 * scale} color={t.accent} />
  </TouchableOpacity>
  );
});
DeaconRow.displayName = "DeaconRow";

const SectionHeader = React.memo(({ title }) => {
  const styles = useStyles();
  return (
    <View style={styles.sectionHeader}>
      <Text style={styles.sectionHeaderText}>{title}</Text>
    </View>
  );
});
SectionHeader.displayName = "SectionHeader";

const DeaconEdits = () => {
  const styles = useStyles();
  const t = useTheme();
  const tabBarInset = useTabBarInset();
  const user = getAuth().currentUser;

  // Hold every Firestore read until the drawer/stack transition has finished
  // animating — the listeners below would otherwise stall it mid-slide.
  const ready = useAfterInteractions();

  const [currentChurch, setCurrentChurch] = useState(null);
  // The church whose deacon snapshot has actually delivered. Without this the
  // screen flashes "No deacons found." in the gap between `currentChurch`
  // resolving and the church listener re-attaching for it.
  const [loadedChurch, setLoadedChurch] = useState(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [deacons, setDeacons] = useState([]);
  const [selectedDeacon, setSelectedDeacon] = useState(null);
  const [modalVisible, setModalVisible] = useState(false);
  const [isLoadingDeacons, setIsLoadingDeacons] = useState(true);
  const [userDataLoading, setUserDataLoading] = useState(true);
  const [syncModalVisible, setSyncModalVisible] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  // The TextInput below stays bound to `searchQuery` so the caret never lags.
  // Everything that describes the *result* of the search reads `search`, which
  // trails by a render under fast typing instead of re-grouping the whole roster
  // and re-rendering every mounted cell on each keystroke. Both section memos
  // below are keyed on it.
  const search = useDeferredSearch(searchQuery);

  // Attendance mode
  const [attendanceMode, setAttendanceMode] = useState(false);
  const [reliableUids, setReliableUids] = useState(() => new Set());
  const [attendanceData, setAttendanceData] = useState({}); // uid -> { unavailableWeeks, switched_weeks }
  const [pillModal, setPillModal] = useState({ visible: false, type: null, deacon: null });

  const sectionListRef = useRef(null);
  const deaconsListenerRef = useRef(null);
  const userListenerRef = useRef(null);
  // uid -> user doc (or null for uids that have no users doc, e.g. children and
  // manually-created deacons). Memoised across snapshots so a write to
  // churches/{id} does not re-read every deacon's user doc again.
  const userDocsRef = useRef(new Map());
  const attendanceListenersRef = useRef([]);
  // Coalesced attendance updates: several chunk listeners delivering in the same
  // tick produce one setState, not one each.
  const pendingAttendance = useRef(null);
  const pendingAttendanceFlush = useRef(null);
  const searchInputRef = useRef(null);
  const keyboardOffset = useRef(new Animated.Value(0)).current;

  // Keyboard animation
  useEffect(() => {
    const showEvent = Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow";
    const hideEvent = Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide";
    const showSub = Keyboard.addListener(showEvent, (e) => {
      Animated.timing(keyboardOffset, {
        toValue: e.endCoordinates.height,
        duration: Platform.OS === "ios" ? e.duration || 250 : 200,
        useNativeDriver: false,
      }).start();
    });
    const hideSub = Keyboard.addListener(hideEvent, (e) => {
      Animated.timing(keyboardOffset, {
        toValue: 0,
        duration: Platform.OS === "ios" ? e.duration || 250 : 200,
        useNativeDriver: false,
      }).start();
    });
    return () => { showSub.remove(); hideSub.remove(); };
  }, [keyboardOffset]);

  // User listener
  useEffect(() => {
    if (!ready) return;
    if (!user?.uid) { setUserDataLoading(false); return; }
    if (userListenerRef.current) { userListenerRef.current(); userListenerRef.current = null; }
    userListenerRef.current = onSnapshot(
      firestoreDoc(getFirestore(), "users", user.uid),
      (doc) => {
        if (doc.exists) {
          const newChurch = doc.data()?.church || null;
          if (newChurch !== currentChurch) setCurrentChurch(newChurch);
        }
        setUserDataLoading(false);
      },
      () => setUserDataLoading(false)
    );
    return () => { if (userListenerRef.current) { userListenerRef.current(); userListenerRef.current = null; } };
  }, [user?.uid, ready]);

  // Read the user docs for a set of uids in chunks rather than one request per
  // deacon, and only for uids we have not already read. The chunking itself lives
  // in utils/firestoreBatch.js so the chunk size is defined once for the whole app;
  // the memoization and the "record the misses" behaviour stay here.
  const loadUserDocs = useCallback(async (uids) => {
    const missing = uids.filter((uid) => uid && !userDocsRef.current.has(uid));
    if (missing.length === 0) return userDocsRef.current;

    const fetched = await getDocsByIds("users", missing);
    // getDocsByIds already reports misses as null, so this copies both hits and
    // misses across — without the misses, every church write would retry them.
    fetched.forEach((value, uid) => userDocsRef.current.set(uid, value));

    return userDocsRef.current;
  }, []);

  // Process deacon list
  const processDeaconList = useCallback(async (deaconList, churchData) => {
    try {
      const userDocs = await loadUserDocs(deaconList.map((d) => d.uid));

      // Zero-cost avatar priming: these docs carry photoURL, so no Storage
      // round-trip is needed for anybody who has uploaded a picture.
      avatarCache.primeMany([...userDocs.values()].filter(Boolean));

      const withPhone = deaconList.map((deacon) => {
        const userData = deacon.uid ? userDocs.get(deacon.uid) : null;
        return {
          ...deacon,
          phone: userData ? userData.phone || userData.number || "Not provided" : "Not provided",
          // Carried through from the same batched user docs we just read for the
          // phone. These fields live on those documents, and this pass used to
          // discard them — which is why attendance mode had to open its own
          // listener per deacon just to fetch data already sitting in memory.
          // Seeding them here means attendance mode paints instantly on toggle
          // instead of popping in one row at a time.
          unavailableWeeks: userData?.unavailableWeeks || [],
          switched_weeks: userData?.switched_weeks || [],
        };
      });

      // Sort on a precomputed key rather than lowercasing `name` in place and
      // then restoring it from `deaconList.find(...)` — that restore pass was a
      // linear scan per deacon, so O(n²) every time the church doc changed.
      // Unlike the admin rosters this one was NOT dead code: it genuinely put the
      // display name back after the sort clobbered it. The key keeps that
      // trimmed-sort / raw-display behaviour exactly.
      const sorted = withPhone
        .map((d) => {
          const name = String(d.name ?? "");
          const uid = String(d.uid ?? "");
          return { item: { ...d, name }, key: name.trim().toLowerCase(), uid };
        })
        .sort(
          (a, b) =>
            a.key.localeCompare(b.key) ||
            (a.uid < b.uid ? -1 : a.uid > b.uid ? 1 : 0)
        )
        .map((entry) => entry.item);

      setDeacons(sorted);
    } catch (err) {
      console.error("Error processing deacons:", err);
    }
  }, [loadUserDocs]);

  // Build sections.
  //
  // Derived with useMemo, not state-in-an-effect. An effect runs *after* the
  // render that set `deacons`, so in that first frame `deacons` was full while
  // `sections` was still [] — and the "No deacons found." branch below painted
  // before the effect caught up. Deriving it keeps the two consistent within a
  // single render. (attendanceSections below was already derived this way.)
  const sections = useMemo(() => {
    if (deacons.length === 0) return [];
    const filtered = search.active
      ? deacons.filter((d) => (d.name || "").toLowerCase().includes(search.lower))
      : deacons;
    const grouped = filtered.reduce((acc, d) => {
      const c = (d.name || "").charAt(0).toUpperCase();
      const key = /^[A-Z]$/.test(c) ? c : "#";
      if (!acc[key]) acc[key] = [];
      acc[key].push(d);
      return acc;
    }, {});
    return Object.keys(grouped)
      .sort((a, b) => a === "#" ? 1 : b === "#" ? -1 : a.localeCompare(b))
      .map((title) => ({ title, data: grouped[title] }));
  }, [deacons, search]);

  // Church / deacons listener
  useEffect(() => {
    if (!ready) return;
    if (deaconsListenerRef.current) { deaconsListenerRef.current(); deaconsListenerRef.current = null; }
    // A different church means a different set of people — drop the memoised
    // user docs so they are re-read for the new roster.
    userDocsRef.current = new Map();
    if (!currentChurch) { setDeacons([]); setLoadedChurch(null); setIsLoadingDeacons(false); return; }
    setIsLoadingDeacons(true);
    deaconsListenerRef.current = onSnapshot(
      firestoreDoc(getFirestore(), "churches", currentChurch),
      async (doc) => {
        if (doc.exists) {
          const churchData = doc.data();
          setReliableUids(new Set(churchData.reliableUids || []));
          const deaconData = (churchData.deacons || []).map((d) => ({ ...d, churchId: currentChurch }));
          await processDeaconList(deaconData, churchData);
        } else {
          setDeacons([]);
        }
        setLoadedChurch(currentChurch);
        setIsLoadingDeacons(false);
      },
      (err) => {
        console.error("Listener error:", err);
        Alert.alert("Error", "Failed to fetch deacons.");
        setLoadedChurch(currentChurch);
        setIsLoadingDeacons(false);
      }
    );
    return () => { if (deaconsListenerRef.current) { deaconsListenerRef.current(); deaconsListenerRef.current = null; } };
  }, [currentChurch, processDeaconList, ready]);

  // Profile pictures are handled entirely by <Avatar> + avatarCache, primed
  // for free from the batched user docs in processDeaconList.

  const attendanceUids = useMemo(
    () => deacons.map((d) => d.uid).filter(Boolean),
    [deacons]
  );
  /**
   * A stable identity for "which deacons the attendance listeners cover".
   *
   * The effect below used to depend on `deacons` directly, and `setDeacons` hands
   * it a fresh array on every churches/{id} snapshot — so any unrelated write to
   * the church document tore down and re-attached every attendance listener while
   * the mode was open. Depending on the sorted uid list as a string means
   * re-attaching happens only when the membership actually changes. The effect
   * still closes over `attendanceUids`, which is safe precisely because it only
   * re-runs when this key says the contents differ.
   */
  const attendanceUidsKey = useMemo(
    () => attendanceUids.slice().sort().join(","),
    [attendanceUids]
  );

  /**
   * Attendance data listeners — only while the mode is active.
   *
   * This used to attach one `onSnapshot` per deacon, each calling
   * `setAttendanceData` directly. Every one of the N deliveries rebuilt all N
   * objects in `deaconsWithAttendance`, which broke `AttendanceCard`'s memo for
   * every row — so entering attendance mode on a 60-deacon church cost on the
   * order of N² card renders, each mounting three `useState`s and an
   * `Animated.Value` and running the recency filter twice.
   *
   * Now: one listener per chunk of 30 uids (60 deacons → 2 listeners), and
   * deliveries are coalesced into a single `setAttendanceData` per tick using the
   * pending-ref pattern from SundaySchoolAttendance.js:402-441.
   *
   * The rows are already seeded from the batched user docs in `processDeaconList`,
   * so this is purely about staying live — nothing here gates first paint.
   */
  useEffect(() => {
    if (!ready) return;

    attendanceListenersRef.current.forEach((u) => u());
    attendanceListenersRef.current = [];

    if (!attendanceMode || attendanceUids.length === 0) return;
    const uids = attendanceUids;

    const flush = () => {
      pendingAttendanceFlush.current = null;
      const pending = pendingAttendance.current;
      pendingAttendance.current = null;
      if (!pending) return;
      setAttendanceData((prev) => ({ ...prev, ...pending }));
    };

    const unsub = watchDocsByIds("users", uids, {
      onDocs: (docs) => {
        if (docs.length === 0) return;
        const pending = pendingAttendance.current || (pendingAttendance.current = {});
        for (const data of docs) {
          avatarCache.primeFromUser(data);
          pending[data.uid] = {
            unavailableWeeks: data.unavailableWeeks || [],
            switched_weeks: data.switched_weeks || [],
          };
        }
        // One setState per tick no matter how many chunks land together.
        if (!pendingAttendanceFlush.current) {
          pendingAttendanceFlush.current = setTimeout(flush, 0);
        }
      },
    });

    attendanceListenersRef.current = [unsub];
    return () => {
      unsub();
      attendanceListenersRef.current = [];
      if (pendingAttendanceFlush.current) {
        clearTimeout(pendingAttendanceFlush.current);
        pendingAttendanceFlush.current = null;
      }
      pendingAttendance.current = null;
    };
  }, [attendanceMode, attendanceUidsKey, ready]);

  const openEditModal = useCallback((deacon) => {
    if (!deacon?.uid) return;
    ReactNativeHapticFeedback.trigger("impactLight", hapticOptions);
    setSelectedDeacon(deacon);
    setModalVisible(true);
  }, []);

  const handleCancel = () => {
    ReactNativeHapticFeedback.trigger("impactLight", hapticOptions);
    setModalVisible(false);
    setSelectedDeacon(null);
  };

  const scrollToSection = (letter) => {
    // `activeSections`, not `sections`: in attendance mode the list renders
    // attendanceSections, and AlphabetIndexBar's availableLetters comes from
    // activeSections too. Indexing `sections` happened to agree because both
    // group the same deacons under the same letters, but it was resolving an
    // index against a different array than the one being scrolled.
    const idx = activeSections.findIndex((s) => s.title === letter);
    if (idx < 0 || !sectionListRef.current) return;
    sectionListRef.current.scrollToLocation({
      // itemIndex 0 is the section header's own slot. It used to be 1, which
      // targets data item 0 and only lands on the header because sticky-header
      // handling subtracts the header's height back off — which in turn needed
      // the header's frame to be known. 0 addresses it directly.
      sectionIndex: idx, itemIndex: 0, animated: false, viewPosition: 0, viewOffset: 0,
    });
  };

  /**
   * Row heights differ between the two modes, so the layout is rebuilt when the
   * mode flips. `useMemo` rather than `useCallback` deliberately: the factory
   * instance owns a prefix-table cache, and a fresh instance is what forces that
   * table to be rebuilt with the other mode's row height instead of reused.
   */
  const getItemLayout = useMemo(
    () =>
      makeSectionListGetItemLayout({
        getItemHeight: () => (attendanceMode ? ATT_CARD_H : DEACON_ROW_H),
        getSectionHeaderHeight: () => HDR_H,
      }),
    [attendanceMode]
  );

  const onRefresh = useCallback(async () => {
    setIsRefreshing(true);
    try {
      if (user?.uid) {
        // A manual refresh is the one place we do want to re-read user docs.
        userDocsRef.current = new Map();
        const doc = await getDoc(firestoreDoc(getFirestore(), "users", user.uid));
        if (doc.exists) {
          const church = doc.data()?.church || null;
          if (church !== currentChurch) {
            setCurrentChurch(church);
          } else if (church) {
            const cDoc = await getDoc(firestoreDoc(getFirestore(), "churches", church));
            if (cDoc.exists) await processDeaconList(cDoc.data().deacons || [], cDoc.data());
          }
        }
      }
    } catch { Alert.alert("Error", "Failed to refresh."); }
    finally { setIsRefreshing(false); }
  }, [user?.uid, currentChurch, processDeaconList]);

  // Built once per refresh state rather than once per render. As a JSX literal
  // inline on the list this was a fresh element every time, and SectionList is a
  // PureComponent — one changed prop identity re-renders every mounted cell. That
  // is the same thing the `extraData` note below is about.
  const refreshControl = useMemo(
    () => (
      <RefreshControl
        refreshing={isRefreshing}
        onRefresh={onRefresh}
        tintColor={t.accent}
        colors={[t.accent]}
      />
    ),
    [isRefreshing, onRefresh, t]
  );

  /**
   * Merge live attendance data into the deacon objects, and precompute the two
   * "recent" counts the card displays.
   *
   * Two things matter here:
   *
   *  - Rows with no live update keep their *existing object identity*, so
   *    `AttendanceCard`'s memo actually holds for them. The old version spread
   *    every deacon into a new object on every change, which guaranteed a full
   *    re-render of every mounted card.
   *  - The recency filter runs once per deacon here rather than twice per card per
   *    render. The cutoff is computed once per pass — deliberately not at module
   *    scope, which would freeze the 12-week window at app launch and stop it
   *    advancing across midnight in a long-running session.
   */
  const deaconsWithAttendance = useMemo(() => {
    const cutoff = sortableCutoffWeeksAgo(RECENT_WEEKS);
    const countRecent = (dates) => {
      if (!Array.isArray(dates)) return 0;
      let n = 0;
      for (const d of dates) if (dateKeyToSortable(d) >= cutoff) n += 1;
      return n;
    };

    return deacons.map((d) => {
      const live = attendanceData[d.uid];
      const unavailableWeeks = live ? live.unavailableWeeks : d.unavailableWeeks || [];
      const switched_weeks = live ? live.switched_weeks : d.switched_weeks || [];
      return {
        ...d,
        unavailableWeeks,
        switched_weeks,
        recentUnavailableCount: countRecent(unavailableWeeks),
        // All-time, not windowed — the cutoff above is for unavailability only.
        switchedCount: Array.isArray(switched_weeks) ? switched_weeks.length : 0,
      };
    });
  }, [deacons, attendanceData]);

  // Build sections for attendance mode (same structure, different data)
  const attendanceSections = useMemo(() => {
    const filtered = search.active
      ? deaconsWithAttendance.filter((d) => (d.name || "").toLowerCase().includes(search.lower))
      : deaconsWithAttendance;
    const grouped = filtered.reduce((acc, d) => {
      const c = (d.name || "").charAt(0).toUpperCase();
      const key = /^[A-Z]$/.test(c) ? c : "#";
      if (!acc[key]) acc[key] = [];
      acc[key].push(d);
      return acc;
    }, {});
    return Object.keys(grouped)
      .sort((a, b) => a === "#" ? 1 : b === "#" ? -1 : a.localeCompare(b))
      .map((title) => ({ title, data: grouped[title] }));
  }, [deaconsWithAttendance, search]);

  const activeSections = attendanceMode ? attendanceSections : sections;

  // AlphabetIndexBar takes this as an array prop, so building it inline in the JSX
  // gave it a new identity every render and defeated its memoization.
  const availableLetters = useMemo(
    () => activeSections.map((s) => s.title),
    [activeSections]
  );

  const renderSectionHeader = useCallback(
    ({ section: { title } }) => <SectionHeader title={title} />,
    []
  );

  // ── Walkthrough ──────────────────────────────────────────────────────────
  const navigation = useNavigation();
  const tourRefs = useRef(Object.fromEntries(TOUR_TARGETS.map((k) => [k, React.createRef()]))).current;
  const tour = useFirstVisitTour(
    "tour:editDeacons:v1",
    ready && !isLoadingDeacons && activeSections.length > 0
  );
  // The first row is the one the tour points at, whichever mode is showing.
  const tourFirstUid = activeSections[0]?.data?.[0]?.uid;
  // Attendance mode as it was before the tour switched it on.
  const modeBeforeTour = useRef(null);

  useLayoutEffect(() => {
    navigation.setOptions({
      headerRight: () => (
        <View style={styles.navHeaderButtons}>
          <TourHelpButton ref={tourRefs.help} onPress={tour.start} />
          <UnavailableAlertsBell />
        </View>
      ),
    });
  }, [navigation, tour.start, tourRefs, styles]);

  const listToTop = useCallback(async () => {
    try {
      sectionListRef.current?.scrollToLocation({ sectionIndex: 0, itemIndex: 0, viewOffset: 0, animated: true });
    } catch {}
  }, []);

  const setModeForTour = useCallback(
    (on) => async () => {
      if (modeBeforeTour.current === null) modeBeforeTour.current = attendanceMode;
      setAttendanceMode(on);
      await listToTop();
      // Attendance cards load their counts after the switch.
      await pause(on ? 700 : 300);
    },
    [attendanceMode, listToTop]
  );

  const tourSteps = useMemo(
    () => [
      {
        title: "Welcome to Edit Deacons",
        body: "Every deacon and child server in your church, A to Z. This tour shows how to manage them. You can replay it any time with the ? button.",
        before: setModeForTour(false),
      },
      {
        target: tourRefs.row,
        radius: 14,
        title: "Edit a profile",
        body: "Tap anyone to open their profile and change details like age, phone, rank and experience.",
      },
      {
        target: tourRefs.search,
        radius: 10,
        title: "Find someone fast",
        body: "Search by name. The list filters as you type.",
      },
      {
        target: tourRefs.letters,
        radius: 8,
        title: "Jump by letter",
        body: "Tap or drag along the letters to jump straight to that part of the list.",
      },
      {
        target: tourRefs.sync,
        radius: 10,
        title: "Sync",
        body: "Checks every deacon account and child profile against the roster and the upcoming schedules, and fixes anyone missing or out of date. Run it after adding new deacons or if someone isn't showing up.",
      },
      {
        target: tourRefs.attendance,
        radius: 10,
        title: "Attendance mode",
        body: "Switches the list to an attendance view for the last 12 weeks, where you can also tune how each person is scheduled. Let's turn it on.",
      },
      {
        target: tourRefs.pills,
        radius: 20,
        title: "Unavailable and switched",
        body: "How many times they marked themselves unavailable in the last 12 weeks, and how many times an admin switched them off a schedule. Tap a pill to see the dates.",
        before: setModeForTour(true),
      },
      {
        target: tourRefs.sliders,
        radius: 8,
        title: "Experience and frequency",
        body: "Experience is how seasoned they are; it matters most for Gospel, Water and Wine. Frequency is how often they're scheduled: higher means more often. Nothing changes until you tap Save.",
      },
      {
        target: tourRefs.rank,
        radius: 13,
        title: "Rank",
        body: "Chanter, Reader, Subdeacon or Deacon. Rank decides who can read what: chanters aren't given the Epistles, Praxis or Gospel.",
      },
      {
        target: tourRefs.reliable,
        radius: 10,
        title: "Reliable",
        body: "Turn this on for people you can count on to step in. Replacement suggestions draw from reliable people first.",
      },
      {
        target: tourRefs.save,
        radius: 8,
        title: "Save",
        body: "Saves the sliders. A frequency change also applies to the rest of their family.",
      },
      {
        target: tourRefs.help,
        radius: 20,
        title: "That's it",
        body: "Tap ? any time to replay this tour.",
        cleanup: async () => {
          if (modeBeforeTour.current !== null) setAttendanceMode(modeBeforeTour.current);
          modeBeforeTour.current = null;
        },
      },
    ],
    [tourRefs, setModeForTour]
  );

  const openPillModal = useCallback(
    (type, deacon) => setPillModal({ visible: true, type, deacon }),
    []
  );

  const renderDeacon = useCallback(
    ({ item }) =>
      attendanceMode ? (
        <AttendanceCard
          deacon={item}
          reliable={reliableUids.has(item.uid)}
          onPillPress={openPillModal}
          onProfilePress={openEditModal}
          tourRefs={item.uid === tourFirstUid ? tourRefs : undefined}
        />
      ) : (
        <DeaconRow
          item={item}
          onPress={openEditModal}
          tourRef={item.uid === tourFirstUid ? tourRefs.row : undefined}
        />
      ),
    [attendanceMode, openPillModal, openEditModal, reliableUids, tourFirstUid, tourRefs]
  );

  const keyExtractor = useCallback((item) => item.uid, []);

  // Also hold the skeleton while `currentChurch` is known but its deacon
  // snapshot has not landed yet, otherwise "No deacons found." flashes in the
  // frame between the user doc resolving and the church listener re-attaching.
  if (
    !ready ||
    userDataLoading ||
    isLoadingDeacons ||
    (currentChurch && loadedChurch !== currentChurch)
  ) {
    return (
      <SkeletonScreen
        variant="personCards"
        count={8}
        showHeader={false}
        rowLines={3}
        paddingHorizontal={paddingHorizontal}
        paddingTop={20}
        // Matches listContainer's inset for the alphabet index bar.
        bodyStyle={{ paddingRight: 32 }}
        header={
          <View style={styles.pageHeader}>
            <Text style={styles.pageTitle}>Deacons</Text>
          </View>
        }
      />
    );
  }

  if (!currentChurch) {
    return (
      <View style={styles.centered}>
        <Text style={[styles.errorText, { fontSize: 18 * scale }]}>No Church Selected</Text>
        <Text style={[styles.errorSubtext, { fontSize: 14 * scale }]}>Please select a church in your profile settings.</Text>
      </View>
    );
  }

  return (
    <View style={[styles.container, { paddingHorizontal }]}>
      {/* Header */}
      <View style={styles.pageHeader}>
        <Text style={styles.pageTitle}>Deacons</Text>
        <View style={styles.headerButtons}>
          <TouchableOpacity
            ref={tourRefs.attendance}
            style={[styles.headerBtn, attendanceMode && styles.headerBtnActive]}
            onPress={() => {
              ReactNativeHapticFeedback.trigger("impactLight", hapticOptions);
              setAttendanceMode((v) => !v);
            }}
            activeOpacity={0.7}
          >
            <Ionicons
              name="bar-chart-outline"
              size={15}
              color={attendanceMode ? t.onAccent : t.warningText}
            />
            <Text style={[styles.headerBtnText, { color: attendanceMode ? t.onAccent : t.warningText }, attendanceMode && { color: t.onAccent }]}>
              Attendance
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            ref={tourRefs.sync}
            style={styles.headerBtn}
            onPress={() => setSyncModalVisible(true)}
            activeOpacity={0.7}
          >
            <Ionicons name="sync" size={15} color={t.accent} />
            <Text style={[styles.headerBtnText, { color: t.accent }]}>Sync</Text>
          </TouchableOpacity>
        </View>
      </View>

      {/* Mode label */}
      {attendanceMode && (
        <View style={styles.modeBanner}>
          <Ionicons name="bar-chart-outline" size={13} color={t.warningText} />
          <Text style={styles.modeBannerText}>Attendance Monitor — last 12 weeks</Text>
        </View>
      )}

      {activeSections.length === 0 ? (
        <ScrollView
          refreshControl={<RefreshControl refreshing={isRefreshing} onRefresh={onRefresh} tintColor={t.accent} colors={[t.accent]} />}
          contentContainerStyle={styles.centered}
        >
          <Text style={[styles.noData, { fontSize: 16 * scale }]}>
            {search.active ? "No deacons match your search." : "No deacons found."}
          </Text>
          <Text style={[styles.noDataSubtext, { fontSize: 14 * scale }]}>
            {search.active ? "Try a different name." : "Pull down to refresh"}
          </Text>
        </ScrollView>
      ) : (
        <View style={styles.listWrapper}>
          <SectionList
            ref={sectionListRef}
            sections={activeSections}
            renderItem={renderDeacon}
            renderSectionHeader={renderSectionHeader}
            keyExtractor={keyExtractor}
            contentContainerStyle={[styles.listContainer, { paddingBottom: 110 + tabBarInset }]}
            showsVerticalScrollIndicator={false}
            stickySectionHeadersEnabled={true}
            {...LIST_PERF}
            // Deliberately no `removeClippedSubviews`, even on Android: the
            // attendance cards carry Animated transforms and clipping them risks
            // the same blanking class it caused on iOS elsewhere.
            //
            // Also deliberately no `extraData`. It was `[attendanceData,
            // attendanceMode]` — a fresh array literal every render, so
            // SectionList's PureComponent bail-out could never hold — and it had no
            // job either way, since `activeSections` is already a new array
            // whenever the attendance data changes.
            //
            // Both row types are a fixed height, so the offset of any letter is
            // known without having rendered it. This is what makes the A-Z bar
            // land instantly instead of failing: there used to be a no-op
            // onScrollToIndexFailed here, which meant tapping a far letter did
            // nothing at all. That handler is unreachable once getItemLayout is
            // set (VirtualizedList guards the whole failure path on it), so it is
            // gone rather than kept as a silent catch-all.
            getItemLayout={getItemLayout}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="interactive"
            refreshControl={refreshControl}
          />
          {/* Gated on the deferred value so the bar and the list change together. */}
          {!search.active && (
            <View ref={tourRefs.letters} collapsable={false} style={{ position: "absolute", top: 100 * scale, right: 0, width: 30 }}>
              <AlphabetIndexBar
                onLetterChange={scrollToSection}
                availableLetters={availableLetters}
              />
            </View>
          )}
        </View>
      )}

      {/* Floating search bar */}
      <Animated.View
        style={[styles.floatingBarWrapper, { bottom: floatingBottom((Platform.OS === "ios" ? 28 : 16), tabBarInset) }, { transform: [{ translateY: Animated.multiply(keyboardOffset, -1) }] }]}
        pointerEvents="box-none"
      >
        {(() => {
          const inner = (
            <View style={styles.floatingInner}>
              <View ref={tourRefs.search} collapsable={false} style={styles.searchContainer}>
                <Ionicons name="search" size={16} color={t.textSecondary} style={styles.searchIcon} />
                <TextInput
                  ref={searchInputRef}
                  style={styles.searchBar}
                  placeholder="Search deacons"
                  placeholderTextColor={t.placeholder}
                  keyboardAppearance={t.keyboardAppearance}
                  value={searchQuery}
                  onChangeText={setSearchQuery}
                  autoCorrect={false}
                  autoCapitalize="none"
                  returnKeyType="search"
                  clearButtonMode="while-editing"
                />
              </View>
            </View>
          );
          return t.glass ? (
            <GlassSurface style={styles.floatingBlur}>{inner}</GlassSurface>
          ) : (
            <BlurView tint={t.blurTint} intensity={80} style={styles.floatingBlur}>
              {inner}
            </BlurView>
          );
        })()}
      </Animated.View>

      <SpotlightTour visible={tour.visible} steps={tourSteps} onClose={tour.close} />

      {/* Standard edit modal */}
      {selectedDeacon && (
        <IndividualProfile
          userId={selectedDeacon.uid}
          show={modalVisible}
          onClose={handleCancel}
          church={currentChurch}
          week=""
          family=""
          url=""
        />
      )}

      <DeaconSyncModal
        visible={syncModalVisible}
        onClose={() => setSyncModalVisible(false)}
        churchId={currentChurch}
      />

      {/* Pill detail modal */}
      <PillModal
        visible={pillModal.visible}
        type={pillModal.type}
        deacon={pillModal.deacon}
        onClose={() => setPillModal({ visible: false, type: null, deacon: null })}
      />
    </View>
  );
};

// ─── Attendance card styles ───────────────────────────────────────────────────
const useAStyles = makeStyles((t) => ({
  card: {
    backgroundColor: t.surface,
    borderRadius: 12,
    marginBottom: 8,
    borderWidth: 1,
    borderColor: t.border,
    overflow: "hidden",
  },
  topRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 12,
    paddingTop: 10,
    paddingBottom: 8,
  },
  avatar: {
    width: 36,
    height: 36,
    borderRadius: 18,
    marginRight: 10,
  },
  nameBlock: {
    flex: 1,
  },
  name: {
    fontSize: 14,
    lineHeight: CARD_NAME_LINE,
    fontWeight: "600",
    color: t.text,
    marginBottom: 4,
  },
  pillRow: {
    flexDirection: "row",
    alignSelf: "flex-start", // hug the pills, so the tour's cutout does too
    gap: 6,
  },
  pill: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 3,
    height: PILL_H,
    paddingHorizontal: 8,
    borderRadius: 20,
    borderWidth: 1,
  },
  pillText: {
    fontSize: 11,
    fontWeight: "600",
  },
  controlsRow: {
    height: CONTROLS_ROW_H,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  rankChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    height: 26,
    paddingHorizontal: 10,
    borderRadius: 13,
    backgroundColor: t.accentFill,
    flexShrink: 1,
  },
  rankText: { color: t.accentText, fontSize: 12, fontWeight: "600" },
  reliableRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  reliableLabel: { color: t.textSecondary, fontSize: 12, fontWeight: "600" },
  reliableSwitch: { transform: [{ scale: 0.8 }] },
  sliderBlock: {
    borderTopWidth: 1,
    borderTopColor: t.border,
    paddingHorizontal: 12,
    paddingTop: 6,
    paddingBottom: 8,
  },
  sliderRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 0,
  },
  sliderLabel: {
    fontSize: 11,
    lineHeight: SLIDER_LABEL_LINE,
    fontWeight: "500",
    color: t.textTertiary,
  },
  sliderValue: {
    fontSize: 11,
    lineHeight: SLIDER_LABEL_LINE,
    fontWeight: "600",
    color: t.text,
  },
  slider: {
    width: "100%",
    height: 28,
    marginBottom: 0,
  },
  // Height pinned rather than derived from padding: this button swaps its Text
  // for an ActivityIndicator while saving, and a "small" spinner is taller than
  // a 13pt line — so the card used to grow a few px mid-save.
  saveBtn: {
    backgroundColor: t.accent,
    borderRadius: 8,
    height: SAVE_BTN_H,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 4,
  },
  saveBtnText: {
    color: t.onAccent,
    fontSize: 13,
    lineHeight: SAVE_BTN_TEXT_LINE,
    fontWeight: "600",
  },
}));

// ─── Pill modal styles ────────────────────────────────────────────────────────
const usePmStyles = makeStyles((t) => ({
  overlay: {
    flex: 1,
    backgroundColor: t.overlay,
    justifyContent: "flex-end",
  },
  dismissArea: {
    flex: 1,
  },
  sheet: {
    height: height * 0.5,
    backgroundColor: t.surface,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    borderWidth: 1,
    borderColor: t.border,
    overflow: "hidden",
  },
  handle: {
    width: 36,
    height: 4,
    borderRadius: 2,
    backgroundColor: t.isDark ? "rgba(255,255,255,0.2)" : "rgba(60,60,67,0.3)",
    alignSelf: "center",
    marginTop: 10,
    marginBottom: 4,
  },
  header: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingHorizontal: 18,
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderBottomColor: t.border,
  },
  headerLeft: { flexDirection: "row", alignItems: "center", gap: 8 },
  title: { fontSize: 17, fontWeight: "600", color: t.text },
  closeBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: t.fill,
    alignItems: "center",
    justifyContent: "center",
  },
  closeX: { color: t.textSecondary, fontSize: 20, fontWeight: "300", marginTop: -1 },
  subtitleRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 18,
    paddingTop: 10,
    paddingBottom: 6,
  },
  subtitle: { fontSize: 13, color: t.textTertiary },
  countBadge: {
    borderRadius: 8,
    borderWidth: 1,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  countText: { fontSize: 12, fontWeight: "600" },
  list: { flex: 1 },
  // Hoisted out of the JSX, where it was a fresh object literal every render.
  listContent: { paddingBottom: 16 },
  empty: {
    color: t.textTertiary,
    fontSize: 14,
    textAlign: "center",
    paddingVertical: 40,
  },
  dateRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 18,
    paddingVertical: 13,
    gap: 10,
  },
  dot: { width: 7, height: 7, borderRadius: 3.5 },
  dateText: { flex: 1, fontSize: 14, color: t.isDark ? "rgba(255,255,255,0.85)" : t.text },
  dateTextOld: { color: t.textTertiary },
  recentBadge: {
    borderRadius: 6,
    borderWidth: 1,
    paddingHorizontal: 7,
    paddingVertical: 2,
  },
  recentText: { fontSize: 11, fontWeight: "600" },
  sep: {
    height: 1,
    backgroundColor: t.fill,
    marginHorizontal: 18,
  },
}));

// ─── Main screen styles ───────────────────────────────────────────────────────
const useStyles = makeStyles((t) => ({
  container: { flex: 1, backgroundColor: t.background, paddingTop: 20 },
  pageHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 12,
  },
  pageTitle: { fontSize: 28, fontWeight: "700", color: t.text },
  headerButtons: { flexDirection: "row", gap: 8 },
  // The navigation header's right side: "?" next to the bell.
  navHeaderButtons: { flexDirection: "row", alignItems: "center" },
  headerBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    backgroundColor: t.fill,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: t.borderStrong,
  },
  headerBtnActive: {
    backgroundColor: "rgba(255,159,10,0.2)",
    borderColor: "rgba(255,159,10,0.35)",
  },
  headerBtnText: { fontSize: 13, fontWeight: "600" },
  modeBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: "rgba(255,159,10,0.1)",
    borderWidth: 1,
    borderColor: "rgba(255,159,10,0.2)",
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    marginBottom: 12,
  },
  modeBannerText: { fontSize: 12, fontWeight: "500", color: t.warningText },
  listWrapper: { flex: 1, position: "relative" },
  listContainer: { paddingBottom: 110, flexGrow: 1, paddingRight: 32 },
  centered: { flex: 1, justifyContent: "center", alignItems: "center", backgroundColor: t.background },
  errorText: { color: t.isDark ? "#ff6b6b" : t.dangerText, marginBottom: 10, textAlign: "center" },
  errorSubtext: { color: t.textSecondary, textAlign: "center", marginBottom: 20 },
  deaconItem: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    backgroundColor: t.surface,
    borderRadius: 14,
    padding: 16 * scale,
    marginBottom: 12 * scale,
    borderWidth: 1,
    borderColor: t.border,
  },
  deaconImageContainer: { marginRight: 14 * scale },
  deaconImage: { width: 48 * scale, height: 48 * scale, borderRadius: 24 * scale },
  deaconInfo: { flex: 1 },
  deaconName: { fontSize: 17 * scale, lineHeight: NAME_LINE * scale, fontWeight: "600", color: t.text },
  deaconDetail: { fontSize: 14 * scale, lineHeight: DETAIL_LINE * scale, color: t.textSecondary, marginTop: 4 * scale },
  noData: { textAlign: "center", color: t.textSecondary, marginTop: 20 },
  noDataSubtext: { textAlign: "center", color: t.textTertiary, marginTop: 10 },
  sectionHeader: { backgroundColor: "transparent", paddingVertical: 8 * scale, paddingHorizontal: 4 },
  sectionHeaderText: { fontSize: 22 * scale, lineHeight: HEADER_LINE * scale, fontWeight: "600", color: t.text },
  floatingBarWrapper: {
    position: "absolute",
    left: 12, right: 12,
    bottom: Platform.OS === "ios" ? 28 : 16,
    borderRadius: 18,
    overflow: "hidden",
    shadowColor: t.shadow,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.35,
    shadowRadius: 12,
    elevation: 8,
  },
  floatingBlur: {
    borderRadius: 18,
    overflow: "hidden",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: t.borderStrong,
    backgroundColor: Platform.OS === "android" ? (t.isDark ? "rgba(28,28,30,0.92)" : "rgba(255,255,255,0.92)") : "transparent",
  },
  floatingInner: { paddingHorizontal: 10, paddingVertical: 10 },
  searchContainer: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: t.fillStrong,
    borderRadius: 10,
    paddingHorizontal: 10,
    height: 38,
  },
  searchIcon: { marginRight: 6 },
  searchBar: { flex: 1, color: t.text, fontSize: 15, paddingVertical: 0 },
}));

export default DeaconEdits;