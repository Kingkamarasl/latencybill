export const MESSAGES = {
  // Common
  button: {
    primary: 'Get started',
    secondary: 'Learn more',
    buyNow: 'Get started',
    viewDetails: 'View details'
  },
  // Home
  hero: {
    heading: 'Paste one script. Run your network.',
    subheading:
      'Billing, RADIUS auth, and customer management for MikroTik hotspot and PPPoE routers. Prepaid, postpaid, vouchers, and auto-suspend — all in one server.',
    primaryCTA: 'Start free trial',
    secondaryCTA: 'See how it works'
  },
  // Features
  features: {
    heading: 'Everything a WISP needs',
    subtitle: 'Built for hotspot and PPPoE ISPs, from a single router to hundreds.',
    items: [
      {
        title: 'RADIUS Auth & Accounting',
        description: 'MikroTik hotspot and PPPoE users authenticate against your billing server. Real-time usage tracking and session control.'
      },
      {
        title: 'Prepaid Vouchers',
        description: 'Generate printable scratch cards. Customers redeem a code and get instant access — no account needed.'
      },
      {
        title: 'Auto-Suspend',
        description: 'Unpaid or expired customers are disconnected automatically via RADIUS CoA. No manual work.'
      },
      {
        title: 'Rate Limiting',
        description:
          'Set download/upload speeds per customer or plan. Enforced by MikroTik rate-limit attributes over RADIUS.'
      },
      {
        title: 'Captive Portal',
        description: 'Custom-branded login page with your logo and language. Redirect to payment or voucher redemption.'
      },
      {
        title: 'Multi-Tenant',
        "description": "Run many ISPs on one platform. Each tenant has separate customers, plans, branding, and payment gateways."
      }
    ]
  },
  // How it works
  howItWorks: {
    heading: 'How it works',
    subheading:
      'Connect your MikroTik router in three steps. No networking degree required.',
    steps: [
      {
        step: 1,
        title: 'Install the billing server',
        description: 'Run the billing server on any Linux server or VM. One Docker command gets you started.'
      },
      {
        step: 2,
        title: 'Paste one script to your router',
        description: 'Copy a single RouterOS script from the dashboard and paste it into your MikroTik terminal. It sets up RADIUS, hotspot, and firewall rules automatically.'
      },
      {
        step: 3,
        title: 'Customers connect and pay',
        description: 'Users connect to your hotspot, see the captive portal, and pay with a voucher or online payment. You see usage in real time.'
      }
    ]
  },
  // Pricing
  pricing: {
    heading: 'Simple, transparent pricing',
    subheading:
      'One price per ISP. No per-customer fees. Upgrade or cancel anytime.',
    monthly: 'Monthly',
    yearly: 'Yearly',
    popular: 'Most popular'
  },
  // Footer
  footer: {
    tagline:
      'Network billing for MikroTik routers. Hotspot, PPPoE, vouchers, and multi-tenant ISP management.',
    nav: {
      product: 'Product',
      company: 'Company',
      legal: 'Legal'
    },
    productLinks: ['Features', 'Pricing', 'How it works', 'Docs'],
    companyLinks: ['About', 'Contact', 'Security', 'Status'],
    legalLinks: ['Terms', 'Privacy', 'Acceptable Use', 'Cookie Policy'],
    disclaimer:
      'MikroTik and RouterOS are trademarks of MikroTik Ltd. LatencyBill is an independent product and is not affiliated with or endorsed by MikroTik Ltd.'
  }
}
