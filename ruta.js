// Herramienta para calcular una ruta a pie por las calles (se ejecuta en TU navegador).
export const hv = (a, b) => {
  const r = (d) => (d * Math.PI) / 180, R = 6371000;
  const h = Math.sin(r(b[0] - a[0]) / 2) ** 2 + Math.cos(r(a[0])) * Math.cos(r(b[0])) * Math.sin(r(b[1] - a[1]) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};
export function parseWaypoints(text) {
  return text.split('\n').map(l => l.trim()).filter(Boolean).map(l => {
    const [name, lat, lng] = l.split(';').map(s => s.trim());
    return { name, lat: +lat, lng: +lng };
  }).filter(p => isFinite(p.lat) && isFinite(p.lng));
}
export const routeUrl = (wps) =>
  'https://routing.openstreetmap.de/routed-foot/route/v1/foot/' + wps.map(p => `${p.lng},${p.lat}`).join(';') + '?overview=full&geometries=geojson';
export const length = (c) => c.slice(1).reduce((s, p, i) => s + hv(c[i], p), 0);
export function thin(coords, minM = 10) { // quita puntos muy juntos para que el archivo sea corto
  if (coords.length < 3) return coords;
  const out = [coords[0]];
  for (let i = 1; i < coords.length - 1; i++) if (hv(out[out.length - 1], coords[i]) >= minM) out.push(coords[i]);
  out.push(coords[coords.length - 1]);
  return out;
}
export const toGpx = (track, name) => `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="RunTheCity" xmlns="http://www.topografix.com/GPX/1/1"><trk><name>${name}</name><trkseg>\n` +
  track.map(([a, b]) => `<trkpt lat="${a}" lon="${b}"></trkpt>`).join('\n') + '\n</trkseg></trk></gpx>';

if (typeof document !== 'undefined') {
  const $ = (id) => document.getElementById(id);
  let map, layer, result = null;
  const status = (t, err) => { $('st').textContent = t; $('st').style.color = err ? '#ff9b8a' : '#8E97B3'; };
  $('calc').onclick = async () => {
    const wps = parseWaypoints($('wp').value);
    if (wps.length < 2) return status('Hacen falta al menos 2 puntos (nombre; lat; lng).', true);
    status('Calculando…');
    try {
      const r = await fetch(routeUrl(wps)); const j = await r.json();
      if (j.code !== 'Ok') throw new Error(j.message || j.code);
      const full = j.routes[0].geometry.coordinates.map(([lng, lat]) => [+lat.toFixed(5), +lng.toFixed(5)]);
      const track = thin(full, 10);
      result = { distanceM: Math.round(j.routes[0].distance), track };
      $('map').style.display = 'block';
      if (!map) { map = L.map('map'); L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(map); layer = L.layerGroup().addTo(map); }
      layer.clearLayers();
      const line = L.polyline(track, { color: '#E3B04B', weight: 5 }).addTo(layer);
      wps.forEach(p => L.circleMarker([p.lat, p.lng], { radius: 6, color: '#fff', fillColor: '#4C7BE0', fillOpacity: 1 }).bindTooltip(p.name).addTo(layer));
      map.fitBounds(line.getBounds(), { padding: [20, 20] }); map.invalidateSize();
      status(`Distancia por calles: ${(result.distanceM / 1000).toFixed(2).replace('.', ',')} km · ${track.length} puntos. Revisa el mapa antes de copiar.`);
      $('out').style.display = 'block';
    } catch (e) { status('No se pudo calcular: ' + e.message + '. Reintenta en un momento.', true); }
  };
  $('copy').onclick = async () => {
    const txt = JSON.stringify(result);
    try { await navigator.clipboard.writeText(txt); status('Copiado. Pégalo en el chat con Claude.'); }
    catch { $('raw').value = txt; $('raw').style.display = 'block'; $('raw').select(); status('Selecciona y copia el texto de abajo.'); }
  };
  $('gpx').onclick = () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([toGpx(result.track, 'Ruta RunTheCity')], { type: 'application/gpx+xml' }));
    a.download = 'ruta.gpx'; a.click();
  };
}
