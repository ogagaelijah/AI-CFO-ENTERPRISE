// frontend/src/components/Landing/ProductShowcase.jsx
// v1.2.0 — Updated Operations tab to use the new light mode screenshot.

import { useState } from 'react';
import { 
  Store, 
  FileText, 
  TrendingUp, 
  ShieldCheck,
  BarChart3
} from 'lucide-react';

const TABS = [
  {
    id: 'operations',
    label: 'Operations',
    icon: Store,
    title: 'Run your day-to-day with ease.',
    desc: 'Record sales, manage inventory, and track customer payments instantly. No complex accounting terms — just plain business language.',
    imageLight: '/preview-operations-light.png', // UPDATED
    imageDark: '/preview-operations.png',
  },
  {
    id: 'reports',
    label: 'Financial Visibility',
    icon: FileText,
    title: 'Know exactly where you stand.',
    desc: 'Generate Profit & Loss, Cash Flow, and Executive reports instantly. See your true business performance in plain language.',
    imageLight: '/preview-reports-light.png', 
    imageDark: '/preview-reports.png',
  },
  {
    id: 'intelligence',
    label: 'Business Intelligence',
    icon: TrendingUp,
    title: 'Plan ahead with AI foresight.',
    desc: 'Forecast future revenue, run What-If scenarios, and identify risks before they happen. Let the AI CFO guide your next big decision.',
    imageLight: '/preview-forecast.png',
    imageDark: '/preview-forecast.png',
  },
];

export default function ProductShowcase() {
  const [activeTab, setActiveTab] = useState(TABS[0]);

  return (
    <section className="py-24 bg-white dark:bg-slate-800 transition-colors duration-300 overflow-hidden border-y border-gray-100 dark:border-slate-700">
      <div className="section-container">
        
        {/* Header */}
        <div className="text-center max-w-3xl mx-auto mb-16 fade-in visible">
          <div className="eyebrow justify-center mb-4">
            <ShieldCheck className="w-4 h-4" />
            Built for the way you work
          </div>
          <h2 className="text-display-md font-bold text-gray-900 dark:text-white mb-6">
            One platform. Complete control.
          </h2>
          <p className="text-lg text-gray-600 dark:text-gray-400">
            Stop guessing. See exactly what is happening in your business, and let intelligent insights guide your next move.
          </p>
        </div>

        <div className="grid lg:grid-cols-12 gap-8 lg:gap-16 items-center">
          
          {/* Left Column: Tabs */}
          <div className="lg:col-span-5 flex flex-col gap-3">
            {TABS.map((tab) => {
              const isActive = activeTab.id === tab.id;
              return (
                <button
                  key={tab.id}
                  onClick={() => setActiveTab(tab)}
                  className={`text-left p-6 rounded-card border transition-all duration-300 ${
                    isActive
                      ? 'bg-primary-50 dark:bg-primary-900/20 border-primary-200 dark:border-primary-700 shadow-sm'
                      : 'bg-transparent border-transparent hover:bg-gray-50 dark:hover:bg-slate-800/50 grayscale opacity-70 hover:opacity-100 hover:grayscale-0'
                  }`}
                >
                  <div className="flex items-center gap-3 mb-2">
                    <div className={`p-2 rounded-lg ${isActive ? 'bg-primary-100 dark:bg-primary-800 text-primary-600 dark:text-gold-400' : 'bg-gray-100 dark:bg-slate-700 text-gray-500 dark:text-gray-400'}`}>
                      <tab.icon className="w-5 h-5" />
                    </div>
                    <h3 className={`text-lg font-bold ${isActive ? 'text-gray-900 dark:text-white' : 'text-gray-700 dark:text-gray-300'}`}>
                      {tab.label}
                    </h3>
                  </div>
                  <p className={`text-sm leading-relaxed ml-12 ${isActive ? 'text-gray-700 dark:text-gray-300' : 'text-gray-500 dark:text-gray-400'}`}>
                    {tab.title}
                  </p>
                  {isActive && (
                    <p className="text-sm text-gray-600 dark:text-gray-400 mt-3 ml-12 border-t border-primary-200/50 dark:border-primary-700/50 pt-3">
                      {tab.desc}
                    </p>
                  )}
                </button>
              );
            })}
          </div>

          {/* Right Column: Image Frame */}
          <div className="lg:col-span-7">
            <div className="product-frame rounded-panel border border-gray-200 dark:border-slate-700 shadow-float overflow-hidden bg-gray-50 dark:bg-slate-900">
              {/* Fake Browser Header */}
              <div className="bg-white dark:bg-slate-800 border-b border-gray-200 dark:border-slate-700 px-4 py-3 flex items-center gap-2">
                <div className="flex gap-1.5">
                  <div className="w-2.5 h-2.5 rounded-full bg-red-400"></div>
                  <div className="w-2.5 h-2.5 rounded-full bg-amber-400"></div>
                  <div className="w-2.5 h-2.5 rounded-full bg-green-400"></div>
                </div>
                <div className="mx-auto bg-gray-50 dark:bg-slate-900 border border-gray-200 dark:border-slate-700 rounded-md px-3 py-0.5 text-[10px] font-medium text-gray-400 flex items-center gap-1">
                  <BarChart3 className="w-3 h-3 text-primary-500" />
                  AI CFO — {activeTab.label}
                </div>
              </div>
              
              {/* Image Area */}
              <div className="relative aspect-[16/10] bg-white dark:bg-slate-900 overflow-hidden">
                {TABS.map((tab) => (
                  <div 
                    key={tab.id}
                    className={`absolute inset-0 transition-opacity duration-500 ${
                      activeTab.id === tab.id ? 'opacity-100 z-10' : 'opacity-0 z-0'
                    }`}
                  >
                    <img
                      src={tab.imageLight}
                      alt={`${tab.label} Preview (Light Mode)`}
                      className="block dark:hidden w-full h-full object-cover object-left-top"
                    />
                    <img
                      src={tab.imageDark}
                      alt={`${tab.label} Preview (Dark Mode)`}
                      className="hidden dark:block w-full h-full object-cover object-left-top"
                    />
                  </div>
                ))}
                
                {/* Subtle gradient fade on the right edge */}
                <div className="absolute inset-y-0 right-0 w-12 bg-gradient-to-l from-white dark:from-slate-900 to-transparent pointer-events-none z-20"></div>
              </div>
            </div>
          </div>

        </div>
      </div>
    </section>
  );
}