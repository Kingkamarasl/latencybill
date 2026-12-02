import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { v2ForgotPassword, v2ResetPassword } from '@/lib/api-v2';
import { Wifi, MailCheck, KeyRound } from 'lucide-react';

export function ForgotPassword() {
  const [email, setEmail] = useState('');
  const [done, setDone] = useState(false);
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    try {
      await v2ForgotPassword(email);
      setDone(true); // server always answers — no account enumeration
    } catch {
      setDone(true);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-gray-50 px-4">
      <div className="w-full max-w-md bg-white p-8 rounded-xl shadow-lg border border-gray-200">
        <div className="flex items-center gap-2 mb-6">
          <Wifi className="h-6 w-6 text-blue-600" />
          <span className="text-xl font-bold text-gray-900">NetBill</span>
        </div>
        {done ? (
          <div className="text-center">
            <MailCheck className="h-12 w-12 text-green-500 mx-auto mb-4" />
            <h2 className="text-xl font-bold text-gray-900 mb-2">Check your email</h2>
            <p className="text-gray-600 text-sm mb-6">
              If an account exists for <strong>{email}</strong>, a password reset link is on its way
              (valid for 30 minutes).
            </p>
            <Link to="/login" className="text-sm text-blue-600 hover:underline">Back to sign in</Link>
          </div>
        ) : (
          <>
            <h2 className="text-2xl font-bold text-gray-900 mb-2">Forgot password</h2>
            <p className="text-gray-600 text-sm mb-6">Enter your account email and we'll send a reset link.</p>
            <form onSubmit={handleSubmit} className="space-y-4">
              <input required type="email" value={email} onChange={(e) => setEmail(e.target.value)}
                placeholder="you@yourisp.com"
                className="w-full px-3 py-2 border border-gray-300 rounded-md focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none" />
              <button type="submit" disabled={loading}
                className="w-full bg-blue-600 text-white py-2.5 rounded-md font-medium hover:bg-blue-700 disabled:opacity-60">
                {loading ? 'Sending...' : 'Send reset link'}
              </button>
            </form>
          </>
        )}
        <div className="mt-6 pt-6 border-t border-gray-200 text-center text-sm text-gray-600">
          <Link to="/login" className="text-blue-600 hover:underline">Back to sign in</Link>
        </div>
      </div>
    </div>
  );
}

export function ResetPassword() {
  const [params] = useSearchParams();
  const token = params.get('token') || '';
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (password !== confirm) {
      setError('Passwords do not match');
      return;
    }
    setLoading(true);
    try {
      await v2ResetPassword(token, password);
      setDone(true);
    } catch (err: any) {
      setError(err.response?.data?.error || 'Reset failed. The link may be expired.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-gray-50 px-4">
      <div className="w-full max-w-md bg-white p-8 rounded-xl shadow-lg border border-gray-200">
        <div className="flex items-center gap-2 mb-6">
          <KeyRound className="h-6 w-6 text-blue-600" />
          <span className="text-xl font-bold text-gray-900">NetBill</span>
        </div>
        {done ? (
          <div className="text-center">
            <h2 className="text-xl font-bold text-gray-900 mb-2">Password updated</h2>
            <p className="text-gray-600 text-sm mb-6">
              All other sessions were signed out. Sign in with your new password.
            </p>
            <Link to="/login" className="inline-block bg-blue-600 text-white px-6 py-2.5 rounded-md font-medium hover:bg-blue-700">
              Sign in
            </Link>
          </div>
        ) : (
          <>
            <h2 className="text-2xl font-bold text-gray-900 mb-2">Choose a new password</h2>
            {error && (
              <div className="mb-4 p-3 rounded-md bg-red-50 text-red-600 text-sm border border-red-100">{error}</div>
            )}
            <form onSubmit={handleSubmit} className="space-y-4">
              <input required type="password" value={password} onChange={(e) => setPassword(e.target.value)}
                placeholder="New password (min 10 chars, letters + digits)"
                className="w-full px-3 py-2 border border-gray-300 rounded-md focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none" />
              <input required type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)}
                placeholder="Confirm new password"
                className="w-full px-3 py-2 border border-gray-300 rounded-md focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none" />
              <button type="submit" disabled={loading || !token}
                className="w-full bg-blue-600 text-white py-2.5 rounded-md font-medium hover:bg-blue-700 disabled:opacity-60">
                {loading ? 'Updating...' : 'Update password'}
              </button>
              {!token && <p className="text-xs text-red-600">Missing reset token — open the link from your email.</p>}
            </form>
          </>
        )}
      </div>
    </div>
  );
}
