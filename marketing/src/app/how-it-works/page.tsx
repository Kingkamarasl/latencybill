import Link from 'next/link'
import { Navbar } from '@/components/layout/Navbar'
import { Footer } from '@/components/layout/Footer'
import { SkipLink } from '@/components/layout/SkipLink'

const steps = [
  {
    number: '01',
    icon: '🖥️',
    title: 'Install the billing server',
    description: 'Run the billing server on any Linux server or VM. One Docker command gets you started.'
  },
  {
    number: '02',
    icon: '📋',
    title: 'Paste one script to your router',
    description: 'Copy a single RouterOS script from the dashboard and paste it into your MikroTik terminal.'
  },
  {
    number: '03',
    icon: '📶',
    title: 'Customers connect and pay',
    description: 'Users connect to your hotspot, see a captive portal, and pay with a voucher or online payment.'
  }
]

export default function HowItWorks() {
  return (
    <>
      <SkipLink />
      <Navbar />
      <main className="max-w-7xl mx-auto px-6 sm:px-8 lg:px-12 py-12">
        <div className="text-center mb-12">
          <h1 className="text-2xl font-bold text-gray-900">How it works</h1>
          <p className="text-gray-600">Connect your MikroTik router in three steps.</p>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          {steps.map((step) => (
            <div key={step.number} className="bg-white p-6 rounded-xl shadow border border-gray-200">
              <div className="flex items-center gap-2 mb-4">
                <span className="w-8 h-8 rounded-lg bg-blue-50 flex items-center justify-center text-blue-600 font-bold">
                  {step.number}
                </span>
                <span className="text-sm font-semibold text-gray-600">{step.title}</span>
              </div>
              <p className="text-sm text-gray-600">{step.description}</p>
            </div>
          ))}
        </div>
      </main>
      <Footer />
    </>
  )
}
