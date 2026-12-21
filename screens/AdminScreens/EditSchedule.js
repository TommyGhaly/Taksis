import React, { useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo, useContext } from "react";
import { useNavigation } from "@react-navigation/native";
import {
  View,
  Text,
  TouchableOpacity,
  ScrollView,
  FlatList,
  Modal,
  TextInput,
  KeyboardAvoidingView,
  Platform,
  Keyboard,
  TouchableWithoutFeedback,
  Alert,
  ActivityIndicator,
  StyleSheet,
} from "react-native";
import {
  arrayRemove,
  arrayUnion,
  collection,
  doc,
  getDocs,
  getFirestore,
  onSnapshot,
  updateDoc,
} from "@react-native-firebase/firestore";
import { getAuth } from "@react-native-firebase/auth";
import Icon from "react-native-vector-icons/MaterialCommunityIcons";
import callFunction from "../../components/functionCalls";
import { waitForDoc } from "../../utils/waitForDoc";
import IndividualProfile from "../../components/individualProfile";
import SkeletonScreen from "../../components/Skeleton";
import { useAfterInteractions } from "../../hooks/useAfterInteractions";
import ServerSelectionModal from "../../components/ServerSelectionModal";
import ScheduleAuditModal, { AUDIT_COLLECTION, normalise as normaliseAudit } from "../../components/ScheduleAuditModal";
import SlotChangeBadge from "../../components/SlotChangeBadge";
import { useWeekAudit, useSlotProvenance, fetchRecentAccepts } from "../../utils/weekChanges";
import { buildFitContext, scoreCandidates } from "../../utils/fitScore";
import SpotlightTour, { TourHelpButton, scrollIntoView, useFirstVisitTour } from "../../components/SpotlightTour";
import UnavailableAlertsBell, { UnavailableAlertsContext } from "../../components/UnavailableAlertsBell";

const TOUR_TARGETS = ["week", "history", "reader", "notify", "changed", "altarCount", "remove", "add", "help"];
const TOUR_BELL = "editSchedule.bell";
import * as avatarCache from "../../utils/avatarCache";
import { LIST_PERF } from "../../utils/listConfig";
import { longDateLabelWithYear, parseDateKey } from "../../utils/dateKeys";
import { getDocsByIds } from "../../utils/firestoreBatch";
import useServeDates from "../../hooks/useServeDates";
import { makeStyles, useTheme, GlassSurface, GlassContainer, useTabBarInset, floatingBottom } from "../../theme";

const NOTIFICATION_URL =
  "https://us-central1-taksis-a8ba7.cloudfunctions.net/traffic_notification";

const DATE_FORMATS = {
  SCHEDULE: "MM-DD-YY",
  LAST_SERVE: "MM-DD-YY",
};

const readings = [
  "matins",
  "third",
  "sixth",
  "pauline",
  "catholic",
  "praxis",
  "gospel",
  "water",
  "wine",
];

const displayNames = {
  matins: "Matins Gospel",
  third: "Third Hour Gospel",
  sixth: "Sixth Hour Gospel",
  pauline: "Pauline Epistle",
  catholic: "Catholic Epistle",
  praxis: "Praxis",
  gospel: "Gospel",
  water: "Water",
  wine: "Wine",
};

const STATUS_COLORS = {
  confirmed: "#34c759",
  unsure: "#ff9500",
  unavailable: "#ff3b30",
};

const STATUS_LABELS = {
  confirmed: "Confirmed",
  unsure: "Unsure",
  unavailable: "Unavailable",
};

const parseDate = (dateStr, format) => {
  if (!dateStr || typeof dateStr !== "string") return null;
  const parts = dateStr.split("-");
  if (parts.length !== 3) return null;
  let day, month, year;
  if (format === DATE_FORMATS.SCHEDULE) {
    [month, day, year] = parts.map((p) => parseInt(p, 10));
  } else if (format === DATE_FORMATS.LAST_SERVE) {
    [day, month, year] = parts.map((p) => parseInt(p, 10));
  } else return null;
  if (isNaN(day) || isNaN(month) || isNaN(year)) return null;
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const fullYear = year < 100 ? 2000 + year : year;
  const date = new Date(fullYear, month - 1, day);
  if (
    date.getFullYear() !== fullYear ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day
  )
    return null;
  return date;
};

const formatDate = (date, format = DATE_FORMATS.SCHEDULE) => {
  if (!date || !(date instanceof Date) || isNaN(date.getTime())) return "";
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  const year = String(date.getFullYear()).slice(-2);
  return format === DATE_FORMATS.SCHEDULE
    ? `${month}-${day}-${year}`
    : `${day}-${month}-${year}`;
};

const getWeekStart = (date) => {
  const d = new Date(date);
  return new Date(d.setDate(d.getDate() - d.getDay()));
};

const generateWeeks = (startDate, count = 5) => {
  const weeks = [];
  const weekStart = getWeekStart(startDate);
  for (let i = 0; i < count; i++) {
    const weekDate = new Date(weekStart);
    weekDate.setDate(weekStart.getDate() + i * 7);
    weeks.push(formatDate(weekDate, DATE_FORMATS.SCHEDULE));
  }
  return weeks;
};

// Delegates to the cached label so `toLocaleDateString` doesn't run per row per
// render; the two special-case strings are this screen's own and stay here.
const formatWeekDisplay = (weekStr) => {
  if (!weekStr) return "Select Week";
  if (!parseDateKey(weekStr)) return "Invalid Date";
  return longDateLabelWithYear(weekStr);
};

/** One week in the picker. Label arrives precomputed and cached. */
const WeekItemRow = React.memo(({ week, label, isSelected, isArchived, onPress }) => {
  const styles = useStyles();
  return (
  <TouchableOpacity
    style={[styles.modalItemContainer, isSelected && styles.selectedWeekItem]}
    onPress={() => onPress(week, isArchived)}
    activeOpacity={0.7}
  >
    <View style={styles.weekItemContent}>
      <Text style={[styles.modalItem, isSelected && styles.selectedWeekText]}>
        {label}
      </Text>
      {isArchived && <Text style={styles.archivedLabel}>Archived</Text>}
    </View>
    {isSelected && <Text style={styles.checkmark}>✓</Text>}
  </TouchableOpacity>
  );
});
WeekItemRow.displayName = "WeekItemRow";

const weekKeyExtractor = (item) => item;
const WeekSeparator = () => {
  const styles = useStyles();
  return <View style={styles.separator} />;
};

// Light mode darkens the label so it holds contrast on white; the dot keeps the hue.
const statusTextColor = (t, status) =>
  t.isDark
    ? STATUS_COLORS[status]
    : { confirmed: t.successText, unsure: t.warningText, unavailable: t.dangerText }[status];

const StatusBadge = ({ status, align = "left" }) => {
  const styles = useStyles();
  const t = useTheme();
  if (!status || !STATUS_LABELS[status]) return null;
  return (
    <View
      style={[styles.statusBadge, align === "right" && styles.statusBadgeRight]}
    >
      <View
        style={[styles.statusDot, { backgroundColor: STATUS_COLORS[status] }]}
      />
      <Text style={[styles.statusText, { color: statusTextColor(t, status) }]}>
        {STATUS_LABELS[status]}
      </Text>
    </View>
  );
};

