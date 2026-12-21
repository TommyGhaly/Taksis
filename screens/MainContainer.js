import React, { useEffect, useState, useCallback, useRef, useMemo } from "react";
import {
  View,
  Text,
  ScrollView,
  RefreshControl,
  Modal,
  TouchableOpacity,
  ActivityIndicator,
  Linking,
  Platform,
  AppState,
  useWindowDimensions,
} from "react-native";
import {
  NavigationContainer,
  createNavigationContainerRef,
} from "@react-navigation/native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  makeStyles,
  useTheme,
  useNavigationTheme,
  GlassBackdrop,
  FLOATING_TAB_HEIGHT,
  FLOATING_TAB_MARGIN,
} from "../theme";
import { createBottomTabNavigator } from "@react-navigation/bottom-tabs";
import { createDrawerNavigator } from "@react-navigation/drawer";
import Icon from "react-native-vector-icons/FontAwesome";
import IconMCI from "react-native-vector-icons/MaterialCommunityIcons";
let Updates = null;
try { Updates = require("expo-updates"); } catch {}
import Constants from "expo-constants";
import HomeScreenNavigation from "./Home/HomeScreenNavigator";
import AlhanNavigator from "./Alhan/AlhanNavigator";
import SundaySchoolNavigator from "./SundaySchool/SundaySchoolNavigator";
import YouthMeetingNavigator from "./YouthMeeting/YouthMeetingNavigator";
import LearnItNavigation from "./LearnIt/LearnItNavigation";
import SettingsNavigation from "./Settings/SettingsNavigation";
import ServantsMeetingNavigator from "./ServantsMeeting/ServantsMeetingNavigator";
import ServantsAdmin from "./AdminScreens/ServantsAdmin";
import AlhanAdmin from "./AdminScreens/AlhanAdmin";
import AdminManager from "./AdminScreens/AdminManager";
import EditSchedule from "./AdminScreens/EditSchedule";
import DeaconEdits from "./AdminScreens/DeaconEdits";
import TrafficManager from "./AdminScreens/TrafficManager";
import PaschaManager from "./AdminScreens/PaschaManager";
import PaschaHomePage from "./Pascha/PaschaHomePage";
import DatabaseManager from "./AdminScreens/DatabaseManager";
import UnavailableRequestModal from "../components/unavailableRequestModal";
import UnavailableAlertsBell, { UnavailableAlertsContext } from "../components/UnavailableAlertsBell";
import CustomDrawerContent from "../components/customDrawer";
import {
  collection,
  deleteDoc,
  doc as firestoreDoc,
  getDoc,
  getDocs,
  getFirestore,
  onSnapshot,
  updateDoc,
} from "@react-native-firebase/firestore";
import { getAuth } from "@react-native-firebase/auth";
import CustomHeader from "../components/customHeader";
import LoadingWheel from "../components/LoadingWheel";
import { usePendingRoute } from "../utils/deepLinks";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as avatarCache from "../utils/avatarCache";
import useServeDates from "../hooks/useServeDates";
import withContentColumn from "../components/ContentColumn";
import { WIDE_MIN } from "../hooks/useResponsiveLayout";

// Last known roles, so a cold start can render the tab bar without waiting on
// the network.
const ROLES_CACHE_KEY = "mainContainer_roles_v1";

const shellNavigationRef = createNavigationContainerRef();

const Tab = createBottomTabNavigator();
const Drawer = createDrawerNavigator();

// ── iPad layout ──────────────────────────────────────────────────────────────
//
// Every screen is wrapped once, here, in a centered column (see
// components/ContentColumn.js) — on a phone the wrapper is a no-op. The nested
// stacks all hide their own headers, so wrapping a navigator puts every screen
// it pushes (a profile, a settings page) in the same column.
//
// Widths: 760 suits lists and forms. The two schedule-style admin screens get
// more because they lay cards out in a grid and use the room.
// Pascha keeps its near-black backdrop in dark mode; in light it follows the app.
const PASCHA_BG = (t) => (t.isDark ? "#0f0f0f" : t.background);
const col = withContentColumn;
const HomeScreenNavigationCol     = col(HomeScreenNavigation);
const SundaySchoolNavigatorCol    = col(SundaySchoolNavigator);
const AlhanNavigatorCol           = col(AlhanNavigator);
const YouthMeetingNavigatorCol    = col(YouthMeetingNavigator);
const ServantsMeetingNavigatorCol = col(ServantsMeetingNavigator);
const LearnItNavigationCol        = col(LearnItNavigation);
const SettingsNavigationCol       = col(SettingsNavigation);
const EditScheduleCol             = col(EditSchedule);
const DeaconEditsCol              = col(DeaconEdits);
const TrafficManagerCol           = col(TrafficManager, { maxWidth: 900 });
const PaschaManagerCol            = col(PaschaManager, { maxWidth: 1180, backgroundColor: PASCHA_BG });
const PaschaHomePageCol           = col(PaschaHomePage, { backgroundColor: PASCHA_BG });
const ServantsAdminCol            = col(ServantsAdmin);
const AlhanAdminCol               = col(AlhanAdmin);
const DatabaseManagerCol          = col(DatabaseManager, { maxWidth: 900 });
const AdminManagerCol             = col(AdminManager);

