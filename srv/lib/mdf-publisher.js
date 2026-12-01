'use strict';

const cds = require('@sap/cds');
const { literal, formatDate } = require('./odata-v2');

const LOG = cds.log('successfactors');

/**
 * Writes saved eligibility results back to SuccessFactors through the MDF OData API.
 *
 * Target design: a custom MDF generic object with one record per employee and reporting
 * period, and a composite child holding the eligibility periods, written with the OData V2
 * `upsert` operation. Object and field names are a proposal for the SuccessFactors
 * administrator; see README "Sending results to SuccessFactors".
 *
 * In this PoC the payload is built exactly as it would be sent, but the remote call is
 * SIMULATED: nothing leaves the application.
 */

const DEFAULTS = Object.freeze({
  entity: 'cust_VariablePayEligibility',
  periodsEntity: 'cust_VariablePayEligibilityPeriod',
  periodsNavigation: 'cust_periods',
  simulatedDelayMs: 1500
});
const MAX_REASON_LENGTH = 255;

const mdfConfig = () => ({ ...DEFAULTS, ...cds.env.variablePay?.mdf });

/** Stable key: re-sending the same employee and reporting period overwrites instead of duplicating. */
const externalCode = ({ employeeId, periodStart, periodEnd }) =>
  `${employeeId}_${String(periodStart).slice(0, 10)}_${String(periodEnd).slice(0, 10)}`;

/**
 * Builds the upsert payload: one parent record per calculation run, with its eligibility
 * slices as composite children.
 * @param {object[]} runs CalculationRuns rows
 * @param {object[]} slices EligibilitySlices rows of those runs
 */
function buildUpsertPayload(runs, slices, options = mdfConfig()) {
  const slicesByRun = Map.groupBy(slices, slice => slice.run_ID);
  return runs.map(run => toEligibilityRecord(run, slicesByRun.get(run.ID) ?? [], options));
}

function toEligibilityRecord(run, slices, options) {
  const code = externalCode(run);
  return {
    __metadata: { uri: `${options.entity}(${literal(code)})`, type: `SFOData.${options.entity}` },
    externalCode: code,
    cust_userId: run.employeeId,
    cust_periodStart: formatDate(run.periodStart),
    cust_periodEnd: formatDate(run.periodEnd),
    cust_eligibleDays: run.eligibleDays,
    cust_nonEligibleDays: run.deductedDays,
    cust_totalDays: run.totalDays,
    cust_eligibleShare: run.eligiblePercent == null ? null : String(run.eligiblePercent),
    cust_countryOfCompany: run.country,
    cust_calculationJobId: run.job_ID,
    cust_calculationRunId: run.ID,
    cust_ruleVersion: run.ruleVersion,
    [options.periodsNavigation]: slices
      .toSorted((a, b) => a.sequence - b.sequence)
      .map(slice => toPeriodRecord(slice, code, options))
  };
}

/** Composite children are keyed by their own externalCode plus the inherited parent key. */
function toPeriodRecord(slice, parentCode, options) {
  const parentKey = `${options.entity}_externalCode`;
  const code = String(slice.sequence);
  return {
    __metadata: {
      uri: `${options.periodsEntity}(${parentKey}=${literal(parentCode)},externalCode=${literal(code)})`,
      type: `SFOData.${options.periodsEntity}`
    },
    [parentKey]: parentCode,
    externalCode: code,
    cust_startDate: formatDate(slice.startDate),
    cust_endDate: formatDate(slice.endDate),
    cust_days: slice.days,
    cust_eligible: Boolean(slice.eligible),
    cust_reason: slice.reason ? String(slice.reason).slice(0, MAX_REASON_LENGTH) : null
  };
}

/**
 * Sends the payload to SuccessFactors. SIMULATED in this PoC.
 *
 * Live implementation (not enabled): declare a required remote service for the MDF OData API
 * on the shared destination, post the records to the upsert operation and evaluate the
 * per-record status in the response before reporting success:
 *   const mdf = await cds.connect.to('SFMdf');
 *   const response = await mdf.send({ method: 'POST', path: '/upsert?$format=json', data: records });
 */
async function sendToSuccessFactors(records, context = {}) {
  const options = mdfConfig();
  const periodCount = records.reduce((sum, record) => sum + record[options.periodsNavigation].length, 0);
  LOG.info('MDF upsert prepared (simulated, not sent)', {
    jobId: context.jobId,
    entity: options.entity,
    records: records.length,
    periods: periodCount,
    delayMs: options.simulatedDelayMs
  });
  if (options.simulatedDelayMs > 0) await new Promise(resolve => setTimeout(resolve, options.simulatedDelayMs));
  return {
    mode: 'SIMULATED',
    target: options.entity,
    employeeCount: records.length,
    periodCount,
    message: `Sent ${records.length} employee results (${periodCount} eligibility periods) to ${options.entity}. `
      + 'Simulated in this PoC: the MDF upsert payload was prepared, but no data was transferred.'
  };
}

module.exports = { buildUpsertPayload, sendToSuccessFactors };
