import { useCallback, useEffect, useRef } from "react";

/**
 * Keeps the selected tab of a horizontal ScrollView in view, centered. Spread
 * `barProps` on the ScrollView and give each tab `onLayout={tabLayout(id)}`.
 */
export default function useCenteredTab(selectedId) {
  const scrollRef = useRef(null);
  const barWidth = useRef(0);
  const layouts = useRef({});
  const selected = useRef(selectedId);
  selected.current = selectedId;

  const center = useCallback((animated) => {
    const layout = layouts.current[selected.current];
    if (!layout || !barWidth.current || !scrollRef.current) return;
    const x = layout.x + layout.width / 2 - barWidth.current / 2;
    scrollRef.current.scrollTo({ x: Math.max(0, x), animated });
  }, []);

  useEffect(() => { center(true); }, [selectedId, center]);

  // Layouts arrive in no set order, and change with rotation and text size, so
  // each one that matters re-centers.
  const onLayout = useCallback((e) => {
    barWidth.current = e.nativeEvent.layout.width;
    center(false);
  }, [center]);
  const tabLayout = (id) => (e) => {
    layouts.current[id] = e.nativeEvent.layout;
    if (id === selected.current) center(false);
  };

  return { barProps: { ref: scrollRef, onLayout }, tabLayout };
}
