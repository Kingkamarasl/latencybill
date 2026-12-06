'use client'

import { Wifi, CreditCard, Users, CreditCard as CreditCardIcon } from 'lucide-react'

const capability = {
  title: 'Everything a WISP needs',
  subtitle: 'Built for ISPs, from a single router to hundreds.',
  features: [
    {
      icon: Wifi,
      title: 'RADIUS Auth & Accounting',
      description: 'Hotspot and PPPoE users authenticate against your billing server.'
    },
    {
      icon: TicketIcon,
      title: 'Prepaid Vouchers',
      description: 'Printable scratch cards customers redeem for instant access.'
    },
    {
      icon: ShieldCheck,
      title: 'Auto-Suspend',
      description: 'Unpaid customers are disconnected automatically via RADIUS CoA.'
    },
    {
      icon: Users,
      title: 'Multi-Tenant',
      description: 'Run many ISPs on one platform with separate branding and plans.'
    }
  ]
}

export function CapabilityStrip() {
  return (
    <section className="bg-white border-t border-gray-200 border-b border-gray-200 py-12">
      <div className="max-w-7xl mx-auto px-6 sm:px-8 lg:px-12">
        <div className="text-center mb-12">
          <h2 className="text-2xl font-bold text-gray-900">{capability.heading}</h2>
          <p className="text-gray-600 mt-2">{capability.subtitle}</p>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
          {capability.features.map((feature, i) => (
            <div key={feature.title} className="p-6 rounded-xl border border-gray-200 bg-white hover:border-blue-200 transition-colors">
              <div className="w-10 h-10 rounded-lg bg-blue-50 flex items-center justify-center mb-4">
                <feature.icon className="h-5 w-5 text-blue-600" />
              </div>
              <h3 className="text-lg font-bold text-gray-900 mb-2">{feature.title}</h3>
              <p className="text-sm text-gray-600">{feature.description}</p>
            </div>
          )}
        </div>
      </div>
    </section>
  )
}
