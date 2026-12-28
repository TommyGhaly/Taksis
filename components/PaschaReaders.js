import React from "react";
import { View, Text, StyleSheet } from "react-native";
import Avatar from "./Avatar";
import { useTheme } from "../theme";

/**
 * Who reads a Pascha reading: each person's picture and name on their own line.
 * Draws `empty` in its place when nobody is assigned.
 */
const PaschaReaders = ({ readers, empty, fontScale = 1, style, textStyle, emptyStyle }) => {
  const t = useTheme();
  if (readers.length === 0) {
    return <Text style={[style, textStyle, emptyStyle]}>{empty}</Text>;
  }
  const size = Math.round(26 * Math.min(fontScale, 1.4));
  return (
    <View style={[styles.list, style]}>
      {readers.map((r, i) => (
        <View key={r.uid || r.name || i} style={styles.person}>
          <Avatar uid={r.uid} size={size} showBorder={false} style={{ backgroundColor: t.fillStrong }} />
          <Text style={[styles.name, textStyle]}>{r.name.trim()}</Text>
        </View>
      ))}
    </View>
  );
};

const styles = StyleSheet.create({
  list:   { gap: 6 },
  person: { flexDirection: "row", alignItems: "center", gap: 8 },
  name:   { flexShrink: 1 },
});

export default PaschaReaders;
