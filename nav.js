// Detecta giros en la traza (a partir del cambio de rumbo). Es una HEURÍSTICA: revisar en la calle.
import { haversine } from './geofence.js?v=20261226a';
const rad = (d) => (d * Math.PI) / 180;
const bearing = (a, b) => {
  const y = Math.sin(rad(b.lng - a.lng)) * Math.cos(rad(b.lat));
  const x = Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) - Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(rad(b.lng - a.lng));
  return (Math.atan2(y, x) * 180) / Math.PI;
};
export function detectTurns(track, { windowM = 30, minAngle = 55, minGapM = 40 } = {}) {
  const cum = [0];
  for (let i = 1; i < track.length; i++) cum.push(cum[i - 1] + haversine(track[i - 1], track[i]));
  const turns = []; let lastD = -1e9;
  for (let i = 1; i < track.length - 1; i++) {
    let a = i, b = i;
    while (a > 0 && cum[i] - cum[a] < windowM) a--;
    while (b < track.length - 1 && cum[b] - cum[i] < windowM) b++;
    if (a === i || b === i) continue;
    let d = bearing(track[i], track[b]) - bearing(track[a], track[i]);
    d = ((d + 540) % 360) - 180;
    if (Math.abs(d) >= minAngle && cum[i] - lastD > minGapM) {
      turns.push({ idx: i, pt: track[i], dir: Math.abs(d) >= 150 ? 'vuelta' : d > 0 ? 'derecha' : 'izquierda', angle: Math.round(Math.abs(d)) });
      lastD = cum[i];
    }
  }
  return turns;
}
