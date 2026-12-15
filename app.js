import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.39.7/+esm';
import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';
import { RouteProgress, haversine } from './geofence.js';

const app = document.getElementById('app');
const configured = !SUPABASE_URL.startsWith('PEGA');
const sb = configured ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY) : null;
const state = { km: 5, pace: 6, routes: [] };
let ready = false, currentUser = null;
const REAL_KM = { 5: 6.6, 10: 10 }; // el circuito de "5 km" mide 6,6 km reales
const estMinutes = () => Math.round(REAL_KM[state.km] * state.pace);
const mmss = (s) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(Math.round(s % 60)).padStart(2, '0')}`;
const paceStr = (sPerKm) => (isFinite(sPerKm) && sPerKm > 0 ? `${Math.floor(sPerKm / 60)}'${String(Math.round(sPerKm % 60)).padStart(2, '0')}"` : "--'--\"");

function loginView(msg = '') {
  ready = true;
  app.innerHTML = `
    <h1>RUN THE CITY</h1><p class="sub">Discover cities at your own pace.</p>
    ${configured ? '' : '<div class="card msg">Falta configurar config.js con tu Supabase.</div>'}
    <input id="email" type="email" placeholder="Email" autocomplete="email">
    <input id="pass" type="password" placeholder="Contraseña (mín. 6)" autocomplete="current-password">
    <p class="msg" id="msg">${msg}</p>
    <button id="in">Entrar</button><button class="ghost" id="up">Crear cuenta</button>`;
  const creds = () => ({ email: email.value.trim(), password: pass.value });
  const show = (t) => (document.getElementById('msg').textContent = t);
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
  const { data } = await sb.from('routes').select('id,name,distance_km').eq('distance_km', state.km);
  state.routes = data || [];
}

