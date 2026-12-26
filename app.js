import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.39.7/+esm';
import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js?v=20261226a';
import { RouteProgress, haversine, distanceToPolyline } from './geofence.js?v=20261226a';
import { AudioEngine } from './audio.js?v=20261226a';
import { detectTurns } from './nav.js?v=20261226a';
import { splits, fastestKm, toGpx, kmMessage, spokenDistance } from './stats.js?v=20261226a';
import { makeCard, caption } from './share.js?v=20261226a';
import { stampSvg, stampDate, globeSvg } from './stamps.js?v=20261226a';
import * as cfg from './config.js?v=20261226a';
import { ROUTE_ART } from './art.js?v=20261226a';

const BUILD = '20261226a'; // número de versión: se cambia en cada entrega para evitar que el móvil use archivos antiguos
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
const MUSIC_KEY = 'rtc_music';
const getMusicPref = () => { try { return localStorage.getItem(MUSIC_KEY) || 'suave'; } catch { return 'suave'; } };
let musicCache = null;
async function getMusic() { // estilos de data/music.json; solo se ofrecen los que tienen archivo subido
  if (musicCache) return musicCache;
  let styles = []; try { styles = (await (await fetch('data/music.json')).json()).styles || []; } catch { /* sin lista */ }
  musicCache = await Promise.all(styles.map(async (s) => { let ok = false; try { ok = (await fetch(s.file, { method: 'HEAD' })).ok; } catch { /* sin red */ } return { ...s, ok }; }));
  return musicCache;
}
async function renderMusic() {
  const box = document.getElementById('mstyles'); if (!box) return;
  const styles = await getMusic();
  const apply = (id, save) => {
    const s = styles.find(x => x.id === id && x.ok);
    state.musicUrl = s ? s.file : null; state.musicCredit = s?.credit || '';
    if (save) { try { localStorage.setItem(MUSIC_KEY, id); } catch { /* sin almacenamiento */ } }
    box.innerHTML = [...styles, { id: 'sin', name: 'Sin música', ok: true }].map(x =>
      `<button class="opt ${(s ? s.id === x.id : x.id === 'sin') ? 'on' : ''}" data-m="${esc(x.id)}" ${x.ok ? '' : 'disabled'}>${esc(x.name)}${x.ok ? '' : ' (sin archivo)'}</button>`).join('');
    document.getElementById('mcred').textContent = s?.credit ? 'Música: ' + s.credit : '';
  };
  box.onclick = (ev) => { const b = ev.target.closest?.('button[data-m]'); if (b && !b.disabled) apply(b.dataset.m, true); };
  const pref = getMusicPref();
  apply(styles.find(x => x.id === pref && x.ok) ? pref : (pref === 'sin' ? 'sin' : (styles.find(x => x.ok)?.id || 'sin')), false);
}

let brandCache = null;
const getBrand = async () => (brandCache ||= await (await fetch('data/brand.json')).json());
const getCities = async () => (citiesCache ||= await (await fetch('data/cities.json')).json());
const REAL_KM = { 5: 6.6, 10: 10 }; // el circuito de "5 km" mide 6,6 km reales
const estMinutes = () => Math.round(REAL_KM[state.km] * state.pace);
const mmss = (s) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(Math.round(s % 60)).padStart(2, '0')}`;
const paceStr = (sPerKm) => (isFinite(sPerKm) && sPerKm > 0 ? `${Math.floor(sPerKm / 60)}'${String(Math.round(sPerKm % 60)).padStart(2, '0')}"` : "--'--\"");

let profileCache = null;
async function getProfile(force = false) {
  if (!force && profileCache) return profileCache;
  const { data } = await sb.from('profiles').select('*').eq('id', currentUser).maybeSingle();
  return (profileCache = data);
}
const dbHint = (m) => (/schema cache|column/i.test(m) ? 'falta ejecutar la migración 009 en Supabase (añade las columnas de los datos del titular)' : m);
const PAISES = ['España', 'Alemania', 'Francia', 'Italia', 'Portugal', 'Reino Unido', 'Irlanda', 'Países Bajos', 'Bélgica', 'Suiza', 'Austria', 'Estados Unidos', 'México', 'Argentina', 'Chile', 'Colombia', 'Perú', 'Uruguay', 'Ecuador', 'Venezuela', 'Brasil', 'Marruecos', 'Otro'];

function loginView(msg = '') {
  ready = true;
  app.innerHTML = `
    <button class="mini ghost back" id="lb">‹ Volver</button>
    <h1>Entra en tu pasaporte</h1><p class="sub">Con tu cuenta reservas días y guardas tus carreras.</p>
    ${configured ? '' : '<div class="card msg">Falta configurar config.js con tu Supabase.</div>'}
    <input id="email" type="email" placeholder="Email" autocomplete="email">
    <input id="pass" type="password" placeholder="Contraseña" autocomplete="current-password">
    <p class="msg" id="msg">${esc(msg)}</p>
    <button id="in">Entrar</button><button class="ghost" id="up">Crear mi pasaporte</button>
    <button class="ghost" id="fp">¿Olvidaste tu contraseña?</button>`;
  const show = (t) => ($('msg').textContent = t);
  $('lb').onclick = landingView;
  $('up').onclick = () => registerView();
  $('in').onclick = async () => {
    if (!sb) return show('Configura Supabase primero.');
    const { error } = await sb.auth.signInWithPassword({ email: $('email').value.trim(), password: $('pass').value });
    if (error) show('No se pudo entrar: ' + error.message);
  };
  $('fp').onclick = async () => {
    const email = $('email').value.trim(); if (!email) return show('Escribe tu email y vuelve a tocar «¿Olvidaste tu contraseña?».');
    const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: (await getBrand()).url });
    show(error ? 'No se pudo enviar: ' + error.message : 'Te hemos enviado un email para crear una contraseña nueva.');
  };
}

// Datos personales (los mismos en el registro y al completar el perfil)
const personalHtml = (p = {}) => `
  <input id="fn" placeholder="Nombre" autocomplete="given-name" value="${esc(p.first_name || '')}">
  <input id="fl" placeholder="Apellidos" autocomplete="family-name" value="${esc(p.last_name || '')}">
  <input id="fa" placeholder="Alias para el ranking" maxlength="24" autocomplete="nickname" value="${esc(p.display_name || '')}">
  <input id="fp" list="paises" placeholder="País" autocomplete="country-name" value="${esc(p.country || '')}">
  <datalist id="paises">${PAISES.map(x => `<option value="${x}">`).join('')}</datalist>
  <input id="fc" placeholder="Ciudad (opcional)" autocomplete="address-level2" value="${esc(p.city || '')}">
  <label class="note" for="fd">Fecha de nacimiento</label><input id="fd" type="date" autocomplete="bday" value="${esc(p.birth_date || '')}">`;
