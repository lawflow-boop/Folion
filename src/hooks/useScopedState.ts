import { useCallback, useState, type Dispatch, type SetStateAction } from 'react';

// A late callback keeps the key it started with. Changing the visible scope
// does not discard unsaved edits or route the callback into another draft.
export function useScopedState<T>(key: string, initial: T | (() => T)): [T, Dispatch<SetStateAction<T>>] {
  const [fallback] = useState<T>(initial);
  const [values, setValues] = useState(() => new Map<string, T>());
  const update = useCallback((action: SetStateAction<T>) => {
    setValues(prev => {
      const current = prev.has(key) ? prev.get(key)! : fallback;
      const next = typeof action === 'function' ? (action as (old:T) => T)(current) : action;
      if (Object.is(current, next)) return prev;
      const copy = new Map(prev);
      if (Object.is(next, fallback)) copy.delete(key);
      else copy.set(key, next);
      return copy;
    });
  }, [key, fallback]);
  return [values.has(key) ? values.get(key)! : fallback, update];
}
