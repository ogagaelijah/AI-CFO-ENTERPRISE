// frontend/src/pages/Purchases.jsx
// v1.2.1-prod — Match mobile PARTIAL rule (PurchasesScreen v2.1.1).
//          FIX: handlePartialConfirm now blocks amount >= totalCost (was only >).
//               PARTIAL + full amount = PAID, not PARTIAL with 0 balance.
//               Sales web v1.5.2 already does this. Mobile already does this.
//          Preserves: instant detail modal, summary, table, edit/delete (now allowed
//          by backend purchaseRoutes v2.5.0), confirm + partial flow.

import { useState, useEffect } from 'react';
import { useAuth } from '../context/AuthContext';
import api from '../services/api';
import { Plus, X, CheckCircle, AlertCircle } from 'lucide-react';
import PageHeader from '../components/common/PageHeader';
import SummaryCards from '../components/Purchases/SummaryCards';
import PurchaseTable from '../components/Purchases/PurchaseTable';
import RecordPurchaseModal from '../components/Purchases/RecordPurchaseModal';
import ConfirmModal from '../components/Purchases/ConfirmModal';
import PurchaseDetailModal from '../components/Purchases/PurchaseDetailModal';
import EditPurchaseModal from '../components/Purchases/EditPurchaseModal';
import PartialPaymentModal from '../components/Purchases/PartialPaymentModal';

