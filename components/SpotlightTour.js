/**
 * SpotlightTour — a step-by-step walkthrough that dims the screen and lights up
 * one real control at a time, with a short card explaining it.
 *
 *   const tour = useFirstVisitTour("tour:editSchedule:v1", ready);
 *   <SpotlightTour visible={tour.visible} steps={steps} scenes={scenes} onClose={tour.close} />
 *   <TourHelpButton onPress={tour.start} />          // replay any time
 *
 * A step is { title, body, target?, radius?, scene?, before? }:
 *   target  what to light up: a ref, or the name of a target registered with
 *           useTourTarget (for controls inside other components and modals).
 *           Missing, unmounted or zero-sized means the card shows centred with
 *           nothing lit, so a step about something not on screen still reads.
 *   radius  the lit control's corner radius, so the cutout follows its shape.
 *   scene   which modal the step lives in ("screen" when omitted). Moving to a
 *           step in another scene closes the current one and opens that one
 *           through `scenes[name].open/close`; the tour steps aside while it
 *           happens, because an iOS modal opened under the tour would cover it.
 *   before  async; runs before measuring - scroll the target into view,
 *           switch a mode on. Steps measure after it settles.
 * A step's `cleanup` runs when the tour ends, however it ends.
 *
 * Every modal a scene opens needs a <TourHost scene="name" /> inside it: iOS
 * only shows a modal over another when it is rendered inside it, so that is
 * where the tour draws while it is in that scene.
 *
 * Bump the storage key's version when the steps change enough that people who
 * have seen the old tour should see the new one.
 */
import React, { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  Animated,
  Modal,
  Platform,
  Text,
  TouchableOpacity,
  View,
  useWindowDimensions,
} from "react-native";
import Svg, { Path } from "react-native-svg";
import { initialWindowMetrics } from "react-native-safe-area-context";

// The app has no SafeAreaProvider (so no useSafeAreaInsets); the metrics the
// library measures at launch need none.
const SAFE_TOP =
  initialWindowMetrics?.insets?.top ?? (Platform.OS === "ios" ? 47 : 24);
import AsyncStorage from "@react-native-async-storage/async-storage";
import Icon from "react-native-vector-icons/MaterialCommunityIcons";
import { makeStyles, useTheme, HeaderGlassButton } from "../theme";

const PAD = 6; // breathing room around the lit control
const DEFAULT_RADIUS = 12;
const SETTLE_MS = 320; // after `before`, for scrolls and layout to finish
const SCENE_OPEN_MS = 650; // a modal presenting and its content loading
const TOUR_DISMISS_MS = 380; // the tour's own modal getting out of the way

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// Nothing a step does may hold the tour hostage: a sheet that never opens, a
// scroll whose callback never fires, a control that unmounts mid-measure.
// Whatever hasn't settled by then is abandoned and the tour carries on.
const STEP_LIMIT_MS = 2500;
const withLimit = (work, ms = STEP_LIMIT_MS) =>
  Promise.race([Promise.resolve().then(work).catch(() => {}), wait(ms)]);
// If a step still hasn't shown its card by now, show it anyway.
const WATCHDOG_MS = 7000;

// ── Named targets ───────────────────────────────────────────────────────────
// Components that live elsewhere (inside a modal, a list row) register their
// controls by name, so a screen's steps can point at them without threading
// refs through every layer.
const registry = new Map();

export function useTourTarget(name) {
  const ref = useRef(null);
  useEffect(() => {
    if (!name) return undefined;
    registry.set(name, ref);
    return () => {
      if (registry.get(name) === ref) registry.delete(name);
    };
  }, [name]);
  return ref;
}

const resolve = (target) => (typeof target === "string" ? registry.get(target) : target);

// How far each scene's modal sits from the top of the screen. Inside an iOS
// page sheet, measureInWindow counts from the top of the sheet, but the tour
// draws over the whole screen. Reported by that scene's <TourHost>.
const sceneOffsets = {};

const measure = (target, scene = "screen") =>
  new Promise((done) => {
    const node = resolve(target)?.current;
    if (!node?.measureInWindow) return done(null);
    const dy = sceneOffsets[scene] || 0;
    node.measureInWindow((x, y, width, height) =>
      done(width > 0 && height > 0 ? { x, y: y + dy, width, height } : null)
    );
  });

