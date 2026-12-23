// Dos canales: PODCAST (archivo grabado o, si no existe, voz del navegador) y GUÍA (voz del navegador, con prioridad).
// El mp3/m4a pasa por un GainNode: en iPhone element.volume no funciona, así que el ducking se hace con Web Audio.
// Silencio en bucle: en iPhone hace que el audio suene aunque el interruptor de silencio esté activado.
const SILENCE = 'data:audio/wav;base64,UklGRkQDAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YSADAACAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgA==';
export class AudioEngine {
  constructor() {
    this.ctx = null; this.gain = null; this.el = new Audio(); this.el.preload = 'auto';
    this.mutedGuide = false; this.mutedPodcast = false; this.mutedMusic = false;
    this.queue = []; this.busy = null; this.speaking = false; this.hold = false; this.fails = 0; // busy: 'guide' | 'narr' | null
    this.pending = null; this.narr = null; this.narrPaused = false; this.onMissing = null; this.onError = null;
    this.log = []; this.onLog = null; this.refs = new Set();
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
    // desbloquea el reproductor del podcast: lo arranca en silencio dentro del toque y lo pausa
    this.el.src = SILENCE; this.el.play().then(() => this.el.pause()).catch(() => {});
    if (musicUrl && !this.music) { // música de fondo (opcional): se prepara ahora y empieza 6 s después; si no existe el archivo, no suena
      this.music = new Audio(musicUrl); this.music.loop = true; this.music.preload = 'auto';
      this.musicGain = this.ctx.createGain(); this.musicGain.gain.value = 0;
      this.ctx.createMediaElementSource(this.music).connect(this.musicGain); this.musicGain.connect(this.ctx.destination);
      this.music.play().then(() => { this.music.pause(); this.musicReady = true; setTimeout(() => this._startMusic(), 6000); })
        .catch(() => { this.musicOn = false; this._log('música: no disponible'); });
      this.tick = setInterval(() => this._musicTick(), 300);
    }
    if ('speechSynthesis' in window) {
      if (firstPhrase) this.say(firstPhrase); // una frase real dentro del toque desbloquea la voz para todas las siguientes
      else { const u = new SpeechSynthesisUtterance(' '); u.volume = 0; speechSynthesis.speak(u); }
    }
  }
  _startMusic() {
    if (!this.musicReady || this.hold || !this.music) return;
    this.music.play().then(() => { this.musicOn = true; this._log('música: suena'); }).catch(() => { this._log('música: bloqueada'); });
  }
  isBusy() { return !!(this.hold || this.busy || this.queue.length || this.pending || this.narr || (!this.el.paused && !this.el.ended)); }
  _musicTick() { // la música baja cuando habla algo y sube cuando hay silencio
    if (!this.musicOn || !this.ctx || this.hold) return;
    const target = this.mutedMusic ? 0 : this.isBusy() ? 0.08 : 0.3;
    this.musicGain.gain.setTargetAtTime(target, this.ctx.currentTime, 0.4);
  }
  setMutedMusic(m) { this.mutedMusic = m; this._musicTick(); }
  level() { return this.mutedPodcast ? 0 : 1; }
  setGain(v, secs = 0.3) {
    if (!this.gain) return;
    const t = this.ctx.currentTime, g = this.gain.gain;
    g.cancelScheduledValues(t); g.setValueAtTime(g.value, t); g.linearRampToValueAtTime(v, t + secs);
  }
  _speak(text, done) {
    const u = new SpeechSynthesisUtterance(text); u.lang = 'es-ES'; u.rate = 1.0;
    let fin = false, timer = null; const t0 = Date.now();
    this.refs.add(u); // referencia fuerte: si no, el navegador puede eliminar la voz a mitad de frase y cortarla
    // Pausa de 150 ms antes de la siguiente voz: en iPhone, encadenar una voz dentro del «fin» de la anterior la deja colgada.
    const end = (ok, real) => { if (fin) return; fin = true; clearTimeout(timer); setTimeout(() => this.refs.delete(u), 2000); setTimeout(() => done(ok, real), 150); };
    timer = setTimeout(() => { // vigilante: si la voz no responde, se reinicia en lugar de bloquear todo el audio
      if (fin) return;
      this._log('voz: sin respuesta, reinicio');
      try { speechSynthesis.cancel(); } catch { /* nada */ }
      end(false, true);
    }, Math.max(5000, text.length * 120));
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
    if (speechSynthesis.speaking || speechSynthesis.pending) { speechSynthesis.cancel(); setTimeout(() => speechSynthesis.speak(u), 120); }
    else speechSynthesis.speak(u);
  }
  _pump() { // la guía siempre va primero; luego la narración; luego el archivo de audio
    if (!('speechSynthesis' in window) || this.busy || this.hold) return;
    const text = this.queue.shift();
    if (text) {
      this.busy = 'guide'; this.speaking = true; this.setGain(this.mutedPodcast ? 0 : 0.2, 0.2);
      this._speak(text, (ok, real) => {
        this.busy = null;
        if (!ok && !real && this.hold) this.queue.unshift(text); // interrumpida por una pausa: se repite al continuar
        this._pump();
      });
      return;
    }
    if (this.speaking) { this.speaking = false; this.setGain(this.level(), 1.5); } // el podcast sube poco a poco
    const n = this.narr;
    if (n && !this.narrPaused && !this.mutedPodcast) {
      if (n.i >= n.s.length) { this.narr = null; this._flush(); return; }
      const idx = n.i; this.busy = 'narr';
      this._speak(n.s[idx], (ok, real) => {
        this.busy = null;
        if (ok) { n.i = idx + 1; this.fails = 0; }
        else if (real && ++this.fails > 2) { this.narr = null; this.fails = 0; } // no reintentar sin fin si el navegador bloquea la voz
        this._pump();
      });
      return;
    }
    this._flush();
  }
  say(text) { // canal GUÍA: no corta nada; habla en cuanto termina la frase en curso y la narración sigue después
    if (this.mutedGuide || !('speechSynthesis' in window)) return;
    (text.match(/[^.!?]+[.!?]*/g) || [text]).map(x => x.trim()).filter(Boolean).forEach(x => this.queue.push(x)); // frases cortas: evita cortes en frases largas
    this._pump();
  }
  narrate(text) { // canal PODCAST con voz del navegador
    this.narr = { s: text.match(/[^.!?]+[.!?]+/g)?.map(x => x.trim()) || [text], i: 0 };
    this.narrPaused = false; this.fails = 0;
    if (this.busy === 'narr') speechSynthesis.cancel(); else this._pump();
  }
  play(id, text) {
    this._log('audio: ' + id); // intenta audio/<id>.mp3, luego .m4a; si no hay archivo, narra el guion con la voz del navegador
    this.narr = null; this.pending = { urls: [`audio/${id}.mp3`, `audio/${id}.m4a`], text };
    if (!this.busy && !this.hold) this._flush(); else if (this.busy === 'narr') speechSynthesis.cancel();
  }
  _flush() {
    const p = this.pending; if (!p || this.busy || this.hold) return;
    this.pending = null; const urls = [...p.urls]; const token = (this.token = (this.token || 0) + 1);
    const giveUp = (why) => { if (token !== this.token) return; if (why) this.onError?.(why); if (p.text) this.narrate(p.text); else this.onMissing?.(p.urls[0]); };
    const tryNext = async () => { // comprueba si el archivo existe antes de reproducirlo
      if (token !== this.token) return;
      const url = urls.shift(); let ok = false;
      try { ok = (await fetch(url, { method: 'HEAD' })).ok; } catch { /* sin red */ }
      if (token !== this.token) return;
      if (!ok) return urls.length ? tryNext() : giveUp();
      this._log('audio: reproduce ' + url);
      this.ctx?.resume?.();
      this.el.src = url; this.el.play().catch((e) => giveUp(e && e.name === 'NotAllowedError' ? 'not-allowed' : ''));
    };
    tryNext();
  }
  setMutedPodcast(m) {
    this.mutedPodcast = m;
    if (m) { if (this.busy === 'narr') speechSynthesis.cancel(); } else this._pump();
    if (!this.speaking) this.setGain(this.level(), 0.3);
  }
  setMutedGuide(m) { this.mutedGuide = m; if (m) { this.queue = []; if (this.busy === 'guide') speechSynthesis.cancel(); } }
  togglePause() {
    if (this.narr) {
      this.narrPaused = !this.narrPaused;
      if (this.narrPaused) { if (this.busy === 'narr') speechSynthesis.cancel(); } else this._pump();
      return this.narrPaused;
    }
    if (this.el.paused) { this.el.play().catch(() => {}); return false; }
    this.el.pause(); return true;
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
    if (this.wasPlaying) this.el.play().catch(() => {});
    if (this.musicWas) this.music.play().catch(() => {});
    this._pump();
  }
  demo() { // tono (hace de podcast) + voz: la voz baja el tono y este se recupera
    this.unlock(null, 'Probando el audio. Este sonido hace de podcast.');
    const osc = this.ctx.createOscillator(), g = this.ctx.createGain();
    osc.frequency.value = 330; g.gain.value = 0.2; osc.connect(g).connect(this.gain);
    this.setGain(1, 0.1); osc.start();
    setTimeout(() => this.say('Dentro de cien metros, gira a la derecha.'), 6000);
    setTimeout(() => { osc.stop(); this.stop(); }, 14000);
    return 'speechSynthesis' in window
      ? 'Sonando… Si no oyes nada, sube el volumen del iPhone.'
      : 'Este navegador no tiene voz: solo oirás el tono.';
  }
  stop() {
    clearInterval(this.tick); this.music?.pause(); this.keep?.pause(); this.queue = []; this.pending = null; this.narr = null; this.el.pause();
    if ('speechSynthesis' in window) speechSynthesis.cancel();
    this.ctx?.close();
  }
}