const Purchases = () => {
  const { user } = useAuth();
  const [purchases, setPurchases] = useState([]);
  const [summary, setSummary] = useState({
    total_purchases: 0,
    total_amount: 0,
    total_items: 0,
    average_purchase: 0,
    suppliers_used: 0,
  });
  const [isLoading, setIsLoading] = useState(true);
  
  const [showModal, setShowModal] = useState(false);
  const [showConfirmModal, setShowConfirmModal] = useState(false);
  const [showPartialModal, setShowPartialModal] = useState(false);
  const [showDetailModal, setShowDetailModal] = useState(false);
  const [showEditModal, setShowEditModal] = useState(false);
  const [selectedPurchase, setSelectedPurchase] = useState(null);
  const [isLoadingDetail, setIsLoadingDetail] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [confirmData, setConfirmData] = useState(null);
  const [partialAmount, setPartialAmount] = useState('');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const initialFormData = {
    supplierName: '',
    items: [{ name: '', quantity: '', unitCost: '' }],
    paymentStatus: 'UNPAID',
    purchaseDate: new Date().toISOString().split('T')[0],
    notes: '',
  };

  const [formData, setFormData] = useState(initialFormData);

  useEffect(() => {
    fetchPurchases();
  }, []);

  const fetchPurchases = async () => {
    try {
      setIsLoading(true);
      setError('');
      const response = await api.get('/purchases');
      if (response.data?.success) {
        setPurchases(response.data.data.purchases || []);
        setSummary(response.data.data.summary || {
          total_purchases: 0,
          total_amount: 0,
          total_items: 0,
          average_purchase: 0,
          suppliers_used: 0,
        });
      }
    } catch (error) {
      console.error('Error fetching purchases:', error);
      setError('Failed to load purchases');
    } finally {
      setIsLoading(false);
    }
  };

  // ★ FIXED: Open modal instantly, then fetch data
  const fetchPurchaseDetail = async (id) => {
    setSelectedPurchase(null);
    setIsLoadingDetail(true);
    setShowDetailModal(true);

    try {
      const response = await api.get(`/purchases/${id}`);
      if (response.data?.success) {
        setSelectedPurchase(response.data.data);
      }
    } catch (error) {
      console.error('Error fetching purchase detail:', error);
      setError('Failed to load purchase details');
      setShowDetailModal(false);
    } finally {
      setIsLoadingDetail(false);
    }
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    setError('');
    setSuccess('');

    const items = formData.items || [];
    
    if (items.length === 0) {
      setError('At least one item is required');
      return;
    }

    for (const item of items) {
      if (!item.name || !item.name.trim()) {
        setError('All items must have a name');
        return;
      }
      if (!item.quantity || parseFloat(item.quantity) <= 0) {
        setError(`Quantity for "${item.name || 'item'}" must be greater than 0`);
        return;
      }
      if (!item.unitCost || parseFloat(item.unitCost) <= 0) {
        setError(`Unit cost for "${item.name || 'item'}" must be greater than 0`);
        return;
      }
    }

    if (formData.paymentStatus === 'PARTIAL') {
      setShowModal(false);
      setConfirmData({ ...formData });
      setShowPartialModal(true);
      return;
    }

    setShowModal(false);
    setConfirmData({ ...formData });
    setShowConfirmModal(true);
  };

  const handlePartialConfirm = () => {
    const amount = parseFloat(partialAmount);
    if (isNaN(amount) || amount <= 0) {
      setError('Please enter a valid payment amount');
      return;
    }
    
    const totalCost = (confirmData.items || []).reduce((sum, item) => sum + (parseFloat(item.quantity) * parseFloat(item.unitCost)), 0);
    
    // ★ v1.2.1 — match mobile: PARTIAL must be STRICTLY < total.
    // PARTIAL + full amount = PAID, not PARTIAL with 0 balance. Was only > blocked.
    if (amount >= totalCost) {
      setError(`For partial payment, amount must be greater than 0 and less than total of ₦${totalCost.toLocaleString()}. Choose PAID for full payment.`);
      return;
    }
    
    setError('');
    setShowPartialModal(false);
    setConfirmData({ ...confirmData, amountPaid: amount });
    setShowConfirmModal(true);
  };

  const handleConfirm = async () => {
    if (isSubmitting) return;

    setError('');
    setSuccess('');

    if (!confirmData) {
      setError('No data to confirm');
      return;
    }

    setIsSubmitting(true);

    try {
      const items = confirmData.items.map(item => ({
        name: item.name.trim(),
        quantity: parseFloat(item.quantity) || 1,
        unitCost: parseFloat(item.unitCost) || 0,
      }));

      const totalCost = items.reduce((sum, item) => sum + (item.quantity * item.unitCost), 0);

      const payload = {
        supplierName: confirmData.supplierName?.trim() || null,
        items: items,
        totalCost: totalCost,
        paymentStatus: confirmData.paymentStatus,
        amountPaid: confirmData.amountPaid || 0,
        purchaseDate: confirmData.purchaseDate,
        notes: confirmData.notes?.trim() || '',
        businessId: user?.businessId || user?.id,
        confirmed: true,
      };

      const response = await api.post('/purchases', payload);

      if (response.data?.success) {
        setShowConfirmModal(false);
        setShowPartialModal(false);
        setConfirmData(null);
        setPartialAmount('');
        setFormData(initialFormData);
        
        let message = `✅ Purchase recorded successfully! ${items.length} item(s) added to inventory.`;
        if (confirmData.paymentStatus === 'PARTIAL') {
          message += `\n💵 Amount Paid: ₦${(confirmData.amountPaid || 0).toLocaleString()}`;
          message += `\n🔴 Remaining Balance: ₦${(totalCost - (confirmData.amountPaid || 0)).toLocaleString()}`;
          message += `\n🏦 Creditor created for remaining balance.`;
        }
        setSuccess(message);
        await fetchPurchases();
      } else {
        setError(response.data?.message || 'Failed to record purchase');
      }
    } catch (error) {
      console.error('❌ Error recording purchase:', error);
      const errorMsg = error.response?.data?.message || 'Failed to record purchase';
      setError(errorMsg);
      setShowConfirmModal(false);
      setShowModal(true);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleEditSubmit = async (updatedData) => {
    setError('');
    setSuccess('');

    try {
      const response = await api.put(`/purchases/${selectedPurchase.id}`, {
        supplierName: updatedData.supplierName?.trim() || null,
        paymentStatus: updatedData.paymentStatus,
        purchaseDate: updatedData.purchaseDate,
        notes: updatedData.notes?.trim() || '',
        itemName: updatedData.itemName,
        quantity: updatedData.quantity,
        unitCost: updatedData.unitCost,
      });

      if (response.data?.success) {
        setShowEditModal(false);
        setSelectedPurchase(null);
        setSuccess('✅ Purchase updated successfully!');
        await fetchPurchases();
      } else {
        setError(response.data?.message || 'Failed to update purchase');
      }
    } catch (error) {
      console.error('Error updating purchase:', error);
      setError(error.response?.data?.message || 'Failed to update purchase');
    }
  };

  const handleDelete = async (id) => {
    if (!confirm('Are you sure you want to delete this purchase record? This will also affect inventory.')) return;

    try {
      const response = await api.delete(`/purchases/${id}`);
      if (response.data?.success) {
        setSuccess('✅ Purchase deleted successfully!');
        await fetchPurchases();
      } else {
        setError(response.data?.message || 'Failed to delete purchase');
      }
    } catch (error) {
      console.error('Error deleting purchase:', error);
      setError(error.response?.data?.message || 'Failed to delete purchase');
    }
  };

  const handleCancelConfirm = () => {
    if (isSubmitting) return;
    setShowConfirmModal(false);
    setConfirmData(null);
    setShowModal(true);
  };

  const handleCancelPartial = () => {
    setShowPartialModal(false);
    setConfirmData(null);
    setPartialAmount('');
    setShowModal(true);
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center min-h-[400px]">
        <div className="text-center">
          <div className="w-12 h-12 border-4 border-primary-600 border-t-transparent rounded-full animate-spin mx-auto" />
          <p className="mt-4 text-gray-600 dark:text-gray-400">Loading purchases...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Purchases"
        subtitle="Stock intake and supplier purchases"
        actions={
          <button
            onClick={() => {
              setShowModal(true);
              setError('');
              setSuccess('');
              setConfirmData(null);
              setPartialAmount('');
            }}
            className="flex items-center space-x-2 px-4 py-2 bg-primary-600 hover:bg-primary-700 text-white rounded-lg transition"
          >
            <Plus className="w-5 h-5" />
            <span>Record Purchase</span>
          </button>
        }
      />

      {error && (
        <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 text-red-700 dark:text-red-400 px-4 py-3 rounded-lg flex items-center space-x-2">
          <AlertCircle className="w-5 h-5 flex-shrink-0" />
          <span>{error}</span>
          <button onClick={() => setError('')} className="ml-auto text-red-500 hover:text-red-700">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}
      {success && (
        <div className="bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800 text-green-700 dark:text-green-400 px-4 py-3 rounded-lg flex items-center space-x-2">
          <CheckCircle className="w-5 h-5 flex-shrink-0" />
          <span>{success}</span>
          <button onClick={() => setSuccess('')} className="ml-auto text-green-500 hover:text-green-700">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      <SummaryCards summary={summary} />

      <PurchaseTable
        purchases={purchases}
        onView={fetchPurchaseDetail}
        onEdit={(purchase) => {
          setSelectedPurchase(purchase);
          setShowEditModal(true);
        }}
        onDelete={handleDelete}
      />

      <RecordPurchaseModal
        isOpen={showModal}
        form={formData}
        setForm={setFormData}
        onSubmit={handleSubmit}
        onClose={() => setShowModal(false)}
        error={error}
      />

      <PartialPaymentModal
        isOpen={showPartialModal}
        data={confirmData}
        amount={partialAmount}
        setAmount={setPartialAmount}
        onConfirm={handlePartialConfirm}
        onCancel={handleCancelPartial}
        error={error}
        setError={setError}
      />

      <ConfirmModal
        isOpen={showConfirmModal}
        data={confirmData}
        onConfirm={handleConfirm}
        onCancel={handleCancelConfirm}
        submitting={isSubmitting}
      />

      <PurchaseDetailModal
        isOpen={showDetailModal}
        purchase={selectedPurchase}
        isLoading={isLoadingDetail}
        onClose={() => {
          setShowDetailModal(false);
          setSelectedPurchase(null);
        }}
      />

      <EditPurchaseModal
        isOpen={showEditModal}
        purchase={selectedPurchase}
        onSubmit={handleEditSubmit}
        onClose={() => {
          setShowEditModal(false);
          setSelectedPurchase(null);
        }}
        error={error}
        setError={setError}
      />
    </div>
  );
};

export default Purchases;