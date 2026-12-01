export function readLocal(key: string) {
  try { return localStorage.getItem(key); } catch { return null; }
}

export function writeLocal(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Playback and authentication can continue without browser persistence.
  }
}
