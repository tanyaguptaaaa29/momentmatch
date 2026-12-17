import { Platform } from "react-native";

const AUTH_TOKEN_KEY = "momentmatch_auth_token_v1";
const memoryStore = new Map<string, string>();

export function getStoredAuthToken(): string | null {
  try {
    if (Platform.OS === "web" && typeof window !== "undefined" && window.localStorage) {
      return window.localStorage.getItem(AUTH_TOKEN_KEY);
    }
  } catch {
    // Ignore storage access restrictions (private mode / blocked cookies)
  }
  return memoryStore.get(AUTH_TOKEN_KEY) ?? null;
}

export function setStoredAuthToken(token: string | null): void {
  try {
    if (Platform.OS === "web" && typeof window !== "undefined" && window.localStorage) {
      if (token) {
        window.localStorage.setItem(AUTH_TOKEN_KEY, token);
      } else {
        window.localStorage.removeItem(AUTH_TOKEN_KEY);
      }
    }
  } catch {
    // Fallback to in-memory store below
  }
  if (token) {
    memoryStore.set(AUTH_TOKEN_KEY, token);
  } else {
    memoryStore.delete(AUTH_TOKEN_KEY);
  }
}