// In a wide landscape window the drawer stays open as a sidebar, the way iPad
// apps present navigation, instead of hiding behind the hamburger.
const PERMANENT_DRAWER_MIN = 1000;

// Extra height added to every header bar. The stock bar is 44pt and the
// 40pt glass menu/bell circles nearly filled it, touching its bottom edge.
const HEADER_EXTRA_HEIGHT = 20;

// How far the bar starts above its stock position, into the empty band under
// the clock on notched phones, so the extra height doesn't push the screen's
// content down by the full amount.
const HEADER_LIFT = 10;

// The bar height @react-navigation/elements' Header uses by default (its
// getDefaultHeaderHeight, minus the status bar), so the extra stacks on it.
function defaultBarHeight(width, height) {
  if (Platform.OS === "android") return 56;
  if (Platform.isPad) return 50;
  return width > height ? 32 : 44;
}

// Header + tab bar options shared by the tab and drawer navigators.
//
// With Liquid Glass on, the header melts into the screen background (iOS 26
// bars have no fill of their own) and the tab bar becomes a floating glass
// pill that content scrolls beneath — screens pad for it with useTabBarInset().
// With glass off both are the solid chrome the app always had.
function useChromeOptions() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  return useMemo(() => {
    // Mirrors the Header's own status bar math: on Dynamic Island phones the
    // bar starts 5pt above the safe-area inset.
    const stockStatusBar =
      Platform.OS === "ios" && insets.top > 50 ? insets.top - 5 : insets.top;
    // Only lift on notched/Dynamic Island phones: a 20pt status bar (home
    // button iPhones, iPad) has the clock right where the bar would move to.
    const statusBar = insets.top > 40 ? stockStatusBar - HEADER_LIFT : stockStatusBar;
    const header = {
      headerStatusBarHeight: statusBar,
      headerStyle: {
        backgroundColor: theme.glass ? theme.background : theme.surface,
        height: statusBar + defaultBarHeight(width, height) + HEADER_EXTRA_HEIGHT,
      },
      headerShadowVisible: !theme.glass,
      headerTintColor: theme.text,
    };
    const tabBar = theme.glass
      ? {
          tabBarStyle: {
            position: "absolute",
            marginHorizontal: FLOATING_TAB_MARGIN,
            bottom: Math.max(insets.bottom, FLOATING_TAB_MARGIN),
            height: FLOATING_TAB_HEIGHT,
            paddingBottom: 0,
            borderRadius: FLOATING_TAB_HEIGHT / 2,
            borderTopWidth: 0,
            backgroundColor: "transparent",
            elevation: 0,
          },
          tabBarBackground: () => (
            <GlassBackdrop style={{ borderRadius: FLOATING_TAB_HEIGHT / 2 }} />
          ),
        }
      : {
          tabBarStyle: {
            height: 90,
            backgroundColor: theme.chrome,
            borderTopWidth: 0,
          },
        };
    return {
      header,
      tabBar: { ...tabBar, tabBarActiveTintColor: theme.accent, tabBarInactiveTintColor: theme.textMuted },
    };
  }, [theme, insets.bottom, insets.top, width, height]);
}

// ── Version helpers ──────────────────────────────────────────────────────────

const STORE_URLS = {
  ios: "https://apps.apple.com/us/app/taksis/id6743824691",
  android: "https://play.google.com/store/apps/details?id=com.tghaly.taksis",
};

function compareVersions(current, minimum) {
  const c = current.split(".").map(Number);
  const m = minimum.split(".").map(Number);
  for (let i = 0; i < Math.max(c.length, m.length); i++) {
    const cv = c[i] || 0;
    const mv = m[i] || 0;
    if (cv < mv) return -1;
    if (cv > mv) return 1;
  }
  return 0;
}

// ── Screen configs (unchanged) ───────────────────────────────────────────────

