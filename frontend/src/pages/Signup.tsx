import { useState } from 'react';
import { Link } from 'react-router-dom';
import { v2Signup, v2ResendVerification } from '@/lib/api-v2';
import { Wifi, MailCheck } from 'lucide-react';

export default function Signup() {
  const [form, setForm] = useState({
    businessName: '', fullName: '', email: '', phone: '', country: '', password: '', confirm: '',
  });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  const [resent, setResent] = useState(false);

  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (form.password !== form.confirm) {
      setError('Passwords do not match');
      return;
    }
    setLoading(true);
    try {
      await v2Signup({
        businessName: form.businessName,
        email: form.email,
        fullName: form.fullName,
        password: form.password,
        phone: form.phone || undefined,
        country: form.country || undefined,
      });
      setDone(true);
    } catch (err: any) {
      setError(err.response?.data?.error || 'Signup failed. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  const resend = async () => {
    try {
      await v2ResendVerification(form.email);
      setResent(true);
    } catch {
      /* silent */
    }
  };

  if (done) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50 px-4">
        <div className="w-full max-w-md bg-white p-8 rounded-xl shadow-lg border border-gray-200 text-center">
          <MailCheck className="h-12 w-12 text-green-500 mx-auto mb-4" />
          <h2 className="text-xl font-bold text-gray-900 mb-2">Check your email</h2>
          <p className="text-gray-600 text-sm mb-6">
            We sent a verification link to <strong>{form.email}</strong>.
            Your 14-day trial starts as soon as you verify it.
          </p>
          <button
            onClick={resend}
            disabled={resent}
            className="text-sm text-blue-600 hover:underline disabled:text-gray-400"
          >
            {resent ? 'Verification email resent' : 'Resend verification email'}
          </button>
          <div className="mt-6 pt-6 border-t border-gray-200">
            <Link to="/login" className="text-sm text-blue-600 hover:underline">Back to sign in</Link>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-gray-50 px-4 py-8">
      <div className="w-full max-w-md">
        <div className="bg-white p-8 rounded-xl shadow-lg border border-gray-200">
          <div className="flex items-center gap-2 mb-6">
            <Wifi className="h-6 w-6 text-blue-600" />
            <span className="text-xl font-bold text-gray-900">NetBill</span>
          </div>
          <h2 className="text-2xl font-bold text-gray-900 mb-1">Start your free trial</h2>
          <p className="text-gray-600 text-sm mb-6">14 days free. No credit card required.</p>

          {error && (
            <div className="mb-4 p-3 rounded-md bg-red-50 text-red-600 text-sm border border-red-100">
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Business name *</label>
              <input required value={form.businessName} onChange={set('businessName')} placeholder="Acme ISP Ltd"
                className="w-full px-3 py-2 border border-gray-300 rounded-md focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none" />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Your full name *</label>
              <input required value={form.fullName} onChange={set('fullName')} placeholder="Jane Doe"
                className="w-full px-3 py-2 border border-gray-300 rounded-md focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none" />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Email *</label>
              <input required type="email" value={form.email} onChange={set('email')} placeholder="jane@acmeisp.com"
                className="w-full px-3 py-2 border border-gray-300 rounded-md focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none" />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Phone</label>
                <input value={form.phone} onChange={set('phone')} placeholder="+1 555 000 0000"
                  className="w-full px-3 py-2 border border-gray-300 rounded-md focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none" />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Country</label>
                <input value={form.country} onChange={set('country')} placeholder="US"
                  className="w-full px-3 py-2 border border-gray-300 rounded-md focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none" />
              </div>
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Password *</label>
              <input required type="password" value={form.password} onChange={set('password')} placeholder="Min 10 chars, letters + digits"
                className="w-full px-3 py-2 border border-gray-300 rounded-md focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none" />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Confirm password *</label>
              <input required type="password" value={form.confirm} onChange={set('confirm')}
                className="w-full px-3 py-2 border border-gray-300 rounded-md focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none" />
            </div>
            <button type="submit" disabled={loading}
              className="w-full bg-blue-600 text-white py-2.5 rounded-md font-medium hover:bg-blue-700 disabled:opacity-60 transition-colors">
              {loading ? 'Creating your workspace...' : 'Create account'}
            </button>
          </form>

          <div className="mt-6 pt-6 border-t border-gray-200 text-center text-sm text-gray-600">
            Already have an account?{' '}
            <Link to="/login" className="text-blue-600 hover:underline">Sign in</Link>
          </div>
        </div>
      </div>
    </div>
  );
}
