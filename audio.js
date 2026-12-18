// Dos canales: PODCAST (archivo grabado o, si no existe, voz del navegador) y GUÍA (voz del navegador, con prioridad).
// El mp3/m4a pasa por un GainNode: en iPhone element.volume no funciona, así que el ducking se hace con Web Audio.
// Silencio en bucle: en iPhone hace que el audio suene aunque el interruptor de silencio esté activado.
const SILENCE = 'data:audio/wav;base64,UklGRkQDAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YSADAACAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgA==';
export class AudioEngine {
  constructor() {
    this.ctx = null; this.gain = null; this.el = new Audio(); this.el.preload = 'auto';
    this.mutedGuide = false; this.mutedPodcast = false;
    this.queue = []; this.busy = null; this.speaking = false; // busy: 'guide' | 'narr' | null
    this.pending = null; this.narr = null; this.narrPaused = false; this.onMissing = null;
  }
  unlock(musicUrl) { // llamar DENTRO de un toque del usuario (requisito de iOS)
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
    if (musicUrl && !this.music) { // música de fondo (opcional): si no existe el archivo, simplemente no suena
      this.music = new Audio(musicUrl); this.music.loop = true; this.music.preload = 'auto';
      this.musicGain = this.ctx.createGain(); this.musicGain.gain.value = 0;
      this.ctx.createMediaElementSource(this.music).connect(this.musicGain); this.musicGain.connect(this.ctx.destination);
      this.music.play().then(() => { this.musicOn = true; }).catch(() => { this.musicOn = false; });
      this.tick = setInterval(() => this._musicTick(), 300);
    }
    if ('speechSynthesis' in window) { const u = new SpeechSynthesisUtterance(' '); u.volume = 0; speechSynthesis.speak(u); }
  }
  isBusy() { return !!(this.busy || this.queue.length || this.pending || this.narr || (!this.el.paused && !this.el.ended)); }
  _musicTick() { // la música baja cuando habla algo y sube cuando hay silencio
    if (!this.musicOn || !this.ctx) return;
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
    let fin = false; const end = (ok) => { if (!fin) { fin = true; done(ok); } };
    u.onend = () => end(true); u.onerror = () => end(false);
    speechSynthesis.speak(u);
  }
  _pump() { // la guía siempre va primero; luego la narración; luego el archivo de audio
    if (!('speechSynthesis' in window) || this.busy) return;
    const text = this.queue.shift();
    if (text) {
      this.busy = 'guide'; this.speaking = true; this.setGain(this.mutedPodcast ? 0 : 0.2, 0.2);
      this._speak(text, () => { this.busy = null; this._pump(); });
      return;
    }
    if (this.speaking) { this.speaking = false; this.setGain(this.level(), 1.5); } // el podcast sube poco a poco
    const n = this.narr;
    if (n && !this.narrPaused && !this.mutedPodcast) {
      if (n.i >= n.s.length) { this.narr = null; this._flush(); return; }
      const idx = n.i; this.busy = 'narr';
      this._speak(n.s[idx], (ok) => { this.busy = null; if (ok) n.i = idx + 1; this._pump(); });
      return;
    }
    this._flush();
  }
  say(text) { // canal GUÍA: interrumpe la narración y esta continúa después en la misma frase
    if (this.mutedGuide || !('speechSynthesis' in window)) return;
    this.queue.push(text);
    if (this.busy === 'narr') speechSynthesis.cancel(); else this._pump();
  }
  narrate(text) { // canal PODCAST con voz del navegador
    this.narr = { s: text.match(/[^.!?]+[.!?]+/g)?.map(x => x.trim()) || [text], i: 0 };
    this.narrPaused = false;
    if (this.busy === 'narr') speechSynthesis.cancel(); else this._pump();
  }
  play(id, text) { // intenta audio/<id>.mp3, luego .m4a; si no hay archivo, narra el guion con la voz del navegador
    this.narr = null; this.pending = { urls: [`audio/${id}.mp3`, `audio/${id}.m4a`], text };
    if (!this.busy) this._flush(); else if (this.busy === 'narr') speechSynthesis.cancel();
  }
  _flush() {
    const p = this.pending; if (!p || this.busy) return;
    this.pending = null; const urls = [...p.urls]; const token = (this.token = (this.token || 0) + 1);
    const giveUp = () => { if (token !== this.token) return; if (p.text) this.narrate(p.text); else this.onMissing?.(p.urls[0]); };
    const tryNext = async () => { // comprueba si el archivo existe antes de reproducirlo
      if (token !== this.token) return;
      const url = urls.shift(); let ok = false;
      try { ok = (await fetch(url, { method: 'HEAD' })).ok; } catch { /* sin red */ }
      if (token !== this.token) return;
      if (!ok) return urls.length ? tryNext() : giveUp();
      this.el.src = url; this.el.play().catch(giveUp);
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
  demo() { // tono (hace de podcast) + voz: la voz baja el tono y este se recupera
    this.unlock();
    const osc = this.ctx.createOscillator(), g = this.ctx.createGain();
    osc.frequency.value = 330; g.gain.value = 0.2; osc.connect(g).connect(this.gain);
    this.setGain(1, 0.1); osc.start();
    this.say('Probando el audio. Este sonido hace de podcast.');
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
