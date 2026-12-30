import { useCallback, useSyncExternalStore } from "react";

// Words not sent yet stay until they are sent or cancelled, also when the panel closes or another page opens.
const unsent = new Map<string, unknown>(), listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
/** `empty` has to be the same value every time. The same words show wherever the same comment is being written. */
export function useUnsent<T>(key: string, empty: T) {
  const value = useSyncExternalStore(subscribe, () => (unsent.get(key) as T | undefined) ?? empty);
  const change = useCallback((next: T) => { if (next) unsent.set(key, next); else unsent.delete(key); listeners.forEach(listener => listener()); }, [key]);
  return [value, change] as const;
}