function readPersonal() { // valida y devuelve los datos o un mensaje de error
  const v = (id) => $(id).value.trim();
  const d = { first_name: v('fn'), last_name: v('fl'), display_name: v('fa'), country: v('fp'), city: v('fc'), birth_date: v('fd') };
  if (d.first_name.length < 2) return { error: 'Escribe tu nombre.' };
  if (d.last_name.length < 2) return { error: 'Escribe tus apellidos.' };
  if (d.display_name.length < 2) return { error: 'Elige un alias de al menos 2 letras: es el nombre que verán en el ranking.' };
  if (!d.country) return { error: 'Indica tu país.' };
  if (!d.birth_date) return { error: 'Indica tu fecha de nacimiento.' };
  if ((Date.now() - new Date(d.birth_date).getTime()) / 31557600000 < 14) return { error: 'Hay que tener al menos 14 años para crear una cuenta.' };
  return { d };
}

function registerView(msg = '') {
  ready = true;
  app.innerHTML = `<button class="mini ghost back" id="rb">‹ Volver</button>
    <h1>Crea tu pasaporte</h1><p class="sub">Con estos datos personalizamos tu pasaporte y tu ranking.</p>
    ${personalHtml()}
    <input id="re" type="email" placeholder="Email" autocomplete="email">
    <input id="rw" type="password" placeholder="Contraseña (mínimo 8 caracteres)" autocomplete="new-password">
    <input id="rw2" type="password" placeholder="Repite la contraseña" autocomplete="new-password">
    <label class="chk"><input type="checkbox" id="rt"><span>Acepto las <a href="legal.html" target="_blank">condiciones de uso y la política de privacidad</a>.</span></label>
    <label class="chk"><input type="checkbox" id="rm"><span>Quiero recibir novedades de Run the City Podcast (opcional).</span></label>
    <p class="msg" id="rmsg">${esc(msg)}</p><button id="rs">Crear mi pasaporte</button>`;
  const show = (t) => ($('rmsg').textContent = t);
  $('rb').onclick = () => loginView();
  $('rs').onclick = async () => {
    const r = readPersonal(); if (r.error) return show(r.error);
    const email = $('re').value.trim(), pw = $('rw').value;
    if (!/^\S+@\S+\.\S+$/.test(email)) return show('Escribe un email válido.');
    if (pw.length < 8) return show('La contraseña necesita al menos 8 caracteres.');
    if (pw !== $('rw2').value) return show('Las contraseñas no coinciden.');
    if (!$('rt').checked) return show('Para crear la cuenta hay que aceptar las condiciones y la política de privacidad.');
    if (!sb) return show('Configura Supabase primero.');
    $('rs').disabled = true; $('rs').textContent = 'Creando…';
    const { data, error } = await sb.auth.signUp({ email, password: pw, options: { data: { ...r.d, marketing: $('rm').checked } } });
    $('rs').disabled = false; $('rs').textContent = 'Crear mi pasaporte';
    if (error) return show('No se pudo crear la cuenta: ' + error.message);
    if (!data.session) loginView('Cuenta creada. Revisa tu email para confirmarla y después entra.');
  };
}

async function perfilView(first = false) { // completar o editar los datos del titular
  ready = true;
  const p = (await getProfile(true)) || {};
  app.innerHTML = `${first ? '' : '<button class="mini ghost back" id="pb2">‹ Pasaporte</button>'}
    <h1>${first ? 'Completa tu pasaporte' : 'Datos del titular'}</h1><p class="sub">${first ? 'Necesitamos unos datos para personalizar tu pasaporte y tu ranking.' : 'Puedes cambiarlos cuando quieras.'}</p>
    ${personalHtml(p)}
    ${first ? '<label class="chk"><input type="checkbox" id="rt"><span>Acepto las <a href="legal.html" target="_blank">condiciones de uso y la política de privacidad</a>.</span></label>' : ''}
    <label class="chk"><input type="checkbox" id="rm" ${p.marketing_opt_in ? 'checked' : ''}><span>Quiero recibir novedades (opcional).</span></label>
    <p class="msg" id="pmsg"></p><button id="ps">Guardar</button>`;
  if ($('pb2')) $('pb2').onclick = () => pasaporteView(1);
  $('ps').onclick = async () => {
    const r = readPersonal(); if (r.error) return ($('pmsg').textContent = r.error);
    if (first && !$('rt').checked) return ($('pmsg').textContent = 'Hay que aceptar las condiciones y la política de privacidad.');
    const row = { id: currentUser, ...r.d, birth_date: r.d.birth_date, marketing_opt_in: $('rm').checked };
    if (first) row.terms_accepted_at = new Date().toISOString();
    const { error } = await sb.from('profiles').upsert(row);
    if (error) return ($('pmsg').textContent = 'No se pudo guardar: ' + dbHint(error.message));
    profileCache = null;
    if (first) landingView(); else pasaporteView(1);
  };
}

function recoveryView() { // llegada desde el enlace del email para crear una contraseña nueva
  ready = true;
  app.innerHTML = `<h1>Nueva contraseña</h1><p class="sub">Escribe la contraseña nueva para tu cuenta.</p>
    <input id="np" type="password" placeholder="Contraseña nueva (mínimo 8)" autocomplete="new-password"><p class="msg" id="nm2"></p><button id="ns2">Guardar contraseña</button>`;
  $('ns2').onclick = async () => {
    if ($('np').value.length < 8) return ($('nm2').textContent = 'Necesita al menos 8 caracteres.');
    const { error } = await sb.auth.updateUser({ password: $('np').value });
    if (error) $('nm2').textContent = 'No se pudo cambiar: ' + error.message; else landingView();
  };
}

async function loadRoutes() {
  const { data } = await sb.from('routes').select('id,name').eq('slug', state.city?.routeSlug || 'sin-ruta');
  state.routes = data || [];
}

