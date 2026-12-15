import React, { useEffect, useRef } from "react";
import { Animated, StyleSheet, View } from "react-native";
import { EventTheme } from "../theme/eventThemes";

interface Props {
  theme: EventTheme;
  compactHeader?: boolean;
}

const BULB_POSITIONS = [6, 15, 24, 33, 42, 50, 58, 67, 76, 85, 94];

export const EventBackdrop: React.FC<Props> = ({ theme, compactHeader = false }) => {
  const pulse = useRef(new Animated.Value(0.65)).current;

  useEffect(() => {
    const anim = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 1, duration: 1600, useNativeDriver: true }),
        Animated.timing(pulse, { toValue: 0.6, duration: 1600, useNativeDriver: true }),
      ])
    );
    anim.start();
    return () => anim.stop();
  }, [pulse]);

  const canopyHeight = compactHeader ? 165 : 270;

  return (
    <View style={[StyleSheet.absoluteFill, { backgroundColor: theme.pageBg }]} pointerEvents="none">
      {/* Deep royal festive top canopy */}
      <View
        style={[
          styles.canopy,
          {
            height: canopyHeight,
            backgroundColor: theme.canopyBg,
          },
        ]}
      >
        <View style={[styles.canopyGlowOrb, { backgroundColor: theme.canopyGlow }]} />

        {/* Draped fairy-light string */}
        <View style={styles.stringRow}>
          {BULB_POSITIONS.map((leftPct, idx) => {
            const drop = Math.sin((idx / (BULB_POSITIONS.length - 1)) * Math.PI) * 18;
            const color = theme.bulbColors[idx % theme.bulbColors.length];
            return (
              <Animated.View
                key={leftPct}
                style={[
                  styles.bulbWrap,
                  {
                    left: `${leftPct}%`,
                    top: 6 + drop,
                    opacity: pulse,
                  },
                ]}
              >
                <View style={[styles.bulbHalo, { backgroundColor: color }]} />
                <View style={[styles.bulbCore, { backgroundColor: color }]} />
              </Animated.View>
            );
          })}
        </View>
      </View>

      {/* Ambient celebration bokeh orbs floating behind cards */}
      <View style={[styles.bokeh, styles.bokehTopRight, { backgroundColor: theme.bokehPrimary }]} />
      <View style={[styles.bokeh, styles.bokehMidLeft, { backgroundColor: theme.bokehSecondary }]} />
      <View style={[styles.bokeh, styles.bokehBottomRight, { backgroundColor: theme.bokehPrimary }]} />
      <View style={[styles.bokeh, styles.bokehBottomLeft, { backgroundColor: theme.bokehSecondary }]} />
    </View>
  );
};

const styles = StyleSheet.create({
  canopy: {
    position: "absolute",
    top: 0,
    left: -30,
    right: -30,
    borderBottomLeftRadius: 48,
    borderBottomRightRadius: 48,
    overflow: "hidden",
  },
  canopyGlowOrb: {
    position: "absolute",
    width: 340,
    height: 340,
    borderRadius: 170,
    top: -120,
    alignSelf: "center",
  },
  stringRow: {
    position: "relative",
    width: "100%",
    height: 44,
  },
  bulbWrap: {
    position: "absolute",
    marginLeft: -8,
    width: 16,
    height: 16,
    alignItems: "center",
    justifyContent: "center",
  },
  bulbHalo: {
    position: "absolute",
    width: 18,
    height: 18,
    borderRadius: 9,
    opacity: 0.35,
  },
  bulbCore: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
  },
  bokeh: {
    position: "absolute",
    borderRadius: 999,
  },
  bokehTopRight: {
    width: 220,
    height: 220,
    top: 230,
    right: -70,
  },
  bokehMidLeft: {
    width: 260,
    height: 260,
    top: 380,
    left: -110,
  },
  bokehBottomRight: {
    width: 240,
    height: 240,
    bottom: -60,
    right: -80,
  },
  bokehBottomLeft: {
    width: 180,
    height: 180,
    bottom: 60,
    left: -50,
  },
});