/**
 * Scroll a ScrollView so `targetRef` sits `offset` points from its top.
 * For targets inside a ScrollView; pass the result of this as a step's `before`.
 */
export const scrollIntoView = (scrollRef, targetRef, offset = 140) => async () => {
  const scroll = scrollRef?.current;
  const target = resolve(targetRef)?.current;
  if (!scroll || !target?.measureLayout) return;
  const inner = scroll.getInnerViewRef?.() || scroll.getInnerViewNode?.();
  if (!inner) return;
  await new Promise((done) =>
    target.measureLayout(
      inner,
      (_x, y) => {
        scroll.scrollTo({ y: Math.max(0, y - offset), animated: true });
        done();
      },
      () => done()
    )
  );
};

/** Plays once on the first visit; `start` replays it whenever asked. */
export function useFirstVisitTour(storageKey, ready) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!ready) return undefined;
    let live = true;
    AsyncStorage.getItem(storageKey)
      .then((seen) => {
        // A beat after the screen settles, so targets have laid out.
        if (live && !seen) setTimeout(() => live && setVisible(true), 600);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [storageKey, ready]);
  // Restarts even if a tour is somehow still marked as running, so "?" always
  // gives you a working tour.
  const start = useCallback(() => {
    setVisible(false);
    setTimeout(() => setVisible(true), 60);
  }, []);
  const close = useCallback(() => {
    setVisible(false);
    AsyncStorage.setItem(storageKey, String(Date.now())).catch(() => {});
  }, [storageKey]);
  return { visible, start, close };
}

/** The "?" in the header that replays a screen's tour. */
export const TourHelpButton = React.forwardRef(({ onPress }, ref) => {
  const t = useTheme();
  const styles = useStyles();
  return (
    <TouchableOpacity
      onPress={onPress}
      style={styles.helpButton}
      hitSlop={8}
      accessibilityRole="button"
      accessibilityLabel="How this screen works"
    >
      {/* The ref hugs the round button itself, not the touch padding, so
          the tour's cutout sits exactly on it. */}
      <View ref={ref} collapsable={false}>
        <HeaderGlassButton>
          <Icon name="help-circle-outline" size={24} color={t.text} />
        </HeaderGlassButton>
      </View>
    </TouchableOpacity>
  );
});
TourHelpButton.displayName = "TourHelpButton";

/** A rounded rectangle as an SVG path, clockwise from the top-left corner. */
const roundedRect = ({ x, y, width: w, height: h }, r) => {
  r = Math.max(0, Math.min(r, w / 2, h / 2));
  return (
    `M${x + r},${y} H${x + w - r} A${r},${r} 0 0 1 ${x + w},${y + r} ` +
    `V${y + h - r} A${r},${r} 0 0 1 ${x + w - r},${y + h} ` +
    `H${x + r} A${r},${r} 0 0 1 ${x},${y + h - r} ` +
    `V${y + r} A${r},${r} 0 0 1 ${x + r},${y} Z`
  );
};

// ── Drawing inside another modal ────────────────────────────────────────────
// iOS will not present a modal over one that is already up unless it is
// rendered *inside* that one. So while a step lives in another modal (a
// scene), the tour hands its overlay to the <TourHost> placed in that modal,
// which draws it with a modal of its own from there.
let hostState = null;
const hostListeners = new Set();
const publishHost = (next) => {
  hostState = next;
  hostListeners.forEach((l) => l());
};
const subscribeHost = (l) => {
  hostListeners.add(l);
  return () => hostListeners.delete(l);
};
const readHost = () => hostState;

// Which scenes have a <TourHost> on screen right now. A scene whose modal
// never opened has none, and the tour must not hand its overlay to nobody.
const mountedHosts = new Map();
const hostCount = (scene) => mountedHosts.get(scene) || 0;