const screenConfigs = {
  schedule: {
    component: HomeScreenNavigationCol,
    name: "Deacon Service Schedule",
    drawerName: "Deacon Service Schedule",
  },
  sundaySchoolAttendance: {
    component: SundaySchoolNavigatorCol,
    name: "Sunday School Attendance",
    drawerName: "Sunday School Attendance",
  },
  hymnsClassAttendance: {
    component: AlhanNavigatorCol,
    name: "Hymns Class Attendance",
    drawerName: "Hymns Class Attendance",
  },
  youthMeetingAttendance: {
    component: YouthMeetingNavigatorCol,
    name: "College Youth Attendance",
    drawerName: "College Youth Attendance",
  },
  servantsMeetingTracker: {
    component: ServantsMeetingNavigatorCol,
    name: "Servants Meeting Tracker",
    drawerName: "Servants Meeting Attendance",
  },
  editDeacons: {
    component: DeaconEditsCol,
    name: "Edit Deacons",
    drawerName: "Edit Deacons",
  },
  trafficManager: {
    component: TrafficManagerCol,
    name: "Traffic Manager",
    drawerName: "Traffic Manager",
  },
  paschaManager: {
    component: PaschaManagerCol,
    name: "Pascha Manager",
    drawerName: "Pascha Manager",
  },
  servantsManager: {
    component: ServantsAdminCol,
    name: "Servants Manager",
    drawerName: "Servants Management",
  },
  alhanManager: {
    component: AlhanAdminCol,
    name: "Alhan Manager",
    drawerName: "Alhan Management",
  },
  databaseManager: {
    component: DatabaseManagerCol,
    name: "Database Manager",
    drawerName: "Database Manager",
  },
  adminManager: {
    component: AdminManagerCol,
    name: "Admin Manager",
    drawerName: "Admin Manager",
  },
};

const parseWeekDate = (weekStr) => {
  if (!weekStr) return null;
  const parts = weekStr.split("-");
  if (parts.length !== 3) return null;
  const [month, day, year] = parts.map((p) => parseInt(p, 10));
  return new Date(2000 + year, month - 1, day);
};

const isWeekPast = (weekStr) => {
  const weekDate = parseWeekDate(weekStr);
  if (!weekDate) return false;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return weekDate < today;
};

const docHasRequests = (doc) => {
  const data = doc.data();
  return Object.entries(data).some(([key, value]) => {
    if (key === "altar" && typeof value === "object") {
      return Object.values(value).some(
        (entry) => entry.original && entry.replacement
      );
    }
    return value.original && value.replacement;
  });
};

const flattenUnavailableRequests = (docs) => {
  const requests = [];
  docs.forEach((doc) => {
    const weekId = doc.id;
    const data = doc.data();
    Object.entries(data).forEach(([key, value]) => {
      if (key === "altar" && typeof value === "object") {
        Object.entries(value).forEach(([index, entry]) => {
          if (entry.original && entry.replacement) {
            requests.push({
              weekId,
              role: ["altar", parseInt(index, 10)],
              original: entry.original,
              replacement: entry.replacement,
            });
          }
        });
      } else if (value.original && value.replacement) {
        requests.push({
          weekId,
          role: key,
          original: value.original,
          replacement: value.replacement,
        });
      }
    });
  });
  requests.sort((a, b) => {
    const dateA = parseWeekDate(a.weekId);
    const dateB = parseWeekDate(b.weekId);
    if (!dateA || !dateB) return 0;
    return dateA - dateB;
  });
  return requests;
};

function TabNavigator({ userRoles, setHomeTitle, showDrawer, homeScreenId, showPaschaTab }) {
  const homeConfig = screenConfigs[homeScreenId] || screenConfigs.schedule;
  const HomeComponent = homeConfig.component;
  const chrome = useChromeOptions();

  return (
    <Tab.Navigator
      detachInactiveScreens
      screenOptions={({ route, navigation }) => ({
        headerShown: true,
        ...chrome.header,
        // Inactive tabs shouldn't re-render behind the active one.
        freezeOnBlur: true,
        lazy: true,
        ...chrome.tabBar,
        tabBarLabel: () => null,
        headerLeft: showDrawer
          ? () => <CustomHeader navigation={navigation} />
          : undefined,
        headerRight: () => <UnavailableAlertsBell />,
        tabBarIcon: ({ color, size }) => {
          switch (route.name) {
            case "Home":
              return <Icon name="home" size={size} color={color} />;
            case "Learn to Serve":
              return <Icon name="book" size={size} color={color} />;
            case "Pascha":
              return <IconMCI name="cross" size={size} color={color} />;
            case "Edit Schedule":
              return <Icon name="pencil" size={size} color={color} />;
            case "Settings":
              return <Icon name="gear" size={size} color={color} />;
            default:
              return <Icon name="question" size={size} color={color} />;
          }
        },
      })}
    >
      <Tab.Screen
        name="Home"
        component={HomeComponent}
        options={{ headerTitle: homeConfig.name }}
        listeners={{ focus: () => setHomeTitle(homeConfig.name) }}
      />
      <Tab.Screen
        name="Learn to Serve"
        component={LearnItNavigationCol}
        listeners={{ focus: () => setHomeTitle("Learn to Serve") }}
      />
      {showPaschaTab && (
        <Tab.Screen
          name="Pascha"
          component={PaschaHomePageCol}
          options={{ headerTitle: "Holy Week · Pascha" }}
          listeners={{ focus: () => setHomeTitle("Holy Week · Pascha") }}
        />
      )}
      {userRoles.admin && (
        <Tab.Screen
          name="Edit Schedule"
          component={EditScheduleCol}
          listeners={{ focus: () => setHomeTitle("Edit Schedule") }}
        />
      )}
      <Tab.Screen
        name="Settings"
        component={SettingsNavigationCol}
        listeners={{ focus: () => setHomeTitle("Settings") }}
      />
    </Tab.Navigator>
  );
}

