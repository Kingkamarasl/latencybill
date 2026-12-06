import Link from 'next/link'
import { Navbar } from '@/components/layout/Navbar'
import { Footer } from '@/components/layout/Footer'
import { SkipLink } from '@/components/layout/SkipLink'

export default function Security() {
  return (
    <>
      <SkipLink />
      <Navbar />
      <main className="max-w-7xl mx-auto px-6 sm:px-8 lg:px-12 py-12">
        <div className="text-center mb-12">
          <h1 className="text-2xl font-bold text-gray-900">Security</h1>
          <p className="text-gray-600">Security is foundational to our billing platform.</p>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          {[
            {
              title: 'Encrypted at Rest',
              desc: 'All customer credentials and router secrets are encrypted with AES-256-GCM.'
            },
            {
              title: 'JWT Authentication',
              desc: 'Secure, short-lived tokens for authentication with proper session management.'
            },
            {
              title: 'Audit Log',
              desc: 'Every action is logged in an immutable, tamper-evident audit trail.'
            }
          ].map((item, i) => (
            <div key={item.title} className="bg-white p-6 rounded-xl shadow border border-gray-200">
              <h3 className="text-lg font-bold text-gray-900 mb-2">{item.title}</h3>
              <p className="text-sm text-gray-600">{item.desc}</p>
            </div>
          ))}
        </div>
      </main>
      <Footer />
    </>
  )
}
