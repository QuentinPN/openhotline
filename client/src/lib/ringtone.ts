/** Sonnerie générée (pas de fichier audio à fournir). */
let ctx: AudioContext | null = null;
let timer: number | undefined;

function beep(at: number, freqs: number[]) {
  if (!ctx) return;
  for (const freq of freqs) {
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

/** À appeler depuis un geste utilisateur : sans lui, le navigateur laisse l'AudioContext suspendu (sonnerie muette). */
export function unlockAudio() {
  ctx ??= new AudioContext();
  ctx.resume().catch(() => {});
}

/** Client prioritaire : sonnerie plus aiguë et plus rapprochée, reconnaissable sans regarder l'écran. */
export function startRingtone(priority = false) {
  stopRingtone();
  unlockAudio();
  if (!ctx) return;
  const freqs = priority ? [660, 880] : [440, 480];
  beep(ctx.currentTime, freqs);
  timer = window.setInterval(() => ctx && beep(ctx.currentTime, freqs), priority ? 1800 : 3000);
}

export function stopRingtone() {
  if (timer) window.clearInterval(timer);
  timer = undefined;
}
