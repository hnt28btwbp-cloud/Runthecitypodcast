import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.39.7/+esm';
import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';
import { RouteProgress, haversine } from './geofence.js';
import { AudioEngine } from './audio.js';
import { detectTurns } from './nav.js';
import { splits, fastestKm, toGpx } from './stats.js';
import { makeCard, caption } from './share.js';
import * as cfg from './config.js';
import { ROUTE_ART } from './art.js';

const app = document.getElementById('app');
const configured = !SUPABASE_URL.startsWith('PEGA');
const sb = configured ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY) : null;
const state = { km: 5, pace: 6, routes: [], accessToday: false };
let ready = false, currentUser = null, afterLogin = null;
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const today = () => new Date().toLocaleDateString('sv-SE'); // AAAA-MM-DD, hora local
const fmtDay = (d) => new Date(d + 'T12:00').toLocaleDateString('es-ES', { day: 'numeric', month: 'short' });
let citiesCache = null;
let brandCache = null;
const getBrand = async () => (brandCache ||= await (await fetch('data/brand.json')).json());
const getCities = async () => (citiesCache ||= await (await fetch('data/cities.json')).json());
const REAL_KM = { 5: 6.6, 10: 10 }; // el circuito de "5 km" mide 6,6 km reales
const estMinutes = () => Math.round(REAL_KM[state.km] * state.pace);
const mmss = (s) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(Math.round(s % 60)).padStart(2, '0')}`;
const paceStr = (sPerKm) => (isFinite(sPerKm) && sPerKm > 0 ? `${Math.floor(sPerKm / 60)}'${String(Math.round(sPerKm % 60)).padStart(2, '0')}"` : "--'--\"");

function loginView(msg = '') {
  ready = true;
  app.innerHTML = `
    <button class="mini ghost back" id="lb">‹ Volver</button>
    <h1>Entra en Run the City</h1><p class="sub">Con tu cuenta reservas días y guardas tus carreras.</p>
    ${configured ? '' : '<div class="card msg">Falta configurar config.js con tu Supabase.</div>'}
    <input id="email" type="email" placeholder="Email" autocomplete="email">
    <input id="pass" type="password" placeholder="Contraseña (mín. 6)" autocomplete="current-password">
    <p class="msg" id="msg">${msg}</p>
    <button id="in">Entrar</button><button class="ghost" id="up">Crear cuenta</button>`;
  const creds = () => ({ email: email.value.trim(), password: pass.value });
  const show = (t) => (document.getElementById('msg').textContent = t);
  document.getElementById('lb').onclick = landingView;
  document.getElementById('in').onclick = async () => {
    if (!sb) return show('Configura Supabase primero.');
    const { error } = await sb.auth.signInWithPassword(creds());
    if (error) show('No se pudo entrar: ' + error.message);
  };
  document.getElementById('up').onclick = async () => {
    if (!sb) return show('Configura Supabase primero.');
    const { error } = await sb.auth.signUp(creds());
    show(error ? 'Error: ' + error.message : 'Cuenta creada. Revisa tu email si pide confirmación.');
  };
}

async function loadRoutes() {
  const { data } = await sb.from('routes').select('id,name').eq('slug', state.city?.routeSlug || 'sin-ruta');
  state.routes = data || [];
}

function setupView() {
  ready = true;
  const c = state.city;
  loadRoutes().catch(() => {});
  const lo = Math.round(c.distanceKm * 6), hi = Math.round(c.distanceKm * 10); // de 6' a 10' por km
  app.innerHTML = `
    <h1>${c.name}</h1><p class="sub">Circuito cerrado con guía turístico en tus auriculares.</p>
    <div class="card"><div class="note">Tiempo estimado a tu ritmo (${String(c.distanceKm).replace('.', ',')} km)</div><div class="big">${lo}–${hi} min</div>
      <div class="note">${c.provisional ? 'Ruta provisional en pruebas: no la uses para navegar' : 'Circuito cerrado en ' + c.name}</div></div>
    <button id="go" ${state.accessToday ? '' : 'disabled'}>Iniciar run</button>
    <button class="ghost" id="demo">Probar audio</button><p class="note" id="dm"></p>
    <button class="ghost" id="out">‹ Volver a ${c.name}</button>
    <p class="note">Respeta las normas de circulación y presta atención al entorno.${c.warning ? ' ' + c.warning : ''}</p>`;
  document.getElementById('go').onclick = runView;
  document.getElementById('demo').onclick = () => { document.getElementById('dm').textContent = new AudioEngine().demo(); };
  document.getElementById('out').onclick = () => cityView(c.slug);
}

function loadLeaflet() {
  if (window.L) return Promise.resolve();
  return new Promise((ok, fail) => {
    const css = document.createElement('link');
    css.rel = 'stylesheet'; css.href = 'https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.css';
    document.head.appendChild(css);
    const s = document.createElement('script');
    s.src = 'https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.js';
    s.onload = ok; s.onerror = () => fail(new Error('No se pudo cargar el mapa (Leaflet)'));
    document.head.appendChild(s);
  });
}

async function shrink(file, max = 1600) { // reduce la foto para que ocupe poco al guardarla
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((ok, err) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => err(new Error('imagen')); i.src = url; });
    const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas'); c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return (await new Promise(res => c.toBlob(res, 'image/jpeg', 0.82))) || file;
  } finally { URL.revokeObjectURL(url); }
}

