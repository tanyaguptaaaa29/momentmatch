import React, { useEffect, useMemo, useRef } from "react";
import { Animated, StyleSheet, useWindowDimensions, View } from "react-native";

interface Props {
  visible: boolean;
  colors: string[];
  onDone?: () => void;
}

const PIECE_COUNT = 26;

export const ConfettiBurst: React.FC<Props> = ({ visible, colors, onDone }) => {
  const { width, height } = useWindowDimensions();
  const progress = useRef(new Animated.Value(0)).current;

  const pieces = useMemo(
    () =>
      Array.from({ length: PIECE_COUNT }, (_, i) => ({
        x: ((i + 0.5) / PIECE_COUNT) * width + ((i % 3) - 1) * 18,
        drift: ((i % 5) - 2) * 32,
        rot: (i % 2 === 0 ? 1 : -1) * (180 + (i % 4) * 90),
        size: 7 + (i % 4) * 2.5,
        color: colors[i % colors.length],
        delay: (i % 6) * 0.05,
      })),
    [width, colors]
  );

  useEffect(() => {
    if (!visible) return;
    progress.setValue(0);
    const anim = Animated.timing(progress, {
      toValue: 1,
      duration: 2100,
      useNativeDriver: true,
    });
    anim.start(({ finished }) => {
      if (finished && onDone) onDone();
    });
    return () => anim.stop();
  }, [visible, progress, onDone]);

  if (!visible) return null;

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      {pieces.map((p, idx) => {
        const translateY = progress.interpolate({
          inputRange: [0, 1],
          outputRange: [-30, height * 0.72],
        });
        const translateX = progress.interpolate({
          inputRange: [0, 0.5, 1],
          outputRange: [0, p.drift, p.drift * 1.4],
        });
        const opacity = progress.interpolate({
          inputRange: [0, 0.15, 0.75, 1],
          outputRange: [0, 1, 0.9, 0],
        });
        const rotate = progress.interpolate({
          inputRange: [0, 1],
          outputRange: ["0deg", `${p.rot}deg`],
        });
        return (
          <Animated.View
            key={idx}
            style={[
              styles.piece,
              {
                left: p.x,
                width: p.size,
                height: p.size * 1.5,
                backgroundColor: p.color,
                opacity,
                transform: [{ translateY }, { translateX }, { rotate }],
              },
            ]}
          />
        );
      })}
    </View>
  );
};

const styles = StyleSheet.create({
  piece: {
    position: "absolute",
    top: 0,
    borderRadius: 3,
    zIndex: 99,
  },
});
