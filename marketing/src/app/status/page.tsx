import Link from 'next/link'
import { Navbar } from '@/components/layout/Navbar'
import { Footer } from '@/components/layout/Footer'
import { SkipLink } from '@/components/layout/SkipLink'

export default function Status() {
  return (
    <>
      <SkipLink />
      <Navbar />
      <main className="max-w-7xl mx-auto px-6 sm:px-8 lg:px-12 py-12">
        <div className="text-center mb-12">
          <h1 className="text-2xl font-bold text-gray-900">System Status</h1>
          <p className="text-gray-600">System status and operational status.</p>
        </div>
        <div className="bg-white rounded-xl shadow border border-gray-200 p-6">
          <h3 className="text-lg font-bold text-gray-900 mb-4">System Status</h3>
          <div className="flex items-center gap-2 text-sm text-green-600">
            <span className="w-2 h-2 rounded-full bg-green-500" />
            <span className="font-medium">All systems operational</span>
          </div>
        </div>
      </main>
      <Footer />
    </>
  )
}
