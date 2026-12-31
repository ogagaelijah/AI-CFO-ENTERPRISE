// frontend/src/components/Income/IncomeTable.jsx
// v1.1.0 - Pending badge for offline rows (_pending), edit/delete
//          disabled until synced.

import { Eye, Edit, Trash2, Clock } from 'lucide-react';

const IncomeTable = ({ incomes, onView, onEdit, onDelete }) => {
  const formatDate = (date) => {
    if (!date) return 'N/A';
    return new Date(date).toLocaleDateString('en-NG', {
      year: 'numeric',
      month: 'short',
      day: 'numeric'
    });
  };

  if (!incomes || incomes.length === 0) {
    return (
      <div className="bg-white dark:bg-slate-800 rounded-xl shadow-sm border border-gray-200 dark:border-slate-700 p-8 text-center">
        <p className="text-gray-500 dark:text-gray-400">No income recorded yet. Record your first income!</p>
      </div>
    );
  }

  return (
    <div className="bg-white dark:bg-slate-800 rounded-xl shadow-sm border border-gray-200 dark:border-slate-700 overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-full">
          <thead className="bg-gray-50 dark:bg-slate-700">
            <tr>
              <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">Source</th>
              <th className="px-4 py-3 text-right text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">Amount</th>
              <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">Description</th>
              <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">Date</th>
              <th className="px-4 py-3 text-right text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-200 dark:divide-slate-700">
            {incomes.map((income) => (
              <tr key={income.id} className="hover:bg-gray-50 dark:hover:bg-slate-700/50 transition">
                <td className="px-4 py-3">
                  <div className="flex items-center gap-2">
                    <p className="text-sm font-medium text-gray-900 dark:text-white">{income.source}</p>
                    {income._pending && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400">
                        <Clock className="w-3 h-3" />
                        Pending
                      </span>
                    )}
                  </div>
                </td>
                <td className="px-4 py-3 text-right text-sm font-medium text-green-600 dark:text-green-400">
                  ₦{(Number(income.amount) || 0).toLocaleString()}
                </td>
                <td className="px-4 py-3 text-sm text-gray-600 dark:text-gray-300">
                  {income.description || 'N/A'}
                </td>
                <td className="px-4 py-3 text-sm text-gray-600 dark:text-gray-300">
                  {formatDate(income.date)}
                </td>
                <td className="px-4 py-3 text-right space-x-1">
                  <button
                    onClick={() => onView(income.id)}
                    className="p-1 text-gray-400 hover:text-primary-600 dark:hover:text-gold-400 transition"
                    title="View Details"
                  >
                    <Eye className="w-4 h-4" />
                  </button>
                  <button
                    onClick={() => onEdit(income)}
                    disabled={!!income._pending}
                    className={`p-1 transition ${income._pending ? 'text-gray-300 dark:text-slate-600 cursor-not-allowed' : 'text-gray-400 hover:text-blue-600'}`}
                    title={income._pending ? 'Pending sync' : 'Edit'}
                  >
                    <Edit className="w-4 h-4" />
                  </button>
                  <button
                    onClick={() => onDelete(income.id)}
                    disabled={!!income._pending}
                    className={`p-1 transition ${income._pending ? 'text-gray-300 dark:text-slate-600 cursor-not-allowed' : 'text-gray-400 hover:text-red-600'}`}
                    title={income._pending ? 'Pending sync' : 'Delete'}
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};

export default IncomeTable;