function DrawerNavigator({ userRoles, homeTitle, setHomeTitle, homeScreenId, showPaschaTab }) {
  const shouldShowInDrawer = useCallback(
    (screenId) => {
      if (screenId === homeScreenId && homeScreenId !== "schedule") return false;
      if (screenId === "schedule" && homeScreenId !== "schedule") return true;
      switch (screenId) {
        case "sundaySchoolAttendance":  return userRoles.isSSTeacher;
        case "hymnsClassAttendance":    return userRoles.isAlhan;
        case "youthMeetingAttendance":  return userRoles.youthAdmin;
        case "servantsMeetingTracker":  return userRoles.isServant;
        case "editDeacons":             return userRoles.admin;
        case "trafficManager":          return userRoles.trafficAdmin;
        case "paschaManager":           return userRoles.paschaAdmin;
        case "servantsManager":         return userRoles.ssAdmin;
        case "alhanManager":            return userRoles.alhanAdmin;
        case "databaseManager":         return userRoles.superAdmin;
        case "adminManager":            return userRoles.superAdmin;
        default:                        return false;
      }
    },
    [userRoles, homeScreenId],
  );

  const window = useWindowDimensions();
  const sidebar = window.width >= PERMANENT_DRAWER_MIN && window.width > window.height;
  const chrome = useChromeOptions();

  return (
    <Drawer.Navigator
      drawerContent={(props) => (
        <CustomDrawerContent
          {...props}
          userRoles={userRoles}
          shouldShowInDrawer={shouldShowInDrawer}
        />
      )}
      detachInactiveScreens
      screenOptions={({ navigation, route }) => ({
        drawerStyle: { backgroundColor: "transparent", width: 280 },
        drawerType: sidebar ? "permanent" : "front",
        headerShown: true,
        headerTitle: route.name === "Home" ? homeTitle : route.name,
        // Nothing to open when the drawer is already on screen.
        headerLeft: sidebar ? () => null : () => <CustomHeader navigation={navigation} />,
        headerRight: () => <UnavailableAlertsBell />,
        ...chrome.header,
        // Keep background screens from re-rendering while the drawer animates.
        freezeOnBlur: true,
        lazy: true,
      })}
    >
      <Drawer.Screen name="Home" options={{ headerShown: false }}>
        {() => (
          <TabNavigator
            userRoles={userRoles}
            setHomeTitle={setHomeTitle}
            showDrawer={!sidebar}
            homeScreenId={homeScreenId}
            showPaschaTab={showPaschaTab}
          />
        )}
      </Drawer.Screen>

      {shouldShowInDrawer("schedule") && (
        <Drawer.Screen name="Deacon Service Schedule" component={screenConfigs.schedule.component} />
      )}
      {shouldShowInDrawer("sundaySchoolAttendance") && (
        <Drawer.Screen name="Sunday School Attendance" component={screenConfigs.sundaySchoolAttendance.component} />
      )}
      {shouldShowInDrawer("hymnsClassAttendance") && (
        <Drawer.Screen name="Hymns Class Attendance" component={screenConfigs.hymnsClassAttendance.component} />
      )}
      {shouldShowInDrawer("youthMeetingAttendance") && (
        <Drawer.Screen name="College Youth Attendance" component={screenConfigs.youthMeetingAttendance.component} />
      )}
      {shouldShowInDrawer("servantsMeetingTracker") && (
        <Drawer.Screen name="Servants Meeting Attendance" component={screenConfigs.servantsMeetingTracker.component} />
      )}
      {shouldShowInDrawer("editDeacons") && (
        <Drawer.Screen name="Edit Deacons" component={screenConfigs.editDeacons.component} />
      )}
      {shouldShowInDrawer("trafficManager") && (
        <Drawer.Screen name="Traffic Manager" component={screenConfigs.trafficManager.component} />
      )}
      {shouldShowInDrawer("paschaManager") && (
        <Drawer.Screen name="Pascha Manager" component={screenConfigs.paschaManager.component} />
      )}
      {shouldShowInDrawer("servantsManager") && (
        <Drawer.Screen name="Servants Management" component={screenConfigs.servantsManager.component} />
      )}
      {shouldShowInDrawer("alhanManager") && (
        <Drawer.Screen name="Alhan Management" component={screenConfigs.alhanManager.component} />
      )}
      {shouldShowInDrawer("databaseManager") && (
        <Drawer.Screen name="Database Manager" component={screenConfigs.databaseManager.component} />
      )}
      {shouldShowInDrawer("adminManager") && (
        <Drawer.Screen name="Admin Manager" component={screenConfigs.adminManager.component} />
      )}
    </Drawer.Navigator>
  );
}