async function runView() {
  const audio = new AudioEngine();
  // Dentro del toque en «Iniciar run»: desbloquea el audio y dice ya la primera frase.
  // En iPhone, si la primera voz se pide después de esperar la red, el navegador la bloquea y no suena nada.
  audio.unlock('audio/musica.mp3', 'Empezamos. Respeta las normas de circulación y presta atención al entorno.' + (state.city.warning ? ' ' + state.city.warning : ''));
  await loadLeaflet();
  const data = await (await fetch(state.city.routeFile)).json();
  const track = data.track.map(([lat, lng]) => ({ lat, lng }));
  const pois = data.pois.map(p => ({ id: p.id, name: p.name, script: p.script, location: { lat: p.lat, lng: p.lng }, radiusM: p.radiusM }));
  const provisional = !!data.provisional; // ruta esquemática: sin avisos de giro ni de desvío
  const progress = new RouteProgress(pois, provisional ? [] : track);
  const turns = provisional ? [] : detectTurns(track);
  let ti = 0, halfSaid = false, twoKmSaid = false, finSaid = false;
  app.innerHTML = `${provisional ? '<p class="note warn">Ruta provisional: sin avisos de giro ni de desvío.</p>' : ''}
    <div id="map"></div>
    <div class="stats"><div><b id="t">00:00</b><small>Tiempo</small></div>
      <div><b id="d">0,00</b><small>km</small></div><div><b id="p">--'--"</b><small>Ritmo</small></div></div>
    <div class="card"><small class="note">Próximo punto</small><div id="next"></div>
      <div class="alert" id="alert"></div><div class="note" id="left"></div><div class="note warn" id="wl"></div></div>
    <button id="au" style="display:none">Activar audio</button>
    <div class="card" id="pz" style="display:none"><b>En pausa</b><p class="note">Todo está en pausa mientras haces la foto.</p><button id="go2">Continuar</button></div>
    <div class="row"><button class="ghost" id="pp">Podcast ❚❚</button><button class="ghost" id="mp">Podcast: ON</button><button class="ghost" id="mg">Guía: ON</button></div>
    <div class="row"><button class="ghost" id="mm">Música: ON</button><button class="ghost" id="cam">📷 Foto</button></div>
    <input type="file" id="shot" accept="image/*" capture="environment" style="display:none">
    <button class="ghost" id="stop">TERMINAR</button>`;
  const $ = (id) => document.getElementById(id);
  const map = L.map('map', { zoomControl: false });
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    { maxZoom: 19, className: 'dark-tiles', attribution: '© OpenStreetMap' }).addTo(map);
  const line = L.polyline(data.track, { color: '#E3B04B', weight: 5 }).addTo(map);
  pois.forEach(p => L.circleMarker([p.location.lat, p.location.lng], { radius: 7, color: '#fff', fillColor: '#E3B04B', fillOpacity: 1 }).bindTooltip(p.name).addTo(map));
  map.fitBounds(line.getBounds(), { padding: [20, 20] });
  const me = L.circleMarker([0, 0], { radius: 9, color: '#fff', fillColor: '#4C7BE0', fillOpacity: 1 });

  const startedAt = Date.now();
  let dist = 0, last = null, followed = false, wake = null, lastFix = null;
  let paused = false, pauseStart = 0, pausedMs = 0;
  const elapsedMs = () => Date.now() - startedAt - pausedMs - (paused ? Date.now() - pauseStart : 0); // el tiempo en pausa no cuenta
  const rec = [], visited = new Set(), photos = []; // recorrido grabado, puntos visitados y fotos
  const interludes = data.interludes || [], sched = [];
  const schedule = (anchor) => { // programa los audios de relleno del tramo que empieza en este punto
    sched.length = 0;
    interludes.filter(i => i.after === anchor).sort((x, y) => x.atM - y.atM).forEach(i => sched.push({ ...i, at: dist + i.atM }));
  };
  const nextName = () => progress.pois[progress.nextIndex]?.name || 'No quedan más puntos con audio';
  $('next').textContent = nextName();
  const ticker = setInterval(() => { $('t').textContent = mmss(elapsedMs() / 1000); }, 1000);

  const getWake = async () => { try { wake = await navigator.wakeLock.request('screen'); } catch { $('wl').textContent = 'No se pudo mantener la pantalla encendida: no la bloquees.'; } };
  if ('wakeLock' in navigator) getWake(); else $('wl').textContent = 'Tu navegador no mantiene la pantalla encendida: no la bloquees.';
  const onVis = () => { if (document.visibilityState === 'visible') { audio.ctx?.resume?.(); if ('wakeLock' in navigator) getWake(); } };
  document.addEventListener('visibilitychange', onVis);

  audio.onMissing = () => { $('alert').textContent += ' · Audio de este punto en preparación'; };
  audio.onError = (er) => { $('alert').textContent = `Audio bloqueado por el navegador (${er}). Toca «Activar audio».`; $('au').style.display = 'block'; };
  if (audio.lastError) audio.onError(audio.lastError);
  $('au').onclick = () => { audio.lastError = null; audio.unlock('audio/musica.mp3', 'Audio activado.'); $('au').style.display = 'none'; };
  const handle = (e) => {
    const al = $('alert');
    if (e.type === 'poi_approach') { al.textContent = `Llegando a ${e.poi.name} (${e.distM} m)`; audio.say(`Llegando a ${e.poi.name}`); }
    if (e.type === 'poi_enter') { schedule(e.poi.id); visited.add(e.poi.id); al.textContent = `Estás en ${e.poi.name}`; $('next').textContent = nextName(); audio.play(e.poi.id, e.poi.script); }
    if (e.type === 'off_route') { al.textContent = `Te has desviado de la ruta (${e.distM} m)`; audio.say('Te has desviado de la ruta'); }
    if (e.type === 'back_on_route') { al.textContent = 'De vuelta en la ruta'; audio.say('De vuelta en la ruta'); }
  };
  $('pp').onclick = () => { $('pp').textContent = audio.togglePause() ? 'Podcast ▶' : 'Podcast ❚❚'; };
  $('mp').onclick = () => { const m = !audio.mutedPodcast; audio.setMutedPodcast(m); $('mp').textContent = 'Podcast: ' + (m ? 'OFF' : 'ON'); };
  $('mm').onclick = () => { const m = !audio.mutedMusic; audio.setMutedMusic(m); $('mm').textContent = 'Música: ' + (m ? 'OFF' : 'ON'); };
  $('mg').onclick = () => { const m = !audio.mutedGuide; audio.setMutedGuide(m); $('mg').textContent = 'Guía: ' + (m ? 'OFF' : 'ON'); };

  // Cámara: pausa el tiempo, la distancia y el audio; al terminar la foto (o tocar «Continuar») todo sigue
  const pauseRun = () => { if (paused) return; paused = true; pauseStart = Date.now(); audio.pauseAll(); $('pz').style.display = 'block'; };
  const resumeRun = () => {
    if (!paused) return;
    pausedMs += Date.now() - pauseStart; paused = false; last = null; // el siguiente punto GPS empieza de cero, sin contar lo andado en la pausa
    audio.resumeAll(); $('pz').style.display = 'none'; if ('wakeLock' in navigator) getWake();
  };
  $('cam').onclick = () => { pauseRun(); $('shot').click(); };
  $('go2').onclick = resumeRun;
  $('shot').onchange = async () => {
    const f = $('shot').files[0]; $('shot').value = '';
    if (f) {
      try { photos.push({ blob: await shrink(f), lat: lastFix?.lat, lng: lastFix?.lng, t: Date.now() }); $('alert').textContent = `Foto ${photos.length} guardada en tu ruta`; }
      catch { $('alert').textContent = 'No se pudo procesar la foto'; }
    }
    resumeRun();
  };

  if (data.intro) audio.play(data.intro.id, data.intro.script);
  schedule('start');
  const watchId = navigator.geolocation.watchPosition((pos) => {
    if (paused) return;
    const { latitude: lat, longitude: lng, accuracy } = pos.coords, p = { lat, lng };
    lastFix = p; const t = pos.timestamp - pausedMs;
    me.setLatLng([lat, lng]).addTo(map);
    if (!followed) { map.setView([lat, lng], 16); followed = true; } else map.panTo([lat, lng]);
    if (accuracy <= 30) {
      if (!last) { last = p; rec.push({ lat, lng, t }); }
      else { const d = haversine(last, p); if (d >= 3) { if (d < 100) { dist += d; rec.push({ lat, lng, t }); } last = p; } }
    }
    progress.update(p, accuracy).forEach(handle);
    if (sched.length && dist >= sched[0].at && !audio.isBusy()) { const it = sched.shift(); audio.play(it.id, it.script); }
    const tn = turns[ti];
    if (tn && haversine(p, tn.pt) <= 70) { audio.say(tn.dir === 'vuelta' ? 'En unos 50 metros, da media vuelta' : `En unos 50 metros, gira a la ${tn.dir}`); ti++; }
    if (!halfSaid && dist >= data.distanceM / 2) { halfSaid = true; audio.say('Has completado la mitad del recorrido'); }
    if (!twoKmSaid && data.distanceM - dist <= 2000 && dist > 1000) { twoKmSaid = true; audio.say('Quedan 2 kilómetros para terminar'); }
    if (!finSaid && dist >= data.distanceM * 0.9 && haversine(p, track[track.length - 1]) <= 40) { finSaid = true; if (data.outro) audio.play(data.outro.id, data.outro.script); else audio.say('Has completado el recorrido. ¡Buen trabajo!'); }
    $('d').textContent = (dist / 1000).toFixed(2).replace('.', ',');
    $('p').textContent = paceStr(dist > 50 ? elapsedMs() / 1000 / (dist / 1000) : NaN);
    $('left').textContent = `Quedan ≈ ${Math.max(0, (data.distanceM - dist) / 1000).toFixed(1).replace('.', ',')} km (aprox.)`;
  }, (err) => { $('alert').textContent = 'GPS: ' + err.message; },
  { enableHighAccuracy: true, maximumAge: 1000, timeout: 15000 });

  $('stop').onclick = async () => {
    navigator.geolocation.clearWatch(watchId); clearInterval(ticker); audio.stop();
    document.removeEventListener('visibilitychange', onVis); wake?.release?.();
    const secs = Math.round(elapsedMs() / 1000);
    const sp = splits(rec), fk = fastestKm(rec), completed = dist >= data.distanceM * 0.9;
    const base = { finished_at: new Date().toISOString(), completed, distance_m: Math.round(dist), duration_s: secs };
    const runId = crypto.randomUUID();
    let saved = 'No guardado (¿ejecutaste las migraciones 003 a 007 de Supabase?)', savedId = null;
    try {
      const { data: u } = await sb.auth.getUser();
      if (!state.routes[0]) await loadRoutes();
      const routeId = state.routes[0]?.id;
      if (routeId) {
        const full = { id: runId, ...base, user_id: u.user.id, route_id: routeId, pois_visited: visited.size, fastest_km_s: fk ? Math.round(fk) : null,
          track_json: rec.map(p => [+p.lat.toFixed(5), +p.lng.toFixed(5), p.t]) };
        let { error } = await sb.from('runs').insert(full);
        if (error && /column/i.test(error.message)) ({ error } = await sb.from('runs').insert({ id: runId, ...base, user_id: u.user.id, route_id: routeId }));
        if (error) saved = 'No guardado: ' + error.message;
        else {
          savedId = runId; saved = 'Carrera guardada en tu pasaporte';
          if (photos.length) {
            const meta = [];
            for (let i = 0; i < photos.length; i++) {
              const path = `${u.user.id}/${runId}/${i + 1}.jpg`;
              const { error: pe } = await sb.storage.from('run-photos').upload(path, photos[i].blob, { contentType: 'image/jpeg' });
              if (!pe) meta.push({ path, lat: photos[i].lat, lng: photos[i].lng, t: photos[i].t });
            }
            if (meta.length) await sb.from('runs').update({ photos: meta }).eq('id', runId);
            saved += meta.length === photos.length ? ` con ${meta.length} foto${meta.length > 1 ? 's' : ''}` : '; algunas fotos no se pudieron guardar (¿ejecutaste 007?)';
          }
        }
      }
    } catch (e) { saved = 'No guardado: ' + e.message; }
    summaryView({ city: state.city, data, pois, rec, visited, secs, dist, sp, fk, completed, saved, runId: savedId, comment: '', date: today(),
      photos: photos.map(p => ({ url: URL.createObjectURL(p.blob), lat: p.lat, lng: p.lng })) });
  };
}

