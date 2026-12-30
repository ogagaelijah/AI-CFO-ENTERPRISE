// frontend/src/components/Expenses/SummaryCards.jsx
import { TrendingDown, DollarSign, Tag, Calendar } from 'lucide-react';

const fmt = (v) => `₦${Number(v || 0).toLocaleString(undefined, { maximumFractionDigits: 2 })}`;

const SummaryCards = ({ summary }) => {
  const cards = [
    { key: 'total_entries', label: 'Total Entries', icon: TrendingDown, value: summary?.total_entries || 0 },
    { key: 'total_amount', label: 'Total Expenses', icon: DollarSign, value: fmt(summary?.total_amount), textColor: 'text-red-600 dark:text-red-400' },
    { key: 'categories_used', label: 'Categories', icon: Tag, value: summary?.categories_used || 0 },
    { key: 'average_amount', label: 'Average', icon: Calendar, value: fmt(summary?.average_amount) },
  ];

  return (
    <div className="grid grid-cols-2 md:grid-cols-4 gap-3 sm:gap-4">
      {cards.map((card) => (
        <div key={card.key} className="bg-white dark:bg-slate-800 rounded-xl shadow-sm border border-gray-200 dark:border-slate-700 p-4">
          <div className="flex items-center space-x-2 text-gray-500 dark:text-gray-400">
            <card.icon className="w-4 h-4" />
            <span className="text-xs">{card.label}</span>
          </div>
          <p className={`text-xl font-bold text-gray-900 dark:text-white mt-1 ${card.textColor || ''}`}>
            {card.value}
          </p>
        </div>
      ))}
    </div>
  );
};

export default SummaryCards;