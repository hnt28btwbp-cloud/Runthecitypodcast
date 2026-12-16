// Dos canales: PODCAST (archivo mp3 por POI) y GUÍA (voz del navegador, con prioridad).
// El podcast pasa por un GainNode: en iPhone element.volume no funciona, así que el ducking se hace con Web Audio.
// Silencio en bucle: en iPhone hace que el audio suene aunque el interruptor de silencio esté activado.
const SILENCE = 'data:audio/wav;base64,UklGRkQDAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YSADAACAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgA==';
export class AudioEngine {
  constructor() {
    this.ctx = null; this.gain = null; this.el = new Audio(); this.el.preload = 'auto';
    this.mutedGuide = false; this.mutedPodcast = false;
    this.speaking = false; this.queue = []; this.pending = null; this.onMissing = null;
  }
  unlock() { // llamar DENTRO de un toque del usuario (requisito de iOS)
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
    if ('speechSynthesis' in window) { const u = new SpeechSynthesisUtterance(' '); u.volume = 0; speechSynthesis.speak(u); }
  }
  level() { return this.mutedPodcast ? 0 : 1; }
  setGain(v, secs = 0.3) {
    if (!this.gain) return;
    const t = this.ctx.currentTime, g = this.gain.gain;
    g.cancelScheduledValues(t); g.setValueAtTime(g.value, t); g.linearRampToValueAtTime(v, t + secs);
  }
  say(text) { // canal GUÍA: tiene prioridad y baja el podcast mientras habla
    if (this.mutedGuide || !('speechSynthesis' in window)) return;
    this.queue.push(text); if (!this.speaking) this._next();
  }
  _next() {
    const text = this.queue.shift();
    if (!text) { this.speaking = false; this.setGain(this.level(), 1.5); this._flush(); return; } // sube el volumen poco a poco
    this.speaking = true; this.setGain(this.mutedPodcast ? 0 : 0.2, 0.2);
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'es-ES'; u.rate = 1.05; u.onend = u.onerror = () => this._next();
    speechSynthesis.speak(u);
  }
  play(url) { this.pending = url; if (!this.speaking) this._flush(); } // canal PODCAST: no se pisa con la guía
  _flush() {
    if (!this.pending) return;
    const url = this.pending; this.pending = null; let warned = false;
    const miss = () => { if (!warned) { warned = true; this.onMissing?.(url); } };
    this.el.onerror = miss; this.el.src = url; this.el.play().catch(miss);
  }
  setMutedPodcast(m) { this.mutedPodcast = m; if (!this.speaking) this.setGain(this.level(), 0.3); }
  setMutedGuide(m) { this.mutedGuide = m; if (m) { this.queue = []; speechSynthesis.cancel(); } }
  togglePause() { if (this.el.paused) { this.el.play().catch(() => {}); return false; } this.el.pause(); return true; }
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
  stop() { this.keep?.pause(); this.queue = []; this.pending = null; this.el.pause(); if ('speechSynthesis' in window) speechSynthesis.cancel(); this.ctx?.close(); }
}
