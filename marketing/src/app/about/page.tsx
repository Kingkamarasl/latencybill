import Link from 'next/link'
import { Navbar } from '@/components/layout/Navbar'
import { Footer } from '@/components/layout/Footer'
import { SkipLink } from '@/components/layout/SkipLink'

export default function About() {
  return (
    <>
      <SkipLink />
      <Navbar />
      <main className="max-w-7xl mx-auto px-6 sm:px-8 lg:px-12 py-12">
        <div className="text-center mb-12">
          <h1 className="text-2xl font-bold text-gray-900">About Us</h1>
          <p className="text-gray-600">Building billing infrastructure for WISPs since day one.</p>
        </div>
        <div className="max-w-2xl mx-auto prose text-gray-600">
          <p>
            LatencyBill was built by ISPs, for ISPs. We saw too many small providers stuck with
            expensive, complex billing platforms—or worse, managing customers in spreadsheets.
          </p>
          <p className="mt-4">
            Our mission is to make professional network billing accessible to every WISP,
            regardless of size. From a single hotspot to a multi-router network, we provide
            the tools you need to run your business.
          </p>
          <p className="mt-4">
            Whether you run a single hotspot in a coffee shop or manage hundreds of routers
            across a region, we've got you covered.
          </p>
        </div>
      </main>
      <Footer />
    </>
  )
}
