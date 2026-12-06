import { useCallback, useEffect, useState } from 'react';
import {
  v2Me, v2ListSessions, v2RevokeSession, v2RevokeOtherSessions,
  v2MfaSetup, v2MfaEnable, v2MfaDisable, v2SendPhoneCode, v2VerifyPhoneCode,
  v2Logout, type V2Session, type V2User,
} from '@/lib/api-v2';
import { clearAuth } from '@/lib/api';
import { useNavigate } from 'react-router-dom';
import { ShieldCheck, Smartphone, Monitor, KeyRound, LogOut } from 'lucide-react';

export default function AccountSecurity() {
  const navigate = useNavigate();
  const [user, setUser] = useState<V2User | null>(null);
  const [noV2, setNoV2] = useState(false);
  const [sessions, setSessions] = useState<V2Session[]>([]);
  const [currentSessionId, setCurrentSessionId] = useState('');
  const [mfaSetup, setMfaSetup] = useState<{ secret: string; otpauthUri: string } | null>(null);
  const [mfaCode, setMfaCode] = useState('');
  const [disablePassword, setDisablePassword] = useState('');
  const [phone, setPhone] = useState('');
  const [phoneCode, setPhoneCode] = useState('');
  const [phoneSent, setPhoneSent] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      const [me, sess] = await Promise.all([v2Me(), v2ListSessions()]);
      setUser(me.data.user);
      setSessions(sess.data.sessions);
      setCurrentSessionId(sess.data.currentSessionId);
      setPhone(me.data.user.phone || '');
    } catch {
      setNoV2(true);
    }
  }, []);

  useEffect(() => {
    // Load data from the server; setters run after the asynchronous request resolves.
    // oxlint-disable-next-line react/set-state-in-effect
    load();
  }, [load]);

  const flash = (msg: string) => { setMessage(msg); setError(''); };
  const flashErr = (err: any, fallback: string) => {
    setError(err?.response?.data?.error || fallback);
    setMessage('');
  };

  if (noV2) {
    return (
      <div className="max-w-xl mx-auto bg-white rounded-xl border border-gray-200 p-8 text-center">
        <ShieldCheck className="h-10 w-10 text-gray-300 mx-auto mb-3" />
        <h2 className="text-lg font-semibold text-gray-900 mb-2">NetBill account not linked</h2>
        <p className="text-sm text-gray-600">
          You are signed in with a legacy staff account. Session management, MFA and team invites
          are available for NetBill (email) accounts — sign up or ask your workspace owner for an invite.
        </p>
      </div>
    );
  }

  if (!user) return <div className="text-gray-500 text-sm">Loading...</div>;

  return (
    <div className="max-w-3xl mx-auto space-y-6">
      <h1 className="text-2xl font-bold text-gray-900">Account & security</h1>

      {message && <div className="p-3 rounded-md bg-green-50 text-green-700 text-sm border border-green-100">{message}</div>}
      {error && <div className="p-3 rounded-md bg-red-50 text-red-600 text-sm border border-red-100">{error}</div>}

      {/* Profile */}
      <div className="bg-white rounded-xl border border-gray-200 p-6">
        <h2 className="font-semibold text-gray-900 mb-3 flex items-center gap-2">
          <ShieldCheck className="h-4 w-4 text-gray-400" /> Profile
        </h2>
        <dl className="grid grid-cols-2 gap-3 text-sm">
          <div><dt className="text-gray-500">Name</dt><dd className="font-medium text-gray-900">{user.full_name}</dd></div>
          <div><dt className="text-gray-500">Email</dt><dd className="font-medium text-gray-900">{user.email} {user.email_verified && <span className="text-green-600">✓</span>}</dd></div>
          <div><dt className="text-gray-500">Role</dt><dd className="font-medium text-gray-900 capitalize">{user.role}</dd></div>
          <div><dt className="text-gray-500">Phone</dt><dd className="font-medium text-gray-900">{user.phone || '—'} {user.phone_verified && <span className="text-green-600">✓</span>}</dd></div>
        </dl>
      </div>

      {/* MFA */}
      <div className="bg-white rounded-xl border border-gray-200 p-6">
        <h2 className="font-semibold text-gray-900 mb-1 flex items-center gap-2">
          <KeyRound className="h-4 w-4 text-gray-400" /> Two-factor authentication (TOTP)
        </h2>
        <p className="text-sm text-gray-600 mb-4">
          Status: {user.mfa_enabled
            ? <span className="text-green-600 font-medium">enabled</span>
            : <span className="text-gray-500">disabled</span>}
        </p>

        {!user.mfa_enabled && !mfaSetup && (
          <button onClick={async () => { try { const r = await v2MfaSetup(); setMfaSetup(r.data); } catch (e) { flashErr(e, 'MFA setup failed'); } }}
            className="px-4 py-2 bg-blue-600 text-white text-sm font-medium rounded-md hover:bg-blue-700">
            Set up authenticator
          </button>
        )}

        {!user.mfa_enabled && mfaSetup && (
          <div className="space-y-3">
            <div className="bg-gray-50 border border-gray-200 rounded-md p-3 text-xs font-mono break-all">
              {mfaSetup.secret}
              <div className="mt-2 text-gray-500 break-all">{mfaSetup.otpauthUri}</div>
            </div>
            <p className="text-xs text-gray-500">Add the secret to any TOTP app (Google Authenticator, Aegis, 1Password...), then enter the current code. Enabling MFA signs out all other sessions.</p>
            <div className="flex gap-2">
              <input value={mfaCode} onChange={(e) => setMfaCode(e.target.value.replace(/\D/g, ''))} maxLength={6}
                placeholder="000000" className="px-3 py-2 border border-gray-300 rounded-md text-sm w-32 tracking-widest outline-none focus:ring-2 focus:ring-blue-500" />
              <button
                onClick={async () => {
                  try { await v2MfaEnable(mfaCode); flash('Two-factor authentication enabled.'); setMfaSetup(null); setMfaCode(''); await load(); }
                  catch (e) { flashErr(e, 'Could not enable MFA'); }
                }}
                disabled={mfaCode.length !== 6}
                className="px-4 py-2 bg-blue-600 text-white text-sm font-medium rounded-md hover:bg-blue-700 disabled:opacity-60">
                Enable
              </button>
            </div>
          </div>
        )}

        {user.mfa_enabled && (
          <div className="flex gap-2 items-center">
            <input type="password" value={disablePassword} onChange={(e) => setDisablePassword(e.target.value)}
              placeholder="Current password" className="px-3 py-2 border border-gray-300 rounded-md text-sm outline-none focus:ring-2 focus:ring-blue-500" />
            <button
              onClick={async () => {
                try { await v2MfaDisable(disablePassword); flash('Two-factor authentication disabled.'); setDisablePassword(''); await load(); }
                catch (e) { flashErr(e, 'Could not disable MFA'); }
              }}
              className="px-4 py-2 border border-red-200 text-red-600 text-sm font-medium rounded-md hover:bg-red-50">
              Disable MFA
            </button>
          </div>
        )}
      </div>

      {/* Phone verification */}
      <div className="bg-white rounded-xl border border-gray-200 p-6">
        <h2 className="font-semibold text-gray-900 mb-3 flex items-center gap-2">
          <Smartphone className="h-4 w-4 text-gray-400" /> Phone verification
        </h2>
        {user.phone_verified ? (
          <p className="text-sm text-green-600">{user.phone} is verified ✓</p>
        ) : (
          <div className="flex flex-wrap gap-2 items-center">
            <input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+1 555 000 0000"
              className="px-3 py-2 border border-gray-300 rounded-md text-sm outline-none focus:ring-2 focus:ring-blue-500" />
            <button
              onClick={async () => {
                try { await v2SendPhoneCode(phone); setPhoneSent(true); flash('Verification code sent by SMS.'); }
                catch (e) { flashErr(e, 'Could not send code'); }
              }}
              className="px-4 py-2 bg-blue-600 text-white text-sm font-medium rounded-md hover:bg-blue-700">
              Send code
            </button>
            {phoneSent && (
              <>
                <input value={phoneCode} onChange={(e) => setPhoneCode(e.target.value.replace(/\D/g, ''))} maxLength={6}
                  placeholder="000000" className="px-3 py-2 border border-gray-300 rounded-md text-sm w-28 tracking-widest outline-none focus:ring-2 focus:ring-blue-500" />
                <button
                  onClick={async () => {
                    try { await v2VerifyPhoneCode(phoneCode); flash('Phone verified.'); await load(); }
                    catch (e) { flashErr(e, 'Invalid code'); }
                  }}
                  className="px-4 py-2 border border-blue-200 text-blue-600 text-sm font-medium rounded-md hover:bg-blue-50">
                  Verify
                </button>
              </>
            )}
          </div>
        )}
      </div>

      {/* Sessions */}
      <div className="bg-white rounded-xl border border-gray-200 p-6">
        <div className="flex items-center justify-between mb-3">
          <h2 className="font-semibold text-gray-900 flex items-center gap-2">
            <Monitor className="h-4 w-4 text-gray-400" /> Active sessions
          </h2>
          <button
            onClick={async () => {
              try { await v2RevokeOtherSessions(); flash('Other sessions signed out.'); await load(); }
              catch (e) { flashErr(e, 'Could not revoke sessions'); }
            }}
            className="text-sm text-red-600 hover:underline">
            Sign out all others
          </button>
        </div>
        <div className="space-y-2">
          {sessions.map((s) => (
            <div key={s.id} className="flex items-center justify-between border border-gray-100 rounded-md px-3 py-2 text-sm">
              <div className="min-w-0">
                <div className="truncate font-medium text-gray-900">
                  {s.user_agent || 'Unknown device'}
                  {s.id === currentSessionId && <span className="ml-2 text-xs text-blue-600">this device</span>}
                </div>
                <div className="text-xs text-gray-500">
                  {s.ip_address || '?'} · since {new Date(s.created_at).toLocaleString()}
                </div>
              </div>
              {s.id !== currentSessionId && (
                <button
                  onClick={async () => {
                    try { await v2RevokeSession(s.id); await load(); }
                    catch (e) { flashErr(e, 'Could not revoke session'); }
                  }}
                  className="ml-3 flex items-center gap-1 text-xs text-red-600 hover:underline shrink-0">
                  <LogOut className="h-3 w-3" /> Revoke
                </button>
              )}
            </div>
          ))}
          {sessions.length === 0 && <p className="text-sm text-gray-500">No active sessions.</p>}
        </div>
      </div>

      <button
        onClick={async () => { try { await v2Logout(); } catch { /* ignore */ } clearAuth(); navigate('/login'); }}
        className="flex items-center gap-2 text-sm text-red-600 hover:underline">
        <LogOut className="h-4 w-4" /> Sign out of NetBill account
      </button>
    </div>
  );
}