async function summaryView(s) {
  ready = true;
  await loadLeaflet();
  const c = s.city, date = s.date || today(), brand = await getBrand();
  const km = (m) => (m / 1000).toFixed(2).replace('.', ',');
  const avg = s.dist > 50 ? s.secs / (s.dist / 1000) : NaN;
  app.innerHTML = `<div class="top"><span class="logo">${esc(brand.name)}</span></div><h1>${s.hist ? 'Tu carrera' : 'Run terminado'}</h1><p class="sub">${esc(c.name)}, ${fmtDay(date)}</p>
    <div id="map"></div>
    <div class="stats"><div><b>${km(s.dist)}</b><small>km</small></div><div><b>${mmss(s.secs)}</b><small>Tiempo</small></div><div><b>${paceStr(avg)}</b><small>Ritmo medio</small></div></div>
    <div class="stats"><div><b>${s.fk ? paceStr(s.fk) : '--'}</b><small>Km más rápido</small></div>
      <div><b>${s.visited.size}/${s.pois.length}</b><small>Puntos</small></div><div><b id="pos">--</b><small>Posición</small></div></div>
    <h2>Puntos del recorrido</h2>
    <ul class="pois">${s.pois.map(p => `<li>${s.visited.has(p.id) ? '✓' : '–'} ${esc(p.name)}</li>`).join('')}</ul>
    ${s.photos.length ? `<h2>Tus fotos</h2><div class="shots">${s.photos.map(p => `<img src="${esc(p.url)}" alt="Foto de la ruta">`).join('')}</div>` : ''}
    <h2>Tus notas</h2>
    <textarea id="note" rows="3" maxlength="500" placeholder="¿Qué tal fue? Escribe un comentario sobre tu ruta" ${s.runId ? '' : 'disabled'}>${esc(s.comment || '')}</textarea>
    <button class="ghost" id="sn" ${s.runId ? '' : 'disabled'}>Guardar nota</button><p class="note" id="nm"></p>
    ${s.sp.length ? `<h2>Parciales</h2><table class="rank">${s.sp.map(x => `<tr><td>${x.m === 1000 ? x.km : km(x.m) + ' km'}</td><td>${paceStr(x.s / (x.m / 1000))}</td><td>${mmss(x.s)}</td></tr>`).join('')}</table>` : ''}
    <h2>Ranking</h2><div class="card" id="rank">Cargando…</div>
    <h2>Compártelo</h2>
    <button id="ig">Compartir en Instagram (historia)</button>
    <button class="ghost" id="ig2">Imagen para publicación (4:5)</button>
    <button class="ghost" id="cp">Copiar texto para el pie de foto</button>
    <p class="note" id="sm"></p>
    <h2>Tu actividad</h2>
    <button id="dl" ${s.rec.length < 2 ? 'disabled' : ''}>Descargar GPX para Strava</button>
    <button class="ghost" id="sh" style="display:none">Compartir archivo</button>
    <p class="note">${esc(s.saved)}${s.saved ? '. ' : ''}Strava admite archivos GPX de hasta 25 MB: súbelo en strava.com/upload/select desde el navegador.</p>
    <p class="note" style="text-align:center">${esc(brand.name)}: ${esc(brand.tagline)}</p>
    <button class="ghost" id="back">${s.hist ? '‹ Mi pasaporte' : 'Volver'}</button>`;
  try {
    const map = L.map('map');
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, className: 'dark-tiles', attribution: '© OpenStreetMap' }).addTo(map);
    const ref = L.polyline(s.data.track, { color: '#4C7BE0', weight: 3, opacity: .6 }).addTo(map);
    const mine = s.rec.length > 1 ? L.polyline(s.rec.map(p => [p.lat, p.lng]), { color: '#E3B04B', weight: 5 }).addTo(map) : null;
    s.pois.forEach(p => L.circleMarker([p.location.lat, p.location.lng], { radius: 7, color: '#fff', fillColor: s.visited.has(p.id) ? '#E3B04B' : '#555', fillOpacity: 1 }).bindTooltip(p.name).addTo(map));
    s.photos.filter(p => p.lat != null).forEach(p => L.marker([p.lat, p.lng], { icon: L.divIcon({ className: '', html: '<div class="cam">📷</div>', iconSize: [24, 24] }) }).addTo(map));
    map.fitBounds((mine || ref).getBounds(), { padding: [20, 20] });
  } catch { $('map').style.display = 'none'; }
  const name = `${brand.name} · ${c.name}`, fname = `run-the-city-${c.slug}-${date}.gpx`;
  const blob = new Blob([toGpx(s.rec, name, { creator: brand.name, desc: `Corrido con ${brand.name}: ${brand.tagline}. ${brand.url}` })], { type: 'application/gpx+xml' });
  $('dl').onclick = () => { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = fname; document.body.appendChild(a); a.click(); a.remove(); };
  const file = new File([blob], fname, { type: 'application/gpx+xml' });
  if (s.rec.length > 1 && navigator.canShare?.({ files: [file] })) { $('sh').style.display = 'block'; $('sh').onclick = () => navigator.share({ files: [file], title: name }).catch(() => {}); }
  $('back').onclick = () => (s.hist ? pasaporteView() : cityView(c.slug));
  $('sn').onclick = async () => {
    const { error } = await sb.from('runs').update({ comment: $('note').value.trim().slice(0, 500) }).eq('id', s.runId);
    $('nm').textContent = error ? 'No se pudo guardar la nota: ' + error.message : 'Nota guardada';
  };
  const stats = { km: km(s.dist), time: mmss(s.secs), pace: paceStr(avg), fastest: s.fk ? paceStr(s.fk) : '', visited: s.visited.size, total: s.pois.length };
  const cap = caption({ brand, city: c.name, km: stats.km, time: stats.time, pace: stats.pace, fastest: stats.fastest, visited: stats.visited, total: stats.total });
  const withTimeout = (p, ms, v) => Promise.race([p, new Promise(r => setTimeout(() => r(v), ms))]);
  const copyCap = () => withTimeout((async () => { try { await navigator.clipboard.writeText(cap); return true; } catch { return false; } })(), 1200, false);
  $('cp').onclick = async () => { $('sm').textContent = (await copyCap()) ? 'Texto copiado: pégalo en el pie de foto.' : 'No se pudo copiar automáticamente:\n' + cap; };
  const shareImg = async (format) => {
    $('sm').textContent = 'Creando la imagen…';
    try {
      const img = await withTimeout(makeCard({ brand, cityName: c.name, dateText: fmtDay(date), rec: s.rec, routeTrack: s.data.track, stats, format,
        pois: s.pois.map(p => ({ lat: p.location.lat, lng: p.location.lng, visited: s.visited.has(p.id) })) }), 12000, null);
      if (!img) throw new Error('tardó demasiado; vuelve a intentarlo');
      const f = new File([img], `run-the-city-${date}.png`, { type: 'image/png' });
      const copied = await copyCap(); // el texto del pie de foto se copia aparte, sin bloquear la imagen
      if (navigator.canShare?.({ files: [f] })) {
        $('sm').textContent = copied ? 'Elige Instagram. El texto ya está copiado: pégalo en el pie de foto.' : 'Elige Instagram.';
        await navigator.share({ files: [f] }).catch(() => {});
      } else {
        const a = document.createElement('a'); a.href = URL.createObjectURL(img); a.download = f.name; document.body.appendChild(a); a.click(); a.remove();
        $('sm').textContent = 'Imagen descargada: súbela a Instagram desde tu galería.';
      }
    } catch (e) { $('sm').textContent = 'No se pudo crear la imagen: ' + e.message; }
  };
  $('ig').onclick = () => shareImg('story');
  $('ig2').onclick = () => shareImg('post');
  let alias = '';
  try { const { data: pr } = await sb.from('profiles').select('display_name').eq('id', currentUser).maybeSingle(); alias = pr?.display_name || ''; } catch { /* sin perfil todavía */ }
  const renderRank = async () => {
    const { data: rows, error } = await sb.rpc('leaderboard', { p_slug: c.routeSlug });
    if (error) { $('rank').textContent = 'Ranking no disponible (¿ejecutaste 006_resumen_y_ranking.sql?)'; return; }
    const me = rows.find(r => r.is_me);
    const row = (r) => `<tr class="${r.is_me ? 'me' : ''}"><td>${r.pos}</td><td>${esc(r.alias)}</td><td>${mmss(r.duration_s)}</td></tr>`;
    $('rank').innerHTML = (rows.length ? `<table class="rank">${rows.slice(0, 10).map(row).join('')}${me && me.pos > 10 ? '<tr><td colspan="3">…</td></tr>' + row(me) : ''}</table>` : '<p class="note">Todavía no hay tiempos: puedes ser la primera persona.</p>') +
      `<input id="alias" maxlength="24" placeholder="Tu alias en el ranking" value="${esc(alias)}"><button class="ghost" id="sa">Guardar alias</button>` +
      (s.completed ? '' : '<p class="note">Para entrar en el ranking hay que completar el circuito (al menos el 90 % del recorrido).</p>');
    if (me) $('pos').textContent = '#' + me.pos;
    $('sa').onclick = async () => {
      const v = $('alias').value.trim().slice(0, 24); if (!v) return;
      const { error: e2 } = await sb.from('profiles').upsert({ id: currentUser, display_name: v });
      if (!e2) { alias = v; renderRank(); }
    };
  };
  renderRank();
}

