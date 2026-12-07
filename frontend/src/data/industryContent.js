// frontend/src/data/industryContent.js
// v1.2.0 — Restructures showcaseTabs to support dynamic images for the Product Showcase.

export const INDUSTRIES = {
  retail: {
    name: 'Wholesale / Retail',
    icon: 'Store',
    heroHeadline: 'Manage your store like a CFO',
    heroSubheadline: 'Stop juggling spreadsheets, notebooks, or WhatsApp and multiple apps. AI CFO ENTERPRISE brings your wholesale/retail operations, inventory, and financial intelligence into one advanced platform.',
    heroImage: {
      light: '/hero-retail-light.png',
      dark: '/hero-retail-dark.png',
    },
    showcaseTabs: {
      operations: {
        desc: "Record sales, track inventory movements & stock levels in real-time, get overdue debtors' notifications and manage customer payments instantly without complex accounting jargon.",
        imageLight: '/ops-retail-light.png',
        imageDark: '/ops-retail-dark.png',
      },
      reports: {
        desc: 'Track profit margins, cost of goods sold (COGS), and cash flow with comprehensive reports and balance sheets.',
        imageLight: '/preview-reports-light.png',
        imageDark: '/preview-reports.png',
      },
      intelligence: {
        desc: 'AI-driven insights (best-selling stock, demand forecasts, risks, decision) for your retail or wholesale business.',
        imageLight: '/preview-forecast.png',
        imageDark: '/preview-forecast.png',
      }
    }
  },
  education: {
    name: 'Education',
    icon: 'BookOpen',
    heroHeadline: 'Manage your school like a CFO',
    heroSubheadline: 'Stop juggling spreadsheets, notebooks, or WhatsApp and multiple apps. AI CFO ENTERPRISE brings your school\'s fee collections, expenses, and financial intelligence into one advanced platform.',
    heroImage: {
      light: '/hero-education-light.png',
      dark: '/hero-education-dark.png',
    },
    showcaseTabs: {
      operations: {
        desc: 'Track student fee payments, manage enrolments, terms, and monitor outstanding balances.',
        imageLight: '/ops-education-light.png',
        imageDark: '/ops-education-dark.png',
      },
      reports: {
        desc: 'Real-time cash flow tracking, termly budget vs. actual reports, balance sheets, and financial statements.',
        imageLight: '/preview-reports-light.png',
        imageDark: '/preview-reports.png',
      },
      intelligence: {
        desc: 'AI-driven insights (fee collection rates, enrolment forecasts, budget risks, decision) for your educational institution.',
        imageLight: '/preview-forecast.png',
        imageDark: '/preview-forecast.png',
      }
    }
  },
  consultancy: {
    name: 'Consultancy / Services',
    icon: 'Handshake',
    heroHeadline: 'Manage your consultancy like a CFO',
    heroSubheadline: 'Stop juggling spreadsheets, notebooks, or WhatsApp and multiple apps. AI CFO ENTERPRISE brings your consultancy/services operations, client billing, and financial intelligence into one advanced platform.',
    heroImage: {
      light: '/hero-consultancy-light.png',
      dark: '/hero-consultancy-dark.png',
    },
    showcaseTabs: {
      operations: {
        desc: 'Log time entries, generate client invoices, track project profitability, and manage retainers in real-time.',
        imageLight: '/ops-consultancy-light.png',
        imageDark: '/ops-consultancy-dark.png',
      },
      reports: {
        desc: 'Monitor project margins, outstanding invoices, and overall consultancy cash flow with executive summaries and reports.',
        imageLight: '/preview-reports-light.png',
        imageDark: '/preview-reports.png',
      },
      intelligence: {
        desc: 'AI-driven insights (client profitability, pipeline forecasts, capacity risks, decision) for your service firm.',
        imageLight: '/preview-forecast.png',
        imageDark: '/preview-forecast.png',
      }
    }
  },
  construction: {
    name: 'Construction',
    icon: 'HardHat',
    heroHeadline: 'Manage your projects like a CFO',
    heroSubheadline: 'Stop juggling spreadsheets, notebooks, or WhatsApp and multiple apps. AI CFO ENTERPRISE brings your construction projects, material costs, and financial intelligence into one advanced platform.',
    heroImage: {
      light: '/hero-construction-light.png',
      dark: '/hero-construction-dark.png',
    },
    showcaseTabs: {
      operations: {
        desc: 'Track site expenses, manage material procurement, monitor contractor payments, and log daily progress effortlessly.',
        imageLight: '/ops-construction-light.png',
        imageDark: '/ops-construction-dark.png',
      },
      reports: {
        desc: 'See exact project costs, retention balances, and company-wide cash flow with detailed P&L and financial reports.',
        imageLight: '/preview-reports-light.png',
        imageDark: '/preview-reports.png',
      },
      intelligence: {
        desc: 'AI-driven insights (project overruns, material cost forecasts, subcontractor risks, decision) for your construction business.',
        imageLight: '/preview-forecast.png',
        imageDark: '/preview-forecast.png',
      }
    }
  },
  ngo: {
    name: 'NGO / Non-Profit',
    icon: 'Globe',
    heroHeadline: 'Manage your organization like a CFO',
    heroSubheadline: 'Stop juggling spreadsheets, notebooks, or WhatsApp and multiple apps. AI CFO ENTERPRISE brings your NGO operations, donations, and financial intelligence into one advanced platform.',
    heroImage: {
      light: '/hero-ngo-light.png',
      dark: '/hero-ngo-dark.png',
    },
    showcaseTabs: {
      operations: {
        desc: 'Record donations, track pledges, manage program expenses, and ensure total transparency with donor funds.',
        imageLight: '/ops-ngo-light.png',
        imageDark: '/ops-ngo-dark.png',
      },
      reports: {
        desc: 'Track grant utilization, program budgets, and cash flow with comprehensive, audit-ready financial statements.',
        imageLight: '/preview-reports-light.png',
        imageDark: '/preview-reports.png',
      },
      intelligence: {
        desc: 'AI-driven insights (donor retention, funding gaps, program impact costs, decision) for your non-profit.',
        imageLight: '/preview-forecast.png',
        imageDark: '/preview-forecast.png',
      }
    }
  }
};