const EditSchedule = () => {
  const styles = useStyles();
  const t = useTheme();
  const tabBarInset = useTabBarInset();
  const user = getAuth().currentUser;
  const scrollViewRef = useRef(null);
  // Hold reads until the drawer transition finishes animating.
  const ready = useAfterInteractions();
  const [churchId, setChurchId] = useState(null);
  const [week, setWeek] = useState(null);
  const [selectedWeek, setSelectedWeek] = useState(null);
  const [availableWeeks, setAvailableWeeks] = useState([]);
  // This screen had no loading state at all — it rendered with empty arrays,
  // so you saw a bare shell until the reads happened to land.
  const [weeksLoaded, setWeeksLoaded] = useState(false);
  const [archivedWeeks, setArchivedWeeks] = useState([]);
  const [showArchivedWeeks, setShowArchivedWeeks] = useState(false);
  const [isViewingArchived, setIsViewingArchived] = useState(false);
  const [showWeekSelector, setShowWeekSelector] = useState(false);
  const [servers, setServers] = useState([]);
  const [assignedReaders, setAssignedReaders] = useState({});
  const [assignedServers, setAssignedServers] = useState({});
  const [altarServers, setAltarServers] = useState([]);
  const [currentReaders, setCurrentReaders] = useState({});
  const [availableServers, setAvailableServers] = useState([]);
  const [serverDropdownIndex, setServerDropdownIndex] = useState(null);
  const [readerDropdownIndex, setReaderDropdownIndex] = useState(null);
  const [profileModalVisible, setProfileModalVisible] = useState(false);
  const [selectedUserId, setSelectedUserId] = useState(null);
  const [altarServersCount, setAltarServersCount] = useState(0);
  // The church roster as the backend scores it, for the fit meter.
  const [churchData, setChurchData] = useState(null);
  // uid -> accepted replacement suggestions lately; refreshed when a picker opens.
  const [recentAccepts, setRecentAccepts] = useState({});
  const fitContext = useMemo(
    () =>
      churchData
        ? buildFitContext(churchData.deacons || [], churchData.scheduleWeights, churchData.reliableUids, recentAccepts)
        : null,
    [churchData, recentAccepts]
  );
  const [showInfoModal, setShowInfoModal] = useState(false);
  // One chunked listener for the whole roster instead of one per servant.
  const {
    lastServeData,
    nextServeData,
    watchServers: setupUserListeners,
    stopWatching: cleanupUserListeners,
  } = useServeDates();
  // The schedule's `extra` list exactly as stored, unfiltered and unsorted.
  // `availableServers` below is the display copy — filtered and alphabetised — so
  // it cannot answer "who does add_server move into the altar next?", which is
  // always the raw extra[0]. A ref rather than state: nothing renders from it.
  const rawExtraRef = useRef([]);
  // The schedule action in flight: "add", "default", "reader-<i>",
  // "server-<i>" or "remove-<i>". It stays set until the change is on screen —
  // the Cloud Run response, then the snapshot showing it (see waitForDoc) —
  // not just until the request is sent. Only one runs at a time — slots
  // are addressed by index, and add/remove shift those indexes under a second
  // action. The ref catches a double tap before the re-render disables anything.
  const [pendingAction, setPendingAction] = useState(null);
  const pendingActionRef = useRef(null);
  const runPending = async (key, fn) => {
    if (pendingActionRef.current) return;
    pendingActionRef.current = key;
    setPendingAction(key);
    try {
      await fn();
    } finally {
      pendingActionRef.current = null;
      setPendingAction(null);
    }
  };
  const isBusy = pendingAction !== null;
  const weekRef = () => doc(getFirestore(), "churches", churchId, "schedule", week);

  // Who in this week was changed from the generated schedule, and how.
  const auditEntries = useWeekAudit(churchId, selectedWeek, normaliseAudit, AUDIT_COLLECTION);
  const changedSlots = useSlotProvenance(auditEntries, currentReaders, altarServers);

  const pickerOpen = readerDropdownIndex !== null || serverDropdownIndex !== null;
  useEffect(() => {
    if (!pickerOpen || !churchId) return undefined;
    let live = true;
    fetchRecentAccepts(churchId).then((counts) => live && setRecentAccepts(counts));
    return () => {
      live = false;
    };
  }, [pickerOpen, churchId]);

  // Fit meter for whichever picker is open. Only computed while one is.
  const readerFit = useMemo(() => {
    if (readerDropdownIndex === null || !fitContext) return null;
    return scoreCandidates({
      candidates: availableServers,
      role: readings[readerDropdownIndex],
      ctx: fitContext,
      selectedWeek,
      lastServeData,
      nextServeData,
    });
  }, [readerDropdownIndex, fitContext, availableServers, selectedWeek, lastServeData, nextServeData]);

  const serverFit = useMemo(() => {
    if (serverDropdownIndex === null || !fitContext) return null;
    return scoreCandidates({
      candidates: availableServers,
      role: "altar",
      ctx: fitContext,
      selectedWeek,
      lastServeData,
      nextServeData,
      altarOthers: altarServers
        .filter((s, i) => i !== serverDropdownIndex && s?.uid && s.name !== "N/A")
        .map((s) => s.uid),
    });
  }, [serverDropdownIndex, fitContext, availableServers, altarServers, selectedWeek, lastServeData, nextServeData]);

  // Notification state
  const [notifyVisible, setNotifyVisible] = useState(false);
  const [notifyTokens, setNotifyTokens] = useState([]);
  const [notifyTitle, setNotifyTitle] = useState("");
  const [notifyMsg, setNotifyMsg] = useState("");
  const [notifyDeaconName, setNotifyDeaconName] = useState("");
  const [notifyUid, setNotifyUid] = useState(null);
  const [auditVisible, setAuditVisible] = useState(false);
  const [deaconTokens, setDeaconTokens] = useState({});
  const [deaconIsChild, setDeaconIsChild] = useState({});

  // ── Walkthrough ──────────────────────────────────────────────────────────
  const navigation = useNavigation();
  const tourRefs = useRef(Object.fromEntries(TOUR_TARGETS.map((k) => [k, React.createRef()]))).current;
  const tour = useFirstVisitTour("tour:editSchedule:v1", ready && weeksLoaded && !!week);

  // The bell and "?" share the header's right side on this screen, so both
  // can be lit by the tour.
  useLayoutEffect(() => {
    navigation.setOptions({
      headerRight: () => (
        <View style={styles.headerButtons}>
          <TourHelpButton ref={tourRefs.help} onPress={tour.start} />
          <UnavailableAlertsBell tourName={TOUR_BELL} />
        </View>
      ),
    });
  }, [navigation, tour.start, tourRefs, styles]);

  // Which rows the tour points at: the first reader with a notify bell, and
  // the first changed slot, if this week has any.
  const tourNotifyIndex = readings.findIndex(
    (r) => currentReaders[r]?.uid && deaconTokens[currentReaders[r].uid]
  );
  const tourChangedKey =
    readings.find((r) => changedSlots[r]) ||
    altarServers.map((s) => s?.uid && `altar:${s.uid}`).find((k) => k && changedSlots[k]) ||
    null;

  // The tour opens Schedule History and a pending request to explain them,
  // when there is something in them to show.
  const alerts = useContext(UnavailableAlertsContext);
  const hasHistory = auditEntries.length > 0;
  const hasRequests = (alerts.count || 0) > 0 && !!alerts.open;
  const tourScenes = useMemo(
    () => ({
      history: { open: () => setAuditVisible(true), close: () => setAuditVisible(false) },
      request: { open: () => alerts.open?.(), close: () => alerts.close?.() },
    }),
    [alerts]
  );

  const toTop = useCallback(async () => {
    scrollViewRef.current?.scrollTo({ y: 0, animated: true });
  }, []);

  const tourSteps = useMemo(
    () => [
      {
        title: "Welcome to Edit Schedule",
        body: "This is where you build each Sunday's lineup of readers and altar servers. This quick tour shows how it works. You can replay it any time with the ? button.",
        before: toTop,
      },
      {
        target: tourRefs.week,
        radius: 14,
        title: "Pick a week",
        body: "Switch between the next five Sundays. \"View previous weeks\" opens past weeks from the archive, read-only.",
      },
      {
        target: tourRefs.history,
        radius: 14,
        title: "Schedule history",
        body: hasHistory
          ? "Everything that changed this week, from swaps to who said they can't come. Let's open it."
          : "Everything that changed this week, from swaps to who said they can't come. Nothing has changed this week yet.",
      },
      ...(hasHistory
        ? [
            {
              scene: "history",
              target: "history.segment",
              radius: 10,
              title: "This week or all weeks",
              body: "Start with the week you're editing, or switch to every week's changes at once.",
            },
            {
              scene: "history",
              target: "history.group",
              radius: 10,
              title: "Grouped by kind",
              body: "Blue is swaps and replacements, red is people who can't come, green is availability answers, orange is reminders sent, purple is altar size changes and gray is automatic. Tap a heading to fold that group away.",
            },
            {
              scene: "history",
              target: "history.card",
              radius: 16,
              title: "Each change",
              body: "What happened, who did it and when. Swaps show the person taken off (faded) and who replaced them. Tap a card to see exactly what changed.",
            },
          ]
        : []),
      {
        target: tourRefs.reader,
        radius: 10,
        title: "Swap a reader",
        body: "Tap a name to pick someone else. The list is sorted best fit first: the bar on the right runs from green (great choice) to red (poor choice), weighing age, rank, time since they last served, reliability, whether they're due for this role, and how often they've stepped in lately.",
        before: toTop,
      },
      ...(tourNotifyIndex >= 0
        ? [
            {
              target: tourRefs.notify,
              radius: 12,
              title: "Send a reminder",
              body: "Send this server (or their parent) a notification about this week.",
            },
          ]
        : []),
      {
        target: tourChangedKey ? tourRefs.changed : null,
        radius: 6,
        title: "See what changed",
        body: tourChangedKey
          ? "A strip like this marks anyone who wasn't in that slot when the week was generated: who they replaced, who made the change and when. Tap Details for the full story."
          : "When someone is swapped in, a strip appears at the bottom of their row saying who they replaced, who made the change and when. Tap it for the full story.",
        before: tourChangedKey ? scrollIntoView(scrollViewRef, tourRefs.changed, 260) : undefined,
      },
      {
        target: tourRefs.altarCount,
        title: "Standard altar size",
        body: "− and + change how many altar servers every week gets by default.",
        before: scrollIntoView(scrollViewRef, tourRefs.altarCount, 160),
      },
      ...(altarServers.length
        ? [
            {
              target: tourRefs.remove,
              radius: 12,
              title: "Remove for this week",
              body: "Takes this server off the altar for this week only. They go back into the pool of available servers.",
              before: scrollIntoView(scrollViewRef, tourRefs.remove, 220),
            },
          ]
        : []),
      {
        target: tourRefs.add,
        radius: 14,
        title: "Add a server this week",
        body: "Adds one more altar server to this week only, without changing the standard size.",
      },
      {
        target: TOUR_BELL,
        radius: 20,
        title: "Replacement requests",
        body: hasRequests
          ? `When someone can't make it, the bell shows a request. There ${alerts.count === 1 ? "is 1" : `are ${alerts.count}`} waiting now. Let's look at one; nothing will change.`
          : "When someone can't make it, the bell lights up with a request and a suggested replacement. There are none right now.",
        before: toTop,
      },
      ...(hasRequests
        ? [
            {
              scene: "request",
              target: "request.people",
              radius: 16,
              title: "Who can't come",
              body: "The person who can't make it, and the replacement the app suggests for their slot.",
            },
            {
              scene: "request",
              target: "request.suggested",
              radius: 16,
              title: "How good a pick",
              body: "The bar under the suggestion is the same fit meter as the pickers: green is a great choice, red a poor one. It accounts for age, rest since they last served, reliability and how often they've stepped in lately.",
            },
            {
              scene: "request",
              target: "request.accept",
              radius: 12,
              title: "Accept",
              body: "Puts the suggested person in the slot and tells them.",
            },
            {
              scene: "request",
              target: "request.choose",
              radius: 12,
              title: "Choose someone else",
              body: "Opens everyone available, best fit first, if you'd rather pick yourself.",
            },
            {
              scene: "request",
              target: "request.later",
              radius: 12,
              title: "Skip or delete",
              body: "Skip leaves the request for later. Delete Request removes it if it's no longer needed.",
            },
          ]
        : []),
      {
        target: tourRefs.help,
        radius: 20,
        title: "That's it",
        body: "Tap ? any time to replay this tour.",
      },
    ],
    [tourRefs, toTop, tourNotifyIndex, tourChangedKey, altarServers.length, hasHistory, hasRequests, alerts.count]
  );


  useEffect(() => {
    const unsub = onSnapshot(
      doc(getFirestore(), "users", user.uid),
      (doc) => {
        if (doc.exists) {
          const data = doc.data();
          if (data?.church && data.church !== churchId)
            setChurchId(data.church);
          else if (!data?.church) setWeeksLoaded(true);
        } else {
          setWeeksLoaded(true);
        }
      },
      (err) => console.error("Error fetching user:", err)
    );
    return () => unsub();
  }, [user.uid, churchId]);

  useEffect(() => {
    if (!churchId) return;
    const unsub = onSnapshot(
      doc(getFirestore(), "churches", churchId),
      (doc) => {
        if (doc.exists) {
          const data = doc.data() || {};
          setAltarServersCount(data.altarServers || 0);
          setChurchData(data);
        }
      },
      (err) => console.error("Error fetching church:", err)
    );
    return () => unsub();
  }, [churchId]);

  useEffect(() => {
    if (!churchId || !ready) return;
    const nextSundayFallback = () => {
      const today = new Date();
      const nextSunday = getWeekStart(today);
      if (nextSunday <= today) nextSunday.setDate(nextSunday.getDate() + 7);
      return generateWeeks(nextSunday, 5);
    };
    // Live, so a week the backend generates (or archives) while the editor is
    // open shows up without leaving the screen. Weeks before today are
    // ignored: the backend archives each one on its Sunday, so an older doc is
    // a leftover the device's offline cache never saw deleted, and anchoring on
    // it started the editor months in the past.
    const unsub = onSnapshot(
      collection(getFirestore(), "churches", churchId, "schedule"),
      (snapshot) => {
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        const scheduleDates = snapshot.docs
          .map((doc) => ({
            id: doc.id,
            date: parseDate(doc.id, DATE_FORMATS.SCHEDULE),
          }))
          .filter((item) => item.date !== null && item.date >= today)
          .sort((a, b) => a.date - b.date);
        if (scheduleDates.length === 0) {
          setAvailableWeeks(nextSundayFallback());
        } else {
          let earliestSunday = scheduleDates.find(
            (d) => d.date.getDay() === 0,
          )?.date;
          if (!earliestSunday)
            earliestSunday = getWeekStart(scheduleDates[0].date);
          setAvailableWeeks(generateWeeks(earliestSunday, 5));
        }
        setWeeksLoaded(true);
      },
      (err) => {
        console.error("Error fetching schedules:", err);
        setAvailableWeeks(nextSundayFallback());
        setWeeksLoaded(true);
      },
    );
    return () => unsub();
  }, [churchId, ready]);

  useEffect(() => {
    if (!churchId) return;
    const fetchArchivedWeeks = async () => {
      try {
        const snapshot = await getDocs(
          collection(getFirestore(), "churches", churchId, "archive")
        );
        const archived = snapshot.docs
          .map((doc) => ({
            id: doc.id,
            date: parseDate(doc.id, DATE_FORMATS.SCHEDULE),
          }))
          .filter((item) => item.date !== null)
          .sort((a, b) => b.date - a.date)
          .map((item) => item.id);
        setArchivedWeeks(archived);
      } catch (err) {
        console.error("Error fetching archived weeks:", err);
        setArchivedWeeks([]);
      }
    };
    fetchArchivedWeeks();
  }, [churchId]);

  useEffect(() => {
    if (availableWeeks.length > 0 && !selectedWeek)
      setSelectedWeek(availableWeeks[0]);
  }, [availableWeeks, selectedWeek]);

  useEffect(() => {
    if (!churchId || !selectedWeek) return;

    const collectionPath = isViewingArchived ? "archive" : "schedule";

    // Listen to the one document we actually read. This used to subscribe to
    // the entire schedule/archive collection and then .find() the selected
    // week out of it, which meant every write to any other week re-delivered
    // and re-parsed the whole collection.
    const unsub = onSnapshot(
      doc(getFirestore(), "churches", churchId, collectionPath, selectedWeek),
      (scheduleDoc) => {
        if (scheduleDoc?.exists) {
          setWeek(selectedWeek);
          const data = scheduleDoc.data();
          const readersObj = {},
            readersDisplay = {};
          readings.forEach((reading) => {
            readersObj[reading] = data[reading];
            readersDisplay[displayNames[reading]] =
              data[reading]?.name || "Select Reader";
          });
          setCurrentReaders(readersObj);
          setAssignedReaders(readersDisplay);
          const fetchedAltarServers = data.altar || [];
          setAltarServers(fetchedAltarServers);
          const serverAssignments = {};
          fetchedAltarServers.forEach((server, i) => {
            serverAssignments[i] = server.name;
          });
          setAssignedServers(serverAssignments);
          setServers(
            fetchedAltarServers.map((_, i) => `Altar Server ${i + 1}`),
          );
          rawExtraRef.current = data.extra || [];
          const extraServers = (data.extra || [])
            .filter((s) => s.name !== "N/A" && s.uid)
            .sort((a, b) =>
              a.name
                .split(" ")[0]
                .toLowerCase()
                .localeCompare(b.name.split(" ")[0].toLowerCase()),
            );
          setAvailableServers(extraServers);

          // Collect all scheduled deacon UIDs for token fetching
          const scheduledUids = new Set();
          readings.forEach((reading) => {
            if (data[reading]?.uid) scheduledUids.add(data[reading].uid);
          });
          fetchedAltarServers.forEach((server) => {
            if (server?.uid) scheduledUids.add(server.uid);
          });
          fetchDeaconTokens(Array.from(scheduledUids));

          setupUserListeners(extraServers);
        } else {
          resetScheduleData();
        }
      },
      (err) => console.error("Error listening to schedule week:", err),
    );
    return () => {
      unsub();
      cleanupUserListeners();
    };
  }, [churchId, selectedWeek, isViewingArchived]);

  /**
   * FCM tokens for the scheduled servants, falling back to a child's parent.
   *
   * Two chunked passes instead of up to 2n individual reads: one for the uids
   * themselves, then one for whichever of them turned out to be child profiles
   * pointing at a parent. Cost goes from 2n round-trips to
   * ceil(n/30) + ceil(parents/30).
   */
  const fetchDeaconTokens = async (uids) => {
    const tokens = {};
    const isChild = {};

    const docs = await getDocsByIds("users", uids);

    // Collect the parents we still need before reading any of them.
    const parentUidByChild = new Map();
    docs.forEach((data, uid) => {
      if (data?.fcmTokens && Object.keys(data.fcmTokens).length > 0) {
        tokens[uid] = data.fcmTokens;
        isChild[uid] = false;
      } else if (data?.parent) {
        parentUidByChild.set(uid, data.parent);
      }
    });

    if (parentUidByChild.size > 0) {
      const parents = await getDocsByIds(
        "users",
        Array.from(parentUidByChild.values())
      );
      parentUidByChild.forEach((parentUid, childUid) => {
        const parentData = parents.get(parentUid);
        if (parentData?.fcmTokens && Object.keys(parentData.fcmTokens).length > 0) {
          tokens[childUid] = parentData.fcmTokens;
          isChild[childUid] = true;
        }
      });
    }

    setDeaconTokens(tokens);
    setDeaconIsChild(isChild);
  };

  const resetScheduleData = () => {
    rawExtraRef.current = [];
    setWeek(selectedWeek);
    setCurrentReaders({});
    setAssignedReaders({});
    setAltarServers([]);
    setAssignedServers({});
    setServers([]);
    setAvailableServers([]);
    // Serve dates are cleared by cleanupUserListeners() below.
    setDeaconTokens({});
    setDeaconIsChild({});
    cleanupUserListeners();
  };

  const handleWeekSelect = (w, isArchived = false) => {
    setSelectedWeek(w);
    setIsViewingArchived(isArchived);
    setShowWeekSelector(false);
    setShowArchivedWeeks(false);
  };

  const openProfile = (userId) => {
    if (userId) {
      setSelectedUserId(userId);
      setProfileModalVisible(true);
    }
  };
  const closeProfile = () => {
    setSelectedUserId(null);
    setProfileModalVisible(false);
  };

  /**
   * `switched_weeks` bookkeeping for whichever week is being edited.
   *
   * The rule is symmetric, and deliberately so: taking somebody out of a slot for
   * `selectedWeek` records that week against them, and putting anybody into a slot
   * for that same week clears it again. Removing a deacon and then adding them
   * straight back therefore leaves no mark, instead of the old behaviour where the
   * entry stuck around once written.
   *
   * `arrayUnion`/`arrayRemove` on the stored week key means this stays idempotent
   * — two admins doing the same thing cannot produce a duplicate entry, and the
   * counts in DeaconEdits are a plain length.
   *
   * Best-effort by design. Children live on their parent's document and have no
   * `users` doc of their own, so `update` rejects for them; that must not undo a
   * schedule change the admin already made and saw take effect.
   */
  const updateSwitchedWeek = async (server, op) => {
    if (!server?.uid || !selectedWeek) return;
    // add_server backfills empty slots with `{name: "N/A", uid: <uuid>}`. Those
    // uuids are not people and have no user document.
    if (server.name === "N/A") return;
    try {
      await updateDoc(doc(getFirestore(), "users", server.uid), {
        switched_weeks:
          op === "add"
            ? arrayUnion(selectedWeek)
            : arrayRemove(selectedWeek),
      });
    } catch (err) {
      console.error("Error updating switched_weeks:", server.uid, err);
    }
  };

  // A swap always pulls the incoming servant out of `extra` (that is the only list
  // the selection modal offers), so the outgoing one lands in `extra` — i.e. off
  // the schedule for this week. Both sides of that are recorded.
  const applySwitch = async (outgoing, incoming) => {
    if (!outgoing?.uid || outgoing.uid === incoming?.uid) return;
    await Promise.all([
      updateSwitchedWeek(outgoing, "add"),
      updateSwitchedWeek(incoming, "remove"),
    ]);
  };

  // The picker closes right away so the spinner on the row itself is visible
  // while switch-server runs.
  const assignReader = async (index, newReader) => {
    setReaderDropdownIndex(null);
    if (!week || isViewingArchived) return;
    const readingKey = readings[index];
    const oldReader = currentReaders[readingKey];
    if (!oldReader?.uid) return;
    await runPending(`reader-${index}`, async () => {
      try {
        await callFunction(
          user,
          "https://switch-server-hy6oofbihq-uc.a.run.app",
          { church: churchId, week: week, firstServer: oldReader.uid, secondServer: newReader.uid },
          "Failed to assign reader.",
          true,
        );
        await waitForDoc(weekRef(), (d) => d?.[readingKey]?.uid === newReader.uid);
        await applySwitch(oldReader, newReader);
      } catch (err) {
        console.error("Error assigning reader:", err);
      }
    });
  };

  const assignServer = async (index, newServer) => {
    setServerDropdownIndex(null);
    if (!week || isViewingArchived) return;
    const oldServer = altarServers[index];
    if (!oldServer?.uid) return;
    await runPending(`server-${index}`, async () => {
      try {
        await callFunction(
          user,
          "https://switch-server-hy6oofbihq-uc.a.run.app",
          { church: churchId, week: week, firstServer: oldServer.uid, secondServer: newServer.uid },
          "Failed to assign server.",
          true,
        );
        await waitForDoc(weekRef(), (d) => d?.altar?.[index]?.uid === newServer.uid);
        await applySwitch(oldServer, newServer);
      } catch (err) {
        console.error("Error assigning server:", err);
      }
    });
  };

  const handleAddServer = async () => {
    if (!churchId || !week || servers.length >= 6 || isViewingArchived) return;
    // add_server always promotes the *first* raw extra, and remove_server puts the
    // person it removed at the front of that list — so this is exactly the deacon
    // who is about to go back into the altar, including the one just removed.
    const promoted = rawExtraRef.current[0];
    const countBefore = altarServers.length;
    await runPending("add", async () => {
      try {
        await callFunction(
          user,
          "https://add-server-hy6oofbihq-uc.a.run.app",
          { church: churchId, week: week },
          "Failed to add server.",
          true,
        );
        await waitForDoc(weekRef(), (d) => (d?.altar?.length ?? 0) > countBefore);
        await updateSwitchedWeek(promoted, "remove");
        // A frame later, so the new row has been laid out before scrolling to it.
        requestAnimationFrame(() =>
          scrollViewRef.current?.scrollToEnd({ animated: false }),
        );
      } catch (err) {
        console.error("Error adding server:", err);
      }
    });
  };

  const removeServerFromSchedule = async (index) => {
    if (!churchId || !week || isViewingArchived) return;
    const serverToRemove = altarServers[index];
    if (!serverToRemove?.uid) return;
    await runPending(`remove-${index}`, async () => {
      try {
        await callFunction(
          user,
          "https://remove-server-hy6oofbihq-uc.a.run.app",
          { church: churchId, week: week, server: serverToRemove.uid },
          "Failed to remove server.",
          true,
        );
        await waitForDoc(
          weekRef(),
          (d) => !(d?.altar || []).some((s) => s?.uid === serverToRemove.uid),
        );
        await updateSwitchedWeek(serverToRemove, "add");
      } catch (err) {
        console.error("Error removing server:", err);
      }
    });
  };

  // The church-wide standard. Re-slices every week that was not given its own
  // count with the per-week Add / Remove above.
  const changeDefaultServers = async (delta) => {
    if (!churchId || !week) return;
    const next = altarServersCount + delta;
    if (next < 0 || next > 6) return;
    await runPending("default", async () => {
      try {
        await callFunction(
          user,
          "https://set-altar-servers-hy6oofbihq-uc.a.run.app",
          { church: churchId, week, delta },
          "Failed to change the standard number of altar servers.",
          true,
        );
        await waitForDoc(
          doc(getFirestore(), "churches", churchId),
          (d) => (d?.altarServers || 0) === next,
        );
      } catch (err) {
        console.error("Error changing default altar servers:", err);
      }
    });
  };

  // Notification functions
  const openNotify = (uid, name) => {
    const tokens = deaconTokens[uid];
    if (!tokens || Object.keys(tokens).length === 0) return;
    setNotifyTokens(Object.values(tokens));
    setNotifyUid(uid);
    setNotifyDeaconName(name);
    const weekDisplay = formatWeekDisplay(selectedWeek);
    const isChild = deaconIsChild[uid];

    if (isChild) {
      // Message for parents
      setNotifyTitle("Your Child is Scheduled to Serve");
      setNotifyMsg(
        `${name} is scheduled to serve on ${weekDisplay}. Please open the app to confirm their availability.`,
      );
    } else {
      // Message for the deacon themselves
      setNotifyTitle("You're Scheduled to Serve");
      setNotifyMsg(
        `You are scheduled to serve on ${weekDisplay}. Please open the app to confirm your availability.`,
      );
    }
    setNotifyVisible(true);
  };

  const sendNotify = () => {
    if (!notifyTitle.trim() || !notifyMsg.trim()) {
      Alert.alert("Missing Info", "Please enter title and message.");
      return;
    }
    callFunction(
      user,
      NOTIFICATION_URL,
      {
        tokens: notifyTokens,
        title: notifyTitle.trim(),
        message: notifyMsg.trim(),
        // Lands the reminder in the schedule audit (backend/functions/files/audit.py).
        audit: {
          church: churchId,
          week: selectedWeek,
          uid: notifyUid,
          name: notifyDeaconName,
        },
      },
      "Failed to send notification.",
    );
    setNotifyVisible(false);
    Alert.alert("Sent", "Notification sent.");
  };

  const displayedWeeks = showArchivedWeeks ? archivedWeeks : availableWeeks;

  // Was an inline renderItem calling formatWeekDisplay — i.e. Intl's
  // toLocaleDateString — for every mounted row on every render. The label is now
  // cached per date in utils/dateKeys.js.
  const renderWeekItem = useCallback(
    ({ item }) => (
      <WeekItemRow
        week={item}
        label={formatWeekDisplay(item)}
        isSelected={selectedWeek === item && isViewingArchived === showArchivedWeeks}
        isArchived={showArchivedWeeks}
        onPress={handleWeekSelect}
      />
    ),
    [selectedWeek, isViewingArchived, showArchivedWeeks, handleWeekSelect]
  );

  if (!ready || !weeksLoaded) {
    return <SkeletonScreen variant="cards" count={8} />;
  }

  return (
    <View style={styles.container}>
      {availableWeeks.length > 0 && (
        <View style={styles.headerContainer}>
          <TouchableOpacity
            ref={tourRefs.week}
            style={styles.weekSelectorTouch}
            onPress={() => setShowWeekSelector(true)}
            activeOpacity={0.8}
          >
           <GlassSurface
            style={[
              styles.weekSelector,
              isViewingArchived && styles.archivedWeekSelector,
            ]}
            interactive
           >
            <View style={styles.weekSelectorContent}>
              <View style={styles.weekLabelRow}>
                <Text style={styles.weekLabel}>Week of</Text>
                {isViewingArchived && (
                  <View style={styles.archivedBadge}>
                    <Text style={styles.archivedBadgeText}>Archived</Text>
                  </View>
                )}
              </View>
              <Text style={styles.weekSelectorText}>
                {formatWeekDisplay(selectedWeek)}
              </Text>
            </View>
            <View style={styles.weekSelectorIconContainer}>
              <Text style={styles.weekSelectorIcon}>▼</Text>
            </View>
           </GlassSurface>
          </TouchableOpacity>
          <TouchableOpacity
            ref={tourRefs.history}
            style={styles.historyButtonTouch}
            onPress={() => setAuditVisible(true)}
            activeOpacity={0.8}
            accessibilityLabel="Schedule history"
          >
            <GlassSurface style={styles.historyButton} interactive>
              <Icon name="history" size={24} color={t.accentText} />
            </GlassSurface>
          </TouchableOpacity>
        </View>
      )}

      {isViewingArchived && (
        <View style={styles.archivedBanner}>
          <Text style={styles.archivedBannerText}>
            Viewing archived week (read-only)
          </Text>
        </View>
      )}

      <ScrollView
        style={styles.scrollView}
        contentContainerStyle={{ paddingBottom: 90 + tabBarInset }}
        ref={scrollViewRef}
        showsVerticalScrollIndicator={false}
      >
       {/* Glass panes can't sample other glass, so without a shared container
           each card refracts the shadow of the one above it and the 12pt gaps
           fill with a grey band in light mode. spacing 0 keeps them separate. */}
       <GlassContainer spacing={0}>
        <View style={styles.sectionHeaderContainer}>
          <Text style={styles.sectionHeader}>Assign Readers</Text>
        </View>
        {readings.map((item, index) => {
          const reader = currentReaders[item];
          const readerStatus = reader?.status;
          const hasToken = reader?.uid && !!deaconTokens[reader.uid];
          return (
            <TouchableOpacity
              key={index}
              onPress={() => openProfile(reader?.uid)}
              disabled={!reader?.uid}
              activeOpacity={1}
            >
             <GlassSurface style={styles.listItem}>
              <View style={styles.listItemContent}>
                <View style={styles.readerLeftContent}>
                  <Text
                    style={[
                      styles.itemText,
                      !reader?.uid && styles.disabledText,
                    ]}
                  >
                    {displayNames[item]}
                  </Text>
                  <StatusBadge status={readerStatus} align="right" />
                </View>
                <View style={styles.readerRightContent}>
                  {!isViewingArchived && hasToken && (
                    <TouchableOpacity
                      ref={index === tourNotifyIndex ? tourRefs.notify : undefined}
                      style={styles.notifyBtn}
                      onPress={(e) => {
                        e.stopPropagation();
                        openNotify(reader.uid, reader.name);
                      }}
                    >
                      <Icon name="bell-outline" size={18} color={t.warning} />
                    </TouchableOpacity>
                  )}
                  <TouchableOpacity
                    ref={index === 0 ? tourRefs.reader : undefined}
                    style={[
                      styles.dropdown,
                      (isViewingArchived ||
                        (isBusy && pendingAction !== `reader-${index}`)) &&
                        styles.disabledDropdown,
                    ]}
                    onPress={() =>
                      !isViewingArchived && setReaderDropdownIndex(index)
                    }
                    disabled={isViewingArchived || isBusy}
                  >
                    <View style={styles.dropdownInner}>
                      {pendingAction === `reader-${index}` && (
                        <ActivityIndicator size="small" color={t.accentText} style={styles.dropdownSpinner} />
                      )}
                      <Text style={styles.dropdownText}>
                        {assignedReaders[displayNames[item]] || "Select Reader"}
                      </Text>
                    </View>
                  </TouchableOpacity>
                </View>
              </View>
              <SlotChangeBadge
                change={changedSlots[item]}
                personName={reader?.name}
                tourRef={tourChangedKey === item ? tourRefs.changed : undefined}
              />
             </GlassSurface>
            </TouchableOpacity>
          );
        })}

        <View style={styles.altarSectionHeaderContainer}>
          <Text style={styles.sectionHeader}>Altar Servers</Text>
          <View ref={tourRefs.altarCount} collapsable={false} style={styles.serverInfoContainer}>
            {!isViewingArchived && (
              <TouchableOpacity
                onPress={() => changeDefaultServers(-1)}
                disabled={altarServersCount <= 0 || isBusy}
                style={styles.stepperButton}
                accessibilityLabel="Decrease the standard number of altar servers"
              >
                <Icon name="minus" size={16} color={altarServersCount <= 0 || isBusy ? (t.isDark ? "#555" : t.textTertiary) : t.accentText} />
              </TouchableOpacity>
            )}
            {pendingAction === "default" ? (
              <ActivityIndicator size="small" color={t.accentText} style={styles.countSpinner} />
            ) : (
              <Text style={styles.serverCountText}>
                {altarServersCount} by default
              </Text>
            )}
            {!isViewingArchived && (
              <TouchableOpacity
                onPress={() => changeDefaultServers(1)}
                disabled={altarServersCount >= 6 || isBusy}
                style={styles.stepperButton}
                accessibilityLabel="Increase the standard number of altar servers"
              >
                <Icon name="plus" size={16} color={altarServersCount >= 6 || isBusy ? (t.isDark ? "#555" : t.textTertiary) : t.accentText} />
              </TouchableOpacity>
            )}
            <TouchableOpacity
              onPress={() => setShowInfoModal(true)}
              style={styles.infoButton}
            >
              <Text style={styles.infoIcon}>ⓘ</Text>
            </TouchableOpacity>
          </View>
        </View>
        {servers.map((_, index) => {
          const server = altarServers[index];
          const serverStatus = server?.status;
          const hasToken = server?.uid && !!deaconTokens[server.uid];
          return (
            <TouchableOpacity
              key={index}
              onPress={() => openProfile(server?.uid)}
              disabled={!server?.uid}
              activeOpacity={1}
            >
             <GlassSurface style={styles.listItem}>
              <View style={styles.serverItemContent}>
                <View style={styles.serverLeftContent}>
                  <View style={styles.serverDropdownRow}>
                    <TouchableOpacity
                      style={[
                        styles.dropdown,
                        (isViewingArchived ||
                          (isBusy && pendingAction !== `server-${index}`)) &&
                          styles.disabledDropdown,
                      ]}
                      onPress={() =>
                        !isViewingArchived && setServerDropdownIndex(index)
                      }
                      disabled={isViewingArchived || isBusy}
                    >
                      <View style={styles.dropdownInner}>
                        {pendingAction === `server-${index}` && (
                          <ActivityIndicator size="small" color={t.accentText} style={styles.dropdownSpinner} />
                        )}
                        <Text
                          style={[
                            styles.dropdownText,
                            !server?.uid && styles.disabledText,
                          ]}
                        >
                          {assignedServers[index] || "Select Server"}
                        </Text>
                      </View>
                    </TouchableOpacity>
                    {!isViewingArchived && hasToken && (
                      <TouchableOpacity
                        style={styles.notifyBtn}
                        onPress={(e) => {
                          e.stopPropagation();
                          openNotify(server.uid, server.name);
                        }}
                      >
                        <Icon name="bell-outline" size={18} color={t.warning} />
                      </TouchableOpacity>
                    )}
                  </View>
                  <StatusBadge status={serverStatus} align="left" />
                </View>
                {!isViewingArchived && (
                  <TouchableOpacity
                    ref={index === 0 ? tourRefs.remove : undefined}
                    onPress={() => removeServerFromSchedule(index)}
                    disabled={isBusy}
                    style={styles.removeTouchable}
                    accessibilityState={{ busy: pendingAction === `remove-${index}` }}
                  >
                    {pendingAction === `remove-${index}` ? (
                      <ActivityIndicator size="small" color={t.danger} />
                    ) : (
                      <Text
                        style={[styles.removeButton, isBusy && styles.disabledText]}
                      >
                        Remove
                      </Text>
                    )}
                  </TouchableOpacity>
                )}
              </View>
              <SlotChangeBadge
                change={server?.uid ? changedSlots[`altar:${server.uid}`] : null}
                personName={server?.name}
                tourRef={server?.uid && tourChangedKey === `altar:${server.uid}` ? tourRefs.changed : undefined}
              />
             </GlassSurface>
            </TouchableOpacity>
          );
        })}
       </GlassContainer>
      </ScrollView>

      {!isViewingArchived && (
        <TouchableOpacity
          ref={tourRefs.add}
          style={[styles.addButton, { bottom: floatingBottom(20, tabBarInset) }, isBusy && styles.addButtonBusy]}
          onPress={handleAddServer}
          disabled={isBusy}
          accessibilityState={{ busy: pendingAction === "add" }}
        >
          {pendingAction === "add" ? (
            <View style={styles.addButtonInner}>
              <ActivityIndicator size="small" color={t.onAccent} style={styles.dropdownSpinner} />
              <Text style={styles.addButtonText}>Adding…</Text>
            </View>
          ) : (
            <Text style={styles.addButtonText}>Add Altar Server This Week</Text>
          )}
        </TouchableOpacity>
      )}

      <ServerSelectionModal
        visible={serverDropdownIndex !== null && !isViewingArchived}
        onClose={() => setServerDropdownIndex(null)}
        onSelect={(server) => assignServer(serverDropdownIndex, server)}
        servers={availableServers}
        lastServeData={lastServeData}
        nextServeData={nextServeData}
        selectedWeek={selectedWeek}
        title="Select Server"
        showNextServe={true}
        fit={serverFit}
      />
      <ServerSelectionModal
        visible={readerDropdownIndex !== null && !isViewingArchived}
        onClose={() => setReaderDropdownIndex(null)}
        onSelect={(reader) => assignReader(readerDropdownIndex, reader)}
        servers={availableServers}
        lastServeData={lastServeData}
        nextServeData={nextServeData}
        selectedWeek={selectedWeek}
        title={readerDropdownIndex !== null ? `Select ${displayNames[readings[readerDropdownIndex]]} Reader` : "Select Reader"}
        showNextServe={true}
        fit={readerFit}
      />

      <Modal
        visible={showWeekSelector}
        transparent
        animationType="fade"
        onRequestClose={() => {
          setShowWeekSelector(false);
          setShowArchivedWeeks(false);
        }}
      >
        <TouchableOpacity
          style={styles.modalOverlay}
          activeOpacity={1}
          onPress={() => {
            setShowWeekSelector(false);
            setShowArchivedWeeks(false);
          }}
        >
          <TouchableOpacity activeOpacity={1} style={styles.modalWrapper}>
            <GlassSurface sheet style={styles.modalContent}>
              <View style={styles.modalHeader}>
                <Text style={styles.modalTitle}>
                  {showArchivedWeeks ? "Archived Weeks" : "Select Week"}
                </Text>
                <TouchableOpacity
                  style={styles.modalCloseButton}
                  onPress={() => {
                    setShowWeekSelector(false);
                    setShowArchivedWeeks(false);
                  }}
                >
                  <Text style={styles.modalCloseX}>×</Text>
                </TouchableOpacity>
              </View>

              <FlatList
                {...LIST_PERF}
                data={displayedWeeks}
                keyExtractor={weekKeyExtractor}
                showsVerticalScrollIndicator={false}
                ListEmptyComponent={() => (
                  <View style={styles.emptyListContainer}>
                    <Text style={styles.emptyListText}>
                      {showArchivedWeeks
                        ? "No archived weeks found"
                        : "No weeks available"}
                    </Text>
                  </View>
                )}
                renderItem={renderWeekItem}
                ItemSeparatorComponent={WeekSeparator}
                ListFooterComponent={() =>
                  archivedWeeks.length > 0 && !showArchivedWeeks ? (
                    <TouchableOpacity
                      style={styles.archiveToggle}
                      onPress={() => setShowArchivedWeeks(true)}
                    >
                      <Text style={styles.archiveToggleText}>
                        View previous weeks
                      </Text>
                    </TouchableOpacity>
                  ) : showArchivedWeeks ? (
                    <TouchableOpacity
                      style={styles.archiveToggle}
                      onPress={() => setShowArchivedWeeks(false)}
                    >
                      <Text style={styles.archiveToggleText}>
                        ← Back to current weeks
                      </Text>
                    </TouchableOpacity>
                  ) : null
                }
              />
            </GlassSurface>
          </TouchableOpacity>
        </TouchableOpacity>
      </Modal>

      <Modal
        visible={showInfoModal}
        transparent
        animationType="fade"
        onRequestClose={() => setShowInfoModal(false)}
      >
        <TouchableOpacity
          style={styles.modalOverlay}
          activeOpacity={1}
          onPress={() => setShowInfoModal(false)}
        >
          <TouchableOpacity activeOpacity={1} style={styles.infoModalWrapper}>
            <GlassSurface sheet style={styles.infoModalContent}>
              <View style={styles.infoModalHeader}>
                <Text style={styles.infoModalTitle}>Altar Servers</Text>
                <TouchableOpacity
                  style={styles.modalCloseButton}
                  onPress={() => setShowInfoModal(false)}
                >
                  <Text style={styles.modalCloseX}>×</Text>
                </TouchableOpacity>
              </View>
              <Text style={styles.infoModalText}>
                Add and Remove change this week only. That week keeps its own
                count even if the standard changes later.
                {"\n\n"}
                The − and + next to the count change the standard number of
                altar servers, and every week without its own count is
                updated to match.
              </Text>
              <TouchableOpacity
                style={styles.infoModalButton}
                onPress={() => setShowInfoModal(false)}
              >
                <Text style={styles.infoModalButtonText}>Got it</Text>
              </TouchableOpacity>
            </GlassSurface>
          </TouchableOpacity>
        </TouchableOpacity>
      </Modal>

      {/* Notification Modal */}
      {notifyVisible && (
        <TouchableWithoutFeedback onPress={Keyboard.dismiss}>
          <View style={styles.notifyOverlay}>
            <KeyboardAvoidingView
              behavior={Platform.OS === "ios" ? "padding" : "height"}
              style={styles.notifyAvoid}
            >
              <TouchableWithoutFeedback>
                <GlassSurface sheet style={styles.notifyModal}>
                  <View style={styles.notifyIconWrap}>
                    <Icon name="bell-ring" size={28} color={t.warning} />
                  </View>
                  <Text style={styles.notifyTitleText}>Send Notification</Text>
                  <Text style={styles.notifySubtitle}>
                    Notify {notifyDeaconName}
                  </Text>

                  <Text style={styles.notifyLabel}>Title</Text>
                  <TextInput
                    style={styles.notifyInput}
                    placeholder="Notification title"
                    placeholderTextColor={t.placeholder}
                    keyboardAppearance={t.keyboardAppearance}
                    value={notifyTitle}
                    onChangeText={setNotifyTitle}
                    autoFocus
                    returnKeyType="next"
                  />

                  <Text style={styles.notifyLabel}>Message</Text>
                  <TextInput
                    style={[styles.notifyInput, styles.notifyTextarea]}
                    placeholder="Notification message"
                    placeholderTextColor={t.placeholder}
                    keyboardAppearance={t.keyboardAppearance}
                    value={notifyMsg}
                    onChangeText={setNotifyMsg}
                    multiline
                    textAlignVertical="top"
                  />

                  <View style={styles.notifyBtns}>
                    <TouchableOpacity
                      style={styles.notifyCancelBtn}
                      onPress={() => setNotifyVisible(false)}
                    >
                      <Text style={styles.notifyCancelText}>Cancel</Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={styles.notifySendBtn}
                      onPress={sendNotify}
                    >
                      <Icon name="send" size={16} color={t.onAccent} />
                      <Text style={styles.notifySendText}>Send</Text>
                    </TouchableOpacity>
                  </View>
                </GlassSurface>
              </TouchableWithoutFeedback>
            </KeyboardAvoidingView>
          </View>
        </TouchableWithoutFeedback>
      )}

      <SpotlightTour visible={tour.visible} steps={tourSteps} scenes={tourScenes} onClose={tour.close} />

      <ScheduleAuditModal
        visible={auditVisible}
        onClose={() => setAuditVisible(false)}
        churchId={churchId}
        week={selectedWeek}
      />

      <IndividualProfile
        userId={selectedUserId}
        show={profileModalVisible}
        onClose={closeProfile}
        church={churchId}
        week={selectedWeek}
        currentEditingWeek={selectedWeek}
        family={null}
        url="https://unavailable-for-week-hy6oofbihq-uc.a.run.app"
      />
    </View>
  );
};

