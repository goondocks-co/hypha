// A hub lease keeps aging while this machine sleeps, and Bun's performance clock stops then. The wall clock
// keeps going but can be set back. So time is counted by whichever of the two moved further since the last
// look: it never falls behind real time, and a wall clock set forward only makes a lease look run out, which
// pauses outside writes until the next renewal.
let at = 0,
  wall = Date.now(),
  steady = performance.now();

/** Milliseconds since this host started, counting time asleep. Never goes back. */
export function leaseNow(): number {
  const w = Date.now(),
    s = performance.now();
  at += Math.max(w - wall, s - steady, 0);
  wall = w;
  steady = s;
  return at;
}
