import Link from 'next/link'
import { Navbar } from '@/components/layout/Navbar'
import { Footer } from '@/components/layout/Footer'
import { SkipLink } from '@/components/layout/SkipLink'
import { Hero } from '@/components/sections/Hero'
import { CapabilityStrip } from '@/components/sections/CapabilityStrip'
import { FeatureGrid } from '@/components/sections/FeatureGrid'
import { HowItWorks } from '@/components/sections/HowItWorks'
import { PricingTable } from '@/components/sections/PricingTable'
import { FAQSection } from '@/components/sections/FAQSection'
import { CTABanner } from '@/components/sections/CTABanner'
import { BRAND } from '@/lib/brand'

export default function Home() {
  return (
    <>
      <SkipLink />
      <Navbar />
      <main>
        <Hero />
        <CapabilityStrip />
        <FeatureGrid />
        <HowItWorks />
        <PricingTable />
        <FAQSection />
        <CTABanner />
      </main>
      <Footer />
    </>
  )
}
