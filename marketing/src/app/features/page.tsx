import Link from 'next/link'
import { Navbar } from '@/components/layout/Navbar'
import { Footer } from '@/components/layout/Footer'
import { SkipLink } from '@/components/layout/SkipLink'
import { Wifi } from 'lucide-react'
import { BRAND } from '@/lib/brand'

const features = [
  {
    icon: 'wifi',
    title: 'RADIUS Auth & Accounting',
    description: 'Hotspot and PPPoE users authenticate against your billing server with real-time usage tracking.'
  },
  {
    icon: 'credit-card',
    title: 'Prepaid Vouchers',
    description: 'Printable scratch cards customers redeem for instant access - no account needed.'
  },
  {
    icon: 'shield-check',
    title: 'Auto-Suspend',
    description: 'Unpaid or expired customers are disconnected automatically via RADIUS CoA - no manual work.'
  },
  {
    icon: 'users',
    title: 'Multi-Tenant',
    description: 'Run many ISPs on one platform with separate customers, plans, branding, and payment gateways per tenant.'
  },
  {
    icon: 'router',
    title: 'Router Auto-Provisioning',
    description: 'Routers phone home on first boot and configure themselves - no manual setup required.'
  },
  {
    icon: 'shield-check',
    title: 'Remote Management',
    description: 'Remote Winbox/WebFig sessions, config snapshots with diff/restore, and network alerts.'
  }
]

export default function Features() {
  return (
    <>
      <SkipLink />
      <Navbar />
      <main className="max-w-7xl mx-auto px-6 sm:px-8 lg:px-12 py-12">
        <div className="text-center mb-12">
          <h1 className="text-3xl font-bold text-gray-900">Features</h1>
          <p className="text-gray-600 mt-2">Everything an ISP needs to run and grow.</p>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {features.map((f, i) => (
            <div key={f.title} className="bg-white p-6 rounded-xl shadow border border-gray-200 hover:border-blue-200 transition-colors">
              <div className="flex items-center gap-2 mb-3">
                <span className="w-8 h-8 rounded-lg bg-blue-50 flex items-center justify-center">
                  <Wifi />
                </div>
                <span className="text-sm font-semibold text-gray-900">{f.title}</span>
              </div>
              <p className="text-sm text-gray-600">{f.description}</p>
            </div>
          ))}
        </div>
      </main>
      <Footer />
    </>
  )
}
