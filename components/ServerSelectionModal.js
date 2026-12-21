import React, { useState, useMemo, useCallback } from "react";
import {
  View,
  Text,
  TouchableOpacity,
  Modal,
  FlatList,
  TextInput,
} from "react-native";
import Avatar from "./Avatar";
import { makeStyles, useTheme, GlassSurface } from "../theme";
import { LIST_PERF } from "../utils/listConfig";
import { weeksBetween } from "../utils/dateKeys";
import { tempColor } from "../utils/fitScore";

// ===== Date Utility Functions =====
//
// The local `DATE_FORMATS` / `parseDate` pair that used to live here is gone. Both
// of its format constants were the string "MM-DD-YY", so the day-first branch was
// unreachable and everything was parsed month-first anyway — see the note in
// utils/dateKeys.js. `weeksBetween(from, to)` has the same argument order and the
// same null-on-unparseable behaviour as the old `calculateWeeksBetween`.

// Hoisted out of getColorForWeeks, which reallocated this array on every call —
// and it was called once per row per render.
const COLOR_STOPS = [
  { weeks: 0, color: '#ff3b30' },
  { weeks: 1, color: '#ff3b30' },
  { weeks: 2, color: '#ff6b30' },
  { weeks: 3, color: '#ff9500' },
  { weeks: 4, color: '#ffcc00' },
  { weeks: 6, color: '#c7dc00' },
  { weeks: 8, color: '#76d600' },
  { weeks: Infinity, color: '#34c759' },
];

const getColorForWeeks = (weeks) => {
  if (weeks === null || weeks === undefined || weeks < 0) return '#666';
  for (const stop of COLOR_STOPS) {
    if (weeks <= stop.weeks) return stop.color;
  }
  return '#34c759';
};

// The stops are tuned for dark backgrounds; the yellows and light greens wash
// out as text on white, so light mode draws the label in a darker shade.
const LIGHT_MODE_TEXT = {
  '#ff3b30': '#D70015',
  '#ff6b30': '#D9480F',
  '#ff9500': '#C76A00',
  '#ffcc00': '#A37800',
  '#c7dc00': '#7A8700',
  '#76d600': '#4A8A00',
  '#34c759': '#248A3D',
};

const getWeeksDisplayText = (weeks) => {
  if (weeks === null) return 'No data';
  if (weeks < 0) return `Will serve in ${Math.abs(weeks)} week${Math.abs(weeks) === 1 ? '' : 's'}`;
  if (weeks === 0) return 'Serving this week';
  if (weeks === 1) return 'Served 1 week ago';
  return `Served ${weeks} weeks ago`;
};

/**
 * One server row.
 *
 * Everything it displays arrives precomputed. It used to be an inline `renderItem`
 * that ran the week arithmetic, the colour interpolation and the label formatting
 * for every mounted row on every render — including every keystroke in the search
 * box directly above it.
 */
/**
 * How good a pick this person is for the slot (utils/fitScore.js): a short
 * thermometer, red to green, with the reason underneath.
 */
export const FitMeter = React.memo(({ fit, centered = false }) => {
  const styles = useStyles();
  const t = useTheme();
  if (!fit || fit.temp === null || fit.temp === undefined) return null;
  const color = tempColor(fit.temp);
  const textColor = t.isDark ? color : LIGHT_MODE_TEXT[color] ?? color;
  return (
    <View
      style={[styles.fitContainer, centered && styles.fitCentered]}
      accessible
      accessibilityLabel={`Fit: ${fit.label}`}
    >
      <View style={styles.fitTrack}>
        <View
          style={[
            styles.fitFill,
            { width: `${Math.round(Math.max(0.08, Math.min(1, fit.temp)) * 100)}%`, backgroundColor: color },
          ]}
        />
      </View>
      <Text style={[styles.fitLabel, centered && styles.fitLabelCentered, { color: textColor }]} numberOfLines={2}>
        {fit.label}
      </Text>
    </View>
  );
});
FitMeter.displayName = "FitMeter";

