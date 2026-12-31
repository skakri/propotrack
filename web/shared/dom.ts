export function el<T extends HTMLElement = HTMLElement>(id: string) {
  const element = document.getElementById(id);
  if (!element) throw Error(id);
  return element as T;
}
export const input = (id: string) => el<HTMLInputElement>(id);
export const text = (id: string, s: string) => {
  el(id).textContent = s;
};
export function child<K extends keyof HTMLElementTagNameMap>(parent: HTMLElement, tag: K) {
  const element = parent.querySelector(tag);
  if (!element) throw Error(tag);
  return element;
}
