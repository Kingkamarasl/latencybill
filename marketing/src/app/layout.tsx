import type { Metadata } from 'next'
import { Navbar } from '@/components/layout/Navbar'
import { Footer } from '@/components/layout/Footer'
import { SkipLink } from '@/components/layout/SkipLink'
import { BRAND } from '@/lib/brand'
import '../app/globals.css'

export const metadata: Metadata = {
  title: `${BRAND.name} - Network Billing for MikroTik`,
  description:
    'Run your ISP billing on MikroTik. RADIUS auth, prepaid vouchers, captive portal, and remote router management in one server.'
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="bg-white text-gray-900">
        <SkipLink />
        <Navbar />
        <main>{children}</main>
        <Footer />
      </body>
    </html>
  )
}
