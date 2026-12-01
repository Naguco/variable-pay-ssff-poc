'use strict';

const { EmployeeScope, MAX_SELECTED_EMPLOYEES, MAX_KEY_LENGTH } = require('./constants');

const SEPARATOR = ', ';

/**
 * Validates the optional userIds of a job request. Returns them trimmed, unique and sorted;
 * an empty list means the whole population.
 */
function parseEmployeeSelection(employeeIds) {
  if (employeeIds == null) return [];
  if (!Array.isArray(employeeIds)) throw new Error('employeeIds must be a list of SuccessFactors userIds.');
  const ids = [...new Set(employeeIds.map(id => String(id ?? '').trim()).filter(Boolean))].sort();
  if (employeeIds.length && !ids.length) throw new Error('Enter at least one SuccessFactors userId.');
  if (ids.length > MAX_SELECTED_EMPLOYEES) throw new Error(`Select at most ${MAX_SELECTED_EMPLOYEES} employees per job.`);
  const invalid = ids.find(id => id.length > MAX_KEY_LENGTH || id.includes(','));
  if (invalid) throw new Error(`Invalid SuccessFactors userId: ${invalid.slice(0, MAX_KEY_LENGTH)}`);
  return ids;
}

/** Scope fields stored on the job for a selection. */
const scopeOf = employeeIds => employeeIds.length
  ? { employeeScope: EmployeeScope.SELECTED, selectedEmployees: employeeIds.join(SEPARATOR) }
  : { employeeScope: EmployeeScope.ALL, selectedEmployees: null };

/** The userIds a job is restricted to; empty for the whole population. */
const selectedEmployeeIds = job => job.employeeScope === EmployeeScope.SELECTED && job.selectedEmployees
  ? job.selectedEmployees.split(SEPARATOR)
  : [];

module.exports = { parseEmployeeSelection, scopeOf, selectedEmployeeIds };
