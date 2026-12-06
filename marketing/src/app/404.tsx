import Link from 'next/link'
import { Navbar } from '@/components/layout/Navbar'
import { Footer } from '@/components/layout/Footer'
import { SkipLink } from '@/components/layout/SkipLink'

export default function NotFound() {
  return (
    <>
      <SkipLink />
      <Navbar />
      <main className="max-w-7xl mx-auto px-6 sm:px-8 lg:px-12 py-12">
        <div className="text-center py-12">
          <h1 className="text-6xl font-bold text-gray-900">404</h1>
          <p className="text-gray-600 mt-2">Page not found</p>
          <a href="/" className="mt-4 inline-block px-4 py-2 rounded-md bg-blue-600 text-white font-medium hover:bg-blue-700 transition-colors">
            Return Home
          </a>
        </div>
      </main>
      <Footer />
    </>
  )
}
