'use client'

import Link from 'next/link'
import { BRAND } from '@/lib/brand'

export function Footer() {
  return (
    <footer className="border-t border-gray-200 bg-white py-8">
      <div className="max-w-7xl mx-auto px-6 sm:px-8 lg:px-12">
        <div className="flex flex-col md:flex-row justify-between gap-8">
          <div>
            <span className="text-xl font-bold text-gray-900">{BRAND.name}</span>
            <p className="mt-2 text-sm text-gray-600 max-w-[40ch]">
              Network billing for MikroTik routers. Hotspot, PPPoE, vouchers,
              and multi-tenant ISP management.
            </div>
          </div>
          <nav className="flex flex-col sm:flex-row gap-8">
            <div>
              <h4 className="text-sm font-bold text-gray-900 uppercase tracking-wider mb-3">
                Product
              </h4>
              <ul className="space-y-2">
                <li>
                  <Link href="/" className="text-sm text-gray-600 hover:text-blue-600 transition-colors">
                    Home
                  </Link>
                </li>
                <li>
                  <Link href="/features" className="text-sm text-gray-600 hover:text-blue-600 transition-colors">
                    Features
                  </Link>
                </li>
                <li>
                  <Link href="/how-it-works" className="text-sm text-gray-600 hover:text-blue-600 transition-colors">
                    How it works
                  </Link>
                </li>
                <li>
                  <Link href="/pricing" className="text-sm text-gray-600 hover:text-blue-600 transition-colors">
                    Pricing
                  </Link>
                </li>
              </ul>
            </div>
            <div>
              <h4 className="text-sm font-bold text-gray-900 uppercase tracking-wider mb-3">
                Company
              </h4>
              <ul className="space-y-2">
                <li>
                  <Link href="/about" className="text-sm text-gray-600 hover:text-blue-600 transition-colors">
                    About
                  </Link>
                </li>
                <li>
                  <Link href="/contact" className="text-sm text-gray-600 hover:text-blue-600 transition-colors">
                    Contact
                  </Link>
                </li>
                <li>
                  <Link href="/security" className="text-sm text-gray-600 hover:text-blue-600 transition-colors">
                    Security
                  </Link>
                </li>
              </ul>
            </div>
            <div>
              <h4 className="text-sm font-bold text-gray-900 uppercase tracking-wider mb-3">
                Legal
              </h4>
              <ul className="space-y-2">
                <li>
                  <Link href="/terms" className="text-sm text-gray-600 hover:text-blue-600 transition-colors">
                    Terms
                  </Link>
                </li>
                <li>
                  <Link href="/privacy" className="text-sm text-gray-600 hover:text-blue-600 transition-colors">
                    Privacy
                  </Link>
                </li>
                <li>
                  <Link href="/acceptable-use" className="text-sm text-gray-600 hover:text-blue-600 transition-colors">
                    Acceptable Use
                  </Link>
                </li>
                <li>
                  <Link href="/cookies" className="text-sm text-gray-600 hover:text-blue-600 transition-colors">
                    Cookie Policy
                  </Link>
                </li>
              </ul>
            </div>
          </div>
        </div>
        <div className="border-t border-gray-200 mt-8 py-4 flex flex-col md:flex-row justify-between text-xs text-gray-600">
          <div className="flex flex-wrap gap-4">
            <a href="/" className="hover:text-blue-600">LatencyBill</a>
            <span>/</span>
            <a href="/terms" className="hover:text-blue-600">Terms</a>
            <span>/</span>
            <a href="/privacy" className="hover:text-blue-600">Privacy</a>
          </div>
          <p className="mt-2 md:mt-0">
            MikroTik and RouterOS are trademarks of MikroTik Ltd. LatencyBill is an
            independent product and is not affiliated with or endorsed by MikroTik Ltd.
          </p>
        </div>
      </div>
    </footer>
  )
}