/** Put one inside a modal a tour opens, named as the steps' `scene`. */
export function TourHost({ scene }) {
  const state = useSyncExternalStore(subscribeHost, readHost);
  const { height: H } = useWindowDimensions();
  useEffect(() => {
    mountedHosts.set(scene, hostCount(scene) + 1);
    hostListeners.forEach((l) => l());
    return () => {
      mountedHosts.set(scene, Math.max(0, hostCount(scene) - 1));
      hostListeners.forEach((l) => l());
    };
  }, [scene]);
  // Fills the host modal; a sheet shorter than the screen is anchored to the
  // bottom, so the difference is how far down it starts.
  const marker = (
    <View
      pointerEvents="none"
      style={hostMarker}
      onLayout={(e) => {
        sceneOffsets[scene] = Math.max(0, H - e.nativeEvent.layout.height);
      }}
    />
  );
  if (!state || state.scene !== scene) return marker;
  return (
    <>
    {marker}
    <Modal
      visible={state.presented}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={state.props.onFinish}
    >
      <TourOverlay {...state.props} />
    </Modal>
    </>
  );
}

const hostMarker = { position: "absolute", left: 0, top: 0, right: 0, bottom: 0 };

/** The dimmed screen, the cutout, the ring and the card. */
function TourOverlay({ step, index, count, hole, fade, onNext, onBack, onFinish }) {
  const styles = useStyles();
  const t = useTheme();
  const { width: W, height: H } = useWindowDimensions();
  // The card dims between steps but never disappears, so "Skip tour" is
  // always readable.
  const cardOpacity = fade.interpolate({ inputRange: [0, 1], outputRange: [0.55, 1] });
  const [cardHeight, setCardHeight] = useState(0);

  // Card below the lit control when it's in the top half, above it otherwise,
  // and centred when nothing is lit.
  const MARGIN = 16;
  let cardTop;
  if (!hole) cardTop = (H - cardHeight) / 2;
  else if (hole.y + hole.height / 2 < H / 2) cardTop = hole.y + hole.height + 14;
  else cardTop = hole.y - cardHeight - 14;
  // Kept clear of the close button at the top and of the screen's bottom edge.
  cardTop = Math.max(SAFE_TOP + 8, Math.min(cardTop, H - cardHeight - MARGIN - 20));

  const dim = t.isDark ? "rgba(0,0,0,0.72)" : "rgba(0,0,0,0.62)";
  const last = index === count - 1;
  // One shape: the whole screen with the control's rounded outline cut out
  // (even-odd fill), so the cutout's corners follow the control's.
  const overlay = `M0,0 H${W} V${H} H0 Z ` + (hole ? roundedRect(hole, hole.r) : "");

  return (
    <View style={styles.fill}>
      <Svg width={W} height={H} style={styles.overlay} pointerEvents="none">
        <Path d={overlay} fill={dim} fillRule="evenodd" />
      </Svg>
      {/* Catches taps everywhere, so nothing underneath can be pressed. */}
      <View style={styles.blocker} />
      {hole && (
        <Animated.View
          pointerEvents="none"
          style={[
            styles.ring,
            {
              opacity: fade,
              left: hole.x,
              top: hole.y,
              width: hole.width,
              height: hole.height,
              borderRadius: hole.r,
            },
          ]}
        />
      )}

      <Animated.View
        style={[styles.card, { top: cardTop, left: MARGIN, right: MARGIN, opacity: cardOpacity }]}
        onLayout={(e) => setCardHeight(e.nativeEvent.layout.height)}
      >
        <View style={styles.cardHeader}>
          <Text style={styles.counter}>
            {index + 1} of {count}
          </Text>
          {/* Always live, whatever the step is doing: the card is drawn
              whenever the tour is, and never fades out. */}
          <TouchableOpacity
            onPress={onFinish}
            hitSlop={12}
            style={styles.exit}
            accessibilityRole="button"
            accessibilityLabel="Close tour"
          >
            <Text style={styles.skip}>{last ? "Close" : "Skip tour"}</Text>
            <View style={styles.exitCircle}>
              <Icon name="close" size={16} color={t.textSecondary} />
            </View>
          </TouchableOpacity>
        </View>
        <Text style={styles.title}>{step.title}</Text>
        <Text style={styles.body}>{step.body}</Text>

        <View style={styles.dots}>
          {Array.from({ length: count }, (_, i) => (
            <View key={i} style={[styles.dot, i === index && styles.dotActive]} />
          ))}
        </View>

        <View style={styles.actions}>
          <TouchableOpacity
            onPress={onBack}
            disabled={index === 0}
            style={[styles.backBtn, index === 0 && styles.hidden]}
            accessibilityRole="button"
            accessibilityLabel="Back"
          >
            <Icon name="chevron-left" size={18} color={t.text} />
            <Text style={styles.backText}>Back</Text>
          </TouchableOpacity>
          <TouchableOpacity
            onPress={onNext}
            style={styles.nextBtn}
            accessibilityRole="button"
            accessibilityLabel={last ? "Done" : "Next"}
          >
            <Text style={styles.nextText}>{last ? "Done" : "Next"}</Text>
            {!last && <Icon name="chevron-right" size={18} color={t.onAccent} />}
          </TouchableOpacity>
        </View>
      </Animated.View>
    </View>
  );
}

