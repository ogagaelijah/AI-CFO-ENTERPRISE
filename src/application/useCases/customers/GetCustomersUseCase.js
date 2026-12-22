// src/application/useCases/customers/GetCustomersUseCase.js
// v1.1.1 — M6 gate: forward since + includeDeleted for incremental pull.
//          FIX vs v1.1.0:
//           1. since implies includeDeleted (unless caller explicitly passes false).
//              Sync must receive tombstones, otherwise deleted customers never leave phone.
//           2. hasMore for sync = (customers.length === limit), NOT offset+len < total.
//              total excludes deleted + ignores since, so old formula looped / stopped early.
//          Preserves: search, type, limit, offset, total for UI list.

class GetCustomersUseCase {
    constructor({ customerRepository }) {
        this.customerRepository = customerRepository;
    }

    async execute({
        businessId,
        limit = 50,
        offset = 0,
        search = null,
        type = null,
        since = null,
        includeDeleted = undefined, // undefined = auto: true if since, false otherwise
    }) {
        if (!businessId) {
            throw new Error('Business ID is required');
        }

        // ★ FIX 1: sync (since) must include tombstones by default.
        // Route can still explicitly pass includeDeleted: false to opt out, but
        // plain ?since=... without includeDeleted must return deleted rows.
        const effectiveIncludeDeleted = includeDeleted !== undefined
            ? includeDeleted
            : !!since;

        const baseOpts = { limit, offset };
        if (since) baseOpts.since = since;
        if (effectiveIncludeDeleted) baseOpts.includeDeleted = true;

        let customers;

        if (search) {
            customers = await this.customerRepository.search(businessId, search, baseOpts);
        } else if (type) {
            customers = await this.customerRepository.findByType(businessId, type, baseOpts);
        } else {
            customers = await this.customerRepository.findByBusinessId(businessId, baseOpts);
        }

        if (!customers) {
            customers = [];
        }

        // Total: UI list only. For replica pull (since), total is meaningless
        // (count excludes deleted + ignores since), so don't use it for paging.
        const totalFilters = search ? { search } : type ? { type } : {};
        const total = await this.customerRepository.countByBusinessId(businessId, totalFilters);

        // ★ FIX 2: hasMore
        //  - Sync (since): full page => maybe more. Short page => done.
        //  - UI (no since): offset + len < total.
        const hasMore = since
            ? customers.length === limit
            : offset + customers.length < (total || 0);

        return {
            success: true,
            customers: customers.map(c => c.toJSON ? c.toJSON() : c),
            total: total || 0,
            limit,
            offset,
            hasMore,
        };
    }
}

module.exports = GetCustomersUseCase;