import Link from 'next/link'

const features = [
  {
    title: 'RADIUS Auth & Accounting',
    description: 'Hotspot and PPPoE users authenticate against your billing server with real-time usage tracking.',
  },
  {
    title: 'Prepaid Vouchers',
    description: 'Printable scratch cards customers redeem for instant access - no account needed.',
  },
  {
    title: 'Auto-Suspend',
    description: 'Unpaid or expired customers are disconnected automatically via RADIUS CoA.',
  },
  {
    title: 'Multi-Tenant',
    description: 'Run many ISPs on one platform with separate customers, plans, and branding.',
  },
  {
    title: 'Router Auto-Provisioning',
    description: 'Routers phone home on first boot and configure themselves automatically.',
  },
  {
    title: 'Remote Management',
    description: 'Config backups with diff/restore, web terminal gateway, and network alerts.',
  },
]

export function FeatureGrid() {
  return (
    <section className="py-16 bg-gray-50">
      <div className="max-w-7xl mx-auto px-6 sm:px-8 lg:px-12">
        <div className="text-center mb-12">
          <h2 className="text-3xl font-bold text-gray-900">Everything an ISP needs</h2>
          <p className="text-gray-600 mt-4">Complete network billing platform for MikroTik routers.</p>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {features.map((f, i) => (
            <div key={f.title} className="bg-white p-6 rounded-xl shadow border border-gray-200 hover:border-blue-200 transition-colors">
              <h3 className="text-lg font-bold text-gray-900 mb-3">{f.title}</h3>
              <p className="text-sm text-gray-600">{f.description}</p>
            </div>
          ))}
        </div>
      </div>
    </section>
  )
}
