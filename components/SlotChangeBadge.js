/**
 * SlotChangeBadge — marks a slot in Edit Schedule whose occupant was put there
 * after the week was generated: a divider strip along the bottom of the row,
 * "⇄ Replaced Tony · Maged · Dec 13   Details ›". Tapping it explains the
 * change in full: who they replaced, why, who made it and when. The story
 * comes from utils/weekChanges.
 *
 * Render it as the last child of the row's card: it extends over the card's
 * padding so the whole bottom of the card is tappable.
 */
import React, { useState } from "react";
import { View, Text, TouchableOpacity, Modal } from "react-native";
import Icon from "react-native-vector-icons/MaterialCommunityIcons";
import { makeStyles, useTheme, GlassSurface } from "../theme";
import { ACTION_LABELS } from "./ScheduleAuditModal";

const formatWhen = (date) =>
  date
    ? date.toLocaleString(undefined, {
        weekday: "short",
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      })
    : "Just now";

const Row = ({ label, value }) => {
  const styles = useStyles();
  if (!value) return null;
  return (
    <View style={styles.row}>
      <Text style={styles.rowLabel}>{label}</Text>
      <Text style={styles.rowValue}>{value}</Text>
    </View>
  );
};

// Purple sets it apart from the green/orange/red availability statuses on the
// same screen; light mode uses a deeper shade so small text holds contrast.
const lineColor = (t) => (t.isDark ? t.purple : "#8944AB");

// Apple sign-ins without a shared name leave the actor's "name" as a relay
// email; that is noise in a one-line summary, so it is left out there.
const actorFirstName = (actor) => {
  const name = actor?.name || "";
  return !name || name.includes("@") ? null : name.split(" ")[0];
};

const shortDate = (date) =>
  date ? date.toLocaleDateString(undefined, { month: "short", day: "numeric" }) : null;

const SlotChangeBadge = ({ change, personName, tourRef }) => {
  const styles = useStyles();
  const t = useTheme();
  const [open, setOpen] = useState(false);
  if (!change) return null;

  const openDetails = (e) => {
    e?.stopPropagation?.();
    setOpen(true);
  };

  return (
    <>
      <TouchableOpacity
        ref={tourRef}
        style={styles.footer}
        onPress={openDetails}
        activeOpacity={0.6}
        accessibilityRole="button"
        accessibilityLabel={`${personName || "This server"}: ${change.title}. Show details.`}
      >
        <View style={styles.footerLine}>
          <Icon name="swap-horizontal" size={14} color={lineColor(t)} style={styles.lineIcon} />
          <Text style={styles.footerText} numberOfLines={1}>
            <Text style={[styles.footerTitle, { color: lineColor(t) }]}>{change.title}</Text>
            {[actorFirstName(change.actor), shortDate(change.at)]
              .filter(Boolean)
              .map((part) => ` · ${part}`)
              .join("")}
          </Text>
          <Text style={[styles.footerLink, { color: lineColor(t) }]}>Details</Text>
          <Icon name="chevron-right" size={16} color={lineColor(t)} />
        </View>
      </TouchableOpacity>

      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <TouchableOpacity style={styles.overlay} activeOpacity={1} onPress={() => setOpen(false)}>
          <TouchableOpacity activeOpacity={1} style={styles.wrapper}>
            <GlassSurface sheet style={styles.card}>
              <View style={styles.header}>
                <View style={styles.headerIcon}>
                  <Icon name="swap-horizontal" size={18} color={lineColor(t)} />
                </View>
                <View style={styles.headerText}>
                  <Text style={styles.title}>{personName}</Text>
                  <Text style={styles.subtitle}>{change.title}</Text>
                </View>
                <TouchableOpacity style={styles.close} onPress={() => setOpen(false)}>
                  <Text style={styles.closeX}>×</Text>
                </TouchableOpacity>
              </View>

              <Text style={styles.reason}>{change.reason}</Text>

              <View style={styles.rows}>
                <Row label="Replaced" value={change.replaced?.name} />
                <Row label="Originally scheduled" value={change.original?.name} />
                <Row label="Change" value={ACTION_LABELS[change.action] || change.action} />
                <Row label="Made by" value={change.actor?.name} />
                <Row label="When" value={formatWhen(change.at)} />
              </View>
            </GlassSurface>
          </TouchableOpacity>
        </TouchableOpacity>
      </Modal>
    </>
  );
};

const useStyles = makeStyles((t) => ({
  lineIcon: { marginRight: 5 },
  // The tap area bleeds through the row card's padding (18 / 16, listItem in
  // EditSchedule) to its edges. Without that, a tap just below or beside the
  // text lands on the card, which opens the person's profile instead.
  footer: {
    marginTop: 4,
    marginHorizontal: -18,
    marginBottom: -16,
    paddingTop: 8,
    paddingHorizontal: 18,
    paddingBottom: 16,
  },
  footerLine: {
    flexDirection: "row",
    alignItems: "center",
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: t.border,
  },
  footerText: { flex: 1, color: t.textSecondary, fontSize: 13, marginRight: 8 },
  footerTitle: { fontWeight: "600" },
  footerLink: { fontSize: 13, fontWeight: "600" },
  overlay: {
    flex: 1,
    backgroundColor: t.overlay,
    justifyContent: "center",
    alignItems: "center",
  },
  wrapper: { width: "86%" },
  card: {
    backgroundColor: t.isDark ? "#161616" : t.surface,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: t.border,
    padding: 18,
  },
  header: { flexDirection: "row", alignItems: "center" },
  headerIcon: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: t.isDark ? "rgba(191,90,242,0.18)" : "rgba(175,82,222,0.12)",
    alignItems: "center",
    justifyContent: "center",
    marginRight: 12,
  },
  headerText: { flex: 1 },
  title: { color: t.text, fontSize: 17, fontWeight: "700", letterSpacing: -0.3 },
  subtitle: { color: t.textSecondary, fontSize: 13, marginTop: 1 },
  close: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: t.fill,
    alignItems: "center",
    justifyContent: "center",
  },
  closeX: { color: t.textSecondary, fontSize: 20, fontWeight: "300", lineHeight: 22 },
  reason: { color: t.text, fontSize: 15, lineHeight: 21, marginTop: 14 },
  rows: {
    marginTop: 14,
    borderTopWidth: 1,
    borderTopColor: t.border,
    paddingTop: 6,
  },
  row: {
    flexDirection: "row",
    justifyContent: "space-between",
    paddingVertical: 7,
  },
  rowLabel: { color: t.textSecondary, fontSize: 13 },
  rowValue: { color: t.text, fontSize: 13, fontWeight: "600", flexShrink: 1, textAlign: "right", marginLeft: 12 },
}));

export default SlotChangeBadge;
