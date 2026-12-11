import type { Transition, Variants } from "motion/react";

export const EASE_OUT = [0.16, 1, 0.3, 1] as const;

export const MOTION_FAST: Transition = {
  duration: 0.14,
  ease: EASE_OUT,
};

export const MOTION_SMOOTH: Transition = {
  duration: 0.2,
  ease: EASE_OUT,
};

export const MOTION_DIALOG: Transition = {
  duration: 0.16,
  ease: EASE_OUT,
};

export const HOME_STAGGER: Variants = {
  hidden: {},
  show: {
    transition: {
      staggerChildren: 0.035,
      delayChildren: 0.01,
    },
  },
};

export const HOME_ITEM: Variants = {
  hidden: { opacity: 0, y: 6 },
  show: {
    opacity: 1,
    y: 0,
    transition: MOTION_SMOOTH,
  },
};
