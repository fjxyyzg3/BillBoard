"use client";

import { animate, useReducedMotion } from "motion/react";
import {
  createElement,
  useEffect,
  useRef,
  type ReactNode,
} from "react";

const easeOut = [0.22, 1, 0.36, 1] as const;
const defaultDuration = 0.18;
const enterKeyframes: { opacity: number[]; transform: string[] } = {
  opacity: [0, 1],
  transform: ["translateY(4px)", "translateY(0px)"],
};

const plainTags = [
  "article",
  "div",
  "header",
  "li",
  "p",
  "section",
  "span",
  "ul",
] as const;

type RevealTag = (typeof plainTags)[number];

type RevealProps = {
  as?: RevealTag;
  children?: ReactNode;
  className?: string;
  /** Delay in seconds. */
  delay?: number;
};

/** Subtle entry without delaying the server-rendered content. */
export function Reveal({ as = "div", children, className, delay = 0 }: RevealProps) {
  const reduceMotion = useReducedMotion();
  const ref = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const node = ref.current;

    if (reduceMotion || !node) {
      return;
    }

    const controls = animate(node, { ...enterKeyframes }, {
      delay,
      duration: defaultDuration,
      ease: [...easeOut],
    });

    return () => controls.stop();
  }, [delay, reduceMotion]);

  // The ref is passed to the DOM element through createElement.
  // eslint-disable-next-line react-hooks/refs
  return createElement(as, { className, ref }, children);
}
