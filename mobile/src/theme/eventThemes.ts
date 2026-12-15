import { Ionicons } from "@expo/vector-icons";

export type EventThemeId = "wedding" | "engagement" | "birthday";

export interface EventTheme {
  id: EventThemeId;
  label: string;
  icon: keyof typeof Ionicons.glyphMap;
  tagline: string;
  pageBg: string;
  canopyBg: string;
  canopyGlow: string;
  accent: string;
  accentSoft: string;
  accentBorder: string;
  gold: string;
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
    pageBg: "#FDF7F2",
    canopyBg: "#4A0E24",
    canopyGlow: "rgba(245, 196, 105, 0.22)",
    accent: "#9E1C4B",
    accentSoft: "#FFF1F5",
    accentBorder: "#FBCFE8",
    gold: "#F5C469",
    bokehPrimary: "rgba(245, 196, 105, 0.16)",
    bokehSecondary: "rgba(158, 28, 75, 0.08)",
    bulbColors: ["#FFE29A", "#F5C469", "#FFF3D6", "#FBBF24", "#FDE68A"],
  },
  engagement: {
    id: "engagement",
    label: "Engagement",
    icon: "diamond",
    tagline: "Ring Ceremony • Cocktail • Gala Night",
    pageBg: "#F7F5FC",
    canopyBg: "#1A163A",
    canopyGlow: "rgba(244, 167, 185, 0.22)",
    accent: "#6D28D9",
    accentSoft: "#F3E8FF",
    accentBorder: "#DDD6FE",
    gold: "#F4A7B9",
    bokehPrimary: "rgba(167, 139, 250, 0.16)",
    bokehSecondary: "rgba(244, 167, 185, 0.14)",
    bulbColors: ["#FBCFE8", "#DDD6FE", "#FDE68A", "#F4A7B9", "#EDE9FE"],
  },
  birthday: {
    id: "birthday",
    label: "Birthday",
    icon: "gift",
    tagline: "Birthday Bash • Anniversary • Party",
    pageBg: "#FFF8FA",
    canopyBg: "#3D1134",
    canopyGlow: "rgba(251, 146, 60, 0.22)",
    accent: "#E11D48",
    accentSoft: "#FFE4E6",
    accentBorder: "#FECDD3",
    gold: "#FBBF24",
    bokehPrimary: "rgba(251, 146, 60, 0.15)",
    bokehSecondary: "rgba(244, 63, 94, 0.10)",
    bulbColors: ["#FDE047", "#FB7185", "#38BDF8", "#FB923C", "#A78BFA"],
  },
};

export const EVENT_THEME_LIST: EventTheme[] = [
  EVENT_THEMES.wedding,
  EVENT_THEMES.engagement,
  EVENT_THEMES.birthday,
];
