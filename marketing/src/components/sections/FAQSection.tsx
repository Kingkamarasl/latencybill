'use client'

import { ChevronDown } from 'lucide-react'

const FAQS = [
  {
    q: 'What is MikroTik billing?',
    a:
      'It is a RADIUS-based authentication, accounting, and billing platform for MikroTik routers. It handles hotspot and PPPoE authentication, prepaid vouchers, speed limiting, and customer invoicing from a single server.'
  },
  {
    q: 'Do I need special hardware?',
    a:
      'No. The billing server runs on any Linux server or VM with Docker. Your MikroTik router connects to it over RADIUS (UDP 1812/1813/3799).'
  },
  {
    q: 'Can I use my own branding?',
    a:
      'Yes. The captive portal and login pages support custom branding, including your logo, colors, and language.'
  },
  {
    q: 'Can I run multiple ISPs on one server?',
    a:
      'Yes. LatencyBill is multi-tenant. Each ISP gets its own customers, plans, branding, and payment gateway, fully isolated from other tenants.'
  },
  {
    q: 'What happens when a customer does not pay?',
    a:
      'The server suspends the customer automatically via RADIUS CoA (Change of Authorization). The MikroTik router disconnects them immediately—no manual intervention required.'
  },
  {
    q: 'Is my data safe?',
    answer: 'All customer credentials and router secrets are encrypted at rest with AES-256-GCM. All actions are logged in an immutable audit trail.'
  }
]

export function FAQSection() {
  return (
    <section className="bg-white py-16 lg:py-24 border-t border-gray-200 border-b border-gray-200">
      <div className="max-w-7xl mx-auto px-6 sm:px-8 lg:px-12">
        <div className="text-center mb-12">
          <h2 className="text-2xl font-bold text-gray-900">Frequently asked questions</h2>
          <p className="text-gray-600 mt-2">Everything you need to know about running your ISP billing.</p>
        </div>
        <div className="space-y-3">
          {FAQS.map((item, i) => (
            <div key={item.q} className="border border-gray-200 rounded-lg overflow-hidden">
              <button
                className="flex items-center justify-between w-full px-4 py-3 text-left bg-white text-gray-900 font-medium text-lg hover:bg-gray-50 transition-colors"
                onClick={() => {}}
              >
                {item.q}
                <ChevronDown className="h-4 w-4" />
              </button>
              <div className="border-t border-gray-200 bg-gray-50 px-4 py-3 text-sm text-gray-600">
                {item.a}
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  )
}
