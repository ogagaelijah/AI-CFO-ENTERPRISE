// frontend/src/pages/Customers.jsx
// v2.0.1 — handleCreate returns true/false so RecordCustomerModal
//          only resets form on success.
// v2.0.0 — Phase M6-W: offline-first replica-backed Customers.
//          - Read: replica-first (getCustomersFromReplica) + pullAllReplicas.
//          - Create: online POST /customers; offline → offlineCustomers queue + temp replica.
//          - Edit/Delete: online only (server PUT/DELETE not idempotent for queue);
//            deleting a pending temp customer cancels the queued CREATE.
//          - Preserves v1.4.0: instant detail modal, type filter (initialType), labels.

import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useAuth } from '../context/AuthContext';
import { useOffline } from '../context/OfflineContext';
import api from '../services/api';
import { db } from '../db/localDB';
import { getCustomersFromReplica, getCustomerByIdFromReplica } from '../db/replicaRepository';
import { pullAllReplicas } from '../db/replicaSync';
import { Plus, X, CheckCircle, AlertCircle } from 'lucide-react';
import PageHeader from '../components/common/PageHeader';
import Pagination from '../components/common/Pagination';
import SummaryCards from '../components/Customers/SummaryCards';
import CustomerTable from '../components/Customers/CustomerTable';
import RecordCustomerModal from '../components/Customers/RecordCustomerModal';
import EditCustomerModal from '../components/Customers/EditCustomerModal';
import CustomerDetailModal from '../components/Customers/CustomerDetailModal';
import ConfirmModal from '../components/Customers/ConfirmModal';

const TYPE_LABELS = {
  CUSTOMER: { singular: 'Customer', plural: 'Customers' },
  CLIENT:   { singular: 'Client',   plural: 'Clients' },
  DONOR:    { singular: 'Donor',    plural: 'Donors' },
  PATIENT:  { singular: 'Patient',  plural: 'Patients' },
  TENANT:   { singular: 'Tenant',   plural: 'Tenants' },
  STUDENT:  { singular: 'Student',  plural: 'Students' },
};

const DEFAULT_LIMIT = 10;

const makeUUID = () =>
  (typeof crypto !== 'undefined' && crypto.randomUUID)
    ? crypto.randomUUID()
    : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
        const r = (Math.random() * 16) | 0;
        return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
      });

const parseMetadata = (value) => {
  if (value && typeof value === 'object') return value;
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      return (parsed && typeof parsed === 'object') ? parsed : {};
    } catch {
      return {};
    }
  }
  return {};
};

const putReplicaRow = async (c) => {
  if (!c || c.id == null) return;
  await db.customers.put({
    id: c.id,
    business_id: c.business_id ?? null,
    name: c.name ?? '',
    phone: c.phone ?? null,
    email: c.email ?? null,
    address: c.address ?? null,
    type: c.type || 'CUSTOMER',
    notes: c.notes ?? '',
    metadata: parseMetadata(c.metadata),
    client_id: c.client_id ?? c.clientId ?? null,
    updated_at: c.updated_at ?? new Date().toISOString(),
    deleted_at: null,
    synced: 1,
  });
};

const putTempCustomerRow = async (data, clientId, businessId) => {
  const row = {
    id: -(Date.now() * 1000 + Math.floor(Math.random() * 1000)),
    business_id: businessId ?? null,
    name: data.name ?? '',
    phone: data.phone ?? null,
    email: data.email ?? null,
    address: data.address ?? null,
    type: data.type || 'CUSTOMER',
    notes: data.notes ?? '',
    metadata: parseMetadata(data.metadata),
    client_id: clientId,
    updated_at: new Date().toISOString(),
    deleted_at: null,
    synced: 0,
  };
  await db.customers.put(row);
  return row;
};

