import Link from 'next/link'
import { Navbar } from '@/components/layout/Navbar'
import { Footer } from '@/components/layout/Footer'
import { SkipLink } from '@/components/layout/SkipLink'

export default function Terms() {
  return (
    <>
      <SkipLink />
      <Navbar />
      <main className="max-w-7xl mx-auto px-6 sm:px-8 lg:px-12 py-12">
        <div className="text-center mb-12">
          <h1 className="text-2xl font-bold text-gray-900">Terms of Service</h1>
          <p className="text-gray-600">Last updated: December 2026</p>
        </div>
        <div className="bg-white rounded-xl shadow border border-gray-200 p-8 prose text-gray-600">
          <h2>1. Acceptance of Terms</h2>
          <p>By accessing or using LatencyBill, you agree to these Terms of Service.</p>
          <h2 className="mt-4">2. Use of Service</h2>
          <p>You may use the Service only for lawful purposes and in accordance with these Terms.</p>
          <h2 className="mt-4">3. Limitation of Liability</h2>
          <p>LatencyBill shall not be liable for any indirect, incidental, or consequential damages arising from your use of the Service.</p>
          <h2 className="mt-4">4. Governing Law</h2>
          <p>These Terms shall be governed by and construed in accordance with the laws of the jurisdiction in which LatencyBill operates.</p>
        </div>
      </main>
      <Footer />
    </>
  )
}
