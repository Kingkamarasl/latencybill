import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { v2InviteInfo, v2AcceptInvite } from '@/lib/api-v2';
import { setAuth } from '@/lib/api';
import { Wifi, Loader2 } from 'lucide-react';

export default function AcceptInvite() {
  const [params] = useSearchParams();
  const token = params.get('token') || '';
  const navigate = useNavigate();
  const [info, setInfo] = useState<{ email: string; role: string; tenantName: string } | null>(null);
  const [loadError, setLoadError] = useState('');
  const [fullName, setFullName] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!token) {
      setLoadError('Missing invite token.');
      return;
    }
    v2InviteInfo(token)
      .then((res) => setInfo(res.data))
      .catch((err) => setLoadError(err.response?.data?.error || 'Invite not found or expired.'));
  }, [token]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (password !== confirm) {
      setError('Passwords do not match');
      return;
    }
    setLoading(true);
    try {
      const res = await v2AcceptInvite(token, fullName, password);
      setAuth(res.data.user as any, res.data.token);
      navigate('/onboarding');
    } catch (err: any) {
      setError(err.response?.data?.error || 'Could not accept the invite.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-gray-50 px-4 py-8">
      <div className="w-full max-w-md bg-white p-8 rounded-xl shadow-lg border border-gray-200">
        <div className="flex items-center gap-2 mb-6">
          <Wifi className="h-6 w-6 text-blue-600" />
          <span className="text-xl font-bold text-gray-900">NetBill</span>
        </div>

        {loadError && (
          <div className="text-center">
            <h2 className="text-xl font-bold text-gray-900 mb-2">Invite unavailable</h2>
            <p className="text-gray-600 text-sm mb-6">{loadError}</p>
            <Link to="/login" className="text-sm text-blue-600 hover:underline">Back to sign in</Link>
          </div>
        )}

        {!info && !loadError && (
          <div className="text-center py-8">
            <Loader2 className="h-8 w-8 text-blue-500 mx-auto animate-spin" />
          </div>
        )}

        {info && (
          <>
            <h2 className="text-2xl font-bold text-gray-900 mb-1">Join {info.tenantName}</h2>
            <p className="text-gray-600 text-sm mb-6">
              You were invited as <span className="font-medium text-gray-900">{info.role}</span>
              {' '}({info.email}). Create your password to accept.
            </p>
            {error && (
              <div className="mb-4 p-3 rounded-md bg-red-50 text-red-600 text-sm border border-red-100">{error}</div>
            )}
            <form onSubmit={handleSubmit} className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Full name</label>
                <input required value={fullName} onChange={(e) => setFullName(e.target.value)}
                  className="w-full px-3 py-2 border border-gray-300 rounded-md focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none" />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Password</label>
                <input required type="password" value={password} onChange={(e) => setPassword(e.target.value)}
                  placeholder="Min 10 chars, letters + digits"
                  className="w-full px-3 py-2 border border-gray-300 rounded-md focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none" />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Confirm password</label>
                <input required type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)}
                  className="w-full px-3 py-2 border border-gray-300 rounded-md focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none" />
              </div>
              <button type="submit" disabled={loading}
                className="w-full bg-blue-600 text-white py-2.5 rounded-md font-medium hover:bg-blue-700 disabled:opacity-60">
                {loading ? 'Accepting...' : 'Accept invite'}
              </button>
            </form>
          </>
        )}
      </div>
    </div>
  );
}