// ---------- Mi pasaporte: historial, logros y sellos de ciudades ----------
const BADGES = [
  { id: 'primera', icon: '👟', name: 'Primer paso', need: 'Guarda tu primera carrera', ok: (r) => r.length >= 1 },
  { id: 'circuito', icon: '🏁', name: 'Circuito completo', need: 'Completa un circuito entero', ok: (r) => r.some(x => x.completed) },
  { id: 'constancia', icon: '🔁', name: 'Constancia', need: 'Haz 3 carreras', ok: (r) => r.length >= 3 },
  { id: 'km10', icon: '📏', name: '10 km descubriendo', need: 'Acumula 10 km', ok: (r) => r.reduce((t, x) => t + (x.distance_m || 0), 0) >= 10000 },
  { id: 'ciudades', icon: '🗺️', name: 'Viajero', need: 'Corre en 2 ciudades', ok: (r) => new Set(r.map(x => x.routes?.slug)).size >= 2 },
  { id: 'descubridor', icon: '🔎', name: 'Descubridor', need: 'Visita 3 puntos en una carrera', ok: (r) => r.some(x => (x.pois_visited || 0) >= 3) },
  { id: 'fotografo', icon: '📷', name: 'Fotógrafo', need: 'Haz una foto en una ruta', ok: (r) => r.some(x => (x.photos || []).length > 0) },
  { id: 'record', icon: '🏅', name: 'Récord personal', need: 'Mejora tu tiempo en una ruta', ok: (r) => r.some(x => x._pb && x._repeat) },
];

