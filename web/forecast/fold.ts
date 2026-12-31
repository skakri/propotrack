// Unfolds and folds a panel. Returns the animation, if there is one.
export function folding(panel: HTMLElement) {
  let current: { motion: Animation; open: boolean } | undefined;
  return (open: boolean, animated: boolean) => {
    if ((current ? current.open : !panel.hidden) === open) return current?.motion;
    const height = panel.offsetHeight;
    current?.motion.cancel();
    current = undefined;
    panel.hidden = !open;
    if (!animated || matchMedia("(prefers-reduced-motion: reduce)").matches) return undefined;
    panel.hidden = false;
    const flat = { height: "0", paddingBlock: "0", overflow: "hidden" };
    const tall = (height: number) => ({ height: `${height}px`, overflow: "hidden" });
    const motion = panel.animate(
      [height ? tall(height) : flat, open ? tall(panel.offsetHeight) : flat],
      { duration: 160, easing: "ease-out" },
    );
    current = { motion, open };
    // The promise settles before the next frame is drawn, so the full panel never flashes.
    motion.finished.then(
      () => {
        current = undefined;
        panel.hidden = !open;
      },
      () => {},
    );
    return motion;
  };
}
