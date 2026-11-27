import './polyfill';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../../web/src/styles/tokens.css';
import '../../web/src/styles/base.css';
import '../../web/src/styles/app.css';
import './demo.css';
import { App } from '../../web/src/App';
import { AuthProvider } from '../../web/src/auth';
import { ToastProvider } from '../../web/src/ui/Toast';
import { startDemo } from './runtime';
import { DemoBar, DemoFooter } from './shell';

const root = createRoot(document.getElementById('root') as HTMLElement);

startDemo().then(
  (demo) => {
    root.render(
      <StrictMode>
        <ToastProvider>
          <AuthProvider>
            <App banner={<DemoBar demo={demo} />} />
          </AuthProvider>
        </ToastProvider>
        <DemoFooter />
      </StrictMode>,
    );
    registerOffline();
  },
  (err: unknown) => {
    const box = document.getElementById('boot');
    if (box) {
      box.textContent = `The demo could not start: ${err instanceof Error ? err.message : String(err)}. Reload the page; if it keeps failing, use Reset in a private window.`;
      box.setAttribute('role', 'alert');
    }
  },
);

/** After one visit the demo works offline: a service worker keeps the app files. */
function registerOffline() {
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('./sw.js').catch(() => undefined);
  }
}