const useStyles = makeStyles((t) => ({
  container: { flex: 1, backgroundColor: t.background, padding: 20 },
  headerContainer: { marginBottom: 24, flexDirection: "row", alignItems: "stretch" },
  // Row direction so the inner surface's flex: 1 grows its width, not its
  // height — in the default column it collapsed to its padding and hid the week.
  weekSelectorTouch: { flex: 1, flexDirection: "row" },
  // The wrapper carries the original button's box (64 wide, stretched to the
  // week selector's height by the row); the surface just fills it.
  historyButtonTouch: { marginLeft: 10, width: 64 },
  historyButton: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: t.surface,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: t.border,
    alignItems: "center",
    justifyContent: "center",
  },
  scrollView: { flex: 1 },
  sectionHeader: { fontSize: 22, color: t.accentText, fontWeight: "600" },
  sectionHeaderContainer: { marginBottom: 14, marginTop: 10 },
  altarSectionHeaderContainer: {
    flexDirection: "row",
    alignItems: "baseline",
    marginBottom: 14,
    marginTop: 20,
  },
  serverInfoContainer: {
    flexDirection: "row",
    alignItems: "baseline",
    marginLeft: 12,
  },
  serverCountText: { fontSize: 13, color: t.textTertiary },
  infoButton: { paddingHorizontal: 4 },
  stepperButton: { paddingHorizontal: 6, paddingVertical: 2 },
  infoIcon: { fontSize: 13, color: t.textTertiary },
  listItem: {
    backgroundColor: t.surface,
    paddingVertical: 16,
    paddingHorizontal: 18,
    borderRadius: 14,
    marginBottom: 12,
    borderWidth: 1,
    borderColor: t.border,
  },
  listItemContent: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  readerLeftContent: {
    flexDirection: "column",
    alignItems: "flex-start",
    flex: 1,
  },
  readerRightContent: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  serverItemContent: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  serverLeftContent: {
    flexDirection: "column",
    alignItems: "flex-start",
    flex: 1,
  },
  serverDropdownRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  itemText: { color: t.text, fontSize: 16, fontWeight: "600" },
  disabledText: { color: t.textTertiary },
  dropdownContainer: {
    flexDirection: "row",
    alignItems: "center",
    flexShrink: 1,
  },
  // Light mode's glass cards are already grey, so the pill and its text
  // each take a stronger step or they blend into the card.
  dropdown: {
    backgroundColor: t.isDark ? t.fill : t.fillStrong,
    paddingVertical: 10,
    paddingHorizontal: 16,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: t.isDark ? t.border : t.borderStrong,
  },
  headerButtons: { flexDirection: "row", alignItems: "center" },
  disabledDropdown: {
    opacity: 0.5,
  },
  dropdownText: {
    color: t.isDark ? t.textSecondary : "#3A3A3C",
    fontSize: 15,
    fontWeight: "500",
  },
  dropdownInner: { flexDirection: "row", alignItems: "center" },
  dropdownSpinner: { marginRight: 8 },
  countSpinner: { marginHorizontal: 18, transform: [{ scale: 0.8 }] },
  removeButton: { color: t.dangerText, fontSize: 15, fontWeight: "600" },
  // Wide enough for "Remove", so swapping in the spinner doesn't shift the row.
  removeTouchable: { minWidth: 60, alignItems: "flex-end" },
  notifyBtn: {
    width: 40,
    height: 40,
    borderRadius: 12,
    backgroundColor: "rgba(255,159,10,0.12)",
    justifyContent: "center",
    alignItems: "center",
  },
  addButton: {
    backgroundColor: t.accent,
    paddingVertical: 16,
    paddingHorizontal: 24,
    borderRadius: 14,
    alignItems: "center",
    position: "absolute",
    bottom: 20,
    left: 20,
    right: 20,
  },
  addButtonText: { fontSize: 16, color: t.onAccent, fontWeight: "600" },
  addButtonBusy: { opacity: 0.7 },
  addButtonInner: { flexDirection: "row", alignItems: "center" },
  weekSelector: {
    flex: 1,
    backgroundColor: t.surface,
    paddingVertical: 18,
    paddingHorizontal: 20,
    borderRadius: 14,
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    borderWidth: 1,
    borderColor: t.border,
  },
  archivedWeekSelector: {
    borderColor: "rgba(255, 149, 0, 0.3)",
  },
  weekSelectorContent: { flex: 1 },
  weekLabelRow: {
    flexDirection: "row",
    alignItems: "center",
    marginBottom: 6,
  },
  weekLabel: {
    color: t.textSecondary,
    fontSize: 12,
    fontWeight: "600",
    textTransform: "uppercase",
    letterSpacing: 2,
  },
  archivedBadge: {
    backgroundColor: "rgba(255, 149, 0, 0.2)",
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 4,
    marginLeft: 10,
  },
  archivedBadgeText: {
    color: t.warningText,
    fontSize: 10,
    fontWeight: "600",
    textTransform: "uppercase",
  },
  weekSelectorText: { color: t.text, fontSize: 18, fontWeight: "600" },
  weekSelectorIconContainer: {
    backgroundColor: t.isDark ? t.fill : t.fillStrong,
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
  },
  weekSelectorIcon: { color: t.accentText, fontSize: 12 },
  archivedBanner: {
    backgroundColor: "rgba(255, 149, 0, 0.15)",
    paddingVertical: 10,
    paddingHorizontal: 16,
    borderRadius: 10,
    marginBottom: 16,
    borderWidth: 1,
    borderColor: "rgba(255, 149, 0, 0.3)",
  },
  archivedBannerText: {
    color: t.warningText,
    fontSize: 13,
    fontWeight: "500",
    textAlign: "center",
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: t.overlay,
    justifyContent: "center",
    alignItems: "center",
  },
  modalWrapper: { width: "90%", maxHeight: "70%" },
  modalContent: {
    backgroundColor: t.surface,
    borderRadius: 14,
    overflow: "hidden",
    borderWidth: 1,
    borderColor: t.border,
  },
  modalHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingHorizontal: 20,
    paddingVertical: 18,
    borderBottomWidth: 1,
    borderBottomColor: t.border,
  },
  modalTitle: { color: t.text, fontSize: 20, fontWeight: "600" },
  modalCloseButton: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: t.fill,
    alignItems: "center",
    justifyContent: "center",
  },
  modalCloseX: {
    color: t.textSecondary,
    fontSize: 24,
    fontWeight: "300",
    marginTop: -2,
  },
  archiveToggle: {
    paddingVertical: 16,
    paddingHorizontal: 20,
    borderTopWidth: 1,
    borderTopColor: t.border,
  },
  archiveToggleText: {
    color: t.textTertiary,
    fontSize: 14,
    fontWeight: "400",
    textAlign: "center",
  },
  modalItemContainer: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingVertical: 16,
    paddingHorizontal: 20,
  },
  weekItemContent: {
    flex: 1,
  },
  modalItem: { color: t.text, fontSize: 16, fontWeight: "500" },
  archivedLabel: {
    color: t.isDark ? "rgba(255, 149, 0, 0.7)" : t.warningText,
    fontSize: 12,
    marginTop: 4,
  },
  separator: {
    height: 1,
    backgroundColor: t.border,
    marginHorizontal: 20,
  },
  checkmark: { color: t.accentText, fontSize: 18, fontWeight: "600" },
  selectedWeekItem: { backgroundColor: t.accentFill },
  selectedWeekText: { color: t.accentText, fontWeight: "600" },
  emptyListContainer: {
    paddingVertical: 30,
    alignItems: "center",
  },
  emptyListText: {
    color: t.textTertiary,
    fontSize: 14,
  },
  infoModalWrapper: { width: "85%", maxWidth: 400 },
  infoModalContent: {
    backgroundColor: t.surface,
    borderRadius: 14,
    overflow: "hidden",
    borderWidth: 1,
    borderColor: t.border,
  },
  infoModalHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingHorizontal: 20,
    paddingVertical: 18,
    borderBottomWidth: 1,
    borderBottomColor: t.border,
  },
  infoModalTitle: { color: t.text, fontSize: 20, fontWeight: "600" },
  infoModalText: {
    color: t.textSecondary,
    fontSize: 15,
    lineHeight: 24,
    padding: 20,
  },
  infoModalButton: {
    backgroundColor: t.accent,
    marginHorizontal: 20,
    marginBottom: 20,
    paddingVertical: 14,
    borderRadius: 14,
    alignItems: "center",
  },
  infoModalButtonText: { color: t.onAccent, fontSize: 16, fontWeight: "600" },
  statusBadge: {
    flexDirection: "row",
    alignItems: "center",
    marginTop: 6,
  },
  statusBadgeRight: {
    alignSelf: "flex-start",
  },
  statusDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    marginRight: 6,
  },
  statusText: {
    fontSize: 12,
    fontWeight: "500",
  },
  // Notification Modal Styles
  notifyOverlay: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: t.overlay,
    justifyContent: "center",
    alignItems: "center",
    zIndex: 9999,
  },
  notifyAvoid: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    width: "100%",
  },
  notifyModal: {
    backgroundColor: t.surface,
    borderRadius: 24,
    width: "90%",
    maxWidth: 360,
    padding: 24,
  },
  notifyIconWrap: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: "rgba(255,159,10,0.12)",
    justifyContent: "center",
    alignItems: "center",
    alignSelf: "center",
    marginBottom: 16,
  },
  notifyTitleText: {
    fontSize: 22,
    fontWeight: "700",
    color: t.text,
    textAlign: "center",
  },
  notifySubtitle: {
    fontSize: 14,
    color: t.textTertiary,
    textAlign: "center",
    marginTop: 4,
    marginBottom: 24,
  },
  notifyLabel: {
    fontSize: 13,
    fontWeight: "500",
    color: t.textSecondary,
    marginBottom: 8,
  },
  notifyInput: {
    backgroundColor: t.fill,
    borderRadius: 12,
    paddingHorizontal: 16,
    paddingVertical: 14,
    color: t.text,
    fontSize: 15,
    marginBottom: 16,
  },
  notifyTextarea: { height: 100, paddingTop: 14 },
  notifyBtns: { flexDirection: "row", gap: 12, marginTop: 8 },
  notifyCancelBtn: {
    flex: 1,
    paddingVertical: 14,
    borderRadius: 12,
    backgroundColor: t.fill,
    alignItems: "center",
  },
  notifyCancelText: {
    fontSize: 15,
    fontWeight: "600",
    color: t.textSecondary,
  },
  notifySendBtn: {
    flex: 1,
    flexDirection: "row",
    paddingVertical: 14,
    borderRadius: 12,
    backgroundColor: t.warning,
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
  },
  notifySendText: { fontSize: 15, fontWeight: "600", color: t.onAccent },
}));

export default EditSchedule;