function homeView() {
  ready = true;
  loadRoutes().catch(() => {}); // en segundo plano: la pantalla no espera a la red
  const available = state.km === 5;
  app.innerHTML = `
    <h1>Utrera</h1><p class="sub">Circuito cerrado con guía turístico en tus auriculares.</p>
    <h2>DISTANCIA</h2>
    <div class="row"><button class="opt ${state.km===5?'on':''}" data-km="5">5 km</button>
      <button class="opt ${state.km===10?'on':''}" data-km="10">10 km</button></div>
    <h2>RITMO</h2>
    <div class="row"><button class="opt ${state.pace===6?'on':''}" data-p="6">6' / km</button>
      <button class="opt ${state.pace===10?'on':''}" data-p="10">10' / km</button></div>
    <div class="card"><div class="note">Tiempo estimado (${String(REAL_KM[state.km]).replace('.', ',')} km)</div><div class="big">${estMinutes()} min</div>
      <div class="note">${available ? 'Circuito cerrado · Utrera' : 'El circuito de 10 km está en preparación'}</div></div>
    <button id="go" ${available ? '' : 'disabled'}>INICIAR RUN</button>
    <button class="ghost" id="out">Salir</button>
    <p class="note">Respeta las normas de circulación y presta atención al entorno.</p>`;
  app.querySelectorAll('[data-km]').forEach(b => b.onclick = () => { state.km = +b.dataset.km; homeView(); });
  app.querySelectorAll('[data-p]').forEach(b => b.onclick = () => { state.pace = +b.dataset.p; homeView(); });
  document.getElementById('go').onclick = runView;
  document.getElementById('out').onclick = () => sb.auth.signOut();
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

async function runView() {
  await loadLeaflet();
  const data = await (await fetch('data/utrera-5k.json')).json();
  const track = data.track.map(([lat, lng]) => ({ lat, lng }));
  const pois = data.pois.map(p => ({ id: p.id, name: p.name, location: { lat: p.lat, lng: p.lng }, radiusM: p.radiusM }));
  const progress = new RouteProgress(pois, track);
  app.innerHTML = `
    <div id="map"></div>
    <div class="stats"><div><b id="t">00:00</b><small>Tiempo</small></div>
      <div><b id="d">0,00</b><small>km</small></div><div><b id="p">--'--"</b><small>Ritmo</small></div></div>
    <div class="card"><small class="note">Próximo punto</small><div id="next"></div>
      <div class="alert" id="alert"></div><div class="note" id="left"></div><div class="note warn" id="wl"></div></div>
    <button class="ghost" id="stop">TERMINAR</button>`;
  const $ = (id) => document.getElementById(id);
  const map = L.map('map', { zoomControl: false });
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    { maxZoom: 19, className: 'dark-tiles', attribution: '© OpenStreetMap' }).addTo(map);
  const line = L.polyline(data.track, { color: '#c6ff3d', weight: 5 }).addTo(map);
  pois.forEach(p => L.circleMarker([p.location.lat, p.location.lng], { radius: 7, color: '#fff', fillColor: '#c6ff3d', fillOpacity: 1 }).bindTooltip(p.name).addTo(map));
  map.fitBounds(line.getBounds(), { padding: [20, 20] });
  const me = L.circleMarker([0, 0], { radius: 9, color: '#fff', fillColor: '#2f80ff', fillOpacity: 1 });

  const startedAt = Date.now();
  let dist = 0, last = null, followed = false, wake = null;
  const nextName = () => progress.pois[progress.nextIndex]?.name || 'No quedan más puntos con audio';
  $('next').textContent = nextName();
  const ticker = setInterval(() => { $('t').textContent = mmss((Date.now() - startedAt) / 1000); }, 1000);

  const getWake = async () => { try { wake = await navigator.wakeLock.request('screen'); } catch { $('wl').textContent = 'No se pudo mantener la pantalla encendida: no la bloquees.'; } };
  if ('wakeLock' in navigator) getWake(); else $('wl').textContent = 'Tu navegador no mantiene la pantalla encendida: no la bloquees.';
  const onVis = () => { if (document.visibilityState === 'visible' && 'wakeLock' in navigator) getWake(); };
  document.addEventListener('visibilitychange', onVis);

  const handle = (e) => {
    const a = $('alert');
    if (e.type === 'poi_approach') a.textContent = `Llegando a ${e.poi.name} (${e.distM} m)`;
    if (e.type === 'poi_enter') { a.textContent = `Estás en ${e.poi.name}`; $('next').textContent = nextName(); }
    if (e.type === 'off_route') a.textContent = `Te has desviado de la ruta (${e.distM} m)`;
    if (e.type === 'back_on_route') a.textContent = 'De vuelta en la ruta';
  };
  const watchId = navigator.geolocation.watchPosition((pos) => {
    const { latitude: lat, longitude: lng, accuracy } = pos.coords, p = { lat, lng };
    me.setLatLng([lat, lng]).addTo(map);
    if (!followed) { map.setView([lat, lng], 16); followed = true; } else map.panTo([lat, lng]);
    if (accuracy <= 30) {
      if (!last) last = p;
      else { const d = haversine(last, p); if (d >= 3) { if (d < 100) dist += d; last = p; } }
    }
    progress.update(p, accuracy).forEach(handle);
    $('d').textContent = (dist / 1000).toFixed(2).replace('.', ',');
    $('p').textContent = paceStr(dist > 50 ? (Date.now() - startedAt) / 1000 / (dist / 1000) : NaN);
    $('left').textContent = `Quedan ≈ ${Math.max(0, (data.distanceM - dist) / 1000).toFixed(1).replace('.', ',')} km (aprox.)`;
  }, (err) => { $('alert').textContent = 'GPS: ' + err.message; },
  { enableHighAccuracy: true, maximumAge: 1000, timeout: 15000 });

  $('stop').onclick = async () => {
    navigator.geolocation.clearWatch(watchId); clearInterval(ticker);
    document.removeEventListener('visibilitychange', onVis); wake?.release?.();
    const secs = Math.round((Date.now() - startedAt) / 1000);
    let saved = 'No guardado (¿ejecutaste 003_traza_utrera.sql?)';
    try {
      const { data: u } = await sb.auth.getUser();
      if (!state.routes[0]) await loadRoutes();
      const routeId = state.routes[0]?.id;
      if (routeId) {
        const { error } = await sb.from('runs').insert({ user_id: u.user.id, route_id: routeId, finished_at: new Date().toISOString(),
          completed: dist >= data.distanceM * 0.9, distance_m: Math.round(dist), duration_s: secs, pace_min_per_km: state.pace });
        saved = error ? 'No guardado: ' + error.message : 'Carrera guardada';
      }
    } catch (e) { saved = 'No guardado: ' + e.message; }
    app.innerHTML = `<h1>Run terminado</h1>
      <div class="stats"><div><b>${(dist/1000).toFixed(2).replace('.', ',')}</b><small>km</small></div>
      <div><b>${mmss(secs)}</b><small>Tiempo</small></div><div><b>${paceStr(dist > 50 ? secs / (dist / 1000) : NaN)}</b><small>Ritmo</small></div></div>
      <p class="note">${saved}</p><button id="back">Volver al inicio</button>`;
    document.getElementById('back').onclick = homeView;
  };
}

if (!sb) loginView();
else {
  // Se aplaza con setTimeout y se ignoran eventos repetidos del mismo usuario:
  // evita un bloqueo conocido de supabase-js y que la carrera se reinicie al volver a la pestaña.
  sb.auth.onAuthStateChange((_e, session) => setTimeout(() => {
    const uid = session?.user?.id ?? null;
    if (ready && uid === currentUser) return;
    currentUser = uid;
    uid ? homeView() : loginView();
  }, 0));
  setTimeout(async () => { // plan B si no llega ningún evento
    if (ready) return;
    const { data } = await sb.auth.getSession();
    currentUser = data.session?.user?.id ?? null;
    currentUser ? homeView() : loginView();
  }, 3000);
}
