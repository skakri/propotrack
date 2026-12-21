export const bands = [
  [160, 1.84],
  [80, 3.573],
  [60, 5.357],
  [40, 7.074],
  [30, 10.136],
  [20, 14.074],
  [17, 18.1],
  [15, 21.074],
  [12, 24.915],
  [10, 28.074],
];

export const hours = Array.from({ length: 49 }, (_, i) => i - 24);
export type Prediction = {
  hour: number;
  scores: number[];
  kp?: number;
  flux?: number;
  drap?: number;
};
