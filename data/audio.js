// Cuatro niveles de audio, de mayor a menor prioridad:
//  1 Indicaciones (voz de navegación): nunca baja de volumen y nada la corta.
//  2 Puntos importantes (audio de cada punto, bienvenida y meta): solo ceden ante las indicaciones.
//  3 Información de la carrera (kilómetros, mitad, curiosidades del tramo): ceden ante 1 y 2.
//  4 Música de fondo: baja de volumen cuando habla cualquiera de los anteriores.
// Los audios grabados (mp3/m4a) pasan por un GainNode: en iPhone element.volume no funciona.
// Silencio en bucle: en iPhone hace que el audio suene aunque el interruptor de silencio esté activado.
const SILENCE = 'data:audio/wav;base64,UklGRkQDAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YSADAACAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgA==';
export class AudioEngine {
  constructor() {
    this.ctx = null; this.gain = null; this.el = new Audio(); this.el.preload = 'auto';
    this.muted = { 1: false, 2: false, 3: false, 4: false };
    this.q1 = [];          // mensajes de nivel 1 pendientes
    this.k = null;         // mensaje de voz de nivel 3 pendiente (solo importa el último)
    this.content = null;   // audio de nivel 2 o 3 en curso: { id, text, level, mode: 'loading' | 'file' | 'tts' }
    this.narr = null;      // frases del contenido cuando se lee con la voz del navegador
    this.busy = null;      // 'g' = voz nivel 1, 'k' = voz nivel 3, 'n' = narración
    this.speaking = false; this.hold = false; this.podPaused = false; this.fails = 0; this.token = 0;
    this.onMissing = null; this.onError = null; this.onLog = null; this.log = []; this.refs = new Set();
    this.el.onended = () => { if (this.content?.mode === 'file') { this.content = null; this._log('audio: fin'); this._pump(); } };
  }
  _log(m) { // diario de eventos de audio para el panel de diagnóstico
    const d = new Date(), t = [d.getMinutes(), d.getSeconds()].map(n => String(n).padStart(2, '0')).join(':');
    this.log.push(`${t} ${m}`); if (this.log.length > 30) this.log.shift(); this.onLog?.();
  }
  // Llamar DENTRO de un toque del usuario (iOS bloquea después cualquier audio que no haya sido "desbloqueado" así).
  unlock(musicUrl, firstPhrase) {
    if (!this.keep) { this.keep = new Audio(SILENCE); this.keep.loop = true; }
    this.keep.play().catch(() => {});
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AC();
      this.gain = this.ctx.createGain();
      this.ctx.createMediaElementSource(this.el).connect(this.gain);
      this.gain.connect(this.ctx.destination);
    }
    this.ctx.resume();
    this.el.src = SILENCE; this.el.play().then(() => this.el.pause()).catch(() => {});
    if (musicUrl && !this.music) { // música de fondo: arranca YA dentro del toque (en silencio) y entra con volumen a los 6 s
      this.music = new Audio(musicUrl); this.music.loop = true; this.music.preload = 'auto';
      this.musicGain = this.ctx.createGain(); this.musicGain.gain.value = 0;
      this.ctx.createMediaElementSource(this.music).connect(this.musicGain); this.musicGain.connect(this.ctx.destination);
      this.music.onerror = () => this._log('música: error al cargar el archivo');
      this.music.play().then(() => { this.musicOn = true; this._log('música: preparada'); setTimeout(() => { this.musicFade = true; this._log('música: entra'); }, 6000); })
        .catch((e) => { this.musicOn = false; this._log('música: no arranca (' + (e && e.name) + ')'); });
      this.tick = setInterval(() => this._musicTick(), 300);
    }
    if ('speechSynthesis' in window) {
      if (firstPhrase) this.say(firstPhrase, 1); // una frase real dentro del toque desbloquea la voz para todas las siguientes
      else { const u = new SpeechSynthesisUtterance(' '); u.volume = 0; speechSynthesis.speak(u); }
    }
  }
  isBusy() { return !!(this.hold || this.busy || this.q1.length || this.k || this.content || (!this.el.paused && !this.el.ended)); }
  _musicTick() { // la música baja cuando habla algo y sube cuando hay silencio
    if (!this.musicOn || !this.ctx || this.hold || this.podPaused) return;
    if (this.music.paused) this.music.play().catch(() => {}); // si el sistema la pausó, intenta retomarla
    const target = !this.musicFade || this.muted[4] ? 0 : this.isBusy() ? 0.1 : 0.45;
    this.musicGain.gain.setTargetAtTime(target, this.ctx.currentTime, 0.4);
  }
  musicInfo() { // estado de la música para el panel de diagnóstico
    if (!this.music) return 'música: sin archivo elegido';
    return `música: ${this.music.paused ? 'en pausa' : 'sonando'} · volumen ${(this.musicGain?.gain.value ?? 0).toFixed(2)} · carga ${this.music.readyState}/4 · ${this.musicOn ? 'activa' : 'sin arrancar'}`;
  }
  setGain(v, secs = 0.3) {
    if (!this.gain) return;
    const t = this.ctx.currentTime, g = this.gain.gain;
    g.cancelScheduledValues(t); g.setValueAtTime(g.value, t); g.linearRampToValueAtTime(v, t + secs);
  }
  _speak(text, done) {
    const u = new SpeechSynthesisUtterance(text); u.lang = 'es-ES'; u.rate = 1.0;
    let fin = false, timer = null; const t0 = Date.now();
    this.refs.add(u); // referencia fuerte: si no, el navegador puede eliminar la voz a mitad de frase y cortarla
    // Pausa antes de la siguiente voz: en iPhone, encadenar una voz dentro del «fin» de la anterior la deja colgada.
    const end = (ok, real) => { if (fin) return; fin = true; clearTimeout(timer); setTimeout(() => this.refs.delete(u), 2000); setTimeout(() => done(ok, real), 300); };
    timer = setTimeout(() => { // vigilante: si la voz no responde, se reinicia en lugar de bloquear todo el audio
      if (fin) return;
      this._log('voz: sin respuesta, reinicio');
      try { speechSynthesis.cancel(); } catch { /* nada */ }
      end(false, true);
    }, Math.max(6000, text.length * 130));
    this._log('voz: «' + text.slice(0, 28) + '…»');
    u.onend = () => {
      const dt = Date.now() - t0;
      this._log(`voz: fin (${(dt / 1000).toFixed(1)} s)` + (dt < text.length * 25 ? ' ⚠ muy corta' : ''));
      end(true, false);
    };
    u.onerror = (ev) => {
      const er = ev && ev.error, real = !!er && er !== 'canceled' && er !== 'interrupted';
      this._log('voz: ' + (real ? 'ERROR ' : 'interrumpida ') + (er || ''));
      if (real) { this.lastError = er; this.onError?.(er); }
      end(false, real);
    };
    this.ctx?.resume?.();
    speechSynthesis.speak(u);
  }
  _duck() { this.speaking = true; this.setGain(0.2, 0.2); }   // el audio grabado baja mientras habla una voz
  _unduck() { if (this.speaking) { this.speaking = false; this.setGain(1, 1.5); } } // y sube poco a poco al terminar
  _pump() { // decide qué suena ahora: 1) indicaciones, 2) puntos, 3) información de la carrera
    if (!('speechSynthesis' in window) || this.busy || this.hold) return;
    const t1 = this.q1.shift();
    if (t1) {
      this.busy = 'g'; this._duck();
      this._speak(t1, (ok, real) => { this.busy = null; if (!ok && !real && this.hold) this.q1.unshift(t1); this._pump(); });
      return;
    }
    this._unduck();
    if (this.podPaused) return;
    const c = this.content;
    if (this.k && !(c && c.level === 2)) { // la información de la carrera espera a que termine el audio de un punto
      const t = this.k; this.k = null; this.busy = 'k'; this._duck();
      this._speak(t, () => { this.busy = null; this._pump(); });
      return;
    }
    if (c && c.mode === 'tts' && this.narr) {
      const n = this.narr;
      if (n.i >= n.s.length) { this.narr = null; this.content = null; this._pump(); return; }
      const idx = n.i; this.busy = 'n';
      this._speak(n.s[idx], (ok, real) => {
        this.busy = null;
        if (ok) { n.i = idx + 1; this.fails = 0; }
        else if (real && ++this.fails > 2) { this.narr = null; this.content = null; this.fails = 0; } // no reintentar sin fin si el navegador bloquea la voz
        this._pump();
      });
      return;
    }
    if (c && c.mode === 'loading') this._flush();
  }
  say(text, level = 1) { // voz: nivel 1 (indicaciones) o nivel 3 (información de la carrera)
    if (!('speechSynthesis' in window) || this.muted[level]) return;
    if (level === 1) this.q1.push(text); else this.k = text;
    this._pump();
  }
  play(id, text, level = 2) { // audio grabado (mp3/m4a) y, si no existe, el texto con la voz del navegador
    if (this.muted[level] || this.hold || this.podPaused) return;
    if (level === 3 && this.content) return; // el relleno nunca interrumpe a otro contenido
    this._log(`audio: ${id} (nivel ${level})`);
    this.token++; this.narr = null; this.el.pause();
    this.content = { id, text, level, mode: 'loading' };
    if (this.busy === 'n') speechSynthesis.cancel(); else this._pump();
  }
  _flush() {
    const c = this.content; if (!c || c.mode !== 'loading' || this.busy || this.hold || this.podPaused) return;
    const token = this.token, urls = [`audio/${c.id}.mp3`, `audio/${c.id}.m4a`];
    const giveUp = (why) => {
      if (token !== this.token) return; if (why) this.onError?.(why);
      if (c.text) { this.narr = { s: c.text.match(/[^.!?]+[.!?]+/g)?.map(x => x.trim()) || [c.text], i: 0 }; c.mode = 'tts'; this.fails = 0; this._pump(); }
      else { this.content = null; this.onMissing?.(urls[0]); this._pump(); }
    };
    c.mode = 'checking';
    const tryNext = async () => { // comprueba si el archivo existe antes de reproducirlo
      if (token !== this.token) return;
      const url = urls.shift(); let ok = false;
      try { ok = (await fetch(url, { method: 'HEAD' })).ok; } catch { /* sin red */ }
      if (token !== this.token) return;
      if (!ok) return urls.length ? tryNext() : giveUp();
      this._log('audio: reproduce ' + url);
      this.ctx?.resume?.();
      this.el.src = url; c.mode = 'file';
      this.el.play().catch((e) => { c.mode = 'checking'; giveUp(e && e.name === 'NotAllowedError' ? 'not-allowed' : ''); });
    };
    tryNext();
  }
  _drop() { this.token++; this.narr = null; this.content = null; this.el.pause(); if (this.busy === 'n') speechSynthesis.cancel(); }
  setMuted(level, m) {
    this.muted[level] = m;
    if (level === 1 && m) { this.q1 = []; if (this.busy === 'g') speechSynthesis.cancel(); }
    if (m && level === 2 && this.content?.level === 2) this._drop();
    if (m && level === 3) { this.k = null; if (this.content?.level === 3) this._drop(); }
    if (level === 4) this._musicTick();
  }
  togglePause() { // pausa el podcast (niveles 2 y 3) y la música; las indicaciones siguen sonando
    this.podPaused = !this.podPaused;
    if (this.podPaused) {
      this.el.pause(); this.music?.pause(); this.k = null;
      if (this.busy === 'n') speechSynthesis.cancel();
    } else {
      if (this.content?.mode === 'file') this.el.play().catch(() => {});
      if (this.musicOn) this.music?.play().catch(() => {});
      this._pump();
    }
    return this.podPaused;
  }
  pauseAll() { // pausa total (por ejemplo, al hacer una foto): voz, podcast y música
    if (this.hold) return; this.hold = true;
    this.wasPlaying = !this.el.paused; this.el.pause();
    this.musicWas = !!this.music && !this.music.paused; this.music?.pause();
    if ('speechSynthesis' in window) speechSynthesis.cancel();
  }
  resumeAll() {
    if (!this.hold) return; this.hold = false;
    this.ctx?.resume?.();
    if (this.wasPlaying && !this.podPaused) this.el.play().catch(() => {});
    if (this.musicWas && !this.podPaused) this.music.play().catch(() => {});
    this._pump();
  }
  demo() { // tono (hace de podcast) + voz: la voz baja el tono y este se recupera
    this.unlock(null, 'Probando el audio. Este sonido hace de podcast.');
    const osc = this.ctx.createOscillator(), g = this.ctx.createGain();
    osc.frequency.value = 330; g.gain.value = 0.2; osc.connect(g).connect(this.gain);
    this.setGain(1, 0.1); osc.start();
    setTimeout(() => this.say('Dentro de cien metros, gira a la derecha.', 1), 6000);
    setTimeout(() => { osc.stop(); this.stop(); }, 14000);
    return 'speechSynthesis' in window
      ? 'Sonando… Si no oyes nada, sube el volumen del iPhone.'
      : 'Este navegador no tiene voz: solo oirás el tono.';
  }
  stop() {
    clearInterval(this.tick); this.music?.pause(); this.keep?.pause(); this.q1 = []; this.k = null; this.narr = null; this.content = null; this.token++; this.el.pause();
    if ('speechSynthesis' in window) speechSynthesis.cancel();
    this.ctx?.close();
  }
}
