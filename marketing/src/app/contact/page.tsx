import Link from 'next/link'
import { Navbar } from '@/components/layout/Navbar'
import { Footer } from '@/components/layout/Footer'
import { SkipLink } from '@/components/layout/SkipLink'
import { BRAND } from '@/lib/brand'

export default function Contact() {
  return (
    <>
      <SkipLink />
      <Navbar />
      <main className="max-w-7xl mx-auto px-6 sm:px-8 lg:px-12 py-12">
        <div className="text-center mb-12">
          <h1 className="text-2xl font-bold text-gray-900">Contact Us</h1>
          <p className="text-gray-600">Have questions? We'd love to hear from you.</p>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-12">
          <div>
            <h3 className="text-lg font-bold text-gray-900 mb-4">Get in Touch</h3>
            <p className="text-gray-600 mb-4">
              Have questions about MikroTik billing? Want to discuss your specific setup?
              We'd love to hear from you.
            </p>
            <div className="space-y-4">
              <div className="flex items-start gap-3">
                <span className="text-gray-600">Email:</span>
                <a href="mailto:support@latencybill.com" className="text-blue-600 hover:text-blue-700 font-medium">
                  support@latencybill.com
                </a>
              </div>
              <div className="flex items-start gap-3">
                <span className="text-gray-600">WhatsApp:</span>
                <a href="https://wa.me/15551234567" className="text-green-600 font-medium hover:text-green-700">
                  +1 555 1234567
                </a>
              </div>
            </div>
          </div>
          <div className="bg-blue-50 rounded-xl p-6">
            <h3 className="text-lg font-bold text-gray-900 mb-4">Ready to get started?</h3>
            <p className="text-gray-600 mb-4">Sign up for free and start billing your customers in minutes.</p>
            <a href="/signup" className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-blue-600 text-white font-medium hover:bg-blue-700 transition-colors">
              Start free trial
            </a>
          </div>
        </div>
      </main>
      <Footer />
    </>
  )
}
