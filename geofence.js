// Misma lógica que geofence.ts (probada), en JS para la web.
const R = 6371000, rad = (d) => (d * Math.PI) / 180;
export function haversine(a, b) {
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
export function distanceToPolyline(p, line) {
  if (!line.length) return Infinity;
  if (line.length === 1) return haversine(p, line[0]);
  const kx = Math.cos(rad(p.lat)) * R * (Math.PI / 180), ky = R * (Math.PI / 180);
  const px = p.lng * kx, py = p.lat * ky;
  let best = Infinity;
  for (let i = 0; i < line.length - 1; i++) {
    const ax = line[i].lng * kx, ay = line[i].lat * ky, bx = line[i + 1].lng * kx, by = line[i + 1].lat * ky;
    const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
    let t = len2 === 0 ? 0 : ((px - ax) * dx + (py - ay) * dy) / len2;
    t = Math.max(0, Math.min(1, t));
    best = Math.min(best, Math.hypot(px - (ax + t * dx), py - (ay + t * dy)));
  }
  return best;
}
const DEFAULTS = { maxAccuracyM: 30, approachExtraM: 60, offRouteM: 40, offRouteReadings: 3 };
export class RouteProgress {
  constructor(pois, track, opts = {}) {
    this.pois = pois; this.track = track; this.opts = { ...DEFAULTS, ...opts };
    this.nextIndex = 0; this.approached = new Set(); this.offCount = 0; this.isOff = false;
  }
  update(p, accuracyM) {
    const ev = [];
    if (accuracyM !== undefined && accuracyM > this.opts.maxAccuracyM) return ev;
    for (let i = this.nextIndex; i < this.pois.length; i++) {
      const poi = this.pois[i];
      if (haversine(p, poi.location) <= poi.radiusM) {
        ev.push({ type: 'poi_enter', poi, skipped: this.pois.slice(this.nextIndex, i) });
        this.nextIndex = i + 1; break;
      }
    }
    const next = this.pois[this.nextIndex];
    if (next && !this.approached.has(next.id)) {
      const d = haversine(p, next.location);
      if (d <= next.radiusM + this.opts.approachExtraM) {
        this.approached.add(next.id);
        ev.push({ type: 'poi_approach', poi: next, distM: Math.round(d) });
      }
    }
    if (this.track.length > 1) {
      const dist = distanceToPolyline(p, this.track);
      if (dist > this.opts.offRouteM) {
        this.offCount++;
        if (!this.isOff && this.offCount >= this.opts.offRouteReadings) {
          this.isOff = true; ev.push({ type: 'off_route', distM: Math.round(dist) });
        }
      } else {
        this.offCount = 0;
        if (this.isOff) { this.isOff = false; ev.push({ type: 'back_on_route' }); }
      }
    }
    return ev;
  }
}
