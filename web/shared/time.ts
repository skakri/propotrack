export const minute = 60000;
export const hour = 60 * minute;
export const day = 24 * hour;

// All times on the page are UTC.
export const utc = (time: number) => new Date(time).toISOString().slice(11, 16);
export const date = (time: number) =>
  new Date(time).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
export const stamp = (time: number) => `${date(time)} ${utc(time)} UTC`;

// Ten minutes' grace: the page's "now" trails the clock.
export const grace = 10 * minute;
export const isPast = (time: number, now: number) => time < now - grace;