const NO_SCENES = {};

export default function SpotlightTour({ visible, steps, scenes = NO_SCENES, onClose }) {
  const [index, setIndex] = useState(0);
  const [hole, setHole] = useState(null);
  // Hidden while modals open or close underneath it.
  const [presented, setPresented] = useState(false);
  // Which modal the current step lives in; anything but "screen" is drawn
  // by that modal's <TourHost>.
  const [activeScene, setActiveScene] = useState("screen");
  const fade = useRef(new Animated.Value(0)).current;
  const busy = useRef(false);
  const scene = useRef("screen");
  // Read through refs: screens rebuild their steps as data loads (and a step's
  // own `before` can trigger that), which must not restart the current step.
  const stepsRef = useRef(steps);
  stepsRef.current = steps;
  const scenesRef = useRef(scenes);
  scenesRef.current = scenes;

  // Always start from the top when opened.
  useEffect(() => {
    if (visible) {
      setIndex(0);
      setPresented(true);
      scene.current = "screen";
      setActiveScene("screen");
    }
  }, [visible]);

  const step = steps[index];

  useEffect(() => {
    const step = stepsRef.current[index];
    const scenes = scenesRef.current;
    if (!visible || !step) return undefined;
    let live = true;
    busy.current = true;
    Animated.timing(fade, { toValue: 0, duration: 120, useNativeDriver: true }).start();
    // However this step goes, its card shows within WATCHDOG_MS.
    const watchdog = setTimeout(() => {
      if (!live) return;
      busy.current = false;
      setPresented(true);
      Animated.timing(fade, { toValue: 1, duration: 220, useNativeDriver: true }).start();
    }, WATCHDOG_MS);
    (async () => {
      const want = step.scene || "screen";
      try {
        if (want !== scene.current) {
          // Out of the way, swap modals, come back on top.
          setPresented(false);
          await wait(TOUR_DISMISS_MS);
          const leaving = scene.current;
          await withLimit(() => scenes[leaving]?.close?.());
          if (leaving !== "screen") await wait(TOUR_DISMISS_MS);
          await withLimit(() => scenes[want]?.open?.());
          scene.current = want;
          setActiveScene(want);
          await wait(want === "screen" ? 120 : SCENE_OPEN_MS);
          if (!live) return;
          setPresented(true);
          await wait(TOUR_DISMISS_MS);
        }
        if (step.before) {
          await withLimit(() => step.before());
          await wait(SETTLE_MS);
        }
      } catch {}
      const rect = await withLimit(() => measure(step.target, step.scene), 800);
      if (!live) return;
      clearTimeout(watchdog);
      setHole(
        rect
          ? {
              x: rect.x - PAD,
              y: rect.y - PAD,
              width: rect.width + PAD * 2,
              height: rect.height + PAD * 2,
              r: (step.radius ?? DEFAULT_RADIUS) + PAD,
            }
          : null
      );
      busy.current = false;
      Animated.timing(fade, { toValue: 1, duration: 220, useNativeDriver: true }).start();
    })();
    return () => {
      live = false;
      clearTimeout(watchdog);
    };
  }, [visible, index, fade]);

  const finishing = useRef(false);
  const finish = useCallback(async () => {
    // A second tap on × while closing must not run this twice.
    if (finishing.current) return;
    finishing.current = true;
    busy.current = false;
    setPresented(false);
    try {
      await wait(TOUR_DISMISS_MS);
      const leaving = scene.current;
      await withLimit(() => scenesRef.current[leaving]?.close?.());
      for (const s of stepsRef.current) {
        await withLimit(() => s.cleanup?.(), 1000);
      }
    } finally {
      // Whatever went wrong above, the tour ends.
      scene.current = "screen";
      setActiveScene("screen");
      finishing.current = false;
      onClose?.();
    }
  }, [onClose]);

  // The steps can shrink under a running tour (a request resolved elsewhere
  // removes the request steps). Off the end means done, not a blank screen.
  useEffect(() => {
    if (visible && index >= steps.length) finish();
  }, [visible, index, steps.length, finish]);

  const next = useCallback(() => {
    if (busy.current) return;
    if (index >= steps.length - 1) finish();
    else setIndex(index + 1);
  }, [index, steps.length, finish]);
  const back = useCallback(() => {
    if (busy.current || index === 0) return;
    setIndex(index - 1);
  }, [index]);

  const overlayProps = step
    ? { step, index, count: steps.length, hole, fade, onNext: next, onBack: back, onFinish: finish }
    : null;

  // A scene is only drawn by its host if that host is actually mounted - the
  // modal may not have opened. Otherwise the tour draws itself, as on the
  // screen, so it can never become invisible while still running.
  const hosts = useSyncExternalStore(subscribeHost, () => hostCount(activeScene));
  const drawnByHost = activeScene !== "screen" && hosts > 0;

  // Hand the overlay to the host in the open modal, or take it back.
  useEffect(() => {
    if (visible && overlayProps && drawnByHost) {
      publishHost({ scene: activeScene, presented, props: overlayProps });
    } else if (hostState) {
      publishHost(null);
    }
  });
  useEffect(() => () => publishHost(null), []);

  if (!visible || !step || drawnByHost) return null;

  return (
    <Modal visible={presented} transparent animationType="fade" statusBarTranslucent onRequestClose={finish}>
      <TourOverlay {...overlayProps} />
    </Modal>
  );
}

