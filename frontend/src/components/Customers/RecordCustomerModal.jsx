// frontend/src/components/Customers/RecordCustomerModal.jsx
// v1.2.1 — Fix: do not reset form/step when parent create fails.
// v1.2.0-prod — Adds read-only guard: banner + disabled final submit.

import { useState, useEffect } from 'react';
import { X } from 'lucide-react';
import { useWriteGuard } from '../../hooks/useWriteGuard';
import ReadOnlyBanner from '../common/ReadOnlyBanner';

const RecordCustomerModal = ({ isOpen, onSubmit, onClose, error, setError, initialType = null }) => {
  const { canWrite, guardMessage } = useWriteGuard();

  const defaultType = initialType || 'CUSTOMER';
  const [formData, setFormData] = useState({
    name: '',
    phone: '',
    email: '',
    address: '',
    type: defaultType,
    notes: '',
  });
  const [step, setStep] = useState(1);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setFormData({
        name: '',
        phone: '',
        email: '',
        address: '',
        type: initialType || 'CUSTOMER',
        notes: '',
      });
      setStep(1);
    }
  }, [isOpen, initialType]);

  if (!isOpen) return null;

  const handleChange = (e) => {
    const { name, value } = e.target;
    setFormData((prev) => ({ ...prev, [name]: value }));
    if (error) setError('');
  };

  const handleNext = () => {
    if (step === 1 && !formData.name.trim()) {
      setError('Customer name is required');
      return;
    }
    setError('');
    setStep(step + 1);
  };

  const handleBack = () => {
    setError('');
    setStep(step - 1);
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!canWrite) return;
    setLoading(true);
    setError('');

    try {
      const result = await onSubmit(formData);
      if (result === false) return;
      setFormData({
        name: '',
        phone: '',
        email: '',
        address: '',
        type: initialType || 'CUSTOMER',
        notes: '',
      });
      setStep(1);
    } catch (err) {
      // Error handled in parent; keep form data so user can retry.
    } finally {
      setLoading(false);
    }
  };

  const handleClose = () => {
    setFormData({
      name: '',
      phone: '',
      email: '',
      address: '',
      type: initialType || 'CUSTOMER',
      notes: '',
    });
    setStep(1);
    setError('');
    onClose();
  };

  const renderStep = () => {
    switch (step) {
      case 1:
        return (
          <div className="space-y-4">
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                Customer Name <span className="text-red-500">*</span>
              </label>
              <input
                type="text"
                name="name"
                value={formData.name}
                onChange={handleChange}
                placeholder="Enter customer name"
                className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-700 text-gray-900 dark:text-white focus:ring-2 focus:ring-primary-500 focus:border-transparent"
                autoFocus
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                Customer Type
              </label>
              <select
                name="type"
                value={formData.type}
                onChange={handleChange}
                disabled={!!initialType}
                className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-700 text-gray-900 dark:text-white focus:ring-2 focus:ring-primary-500 focus:border-transparent disabled:opacity-60 disabled:cursor-not-allowed"
              >
                <option value="CUSTOMER">Customer</option>
                <option value="PATIENT">Patient</option>
                <option value="CLIENT">Client</option>
                <option value="TENANT">Tenant</option>
                <option value="STUDENT">Student</option>
                <option value="DONOR">Donor</option>
              </select>
              {initialType && (
                <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                  Locked to {initialType} for this page.
                </p>
              )}
            </div>
          </div>
        );
      case 2:
        return (
          <div className="space-y-4">
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                Phone Number
              </label>
              <input
                type="tel"
                name="phone"
                value={formData.phone}
                onChange={handleChange}
                placeholder="Enter phone number (optional)"
                className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-700 text-gray-900 dark:text-white focus:ring-2 focus:ring-primary-500 focus:border-transparent"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                Email Address
              </label>
              <input
                type="email"
                name="email"
                value={formData.email}
                onChange={handleChange}
                placeholder="Enter email address (optional)"
                className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-700 text-gray-900 dark:text-white focus:ring-2 focus:ring-primary-500 focus:border-transparent"
              />
            </div>
          </div>
        );
      case 3:
        return (
          <div className="space-y-4">
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                Address
              </label>
              <textarea
                name="address"
                value={formData.address}
                onChange={handleChange}
                placeholder="Enter address (optional)"
                rows="2"
                className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-700 text-gray-900 dark:text-white focus:ring-2 focus:ring-primary-500 focus:border-transparent"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                Notes
              </label>
              <textarea
                name="notes"
                value={formData.notes}
                onChange={handleChange}
                placeholder="Additional notes (optional)"
                rows="2"
                className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-700 text-gray-900 dark:text-white focus:ring-2 focus:ring-primary-500 focus:border-transparent"
              />
            </div>
          </div>
        );
      case 4:
        return (
          <div className="space-y-4">
            <div className="bg-gray-50 dark:bg-gray-700/50 rounded-lg p-4 space-y-2">
              <p className="text-sm text-gray-600 dark:text-gray-400">
                Please confirm the customer details:
              </p>
              <div className="space-y-1 text-sm">
                <p>
                  <span className="font-medium text-gray-700 dark:text-gray-300">Name:</span>{' '}
                  <span className="text-gray-900 dark:text-white">{formData.name}</span>
                </p>
                <p>
                  <span className="font-medium text-gray-700 dark:text-gray-300">Type:</span>{' '}
                  <span className="text-gray-900 dark:text-white">{formData.type}</span>
                </p>
                <p>
                  <span className="font-medium text-gray-700 dark:text-gray-300">Phone:</span>{' '}
                  <span className="text-gray-900 dark:text-white">{formData.phone || 'Not set'}</span>
                </p>
                <p>
                  <span className="font-medium text-gray-700 dark:text-gray-300">Email:</span>{' '}
                  <span className="text-gray-900 dark:text-white">{formData.email || 'Not set'}</span>
                </p>
                <p>
                  <span className="font-medium text-gray-700 dark:text-gray-300">Address:</span>{' '}
                  <span className="text-gray-900 dark:text-white">{formData.address || 'Not set'}</span>
                </p>
                {formData.notes && (
                  <p>
                    <span className="font-medium text-gray-700 dark:text-gray-300">Notes:</span>{' '}
                    <span className="text-gray-900 dark:text-white">{formData.notes}</span>
                  </p>
                )}
              </div>
            </div>
          </div>
        );
      default:
        return null;
    }
  };

  const getStepTitle = () => {
    switch (step) {
      case 1: return 'Enter Customer Details';
      case 2: return 'Contact Details';
      case 3: return 'Additional Information';
      case 4: return 'Confirm Details';
      default: return '';
    }
  };

  const getStepProgress = () => `${step}/4`;

  const modalTitle = initialType === 'DONOR' ? 'Add Donor' : 'Add Customer';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm">
      <div className="bg-white dark:bg-gray-800 rounded-xl shadow-xl w-full max-w-md max-h-[90vh] overflow-y-auto">
        <div className="sticky top-0 bg-white dark:bg-gray-800 border-b border-gray-200 dark:border-gray-700 px-6 py-4 flex items-center justify-between z-10">
          <div>
            <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
              {modalTitle}
            </h2>
            <p className="text-sm text-gray-500 dark:text-gray-400">
              {getStepTitle()} ({getStepProgress()})
            </p>
          </div>
          <button
            onClick={handleClose}
            className="p-1.5 hover:bg-gray-100 dark:hover:bg-gray-700 rounded-lg transition"
          >
            <X className="w-5 h-5 text-gray-500 dark:text-gray-400" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6">
          <ReadOnlyBanner className="mb-4" />

          {error && (
            <div className="mb-4 p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg text-red-700 dark:text-red-400 text-sm">
              {error}
            </div>
          )}

          {renderStep()}

          <div className="flex justify-between mt-6 pt-4 border-t border-gray-200 dark:border-gray-700">
            <button
              type="button"
              onClick={handleBack}
              className={`px-4 py-2 text-sm font-medium rounded-lg transition ${
                step === 1
                  ? 'text-gray-400 cursor-not-allowed'
                  : 'text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700'
              }`}
              disabled={step === 1}
            >
              Back
            </button>
            <div className="space-x-2">
              {step < 4 ? (
                <button
                  type="button"
                  onClick={handleNext}
                  className="px-4 py-2 bg-primary-600 hover:bg-primary-700 text-white text-sm font-medium rounded-lg transition"
                >
                  Next
                </button>
              ) : (
                <button
                  type="submit"
                  disabled={loading || !canWrite}
                  title={guardMessage}
                  className={`px-4 py-2 text-sm font-medium rounded-lg transition ${
                    loading || !canWrite
                      ? 'bg-gray-300 dark:bg-slate-600 text-gray-500 dark:text-gray-400 cursor-not-allowed'
                      : 'bg-green-600 hover:bg-green-700 text-white'
                  }`}
                >
                  {loading ? 'Creating...' : `Create ${initialType === 'DONOR' ? 'Donor' : 'Customer'}`}
                </button>
              )}
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};

export default RecordCustomerModal;