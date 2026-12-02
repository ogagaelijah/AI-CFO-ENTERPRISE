
// src/jobs/subscriptionExpiryReminderJob.test.js
// v2.0.0 — Isolated tests for Lagos subscription reminder date calculations.
// Safe to run without connecting to staging or production databases.

const assert = require('node:assert/strict');

const {
    getLagosDateString,
    getLagosCalendarDaysRemaining
} = require('./subscriptionExpiryReminderJob');

function runTests() {
    console.log('Running subscription expiry reminder date tests...');

    // Lagos calendar date conversion.
    assert.equal(
        getLagosDateString(new Date('2026-12-02T00:30:00.000Z')),
        '2026-12-02'
    );

    // 23:30 UTC is 00:30 the following day in Lagos.
    assert.equal(
        getLagosDateString(new Date('2026-12-01T23:30:00.000Z')),
        '2026-12-02'
    );

    // Three Lagos calendar days remaining.
    assert.equal(
        getLagosCalendarDaysRemaining(
            new Date('2026-12-05T12:00:00.000Z'),
            new Date('2026-12-02T08:00:00.000Z')
        ),
        3
    );

    // Two Lagos calendar days remaining.
    assert.equal(
        getLagosCalendarDaysRemaining(
            new Date('2026-12-04T12:00:00.000Z'),
            new Date('2026-12-02T08:00:00.000Z')
        ),
        2
    );

    // One Lagos calendar day remaining.
    assert.equal(
        getLagosCalendarDaysRemaining(
            new Date('2026-12-03T12:00:00.000Z'),
            new Date('2026-12-02T08:00:00.000Z')
        ),
        1
    );

    // Expiring today, even if the expiry time has already passed.
    assert.equal(
        getLagosCalendarDaysRemaining(
            new Date('2026-12-02T07:00:00.000Z'),
            new Date('2026-12-02T08:00:00.000Z')
        ),
        0
    );

    // Calendar-day calculation across a month boundary.
    assert.equal(
        getLagosCalendarDaysRemaining(
            new Date('2027-01-01T12:00:00.000Z'),
            new Date('2026-12-30T08:00:00.000Z')
        ),
        2
    );

    // Invalid input.
    assert.equal(
        getLagosCalendarDaysRemaining('invalid-date'),
        null
    );

    console.log('All subscription expiry reminder date tests passed.');
}

try {
    runTests();
} catch (error) {
    console.error('Subscription expiry reminder tests failed.');
    console.error(error);
    process.exitCode = 1;
}
