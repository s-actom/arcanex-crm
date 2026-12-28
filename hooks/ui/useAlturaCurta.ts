"use client";

import { useSyncExternalStore } from "react";

/** A phone lying down: little height AND a finger. A short mouse window is not one. */
export const TELA_CURTA_DE_TOQUE = "(max-height: 600px) and (pointer: coarse)";

export function useAlturaCurta(): boolean {
  return useSyncExternalStore(
    (aoMudar) => {
      if (typeof window === "undefined" || !window.matchMedia) return () => {};
      const mq = window.matchMedia(TELA_CURTA_DE_TOQUE);
      mq.addEventListener("change", aoMudar);
      return () => mq.removeEventListener("change", aoMudar);
    },
    () => (typeof window !== "undefined" && !!window.matchMedia ? window.matchMedia(TELA_CURTA_DE_TOQUE).matches : false),
    () => false,
  );
}
