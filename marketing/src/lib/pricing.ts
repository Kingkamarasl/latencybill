export type Plan = {
  id: string
  name: string
  description: string
  priceMonthly: number
  priceYearly: number
  currency: string
  speedDownload: string
  speedUpload: string
  dataLimit?: string
  features: string[]
  popular?: boolean
}

export const PLANS: Plan[] = [
  {
    id: 'basic',
    name: 'Starter',
    description: 'For small hotspots and cafes',
    priceMonthly: 29,
    priceYearly: 290,
    currency: 'USD',
    speedDownload: 'Unlimited',
    speedUpload: 'Unlimited',
    dataLimit: 'Unlimited',
    features: [
      'Up to 50 concurrent users',
      'Unlimited bandwidth',
      'MAC authentication',
      'Suspend on expiry',
      'Email support'
    ],
    popular: false
  },
  {
    id: 'standard',
    name: 'Growth',
    description: 'For growing WISPs',
    priceMonthly: 79,
    priceYearly: 790,
    currency: 'USD',
    speedDownload: 'Unlimited',
    speedUpload: 'Unlimited',
    dataLimit: 'Unlimited',
    features: [
      'Up to 250 concurrent users',
      'Unlimited bandwidth',
      'MAC + PPPoE authentication',
      'Voucher cards',
      'Auto-suspend on expiry',
      'Email + chat support'
    ],
    popular: true
  },
  {
    id: 'pro',
    name: 'Enterprise',
    description: 'For multi-site WISPs',
    priceMonthly: 199,
    priceYearly: 1990,
    currency: 'USD',
    speedDownload: 'Unlimited',
    speedUpload: 'Unlimited',
    dataLimit: 'Unlimited',
    features: [
      'Unlimited customers',
      'Unlimited bandwidth',
      'Multi-tenant (many ISPs)',
      'Reseller wallets & commissions',
      'Custom branding',
      'Priority support'
    ],
    popular: false
  }
]

export function formatPrice(amount: number, currency = 'USD'): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency
  }).format(amount)
}

export function formatPriceMonthly(plan: Plan): string {
  return formatPrice(plan.priceMonthly, plan.currency)
}

export function formatPriceYearly(plan: Plan): string {
  return formatPrice(plan.priceYearly, plan.currency)
}
