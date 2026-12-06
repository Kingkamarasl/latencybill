'use client'

import Link from 'next/link'
import { Rocket } from 'lucide-react'

export function CTABanner() {
  return (
    <section className="bg-blue-600 text-white py-12 lg:py-20">
      <div className="max-w-7xl mx-auto px-6 sm:px-8 lg:px-12">
        <div className="relative z-10">
          <div className="absolute inset-0 bg-blue-700/20 rounded-2xl"></div>
          <div className="relative z-10 grid grid-cols-1 md:grid-cols-2 gap-8 items-center">
            <div>
              <h2 className="text-2xl font-bold text-white mb-4">Ready to launch your ISP?</h2>
              <p className="text-blue-100 mb-6">
                Start your free trial today. No credit card required.
              </p>
              <Link
                href="/signup"
                className="inline-flex items-center gap-2 px-4 py-2 bg-white text-blue-600 rounded-lg font-medium hover:bg-white/90 transition-colors"
              >
                <span className="text-sm">Start free trial</span>
                <span className="text-xs">No credit card required</span>
              </a>
            </div>
            <div className="flex items-center gap-4 text-gray-200 text-sm mt-8 md:mt-0">
              <Rocket className="h-5 w-5 text-blue-200" />
              <span className="font-medium">Get started in under 10 minutes</span>
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}
