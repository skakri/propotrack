// The logo with its two signals flowing through the ring. The weave repeats every wavelength, so
// sliding it by one gives an endless loop. All measures are on a 100 × 100 field.
const loop = 2600; // ms
const half = 22; // The signals cross at 50 ± 22 n.
const strong = { height: 18, flat: 0.055, color: "#2bc48a" };
const weak = { height: -8.5, flat: 0.02, color: "#f4efe2" };
type Signal = typeof strong;

function trace({ height, flat }: Signal, from: number, to: number) {
  const path = new Path2D();
  for (let x = from; x <= to; x += 0.5) {
    const a = ((x - 50) * Math.PI) / half;
    // The third harmonic rounds the peaks.
    const y = 50 + (height / (1 - flat)) * (Math.sin(a) + flat * Math.sin(3 * a));
    path.lineTo(x, y);
  }
  return path;
}

export function flowing(canvas: HTMLCanvasElement, still: HTMLElement) {
  const signals = [weak, strong].map((signal) => ({ signal, path: trace(signal, -40, 96) }));
  // Each signal passes over the other at every second crossing.
  const crossings = [-4, -3, -2, -1, 0, 1, 2].map((n) => {
    const signal = n % 2 ? strong : weak;
    const x = 50 + half * n;
    return { signal, gap: trace(signal, x - 8, x + 8), path: trace(signal, x - 8.5, x + 8.5) };
  });
  const ctx = canvas.getContext("2d");
  let request = 0;
  let start: number | undefined;
  let once = false;

  function draw(now: number) {
    if (!ctx) return;
    start ??= now;
    if (once && now - start >= loop) return stop();
    request = requestAnimationFrame(draw);
    const size = Math.round(canvas.clientWidth * devicePixelRatio);
    if (canvas.width !== size) canvas.width = canvas.height = size;
    ctx.setTransform(size / 100, 0, 0, size / 100, 0, 0);
    ctx.clearRect(0, 0, 100, 100);
    ctx.save();
    ctx.beginPath();
    ctx.arc(50, 50, 36, 0, 2 * Math.PI);
    ctx.clip();
    const turn = ((now - start) / loop) % 1;
    // A single loop starts and ends at rest; the endless one keeps its pace.
    ctx.translate((once ? (1 - Math.cos(Math.PI * turn)) / 2 : turn) * 2 * half, 0);
    ctx.lineWidth = 6;
    for (const { signal, path } of signals) {
      ctx.strokeStyle = signal.color;
      ctx.stroke(path);
    }
    for (const { signal, gap, path } of crossings) {
      ctx.globalCompositeOperation = "destination-out";
      ctx.lineWidth = 9;
      ctx.stroke(gap);
      ctx.globalCompositeOperation = "source-over";
      ctx.lineWidth = 6;
      ctx.strokeStyle = signal.color;
      ctx.stroke(path);
    }
    ctx.restore();
    ctx.lineWidth = 8.5;
    ctx.strokeStyle = "#ffba69";
    ctx.beginPath();
    ctx.arc(50, 50, 37.5, 0, 2 * Math.PI);
    ctx.stroke();
    // The page starts with a still picture, which stays if this never runs.
    still.style.visibility = "hidden";
  }

  // One loop ends where the still picture starts.
  function stop() {
    request = 0;
    start = undefined;
    ctx?.clearRect(0, 0, 100, 100);
    still.style.visibility = "";
  }

  return {
    play(single = false) {
      if (request || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
      once = single;
      request = requestAnimationFrame(draw);
    },
    pause() {
      cancelAnimationFrame(request);
      request = 0;
    },
  };
}
