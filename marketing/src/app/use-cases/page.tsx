import Link from 'next/link'
import { Navbar } from '@/components/layout/Navbar'
import { Footer } from '@/components/layout/Footer'
import { SkipLink } from '@/components/layout/SkipLink'

const useCases = [
  {
    title: 'WISP (Wireless ISP)',
    description: 'Rural ISPs using hotspot/PPPoE with RADIUS billing, vouchers, and auto-suspend.',
    icon: '📶'
  },
  {
    title: 'Hotel & Café Wi-Fi',
    description: 'Captive portal branding, time-based access, and guest Wi-Fi billing.',
    icon: '🏨'
  },
  {
    title: 'Campus Networks',
    description: 'School and campus networks with MAC authentication and usage quotas.',
    icon: '🎓'
  },
  {
    title: 'Reseller ISPs',
    description: 'Multi-tenant reseller wallets and commissions for sub-ISPs.',
    icon: '🏢'
  }
]

export default function UseCases() {
  return (
    <>
      <SkipLink />
      <Navbar />
      <main className="max-w-7xl mx-auto px-6 sm:px-8 lg:px-12 py-12">
        <div className="text-center mb-12">
          <h1 className="text-3xl font-bold text-gray-900">Use Cases</h1>
          <p className="text-gray-600">Who uses LatencyBill?</p>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
          {useCases.map((uc) => (
            <div key={uc.title} className="bg-white p-6 rounded-xl shadow border border-gray-200 hover:border-blue-200 transition-colors">
              <div className="w-10 h-10 rounded-lg bg-blue-50 flex items-center justify-center mb-4">
                <span className="text-xl">{uc.icon}</span>
              </div>
              <h3 className="text-lg font-bold text-gray-900 mb-2">{uc.title}</h3>
              <p className="text-sm text-gray-600">{uc.description}</p>
            </div>
          ))}
        </div>
      </main>
      <Footer />
    </>
  )
}
