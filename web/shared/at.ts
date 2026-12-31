// The item at an index that must exist. TypeScript cannot know that by itself.
export function at<T>(list: ArrayLike<T>, index: number): T {
  const item = list[index];
  if (item === undefined) throw RangeError(`No item ${index} of ${list.length}`);
  return item;
}
