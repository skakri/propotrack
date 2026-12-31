export const minute = 60000;
// Minutes between collections. The browser uses them too, to know when to ask for a new copy.
export const periods = { drap: 5, ion: 10, aurora: 10, kp: 15, flux: 180, solar: 1440 };
// Hours that the server keeps each slot and that the browser looks back.
export const archive = 30;
// Hours that the effective flux counts, beyond the forecast range. It is a 24-hour fit.
export const fluxLife = 72;
export const isFeed = (name = ""): name is Feed => Object.hasOwn(periods, name);
export type Feed = keyof typeof periods;
