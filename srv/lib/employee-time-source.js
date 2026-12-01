'use strict';

const cds = require('@sap/cds');
const { Source } = require('./constants');
const { SuccessFactorsClient, SILENT_LOGGER, fallbackCountry } = require('./successfactors-client');

const SourceMode = Object.freeze({ LIVE: 'live', DEMO: 'demo' });
const DEMO_COUNTRY_NOTE = 'Sweden (SWE): synthetic PoC demo; not retrieved from SuccessFactors.';

/**
 * Creates the input source of a job: live SuccessFactors through destinations, or the
 * synthetic demo. Both expose `employeeTimes(periodStart, periodEnd, timeTypes, context)` and
 * `country(employeeId, asOfDate, context)`.
 */
function createSource({ sourceMode } = cds.env.variablePay) {
  if (sourceMode === SourceMode.DEMO) return demoSource();
  if (sourceMode === SourceMode.LIVE) return liveSource();
  throw new Error('Source mode must be live or demo.');
}

const isDemoMode = () => cds.env.variablePay.sourceMode === SourceMode.DEMO;

function liveSource() {
  const client = new SuccessFactorsClient();
  return {
    source: Source.SUCCESSFACTORS,
    employeeTimes: (...args) => client.employeeTimes(...args),
    country: (...args) => client.country(...args)
  };
}

/**
 * Serves local fixtures through the real client, so retrieval filtering and normalization are
 * identical to live mode. Every employee gets the labelled Sweden fallback country.
 */
function demoSource() {
  const { records } = require('../demo/employee-time.json');
  const client = new SuccessFactorsClient(async () => ({ send: async () => records }), SILENT_LOGGER);
  return {
    source: Source.DEMO,
    employeeTimes: (...args) => client.employeeTimes(...args),
    country: async () => ({
      ...fallbackCountry(DEMO_COUNTRY_NOTE),
      jobStartDate: null,
      jobEndDate: null,
      jobSeqNumber: null
    })
  };
}

module.exports = { createSource, isDemoMode };