const useStyles = makeStyles((t) => ({
  fill: { flex: 1 },
  overlay: { position: "absolute", left: 0, top: 0 },
  blocker: { position: "absolute", left: 0, top: 0, right: 0, bottom: 0 },
  exit: { flexDirection: "row", alignItems: "center", gap: 8 },
  exitCircle: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: t.fill,
    alignItems: "center",
    justifyContent: "center",
  },
  ring: {
    position: "absolute",
    borderWidth: 2,
    borderColor: t.accent,
    ...Platform.select({
      ios: { shadowColor: t.accent, shadowOpacity: 0.6, shadowRadius: 10, shadowOffset: { width: 0, height: 0 } },
      default: {},
    }),
  },
  card: {
    position: "absolute",
    backgroundColor: t.isDark ? "#1C1C1E" : t.surface,
    borderRadius: 20,
    padding: 18,
    borderWidth: 1,
    borderColor: t.border,
    ...Platform.select({
      ios: { shadowColor: "#000", shadowOpacity: 0.25, shadowRadius: 20, shadowOffset: { width: 0, height: 8 } },
      android: { elevation: 12 },
    }),
  },
  cardHeader: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  counter: { color: t.accentText, fontSize: 12, fontWeight: "700", letterSpacing: 0.4 },
  skip: { color: t.textSecondary, fontSize: 14, fontWeight: "500" },
  title: { color: t.text, fontSize: 19, fontWeight: "700", letterSpacing: -0.3, marginTop: 8 },
  body: { color: t.textSecondary, fontSize: 15, lineHeight: 21, marginTop: 6 },
  dots: { flexDirection: "row", flexWrap: "wrap", gap: 5, marginTop: 16 },
  dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: t.fillStrong || t.border },
  dotActive: { width: 16, backgroundColor: t.accent },
  actions: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginTop: 16 },
  hidden: { opacity: 0 },
  backBtn: { flexDirection: "row", alignItems: "center", paddingVertical: 10, paddingRight: 12 },
  backText: { color: t.text, fontSize: 15, fontWeight: "500" },
  nextBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
    backgroundColor: t.accent,
    borderRadius: 12,
    paddingVertical: 11,
    paddingLeft: 20,
    paddingRight: 14,
  },
  nextText: { color: t.onAccent, fontSize: 15, fontWeight: "700" },
  helpButton: { paddingLeft: 14, paddingVertical: 4 },
}));
