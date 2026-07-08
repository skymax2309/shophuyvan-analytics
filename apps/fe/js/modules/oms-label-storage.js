export function readLabelJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

export function writeLabelJson(key, value, onError) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    if (typeof onError === 'function') onError();
  }
}
