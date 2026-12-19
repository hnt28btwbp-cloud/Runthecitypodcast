// Tarjeta de resultados para compartir (Instagram, etc.) y texto del pie de foto.
export function projector(points, w, h) { // lleva coordenadas (lat, lng) a un rectángulo w×h conservando la forma
  const k = Math.cos((points.reduce((s, p) => s + p.lat, 0) / points.length) * Math.PI / 180);
  const xs = points.map(p => p.lng * k), ys = points.map(p => -p.lat);
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
  const sc = Math.min(w / ((maxX - minX) || 1e-9), h / ((maxY - minY) || 1e-9));
  const ox = (w - (maxX - minX) * sc) / 2 - minX * sc, oy = (h - (maxY - minY) * sc) / 2 - minY * sc;
  return (lat, lng) => [lng * k * sc + ox, -lat * sc + oy];
}

export function caption({ brand, city, km, time, pace, fastest, visited, total }) {
  const h = brand.instagram ? (brand.instagram.startsWith('@') ? brand.instagram : '@' + brand.instagram) : brand.name;
  return `Acabo de correr ${km} km por ${city} escuchando su historia con ${h} 🏃\n` +
    `⏱ ${time} · ritmo ${pace}/km${fastest ? ' · mejor km ' + fastest : ''}\n📍 ${visited}/${total} puntos descubiertos\n` +
    `${(brand.hashtags || []).map(t => '#' + t).join(' ')} #running\n${brand.url || ''}`.trim();
}

export async function makeCard({ brand, cityName, dateText, rec, routeTrack, pois, stats, format = 'story' }) {
  const post = format === 'post', W = 1080, H = post ? 1350 : 1920;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d');
  try { // las fuentes tienen como máximo 1,5 s: si no llegan, se usan las del sistema
    await Promise.race([Promise.all([document.fonts.load('800 80px "Barlow Condensed"'), document.fonts.load('600 40px Barlow')]), new Promise(r => setTimeout(r, 1500))]);
  } catch { /* sin fuentes */ }
  const HEAD = '"Barlow Condensed","Arial Narrow",Impact,sans-serif', BODY = 'Barlow,-apple-system,Helvetica,Arial,sans-serif';
  const bg = g.createLinearGradient(0, 0, 0, H); bg.addColorStop(0, '#171D33'); bg.addColorStop(1, '#0F1424');
  g.fillStyle = bg; g.fillRect(0, 0, W, H);

  g.textAlign = 'left'; g.textBaseline = 'alphabetic';
  g.fillStyle = '#F3EFE6'; g.font = `800 ${post ? 74 : 88}px ${HEAD}`; g.fillText(brand.name.toUpperCase(), 80, post ? 130 : 170);
  g.fillStyle = '#8E97B3'; g.font = `600 34px ${BODY}`; g.fillText(brand.tagline || '', 80, post ? 180 : 222);

  // ruta
  const rTop = post ? 230 : 290, rH = post ? 480 : 820, rW = W - 160;
  const pts = rec.length > 1 ? rec : routeTrack.map(([lat, lng]) => ({ lat, lng }));
  const all = [...routeTrack.map(([lat, lng]) => ({ lat, lng })), ...rec];
  const P = projector(all, rW - 40, rH - 40);
  const at = (lat, lng) => { const [x, y] = P(lat, lng); return [80 + 20 + x, rTop + 20 + y]; };
  g.lineCap = 'round'; g.lineJoin = 'round';
  g.strokeStyle = 'rgba(76,123,224,.55)'; g.lineWidth = 6; g.beginPath();
  routeTrack.forEach(([lat, lng], i) => { const [x, y] = at(lat, lng); i ? g.lineTo(x, y) : g.moveTo(x, y); }); g.stroke();
  g.strokeStyle = '#E3B04B'; g.lineWidth = 11; g.beginPath();
  pts.forEach((p, i) => { const [x, y] = at(p.lat, p.lng); i ? g.lineTo(x, y) : g.moveTo(x, y); }); g.stroke();
  pois.forEach(p => {
    const [x, y] = at(p.lat, p.lng); g.beginPath(); g.arc(x, y, 14, 0, 7);
    g.fillStyle = p.visited ? '#E3B04B' : '#0F1424'; g.fill(); g.lineWidth = 5; g.strokeStyle = p.visited ? '#fff' : '#8E97B3'; g.stroke();
  });

  // ciudad y fecha
  let y = rTop + rH + (post ? 80 : 110);
  g.fillStyle = '#E3B04B'; g.font = `800 ${post ? 84 : 104}px ${HEAD}`; g.fillText(cityName, 80, y);
  g.fillStyle = '#8E97B3'; g.font = `600 36px ${BODY}`; g.fillText(dateText, 80, y + 52);

  // datos
  const stat = (x, yy, v, l) => { g.fillStyle = '#F3EFE6'; g.font = `800 ${post ? 78 : 92}px ${HEAD}`; g.fillText(v, x, yy); g.fillStyle = '#8E97B3'; g.font = `600 32px ${BODY}`; g.fillText(l, x, yy + 40); };
  y += post ? 150 : 190;
  stat(80, y, stats.km, 'km'); stat(400, y, stats.time, 'tiempo'); stat(740, y, stats.pace, 'ritmo medio');
  y += post ? 150 : 190;
  stat(80, y, stats.fastest || '--', 'km más rápido'); stat(400, y, `${stats.visited}/${stats.total}`, 'puntos descubiertos');

  // pie
  const fy = H - (post ? 120 : 190);
  g.fillStyle = '#E3B04B'; g.font = `800 ${post ? 50 : 60}px ${HEAD}`;
  const handle = brand.instagram ? (brand.instagram.startsWith('@') ? brand.instagram : '@' + brand.instagram) : brand.name;
  g.fillText(handle, 80, fy);
  g.fillStyle = '#8E97B3'; g.font = `600 32px ${BODY}`;
  g.fillText((brand.url || '').replace(/^https?:\/\//, '').replace(/\/$/, ''), 80, fy + 46);
  g.fillText((brand.hashtags || []).map(t => '#' + t).join('  '), 80, fy + 90);
  return new Promise((res, rej) => { try { c.toBlob(b => (b ? res(b) : rej(new Error('el navegador no pudo crear la imagen'))), 'image/png'); } catch (e) { rej(e); } });
}
