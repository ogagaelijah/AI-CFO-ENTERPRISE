// frontend/src/components/Landing/ContactSection.jsx
// v1.3.0 — Hides raw WhatsApp number, replaces with CTA text. Preserves link logic.

import { useState } from 'react';
import { Phone, MessageCircle, Mail, Copy, Check } from 'lucide-react';

const CONTACTS = [
  {
    Icon: Phone,
    label: 'Call us',
    value: '0810 857 8003',
    href: 'tel:+2348108578003',
    note: 'Mon–Fri, 9am–6pm WAT',
  },
  {
    Icon: MessageCircle,
    label: 'WhatsApp',
    value: 'Chat on WhatsApp', // Changed from the raw number
    href: 'https://wa.me/2347033621133', // Link remains untouched
    note: 'Available Mon–Sat, 9am–6pm', // Changed note to fit the CTA
    external: true,
  },
  {
    Icon: Mail,
    label: 'Email us',
    value: 'support@aicfotechnologies.com',
    copyValue: 'support@aicfotechnologies.com',
    note: 'We reply within 24 hours',
  },
];

function CopyButton({ text }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async (e) => {
    e.preventDefault();
    e.stopPropagation();
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard API can fail on non-HTTPS or older browsers — fail silently
    }
  };

  return (
    <button
      onClick={handleCopy}
      className="inline-flex items-center gap-1.5 mt-3 px-3 py-1.5 text-xs font-semibold text-primary-700 dark:text-gold-400 bg-primary-50 dark:bg-primary-900/30 rounded-md hover:bg-primary-100 dark:hover:bg-primary-900/50 transition"
      aria-label={copied ? 'Copied' : 'Copy email address'}
      type="button"
    >
      {copied ? (
        <>
          <Check className="w-3.5 h-3.5" />
          Copied!
        </>
      ) : (
        <>
          <Copy className="w-3.5 h-3.5" />
          Copy Email
        </>
      )}
    </button>
  );
}

const ContactSection = ({ headingLevel = 'h2' }) => {
  const Heading = headingLevel === 'h1' ? 'h1' : 'h2';

  return (
    <section id="contact" className="py-24 px-4 bg-gray-50 dark:bg-slate-900 transition-colors duration-300">
      <div className="max-w-5xl mx-auto">
        {/* Header */}
        <div className="text-center mb-14 fade-in visible">
          <Heading className="text-display-md font-bold text-gray-900 dark:text-white mb-4">
            Contact AI CFO Enterprise
          </Heading>
          <p className="text-lg text-gray-600 dark:text-gray-400 max-w-2xl mx-auto">
            Have questions about our business management and financial analytics
            platform? Contact our team for product information, onboarding assistance
            or support. We are happy to help your business get started.
          </p>
        </div>

        {/* Cards */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          {CONTACTS.map(({ Icon, label, value, href, copyValue, note, external }, i) => {
            const cardClasses = 'card group flex flex-col items-center justify-center bg-white dark:bg-slate-800 border border-gray-200 dark:border-slate-700 p-8 text-center transition-all duration-300 min-h-[220px]';

            const inner = (
              <>
                <div className="inline-flex items-center justify-center w-14 h-14 rounded-full bg-primary-50 dark:bg-primary-900/30 mb-5 group-hover:scale-110 group-hover:bg-primary-100 dark:group-hover:bg-primary-800 transition-all duration-300">
                  <Icon className="w-6 h-6 text-primary-600 dark:text-gold-400" />
                </div>
                <h3 className="text-xs font-bold uppercase tracking-widest text-gray-500 dark:text-gray-400 mb-2">
                  {label}
                </h3>
                <p className="text-lg font-bold text-gray-900 dark:text-white break-all mb-1 group-hover:text-primary-600 dark:group-hover:text-gold-400 transition-colors">
                  {value}
                </p>
                <p className="text-sm text-gray-500 dark:text-gray-400">{note}</p>
                {copyValue && <CopyButton text={copyValue} />}
              </>
            );

            // Card with link (phone, WhatsApp)
            if (href) {
              return (
                <a
                  key={i}
                  href={href}
                  target={external ? '_blank' : undefined}
                  rel={external ? 'noopener noreferrer' : undefined}
                  className={`${cardClasses} hover:shadow-float hover:-translate-y-1`}
                >
                  {inner}
                </a>
              );
            }

            // Card without link (email + copy button)
            return (
              <div key={i} className={cardClasses}>
                {inner}
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
};

export default ContactSection;