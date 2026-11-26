/** Wall-clock time, behind a function so components stay pure for lint and are easy to stub in tests. */
export const nowMs = (): number => Date.now();