async function pasaporteView() {
  ready = true;
  if (!currentUser) return loginView();
  app.innerHTML = `${topBar()}<button class="mini ghost back" id="b">‹ Inicio</button>
    <h1>Mi pasaporte</h1><p class="sub">Tus carreras, tus logros y los sellos de las ciudades que has recorrido.</p><div id="pb" class="card">Cargando…</div>`;
  bindAuth(); $('b').onclick = landingView;
  const { data: runs, error } = await sb.from('runs').select('id,finished_at,completed,distance_m,duration_s,pois_visited,photos,comment,routes(slug,name)')
    .not('finished_at', 'is', null).order('finished_at', { ascending: false }).limit(100);
  if (error) { $('pb').textContent = 'No se pudo cargar tu historial: ' + error.message; return; }
  const cities = (await getCities()).live, nameOf = (slug) => cities.find(x => x.routeSlug === slug)?.name || slug;
  const best = {}; // mejor tiempo por ruta y número de veces que se ha hecho
  runs.filter(r => r.completed).forEach(r => { const k = r.routes?.slug; best[k] = best[k] ? { s: Math.min(best[k].s, r.duration_s), n: best[k].n + 1 } : { s: r.duration_s, n: 1 }; });
  runs.forEach(r => { const b = best[r.routes?.slug]; r._pb = !!b && r.completed && r.duration_s === b.s; r._repeat = !!b && b.n > 1; });
  const km = runs.reduce((t, r) => t + (r.distance_m || 0), 0) / 1000;
  const stamps = [...new Set(runs.filter(r => r.completed).map(r => r.routes?.slug))].map(nameOf);
  const nPhotos = runs.reduce((t, r) => t + (r.photos || []).length, 0);
  const box = $('pb'); box.className = ''; // quita el estilo de tarjeta de «Cargando…»
  box.innerHTML = `<div class="stats"><div><b>${runs.length}</b><small>carreras</small></div><div><b>${km.toFixed(1).replace('.', ',')}</b><small>km</small></div><div><b>${nPhotos}</b><small>fotos</small></div></div>
    <h2>Sellos de ciudades</h2>
    <div class="chips">${stamps.length ? stamps.map(n => `<span style="border-style:solid;border-color:#E3B04B;color:#E3B04B">✓ ${esc(n)}</span>`).join('') : '<span>Completa un circuito para conseguir tu primer sello</span>'}</div>
    <h2>Logros</h2>
    <div class="badges">${BADGES.map(b => { const on = b.ok(runs); return `<div class="badge ${on ? 'on' : ''}"><span>${b.icon}</span><b>${b.name}</b><small>${on ? 'Conseguido' : b.need}</small></div>`; }).join('')}</div>
    <h2>Mis carreras</h2>
    ${runs.length ? runs.map(r => `<article class="city" data-run="${r.id}"><h3>${esc(nameOf(r.routes?.slug))}</h3>
      <p class="sub">${fmtDay((r.finished_at || '').slice(0, 10))}${r.completed ? ' · Completada' : ''}${r._pb && r._repeat ? ' · 🏅 Récord personal' : ''}</p>
      <div class="facts"><span><b>${((r.distance_m || 0) / 1000).toFixed(2).replace('.', ',')}</b>km</span><span><b>${mmss(r.duration_s || 0)}</b>tiempo</span><span><b>${paceStr(r.distance_m > 50 ? r.duration_s / (r.distance_m / 1000) : NaN)}</b>ritmo</span></div>
      <p class="note">${(r.photos || []).length ? `📷 ${(r.photos || []).length} ` : ''}${r.comment ? '💬 ' + esc(r.comment.slice(0, 60)) : ''}</p>
      <button class="ghost" data-run="${r.id}">Ver detalle</button></article>`).join('') : '<p class="note">Todavía no tienes carreras guardadas. ¡Sal a correr!</p>'}`;
  app.querySelectorAll('button[data-run]').forEach(b => b.onclick = () => runDetail(b.dataset.run));
}

