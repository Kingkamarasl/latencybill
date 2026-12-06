import Link from 'next/link'
import { Navbar } from '@/components/layout/Navbar'
import { Footer } from '@/components/layout/Footer'
import { SkipLink } from '@/components/layout/SkipLink'

export default function CookiePolicy() {
  return (
    <>
      <SkipLink />
      <Navbar />
      <main className="max-w-7xl mx-auto px-6 sm:px-8 lg:px-12 py-12">
        <div className="text-center mb-12">
          <h1 className="text-2xl font-bold text-gray-900">Cookie Policy</h1>
          <p className="text-gray-600">Last updated: December 2026</p>
        </div>
        <div className="bg-white rounded-xl shadow border border-gray-200 p-8 prose text-gray-600">
          <p>We use cookies to improve your experience on our website and to analyze traffic. By continuing to use this site, you consent to our use of cookies.</p>
          <h2 className="mt-4">1. What Are Cookies?</h2>
          <p>Cookies are small text files placed on your device to store information about your visit.</p>
          <h2 className="mt-4">2. Types of Cookies We Use</h2>
          <p>We use essential cookies for site functionality and analytics cookies to understand how visitors interact with our site.</p>
          <h2 className="mt-4">3. Managing Cookies</h2>
          <p>You can control or disable cookies through your browser settings. Disabling cookies may affect site functionality.</p>
        </div>
      </main>
      <Footer />
    </>
  )
}
