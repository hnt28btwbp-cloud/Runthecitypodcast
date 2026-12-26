// Estadísticas de la carrera a partir de los puntos GPS grabados: [{lat, lng, t (ms)}]
import { haversine } from './geofence.js?v=20261226a';

export function cumulative(pts) {
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + haversine(pts[i - 1], pts[i]));
  return cum;
}
export const totalDistance = (pts) => (pts.length < 2 ? 0 : cumulative(pts).at(-1));

function timeAt(cum, ts, d) { // instante (ms) en que se alcanza la distancia d, interpolando entre puntos
  let lo = 0, hi = cum.length - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (cum[mid] <= d) lo = mid; else hi = mid; }
  if (cum[hi] === cum[lo]) return ts[lo];
  return ts[lo] + ((d - cum[lo]) / (cum[hi] - cum[lo])) * (ts[hi] - ts[lo]);
}

export function splits(pts) { // un parcial por cada km completo y el tramo final si pasa de 100 m
  if (pts.length < 2) return [];
  const cum = cumulative(pts), ts = pts.map(p => p.t), total = cum.at(-1), out = [];
  const n = Math.floor(total / 1000);
  for (let k = 1; k <= n; k++) out.push({ km: k, m: 1000, s: (timeAt(cum, ts, k * 1000) - timeAt(cum, ts, (k - 1) * 1000)) / 1000 });
  const rest = total - n * 1000;
  if (rest >= 100) out.push({ km: n + 1, m: Math.round(rest), s: (ts.at(-1) - timeAt(cum, ts, n * 1000)) / 1000 });
  return out;
}

export function fastestKm(pts) { // la mejor ventana de 1.000 m seguidos (no solo los parciales exactos)
  if (pts.length < 2) return null;
  const cum = cumulative(pts), ts = pts.map(p => p.t);
  if (cum.at(-1) < 1000) return null;
  let best = Infinity;
  for (let j = 0; j < cum.length; j++) {
    if (cum[j] < 1000) continue;
    const s = (ts[j] - timeAt(cum, ts, cum[j] - 1000)) / 1000;
    if (s > 0 && s < best) best = s;
  }
  return isFinite(best) ? best : null;
}

const esc = (s) => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
export function toGpx(pts, name, opts = {}) { // GPX 1.1 con hora en cada punto, como pide Strava
  const iso = (t) => new Date(t).toISOString();
  const desc = opts.desc ? `<desc>${esc(opts.desc)}</desc>` : '';
  return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="${esc(opts.creator || 'Run the City')}" xmlns="http://www.topografix.com/GPX/1/1">\n` +
    `<metadata><name>${esc(name)}</name>${desc}${pts.length ? `<time>${iso(pts[0].t)}</time>` : ''}</metadata>\n` +
    `<trk><name>${esc(name)}</name>${desc}<type>running</type><trkseg>\n` +
    pts.map(p => `<trkpt lat="${p.lat.toFixed(6)}" lon="${p.lng.toFixed(6)}"><time>${iso(p.t)}</time></trkpt>`).join('\n') +
    `\n</trkseg></trk></gpx>\n`;
}

// ---- Avisos por kilómetro: textos pensados para decirse en voz alta ----
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
export function spokenTime(sec) {
  sec = Math.round(sec);
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), r = sec % 60, parts = [];
  if (h) parts.push(plural(h, 'hora', 'horas'));
  if (m) parts.push(plural(m, 'minuto', 'minutos'));
  if (r && !h) parts.push(plural(r, 'segundo', 'segundos'));
  return parts.join(' y ') || '0 segundos';
}
export function spokenPace(secPerKm) {
  if (!isFinite(secPerKm) || secPerKm <= 0) return 'sin datos';
  let m = Math.floor(secPerKm / 60), r = Math.round(secPerKm % 60);
  if (r === 60) { m += 1; r = 0; }
  return r ? `${plural(m, 'minuto', 'minutos')} y ${plural(r, 'segundo', 'segundos')} por kilómetro` : `${plural(m, 'minuto', 'minutos')} por kilómetro`;
}
export function spokenDistance(m) {
  if (m >= 1000) return `${(m / 1000).toFixed(1).replace('.', ',').replace(',0', '')} ${m < 1050 ? 'kilómetro' : 'kilómetros'}`;
  return `${Math.max(50, Math.round(m / 50) * 50)} metros`;
}
export function kmMessage({ km, elapsedS, distM, totalM, lastSplitS }) {
  return `Kilómetro ${km}. Tiempo, ${spokenTime(elapsedS)}. Ritmo medio, ${spokenPace(elapsedS / (distM / 1000))}. ` +
    `Último kilómetro, ${spokenPace(lastSplitS)}. Quedan ${spokenDistance(Math.max(0, totalM - distM))}.`;
}
