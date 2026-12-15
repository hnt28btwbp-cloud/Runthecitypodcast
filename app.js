import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.39.7/+esm';
import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';

const app = document.getElementById('app');
const configured = !SUPABASE_URL.startsWith('PEGA');
const sb = configured ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY) : null;
const state = { km: 5, pace: 6, routes: [] };

// Distancia ÷ ritmo = minutos estimados (ej.: 5 km a 6'/km = 30 min)
const estMinutes = () => state.km * state.pace;

function loginView(msg = '') {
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
  const { data } = await sb.from('routes').select('id,name,distance_km')
    .eq('distance_km', state.km);
  state.routes = data || [];
}

async function homeView() {
  await loadRoutes();
  const route = state.routes[0];
  app.innerHTML = `
    <h1>Utrera</h1><p class="sub">Circuito cerrado con guía turístico en tus auriculares.</p>
    <h2>DISTANCIA</h2>
    <div class="row"><button class="opt ${state.km===5?'on':''}" data-km="5">5 km</button>
      <button class="opt ${state.km===10?'on':''}" data-km="10">10 km</button></div>
    <h2>RITMO</h2>
    <div class="row"><button class="opt ${state.pace===6?'on':''}" data-p="6">6' / km</button>
      <button class="opt ${state.pace===10?'on':''}" data-p="10">10' / km</button></div>
    <div class="card"><div class="note">Tiempo estimado</div><div class="big">${estMinutes()} min</div>
      <div class="note">${route ? route.name : 'Ruta de este circuito en preparación'}</div></div>
    <button id="go" disabled>INICIAR RUN (próximo módulo)</button>
    <button class="ghost" id="out">Salir</button>
    <p class="note">Respeta las normas de circulación y presta atención al entorno.</p>`;
  app.querySelectorAll('[data-km]').forEach(b => b.onclick = () => { state.km = +b.dataset.km; homeView(); });
  app.querySelectorAll('[data-p]').forEach(b => b.onclick = () => { state.pace = +b.dataset.p; homeView(); });
  document.getElementById('out').onclick = () => sb.auth.signOut();
}

if (!sb) loginView();
else {
  sb.auth.onAuthStateChange((_e, session) => (session ? homeView() : loginView()));
  sb.auth.getSession().then(({ data }) => (data.session ? homeView() : loginView()));
}
