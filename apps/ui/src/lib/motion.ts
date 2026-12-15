import type { Transition } from "motion/react";

const EASE_OUT = [0.16, 1, 0.3, 1] as const;

export const MOTION_FAST: Transition = {
  duration: 0.14,
  ease: EASE_OUT,
};

export const MOTION_SMOOTH: Transition = {
  duration: 0.2,
  ease: EASE_OUT,
};

export const MOTION_EXPAND: Transition = {
  duration: 0.2,
  ease: EASE_OUT,
};

export const MOTION_HOME_LOWER: Transition = {
  duration: 0.2,
  delay: 0.04,
  ease: EASE_OUT,
};

export const MOTION_DIALOG: Transition = {
  duration: 0.16,
  ease: EASE_OUT,
};
