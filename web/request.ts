import type { Frame, Job } from "./engine/messages.ts";

// Dragging and typing rest this long before the engine is asked, in ms.
const rest = 90;

// Decides when the engine draws a new map, and keeps its last answer.
export function createRequests(
  // Nothing while there is no station yet.
  question: () => Omit<Job, "id" | "reconnects"> | undefined,
  on: {
    start: (moving: boolean) => void;
    frame: (frame: Frame) => void;
    // Without its file the engine cannot be asked again.
    failed: (unusable: boolean) => void;
    acceleration: (words: string) => void;
  },
) {
  const worker = new Worker(new URL("./engine/render.ts", import.meta.url), { type: "module" });
  let frame: Frame | undefined;
  let id = 0;
  let timer = 0;
  // Set when the worker's file is gone, most likely replaced by a release.
  let unusable = false;
  // Weather that could not be downloaded is asked for again after each reconnection.
  let reconnects = 0;
  // Whether a job is due without waiting.
  let urgent = false;
  // The part of the map in the last job, unless another job is due.
  let sent: string | undefined;
  const part = (job = question()) => JSON.stringify([job?.view]);

  // `moving` when only the view changed. Dragging and typing wait until they rest. Clicks do not.
  function request(moving = false, wait = moving) {
    // An urgent job takes the newest view anyway. Loading the coastline or resizing can leave the
    // view as it was.
    if (moving && (urgent || sent === part())) return;
    sent = undefined;
    urgent = false;
    id++;
    clearTimeout(timer);
    if (!question()) return;
    if (unusable) return on.failed(true);
    on.start(moving);
    urgent = !wait;
    timer = window.setTimeout(
      () => {
        urgent = false;
        const job = question();
        if (!job) return;
        sent = part(job);
        worker.postMessage({ ...job, id, reconnects } satisfies Job);
      },
      wait ? rest : 0,
    );
  }

  worker.onerror = (event) => {
    // Errors inside the worker arrive as an ErrorEvent, a file that did not load as a plain Event.
    unusable = !(event instanceof ErrorEvent);
    if (unusable) request();
    else on.failed(false);
  };
  worker.onmessage = ({ data }: MessageEvent<Frame | { acceleration: string }>) => {
    if ("acceleration" in data) return on.acceleration(data.acceleration);
    if (data.id !== id) return;
    frame = data;
    on.frame(data);
  };
  return {
    request,
    // The last map, which may belong to an earlier request.
    get frame() {
      return frame;
    },
    // The last map if it answers the latest request, perhaps not yet in full.
    get answer() {
      return frame?.id === id ? frame : undefined;
    },
    forget() {
      frame = undefined;
    },
    reconnected() {
      reconnects++;
    },
  };
}
