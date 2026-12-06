import Link from 'next/link'
import { Navbar } from '@/components/layout/Navbar'
import { Footer } from '@/components/layout/Footer'
import { SkipLink } from '@/components/layout/SkipLink'

const plans = [
  {
    name: 'Starter',
    price: 29,
    currency: 'USD',
    description: 'For small ISPs getting started',
    features: ['Up to 100 customers', 'RADIUS auth & accounting', 'Hotspot & PPPoE', 'Basic reporting', 'Email support'],
    popular: false
  },
  {
    name: 'Growth',
    price: 79,
    currency: 'USD',
    description: 'For growing ISPs with multiple routers',
    features: ['Up to 500 customers', 'Prepaid vouchers', 'Auto-suspend on expiry', 'Rate limiting', 'MAC authentication', 'Priority support'],
    popular: true
  },
  {
    name: 'Enterprise',
    price: 199,
    currency: 'USD',
    description: 'For large ISPs with multiple routers',
    features: ['Unlimited customers', 'Multi-tenant support', 'Reseller wallets & commissions', 'Custom branding', 'Priority support', 'SLA guarantee']
  }
]

export default function Pricing() {
  return (
    <>
      <SkipLink />
      <Navbar />
      <main className="max-w-7xl mx-auto px-6 sm:px-8 lg:px-12 py-12">
        <div className="text-center mb-12">
          <h1 className="text-3xl font-bold text-gray-900">Simple, transparent pricing</h1>
          <p className="text-gray-600 mt-2">One price per ISP. No per-customer fees. Upgrade or cancel anytime.</p>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          {plans.map((plan) => (
            <div key={plan.name} className={`bg-white p-6 rounded-xl shadow border border-gray-200 ${plan.popular ? 'border-blue-600 bg-blue-50' : ''}`}>
              <h3 className="text-lg font-bold text-gray-900">{plan.name}</h3>
              <p className="text-sm text-gray-600 mb-4">{plan.description}</p>
              <div className="flex items-baseline gap-1 mb-6">
                <span className="text-3xl font-bold text-gray-900">${plan.price}</span>
                <span className="text-sm text-gray-600">{plan.currency}</span>
                <span className="text-sm text-gray-400">/month</span>
              </div>
              <ul className="space-y-2 mb-6">
                {plan.features.map((f, i) => (
                  <li key={i} className="flex items-center gap-2 text-sm text-gray-600">
                    <span className="w-4 h-4 rounded bg-green-50 text-green-700 flex items-center justify-center">
                      ✓
                    </span>
                    {f}
                  </li>
                ))}
              </ul>
              <a href="/signup" className={`block w-full py-3 rounded-lg font-medium text-white border border-transparent ${
                plan.popular ? 'bg-blue-600 hover:bg-blue-700' : 'bg-white text-gray-900 border border-gray-300 hover:bg-gray-50'
              }`}>
                {plan.popular ? 'Get started' : 'Get started'}
              </a>
            </div>
          ))}
        </div>
      </main>
      <Footer />
    </>
  )
}
