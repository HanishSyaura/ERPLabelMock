/**
 * Sound and vibration on the handheld: a short high tone for a scan or a save
 * that worked, two low tones for one that did not, so nobody has to look at the
 * screen after every scan. The sound can be turned off per device.
 */
const KEY = "mes.handheldSound";
export function soundOn() {
  try {
    return localStorage.getItem(KEY) !== "off";
  } catch {
    return true;
  }
}
export function setSound(on: boolean) {
  try {
    localStorage.setItem(KEY, on ? "on" : "off");
  } catch {
    /* storage unavailable: stays on */
  }
}

let audio: AudioContext | null = null;
function tone(hz: number, at: number, seconds: number) {
  if (!audio) return;
  const osc = audio.createOscillator();
  const gain = audio.createGain();
  const t = audio.currentTime + at;
  osc.frequency.value = hz;
  gain.gain.setValueAtTime(0.18, t);
  gain.gain.exponentialRampToValueAtTime(0.001, t + seconds);
  osc.connect(gain).connect(audio.destination);
  osc.start(t);
  osc.stop(t + seconds);
}

export function signal(good: boolean) {
  try {
    navigator.vibrate?.(good ? 60 : [120, 80, 120]);
    if (!soundOn()) return;
    audio ??= new AudioContext();
    if (audio.state === "suspended") void audio.resume();
    if (good) tone(1320, 0, 0.12);
    else {
      tone(220, 0, 0.2);
      tone(180, 0.25, 0.25);
    }
  } catch {
    /* No sound or vibration on this device. */
  }
}
