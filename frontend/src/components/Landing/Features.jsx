// frontend/src/components/Landing/Features.jsx
// v1.1.1 — Finalizes industry-neutral copy, adds NGO-specific terms (pledges/donations).

import { 
  Store, 
  BarChart3, 
  Zap, 
  Package, 
  Users, 
  FileText, 
  TrendingUp, 
  ShieldAlert,
  Lightbulb
} from 'lucide-react';

const CAPABILITY_GROUPS = [
  {
    title: 'Business Operations',
    description: 'Run your day-to-day seamlessly.',
    icon: Store,
    features: [
      { name: 'Revenue Streams', icon: TrendingUp, desc: 'Record income (Sales, Fees, Donations) and monitor revenue.' },
      { name: 'Inventory, Supplies & Assets', icon: Package, desc: 'Track stock, assets, and purchase costs.' },
      { name: 'Receivables & Payables', icon: Users, desc: 'Track invoices, fee balances, pledges, and know exactly who owes you.' },
    ]
  },
  {
    title: 'Financial Visibility',
    description: 'See the complete picture.',
    icon: BarChart3,
    features: [
      { name: 'Reports & Analytics', icon: FileText, desc: 'P&L, Cash Flow, and Executive summaries.' },
      { name: 'Performance Tracking', icon: BarChart3, desc: 'Identify trends and monitor growth.' },
      { name: 'Industry Specific Tools', icon: Store, desc: 'Fees, Projects, or Pledges — tailored to you.' },
    ]
  },
  {
    title: 'Business Intelligence',
    description: 'Plan for the future.',
    icon: Zap,
    features: [
      { name: 'Forecasting', icon: TrendingUp, desc: 'Predict future revenue and cash flow.' },
      { name: 'Risk Detection', icon: ShieldAlert, desc: 'Identify cash-flow and margin risks early.' },
      { name: 'AI Recommendations', icon: Lightbulb, desc: 'Get actionable insights for decisions.' },
    ]
  }
];

export default function Features() {
  return (
    <section id="features" className="py-24 bg-gray-50 dark:bg-slate-900 transition-colors duration-300">
      <div className="section-container">
        
        <div className="text-center max-w-3xl mx-auto mb-16 fade-in visible">
          <h2 className="text-display-md font-bold text-gray-900 dark:text-white mb-4">
            Everything you need to run your business
          </h2>
          <p className="text-lg text-gray-600 dark:text-gray-400">
            From daily transactions to AI-powered forecasting, AI CFO Enterprise gives you the tools to manage, measure, and grow.
          </p>
        </div>

        <div className="grid md:grid-cols-3 gap-8">
          {CAPABILITY_GROUPS.map((group, index) => (
            <div 
              key={group.title}
              className="card flex flex-col fade-in"
              style={{ transitionDelay: `${index * 150}ms` }}
            >
              {/* Group Header */}
              <div className="flex items-center gap-3 mb-6 pb-6 border-b border-gray-100 dark:border-slate-700">
                <div className="p-2.5 rounded-xl bg-primary-50 dark:bg-primary-900/30 text-primary-600 dark:text-gold-400">
                  <group.icon className="w-6 h-6" />
                </div>
                <div>
                  <h3 className="text-xl font-bold text-gray-900 dark:text-white">
                    {group.title}
                  </h3>
                  <p className="text-sm text-gray-500 dark:text-gray-400">
                    {group.description}
                  </p>
                </div>
              </div>

              {/* Features List */}
              <div className="space-y-6 flex-1">
                {group.features.map((feature) => (
                  <div key={feature.name} className="flex items-start gap-3 group/item">
                    <div className="mt-0.5 p-1.5 rounded-md bg-gray-50 dark:bg-slate-800 text-gray-400 group-hover/item:text-primary-600 dark:group-hover/item:text-gold-400 transition-colors">
                      <feature.icon className="w-4 h-4" />
                    </div>
                    <div>
                      <h4 className="text-sm font-semibold text-gray-900 dark:text-white mb-1 group-hover/item:text-primary-600 dark:group-hover/item:text-gold-400 transition-colors">
                        {feature.name}
                      </h4>
                      <p className="text-sm text-gray-500 dark:text-gray-400 leading-relaxed">
                        {feature.desc}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>

      </div>
    </section>
  );
}