const ServerRow = React.memo(({ server, indicatorColor, displayText, secondaryInfo, fit, onPress }) => {
  const styles = useStyles();
  const t = useTheme();
  const labelColor = t.isDark
    ? indicatorColor
    : LIGHT_MODE_TEXT[indicatorColor] ?? indicatorColor;
  return (
    <TouchableOpacity
      style={styles.modalItemContainer}
      onPress={() => onPress(server)}
      activeOpacity={0.7}
    >
      <View style={styles.modalItemContent}>
        <View style={styles.profilePicContainer}>
          <Avatar
            uid={server.uid}
            user={server}
            size={42}
            borderRadius={21}
            style={styles.profilePic}
            showBorder={false}
          />
          <View style={[styles.statusIndicator, { backgroundColor: indicatorColor }]} />
        </View>
        <View style={styles.serverInfo}>
          <Text style={styles.modalItem}>{server.name}</Text>
          <View style={styles.serveInfoContainer}>
            <Text style={[styles.primaryServeText, { color: labelColor }]}>
              {displayText}
            </Text>
            {secondaryInfo && (
              <Text style={styles.secondaryServeText}>{secondaryInfo}</Text>
            )}
          </View>
        </View>
        <FitMeter fit={fit} />
      </View>
    </TouchableOpacity>
  );
});
ServerRow.displayName = "ServerRow";

// Hoisted: as inline props these were a new identity every render.
const serverKeyExtractor = (item) => item.server.uid;
const Separator = () => {
  const styles = useStyles();
  return <View style={styles.separator} />;
};

/** How long until this server serves again, or null if that isn't worth showing. */
const nextServeLabel = (selectedWeek, nextServeStr) => {
  const weeks = weeksBetween(selectedWeek, nextServeStr);
  if (weeks === null || weeks < 0 || weeks > 8) return null;
  if (weeks === 0) return 'Serving next week';
  if (weeks === 1) return 'Serving in 1 week';
  return `Serving in ${weeks} weeks`;
};

// ===== Component =====

const ServerSelectionModal = ({
  visible,
  onClose,
  onSelect,
  servers = [],
  lastServeData = {},
  nextServeData = {},
  selectedWeek,
  title = "Select Server",
  showNextServe = false,
  // uid -> { temp, label } from utils/fitScore. When given, each row gets a
  // fit meter and the list is ordered best fit first.
  fit = null,
}) => {
  const styles = useStyles();
  const t = useTheme();
  const [query, setQuery] = useState("");

  /**
   * Rows with all their derived display values resolved.
   *
   * Filtering used to happen in the render body (and lowercased `query` once per
   * server rather than once), and the week/colour/label derivation happened inside
   * `renderItem`. Both are now memoized, and the derivation is keyed on the data it
   * actually depends on — so typing only re-filters, it doesn't redo the arithmetic
   * for rows that are already computed.
   */
  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = q
      ? servers.filter((s) => s.name?.toLowerCase().includes(q))
      : servers;

    const mapped = filtered.map((server) => {
      const weeksSinceLastServe = weeksBetween(lastServeData[server.uid], selectedWeek);
      return {
        server,
        fit: fit?.[server.uid] || null,
        indicatorColor: getColorForWeeks(weeksSinceLastServe),
        displayText: getWeeksDisplayText(weeksSinceLastServe),
        secondaryInfo:
          showNextServe && nextServeData[server.uid]
            ? nextServeLabel(selectedWeek, nextServeData[server.uid])
            : null,
      };
    });
    if (!fit) return mapped;
    // Stable: equal temperatures keep the incoming (alphabetical) order, and
    // anyone the meter can't score goes last.
    return mapped
      .map((row, i) => ({ row, i }))
      .sort((a, b) => {
        const ta = a.row.fit?.temp ?? -1;
        const tb = b.row.fit?.temp ?? -1;
        return tb - ta || a.i - b.i;
      })
      .map(({ row }) => row);
  }, [query, servers, lastServeData, nextServeData, selectedWeek, showNextServe, fit]);

  const renderItem = useCallback(
    ({ item }) => (
      <ServerRow
        server={item.server}
        indicatorColor={item.indicatorColor}
        displayText={item.displayText}
        secondaryInfo={item.secondaryInfo}
        fit={item.fit}
        onPress={onSelect}
      />
    ),
    [onSelect]
  );

  const listEmpty = useMemo(
    () => (
      <View style={styles.emptyContainer}>
        <Text style={styles.emptyText}>
          {query.trim() ? `No results for "${query}"` : "No servers available"}
        </Text>
      </View>
    ),
    [query, styles]
  );

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
    >
      <TouchableOpacity
        style={styles.modalOverlay}
        activeOpacity={1}
        onPress={onClose}
      >
        <TouchableOpacity activeOpacity={1} style={styles.modalWrapper}>
          <GlassSurface sheet style={styles.modalContent}>
            {/* Header */}
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>{title}</Text>
              <TouchableOpacity style={styles.modalCloseButton} onPress={onClose}>
                <Text style={styles.modalCloseX}>×</Text>
              </TouchableOpacity>
            </View>

            {/* Search bar */}
            <View style={styles.searchContainer}>
              <Text style={styles.searchIcon}>⌕</Text>
              <TextInput
                style={styles.searchInput}
                placeholder="Search..."
                placeholderTextColor={t.placeholder}
                keyboardAppearance={t.keyboardAppearance}
                value={query}
                onChangeText={setQuery}
                clearButtonMode="while-editing"
                autoCorrect={false}
                autoCapitalize="none"
              />
              {query.length > 0 && (
                <TouchableOpacity onPress={() => setQuery("")} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
                  <Text style={styles.clearBtn}>×</Text>
                </TouchableOpacity>
              )}
            </View>

            {/* List */}
            <FlatList
              {...LIST_PERF}
              data={rows}
              keyExtractor={serverKeyExtractor}
              showsVerticalScrollIndicator={false}
              renderItem={renderItem}
              keyboardShouldPersistTaps="handled"
              ItemSeparatorComponent={Separator}
              ListEmptyComponent={listEmpty}
            />
          </GlassSurface>
        </TouchableOpacity>
      </TouchableOpacity>
    </Modal>
  );
};

