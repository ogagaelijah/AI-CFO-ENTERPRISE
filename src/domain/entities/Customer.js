// src/domain/entities/Customer.js
// v1.2.0 — M6 gate: carry clientId + deletedAt through domain layer.
//          FIX vs v1.1.0: constructor + toJSON now include clientId + deletedAt.
//          Without this, CreateCustomerUseCase passes clientId but entity drops it,
//          repo stores client_id = NULL, unique index never applies, retries duplicate.
//          Preserves: taxId removal, DONOR type, getDisplayType, updateContact.

class Customer {
    constructor({
        id,
        businessId,
        name,
        phone = null,
        email = null,
        address = null,
        type = 'CUSTOMER', // CUSTOMER, PATIENT, CLIENT, TENANT, STUDENT, DONOR
        notes = '',
        metadata = {},
        clientId = null,
        deletedAt = null,
        createdAt = new Date(),
        updatedAt = new Date(),
    }) {
        this.id = id || null;
        this.businessId = businessId;
        this.name = name;
        this.phone = phone;
        this.email = email;
        this.address = address;
        this.type = type;
        this.notes = notes;
        this.metadata = metadata;
        this.clientId = clientId;
        this.deletedAt = deletedAt;
        this.createdAt = createdAt;
        this.updatedAt = updatedAt;
    }

    getDisplayType() {
        const types = {
            CUSTOMER: 'Customer',
            PATIENT: 'Patient',
            CLIENT: 'Client',
            TENANT: 'Tenant',
            STUDENT: 'Student',
            DONOR: 'Donor',
        };
        return types[this.type] || this.type;
    }

    updateContact(phone, email, address) {
        if (phone !== undefined) this.phone = phone;
        if (email !== undefined) this.email = email;
        if (address !== undefined) this.address = address;
        this.updatedAt = new Date();
        return this;
    }

    toJSON() {
        return {
            id: this.id,
            businessId: this.businessId,
            name: this.name,
            phone: this.phone,
            email: this.email,
            address: this.address,
            type: this.type,
            notes: this.notes,
            metadata: this.metadata,
            clientId: this.clientId,
            deletedAt: this.deletedAt,
            createdAt: this.createdAt,
            updatedAt: this.updatedAt,
        };
    }
}

module.exports = Customer;