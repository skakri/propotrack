// Finds an element of the page and makes sure that it is what the caller takes it for.
export function el(id: string): HTMLElement;
export function el<T extends HTMLElement>(id: string, kind: new () => T): T;
export function el(id: string, kind = HTMLElement) {
  const element = document.getElementById(id);
  if (!(element instanceof kind)) throw Error(`No ${kind.name} #${id}`);
  return element;
}
export const input = (id: string) => el(id, HTMLInputElement);
export const button = (id: string) => el(id, HTMLButtonElement);
export const text = (id: string, s: string) => {
  el(id).textContent = s;
};
export function child<K extends keyof HTMLElementTagNameMap>(parent: HTMLElement, tag: K) {
  const element = parent.querySelector(tag);
  if (!element) throw Error(tag);
  return element;
}