const Customers = ({ initialType = null }) => {
  const { user } = useAuth();
  const { isOnline, queue, syncQueue, addCustomerToQueue } = useOffline();
  const labels = TYPE_LABELS[initialType] || TYPE_LABELS.CUSTOMER;
  const businessId = user?.businessId || user?.id;

  const [page, setPage] = useState(1);
  const [limit] = useState(DEFAULT_LIMIT);
  const [allCustomers, setAllCustomers] = useState([]);
  const [hasLoadedOnce, setHasLoadedOnce] = useState(false);
  const [loadError, setLoadError] = useState('');

  const [showModal, setShowModal] = useState(false);
  const [showEditModal, setShowEditModal] = useState(false);
  const [showDetailModal, setShowDetailModal] = useState(false);
  const [showConfirmModal, setShowConfirmModal] = useState(false);
  const [selectedCustomer, setSelectedCustomer] = useState(null);
  const [isLoadingDetail, setIsLoadingDetail] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const isOnlineRef = useRef(isOnline);
  isOnlineRef.current = isOnline;

  useEffect(() => {
    if (!success) return;
    const t = setTimeout(() => setSuccess(''), 4000);
    return () => clearTimeout(t);
  }, [success]);

  const readReplica = useCallback(async () => {
    try {
      const rows = await getCustomersFromReplica();
      setAllCustomers(rows || []);
      setLoadError('');
    } catch (e) {
      setLoadError(e?.message || 'Failed to read customers');
    } finally {
      setHasLoadedOnce(true);
    }
  }, []);

  const refresh = useCallback(async () => {
    if (isOnlineRef.current) {
      try { await pullAllReplicas(); } catch (e) { console.error('[Customers] pull failed:', e?.message); }
    }
    await readReplica();
  }, [readReplica]);

  useEffect(() => {
    let alive = true;
    (async () => {
      await readReplica();
      if (alive && isOnlineRef.current) {
        try { await pullAllReplicas(); } catch (e) { console.error('[Customers] pull failed:', e?.message); }
        if (alive) await readReplica();
      }
    })();
    return () => { alive = false; };
  }, [readReplica]);

  const prevQueueLenRef = useRef(0);
  useEffect(() => {
    const len = (queue || []).filter(q => q._table === 'offlineCustomers').length;
    if (prevQueueLenRef.current > 0 && len === 0) readReplica();
    prevQueueLenRef.current = len;
  }, [queue, readReplica]);

  const filteredByType = useMemo(
    () => (initialType ? allCustomers.filter(c => (c.type || 'CUSTOMER') === initialType) : allCustomers),
    [allCustomers, initialType]
  );

  const total = filteredByType.length;
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const safePage = Math.min(page, totalPages);
  const pageRows = filteredByType.slice((safePage - 1) * limit, safePage * limit);
  const pagination = {
    page: safePage, limit, total, totalPages,
    hasNext: safePage < totalPages, hasPrev: safePage > 1,
  };
  const summary = { total, active: total };

  const pendingCount = useMemo(
    () => (queue || []).filter(q => q._table === 'offlineCustomers').length,
    [queue]
  );

  const fetchCustomerDetail = async (id) => {
    setSelectedCustomer(null);
    setIsLoadingDetail(true);
    setShowDetailModal(true);
    try {
      const row = await getCustomerByIdFromReplica(id);
      const isTemp = row && (Number(row.id) < 0 || row.synced === 0);
      if (row && isTemp) {
        setSelectedCustomer(row);
        return;
      }
      if (isOnlineRef.current) {
        try {
          const response = await api.get(`/customers/${id}`, { params: { businessId } });
          if (response.data?.success) {
            setSelectedCustomer(response.data.customer);
            return;
          }
        } catch (e) { /* fall through to replica */ }
      }
      if (row) setSelectedCustomer(row);
      else {
        setError('Failed to load customer details');
        setShowDetailModal(false);
      }
    } finally {
      setIsLoadingDetail(false);
    }
  };

  const handleCreate = async (data) => {
    setError('');
    setSuccess('');
    const clientId = makeUUID();
    const payload = { ...data, businessId, clientId };

    if (isOnline) {
      try {
        const response = await api.post('/customers', payload);
        if (response.data?.success) {
          const saved = response.data?.customer || response.data?.data;
          if (saved?.id != null) await putReplicaRow(saved);
          setShowModal(false);
          setSuccess(`✅ ${labels.singular} created successfully!`);
          await refresh();
          return true;
        }
        setError(response.data?.message || `Failed to create ${labels.singular.toLowerCase()}`);
        return false;
      } catch (err) {
        if (err?.response) {
          setError(err.response?.data?.message || `Failed to create ${labels.singular.toLowerCase()}`);
          return false;
        }
      }
    }

    await addCustomerToQueue(payload);
    await putTempCustomerRow(payload, clientId, businessId);
    setShowModal(false);
    setSuccess('Saved offline — will sync when online.');
    await readReplica();
    return true;
  };

  const handleUpdate = async (data) => {
    setError('');
    setSuccess('');
    if (Number(selectedCustomer?.id) < 0 || selectedCustomer?.synced === 0) {
      setError('This customer is pending sync. Edit after it syncs.');
      return;
    }
    if (!isOnline) {
      setError('Editing requires a connection. Changes can be made when back online.');
      return;
    }
    try {
      const response = await api.put(`/customers/${selectedCustomer.id}`, { ...data, businessId });
      if (response.data?.success) {
        const saved = response.data?.customer || response.data?.data;
        if (saved?.id != null) await putReplicaRow(saved);
        setShowEditModal(false);
        setSelectedCustomer(null);
        setSuccess(`✅ ${labels.singular} updated successfully!`);
        await refresh();
      } else {
        setError(response.data?.message || `Failed to update ${labels.singular.toLowerCase()}`);
      }
    } catch (err) {
      setError(err.response?.data?.message || `Failed to update ${labels.singular.toLowerCase()}`);
    }
  };

  const handleDelete = async () => {
    if (!selectedCustomer) return;
    setError('');
    setSuccess('');
    const id = selectedCustomer.id;
    const isTemp = Number(id) < 0 || selectedCustomer.synced === 0;

    if (isTemp) {
      const cid = selectedCustomer.client_id || selectedCustomer.clientId;
      if (cid) {
        const qrows = await db.offlineCustomers.toArray();
        for (const q of qrows) {
          const qCid = q.clientId || q.client_id;
          if (qCid === cid && Number(q.synced) === 0) {
            await db.offlineCustomers.delete(q.id);
          }
        }
      }
      await db.customers.delete(id);
      setShowConfirmModal(false);
      setSelectedCustomer(null);
      setSuccess('Pending customer removed.');
      await readReplica();
      return;
    }

    if (!isOnline) {
      setError('Deleting requires a connection.');
      return;
    }
    try {
      const response = await api.delete(`/customers/${id}`, { params: { businessId } });
      if (response.data?.success) {
        await db.customers.delete(id);
        setShowConfirmModal(false);
        setSelectedCustomer(null);
        setSuccess(`✅ ${labels.singular} deleted successfully!`);
        await refresh();
      } else {
        setError(response.data?.message || `Failed to delete ${labels.singular.toLowerCase()}`);
      }
    } catch (err) {
      setError(err.response?.data?.message || `Failed to delete ${labels.singular.toLowerCase()}`);
    }
  };

  if (!hasLoadedOnce) {
    return (
      <div className="flex items-center justify-center min-h-[400px]">
        <div className="text-center">
          <div className="w-12 h-12 border-4 border-primary-600 border-t-transparent rounded-full animate-spin mx-auto" />
          <p className="mt-4 text-gray-600 dark:text-gray-400">Loading {labels.plural.toLowerCase()}...</p>
        </div>
      </div>
    );
  }

  const displayError = error || loadError;

  return (
    <div className="space-y-6">
      <PageHeader
        title={labels.plural}
        subtitle={initialType ? `Your ${labels.plural.toLowerCase()} records` : 'Your customer records'}
        actions={
          <button
            onClick={() => { setShowModal(true); setError(''); setSuccess(''); }}
            className="flex items-center space-x-2 px-4 py-2 bg-primary-600 hover:bg-primary-700 text-white rounded-lg transition"
          >
            <Plus className="w-5 h-5" />
            <span>Add {labels.singular}</span>
          </button>
        }
      />

      {(!isOnline || pendingCount > 0) && (
        <div className="bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-300 px-4 py-3 rounded-lg flex items-center justify-between">
          <span>
            {!isOnline ? `Offline — showing saved ${labels.plural.toLowerCase()}.` : 'Pending customer changes waiting to sync.'}
            {pendingCount > 0 && ` (${pendingCount} pending)`}
          </span>
          {isOnline && pendingCount > 0 && (
            <button onClick={() => syncQueue()} className="px-3 py-1 text-sm font-medium bg-amber-600 hover:bg-amber-700 text-white rounded-lg">
              Sync now
            </button>
          )}
        </div>
      )}

      {displayError && (
        <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 text-red-700 dark:text-red-400 px-4 py-3 rounded-lg flex items-center space-x-2">
          <AlertCircle className="w-5 h-5 flex-shrink-0" />
          <span>{displayError}</span>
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

      <SummaryCards summary={summary} entityName={labels.plural} />

      <div className="bg-white dark:bg-slate-800 rounded-xl shadow-sm border border-gray-200 dark:border-slate-700 overflow-hidden">
        <CustomerTable
          customers={pageRows}
          entityName={labels.singular.toLowerCase()}
          onView={fetchCustomerDetail}
          onEdit={(customer) => { setSelectedCustomer(customer); setShowEditModal(true); }}
          onDelete={(customer) => { setSelectedCustomer(customer); setShowConfirmModal(true); }}
        />
        <Pagination pagination={pagination} onPageChange={(p) => setPage(Math.max(1, p))} />
      </div>

      <RecordCustomerModal
        isOpen={showModal}
        initialType={initialType}
        onSubmit={handleCreate}
        onClose={() => setShowModal(false)}
        error={error}
        setError={setError}
      />

      <EditCustomerModal
        isOpen={showEditModal}
        customer={selectedCustomer}
        onSubmit={handleUpdate}
        onClose={() => { setShowEditModal(false); setSelectedCustomer(null); }}
        error={error}
        setError={setError}
      />

      <CustomerDetailModal
        isOpen={showDetailModal}
        customer={selectedCustomer}
        isLoading={isLoadingDetail}
        entityName={labels.singular}
        onClose={() => { setShowDetailModal(false); setSelectedCustomer(null); }}
      />

      <ConfirmModal
        isOpen={showConfirmModal}
        customer={selectedCustomer}
        onConfirm={handleDelete}
        onCancel={() => { setShowConfirmModal(false); setSelectedCustomer(null); }}
      />
    </div>
  );
};

export default Customers;