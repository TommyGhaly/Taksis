import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { AppState } from "react-native";
import { useFocusEffect, useNavigation } from "@react-navigation/native";
import { paschaDayNow } from "../screens/Pascha/PaschaReadingUtils";

/**
 * During Holy Week, calls `open(dayId)` with the service happening now: each
 * time the screen is opened, and when the app comes back after the service has
 * changed (these screens stay mounted for days). Coming back to the app within
 * the same service leaves whatever the person was looking at alone.
 *
 * `open` can return false to turn a switch down; it is offered again next time.
 */
export default function usePaschaToday({ days, easterDate, ready, open }) {
  const navigation = useNavigation();
  const openedId = useRef(null);

  const check = () => {
    if (!ready) return;
    const id = paschaDayNow(days, easterDate);
    if (!id || id === openedId.current) return;
    if (open(id) !== false) openedId.current = id;
  };
  const latestCheck = useRef(check);
  useLayoutEffect(() => { latestCheck.current = check; });

  useFocusEffect(useCallback(() => {
    openedId.current = null;
    latestCheck.current();
  }, []));

  // Before paint, so the first thing drawn is already the right day.
  useLayoutEffect(() => {
    if (navigation.isFocused()) latestCheck.current();
  }, [navigation, days, easterDate, ready]);

  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active" && navigation.isFocused()) latestCheck.current();
    });
    return () => sub.remove();
  }, [navigation]);
}
