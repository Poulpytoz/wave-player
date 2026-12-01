import { useEffect, useState } from 'react';
import { readLocal, writeLocal } from '../lib/storage';

export function useLocalStorage<T>(key: string, initialValue: T) {
  const [value, setValue] = useState<T>(() => {
    const raw = readLocal(key);
    if (!raw) return initialValue;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return initialValue;
    }
  });

  useEffect(() => {
    writeLocal(key, JSON.stringify(value));
  }, [key, value]);

  return [value, setValue] as const;
}
