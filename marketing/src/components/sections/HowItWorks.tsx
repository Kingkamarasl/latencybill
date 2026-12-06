'use client'

import Link from 'next/link'
import { Rocket, Router, Cube, ShieldCheck } from 'lucide-react'

const steps = [
  {
    number: '01',
    icon: Rocket,
    title: 'Install the billing server',
    description: 'Run the billing server on any Linux server or VM. One Docker command gets you started.'
  },
  {
    number: '02',
    icon: Router,
    title: 'Paste one script to your router',
    description: 'Copy a single RouterOS script from the dashboard and paste it into your MikroTik terminal. It configures RADIUS, hotspot profile, and firewall rules automatically.'
  },
  {
    number: '03',
    icon: ShieldCheck,
    title: 'Customers connect and pay',
    description: 'Users connect to your hotspot, see a custom captive portal, and pay with a voucher or online payment. You see usage in real time.'
  }
]

export function HowItWorks() {
  return (
    <section className="bg-gray-50 py-16 lg:py-24">
      <div className="max-w-7xl mx-auto px-6 sm:px-8 lg:px-12">
        <div className="text-center mb-12">
          <h2 className="text-2xl font-bold text-gray-900">How it works</h2>
          <p className="text-gray-600 mt-2">
            Connect your MikroTik router in three steps. No networking degree required.
          </p>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-8">
          {steps.map((step) => (
            <div key={step.number} className="flex flex-col items-start gap-4">
              <div className="flex items-center gap-2 w-auto mb-4">
                <div className="w-8 h-8 rounded-lg bg-blue-50 flex items-center justify-center">
                  <step.icon className="h-5 w-5 text-blue-600" />
                </div>
                <span className="text-sm font-semibold text-blue-600">{step.number}</span>
              </div>
              <h3 className="text-lg font-bold text-gray-900 mb-2">{step.title}</h3>
              <p className="text-sm text-gray-600">{step.description}</p>
            </div>
          )}
        </div>
      </div>
    </section>
  )
}
