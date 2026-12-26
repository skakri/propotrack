// A picture of the map to share, with what it shows and where it came from.
type Card = {
  map: HTMLCanvasElement;
  // Pixels of the map canvas per unit of the layout below.
  scale: number;
  title: string;
  lines: string[];
  legend: [title: string, low: string, high: string];
};

async function logo() {
  const image = new Image();
  const svg = await (await fetch("/logo.svg")).text();
  // Some browsers only draw an SVG on a canvas when it states its size.
  const sized = svg.replace("<svg ", '<svg width="300" height="300" ');
  image.src = `data:image/svg+xml,${encodeURIComponent(sized)}`;
  await image.decode();
  return image;
}

export async function card({ map, scale, title, lines, legend }: Card) {
  const mark = await logo();
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) throw Error("Canvas unavailable");
  const { fontFamily } = getComputedStyle(document.body);
  const width = map.width / scale;
  const top = 44 + 18 * lines.length;
  const bottom = top + map.height / scale;
  canvas.width = map.width;
  canvas.height = Math.round((bottom + 60) * scale);
  ctx.fillStyle = "#101214";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(map, 0, Math.round(top * scale));
  ctx.scale(scale, scale);
  function write(text: string, x: number, y: number, font: string, color: string) {
    if (!ctx) return;
    ctx.font = `${font} ${fontFamily}`;
    ctx.fillStyle = color;
    ctx.fillText(text, x, y, width - 32);
  }
  write(title, 16, 28, "600 17px", "#f5f2eb");
  lines.forEach((line, i) => {
    write(line, 16, 49 + 18 * i, "13px", "#a5aaa9");
  });

  const [name, low, high] = legend;
  write(name, 16, bottom + 25, "12px", "#a5aaa9");
  write(low, 16, bottom + 43, "12px", "#f5f2eb");
  const from = 24 + ctx.measureText(low).width;
  // The same colours as .legend b in style.css.
  const colors = ctx.createLinearGradient(from, 0, from + 90, 0);
  ["#534532", "#e5a84e", "#9ecb6a", "#42dba3"].forEach((color, i) => {
    colors.addColorStop(i / 3, color);
  });
  ctx.fillStyle = colors;
  ctx.fillRect(from, bottom + 35, 90, 7);
  write(high, from + 98, bottom + 43, "12px", "#f5f2eb");

  const site = "propo.yl3ask.radio";
  ctx.font = `12px ${fontFamily}`;
  const left = width - 16 - ctx.measureText(site).width;
  write("Propotrack", left, bottom + 27, "600 17px", "#f5f2eb");
  write(site, left, bottom + 43, "12px", "#a5aaa9");
  ctx.drawImage(mark, left - 44, bottom + 12, 36, 36);
  return new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(Error("No picture"))), "image/png"),
  );
}