function setupView() {
  ready = true;
  navigator.geolocation?.getCurrentPosition(() => {}, () => {}, { maximumAge: 60000, timeout: 10000 }); // pide el permiso de ubicación ahora, no en mitad de la voz
  const c = state.city;
  loadRoutes().catch(() => {});
  const lo = Math.round(c.distanceKm * 6), hi = Math.round(c.distanceKm * 10); // de 6' a 10' por km
  app.innerHTML = `
    <h1>${c.name}</h1><p class="sub">Circuito cerrado con guía turístico en tus auriculares.</p>
    <div class="card"><div class="note">Tiempo estimado a tu ritmo (${String(c.distanceKm).replace('.', ',')} km)</div><div class="big">${lo}–${hi} min</div>
      <div class="note">${c.provisional ? 'Ruta provisional en pruebas: no la uses para navegar' : 'Circuito cerrado en ' + c.name}</div></div>
    <h2>Música de fondo</h2><div class="row" id="mstyles"><span class="note">Cargando…</span></div><p class="note" id="mcred"></p>
    <button id="go" ${state.accessToday ? '' : 'disabled'}>Iniciar run</button>
    <button class="ghost" id="demo">Probar audio</button><p class="note" id="dm"></p>
    <button class="ghost" id="out">‹ Volver a ${c.name}</button>
    <p class="note">Respeta las normas de circulación y presta atención al entorno.${c.warning ? ' ' + c.warning : ''}</p>`;
  document.getElementById('go').onclick = gateView;
  renderMusic();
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

async function copyText(text) { // el portapapeles moderno puede fallar en iPhone: se prueba también el método clásico
  try { await navigator.clipboard.writeText(text); return true; } catch { /* sigue */ }
  try {
    const ta = document.createElement('textarea'); ta.value = text; ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0'; document.body.appendChild(ta);
    ta.focus(); ta.select(); ta.setSelectionRange(0, text.length);
    const ok = document.execCommand('copy'); ta.remove(); return ok;
  } catch { return false; }
}
async function deleteRun(id, photoMeta) { // borra la carrera y sus fotos
  const paths = (photoMeta || []).map(p => p.path).filter(Boolean);
  if (paths.length) await sb.storage.from('run-photos').remove(paths);
  const { error } = await sb.from('runs').delete().eq('id', id);
  return error;
}
function confirmDelete(box, onYes) { // confirmación dentro de la propia pantalla
  box.innerHTML = `<p>¿Eliminar esta carrera? También se borrarán sus fotos y notas.</p><div class="row"><button id="cy">Sí, eliminar</button><button class="ghost" id="cn">Cancelar</button></div>`;
  box.querySelector('#cn').onclick = () => { box.innerHTML = ''; };
  box.querySelector('#cy').onclick = async () => { box.querySelector('#cy').disabled = true; await onYes(); };
}

const WINDS = ['norte', 'noreste', 'este', 'sureste', 'sur', 'suroeste', 'oeste', 'noroeste'];
function bearingTo(a, b) {
  const r = (d) => (d * Math.PI) / 180, y = Math.sin(r(b.lng - a.lng)) * Math.cos(r(b.lat));
  const x = Math.cos(r(a.lat)) * Math.sin(r(b.lat)) - Math.sin(r(a.lat)) * Math.cos(r(b.lat)) * Math.cos(r(b.lng - a.lng));
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

// ---------- Ir hasta la salida con nuestro propio mapa y nuestra propia voz ----------
const MOD = { left: 'a la izquierda', right: 'a la derecha', 'slight left': 'ligeramente a la izquierda', 'slight right': 'ligeramente a la derecha', 'sharp left': 'muy cerrado a la izquierda', 'sharp right': 'muy cerrado a la derecha' };
export function stepText(st) { // instrucción en español a partir de un paso del cálculo de ruta a pie
  const m = st.maneuver || {}, nm = st.name ? ` por ${st.name}` : '';
  if (m.type === 'arrive') return 'Has llegado a la salida';
  if (m.type === 'depart') return st.name ? `Echa a andar por ${st.name}` : 'Echa a andar hacia la salida';
  if (m.modifier === 'uturn') return 'Da media vuelta';
  if (m.type === 'roundabout' || m.type === 'rotary') return `En la rotonda, toma la salida ${m.exit || ''}${nm}`.replace('  ', ' ');
  if (!m.modifier || m.modifier === 'straight' || m.type === 'continue' || m.type === 'new name') return `Sigue recto${nm}`;
  return `Gira ${MOD[m.modifier] || ''}${nm}`;
}
async function footRoute(from, to) { // ruta andando entre dos puntos, con pasos (servicio abierto basado en OpenStreetMap)
  const url = `https://routing.openstreetmap.de/routed-foot/route/v1/foot/${from.lng},${from.lat};${to.lng},${to.lat}?overview=full&geometries=geojson&steps=true`;
  const j = await (await fetch(url)).json();
  if (j.code !== 'Ok') throw new Error(j.code);
  const r = j.routes[0];
  return { line: r.geometry.coordinates.map(([lng, lat]) => [lat, lng]), steps: r.legs[0].steps, distance: r.distance };
}

async function gateView() { // antes de empezar: te lleva hasta la salida con voz y mapa propios
  ready = true;
  const gaudio = new AudioEngine();
  gaudio.unlock(null, 'Te guío hasta la salida.'); // dentro del toque: desbloquea la voz
  await loadLeaflet();
  const c = state.city, data = await (await fetch(c.routeFile)).json();
  const start = { lat: data.track[0][0], lng: data.track[0][1] };
  app.innerHTML = `<button class="mini ghost back" id="gb">‹ Atrás</button><h1>Ve a la salida</h1><p class="sub">${esc(c.name)}</p>
    <div id="map"></div>
    <div class="card"><div class="big" id="gd">--</div><div class="note" id="gt">Buscando tu posición…</div></div>
    <button class="ghost" id="gv">Indicaciones por voz: ON</button>
    <button class="ghost" id="gs">Empezar de todos modos</button>
    <p class="note">Te guiamos con el mapa y la voz hasta la salida. Respeta las normas de circulación y presta atención al entorno.</p>`;
  const map = L.map('map', { zoomControl: false }).setView([start.lat, start.lng], 17);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, className: 'dark-tiles', attribution: '© OpenStreetMap' }).addTo(map);
  L.polyline(data.track, { color: '#E3B04B', weight: 4, opacity: .8 }).addTo(map);
  L.circleMarker([start.lat, start.lng], { radius: 11, color: '#fff', fillColor: '#E3B04B', fillOpacity: 1 }).bindTooltip('Salida', { permanent: true, direction: 'top' }).addTo(map);
  const me = L.circleMarker([0, 0], { radius: 9, color: '#fff', fillColor: '#4C7BE0', fillOpacity: 1 });
  let watch = null, fitted = false, plan = null, planLayer = null, nextStep = 1, lastReq = 0, requesting = false, routeFailed = false, arrived = false, straightAt = Infinity;
  const leave = () => { if (watch !== null) navigator.geolocation.clearWatch(watch); gaudio.stop(); };
  $('gb').onclick = () => { leave(); setupView(); };
  $('gv').onclick = () => { const m = !gaudio.muted[1]; gaudio.setMuted(1, m); $('gv').textContent = `Indicaciones por voz: ${m ? 'OFF' : 'ON'}`; };
  $('gs').onclick = () => { leave(); runView(); }; // este toque también desbloquea el audio de la carrera
  const requestRoute = async (p) => { // pide (o recalcula) el camino andando hasta la salida
    if (requesting || Date.now() - lastReq < 15000) return;
    requesting = true; lastReq = Date.now();
    try {
      plan = await footRoute(p, start); nextStep = 1; routeFailed = false;
      if (planLayer) map.removeLayer(planLayer);
      planLayer = L.polyline(plan.line, { color: '#4C7BE0', weight: 5, dashArray: '8 8' }).addTo(map);
      const s0 = plan.steps[0]; gaudio.say(`${stepText(s0)}, durante ${spokenDistance(s0.distance)}.`, 1);
    } catch { plan = null; routeFailed = true; } finally { requesting = false; }
  };
  watch = navigator.geolocation.watchPosition((pos) => {
    const p = { lat: pos.coords.latitude, lng: pos.coords.longitude }, d = haversine(p, start);
    me.setLatLng([p.lat, p.lng]).addTo(map);
    if (!fitted) { map.fitBounds([[p.lat, p.lng], [start.lat, start.lng]], { padding: [40, 40], maxZoom: 18 }); fitted = true; }
    if (d <= 40) {
      $('gd').textContent = '¡Estás en la salida!'; $('gt').textContent = 'Pulsa «Empezar» cuando quieras.';
      $('gs').textContent = 'Empezar'; $('gs').classList.remove('ghost');
      if (!arrived) { arrived = true; gaudio.say('Has llegado a la salida. Pulsa Empezar cuando quieras.', 1); }
      return;
    }
    arrived = false;
    $('gd').textContent = d >= 1000 ? (d / 1000).toFixed(1).replace('.', ',') + ' km' : Math.round(d) + ' m';
    $('gs').textContent = 'Empezar de todos modos'; $('gs').classList.add('ghost');
    const off = plan ? distanceToPolyline(p, plan.line.map(([lat, lng]) => ({ lat, lng }))) : Infinity;
    if (!plan || off > 40) requestRoute(p); // primera vez, o si te has salido del camino
    if (plan && off <= 40 && nextStep < plan.steps.length) {
      const st = plan.steps[nextStep], [lng, lat] = st.maneuver.location, dm = haversine(p, { lat, lng });
      $('gt').textContent = `${stepText(st)} (en ${Math.round(dm)} m)`;
      if (dm <= 60) { gaudio.say(`${dm > 25 ? 'En unos ' + Math.round(dm / 10) * 10 + ' metros, ' : ''}${stepText(st).replace(/^./, ch => ch.toLowerCase())}.`, 1); nextStep++; }
    } else if (!plan && !routeFailed) {
      $('gt').textContent = 'Calculando el camino hasta la salida…';
    } else if (!plan) { // plan B si no hay servicio de rutas: distancia y dirección en línea recta
      const dir = WINDS[Math.round(bearingTo(p, start) / 45) % 8];
      $('gt').textContent = `Estás lejos de la salida: dirígete hacia el ${dir}.`;
      const mark = [500, 300, 150, 80].find(x => d <= x && x < straightAt);
      if (mark) { straightAt = mark; gaudio.say(`Estás a ${spokenDistance(d)} de la salida, hacia el ${dir}.`, 1); }
    }
  }, (err) => { $('gt').textContent = 'No puedo ver tu posición: ' + err.message; }, { enableHighAccuracy: true, maximumAge: 2000, timeout: 15000 });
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
  audio.unlock(state.musicUrl || null, 'Empezamos. Respeta las normas de circulación y presta atención al entorno.' + (state.city.warning ? ' ' + state.city.warning : ''));
  await loadLeaflet();
  const data = await (await fetch(state.city.routeFile)).json();
  const track = data.track.map(([lat, lng]) => ({ lat, lng }));
  const pois = data.pois.map(p => ({ id: p.id, name: p.name, script: p.script, location: { lat: p.lat, lng: p.lng }, radiusM: p.radiusM }));
  const provisional = !!data.provisional; // ruta esquemática: sin avisos de giro ni de desvío
  const progress = new RouteProgress(pois, provisional ? [] : track);
  const turns = provisional ? [] : detectTurns(track);
  let ti = 0, halfSaid = false, twoKmSaid = false, finSaid = false;
  let kmDone = 0, kmMarkS = 0; // aviso al completar cada kilómetro
  app.innerHTML = `${provisional ? '<p class="note warn">Ruta provisional: sin avisos de giro ni de desvío.</p>' : ''}
    <div id="map"></div>
    <div class="stats"><div><b id="t">00:00</b><small>Tiempo</small></div>
      <div><b id="d">0,00</b><small>km</small></div><div><b id="p">--'--"</b><small>Ritmo</small></div></div>
    <div class="card"><small class="note">Próximo punto</small><div id="next"></div>
      <div class="alert" id="alert"></div><div class="note" id="left"></div><div class="note warn" id="wl"></div></div>
    <button id="au" style="display:none">Activar audio</button>
    <div class="card" id="pz" style="display:none"><b>En pausa</b><p class="note">Todo está en pausa mientras haces la foto.</p><button id="go2">Continuar</button></div>
    <div class="row"><button class="ghost" id="l1">Indicaciones: ON</button><button class="ghost" id="l2">Puntos: ON</button></div>
    <div class="row"><button class="ghost" id="l3">Carrera: ON</button><button class="ghost" id="l4">Música: ON</button></div>
    <div class="row"><button class="ghost" id="pp">⏸ Pausar audio</button><button class="ghost" id="cam">📷 Foto</button></div>
    <input type="file" id="shot" accept="image/*" capture="environment" style="display:none">
    <details class="note"><summary>Diagnóstico de audio</summary><pre id="dg" style="white-space:pre-wrap;font-size:12px;margin:6px 0"></pre></details>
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
  const dg = () => { $('dg').textContent = `versión ${BUILD}\n` + audio.log.slice(-7).join('\n') + '\n' + audio.musicInfo(); };
  const nextName = () => progress.pois[progress.nextIndex]?.name || 'No quedan más puntos con audio';
  $('next').textContent = nextName();
  const ticker = setInterval(() => { $('t').textContent = mmss(elapsedMs() / 1000); dg(); }, 1000);

  const getWake = async () => { try { wake = await navigator.wakeLock.request('screen'); } catch { $('wl').textContent = 'No se pudo mantener la pantalla encendida: no la bloquees.'; } };
  if ('wakeLock' in navigator) getWake(); else $('wl').textContent = 'Tu navegador no mantiene la pantalla encendida: no la bloquees.';
  const onVis = () => { if (document.visibilityState === 'visible') { audio.ctx?.resume?.(); if ('wakeLock' in navigator) getWake(); } };
  document.addEventListener('visibilitychange', onVis);

  audio.onLog = dg;
  audio.onMissing = () => { $('alert').textContent += ' · Audio de este punto en preparación'; };
  audio.onError = (er) => { $('alert').textContent = `Audio bloqueado por el navegador (${er}). Toca «Activar audio».`; $('au').style.display = 'block'; };
  if (audio.lastError) audio.onError(audio.lastError);
  $('au').onclick = () => { audio.lastError = null; audio.unlock(state.musicUrl || null, 'Audio activado.'); $('au').style.display = 'none'; };
  const handle = (e) => {
    const al = $('alert');
    if (e.type === 'poi_approach') { al.textContent = `Llegando a ${e.poi.name} (${e.distM} m)`; audio.say(`Llegando a ${e.poi.name}`, 1); }
    if (e.type === 'poi_enter') { schedule(e.poi.id); visited.add(e.poi.id); al.textContent = `Estás en ${e.poi.name}`; $('next').textContent = nextName(); audio.play(e.poi.id, e.poi.script, 2); }
    if (e.type === 'off_route') { al.textContent = `Te has desviado de la ruta (${e.distM} m)`; audio.say('Te has desviado de la ruta', 1); }
    if (e.type === 'back_on_route') { al.textContent = 'De vuelta en la ruta'; audio.say('De vuelta en la ruta', 1); }
  };
  if (!state.musicUrl) { $('l4').textContent = 'Música: no'; $('l4').disabled = true; }
  else if (state.musicCredit) $('alert').textContent = 'Música: ' + state.musicCredit;
  const LV = { 1: 'Indicaciones', 2: 'Puntos', 3: 'Carrera', 4: 'Música' };
  [1, 2, 3, 4].forEach(n => { $('l' + n).onclick = () => { const m = !audio.muted[n]; audio.setMuted(n, m); $('l' + n).textContent = `${LV[n]}: ${m ? 'OFF' : 'ON'}`; }; });
  $('pp').onclick = () => { $('pp').textContent = audio.togglePause() ? '▶ Reanudar audio' : '⏸ Pausar audio'; };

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

  if (data.intro) audio.play(data.intro.id, data.intro.script, 2);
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
    if (sched.length && dist >= sched[0].at && !audio.isBusy()) { const it = sched.shift(); audio.play(it.id, it.script, 3); }
    const tn = turns[ti];
    if (tn && haversine(p, tn.pt) <= 70) { audio.say(tn.dir === 'vuelta' ? 'En unos 50 metros, da media vuelta' : `En unos 50 metros, gira a la ${tn.dir}`, 1); ti++; }
    if (!halfSaid && dist >= data.distanceM / 2) { halfSaid = true; audio.say('Has completado la mitad del recorrido', 3); }
    if (!twoKmSaid && data.distanceM - dist <= 2000 && dist > 1000) { twoKmSaid = true; audio.say('Quedan 2 kilómetros para terminar', 3); }
    if (!finSaid && dist >= data.distanceM * 0.9 && haversine(p, track[track.length - 1]) <= 40) { finSaid = true; if (data.outro) audio.play(data.outro.id, data.outro.script, 2); else audio.say('Has completado el recorrido. ¡Buen trabajo!', 1); }
    while (dist >= (kmDone + 1) * 1000) { // cada kilómetro: tiempo, ritmo medio, último km y lo que queda
      kmDone++; const sec = elapsedMs() / 1000;
      if (data.distanceM - dist > 150) { const msg = kmMessage({ km: kmDone, elapsedS: sec, distM: dist, totalM: data.distanceM, lastSplitS: sec - kmMarkS }); audio.say(msg, 3); $('alert').textContent = msg; }
      kmMarkS = sec;
    }
    $('d').textContent = (dist / 1000).toFixed(2).replace('.', ',');
    $('p').textContent = paceStr(dist > 50 ? elapsedMs() / 1000 / (dist / 1000) : NaN);
    $('left').textContent = `Quedan ≈ ${Math.max(0, (data.distanceM - dist) / 1000).toFixed(1).replace('.', ',')} km (aprox.)`;
  }, (err) => { $('alert').textContent = 'GPS: ' + err.message; },
  { enableHighAccuracy: true, maximumAge: 1000, timeout: 15000 });

  let stopping = false;
  $('stop').onclick = () => {
    if (stopping) return; stopping = true; // si se toca varias veces, solo cuenta una
    navigator.geolocation.clearWatch(watchId); clearInterval(ticker); audio.stop();
    document.removeEventListener('visibilitychange', onVis); wake?.release?.();
    const secs = Math.round(elapsedMs() / 1000);
    const sp = splits(rec), fk = fastestKm(rec), completed = dist >= data.distanceM * 0.9;
    const ctx = { city: state.city, data, pois, rec, visited, secs, dist, sp, fk, completed, date: today(), comment: '',
      photos: photos.map(p => ({ url: URL.createObjectURL(p.blob), lat: p.lat, lng: p.lng })) };
    const kmTxt = (dist / 1000).toFixed(2).replace('.', ',');
    app.innerHTML = `<div class="top"><span class="logo">Run the City Podcast</span></div><h1>Run terminado</h1><p class="sub">${esc(state.city.name)}</p>
      <div class="stats"><div><b>${kmTxt}</b><small>km</small></div><div><b>${mmss(secs)}</b><small>Tiempo</small></div><div><b>${paceStr(dist > 50 ? secs / (dist / 1000) : NaN)}</b><small>Ritmo</small></div></div>
      ${dist < 500 ? '<p class="note warn">Es una carrera muy corta (menos de 500 m).</p>' : ''}
      <p>¿Quieres guardarla en tu pasaporte?</p>
      <button id="sv">Guardar en mi pasaporte</button><button class="ghost" id="ns">No guardar</button>`;
    $('ns').onclick = () => summaryView({ ...ctx, saved: 'No se ha guardado en tu pasaporte', runId: null });
    $('sv').onclick = async () => {
      $('sv').disabled = true; $('ns').disabled = true; $('sv').textContent = 'Guardando…';
      const base = { finished_at: new Date().toISOString(), completed, distance_m: Math.round(dist), duration_s: secs };
      const runId = crypto.randomUUID();
      let saved = 'No guardado (¿ejecutaste las migraciones 003 a 008 de Supabase?)', savedId = null;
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
      summaryView({ ...ctx, saved, runId: savedId });
    };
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
    <p class="note" id="sm"></p><textarea id="capbox" rows="6" readonly style="display:none"></textarea>
    <h2>Tu actividad</h2>
    <button id="dl" ${s.rec.length < 2 ? 'disabled' : ''}>Descargar GPX para Strava</button>
    <button class="ghost" id="sh" style="display:none">Compartir archivo</button>
    <p class="note">${esc(s.saved)}${s.saved ? '. ' : ''}Strava admite archivos GPX de hasta 25 MB: súbelo en strava.com/upload/select desde el navegador.</p>
    <p class="note" style="text-align:center">${esc(brand.name)}: ${esc(brand.tagline)}</p>
    ${s.hist ? '<button class="ghost" id="del">Eliminar esta carrera</button><div id="dbox"></div>' : ''}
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
  if (s.hist) $('del').onclick = () => confirmDelete($('dbox'), async () => { const err = await deleteRun(s.runId, s.photoMeta); if (err) $('dbox').textContent = 'No se pudo eliminar: ' + err.message; else pasaporteView(); });
  $('sn').onclick = async () => {
    const { error } = await sb.from('runs').update({ comment: $('note').value.trim().slice(0, 500) }).eq('id', s.runId);
    $('nm').textContent = error ? 'No se pudo guardar la nota: ' + error.message : 'Nota guardada';
  };
  const stats = { km: km(s.dist), time: mmss(s.secs), pace: paceStr(avg), fastest: s.fk ? paceStr(s.fk) : '', visited: s.visited.size, total: s.pois.length };
  const cap = caption({ brand, city: c.name, km: stats.km, time: stats.time, pace: stats.pace, fastest: stats.fastest, visited: stats.visited, total: stats.total });
  const withTimeout = (p, ms, v) => Promise.race([p, new Promise(r => setTimeout(() => r(v), ms))]);
  const copyCap = () => withTimeout(copyText(cap), 1200, false);
  $('cp').onclick = async () => {
    if (await copyCap()) { $('sm').textContent = 'Texto copiado: pégalo en el pie de foto.'; return; }
    $('sm').textContent = 'Tu navegador no deja copiar solo: mantén pulsado el texto de abajo, elige Copiar y pégalo en Instagram.';
    $('capbox').style.display = 'block'; $('capbox').value = cap; $('capbox').focus(); $('capbox').select();
  };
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

const isShort = (r) => (r.distance_m || 0) < 500; // las pruebas muy cortas no cuentan
async function loadRuns() {
  const { data, error } = await sb.from('runs').select('id,finished_at,completed,distance_m,duration_s,pois_visited,fastest_km_s,photos,comment,routes(slug,name)')
    .not('finished_at', 'is', null).order('finished_at', { ascending: false }).limit(200);
  if (error) throw new Error(error.message);
  const runs = data.filter(r => !isShort(r)), shorts = data.filter(isShort), best = {};
  runs.filter(r => r.completed).forEach(r => { const k = r.routes?.slug; best[k] = best[k] ? { s: Math.min(best[k].s, r.duration_s), n: best[k].n + 1 } : { s: r.duration_s, n: 1 }; });
  runs.forEach(r => { const b = best[r.routes?.slug]; r._pb = !!b && r.completed && r.duration_s === b.s; r._repeat = !!b && b.n > 1; });
  return { all: data, runs, shorts };
}

async function pasaporteView(page) {
  ready = true;
  if (!currentUser) return loginView();
  if (page === undefined) page = state.passPage || 0;
  app.innerHTML = `${topBar()}<p class="note" id="pb">Abriendo tu pasaporte…</p>`; bindAuth();
  let d; try { d = await loadRuns(); } catch (e) { $('pb').textContent = 'No se pudo cargar tu pasaporte: ' + e.message; return; }
  const { runs, shorts, all } = d, cities = (await getCities()).live, brand = await getBrand();
  let prof = null; try { prof = await getProfile(true); } catch { /* sin perfil */ }
  const holder = [prof?.first_name, prof?.last_name].filter(Boolean).join(' ') || prof?.display_name || 'Corredor';
  const pages = [{ t: 'cover' }, { t: 'id' }, ...cities.map(c => ({ t: 'city', c })), ...(shorts.length ? [{ t: 'short' }] : [])];
  page = Math.max(0, Math.min(page, pages.length - 1)); state.passPage = page;
  const pg = pages[page], byId = Object.fromEntries(all.map(r => [r.id, r]));
  const km = (m) => (m / 1000).toFixed(2).replace('.', ',');
  const row = (r) => `<button class="pp-run" data-run="${r.id}"><span>${fmtDay((r.finished_at || '').slice(0, 10))}</span><span>${km(r.distance_m || 0)} km</span><span>${mmss(r.duration_s || 0)}</span><span>${r._pb && r._repeat ? '🏅 ' : ''}›</span></button>`;
  const doneBy = (c) => runs.filter(r => r.routes?.slug === c.routeSlug && r.completed);
  let body = '';
  if (pg.t === 'cover') {
    const stamped = cities.filter(c => doneBy(c).length).length, kmT = runs.reduce((t, r) => t + (r.distance_m || 0), 0) / 1000;
    const yearOn = brand.features?.yearSummary || new URLSearchParams(location.search).get('anual') === '1'; // oculto hasta activarlo
    body = `<div class="pp-cover">${globeSvg()}<h1>Run the City Podcast</h1><div class="pp-sub">PASAPORTE</div>
      <p class="pp-holder">${esc(holder)}</p><p class="pp-meta">${stamped} ${stamped === 1 ? 'sello' : 'sellos'} · ${kmT.toFixed(1).replace('.', ',')} km</p>
      <button id="open">Abrir pasaporte</button>${yearOn ? '<button class="ghost" id="year">Resumen del año</button>' : ''}</div>`;
  } else if (pg.t === 'id') {
    let photo = '';
    if (prof?.avatar_path) { try { const { data: sg } = await sb.storage.from('run-photos').createSignedUrl(prof.avatar_path, 3600); photo = sg?.signedUrl || ''; } catch { /* sin foto */ } }
    const mz = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9]/g, '<');
    const num = 'RTC' + String(currentUser).replace(/-/g, '').slice(0, 8).toUpperCase();
    const line1 = ('P<RTC' + mz(prof?.last_name) + '<<' + mz(prof?.first_name)).padEnd(36, '<').slice(0, 36);
    const line2 = (num + '<' + mz((prof?.country || '').slice(0, 3)) + mz(prof?.birth_date)).padEnd(36, '<').slice(0, 36);
    const f = (l, v) => `<div><small>${l}</small><b>${esc(v || '—')}</b></div>`;
    body = `<div class="pp-page"><small class="pp-k">DATOS DEL TITULAR</small>
      <div class="pp-id"><div class="pp-photo">${photo ? `<img src="${esc(photo)}" alt="Foto del titular">` : '<span>Foto</span>'}</div>
        <div class="pp-fields">${f('Apellidos', prof?.last_name)}${f('Nombre', prof?.first_name)}${f('Alias', prof?.display_name)}</div></div>
      <div class="pp-grid">${f('País', prof?.country)}${f('Ciudad', prof?.city)}${f('Nº de pasaporte', num)}${f('Expedido', prof?.created_at ? stampDate(prof.created_at) : '')}</div>
      <input type="file" id="avf" accept="image/*" style="display:none">
      <div class="row"><button class="ghost" id="av">${photo ? 'Cambiar foto' : 'Añadir foto'}</button><button class="ghost" id="ed">Editar datos</button></div>
      <pre class="pp-mrz">${line1}\n${line2}</pre></div>`;
  } else if (pg.t === 'city') {
    const c = pg.c, mine = runs.filter(r => r.routes?.slug === c.routeSlug), done = doneBy(c);
    const first = done.length ? done.map(r => r.finished_at).sort()[0] : null;
    const kmT = mine.reduce((t, r) => t + (r.distance_m || 0), 0), secT = mine.reduce((t, r) => t + (r.duration_s || 0), 0);
    const bestT = done.length ? Math.min(...done.map(r => r.duration_s)) : null;
    const fks = mine.map(r => r.fastest_km_s).filter(Boolean), pois = Math.max(0, ...mine.map(r => r.pois_visited || 0));
    const nPh = mine.reduce((t, r) => t + (r.photos || []).length, 0);
    const st = c.stamp || {};
    const stamp = stampSvg({ name: c.name, monument: st.monument || '', icon: st.icon, color: st.color, date: first ? stampDate(first) : '', uid: c.slug.replace(/[^a-z0-9]/gi, ''), pending: !first });
    const cell = (l, v) => `<div><small>${l}</small><b>${v}</b></div>`;
    body = `<div class="pp-page"><div class="pp-head"><div><small>PÁGINA ${page - 1} DE ${pages.filter(p => p.t === 'city').length}</small><h2>${esc(c.name)}</h2><p>${esc(c.region)}, ${esc(c.country || '')}</p></div>${stamp}</div>
      ${first ? `<div class="pp-grid">${cell('Carreras', mine.length)}${cell('Distancia total', km(kmT) + ' km')}${cell('Mejor tiempo', bestT ? mmss(bestT) : '--')}
        ${cell('Ritmo medio', paceStr(kmT > 50 ? secT / (kmT / 1000) : NaN))}${cell('Km más rápido', fks.length ? paceStr(Math.min(...fks)) : '--')}${cell('Puntos descubiertos', pois + '/' + c.pois.length)}${cell('Fotos', nPh)}${cell('Primer sello', stampDate(first))}</div>
        <h3>Mis carreras</h3>${mine.map(row).join('')}`
      : `<p class="pp-empty">Esta página espera su sello. Completa el circuito de ${esc(c.name)} para conseguirlo.</p><button id="goc" data-c="${c.slug}">Ir a ${esc(c.name)}</button>${mine.length ? '<h3>Intentos</h3>' + mine.map(row).join('') : ''}`}</div>`;
  } else {
    body = `<div class="pp-page"><h2>Carreras muy cortas</h2><p class="pp-empty">Pruebas de menos de 500 m. No cuentan para tus sellos ni logros. Puedes eliminarlas.</p>
      ${shorts.map(r => `<div>${row(r)}<button class="ghost" data-del="${r.id}">Eliminar</button><div class="cbox" id="cb-${r.id}"></div></div>`).join('')}</div>`;
  }
  const dots = pages.map((_, i) => `<i class="${i === page ? 'on' : ''}"></i>`).join('');
  app.innerHTML = `${topBar()}<div id="pbook">${body}</div>
    <div class="pp-nav"><button class="ghost" id="pv" ${page === 0 ? 'disabled' : ''}>‹</button><div class="dots">${dots}</div><button class="ghost" id="nx" ${page === pages.length - 1 ? 'disabled' : ''}>›</button></div>`;
  bindAuth();
  $('pv').onclick = () => pasaporteView(page - 1); $('nx').onclick = () => pasaporteView(page + 1);
  let x0 = null; // pasar página deslizando
  $('pbook').addEventListener('touchstart', (ev) => { x0 = ev.touches[0].clientX; }, { passive: true });
  $('pbook').addEventListener('touchend', (ev) => { if (x0 === null) return; const dx = ev.changedTouches[0].clientX - x0; x0 = null; if (dx < -60 && page < pages.length - 1) pasaporteView(page + 1); else if (dx > 60 && page > 0) pasaporteView(page - 1); }, { passive: true });
  if ($('open')) $('open').onclick = () => pasaporteView(1);
  if ($('ed')) $('ed').onclick = () => perfilView(false);
  if ($('av')) {
    $('av').onclick = () => $('avf').click();
    $('avf').onchange = async () => {
      const file = $('avf').files[0]; if (!file) return; $('av').textContent = 'Subiendo…';
      try {
        const path = `${currentUser}/avatar.jpg`;
        const { error: ue } = await sb.storage.from('run-photos').upload(path, await shrink(file, 600), { contentType: 'image/jpeg', upsert: true });
        if (ue) throw ue;
        await sb.from('profiles').upsert({ id: currentUser, avatar_path: path }); profileCache = null; pasaporteView(page);
      } catch { $('av').textContent = 'No se pudo subir la foto'; }
    };
  }
  if ($('year')) $('year').onclick = yearView;
  if ($('goc')) $('goc').onclick = () => cityView($('goc').dataset.c);
  app.querySelectorAll('button[data-run]').forEach(b => b.onclick = () => runDetail(b.dataset.run));
  app.querySelectorAll('button[data-del]').forEach(b => b.onclick = () => confirmDelete($('cb-' + b.dataset.del), async () => {
    const err = await deleteRun(b.dataset.del, byId[b.dataset.del].photos);
    if (err) $('cb-' + b.dataset.del).textContent = 'No se pudo eliminar: ' + err.message; else pasaporteView(page > 0 && shorts.length === 1 ? page - 1 : page);
  }));
}

async function logrosView() { // los logros viven fuera del pasaporte
  ready = true;
  if (!currentUser) return loginView();
  app.innerHTML = `${topBar()}<h1>Mis logros</h1><p class="sub" id="ls">Cargando…</p><div class="badges" id="lb"></div>`; bindAuth();
  let d; try { d = await loadRuns(); } catch (e) { $('ls').textContent = 'No se pudieron cargar: ' + e.message; return; }
  $('ls').textContent = `${BADGES.filter(b => b.ok(d.runs)).length} de ${BADGES.length} conseguidos`;
  $('lb').innerHTML = BADGES.map(b => { const on = b.ok(d.runs); return `<div class="badge ${on ? 'on' : ''}"><span>${b.icon}</span><b>${b.name}</b><small>${on ? 'Conseguido' : b.need}</small></div>`; }).join('');
}

async function yearView() { // resumen del año: oculto hasta activar brand.json → features.yearSummary
  ready = true;
  app.innerHTML = `${topBar()}<button class="mini ghost back" id="b">‹ Pasaporte</button><div id="yb">Cargando…</div>`; bindAuth();
  $('b').onclick = () => pasaporteView(0);
  let d; try { d = await loadRuns(); } catch (e) { $('yb').textContent = e.message; return; }
  const y = new Date().getFullYear(), yr = d.runs.filter(r => (r.finished_at || '').startsWith(String(y))), cities = (await getCities()).live;
  const kmT = yr.reduce((t, r) => t + (r.distance_m || 0), 0) / 1000, secT = yr.reduce((t, r) => t + (r.duration_s || 0), 0);
  const stamped = cities.map(c => ({ c, first: yr.filter(r => r.routes?.slug === c.routeSlug && r.completed).map(r => r.finished_at).sort()[0] })).filter(x => x.first);
  $('yb').innerHTML = `<h1>Mi ${y} corriendo</h1><p class="sub">Resumen del año (vista previa)</p>
    <div class="stats"><div><b>${yr.length}</b><small>carreras</small></div><div><b>${kmT.toFixed(1).replace('.', ',')}</b><small>km</small></div><div><b>${(secT / 3600).toFixed(1).replace('.', ',')}</b><small>horas</small></div></div>
    <div class="stats"><div><b>${stamped.length}</b><small>ciudades</small></div><div><b>${yr.reduce((t, r) => t + (r.pois_visited || 0), 0)}</b><small>puntos</small></div><div><b>${yr.reduce((t, r) => t + (r.photos || []).length, 0)}</b><small>fotos</small></div></div>
    <h2>Sellos del año</h2><div class="stamps">${stamped.map(({ c, first }) => stampSvg({ name: c.name, monument: c.stamp?.monument, icon: c.stamp?.icon, color: c.stamp?.color, date: stampDate(first), uid: 'y' + c.slug.replace(/[^a-z0-9]/gi, '') })).join('') || '<p class="note">Aún no hay sellos este año.</p>'}</div>`;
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
    saved: '', runId: r.id, photoMeta: r.photos || [], comment: r.comment || '', date: (r.finished_at || '').slice(0, 10) || today(), hist: true, photos });
}

function topBar() {
  return `<div class="top"><span class="logo">Run the City Podcast</span><button class="mini ghost" id="auth">${currentUser ? 'Salir' : 'Entrar'}</button></div>` +
    (currentUser ? '<div class="navrow"><button class="mini ghost" id="pasaporte">🛂 Mi pasaporte</button><button class="mini ghost" id="logros">🏅 Mis logros</button></div>' : '');
}
function bindAuth() {
  $('auth').onclick = () => (currentUser ? sb.auth.signOut() : loginView());
  if ($('pasaporte')) $('pasaporte').onclick = () => pasaporteView(0);
  if ($('logros')) $('logros').onclick = logrosView;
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
    <p class="note">Corre con atención: respeta las normas de circulación y presta atención al entorno.</p>
    <p class="note" style="text-align:center">versión ${BUILD}</p>`;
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
  const route = async () => {
    if (currentUser) { // las cuentas anteriores al registro nuevo ven UNA vez la pantalla para completar sus datos
      let p = null, fail = false;
      try { const r = await sb.from('profiles').select('first_name').eq('id', currentUser).maybeSingle(); p = r.data; fail = !!r.error; } catch { fail = true; }
      if (!fail && (!p || !p.first_name)) return perfilView(true); // si la consulta falla (sin red o sin migración), no se bloquea a nadie
    }
    if (afterLogin && currentUser) { const f = afterLogin; afterLogin = null; f(); } else landingView();
  };
  sb.auth.onAuthStateChange((ev, session) => setTimeout(() => {
    if (ev === 'PASSWORD_RECOVERY') { recoveryView(); return; }
    const uid = session?.user?.id ?? null;
    if (ready && uid === currentUser) return;
    currentUser = uid; profileCache = null; route();
  }, 0));
  setTimeout(async () => { // plan B si no llega ningún evento
    if (ready) return;
    const { data } = await sb.auth.getSession();
    currentUser = data.session?.user?.id ?? null; route();
  }, 3000);
}
