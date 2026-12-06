import Link from 'next/link'
import { Navbar } from '@/components/layout/Navbar'
import { Footer } from '@/components/layout/Footer'
import { SkipLink } from '@/components/layout/SkipLink'

export default function AcceptableUse() {
  return (
    <>
      <SkipLink />
      <Navbar />
      <main className="max-w-7xl mx-auto px-6 sm:px-8 lg:px-12 py-12">
        <div className="text-center mb-12">
          <h1 className="text-2xl font-bold text-gray-900">Acceptable Use Policy</h1>
          <p className="text-gray-600">Last updated: December 2026</p>
        </div>
        <div className="bg-white rounded-xl shadow border border-gray-200 p-8 prose text-gray-600">
          <h2 className="text-lg font-bold text-gray-900 mb-2">1. Acceptable Use</h2>
          <p>You agree not to use the Service for any unlawful purpose or in any manner that could damage, disable, overburden, or impair the Service.</p>
          <h2 className="mt-4">2. Prohibited Activities</h2>
          <p>You agree not to: (a) use the Service for any illegal purpose; (b) interfere with or disrupt the Service; (c) attempt to gain unauthorized access to any portion of the Service.</p>
          <h2 className="mt-4">3. Termination</h2>
          <p>We may terminate or suspend your account immediately, without prior notice or liability, for any reason whatsoever, including if you breach the Terms.</p>
        </div>
      </main>
      <Footer />
    </>
  )
}
