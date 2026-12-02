import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { authLogin, setAuth } from '@/lib/api';
import { v2Login, v2LoginMfa } from '@/lib/api-v2';
import { Mail, Lock, Shield, Wifi, Smartphone } from 'lucide-react';

export default function Login() {
  const [mode, setMode] = useState<'netbill' | 'legacy'>('netbill');
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [mfaTicket, setMfaTicket] = useState<string | null>(null);
  const [mfaCode, setMfaCode] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const navigate = useNavigate();

  const handleLegacy = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError('');
    try {
      const res = await authLogin(username, password);
      setAuth(res.data.user, res.data.token);
      navigate('/dashboard');
    } catch (err: any) {
      setError(err.response?.data?.error || 'Invalid credentials');
    } finally {
      setLoading(false);
    }
  };

  const handleNetbill = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError('');
    try {
      const res = await v2Login(email, password);
      if (res.data.mfaRequired) {
        setMfaTicket(res.data.loginTicket);
        return;
      }
      setAuth(res.data.user as any, res.data.token);
      navigate('/onboarding');
    } catch (err: any) {
      setError(err.response?.data?.error || 'Invalid credentials');
    } finally {
      setLoading(false);
    }
  };

  const handleMfa = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError('');
    try {
      const res = await v2LoginMfa(mfaTicket!, mfaCode);
      setAuth(res.data.user as any, res.data.token);
      navigate('/onboarding');
    } catch (err: any) {
      setError(err.response?.data?.error || 'Invalid verification code');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-gray-50 px-4">
      <div className="w-full max-w-md">
        <div className="bg-white p-8 rounded-xl shadow-lg border border-gray-200">
          <div className="flex items-center gap-2 mb-6">
            <Wifi className="h-6 w-6 text-blue-600" />
            <span className="text-xl font-bold text-gray-900">NetBill</span>
          </div>

          {mfaTicket ? (
            <>
              <h2 className="text-2xl font-bold text-gray-900 mb-2">Two-factor authentication</h2>
              <p className="text-gray-600 mb-6 text-sm">Enter the 6-digit code from your authenticator app.</p>
              {error && (
                <div className="mb-4 p-3 rounded-md bg-red-50 text-red-600 text-sm border border-red-100">{error}</div>
              )}
              <form onSubmit={handleMfa} className="space-y-4">
                <div className="relative">
                  <Smartphone className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 h-4 w-4" />
                  <input
                    autoFocus
                    inputMode="numeric"
                    pattern="\d{6}"
                    maxLength={6}
                    className="w-full pl-9 pr-3 py-2 border border-gray-300 rounded-md focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none tracking-widest"
                    value={mfaCode}
                    onChange={(e) => setMfaCode(e.target.value.replace(/\D/g, ''))}
                    placeholder="000000"
                  />
                </div>
                <button type="submit" disabled={loading || mfaCode.length !== 6}
                  className="w-full bg-blue-600 text-white py-2.5 rounded-md font-medium hover:bg-blue-700 disabled:opacity-60 transition-colors">
                  {loading ? 'Verifying...' : 'Verify'}
                </button>
                <button type="button" onClick={() => { setMfaTicket(null); setError(''); }}
                  className="w-full text-sm text-gray-500 hover:text-gray-700">
                  Back to login
                </button>
              </form>
            </>
          ) : (
            <>
              <div className="flex rounded-lg border border-gray-200 p-1 mb-6 text-sm">
                <button
                  onClick={() => { setMode('netbill'); setError(''); }}
                  className={`flex-1 py-1.5 rounded-md font-medium transition-colors ${mode === 'netbill' ? 'bg-blue-50 text-blue-600' : 'text-gray-500 hover:text-gray-700'}`}
                >
                  NetBill account
                </button>
                <button
                  onClick={() => { setMode('legacy'); setError(''); }}
                  className={`flex-1 py-1.5 rounded-md font-medium transition-colors ${mode === 'legacy' ? 'bg-blue-50 text-blue-600' : 'text-gray-500 hover:text-gray-700'}`}
                >
                  Staff (legacy)
                </button>
              </div>

              <h2 className="text-2xl font-bold text-gray-900 mb-2">Sign in</h2>
              <p className="text-gray-600 mb-6 text-sm">
                {mode === 'netbill'
                  ? 'Use the email address you signed up with.'
                  : 'Legacy username login for existing staff accounts.'}
              </p>

              {error && (
                <div className="mb-4 p-3 rounded-md bg-red-50 text-red-600 text-sm border border-red-100">
                  {error}
                </div>
              )}

              {mode === 'netbill' ? (
                <form onSubmit={handleNetbill} className="space-y-4">
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Email</label>
                    <div className="relative">
                      <Mail className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 h-4 w-4" />
                      <input
                        type="email"
                        className="w-full pl-9 pr-3 py-2 border border-gray-300 rounded-md focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        placeholder="you@yourisp.com"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Password</label>
                    <div className="relative">
                      <Lock className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 h-4 w-4" />
                      <input
                        type="password"
                        className="w-full pl-9 pr-3 py-2 border border-gray-300 rounded-md focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder="••••••••"
                      />
                    </div>
                  </div>
                  <button
                    type="submit"
                    disabled={loading}
                    className="w-full bg-blue-600 text-white py-2.5 rounded-md font-medium hover:bg-blue-700 disabled:opacity-60 transition-colors"
                  >
                    {loading ? 'Signing in...' : 'Sign in'}
                  </button>
                  <div className="flex items-center justify-between text-sm">
                    <Link to="/forgot-password" className="text-gray-500 hover:text-gray-700">Forgot password?</Link>
                    <Link to="/signup" className="text-blue-600 hover:underline">Create account</Link>
                  </div>
                </form>
              ) : (
                <form onSubmit={handleLegacy} className="space-y-4">
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Username</label>
                    <div className="relative">
                      <Shield className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 h-4 w-4" />
                      <input
                        type="text"
                        className="w-full pl-9 pr-3 py-2 border border-gray-300 rounded-md focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none"
                        value={username}
                        onChange={(e) => setUsername(e.target.value)}
                        placeholder="admin"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Password</label>
                    <div className="relative">
                      <Lock className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 h-4 w-4" />
                      <input
                        type="password"
                        className="w-full pl-9 pr-3 py-2 border border-gray-300 rounded-md focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder="••••••••"
                      />
                    </div>
                  </div>
                  <button
                    type="submit"
                    disabled={loading}
                    className="w-full bg-blue-600 text-white py-2.5 rounded-md font-medium hover:bg-blue-700 disabled:opacity-60 transition-colors"
                  >
                    {loading ? 'Signing in...' : 'Sign in'}
                  </button>
                </form>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