const useStyles = makeStyles((t) => ({
  modalOverlay: {
    flex: 1,
    backgroundColor: t.overlay,
    justifyContent: "center",
    alignItems: "center",
  },
  modalWrapper: {
    width: "88%",
    maxHeight: "60%",
  },
  modalContent: {
    backgroundColor: t.isDark ? "#161616" : t.surface,
    borderRadius: 20,
    overflow: "hidden",
    borderWidth: 1,
    borderColor: t.border,
  },
  modalHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingHorizontal: 18,
    paddingVertical: 16,
    borderBottomWidth: 1,
    borderBottomColor: t.border,
  },
  modalTitle: {
    color: t.text,
    fontSize: 17,
    fontWeight: "700",
    letterSpacing: -0.3,
  },
  modalCloseButton: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: t.fill,
    alignItems: "center",
    justifyContent: "center",
  },
  modalCloseX: {
    color: t.textSecondary,
    fontSize: 20,
    fontWeight: "300",
    lineHeight: 22,
  },

  // Search bar
  searchContainer: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: t.fill,
    marginHorizontal: 14,
    marginTop: 12,
    marginBottom: 6,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: t.border,
    paddingHorizontal: 12,
    height: 38,
    gap: 8,
  },
  searchIcon: {
    fontSize: 16,
    color: t.textTertiary,
    marginTop: -1,
  },
  searchInput: {
    flex: 1,
    fontSize: 14,
    color: t.text,
    paddingVertical: 0,
  },
  clearBtn: {
    fontSize: 18,
    color: t.textTertiary,
    fontWeight: "300",
    lineHeight: 20,
  },

  modalItemContainer: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 11,
    paddingHorizontal: 18,
  },
  modalItemContent: {
    flexDirection: "row",
    alignItems: "center",
    flex: 1,
  },
  profilePicContainer: {
    position: "relative",
  },
  profilePic: {
    width: 42,
    height: 42,
    borderRadius: 21,
    backgroundColor: t.surfaceElevated,
  },
  statusIndicator: {
    position: "absolute",
    bottom: -1,
    right: -1,
    width: 13,
    height: 13,
    borderRadius: 7,
    borderWidth: 2,
    borderColor: t.isDark ? "#161616" : t.surface,
  },
  serverInfo: {
    marginLeft: 13,
    flex: 1,
  },
  modalItem: {
    color: t.text,
    fontSize: 15,
    fontWeight: "600",
  },
  serveInfoContainer: {
    marginTop: 2,
  },
  primaryServeText: {
    fontSize: 12,
    marginTop: 1,
    fontWeight: "500",
  },
  secondaryServeText: {
    fontSize: 11,
    marginTop: 1,
    color: t.textTertiary,
    fontWeight: "400",
  },
  fitContainer: {
    width: 104,
    marginLeft: 10,
    alignItems: "flex-end",
  },
  fitCentered: { marginLeft: 0, alignItems: "center", marginTop: 6 },
  fitLabelCentered: { textAlign: "center" },
  fitTrack: {
    width: 64,
    height: 6,
    borderRadius: 3,
    backgroundColor: t.fill,
    overflow: "hidden",
  },
  fitFill: {
    height: 6,
    borderRadius: 3,
  },
  fitLabel: {
    fontSize: 11,
    fontWeight: "600",
    marginTop: 4,
    textAlign: "right",
  },
  separator: {
    height: 1,
    backgroundColor: t.border,
    marginHorizontal: 18,
  },
  emptyContainer: {
    padding: 32,
    alignItems: "center",
  },
  emptyText: {
    color: t.textTertiary,
    fontSize: 14,
  },
}));

export default ServerSelectionModal;