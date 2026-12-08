const assert = require('assert');
const { validateMaintenancePlan } = require('../lib/router-maintenance');

const now = Date.parse('2026-12-07T12:00:00.000Z');
const routerA = '11111111-1111-4111-8111-111111111111';
const routerB = '22222222-2222-4222-8222-222222222222';
const base = {
  title: 'Core router maintenance',
  startsAt: '2026-12-07T13:00:00.000Z',
  endsAt: '2026-12-07T14:00:00.000Z',
  timezone: 'Africa/Monrovia',
  notes: 'Notify customers',
  tasks: [{ deviceId: routerA, taskType: 'firmware_review' }]
};

const valid = validateMaintenancePlan(base, now);
assert.strictEqual(valid.ok, true);
assert.strictEqual(valid.title, base.title);
assert.strictEqual(valid.timezone, 'Africa/Monrovia');
assert.deepStrictEqual(valid.deviceIds, [routerA]);
assert.strictEqual(valid.tasks[0].taskType, 'firmware_review');

assert.strictEqual(validateMaintenancePlan({ ...base, title: '   ' }, now).ok, false);
assert.match(validateMaintenancePlan({ ...base, startsAt: '2026-12-07T13:00:00' }, now).error, /explicit timezone/);
assert.match(validateMaintenancePlan({ ...base, startsAt: '2026-12-07T12:01:00Z' }, now).error, /future window/);
assert.match(validateMaintenancePlan({ ...base, endsAt: '2026-12-08T13:01:00Z' }, now).error, /24 hours/);
assert.match(validateMaintenancePlan({ ...base, timezone: 'Mars/Olympus' }, now).error, /time zone/);
assert.match(validateMaintenancePlan({ ...base, tasks: [] }, now).error, /1 and 100/);
assert.match(validateMaintenancePlan({ ...base, tasks: [{ deviceId: 'not-a-uuid', taskType: 'reboot' }] }, now).error, /valid router ID/);
assert.match(validateMaintenancePlan({ ...base, tasks: [{ deviceId: routerA, taskType: 'shell' }] }, now).error, /supported task type/);
assert.match(validateMaintenancePlan({ ...base, tasks: [
  { deviceId: routerA, taskType: 'reboot' },
  { deviceId: routerA, taskType: 'reboot' }
] }, now).error, /Duplicate task/);
assert.match(validateMaintenancePlan({ ...base, tasks: [
  { deviceId: routerA, taskType: 'config_backup' },
  { deviceId: routerA, taskType: 'reboot' }
] }, now).error, /Only one task per router/);

const multiple = validateMaintenancePlan({
  ...base,
  tasks: [
    { deviceId: routerA, taskType: 'reboot' },
    { deviceId: routerB, taskType: 'config_backup' }
  ]
}, now);
assert.strictEqual(multiple.ok, true);
assert.deepStrictEqual(multiple.deviceIds.sort(), [routerA, routerB].sort());

console.log('ALL ROUTER MAINTENANCE PLAN VALIDATION CHECKS PASSED');
