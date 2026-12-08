const TASK_TYPES = new Set([
  'firmware_review', 'routeros_upgrade', 'routerboard_upgrade', 'reboot', 'config_backup'
]);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ISO_WITH_ZONE = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?)(?:Z|[+-]\d{2}:\d{2})$/;

function invalid(error) {
  return { ok: false, error };
}

function validateMaintenancePlan(input, now = Date.now()) {
  const body = input && typeof input === 'object' ? input : {};
  const title = typeof body.title === 'string' ? body.title.trim() : '';
  if (!title || title.length > 120) return invalid('A title of 1–120 characters is required');

  if (typeof body.startsAt !== 'string' || !ISO_WITH_ZONE.test(body.startsAt) ||
      typeof body.endsAt !== 'string' || !ISO_WITH_ZONE.test(body.endsAt)) {
    return invalid('Start and end times must be ISO timestamps with an explicit timezone');
  }
  const startsAt = new Date(body.startsAt);
  const endsAt = new Date(body.endsAt);
  if (!Number.isFinite(startsAt.getTime()) || !Number.isFinite(endsAt.getTime()) ||
      startsAt.getTime() < now + 5 * 60 * 1000 || endsAt <= startsAt ||
      endsAt.getTime() - startsAt.getTime() > 24 * 60 * 60 * 1000) {
    return invalid('Choose a future window at least 5 minutes away and no longer than 24 hours');
  }

  const timezone = typeof body.timezone === 'string' && body.timezone.length <= 80
    ? body.timezone : 'UTC';
  try { new Intl.DateTimeFormat('en-US', { timeZone: timezone }); }
  catch (_) { return invalid('Invalid time zone'); }

  if (!Array.isArray(body.tasks) || body.tasks.length < 1 || body.tasks.length > 100) {
    return invalid('Select between 1 and 100 maintenance tasks');
  }
  const tasks = [];
  const seen = new Set();
  const seenDevices = new Set();
  for (const task of body.tasks) {
    if (!task || typeof task.deviceId !== 'string' || !UUID_PATTERN.test(task.deviceId) ||
        !TASK_TYPES.has(task.taskType)) {
      return invalid('Each task needs a valid router ID and supported task type');
    }
    const key = task.deviceId + ':' + task.taskType;
    if (seen.has(key)) return invalid('Duplicate task for the same router');
    if (seenDevices.has(task.deviceId)) return invalid('Only one task per router is supported in a maintenance window');
    seen.add(key);
    seenDevices.add(task.deviceId);
    tasks.push({ deviceId: task.deviceId, taskType: task.taskType });
  }
  return {
    ok: true,
    title,
    notes: typeof body.notes === 'string' ? body.notes.slice(0, 1000) : null,
    startsAt,
    endsAt,
    timezone,
    tasks,
    deviceIds: [...new Set(tasks.map((task) => task.deviceId))]
  };
}

module.exports = { validateMaintenancePlan, TASK_TYPES };
