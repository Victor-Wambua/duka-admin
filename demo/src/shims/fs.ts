/** The static-file branch of the server is never reached in the browser: only /api/* requests are routed to the app. */
const unavailable = (name: string) => () => {
  throw new Error(`fs.${name} is not available in the browser demo`);
};
const fs = {
  existsSync: () => false,
  statSync: unavailable('statSync'),
  readFileSync: unavailable('readFileSync'),
  mkdirSync: unavailable('mkdirSync'),
  rmSync: unavailable('rmSync'),
};
export default fs;
export const { existsSync, statSync, readFileSync, mkdirSync, rmSync } = fs;
