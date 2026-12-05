// frontend/src/components/Landing/HowItWorks.jsx
// v1.0.0 — New section. Visualizes the 4-step onboarding journey.

import { UserPlus, Building2, LayoutDashboard, TrendingUp } from 'lucide-react';

const STEPS = [
  {
    number: '01',
    title: 'Create your account',
    desc: 'Sign up in under 60 seconds. No credit card required to start your 14-day free trial.',
    icon: UserPlus,
  },
  {
    number: '02',
    title: 'Set up your business',
    desc: 'Select your industry, enter your business details, and customize your dashboard.',
    icon: Building2,
  },
  {
    number: '03',
    title: 'Manage daily activities',
    desc: 'Record sales, track inventory, and log expenses using plain business language.',
    icon: LayoutDashboard,
  },
  {
    number: '04',
    title: 'Monitor & decide',
    desc: 'Watch your reports build automatically. Use AI insights to forecast and make better decisions.',
    icon: TrendingUp,
  },
];

export default function HowItWorks() {
  return (
    <section id="how-it-works" className="py-24 px-4 bg-white dark:bg-slate-800 transition-colors duration-300 relative overflow-hidden">
      
      {/* Background decoration */}
      <div className="absolute top-0 right-0 -mr-32 -mt-32 w-96 h-96 rounded-full bg-primary-50 dark:bg-slate-700/50 blur-3xl opacity-50 pointer-events-none"></div>

      <div className="max-w-6xl mx-auto relative z-10">
        <div className="text-center max-w-3xl mx-auto mb-16 fade-in visible">
          <div className="eyebrow justify-center mb-4">How it works</div>
          <h2 className="text-display-md font-bold text-gray-900 dark:text-white mb-4">
            From setup to CFO in minutes.
          </h2>
          <p className="text-lg text-gray-600 dark:text-gray-400">
            AI CFO Enterprise is designed to be intuitive. You don't need accounting knowledge to get started.
          </p>
        </div>

        <div className="relative">
          {/* Connecting line (Desktop) */}
          <div className="hidden md:block absolute top-12 left-[10%] right-[10%] h-0.5 bg-gradient-to-r from-transparent via-gray-200 dark:via-slate-700 to-transparent"></div>

          <div className="grid md:grid-cols-4 gap-8 md:gap-4">
            {STEPS.map((step, index) => (
              <div 
                key={step.number} 
                className="relative flex flex-col items-center text-center group fade-in"
                style={{ transitionDelay: `${index * 150}ms` }}
              >
                {/* Step Icon */}
                <div className="w-24 h-24 rounded-full bg-white dark:bg-slate-900 border-4 border-gray-50 dark:border-slate-800 shadow-soft flex items-center justify-center mb-6 relative z-10 group-hover:-translate-y-2 transition-transform duration-300">
                  <step.icon className="w-8 h-8 text-primary-600 dark:text-gold-400" />
                  
                  {/* Step Number Badge */}
                  <div className="absolute -top-2 -right-2 w-8 h-8 rounded-full bg-primary-600 dark:bg-gold-500 text-white dark:text-slate-900 text-sm font-bold flex items-center justify-center border-4 border-white dark:border-slate-800">
                    {step.number}
                  </div>
                </div>

                <h3 className="text-lg font-bold text-gray-900 dark:text-white mb-2">
                  {step.title}
                </h3>
                <p className="text-sm text-gray-600 dark:text-gray-400 leading-relaxed max-w-[200px] mx-auto">
                  {step.desc}
                </p>
              </div>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}