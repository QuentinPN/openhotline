/** Sonnerie générée (pas de fichier audio à fournir). */
let ctx: AudioContext | null = null;
let timer: number | undefined;

function beep(at: number) {
  if (!ctx) return;
  for (const freq of [440, 480]) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(0.12, at + 0.03);
    gain.gain.setValueAtTime(0.12, at + 0.9);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + 1);
    osc.connect(gain).connect(ctx.destination);
    osc.start(at);
    osc.stop(at + 1);
  }
}

export function startRingtone() {
  stopRingtone();
  ctx ??= new AudioContext();
  void ctx.resume();
  beep(ctx.currentTime);
  timer = window.setInterval(() => ctx && beep(ctx.currentTime), 3000);
}

export function stopRingtone() {
  if (timer) window.clearInterval(timer);
  timer = undefined;
}
