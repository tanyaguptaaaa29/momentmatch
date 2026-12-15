import { Alert, Platform } from "react-native";

/** Cross-platform alert: react-native-web's Alert.alert is a no-op in browsers. */
export function showAlert(title: string, message?: string): void {
  if (Platform.OS === "web") {
    if (typeof window !== "undefined" && typeof window.alert === "function") {
      window.alert(message ? `${title}\n\n${message}` : title);
    }
    return;
  }
  Alert.alert(title, message);
}
