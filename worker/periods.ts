// Minutes between collections. The browser uses them too, to know when to ask for a new copy.
export const periods = { drap: 5, ion: 10, aurora: 10, kp: 15, flux: 180, solar: 1440 };
export type Feed = keyof typeof periods;
