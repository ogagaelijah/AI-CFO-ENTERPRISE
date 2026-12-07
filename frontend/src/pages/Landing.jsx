// frontend/src/pages/Landing.jsx
// v3.1.0 — Updates SEO meta tags and structured data to be multi-industry.

import { useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { Helmet } from 'react-helmet-async';

import Navbar from '../components/Landing/Navbar';
import Hero from '../components/Landing/Hero';
import ProductShowcase from '../components/Landing/ProductShowcase';
import ProblemStatement from '../components/Landing/ProblemStatement';
import AboutSection from '../components/Landing/AboutSection';
import Features from '../components/Landing/Features';
import HowItWorks from '../components/Landing/HowItWorks';
import Industries from '../components/Landing/Industries';
import FAQSection from '../components/Landing/FAQSection';
import LoyaltyBanner from '../components/Landing/LoyaltyBanner';
import ResourcesSection from '../components/Landing/ResourcesSection';
import ContactSection from '../components/Landing/ContactSection';
import Footer from '../components/Landing/Footer';
import ChatWidget from '../components/Landing/ChatWidget';
import PricingSection from '../components/Landing/PricingSection';

const Landing = () => {
  const location = useLocation();
  
  // State for the multi-industry switcher
  const [activeIndustry, setActiveIndustry] = useState('retail');

  // Homepage animations
  useEffect(() => {
    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) entry.target.classList.add('visible');
        });
      },
      { threshold: 0.1, rootMargin: '0px 0px -50px 0px' }
    );

    const timeout = setTimeout(() => {
      const elements = document.querySelectorAll('.fade-in');

      elements.forEach((el) => {
        observer.observe(el);

        const rect = el.getBoundingClientRect();
        if (rect.top < window.innerHeight) {
          el.classList.add('visible');
        }
      });
    }, 100);

    const handleScroll = () => {
      const elements = document.querySelectorAll('.fade-in:not(.visible)');

      elements.forEach((el) => {
        const rect = el.getBoundingClientRect();

        if (rect.top < window.innerHeight - 50) {
          el.classList.add('visible');
        }
      });
    };

    window.addEventListener('scroll', handleScroll);

    return () => {
      clearTimeout(timeout);
      observer.disconnect();
      window.removeEventListener('scroll', handleScroll);
    };
  }, []);

  // Homepage hash navigation.
  useEffect(() => {
    if (location.pathname !== '/' || !location.hash) return;

    let firstFrame;
    let secondFrame;

    const targetId = decodeURIComponent(location.hash.slice(1));

    firstFrame = requestAnimationFrame(() => {
      secondFrame = requestAnimationFrame(() => {
        const target = document.getElementById(targetId);

        if (target) {
          target.scrollIntoView({
            behavior: 'smooth',
            block: 'start',
          });
        }
      });
    });

    return () => {
      cancelAnimationFrame(firstFrame);
      cancelAnimationFrame(secondFrame);
    };
  }, [location.pathname, location.hash]);

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-slate-900 transition-colors duration-300 overflow-x-hidden">
      <Helmet>
        {/* Structured Data — Organization, Website and Software Application */}
        <script type="application/ld+json">
          {JSON.stringify({
            "@context": "https://schema.org",
            "@graph": [
              {
                "@type": "Organization",
                "@id": "https://aicfotechnologies.com/#organization",
                "name": "AI CFO Technologies Ltd",
                "url": "https://aicfotechnologies.com/",
                "brand": "AI CFO Enterprise"
              },
              {
                "@type": "WebSite",
                "@id": "https://aicfotechnologies.com/#website",
                "name": "AI CFO Enterprise",
                "url": "https://aicfotechnologies.com/",
                "description": "Official website of AI CFO Enterprise, a business management and financial analytics platform for African organizations.",
                "inLanguage": "en",
                "publisher": {
                  "@id": "https://aicfotechnologies.com/#organization"
                }
              },
              {
                "@type": "SoftwareApplication",
                "@id": "https://aicfotechnologies.com/#software",
                "name": "AI CFO Enterprise",
                "url": "https://aicfotechnologies.com/",
                "description": "A business management and financial analytics platform that helps African organizations track revenue, inventory, expenses, receivables, cash flow, profits, and business performance.",
                "applicationCategory": "BusinessApplication",
                "operatingSystem": "Web browser",
                "image": "https://aicfotechnologies.com/og-image.png?v=1",
                "featureList": [
                  "Revenue and income tracking",
                  "Inventory and asset management",
                  "Receivables and payables management",
                  "Business reports and financial analytics",
                  "Financial forecasting",
                  "AI-powered business insights"
                ],
                "publisher": {
                  "@id": "https://aicfotechnologies.com/#organization"
                }
              }
            ]
          })}
        </script>

        <title>AI CFO Enterprise | Business Management & Financial Analytics for African Organizations</title>

        <meta
          name="description"
          content="Manage your business with AI CFO Enterprise. Track revenue, inventory, expenses, receivables, cash flow and profits. Get financial analytics and business insights in one platform built for African organizations across Retail, Education, Consultancy, Construction, and NGOs."
        />

        <meta
          name="robots"
          content="index, follow"
        />

        <link
          rel="canonical"
          href="https://aicfotechnologies.com/"
        />

        <meta
          property="og:type"
          content="website"
        />

        <meta
          property="og:site_name"
          content="AI CFO Enterprise"
        />

        <meta
          property="og:title"
          content="AI CFO Enterprise | Business Management & Financial Analytics"
        />

        <meta
          property="og:description"
          content="Track revenue, inventory, expenses, receivables, cash flow and business performance with AI CFO Enterprise."
        />

        <meta
          property="og:url"
          content="https://aicfotechnologies.com/"
        />

        <meta
          property="og:image"
          content="https://aicfotechnologies.com/og-image.png?v=1"
        />

        <meta
          name="twitter:card"
          content="summary_large_image"
        />

        <meta
          name="twitter:title"
          content="AI CFO Enterprise | Financial Intelligence for African Organizations"
        />

        <meta
          name="twitter:description"
          content="Manage revenue, inventory, cash flow and business performance in one platform."
        />

        <meta
          name="twitter:image"
          content="https://aicfotechnologies.com/og-image.png?v=1"
        />
      </Helmet>

      {/* Navbar */}
      <Navbar />

      {/* Hero */}
      <Hero activeIndustry={activeIndustry} setActiveIndustry={setActiveIndustry} />

      {/* Product Showcase */}
      <ProductShowcase activeIndustry={activeIndustry} />

      {/* Problem Statement */}
      <ProblemStatement />

      {/* About */}
      <AboutSection />

      {/* Features */}
      <Features />

      {/* How It Works */}
      <HowItWorks />

      {/* Industries */}
      <Industries />

      {/* Pricing */}
      <PricingSection />

      {/* Loyalty Banner */}
      <LoyaltyBanner />

      {/* FAQ */}
      <FAQSection />

      {/* Resources */}
      <ResourcesSection />

      {/* Contact */}
      <ContactSection />

      {/* Footer */}
      <Footer />

      {/* Chat widget — landing page only */}
      <ChatWidget />
    </div>
  );
};

export default Landing;