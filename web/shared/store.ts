// Browsers that block site data throw on any use of localStorage, and a full one throws on writing.
// What could not be saved lasts until the page closes. Null stands for a removed value.
const kept = new Map<string, string | null>();

function change(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
    kept.delete(key);
  } catch {
    kept.set(key, value);
  }
}
export const store = {
  getItem(key: string) {
    const own = kept.get(key);
    if (own !== undefined) return own;
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  setItem: change,
  removeItem: (key: string) => change(key, null),
};
