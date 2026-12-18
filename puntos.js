// Herramienta para colocar los puntos del podcast sobre una ruta: toca el mapa y pon un nombre.
export const hv = (a, b) => {
  const r = (d) => (d * Math.PI) / 180, R = 6371000;
  const h = Math.sin(r(b[0] - a[0]) / 2) ** 2 + Math.cos(r(a[0])) * Math.cos(r(b[0])) * Math.sin(r(b[1] - a[1]) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};
export function nearest(track, p) { // punto de la traza más cercano
  let idx = 0, dist = Infinity;
  track.forEach((q, i) => { const d = hv(p, q); if (d < dist) { dist = d; idx = i; } });
  return { idx, dist };
}
export const slug = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
export function build(track, points, radiusM = 40) { // ordena por posición en la ruta y ajusta a la traza si está a menos de 40 m
  return points.map(p => {
    const n = nearest(track, [p.lat, p.lng]);
    const snap = n.dist <= 40;
    const [la, lo] = snap ? track[n.idx] : [p.lat, p.lng];
    return { id: slug(p.name), name: p.name, lat: +la.toFixed(5), lng: +lo.toFixed(5), radiusM, idx: n.idx, distToTrackM: Math.round(n.dist) };
  }).sort((a, b) => a.idx - b.idx);
}

if (typeof document !== 'undefined') {
  const $ = (id) => document.getElementById(id);
  const file = new URLSearchParams(location.search).get('f') || 'data/maspalomas-ruta.json';
  const points = []; let track = [], map, group;
  const redraw = () => {
    group.clearLayers();
    points.forEach((p, i) => L.circleMarker([p.lat, p.lng], { radius: 8, color: '#fff', fillColor: '#E3B04B', fillOpacity: 1 }).bindTooltip(`${i + 1}. ${p.name}`, { permanent: true, direction: 'top' }).addTo(group));
    $('list').innerHTML = points.map((p, i) => `<li>${p.name} <a href="#" data-i="${i}">quitar</a></li>`).join('') || '<li style="color:#8E97B3">Toca el mapa para añadir el primer punto.</li>';
    $('list').querySelectorAll('a').forEach(a => a.onclick = (e) => { e.preventDefault(); points.splice(+a.dataset.i, 1); redraw(); });
  };
  fetch(file).then(r => r.json()).then(d => {
    track = d.track;
    map = L.map('map'); L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(map);
    group = L.layerGroup().addTo(map);
    const line = L.polyline(track, { color: '#E3B04B', weight: 5, opacity: .8 }).addTo(map);
    map.fitBounds(line.getBounds(), { padding: [20, 20] });
    (d.pois || []).forEach(p => points.push({ name: p.name, lat: p.lat, lng: p.lng }));
    map.on('click', (e) => {
      const name = (prompt('Nombre de este punto (por ejemplo: Charca de Maspalomas)') || '').trim();
      if (!name) return;
      points.push({ name, lat: e.latlng.lat, lng: e.latlng.lng }); redraw();
    });
    redraw();
  }).catch(e => { $('st').textContent = 'No se pudo cargar la ruta: ' + e.message; });
  $('copy').onclick = async () => {
    if (!points.length) return ($('st').textContent = 'Añade al menos un punto.');
    const out = build(track, points); const txt = JSON.stringify(out);
    const far = out.filter(p => p.distToTrackM > 40).map(p => p.name);
    $('st').textContent = (far.length ? `Ojo: ${far.join(', ')} está a más de 40 m de la ruta. ` : '') + 'Si no se copia solo, copia el texto de abajo.';
    $('raw').value = txt; $('raw').style.display = 'block';
    try { await navigator.clipboard.writeText(txt); $('st').textContent = 'Copiado. ' + $('st').textContent; } catch { $('raw').select(); }
  };
}
