'use client'

import Link from 'next/link'
import { useState } from 'react'
import { Menu, X } from 'lucide-react'
import { BRAND } from '@/lib/brand'

export default function LayoutNav() {
  const [menuOpen, setMenuOpen] = useState(false)

  return (
    <nav className="fixed top-0 left-0 right-0 z-40 border-b border-gray-100 bg-white/80 backdrop-blur-md">
      <div className="flex items-center justify-between px-6 py-4">
        <div className="flex items-center gap-4">
          <Link href="/" className="flex items-center gap-2">
            <span className="text-xl font-bold text-gray-900">{BRAND.name}</span>
          </div>
          <nav className="flex items-center gap-6">
            <Link href="/" className="text-sm font-medium text-gray-600 hover:text-blue-600 transition-colors">
              Home
            </Link>
            <Link href="/features" className="text-sm font-medium text-gray-600 hover:text-blue-600 transition-colors">
              Features
            </Link>
            <Link href="/how-it-works" className="text-sm font-medium text-gray-600 hover:text-blue-600 transition-colors">
              How it works
            </Link>
            <Link href="/pricing" className="text-sm font-medium text-gray-600 hover:text-blue-600 transition-colors">
              Pricing
            </Link>
            <Link href="/contact" className="text-sm font-medium text-gray-600 hover:text-blue-600 transition-colors">
              Contact
            </Link>
          </nav>
          <a href="/signup" className="px-4 py-2 rounded-md bg-blue-600 text-white font-medium hover:bg-blue-700 transition-colors">
            Get started
          </a>
        </div>
        <button
          className="lg:hidden p-2 text-gray-500 hover:text-gray-700 rounded-md hover:bg-gray-100"
          onClick={() => setMenuOpen(!menuOpen)}
        >
          <Menu className="h-5 w-5" />
        </button>
      </div>
      {/* Mobile menu */}
      {menuOpen && (
        <div className="fixed inset-0 bg-black/50 z-30 flex items-center justify-center" onClick={() => setMenuOpen(false)}>
          <div className="absolute inset-0 bg-white z-50 w-full max-w-md p-6 overflow-y-auto max-h-[80%]">
            <div className="flex items-center justify-between p-6 border-b border-gray-200">
              <div>
                <span className="text-lg font-bold">{BRAND.name}</span>
              </div>
              <button onClick={() => setMenuOpen(false)} className="text-gray-400 hover:text-gray-700">
                <X className="h-5 w-5" />
              </button>
            </div>
            <nav className="px-6 py-4">
              <Link href="/" className="block px-3 py-2 text-gray-700 hover:bg-gray-50 rounded-lg">
                Home
              </Link>
              <Link href="/features" className="block px-4 py-3 text-gray-700 hover:bg-gray-50 rounded-lg">
                Features
              </Link>
              <Link href="/how-it-works" className="block px-4 py-3 text-gray-700 hover:bg-gray-50 rounded-lg">
                How it works
              </Link>
              <Link href="/pricing" className="block px-4 py-3 text-gray-700 hover:bg-gray-50 rounded-lg">
                Pricing
              </Link>
              <Link href="/contact" className="block px-4 py-3 text-gray-700 hover:bg-gray-50 rounded-lg">
                Contact
              </Link>
            </nav>
            <div className="mt-6 pt-6 border-t border-gray-200">
              <a href="/signup" className="block w-full py-3 px-4 text-center rounded-lg bg-blue-600 text-white font-medium hover:bg-blue-700">
                Get started free
              </a>
            </div>
          </div>
        </div>
      )}
    </nav>
  )
}
