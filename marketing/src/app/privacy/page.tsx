import Link from 'next/link'
import { Navbar } from '@/components/layout/Navbar'
import { Footer } from '@/components/layout/Footer'
import { SkipLink } from '@/components/layout/SkipLink'

export default function Privacy() {
  return (
    <>
      <SkipLink />
      <Navbar />
      <main className="max-w-7xl mx-auto px-6 sm:px-8 lg:px-12 py-12">
        <div className="text-center mb-12">
          <h1 className="text-2xl font-bold text-gray-900">Privacy Policy</h1>
          <p className="text-gray-600">Last updated: December 2026</p>
        </div>
        <div className="bg-white rounded-xl shadow border border-gray-200 p-8 prose text-gray-600">
          <h2 className="text-lg font-bold text-gray-900 mb-2">1. Information We Collect</h2>
          <p>We collect information you provide directly to us, such as when you register for an account, contact us, or use our services.</p>
          <h2 className="mt-4">2. How We Use Your Information</h2>
          <p>We use your information to provide, maintain, and improve our Services, communicate with you, and protect our services.</p>
          <h2 className="mt-4">3. Data Security</h2>
          <p>We implement appropriate security measures to protect your personal information against unauthorized access, disclosure, alteration, or destruction.</p>
          <h2 className="mt-4">4. Your Rights</h2>
          <p>You may contact us at support@latencybill.com to request access to, correction of, or deletion of your personal information.</p>
        </div>
      </main>
      <Footer />
    </>
  )
}