// ── Update blocker modal ─────────────────────────────────────────────────────

function ForceUpdateModal({ visible }) {
  const updateStyles = useUpdateStyles();
  const theme = useTheme();
  const storeUrl = Platform.OS === "ios" ? STORE_URLS.ios : STORE_URLS.android;

  return (
    <Modal visible={visible} animationType="fade" transparent={false}>
      <View style={updateStyles.container}>
        <View style={updateStyles.card}>
          <View style={updateStyles.iconWrap}>
            <IconMCI name="update" size={40} color={theme.accent} />
          </View>
          <Text style={updateStyles.title}>Update Required</Text>
          <Text style={updateStyles.message}>
            A new version of Ⲧⲁⲝⲓⲥ is available. Please update to continue using the app.
          </Text>
          <TouchableOpacity
            style={updateStyles.button}
            onPress={() => Linking.openURL(storeUrl)}
            activeOpacity={0.8}
          >
            <Text style={updateStyles.buttonText}>Update Now</Text>
          </TouchableOpacity>
        </View>
      </View>
    </Modal>
  );
}

// ── Main container ───────────────────────────────────────────────────────────

export default function MainContainer() {
  const navTheme = useNavigationTheme();
  const [userRoles, setUserRoles] = useState({
    isAlhan: false,
    isSSTeacher: false,
    isServant: false,
    admin: false,
    ssAdmin: false,
    alhanAdmin: false,
    youthAdmin: false,
    superAdmin: false,
    trafficAdmin: false,
    paschaAdmin: false,
  });
  const [churchId, setChurchId] = useState(null);
  const [homeTitle, setHomeTitle] = useState("Deacon Service Schedule");
  const [homeScreenId, setHomeScreenId] = useState("schedule");
  const [isLoading, setIsLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [forceUpdate, setForceUpdate] = useState(false);

  // ── Pascha tab visibility ─────────────────────────────────────────────────
  const [showPaschaTab, setShowPaschaTab] = useState(false);

  const [unavailableQueue, setUnavailableQueue] = useState([]);
  const [currentRequestId, setCurrentRequestId] = useState(null);
  const [showUnavailableModal, setShowUnavailableModal] = useState(false);
  const [skippedAll, setSkippedAll] = useState(false);
  const skippedRequestsRef = useRef(new Set());
  const deletedDocsRef = useRef(new Set());

  const [availableServers, setAvailableServers] = useState([]);
  // One chunked listener for the whole roster instead of one per servant.
  const {
    lastServeData,
    nextServeData,
    watchServers: setupUserListeners,
    stopWatching: cleanupUserListeners,
  } = useServeDates();

  // ── Update checks ─────────────────────────────────────────────────────────

  // 1. OTA updates (JS-only changes via EAS Update)
  //    expo-updates native module is not available in dev builds,
  //    so we guard both on __DEV__ and module availability.
  useEffect(() => {
    if (__DEV__) return;
    if (!Updates || !Updates.isEnabled) return;

    const checkOTA = async () => {
      try {
        const update = await Updates.checkForUpdateAsync();
        if (update.isAvailable) {
          await Updates.fetchUpdateAsync();
          await Updates.reloadAsync();
        }
      } catch {}
    };

    checkOTA();

    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") checkOTA();
    });

    return () => sub.remove();
  }, []);

  // 2. Minimum version enforcement (native build updates via Firestore)
  //    Set config/app.minVersion in Firestore to block old builds
  useEffect(() => {
    const unsub = onSnapshot(
      firestoreDoc(getFirestore(), "config", "app"),
      (doc) => {
        if (!doc.exists) return;
        const data = doc.data();
        const minVersion = data?.minVersion;
        if (!minVersion) return;

        const currentVersion =
          Constants.expoConfig?.version ||
          Constants.manifest?.version ||
          "0.0.0";

        if (compareVersions(currentVersion, minVersion) < 0) {
          setForceUpdate(true);
        } else {
          setForceUpdate(false);
        }
      },
      () => {}
    );

    return () => unsub();
  }, []);

  // ── Everything below is unchanged ─────────────────────────────────────────

  const getRequestId = (request) => {
    if (!request) return null;
    return `${request.weekId}-${JSON.stringify(request.role)}-${request.original.uid}`;
  };

  const currentRequest = unavailableQueue.find(
    (r) => getRequestId(r) === currentRequestId,
  );
  const currentIndex = unavailableQueue.findIndex(
    (r) => getRequestId(r) === currentRequestId,
  );
  const remainingCount =
    currentIndex >= 0 ? unavailableQueue.length - currentIndex : 0;


  // ── Listen for pascha visibility flags ────────────────────────────────────
  useEffect(() => {
    if (!churchId) return;
    const unsub = onSnapshot(
      firestoreDoc(getFirestore(), "churches", churchId, "pascha", "config"),
      doc => {
        if (!doc.exists) { setShowPaschaTab(false); return; }
        const d = doc.data();
        setShowPaschaTab(!!(d.myReadingsVisible || d.fullScheduleVisible));
      },
      () => setShowPaschaTab(false)
    );
    return () => unsub();
  }, [churchId]);

  const fetchUserData = useCallback(async (isRefresh = false) => {
    const user = getAuth().currentUser;
    if (!user) {
      setIsLoading(false);
      setRefreshing(false);
      return;
    }
    if (isRefresh) setRefreshing(true);

    try {
      const doc = await getDoc(firestoreDoc(getFirestore(), "users", user.uid));
      if (doc.exists) {
        const data = doc.data();
        setUserRoles(data);
        setChurchId(data.church || null);
        avatarCache.primeFromUser({ uid: user.uid, ...data });
        // Persist roles so the next cold start can render the tab bar
        // immediately instead of blocking on this network read.
        AsyncStorage.setItem(
          ROLES_CACHE_KEY,
          JSON.stringify({ roles: data, homeScreen: data.homeScreen })
        ).catch(() => {});

        let selectedHomeScreen = data.homeScreen;
        if (!selectedHomeScreen) {
          if (data.isDeacon)           selectedHomeScreen = "schedule";
          else if (data.isSSTeacher)   selectedHomeScreen = "sundaySchoolAttendance";
          else if (data.isAlhan)       selectedHomeScreen = "hymnsClassAttendance";
          else if (data.youthAdmin)    selectedHomeScreen = "youthMeetingAttendance";
          else                         selectedHomeScreen = "schedule";

          updateDoc(
            firestoreDoc(getFirestore(), "users", user.uid),
            { homeScreen: selectedHomeScreen }
          )
            .catch(() => {});
        }
        setHomeScreenId(selectedHomeScreen);
        const config = screenConfigs[selectedHomeScreen];
        if (config) setHomeTitle(config.name);
      }
    } catch {
      // Silent error handling
    } finally {
      setIsLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    if (!churchId || !currentRequest?.weekId) {
      setAvailableServers([]);
      cleanupUserListeners();
      return;
    }

    const unsubscribe = onSnapshot(
      firestoreDoc(
        getFirestore(),
        "churches",
        churchId,
        "schedule",
        currentRequest.weekId
      ),
      (doc) => {
        if (doc.exists) {
          const data = doc.data();
          const extraServers = (data.extra || [])
            .filter((s) => s.name !== "N/A" && s.uid)
            .sort((a, b) =>
              a.name.split(" ")[0].toLowerCase()
                .localeCompare(b.name.split(" ")[0].toLowerCase()),
            );
          setAvailableServers(extraServers);
          setupUserListeners(extraServers);
        } else {
          setAvailableServers([]);
          cleanupUserListeners();
        }
      },
      () => { setAvailableServers([]); }
    );

    return () => {
      unsubscribe();
      cleanupUserListeners();
    };
  }, [churchId, currentRequest?.weekId, setupUserListeners, cleanupUserListeners]);

  useEffect(() => {
    if (!userRoles.admin || !churchId) return;

    const unsubscribe = onSnapshot(
      collection(getFirestore(), "churches", churchId, "unavailable"),
      async (snapshot) => {
        const scheduleSnapshot = await getDocs(collection(
          getFirestore(),
          "churches",
          churchId,
          "schedule"
        ));

        const validWeeks = new Set(scheduleSnapshot.docs.map((doc) => doc.id));
        const validDocs = [];

        snapshot.docs.forEach((doc) => {
          if (isWeekPast(doc.id) || !validWeeks.has(doc.id) || !docHasRequests(doc)) {
            if (!deletedDocsRef.current.has(doc.id)) {
              deletedDocsRef.current.add(doc.id);
              deleteDoc(doc.ref).catch(() => {});
            }
          } else {
            validDocs.push(doc);
          }
        });

        const requests = flattenUnavailableRequests(validDocs);

        // No popup: admins open these from the header bell, whose badge is
        // this queue's length. It used to open itself on every new request,
        // and admins accepted whoever was suggested just to dismiss it.
        setUnavailableQueue(requests);
      },
      () => {}
    );

    return () => unsubscribe();
  }, [userRoles.admin, churchId]);

  // Paint the tab bar from the last known roles while the fresh read is in
  // flight. Previously the whole navigation tree sat behind "Loading..." until
  // a network round-trip finished, on every single launch.
  useEffect(() => {
    let cancelled = false;
    AsyncStorage.getItem(ROLES_CACHE_KEY)
      .then((raw) => {
        if (cancelled || !raw) return;
        const cached = JSON.parse(raw);
        if (!cached?.roles) return;
        setUserRoles((prev) => (prev && prev.church ? prev : cached.roles));
        if (cached.homeScreen) {
          setHomeScreenId(cached.homeScreen);
          const config = screenConfigs[cached.homeScreen];
          if (config) setHomeTitle(config.name);
        }
        setIsLoading(false);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const user = getAuth().currentUser;
    if (!user) {
      setIsLoading(false);
      return;
    }

    fetchUserData();

    const unsubscribe = onSnapshot(
      firestoreDoc(getFirestore(), "users", user.uid),
      (snapshot) => {
        if (snapshot.exists) {
          const data = snapshot.data();
          setUserRoles(data);
          setChurchId(data.church || null);
          avatarCache.primeFromUser({ uid: user.uid, ...data });

          if (data.homeScreen) {
            setHomeScreenId((prev) => {
              if (data.homeScreen !== prev) {
                const config = screenConfigs[data.homeScreen];
                if (config) setHomeTitle(config.name);
                return data.homeScreen;
              }
              return prev;
            });
          }
        }
      },
      () => {}
    );

    return () => unsubscribe();
  }, [fetchUserData]);

  useEffect(() => {
    return () => cleanupUserListeners();
  }, [cleanupUserListeners]);

  const onRefresh = useCallback(() => fetchUserData(true), [fetchUserData]);

  const moveToNextRequest = useCallback(() => {
    const currentIdx = unavailableQueue.findIndex(
      (r) => getRequestId(r) === currentRequestId,
    );
    for (let i = currentIdx + 1; i < unavailableQueue.length; i++) {
      const nextRequest = unavailableQueue[i];
      const nextId = getRequestId(nextRequest);
      if (!skippedRequestsRef.current.has(nextId)) {
        setCurrentRequestId(nextId);
        return true;
      }
    }
    setShowUnavailableModal(false);
    setCurrentRequestId(null);
    return false;
  }, [unavailableQueue, currentRequestId]);

  const handleRequestComplete = useCallback(() => moveToNextRequest(), [moveToNextRequest]);
  const handleSkip = useCallback(() => {
    if (currentRequestId) skippedRequestsRef.current.add(currentRequestId);
    moveToNextRequest();
  }, [currentRequestId, moveToNextRequest]);

  // Opened from the header bell. Starts from the top each time; skips only
  // last until the modal closes, so a skipped request is still counted.
  const openUnavailableAlerts = useCallback(() => {
    if (unavailableQueue.length === 0) return;
    skippedRequestsRef.current = new Set();
    setSkippedAll(false);
    setCurrentRequestId(getRequestId(unavailableQueue[0]));
    setShowUnavailableModal(true);
  }, [unavailableQueue]);

  // Closes the request sheet without skipping or resolving anything - for the
  // Edit Schedule walkthrough, which opens it to show how it works.
  const closeUnavailableAlerts = useCallback(() => {
    setShowUnavailableModal(false);
    setCurrentRequestId(null);
  }, []);

  const alertsValue = useMemo(
    () => ({
      count: unavailableQueue.length,
      open: userRoles.admin ? openUnavailableAlerts : null,
      close: closeUnavailableAlerts,
    }),
    [unavailableQueue.length, userRoles.admin, openUnavailableAlerts, closeUnavailableAlerts],
  );

  const handleSkipAll = useCallback(() => {
    const currentIdx = unavailableQueue.findIndex(
      (r) => getRequestId(r) === currentRequestId,
    );
    for (let i = currentIdx; i < unavailableQueue.length; i++) {
      skippedRequestsRef.current.add(getRequestId(unavailableQueue[i]));
    }
    setSkippedAll(true);
    setShowUnavailableModal(false);
    setCurrentRequestId(null);
  }, [unavailableQueue, currentRequestId]);

  // A pending deep link targets a screen inside SettingsNavigation, so the shell
  // only has to surface that tab; SettingsNavigation consumes the route itself.
  // Left pending (not consumed) here so it survives this tab switch.
  const pendingRoute = usePendingRoute();

  const shouldShowDrawer =
    userRoles.isAlhan      ||
    userRoles.isSSTeacher  ||
    userRoles.isServant    ||
    userRoles.ssAdmin      ||
    userRoles.admin        ||
    userRoles.alhanAdmin   ||
    userRoles.youthAdmin   ||
    userRoles.superAdmin   ||
    userRoles.trafficAdmin ||
    userRoles.paschaAdmin;

  // Set from `onReady`. The link, the roles read and the container becoming
  // ready all land in a nondeterministic order on a cold start, and each of the
  // three used to be able to arrive last. Holding readiness as state means the
  // effect below re-runs on whichever one is last, instead of depending on two
  // one-shot triggers that could both miss. Does not consume the route --
  // SettingsNavigation does that.
  const [shellReady, setShellReady] = useState(false);

  const showSettingsTab = useCallback(() => {
    if (!shellNavigationRef.isReady()) return;
    // Address the tab by its own name, never by nesting it under the drawer's
    // "Home" screen. Two routes are called "Home" -- that drawer screen and the
    // first tab -- and `navigate("Home", { screen: "Settings" })` is resolved by
    // the *tab* navigator: it focuses the Home tab and parks `{ screen }` on it
    // as params nothing reads, so the link silently died on the home screen.
    // "Settings" exists only in the tab navigator, so it is unambiguous, and it
    // works whether or not the drawer wraps the tabs.
    shellNavigationRef.navigate("Settings");
  }, []);

  useEffect(() => {
    if (pendingRoute && !isLoading && shellReady) showSettingsTab();
  }, [pendingRoute, isLoading, shellReady, showSettingsTab]);

  // The shell can render any screen, so there is no layout to mimic — a spinner
  // is honest about that, where a full-screen shimmer block just read as a
  // broken grey screen.
  if (isLoading) {
    return <LoadingWheel />;
  }

  return (
    <>
      <ForceUpdateModal visible={forceUpdate} />

      <UnavailableAlertsContext.Provider value={alertsValue}>
      <NavigationContainer
        independent={true}
        theme={navTheme}
        ref={shellNavigationRef}
        onReady={() => setShellReady(true)}
      >
        {shouldShowDrawer ? (
          <DrawerNavigator
            userRoles={userRoles}
            homeTitle={homeTitle}
            setHomeTitle={setHomeTitle}
            homeScreenId={homeScreenId}
            showPaschaTab={showPaschaTab}
          />
        ) : (
          <TabNavigator
            userRoles={userRoles}
            setHomeTitle={setHomeTitle}
            showDrawer={false}
            homeScreenId={homeScreenId}
            showPaschaTab={showPaschaTab}
          />
        )}
      </NavigationContainer>
      </UnavailableAlertsContext.Provider>

      {showUnavailableModal && currentRequest && (
        <UnavailableRequestModal
          visible={showUnavailableModal}
          onClose={handleRequestComplete}
          churchId={churchId}
          week={currentRequest.weekId}
          role={currentRequest.role}
          original={currentRequest.original}
          replacement={currentRequest.replacement}
          onSkip={handleSkip}
          onSkipAll={handleSkipAll}
          showSkipAll={remainingCount > 1}
          availableServers={availableServers}
          lastServeData={lastServeData}
          nextServeData={nextServeData}
          selectedWeek={currentRequest.weekId}
        />
      )}
    </>
  );
}

const useUpdateStyles = makeStyles((t) => ({
  container: {
    flex: 1,
    backgroundColor: t.background,
    justifyContent: "center",
    alignItems: "center",
    padding: 24,
  },
  card: {
    backgroundColor: t.surface,
    borderRadius: 24,
    padding: 32,
    width: "100%",
    alignItems: "center",
    borderWidth: 1,
    borderColor: t.border,
  },
  iconWrap: {
    width: 72,
    height: 72,
    borderRadius: 36,
    backgroundColor: t.accentFill,
    justifyContent: "center",
    alignItems: "center",
    marginBottom: 20,
  },
  title: {
    fontSize: 22,
    fontWeight: "700",
    color: t.text,
    marginBottom: 12,
    textAlign: "center",
  },
  message: {
    fontSize: 15,
    color: t.textSecondary,
    textAlign: "center",
    lineHeight: 22,
    marginBottom: 28,
  },
  button: {
    backgroundColor: t.accent,
    paddingVertical: 16,
    paddingHorizontal: 32,
    borderRadius: 14,
    width: "100%",
    alignItems: "center",
  },
  buttonText: {
    fontSize: 16,
    fontWeight: "700",
    color: t.onAccent,
  },
}));
