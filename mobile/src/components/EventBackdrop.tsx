import React, { useEffect, useRef } from "react";
import { Animated, StyleSheet, View } from "react-native";
import { EventTheme } from "../theme/eventThemes";

interface Props {
  theme: EventTheme;
  compactHeader?: boolean;
  fullCanopy?: boolean;
}

const BULB_POSITIONS = [5, 13, 22, 31, 40, 50, 60, 69, 78, 87, 95];

export const EventBackdrop: React.FC<Props> = ({
  theme,
  compactHeader = false,
  fullCanopy = false,
}) => {
  const twinkleA = useRef(new Animated.Value(0.45)).current;
  const twinkleB = useRef(new Animated.Value(1)).current;
  const floatOrb = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    const animA = Animated.loop(
      Animated.sequence([
        Animated.timing(twinkleA, { toValue: 1, duration: 1500, useNativeDriver: true }),
        Animated.timing(twinkleA, { toValue: 0.42, duration: 1500, useNativeDriver: true }),
      ])
    );
    const animB = Animated.loop(
      Animated.sequence([
        Animated.timing(twinkleB, { toValue: 0.42, duration: 1750, useNativeDriver: true }),
        Animated.timing(twinkleB, { toValue: 1, duration: 1750, useNativeDriver: true }),
      ])
    );
    const animOrb = Animated.loop(
      Animated.sequence([
        Animated.timing(floatOrb, { toValue: 1, duration: 3800, useNativeDriver: true }),
        Animated.timing(floatOrb, { toValue: 0, duration: 3800, useNativeDriver: true }),
      ])
    );
    animA.start();
    animB.start();
    animOrb.start();
    return () => {
      animA.stop();
      animB.stop();
      animOrb.stop();
    };
  }, [twinkleA, twinkleB, floatOrb]);

  const orbTranslateY = floatOrb.interpolate({ inputRange: [0, 1], outputRange: [0, -16] });
  const canopyStyle = fullCanopy
    ? {
        top: 0,
        bottom: 0,
        borderBottomLeftRadius: 0,
        borderBottomRightRadius: 0,
      }
    : {
        height: compactHeader ? 180 : 490,
      };

  return (
    <View style={[StyleSheet.absoluteFill, { backgroundColor: fullCanopy ? theme.canopyBg : theme.pageBg }]} pointerEvents="none">
      {/* Royal celebration canopy with layered concentric mandala arches */}
      <View
        style={[
          styles.canopy,
          canopyStyle,
          {
            backgroundColor: theme.canopyBg,
          },
        ]}
      >
        <View style={[styles.canopySecondaryTint, { backgroundColor: theme.canopySecondary }]} />
        <View style={[styles.canopyGlowOrb, { backgroundColor: theme.canopyGlow }]} />
        <View style={[styles.mandalaOuter, { borderColor: theme.gold }]} />
        <View style={[styles.mandalaInner, { borderColor: theme.gold }]} />

        {/* Draped golden fairy-light string */}
        <View style={styles.stringRow}>
          {BULB_POSITIONS.map((leftPct, idx) => {
            const drop = Math.sin((idx / (BULB_POSITIONS.length - 1)) * Math.PI) * 20;
            const color = theme.bulbColors[idx % theme.bulbColors.length];
            const op = idx % 2 === 0 ? twinkleA : twinkleB;
            return (
              <Animated.View
                key={leftPct}
                style={[
                  styles.bulbWrap,
                  {
                    left: `${leftPct}%`,
                    top: 6 + drop,
                    opacity: op,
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

      {/* Ambient celebration bokeh orbs floating softly behind cards */}
      <Animated.View
        style={[
          styles.bokeh,
          styles.bokehTopRight,
          { backgroundColor: theme.bokehPrimary, transform: [{ translateY: orbTranslateY }] },
        ]}
      />
      <Animated.View
        style={[
          styles.bokeh,
          styles.bokehMidLeft,
          { backgroundColor: theme.bokehSecondary, transform: [{ translateY: orbTranslateY }] },
        ]}
      />
      <View style={[styles.bokeh, styles.bokehBottomRight, { backgroundColor: theme.bokehPrimary }]} />
      <View style={[styles.bokeh, styles.bokehBottomLeft, { backgroundColor: theme.bokehSecondary }]} />
    </View>
  );
};

const styles = StyleSheet.create({
  canopy: {
    position: "absolute",
    top: 0,
    left: -36,
    right: -36,
    borderBottomLeftRadius: 64,
    borderBottomRightRadius: 64,
    overflow: "hidden",
  },
  canopySecondaryTint: {
    position: "absolute",
    top: 0,
    right: -80,
    width: "70%",
    height: "100%",
    opacity: 0.42,
    borderBottomLeftRadius: 320,
  },
  canopyGlowOrb: {
    position: "absolute",
    width: 440,
    height: 440,
    borderRadius: 220,
    top: -120,
    alignSelf: "center",
  },
  mandalaOuter: {
    position: "absolute",
    width: 680,
    height: 680,
    borderRadius: 340,
    borderWidth: 1.5,
    borderStyle: "dashed",
    top: -290,
    alignSelf: "center",
    opacity: 0.25,
  },
  mandalaInner: {
    position: "absolute",
    width: 500,
    height: 500,
    borderRadius: 250,
    borderWidth: 1,
    top: -210,
    alignSelf: "center",
    opacity: 0.2,
  },
  stringRow: {
    position: "relative",
    width: "100%",
    height: 48,
  },
  bulbWrap: {
    position: "absolute",
    marginLeft: -9,
    width: 18,
    height: 18,
    alignItems: "center",
    justifyContent: "center",
  },
  bulbHalo: {
    position: "absolute",
    width: 22,
    height: 22,
    borderRadius: 11,
    opacity: 0.4,
  },
  bulbCore: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  bokeh: {
    position: "absolute",
    borderRadius: 999,
  },
  bokehTopRight: {
    width: 260,
    height: 260,
    top: 380,
    right: -85,
  },
  bokehMidLeft: {
    width: 280,
    height: 280,
    top: 520,
    left: -120,
  },
  bokehBottomRight: {
    width: 250,
    height: 250,
    bottom: -60,
    right: -80,
  },
  bokehBottomLeft: {
    width: 220,
    height: 220,
    bottom: 90,
    left: -70,
  },
});
