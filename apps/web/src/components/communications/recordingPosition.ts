/** AP-MEET-08: where a person stopped watching a recording, in seconds. Kept in this browser only, never sent anywhere. */
const key = (userId: string, recordingId: string) => `academiapath.recording.${userId}.${recordingId}`;
/** Too near the start to be worth keeping; near the end it counts as watched, so it starts over. */
const START_S = 5;
const END_S = 15;

export function savedPosition(userId: string, recordingId: string): number {
  try {
    const value = Number(window.localStorage.getItem(key(userId, recordingId)));
    return Number.isFinite(value) && value > 0 ? value : 0;
  } catch {
    return 0; // Storage is blocked in this browser.
  }
}

export function savePosition(userId: string, recordingId: string, at: number, duration: number) {
  try {
    if (at < START_S || (Number.isFinite(duration) && at > duration - END_S)) window.localStorage.removeItem(key(userId, recordingId));
    else window.localStorage.setItem(key(userId, recordingId), String(Math.floor(at)));
  } catch {
    // Storage is blocked or full: the recording starts from the beginning next time.
  }
}

/** 754 → "12:34"; 3754 → "1:02:34". */
export function clock(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  const pad = (value: number) => String(value).padStart(2, '0');
  const [hours, minutes] = [Math.floor(whole / 3600), Math.floor((whole % 3600) / 60)];
  return `${hours ? `${hours}:${pad(minutes)}` : minutes}:${pad(whole % 60)}`;
}
