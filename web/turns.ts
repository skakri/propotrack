// The GPU maps one result buffer at a time. Run each task after the one before it has settled,
// and skip those that were superseded while they waited.
export function turns() {
  let last: Promise<unknown> = Promise.resolve();
  return <T>(signal: AbortSignal, run: () => Promise<T>) => {
    const next = last.then(() => {
      signal.throwIfAborted();
      return run();
    });
    last = next.catch(() => {});
    return next;
  };
}
