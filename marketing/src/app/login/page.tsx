import Link from 'next/link'
import { Navbar } from '@/components/layout/Navbar'
import { Footer } from '@/components/layout/Footer'
import { SkipLink } from '@/components/layout/SkipLink'
import { BRAND } from '@/lib/brand'

export default function Login() {
  return (
    <>
      <SkipLink />
      <Navbar />
      <main className="max-w-md mx-auto px-6 sm:px-8 lg:px-12 py-12">
        <div className="bg-white rounded-xl shadow border border-gray-200 p-8">
          <div className="flex items-center gap-2 mb-6">
            <span className="text-xl font-bold text-gray-900">{BRAND.name}</span>
          </div>
          <h2 className="text-xl font-bold text-gray-900 mb-2">Sign In</h2>
          <p className="text-gray-600 text-sm mb-6">Welcome back. Please sign in to your account.</p>
          <form className="space-y-4">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">
                Email Address
              </label>
              <input
                type="email"
                className="w-full px-3 py-2 border border-gray-300 rounded-md focus:ring-2 focus:ring-blue-500 outline-none"
                placeholder="you@yourisp.com"
                required
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">
                Password
              </label>
              <input
                type="password"
                className="w-full px-3 py-2 border border-gray-300 rounded-md focus:ring-2 focus:ring-blue-500 outline-none"
                placeholder="••••••••"
                required
              />
            </div>
            <div className="flex justify-end">
              <a
                href="/forgot-password"
                className="text-sm text-blue-600 hover:text-blue-700"
              >
                Forgot password?
              </a>
            </div>
            <button
              type="submit"
              className="w-full bg-blue-600 text-white py-2.5 rounded-lg font-medium hover:bg-blue-700 transition-colors"
            >
              Sign In
            </button>
          </form>
          <div className="mt-6 text-center text-sm text-gray-600">
            Don't have an account?{' '}
            <Link href="/signup" className="text-blue-600 hover:underline">
              Create account
            </Link>
          </div>
        </div>
      </main>
      <Footer />
    </>
  )
}
