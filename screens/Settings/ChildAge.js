import React, { useState, useEffect } from "react";
import {
  Text,
  View,
  Pressable,
  Alert,
  Platform,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { doc, getDoc, getFirestore, updateDoc } from "@react-native-firebase/firestore";
import { getAuth } from "@react-native-firebase/auth";
import { useNavigation } from "@react-navigation/native";
import DateTimePicker from "@react-native-community/datetimepicker";
import BackArrow from "../../components/backArrow";
import ProgressBar from "../../components/progressBar";
import { callFunction } from "../../components/functionCalls";
import ReactNativeHapticFeedback from "react-native-haptic-feedback";
import { makeStyles, useTheme, GlassSurface, useTabBarInset, floatingBottom } from "../../theme";

// Where the spinner opens before anyone touches it: a typical child-deacon age.
const PICKER_START_DATE = new Date(new Date().getFullYear() - 10, 0, 1);

// DOBs are stored as "MM-DD-YYYY" (some older ones as "MM-DD-YY"). `new Date()`
// on that string is not reliable on Hermes, so pull the parts out explicitly.
// Returns null for missing or unreadable values.
const parseDob = (dob) => {
  const match = typeof dob === "string" && dob.match(/^(\d{1,2})-(\d{1,2})-(\d{2}|\d{4})$/);
  if (!match) return null;
  let year = Number(match[3]);
  if (match[3].length === 2) {
    // Two-digit years: anything later than this year is last century.
    const thisYear = new Date().getFullYear() % 100;
    year += year > thisYear ? 1900 : 2000;
  }
  const parsed = new Date(year, Number(match[1]) - 1, Number(match[2]));
  return Number.isNaN(parsed.getTime()) ? null : parsed;
};

const ChildAge = ({ route }) => {
  const styles = useStyles();
  const t = useTheme();
  const tabBarInset = useTabBarInset();
  const { childData } = route.params;
  const user = getAuth().currentUser;
  const userId = user ? user.uid : null;
  // null until a birthday is picked, so skipping the spinner can't save "today"
  // (age 0). An existing child opens on the DOB already stored.
  const [date, setDate] = useState(() => parseDob(childData.DOB));
  const [showDatePicker, setShowDatePicker] = useState(false);
  const navigation = useNavigation();

  const hapticOptions = {
    enableVibrateFallback: true,
    ignoreAndroidSystemSettings: false,
  };

  const formatDate = (date) => {
    return `${(date.getMonth() + 1)
      .toString()
      .padStart(2, "0")}-${date.getDate().toString().padStart(2, "0")}-${date.getFullYear()}`;
  };

  const calculateAge = (dob) => {
    const today = new Date();
    const birthDate = new Date(dob);
    let age = today.getFullYear() - birthDate.getFullYear();
    const monthDiff = today.getMonth() - birthDate.getMonth();
    if (monthDiff < 0 || (monthDiff === 0 && today.getDate() < birthDate.getDate())) {
      age--;
    }
    return age.toString();
  };

  const handleDateChange = (event, selectedDate) => {
    if (event.type === "dismissed") {
      setShowDatePicker(false);
      return;
    }
    if (selectedDate) setDate(selectedDate);
    setShowDatePicker(false);
  };

  const dobIsValid = date !== null && Number(calculateAge(date)) >= 1;

  const handleContinue = async () => {
    if (!userId) {
      Alert.alert("Error", "User not authenticated");
      return;
    }
    if (!dobIsValid) {
      ReactNativeHapticFeedback.trigger("notificationWarning", hapticOptions);
      Alert.alert(
        "Date of birth needed",
        date
          ? "That date is too recent. Please pick your child's actual date of birth."
          : "Please pick your child's date of birth before continuing."
      );
      return;
    }

    const dob = formatDate(date);
    const age = calculateAge(date);
    const updatedChildData = { ...childData, age, DOB: dob };

    try {
      const userDocRef = doc(getFirestore(), "users", userId);
      const userDoc = await getDoc(userDocRef);

      if (userDoc.exists) {
        const userData = userDoc.data();
        if (!userData.children) {
          userData.children = [];
        }

        const existingChildIndex = userData.children.findIndex(
          (child) => child.uid === updatedChildData.uid
        );

        if (existingChildIndex !== -1) {
          userData.children[existingChildIndex] = updatedChildData;
        } else {
          userData.children.push(updatedChildData);
        }
        navigation.navigate("Settings");
        await updateDoc(userDocRef, { children: userData.children });
        await callFunction(user, "https://update-user-hy6oofbihq-uc.a.run.app");
        Alert.alert("Success", "Child data updated successfully.");
      } else {
        Alert.alert("Error", "User document does not exist");
      }
    } catch (error) {
      Alert.alert("Error", "Failed to update child data");
    }
  };

  const handleBackPress = () => {
    ReactNativeHapticFeedback.trigger("impactLight", hapticOptions);
    navigation.goBack();
  };

  return (
    <SafeAreaView edges={["left", "right"]} style={styles.container}>
      <View style={styles.innerContainer}>
        <Pressable style={styles.backarrow} onPress={handleBackPress}>
          <BackArrow />
        </Pressable>
        <View style={styles.progressBar}>
          <ProgressBar startPercentage={80} endPercentage={100} />
        </View>

        <View style={styles.content}>
          <GlassSurface style={styles.card}>
            <Text style={styles.questionText}>
              What is your child's date of birth?
            </Text>
            <View style={styles.datePickerContainer}>
              <Pressable
                onPress={() => {
                  ReactNativeHapticFeedback.trigger("impactLight", hapticOptions);
                  setShowDatePicker(true);
                }}
              >
                <Text
                  style={[
                    styles.dateText,
                    { textDecorationLine: "underline" },
                    !date && styles.datePlaceholder,
                  ]}
                >
                  {date
                    ? formatDate(date)
                    : Platform.OS === "ios"
                      ? "Scroll to pick their birthday"
                      : "Tap to pick their birthday"}
                </Text>
              </Pressable>

              {(Platform.OS === "ios" || showDatePicker) && (
                <DateTimePicker
                  value={date ?? PICKER_START_DATE}
                  mode="date"
                  display={Platform.OS === "ios" ? "spinner" : "spinner"}
                  onChange={handleDateChange}
                  maximumDate={new Date()}
                  minimumDate={new Date(1900, 0, 1)} // Allow dates from 1900
                  style={styles.datePicker}
                  textColor={t.isDark ? "#F0F0F0" : t.text}
                  accentColor={t.accent}
                />
              )}
            </View>
          </GlassSurface>
        </View>

        <View style={[styles.continueLayout, { bottom: floatingBottom(20, tabBarInset) }]}>
          <Pressable
            style={[styles.continueButton, !dobIsValid && styles.continueButtonDisabled]}
            onPress={handleContinue}
            accessibilityState={{ disabled: !dobIsValid }}
          >
            <Text style={styles.buttonText}>Continue</Text>
          </Pressable>
        </View>
      </View>
    </SafeAreaView>
  );
};

const useStyles = makeStyles((t) => ({
  container: {
    flex: 1,
    backgroundColor: t.background,
  },
  innerContainer: {
    flex: 1,
    paddingTop: 18,
    paddingBottom: 40,
  },
  backarrow: {
    top: 10,
    left: 16,
    position: "absolute",
    zIndex: 10,
  },
  progressBar: {
    height: 12,
    width: "84%",
    top: 60,
    alignSelf: "center",
    position: "absolute",
  },
  content: {
    flex: 1,
    alignItems: "center",
    paddingHorizontal: 20,
    paddingTop: 80,
  },
  card: {
    backgroundColor: t.surface,
    borderRadius: 24,
    padding: 24,
    width: "100%",
    maxWidth: 400,
    alignItems: "center",
    shadowColor: t.shadow,
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.3,
    shadowRadius: 12,
    elevation: 8,
    borderWidth: 1,
    borderColor: t.surfaceElevated,
  },
  questionText: {
    fontSize: 24,
    fontWeight: "600",
    color: (t.isDark ? "#F0F0F0" : t.text),
    textAlign: "center",
    marginBottom: 20,
    fontFamily: Platform.OS === "ios" ? "System" : "Roboto",
  },
  datePickerContainer: {
    alignItems: "center",
    marginBottom: 20,
  },
  datePicker: {
    width: "100%",
    height: Platform.OS === "ios" ? 150 : 180,
  },
  dateText: {
    fontSize: 20,
    color: (t.isDark ? "#F0F0F0" : t.text),
    marginTop: 5,
    fontFamily: Platform.OS === "ios" ? "System" : "Roboto",
    textAlign: "center",
    textDecorationLine: "underline",
  },
  continueLayout: {
    bottom: 20,
    height: 50,
    width: "91%",
    justifyContent: "center",
    alignItems: "center",
    alignSelf: "center",
    position: "absolute",
  },
  continueButton: {
    width: "100%",
    backgroundColor: t.surfaceHighest,
    borderRadius: 10,
    justifyContent: "center",
    alignItems: "center",
    height: "100%",
  },
  continueButtonDisabled: {
    opacity: 0.45,
  },
  datePlaceholder: {
    color: t.textMuted,
  },
  buttonText: {
    fontSize: 17,
    letterSpacing: -0.2,
    fontWeight: "500",
    fontFamily: "Roboto-Medium",
    color: t.text,
    textAlign: "center",
  },
}));

export default ChildAge;