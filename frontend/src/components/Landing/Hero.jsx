// frontend/src/components/Landing/Hero.jsx
// v1.6.1 — FIX: Tagline now Title Case (not ALL CAPS) + same colour as headline.
//               text-gray-900 dark:text-white — white in dark mode, dark in light mode.
// v1.6.0 — Adds enterprise tagline above industry switcher.
//           FIX: Forces perfect mobile centering with flex flex-col items-center.
// v1.5.2 — Restores premium gradient on the CFO keyword in the dynamic headline.

import { Link } from 'react-router-dom';
import { Zap, ChevronRight, Smartphone, ArrowRight, TrendingUp, Store, BookOpen, Handshake, HardHat, Globe } from 'lucide-react';
import { INDUSTRIES } from '../../data/industryContent';

const ICON_MAP = {
  Store: Store,
  BookOpen: BookOpen,
  Handshake: Handshake,
  HardHat: HardHat,
  Globe: Globe
};

export default function Hero({ activeIndustry, setActiveIndustry }) {
  const currentContent = INDUSTRIES[activeIndustry] || INDUSTRIES.retail;

  const renderHeadline = (text) => {
    const parts = text.split(' CFO');
    if (parts.length > 1) {
      return (
        <>
          {parts[0]}{' '}
          <span className="text-transparent bg-clip-text bg-gradient-to-r from-primary-600 to-primary-400 dark:from-gold-400 dark:to-gold-200">
            CFO
          </span>
        </>
      );
    }
    return text;
  };

  return (
    <section className="relative pt-32 pb-20 md:pt-40 md:pb-28 overflow-hidden bg-gray-50 dark:bg-slate-900 transition-colors duration-300">
      {/* Subtle background glow */}
      <div className="absolute top-0 left-1/2 -translate-x-1/2 w-full max-w-7xl h-[500px] pointer-events-none opacity-40 dark:opacity-20 blur-3xl">
        <div className="absolute top-20 left-10 w-72 h-72 bg-primary-200 dark:bg-primary-700 rounded-full mix-blend-multiply dark:mix-blend-screen"></div>
        <div className="absolute top-10 right-10 w-72 h-72 bg-blue-100 dark:bg-blue-900 rounded-full mix-blend-multiply dark:mix-blend-screen"></div>
      </div>

      <div className="section-container relative z-10">
        <div className="grid lg:grid-cols-2 gap-12 lg:gap-16 items-center">
          
          {/* Left Column: Copy & CTAs */}
          <div className="max-w-2xl mx-auto lg:mx-0 flex flex-col items-center lg:items-start text-center lg:text-left fade-in visible w-full">
            
            {/* ★ FIXED v1.6.1: Title Case, same colour as headline — NOT all caps, NOT grey */}
            <p className="text-base md:text-lg font-medium text-gray-900 dark:text-white leading-relaxed mb-4 text-center lg:text-left w-full">
              A Financial Analytics and Business Management Platform for African Organizations
            </p>

            <div className="inline-flex items-center px-3 py-1.5 rounded-full bg-primary-50 dark:bg-primary-900/30 text-primary-700 dark:text-gold-400 text-xs font-semibold mb-6 border border-primary-200 dark:border-primary-700 shadow-sm">
              <Zap className="w-3.5 h-3.5 mr-2" />
              Built for the way you work
            </div>

            {/* INDUSTRY SWITCHER TABS */}
            <div className="flex flex-wrap items-center justify-center lg:justify-start gap-2 mb-6">
              {Object.entries(INDUSTRIES).map(([key, data]) => {
                const IconComponent = ICON_MAP[data.icon];
                const isActive = activeIndustry === key;
                return (
                  <button
                    key={key}
                    onClick={() => setActiveIndustry && setActiveIndustry(key)}
                    className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-sm font-medium transition-all duration-200 border ${
                      isActive
                        ? 'bg-primary-600 text-white border-primary-600 dark:bg-gold-500 dark:text-slate-900 dark:border-gold-500 shadow-md'
                        : 'bg-white text-gray-600 border-gray-200 hover:border-primary-300 hover:bg-gray-50 dark:bg-slate-800 dark:text-gray-300 dark:border-slate-700 dark:hover:border-slate-500'
                    }`}
                  >
                    {IconComponent && <IconComponent className="w-3.5 h-3.5" />}
                    {data.name}
                  </button>
                );
              })}
            </div>

            <h1 className="text-display-xl font-bold text-gray-900 dark:text-white mb-6">
              {renderHeadline(currentContent.heroHeadline)}
            </h1>

            <p className="text-lg md:text-xl text-gray-600 dark:text-gray-300 mb-8 max-w-xl mx-auto lg:mx-0 leading-relaxed">
              {currentContent.heroSubheadline}
            </p>

            <div className="flex flex-col sm:flex-row items-center justify-center lg:justify-start gap-4 mb-8 w-full sm:w-auto">
              <Link
                to="/register"
                className="btn-primary w-full sm:w-auto text-base md:text-lg px-8 py-4 shadow-glow group justify-center"
              >
                Start 14-day free trial
                <ChevronRight className="w-5 h-5 ml-2 group-hover:translate-x-1 transition-transform" />
              </Link>

              <a
                href="#features"
                className="btn-secondary w-full sm:w-auto text-base md:text-lg px-8 py-4 group justify-center"
              >
                See how it works
                <ArrowRight className="w-4 h-4 ml-2 text-gray-400 group-hover:text-gray-600 dark:group-hover:text-gray-200 transition-colors" />
              </a>
            </div>

            <div className="flex flex-col sm:flex-row items-center justify-center lg:justify-start gap-4 mt-6 pt-6 border-t border-gray-200 dark:border-slate-800 w-full">
              <a
                href="/ai-cfo-app.apk"
                download
                className="inline-flex items-center gap-2 text-sm font-medium text-gray-600 dark:text-gray-400 hover:text-primary-600 dark:hover:text-gold-400 transition"
              >
                <Smartphone className="w-4 h-4 text-green-500" />
                Download the Android App (.apk)
              </a>
              <span className="hidden sm:inline text-gray-300 dark:text-slate-700">•</span>
              <p className="text-sm text-gray-500 dark:text-gray-500">
                No card required
              </p>
            </div>
          </div>

          {/* Right Column: Straight Product Frame */}
          <div className="relative mx-auto lg:mx-0 w-full max-w-2xl fade-in visible" style={{ transitionDelay: '200ms' }}>
            
            <div className="rounded-panel border border-gray-200/70 dark:border-slate-700/60 bg-white dark:bg-slate-800 shadow-float overflow-hidden ring-1 ring-gray-900/5 dark:ring-white/5 transition-transform duration-300 hover:-translate-y-1">
              
              {/* Fake Browser Header */}
              <div className="bg-gray-100 dark:bg-slate-900 border-b border-gray-200 dark:border-slate-800 px-4 py-3 flex items-center gap-2">
                <div className="flex gap-1.5 shrink-0">
                  <div className="w-2.5 h-2.5 rounded-full bg-red-400"></div>
                  <div className="w-2.5 h-2.5 rounded-full bg-amber-400"></div>
                  <div className="w-2.5 h-2.5 rounded-full bg-green-400"></div>
                </div>
                <div className="mx-auto bg-white dark:bg-slate-800 border border-gray-200 dark:border-slate-700 rounded-md px-3 py-0.5 text-[10px] font-medium text-gray-400 flex items-center gap-1 truncate max-w-[220px] sm:max-w-none">
                  <span className="text-green-500">🔒</span>
                  <span className="truncate">app.aicfotechnologies.com/dashboard</span>
                </div>
                <div className="w-10 shrink-0" />
              </div>

              {/* Screenshot — Dynamic based on selected industry */}
              <div className="relative bg-white dark:bg-slate-800">
                <img 
                  src={currentContent.heroImage.light} 
                  alt={`AI CFO ${currentContent.name} Dashboard Preview (Light Mode)`} 
                  className="block dark:hidden w-full h-auto"
                />
                <img 
                  src={currentContent.heroImage.dark} 
                  alt={`AI CFO ${currentContent.name} Dashboard Preview (Dark Mode)`} 
                  className="hidden dark:block w-full h-auto"
                />
                <div className="pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-white/60 dark:from-slate-800/60 to-transparent" />
              </div>
            </div>

            {/* Floating KPI Chip */}
            <div className="absolute -bottom-5 left-6 bg-white dark:bg-slate-800 rounded-xl shadow-float border border-gray-100 dark:border-slate-700 px-3 py-2.5 flex items-center gap-3">
              <div className="w-9 h-9 rounded-full bg-green-50 dark:bg-green-900/30 flex items-center justify-center shrink-0">
                <TrendingUp className="w-4 h-4 text-green-600 dark:text-green-400" />
              </div>
              <div>
                <p className="text-[11px] text-gray-500 dark:text-gray-400 font-medium leading-none">Revenue</p>
                <p className="text-sm font-bold text-gray-900 dark:text-white mt-1 leading-none">+24.5%</p>
              </div>
            </div>

          </div>
        </div>
      </div>
    </section>
  );
}