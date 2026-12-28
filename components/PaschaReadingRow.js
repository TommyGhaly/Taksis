import React from "react";
import { View, Text, StyleSheet, useWindowDimensions } from "react-native";
import PaschaReaders from "./PaschaReaders";
import { makeStyles, useTheme } from "../theme";
import {
  isPsalmSlot, psalmReadersKey, readingColor, readingRowText,
} from "../screens/Pascha/PaschaReadingUtils";

/** Font size and line height at a text size setting. */
export function scaledType(base, fontScale) {
  const fontSize = Math.round(base * fontScale * 10) / 10;
  return { fontSize, lineHeight: Math.ceil(fontSize * 1.3) };
}

/** Whether text is big enough that a row's two halves go one above the other. */
export function useStackedRows(fontScale) {
  return fontScale * useWindowDimensions().fontScale >= 1.4;
}

/** Everyone assigned to a reading, as a list (psalms can have several). */
export function readersOf(row, hourAssignments) {
  if (isPsalmSlot(row.rKey)) return hourAssignments[psalmReadersKey(row)] || [];
  const reader = hourAssignments[row.slotKey];
  return reader ? [reader] : [];
}

/** A reading's name in its color, with the passage under it. */
export const PaschaReadingName = ({ row, hourAssignments, note, fontScale = 1 }) => {
  const s = useStyles();
  const { isDark } = useTheme();
  const text = readingRowText(row, hourAssignments);
  const small = [s.muted, scaledType(13, fontScale)];
  return (
    <>
      <Text style={[s.title, { color: readingColor(row, isDark) }, scaledType(15, fontScale)]}>
        {text.title}
        {text.langTag != null && <Text style={s.lang}>{` (${text.langTag})`}</Text>}
      </Text>
      {!!text.subtitle && <Text style={small}>{text.subtitle}</Text>}
      {!!note && <Text style={small}>{note}</Text>}
    </>
  );
};

/**
 * One reading and who reads it, as every Pascha schedule draws it. At big text
 * sizes the reader goes under the reading. `empty` is the text for a reading
 * with nobody assigned; leave it out to show nothing.
 */
const PaschaReadingRow = ({ row, hourAssignments, readers, empty, emptyStyle, note, fontScale = 1, style }) => {
  const s = useStyles();
  const stacked = useStackedRows(fontScale);
  const people = readers || readersOf(row, hourAssignments);
  return (
    <View style={[s.row, stacked && s.rowStacked, style]}>
      <View style={!stacked && s.reading}>
        <PaschaReadingName row={row} hourAssignments={hourAssignments} note={note} fontScale={fontScale} />
      </View>
      {(people.length > 0 || !!empty) && (
        <PaschaReaders readers={people} empty={empty} fontScale={fontScale} style={!stacked && s.reader}
          textStyle={[s.name, scaledType(15, fontScale)]}
          emptyStyle={[s.muted, emptyStyle, !stacked && s.atEdge]} />
      )}
    </View>
  );
};

const useStyles = makeStyles((t) => ({
  row:        { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 44, paddingVertical: 7,
                borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.isDark ? "rgba(255,255,255,0.1)" : t.border },
  rowStacked: { flexDirection: "column", alignItems: "stretch", gap: 6, paddingVertical: 10 },
  reading:    { flex: 1 },
  title:      { fontWeight: "600" },
  lang:       { fontWeight: "400", color: t.isDark ? "rgba(255,255,255,0.65)" : t.textMuted },
  muted:      { color: t.isDark ? "rgba(255,255,255,0.65)" : t.textMuted },
  // A fixed share of the row, so the readers line up in a column down the card.
  reader:     { width: "50%" },
  name:       { color: t.text },
  atEdge:     { textAlign: "right" },
}));

export default PaschaReadingRow;
