import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { useAuth } from '../auth';
import { api, errorMessage } from '../lib/api';
import { Field } from '../ui/Field';
import { Logo } from '../ui/Icon';

interface Config {
  shopName: string;
  demo: { accounts: { username: string; name: string; role: string }[]; password: string } | null;
}

export function Login() {
  const { login } = useAuth();
  const [config, setConfig] = useState<Config | null>(null);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<Config>('/auth/config')
      .then(setConfig)
      .catch(() => undefined);
  }, []);

  const submit = async (e?: FormEvent, u = username, p = password) => {
    e?.preventDefault();
    setBusy(true);
    setError('');
    try {
      await login(u, p);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login">
      <main className="card login-card">
        <div className="brand">
          <Logo size={40} />
          <span>
            Duka Admin
            <small>{config?.shopName ?? 'Back-office'}</small>
          </span>
        </div>
        <form onSubmit={(e) => void submit(e)} style={{ display: 'grid', gap: 'var(--s-3)' }}>
          <Field label="Username">
            {(p) => (
              <input
                {...p}
                className="input"
                autoComplete="username"
                autoCapitalize="none"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                required
              />
            )}
          </Field>
          <Field label="Password">
            {(p) => (
              <input
                {...p}
                className="input"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
              />
            )}
          </Field>
          {error ? (
            <div className="inline-error" role="alert">
              {error}
            </div>
          ) : null}
          <button className="btn btn-primary btn-lg" disabled={busy}>
            {busy ? 'Signing in…' : 'Sign in'}
          </button>
        </form>
        {config?.demo ? (
          <div className="demo-box">
            <p>
              <strong>Demo shop.</strong> All data is synthetic. Pick a role to sign in:
            </p>
            <div className="demo-list">
              {config.demo.accounts.map((a) => (
                <button
                  key={a.username}
                  type="button"
                  className="btn"
                  disabled={busy}
                  onClick={() => void submit(undefined, a.username, config.demo?.password ?? '')}
                >
                  <span>
                    {a.name}
                    <small>{a.role}</small>
                  </span>
                </button>
              ))}
            </div>
          </div>
        ) : null}
      </main>
    </div>
  );
}
