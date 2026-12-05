// frontend/src/components/Landing/Industries.jsx
// v1.1.0 — Updated with professional, industry-specific icons.

import { 
  Store, 
  HardHat, 
  Handshake, 
  BookOpen, 
  Globe,
  Factory,
  Stethoscope,
  Home,
  Truck
} from 'lucide-react';

const READY_INDUSTRIES = [
  { name: 'Retail / Wholesale', icon: Store },
  { name: 'Construction', icon: HardHat },
  { name: 'Consultancy / Services', icon: Handshake },
  { name: 'Education', icon: BookOpen },
  { name: 'NGO / Non-Profit', icon: Globe },
];

const COMING_SOON_INDUSTRIES = [
  { name: 'Manufacturing', icon: Factory },
  { name: 'Healthcare', icon: Stethoscope },
  { name: 'Real Estate', icon: Home },
  { name: 'Logistics', icon: Truck },
];

export default function Industries() {
  return (
    <section id="industries" className="py-24 px-4 bg-gray-50 dark:bg-slate-900 transition-colors duration-300">
      <div className="max-w-6xl mx-auto text-center">
        
        <div className="mb-16 fade-in visible">
          <h2 className="text-display-md font-bold text-gray-900 dark:text-white mb-4">
            Built for 9 Industries
          </h2>
          <p className="text-lg text-gray-600 dark:text-gray-400 max-w-2xl mx-auto">
            Purpose-built tools for your specific type of business. 5 industries are live today, with more coming soon.
          </p>
        </div>

        {/* Available Now */}
        <div className="mb-16">
          <div className="flex items-center justify-center gap-2 mb-8">
            <span className="flex h-3 w-3 relative">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-green-400 opacity-75"></span>
              <span className="relative inline-flex rounded-full h-3 w-3 bg-green-500"></span>
            </span>
            <p className="text-sm font-semibold uppercase tracking-wider text-green-600 dark:text-green-400">
              Available now
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-4">
            {READY_INDUSTRIES.map((industry, index) => (
              <div
                key={industry.name}
                className="card group flex flex-col items-center justify-center p-8 cursor-default fade-in"
                style={{ transitionDelay: `${index * 60}ms` }}
              >
                <div className="w-14 h-14 rounded-2xl bg-primary-50 dark:bg-primary-900/30 flex items-center justify-center mb-4 group-hover:scale-110 group-hover:bg-primary-100 dark:group-hover:bg-primary-800 transition-all duration-300">
                  <industry.icon className="w-7 h-7 text-primary-600 dark:text-gold-400" />
                </div>
                <span className="text-gray-900 dark:text-white font-semibold text-sm">
                  {industry.name}
                </span>
              </div>
            ))}
          </div>
        </div>

        {/* Coming Soon */}
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-amber-600 dark:text-amber-400 mb-6 fade-in">
            ⏳ Coming soon
          </p>

          <div className="grid grid-cols-2 md:grid-cols-4 gap-4 max-w-4xl mx-auto">
            {COMING_SOON_INDUSTRIES.map((industry, index) => (
              <div
                key={industry.name}
                className="flex flex-col items-center justify-center p-6 rounded-xl border-2 border-dashed border-gray-200 dark:border-slate-700 bg-transparent opacity-70 fade-in cursor-not-allowed"
                style={{ transitionDelay: `${index * 60}ms` }}
              >
                <industry.icon className="w-6 h-6 text-gray-400 dark:text-gray-500 mb-3" />
                <span className="text-gray-500 dark:text-gray-400 font-medium text-sm">
                  {industry.name}
                </span>
              </div>
            ))}
          </div>
        </div>

      </div>
    </section>
  );
}