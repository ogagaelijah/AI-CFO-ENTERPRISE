// frontend/src/components/Landing/ProductShowcase.jsx
// v2.0.2 — Header copy updated to "your organization" to match Landing + Footer. White-edge fix from v2.0.1 kept.

import { useState } from 'react';
import { 
  Store, 
  FileText, 
  TrendingUp, 
  ShieldCheck,
  BarChart3
} from 'lucide-react';
import { INDUSTRIES } from '../../data/industryContent';

const TAB_METADATA = [
  { id: 'operations', label: 'Operations', icon: Store, title: 'Run your day-to-day with ease.' },
  { id: 'reports', label: 'Financial Visibility', icon: FileText, title: 'Know exactly where you stand.' },
  { id: 'intelligence', label: 'Business Intelligence', icon: TrendingUp, title: 'Plan ahead with AI foresight.' },
];

export default function ProductShowcase({ activeIndustry }) {
  const [activeTabId, setActiveTabId] = useState('operations');

  const currentIndustryData = INDUSTRIES[activeIndustry] || INDUSTRIES.retail;
  const currentTabsData = currentIndustryData.showcaseTabs;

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
            Stop guessing. See exactly what is happening in your organization, and let intelligent insights guide your next move.
          </p>
        </div>

        <div className="grid lg:grid-cols-12 gap-8 lg:gap-16 items-center">
          
          {/* Left Column: Tabs */}
          <div className="lg:col-span-5 flex flex-col gap-3">
            {TAB_METADATA.map((meta) => {
              const isActive = activeTabId === meta.id;
              const tabTextData = currentTabsData[meta.id];
              const Icon = meta.icon;

              return (
                <button
                  key={meta.id}
                  onClick={() => setActiveTabId(meta.id)}
                  className={`text-left p-6 rounded-card border transition-all duration-300 ${
                    isActive
                      ? 'bg-primary-50 dark:bg-primary-900/20 border-primary-200 dark:border-primary-700 shadow-sm'
                      : 'bg-transparent border-transparent hover:bg-gray-50 dark:hover:bg-slate-800/50 grayscale opacity-70 hover:opacity-100 hover:grayscale-0'
                  }`}
                >
                  <div className="flex items-center gap-3 mb-2">
                    <div className={`p-2 rounded-lg ${isActive ? 'bg-primary-100 dark:bg-primary-800 text-primary-600 dark:text-gold-400' : 'bg-gray-100 dark:bg-slate-700 text-gray-500 dark:text-gray-400'}`}>
                      <Icon className="w-5 h-5" />
                    </div>
                    <h3 className={`text-lg font-bold ${isActive ? 'text-gray-900 dark:text-white' : 'text-gray-700 dark:text-gray-300'}`}>
                      {meta.label}
                    </h3>
                  </div>
                  <p className={`text-sm leading-relaxed ml-12 ${isActive ? 'text-gray-700 dark:text-gray-300' : 'text-gray-500 dark:text-gray-400'}`}>
                    {meta.title}
                  </p>
                  {isActive && (
                    <p className="text-sm text-gray-600 dark:text-gray-400 mt-3 ml-12 border-t border-primary-200/50 dark:border-primary-700/50 pt-3">
                      {tabTextData.desc}
                    </p>
                  )}
                </button>
              );
            })}
          </div>

          {/* Right Column: Image Frame */}
          <div className="lg:col-span-7">
            <div className="product-frame rounded-panel border border-gray-200 dark:border-slate-700 shadow-float overflow-hidden bg-white dark:bg-slate-900">
              {/* Fake Browser Header */}
              <div className="bg-white dark:bg-slate-800 border-b border-gray-200 dark:border-slate-700 px-4 py-3 flex items-center gap-2">
                <div className="flex gap-1.5">
                  <div className="w-2.5 h-2.5 rounded-full bg-red-400"></div>
                  <div className="w-2.5 h-2.5 rounded-full bg-amber-400"></div>
                  <div className="w-2.5 h-2.5 rounded-full bg-green-400"></div>
                </div>
                <div className="mx-auto bg-gray-50 dark:bg-slate-900 border border-gray-200 dark:border-slate-700 rounded-md px-3 py-0.5 text-[10px] font-medium text-gray-400 flex items-center gap-1">
                  <BarChart3 className="w-3 h-3 text-primary-500" />
                  AI CFO — {TAB_METADATA.find(t => t.id === activeTabId)?.label}
                </div>
              </div>
              
              {/* Image Area - FIXED */}
              <div className="relative h-[400px] md:h-[500px] w-full bg-white dark:bg-slate-900">
                {TAB_METADATA.map((meta) => {
                  const tabTextData = currentTabsData[meta.id];
                  const isActive = activeTabId === meta.id;
                  
                  return (
                    <div 
                      key={meta.id}
                      className={`absolute inset-0 transition-opacity duration-500 ${
                        isActive ? 'opacity-100 z-10' : 'opacity-0 z-0'
                      }`}
                    >
                      {/* Changed object-cover to object-contain, removed object-left-top */}
                      <img
                        src={tabTextData.imageLight}
                        alt={`${meta.label} Preview (Light Mode)`}
                        className="block dark:hidden w-full h-full object-contain object-center"
                      />
                      <img
                        src={tabTextData.imageDark}
                        alt={`${meta.label} Preview (Dark Mode)`}
                        className="hidden dark:block w-full h-full object-contain object-center"
                      />
                    </div>
                  );
                })}
                
                {/* White gradient removed entirely to fix the white bar issue */}
              </div>
            </div>
          </div>

        </div>
      </div>
    </section>
  );
}