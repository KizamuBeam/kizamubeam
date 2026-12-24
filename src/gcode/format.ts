// Number formatting for G-code words.
import { type Device } from './device';

/** S-Wert für Leistung 0 … 1; bei kleiner Skala (Smoothieware 0 … 1) mit mehr Nachkommastellen */
export const sValue = (p: number, d: Device, round = Math.round) => {
  const k = d.sMax > 100 ? 10 : 1000;
  return round(p * d.sMax * k) / k;
};

export const num = (v: number) => {
  const r = Math.round(v * 1000) / 1000;
  return Object.is(r, -0) ? '0' : String(r);
};
