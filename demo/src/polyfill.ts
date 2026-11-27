/** The server's auth code uses the global Buffer. Browsers do not have one, so this provides it before anything else loads. */
import { Buffer } from 'node:buffer';

(globalThis as unknown as { Buffer: typeof Buffer }).Buffer = Buffer;
