// frontend/src/components/Landing/PricingSection.jsx
// v1.1.0 — Konna-style visual upgrade. Preserves all API and routing logic.

import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Check, Loader2 } from 'lucide-react';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:5000/api';

const PLAN_FEATURES = [
  { key: 'sales', label: 'Sales & Income tracking' },
  { key: 'inventory', label: 'Inventory management' },
  { key: 'debtors', label: 'Debtors & Creditors' },
  { key: 'reports_basic', label: 'Daily / Weekly / Monthly reports' },
  { key: 'reports_financial', label: 'P&L · Cash Flow · Balance Sheet' },
  { key: 'reports_executive', label: 'Executive reports' },
  { key: 'reports_export', label: 'Export PDF / Excel' },
  { key: 'analytics', label: 'Analytics dashboard' },
  { key: 'forecast', label: 'Forecasting' },
  { key: 'risk', label: 'Risk detection' },
  { key: 'decisions', label: 'Decision engine' },
  { key: 'ai_advisor', label: 'AI CFO Advisor' },
  { key: 'team_roles', label: 'Team roles' },
  { key: 'multi_business', label: 'Multi-business' },
  { key: 'api_access', label: 'API access' },
  { key: 'white_label', label: 'White-label' },
];

const PricingSection = ({ headingLevel = 'h2' }) => {
  const [billingCycle, setBillingCycle] = useState('monthly');
  const [plans, setPlans] = useState([]);
  const [plansLoading, setPlansLoading] = useState(true);
  const [plansError, setPlansError] = useState('');
  const sectionRef = useRef(null);

  const Heading = headingLevel === 'h1' ? 'h1' : 'h2';

  useEffect(() => {
    let cancelled = false;

    const load = async () => {
      try {
        const res = await fetch(`${API_URL}/subscription/plans`, {
          credentials: 'include',
        });

        const json = await res.json();

        if (cancelled) return;

        if (json?.success && Array.isArray(json.plans)) {
          setPlans(json.plans);
        } else {
          setPlansError('Unable to load plans');
        }
      } catch {
        if (!cancelled) {
          setPlansError('Unable to load plans');
        }
      } finally {
        if (!cancelled) {
          setPlansLoading(false);
        }
      }
    };

    load();

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const section = sectionRef.current;
    if (!section) return;

    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add('visible');
          }
        });
      },
      { threshold: 0.1, rootMargin: '0px 0px -50px 0px' }
    );

    const timeout = setTimeout(() => {
      const elements = section.querySelectorAll('.fade-in');

      elements.forEach((el) => {
        observer.observe(el);

        const rect = el.getBoundingClientRect();
        if (rect.top < window.innerHeight) {
          el.classList.add('visible');
        }
      });
    }, 100);

    return () => {
      clearTimeout(timeout);
      observer.disconnect();
    };
  }, [plans, plansLoading, plansError]);

  return (
    <section
      id="pricing"
      ref={sectionRef}
      className="py-24 px-4 bg-white dark:bg-slate-800 transition-colors duration-300"
    >
      <div className="max-w-6xl mx-auto">
        <Heading className="text-display-md font-bold text-center text-gray-900 dark:text-white mb-4 fade-in">
          Simple, transparent pricing
        </Heading>

        <p className="text-center text-lg text-gray-600 dark:text-gray-400 mb-10 fade-in">
          Start with a 14-day Pro trial. No card required.
        </p>

        <div className="flex justify-center mb-12 fade-in">
          <div className="inline-flex items-center bg-gray-100 dark:bg-slate-900 rounded-full p-1 border border-gray-200 dark:border-slate-700">
            <button
              onClick={() => setBillingCycle('monthly')}
              className={`px-6 py-2.5 text-sm font-semibold rounded-full transition-all duration-300 ${
                billingCycle === 'monthly'
                  ? 'bg-white dark:bg-slate-700 text-gray-900 dark:text-white shadow-sm'
                  : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white'
              }`}
            >
              Monthly
            </button>

            <button
              onClick={() => setBillingCycle('yearly')}
              className={`px-6 py-2.5 text-sm font-semibold rounded-full transition-all duration-300 flex items-center gap-2 ${
                billingCycle === 'yearly'
                  ? 'bg-white dark:bg-slate-700 text-gray-900 dark:text-white shadow-sm'
                  : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white'
              }`}
            >
              Annual
              <span className="px-2 py-0.5 text-xs font-bold rounded-full bg-green-100 dark:bg-green-900/30 text-green-700 dark:text-green-300">
                Save 17%
              </span>
            </button>
          </div>
        </div>

        {plansLoading ? (
          <div className="flex items-center justify-center py-16">
            <Loader2 className="w-8 h-8 animate-spin text-primary-600" />
          </div>
        ) : plansError ? (
          <div className="text-center text-red-600 dark:text-red-400 py-8">
            {plansError}
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-8 items-center">
            {plans.map((plan, index) => {
              const isYearly = billingCycle === 'yearly';
              const amount = isYearly
                ? plan.pricing?.yearly
                : plan.pricing?.monthly;

              const isPopular = plan.id === 'pro';

              const featureList = PLAN_FEATURES
                .filter((f) => plan.features?.[f.key])
                .map((f) => f.label);

              return (
                <div
                  key={plan.id}
                  className={`card relative flex flex-col text-center fade-in ${
                    isPopular
                      ? 'border-2 border-primary-600 dark:border-gold-400 shadow-xl md:scale-105 z-10 bg-white dark:bg-slate-800 py-10'
                      : 'bg-white dark:bg-slate-800'
                  }`}
                  style={{ transitionDelay: `${index * 150}ms` }}
                >
                  {isPopular && (
                    <span className="absolute -top-3.5 left-1/2 -translate-x-1/2 px-4 py-1 text-xs font-bold tracking-wide uppercase text-white bg-primary-600 dark:bg-gold-500 dark:text-slate-900 rounded-full whitespace-nowrap shadow-md">
                      Most Popular
                    </span>
                  )}

                  <h3 className="text-2xl font-bold text-gray-900 dark:text-white">
                    {plan.name}
                  </h3>

                  <p className="text-sm text-gray-500 dark:text-gray-400 mt-2 min-h-[40px] px-4">
                    {plan.description}
                  </p>

                  <div className="my-6">
                    <span className="text-4xl md:text-5xl font-extrabold text-gray-900 dark:text-white">
                      ₦{Number(amount || 0).toLocaleString()}
                    </span>

                    <span className="text-base font-medium text-gray-500 dark:text-gray-400">
                      /{isYearly ? 'year' : 'month'}
                    </span>

                    {isYearly && plan.pricing?.yearlySavings > 0 && (
                      <p className="text-xs font-medium text-green-600 dark:text-green-400 mt-2">
                        Save ₦{plan.pricing.yearlySavings.toLocaleString()} vs monthly
                      </p>
                    )}
                  </div>

                  <ul className="text-left text-gray-600 dark:text-gray-400 space-y-3 mb-8 px-2 flex-1">
                    {featureList.slice(0, 6).map((label, i) => (
                      <li key={i} className="flex items-start">
                        <div className="p-0.5 rounded-full bg-green-100 dark:bg-green-900/30 mr-3 mt-0.5 shrink-0">
                          <Check className="w-3.5 h-3.5 text-green-600 dark:text-green-400" />
                        </div>
                        <span className="text-sm font-medium">{label}</span>
                      </li>
                    ))}

                    {featureList.length > 6 && (
                      <li className="text-sm font-medium text-gray-400 dark:text-gray-500 italic mt-2 pt-2 border-t border-gray-100 dark:border-slate-700">
                        + {featureList.length - 6} more features included
                      </li>
                    )}
                  </ul>

                  <Link
                    to={`/register?plan=${plan.id}`}
                    className={`block w-full py-3.5 rounded-xl font-bold transition-all duration-300 text-center mt-auto ${
                      isPopular
                        ? 'bg-primary-600 hover:bg-primary-700 text-white shadow-glow hover:shadow-lg'
                        : 'bg-gray-100 dark:bg-slate-700 text-gray-900 dark:text-white hover:bg-gray-200 dark:hover:bg-slate-600'
                    }`}
                  >
                    Start free trial
                  </Link>
                </div>
              );
            })}
          </div>
        )}

        <p className="text-center text-sm font-medium text-gray-500 dark:text-gray-400 mt-10 fade-in">
          All paid plans include a 14-day free trial. Cancel anytime.
        </p>
      </div>
    </section>
  );
};

export default PricingSection;