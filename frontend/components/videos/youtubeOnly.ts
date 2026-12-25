import { useSyncExternalStore } from "react";

// Videos the player refused during this visit. Their cards lead straight to YouTube, so
// nobody opens the same dead player twice.
let refused: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();
const NONE: ReadonlySet<string> = new Set();

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export function markYouTubeOnly(id: string) {
  refused = new Set(refused).add(id);
  listeners.forEach((listener) => listener());
}

export const useYouTubeOnly = () => useSyncExternalStore(subscribe, () => refused, () => NONE);