async function runDetail(id) {
  ready = true; app.innerHTML = '<p class="note">Cargando tu carrera…</p>';
  const back = (m) => { app.innerHTML = `<p class="msg">${esc(m)}</p><button id="b">‹ Mi pasaporte</button>`; $('b').onclick = pasaporteView; };
  const { data: r, error } = await sb.from('runs').select('*, routes(slug,name)').eq('id', id).maybeSingle();
  if (error || !r) return back('No se pudo cargar la carrera.');
  const city = (await getCities()).live.find(x => x.routeSlug === r.routes?.slug);
  if (!city) return back('Esta ruta ya no está disponible.');
  const data = await (await fetch(city.routeFile)).json();
  const rec = (r.track_json || []).map(([lat, lng, t]) => ({ lat, lng, t }));
  const pois = data.pois.map(p => ({ id: p.id, name: p.name, location: { lat: p.lat, lng: p.lng }, radiusM: p.radiusM }));
  const visited = new Set(pois.filter(p => rec.some(q => haversine(q, p.location) <= p.radiusM + 20)).map(p => p.id));
  const photos = (await Promise.all((r.photos || []).map(async ph => {
    const { data: sg } = await sb.storage.from('run-photos').createSignedUrl(ph.path, 3600);
    return { url: sg?.signedUrl, lat: ph.lat, lng: ph.lng };
  }))).filter(p => p.url);
  summaryView({ city, data, pois, rec, visited, secs: r.duration_s || 0, dist: r.distance_m || 0, sp: splits(rec), fk: fastestKm(rec), completed: r.completed,
    saved: '', runId: r.id, comment: r.comment || '', date: (r.finished_at || '').slice(0, 10) || today(), hist: true, photos });
}

