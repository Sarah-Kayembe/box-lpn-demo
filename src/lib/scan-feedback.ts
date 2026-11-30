/*
 * A short beep and buzz when a scan counts, so packers don't have to look at
 * the screen. Phones without vibration, or with sound off, just skip it.
 */
let audio: AudioContext | null = null;

export function scanFeedback(kind: "ok" | "warn" = "ok") {
  try {
    navigator.vibrate?.(kind === "ok" ? 60 : [60, 80, 60]);
  } catch {
    /* no vibration */
  }
  try {
    audio ??= new AudioContext();
    const tone = audio.createOscillator();
    const gain = audio.createGain();
    tone.frequency.value = kind === "ok" ? 1200 : 520;
    gain.gain.value = 0.08;
    tone.connect(gain).connect(audio.destination);
    tone.start();
    tone.stop(audio.currentTime + (kind === "ok" ? 0.08 : 0.2));
  } catch {
    /* no sound */
  }
}
