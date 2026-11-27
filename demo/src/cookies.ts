/**
 * A minimal cookie jar. The browser cannot keep a cookie for a response that never crossed the
 * network, so the page does it: it stores what the app's Set-Cookie headers ask for and sends it
 * back on the next request, exactly the way the server-side session code expects.
 */
interface Stored {
  value: string;
  /** Epoch ms, or null for a session cookie. */
  expires: number | null;
}

export class CookieJar {
  private readonly items = new Map<string, Stored>();

  constructor(
    private readonly now: () => number = Date.now,
    initial: Record<string, Stored> = {},
  ) {
    for (const [name, c] of Object.entries(initial)) this.items.set(name, c);
  }

  /** Apply one or more Set-Cookie header values. */
  store(setCookies: string[]): boolean {
    let changed = false;
    for (const line of setCookies) {
      const [pair = '', ...attrs] = line.split(';').map((s) => s.trim());
      const eq = pair.indexOf('=');
      if (eq < 1) continue;
      const name = pair.slice(0, eq);
      const value = pair.slice(eq + 1);
      let expires: number | null = null;
      let remove = value === '';
      for (const attr of attrs) {
        const [k = '', v = ''] = attr.split('=');
        const key = k.toLowerCase();
        if (key === 'max-age') {
          const seconds = Number(v);
          if (Number.isFinite(seconds)) {
            if (seconds <= 0) remove = true;
            else expires = this.now() + seconds * 1000;
          }
        } else if (key === 'expires' && expires === null) {
          const t = Date.parse(v);
          if (!Number.isNaN(t)) {
            if (t <= this.now()) remove = true;
            else expires = t;
          }
        }
      }
      if (remove) this.items.delete(name);
      else this.items.set(name, { value, expires });
      changed = true;
    }
    return changed;
  }

  /** Value for a Cookie request header, dropping anything that has expired. */
  header(): string {
    const t = this.now();
    const live: string[] = [];
    for (const [name, c] of this.items) {
      if (c.expires !== null && c.expires <= t) this.items.delete(name);
      else live.push(`${name}=${c.value}`);
    }
    return live.join('; ');
  }

  toJSON(): Record<string, Stored> {
    return Object.fromEntries(this.items);
  }
}