function topBar() {
  return `<div class="top"><span class="logo">Run the City Podcast</span><span class="nav">${currentUser ? '<button class="mini ghost" id="pasaporte">Mi pasaporte</button>' : ''}<button class="mini ghost" id="auth">${currentUser ? 'Salir' : 'Entrar'}</button></span></div>`;
}
function bindAuth() {
  $('auth').onclick = () => (currentUser ? sb.auth.signOut() : loginView());
  if ($('pasaporte')) $('pasaporte').onclick = pasaporteView;
}

async function landingView() {
  ready = true;
  const c = await getCities();
  app.innerHTML = `${topBar()}
    <section class="hero">
      <h1>Corre.<br>Escucha.<br>Descubre.</h1>
      <p class="lead">Un guía turístico en tus auriculares y una voz que te dice por dónde ir. Cada entrenamiento, un viaje.</p>
      <button id="cta">Ver ciudades</button>
      ${ROUTE_ART}<p class="note" style="text-align:center">La ruta real de Utrera: 6,6 km</p></section>
    <h2>Qué es Run the City</h2>
    <p>Eliges una ciudad y un circuito cerrado, te pones los auriculares y corres. Un guía te cuenta la historia de cada lugar al llegar a él, y una voz de navegación te indica el camino para que no tengas que parar a mirar el mapa.</p>
    <h2>Para quién es</h2>
    <ul class="who"><li>Corredores curiosos que se aburren de repetir las mismas calles.</li>
      <li>Viajeros que quieren conocer una ciudad a su ritmo, antes del desayuno o al atardecer.</li>
      <li>Vecinos que quieren redescubrir su propia ciudad.</li></ul>
    <h2 id="cities">Ya puedes correr aquí</h2>
    ${c.live.map(x => `<article class="city"><h3>${x.name}<span class="tag">${x.tag || 'Beta'}</span></h3>
      <p class="sub">${x.tagline}</p>
      <div class="facts"><span><b>${String(x.distanceKm).replace('.', ',')}</b>km</span><span><b>${Math.round(x.distanceKm * 6)}–${Math.round(x.distanceKm * 10)}</b>min a tu ritmo</span><span><b>${x.pois.length}</b>puntos</span></div>
      <button data-city="${x.slug}">Ver ${x.name}</button></article>`).join('')}
    <h2>Próximamente</h2>
    <div class="chips">${c.soon.map(n => `<span>${n}</span>`).join('')}</div>
    <p class="world">Recorreremos el mundo escuchando su historia.</p>
    <h2>¿Dónde quieres correr?</h2>
    <p>Dinos qué ciudad quieres ver aquí y la tendremos en cuenta.</p>
    <input id="sc" placeholder="Ciudad o lugar"><input id="se" type="email" placeholder="Tu email (opcional, para avisarte)">
    <button id="ss">Enviar sugerencia</button><p class="msg" id="sm"></p>
    <p class="note">Corre con atención: respeta las normas de circulación y presta atención al entorno.</p>`;
  bindAuth();
  $('cta').onclick = () => $('cities').scrollIntoView({ behavior: 'smooth' });
  app.querySelectorAll('[data-city]').forEach(b => b.onclick = () => cityView(b.dataset.city));
  $('ss').onclick = async () => {
    const city = $('sc').value.trim(), email = $('se').value.trim() || null;
    if (!city) return ($('sm').textContent = 'Escribe la ciudad que te gustaría.');
    let ok = false;
    if (sb) { const { error } = await sb.from('suggestions').insert({ city, email }); ok = !error; }
    if (cfg.FORMSPREE_URL) {
      try {
        const r = await fetch(cfg.FORMSPREE_URL, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ ciudad: city, email: email || '(sin email)' }) });
        ok = ok || r.ok;
      } catch { /* sin conexión */ }
    }
    $('sm').style.color = ok ? '#8fd694' : '';
    $('sm').textContent = ok ? '¡Gracias! Hemos recibido tu sugerencia.' : 'No se pudo enviar. Inténtalo de nuevo más tarde.';
    if (ok) { $('sc').value = ''; $('se').value = ''; }
  };
}

