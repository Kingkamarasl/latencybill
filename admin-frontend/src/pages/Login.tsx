import { useState } from 'react';
import type { FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, ApiError } from '../lib/api';

type Step =
  | { kind: 'credentials' }
  | { kind: 'enroll'; ticket: string; secret: string; otpauthUri: string }
  | { kind: 'totp'; ticket: string };

export default function Login() {
  const [step, setStep] = useState<Step>({ kind: 'credentials' });
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();

  const submitCredentials = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = await api<{ next: 'enroll' | 'totp'; ticket: string }>('/login', {
        body: { email, password },
      });
      if (res.next === 'enroll') {
        const enroll = await api<{ secret: string; otpauthUri: string }>('/mfa/enroll', {
          body: { ticket: res.ticket },
        });
        setStep({ kind: 'enroll', ticket: res.ticket, ...enroll });
      } else {
        setStep({ kind: 'totp', ticket: res.ticket });
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Login failed');
    } finally {
      setBusy(false);
    }
  };

  const submitCode = async (e: FormEvent) => {
    e.preventDefault();
    if (step.kind === 'credentials') return;
    setError(null);
    setBusy(true);
    try {
      await api('/login/complete', { body: { ticket: step.ticket, code } });
      navigate('/', { replace: true });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Verification failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login-wrap">
      <div className="panel login-card">
        {step.kind === 'credentials' && (
          <form onSubmit={(e) => void submitCredentials(e)}>
            <h1>Platform Admin</h1>
            <p className="muted">Staff sign-in — MFA is mandatory.</p>
            {error && <p className="error">{error}</p>}
            <div className="field">
              <label htmlFor="email">Email</label>
              <input id="email" type="email" autoComplete="username" required
                value={email} onChange={(e) => setEmail(e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="password">Password</label>
              <input id="password" type="password" autoComplete="current-password" required
                value={password} onChange={(e) => setPassword(e.target.value)} />
            </div>
            <button className="primary" type="submit" disabled={busy}>
              {busy ? 'Checking…' : 'Continue'}
            </button>
          </form>
        )}

        {step.kind === 'enroll' && (
          <form onSubmit={(e) => void submitCode(e)}>
            <h1>Enroll MFA</h1>
            <p className="muted">
              Add this secret to your authenticator app (TOTP), then enter the current code.
            </p>
            <p><code className="secret">{step.secret}</code></p>
            <p className="muted">
              <a href={step.otpauthUri}>or open with your authenticator app</a>
            </p>
            {error && <p className="error">{error}</p>}
            <div className="field">
              <label htmlFor="code">6-digit code</label>
              <input id="code" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} required
                autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} />
            </div>
            <button className="primary" type="submit" disabled={busy}>
              {busy ? 'Verifying…' : 'Enroll & sign in'}
            </button>
          </form>
        )}

        {step.kind === 'totp' && (
          <form onSubmit={(e) => void submitCode(e)}>
            <h1>Two-factor code</h1>
            <p className="muted">Enter the current code from your authenticator app.</p>
            {error && <p className="error">{error}</p>}
            <div className="field">
              <label htmlFor="code2">6-digit code</label>
              <input id="code2" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} required
                autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} />
            </div>
            <button className="primary" type="submit" disabled={busy}>
              {busy ? 'Verifying…' : 'Sign in'}
            </button>
            <button type="button" onClick={() => { setStep({ kind: 'credentials' }); setCode(''); }}>
              Back
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
