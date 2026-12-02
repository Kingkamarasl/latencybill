import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { v2VerifyEmail } from '@/lib/api-v2';
import { CheckCircle2, XCircle, Loader2 } from 'lucide-react';

export default function VerifyEmail() {
  const [params] = useSearchParams();
  const token = params.get('token') || '';
  const [state, setState] = useState<'loading' | 'ok' | 'error'>('loading');
  const [message, setMessage] = useState('');

  useEffect(() => {
    if (!token) {
      setState('error');
      setMessage('Missing verification token.');
      return;
    }
    v2VerifyEmail(token)
      .then(() => setState('ok'))
      .catch((err) => {
        setState('error');
        setMessage(err.response?.data?.error || 'Verification failed.');
      });
  }, [token]);

  return (
    <div className="min-h-screen flex items-center justify-center bg-gray-50 px-4">
      <div className="w-full max-w-md bg-white p-8 rounded-xl shadow-lg border border-gray-200 text-center">
        {state === 'loading' && <Loader2 className="h-12 w-12 text-blue-500 mx-auto mb-4 animate-spin" />}
        {state === 'ok' && <CheckCircle2 className="h-12 w-12 text-green-500 mx-auto mb-4" />}
        {state === 'error' && <XCircle className="h-12 w-12 text-red-500 mx-auto mb-4" />}
        <h2 className="text-xl font-bold text-gray-900 mb-2">
          {state === 'ok' ? 'Email verified!' : state === 'error' ? 'Verification failed' : 'Verifying...'}
        </h2>
        <p className="text-gray-600 text-sm mb-6">
          {state === 'ok'
            ? 'Your workspace is active — you can now sign in and start onboarding.'
            : message || 'Please wait...'}
        </p>
        {state === 'ok' && (
          <Link to="/login" className="inline-block bg-blue-600 text-white px-6 py-2.5 rounded-md font-medium hover:bg-blue-700">
            Sign in
          </Link>
        )}
        {state === 'error' && (
          <Link to="/login" className="text-sm text-blue-600 hover:underline">Back to sign in</Link>
        )}
      </div>
    </div>
  );
}