async function cityView(slug) {
  ready = true;
  const c = (await getCities()).live.find(x => x.slug === slug);
  state.city = c;
  app.innerHTML = `<button class="mini ghost back" id="b">‹ Ciudades</button>
    <h1>${c.name}</h1><p class="sub">${c.region}</p>
    <div class="facts"><span><b>${String(c.distanceKm).replace('.', ',')}</b>km</span><span><b>${Math.round(c.distanceKm * 6)}–${Math.round(c.distanceKm * 10)}</b>min a tu ritmo</span><span><b>${c.pois.length}</b>puntos</span></div>
    <p>${c.summary}</p>
    <div class="card"><span class="note">${c.status}</span></div>
    <h2>Qué vas a recorrer</h2><ul class="pois">${c.pois.map(p => `<li>${p}</li>`).join('')}</ul>
    <h2>Tu acceso</h2><div id="acc" class="card">Cargando…</div>`;
  $('b').onclick = landingView;
  const box = $('acc');
  const price = c.price ? `${c.price} € por día.` : 'Gratis durante la beta; el pago llegará pronto.';
  if (!currentUser) {
    box.innerHTML = `<p>Elige un día para correr: tendrás acceso a ${c.name} las 24 horas de ese día.</p><p class="note">${price}</p><button id="login">Entrar para reservar</button>`;
    $('login').onclick = () => { afterLogin = () => cityView(slug); loginView('Entra o crea tu cuenta para reservar.'); };
    return;
  }
  const { data: city } = await sb.from('cities').select('id').eq('slug', slug).maybeSingle();
  if (!city) { box.textContent = 'Esta ciudad aún no está activada en la base de datos (ejecuta 004 y 005 en Supabase).'; return; }
  const { data: ents } = await sb.from('entitlements').select('access_date').eq('city_id', city.id).gte('access_date', today()).order('access_date');
  const dates = (ents || []).map(e => e.access_date);
  state.accessToday = dates.includes(today());
  box.innerHTML = `${state.accessToday ? '<p><b>Tienes acceso hoy.</b></p><button id="go">Iniciar run</button><hr style="border:0;border-top:1px solid #252d4a;margin:14px 0">' : ''}
    <p>Elige el día en que quieres correr:</p>
    <input type="date" id="day" min="${today()}" value="${today()}">
    <button id="book" class="${state.accessToday ? 'ghost' : ''}">Reservar este día</button>
    <p class="note">Acceso de 24 horas el día elegido. ${price}</p><p class="msg" id="bm"></p>
    ${dates.length ? `<p class="note">Días reservados: ${dates.map(fmtDay).join(', ')}</p>` : ''}`;
  if (state.accessToday) $('go').onclick = setupView;
  $('book').onclick = async () => {
    const day = $('day').value; if (!day) return;
    const { error } = await sb.from('entitlements').insert({ city_id: city.id, access_date: day });
    if (!error) return cityView(slug);
    $('bm').textContent = error.code === '23505' ? 'Ya tienes reservado ese día.' : 'No se pudo reservar: ' + error.message;
  };
}

if (!sb) landingView();
else {
  landingView(); // se ve al instante; si hay sesión, se actualiza al llegar el evento
  // Se aplaza con setTimeout y se ignoran eventos repetidos del mismo usuario (evita bloqueos y reinicios en plena carrera).
  const route = () => { if (afterLogin && currentUser) { const f = afterLogin; afterLogin = null; f(); } else landingView(); };
  sb.auth.onAuthStateChange((_e, session) => setTimeout(() => {
    const uid = session?.user?.id ?? null;
    if (ready && uid === currentUser) return;
    currentUser = uid; route();
  }, 0));
  setTimeout(async () => { // plan B si no llega ningún evento
    if (ready) return;
    const { data } = await sb.auth.getSession();
    currentUser = data.session?.user?.id ?? null; route();
  }, 3000);
}
