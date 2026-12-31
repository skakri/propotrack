import { outlines } from "../shared/geo.ts";
import type { Point } from "../shared/types.ts";

// A failed download is tried again with the next station. Until then the map has no coastlines.
let file: Promise<ArrayBuffer | undefined> | undefined;
function load() {
  file ??= fetch("/map_outlines.bin")
    .then((response) => {
      if (!response.ok) throw Error(`Coastlines ${response.status}`);
      return response.arrayBuffer();
    })
    .catch((error) => {
      console.warn(error);
      file = undefined;
      return undefined;
    });
  return file;
}
void load();

export async function coastline(home: Point) {
  const data = await load();
  return data ? outlines(data, home) : [];
}
