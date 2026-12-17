import { Platform } from "react-native";
import { Ionicons } from "@expo/vector-icons";

export type EventThemeId = "wedding" | "engagement" | "birthday";

export const DISPLAY_SERIF_FONT = Platform.select({
  ios: "Georgia",
  android: "serif",
  default: "Georgia, 'Playfair Display', serif",
});

export interface EventTheme {
  id: EventThemeId;
  label: string;
  icon: keyof typeof Ionicons.glyphMap;
  tagline: string;
  pageBg: string;
  canopyBg: string;
  canopySecondary: string;
  canopyGlow: string;
  accent: string;
  accentSoft: string;
  accentBorder: string;
  gold: string;
  goldSoft: string;
  bokehPrimary: string;
  bokehSecondary: string;
  bulbColors: string[];
}

export const EVENT_THEMES: Record<EventThemeId, EventTheme> = {
  wedding: {
    id: "wedding",
    label: "Wedding",
    icon: "heart",
    tagline: "Shaadi • Haldi • Sangeet • Reception",
    pageBg: "#FFF9F5",
    canopyBg: "#6E0F2C",
    canopySecondary: "#9E1C4B",
    canopyGlow: "rgba(252, 211, 77, 0.24)",
    accent: "#E11D48",
    accentSoft: "#FFF1F5",
    accentBorder: "#FECDD3",
    gold: "#F5C451",
    goldSoft: "#FEF3C7",
    bokehPrimary: "rgba(251, 113, 133, 0.14)",
    bokehSecondary: "rgba(245, 196, 81, 0.14)",
    bulbColors: ["#FFE29A", "#F5C451", "#FFF5D6", "#FBBF24", "#FDA4AF"],
  },
  engagement: {
    id: "engagement",
    label: "Engagement",
    icon: "diamond",
    tagline: "Ring Ceremony • Cocktail • Gala Night",
    pageBg: "#FAF8FF",
    canopyBg: "#1F1445",
    canopySecondary: "#4C1D95",
    canopyGlow: "rgba(244, 167, 185, 0.24)",
    accent: "#7C3AED",
    accentSoft: "#F3E8FF",
    accentBorder: "#DDD6FE",
    gold: "#F9A8D4",
    goldSoft: "#FCE7F3",
    bokehPrimary: "rgba(167, 139, 250, 0.15)",
    bokehSecondary: "rgba(244, 167, 185, 0.14)",
    bulbColors: ["#FBCFE8", "#DDD6FE", "#FDE68A", "#F4A7B9", "#EDE9FE"],
  },
  birthday: {
    id: "birthday",
    label: "Birthday",
    icon: "gift",
    tagline: "Birthday Bash • Anniversary • Party",
    pageBg: "#FFF9FB",
    canopyBg: "#4B0E35",
    canopySecondary: "#9D174D",
    canopyGlow: "rgba(251, 146, 60, 0.25)",
    accent: "#F43F5E",
    accentSoft: "#FFE4E6",
    accentBorder: "#FECDD3",
    gold: "#FBBF24",
    goldSoft: "#FEF3C7",
    bokehPrimary: "rgba(251, 146, 60, 0.15)",
    bokehSecondary: "rgba(244, 63, 94, 0.11)",
    bulbColors: ["#FDE047", "#FB7185", "#38BDF8", "#FB923C", "#A78BFA"],
  },
};

export const EVENT_THEME_LIST: EventTheme[] = [
  EVENT_THEMES.wedding,
  EVENT_THEMES.engagement,
  EVENT_THEMES.birthday,
];
