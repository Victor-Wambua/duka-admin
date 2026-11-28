/**
 * Where the demo's in-browser server sends payment requests: the live mock-Daraja gateway.
 *
 * A static browser app cannot keep a secret, so the key here is the gateway's PUBLISHABLE demo key.
 * It is public by design: it can create payments up to KES 1,000 and read them back with phone
 * numbers masked, for a sandbox merchant that moves no real money. A deployment with a real server
 * (`npm start`) would hold a secret key in the server's environment (`GATEWAY_KEY`) instead.
 *
 * Override at build time with VITE_GATEWAY_URL and VITE_GATEWAY_KEY; set VITE_GATEWAY_URL=off to
 * build the demo without the gateway.
 */
const url: string | undefined = import.meta.env.VITE_GATEWAY_URL;
const key: string | undefined = import.meta.env.VITE_GATEWAY_KEY;

export const GATEWAY_URL = url ?? 'https://mpesa-gateway.victorwambua004.workers.dev';
export const GATEWAY_KEY = key ?? 'pk_sandbox_duka_demo_4f9c2a7e';
export const GATEWAY_ENABLED = GATEWAY_URL !== 'off' && GATEWAY_URL !== '';
