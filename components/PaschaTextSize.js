import React from "react";
import { View, Text, TouchableOpacity } from "react-native";
import { makeStyles } from "../theme";
import { TEXT_SIZES } from "../screens/Pascha/PaschaReadingUtils";

/** Letters at growing sizes rather than words, so the choice shows itself. */
const PaschaTextSize = ({ value, onChange }) => {
  const s = useStyles();
  return (
    <View style={s.row}>
      {TEXT_SIZES.map(({ key, label }, i) => {
        const on = value === key;
        return (
          <TouchableOpacity key={key} onPress={() => onChange(key)} style={[s.btn, on && s.btnOn]}
            activeOpacity={0.7} accessibilityRole="button" accessibilityLabel={`${label} text`}
            accessibilityState={{ selected: on }}>
            <Text style={[s.txt, on && s.txtOn, { fontSize: 14 + i * 5 }]} allowFontScaling={false}>A</Text>
          </TouchableOpacity>
        );
      })}
    </View>
  );
};

const useStyles = makeStyles((t) => ({
  row:   { flex: 1, flexDirection: "row", gap: 8 },
  btn:   { flex: 1, height: 48, borderRadius: 10, backgroundColor: t.isDark ? "#3a3a3c" : t.surfaceHighest,
           alignItems: "center", justifyContent: "center" },
  btnOn: { backgroundColor: t.isDark ? "#0a84ff" : t.accent },
  txt:   { fontWeight: "600", color: t.text },
  txtOn: { color: t.onAccent },
}));

export default PaschaTextSize;
