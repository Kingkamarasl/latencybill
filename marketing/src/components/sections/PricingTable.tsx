'use client'

import { PLANS, formatPriceMonthly, formatPriceYearly } from '@/lib/pricing'

export function PricingTable() {
  return (
    <section className="bg-white py-16 lg:py-24 border-t border-gray-200 border-b border-gray-200">
      <div className="max-w-7xl mx-auto px-6 sm:px-8 lg:px-12">
        <div className="text-center mb-12">
          <h2 className="text-2xl font-bold text-gray-900">Simple, transparent pricing</h2>
          <p className="text-gray-600 mt-2">
            One price per ISP. No per-customer fees. Upgrade or cancel anytime.
          </p>
        </div>
        <div className="flex justify-center mb-8">
          <div className="inline-flex rounded-lg border border-gray-200">
            <button
              className="px-3 py-1.5 text-sm font-medium rounded-l-md bg-white text-gray-900 hover:text-gray-900 focus:ring-0"
            >
              Monthly
            </button>
            <button
              className="px-3 py-1.5 text-sm font-medium rounded-r-md bg-blue-600 text-white focus:ring-0"
            >
              Yearly
            </button>
          </div>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          {PLANS.map((plan) => (
            <div key={plan.id} className={`rounded-xl border border-gray-200 p-8 ${plan.popular ? 'border-blue-600 bg-blue-50 shadow-sm' : 'bg-white hover:border-blue-50 transition-colors'}`}>
              {plan.popular && (
                <div className="mx-auto -mt-4 inline-flex items-center gap-1 px-2 py-1 rounded-md bg-blue-600 text-white text-xs font-semibold">
                  <span className="relative z-10">Most popular</span>
                </div>
              )}
              <h3 className="text-lg font-bold text-gray-900 mb-2">{plan.name}</h3>
              <p className="text-sm text-gray-600 mb-4">{plan.description}</p>
              <div className="flex items-baseline gap-1 mb-6">
                <span className="text-3xl font-bold text-gray-900">${plan.priceMonthly.toFixed(0)}</span>
                <span className="text-sm text-gray-600">{/month}</span>
              </div>
              <p className="text-xs text-gray-500 mb-6">{plan.speedDownload} / {plan.speedUpload}</p>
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
              <a href="/signup" className={`block w-full py-3 rounded-lg font-medium ${plan.popular ? 'bg-blue-600 text-white hover:bg-blue-700' : 'bg-white text-gray-900 border border-gray-300 hover:bg-gray-50'}`}>
                {plan.popular ? 'Get started' : 'Get started'}
              </a>
            </div>
          )}
        </div>
      </div>
    </section>
  )
}
