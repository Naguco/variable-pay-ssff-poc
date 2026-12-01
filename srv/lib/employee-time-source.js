'use strict';

const cds = require('@sap/cds');
const { SuccessFactorsClient } = require('./successfactors-client');

const sourceConfig = () => ({ ...cds.env.variablePay });

function createSource(config) {
  if (config.sourceMode === 'demo') {
    // Reuse the live normalization/filtering contract, with explicit local fixtures.
    const fixture = require('../../test/fixtures/demo-source.json');
    const client = new SuccessFactorsClient(async () => ({ send: async () => fixture.records }), null);
    return {
      source: 'SYNTHETIC_DEMO',
      employeeTimes: (...args) => client.employeeTimes(...args),
      country: async () => ({ country: 'SWE', countrySource: 'POC_FALLBACK',
        countryNote: 'Sweden (SWE): synthetic PoC demo; not retrieved from SuccessFactors.',
        jobStartDate: null, jobEndDate: null, jobSeqNumber: null })
    };
  }
  if (config.sourceMode !== 'live') throw new Error('Source mode must be live or demo.');
  const client = new SuccessFactorsClient();
  return { source: 'SUCCESSFACTORS', employeeTimes: (...args) => client.employeeTimes(...args), country: (...args) => client.country(...args) };
}

module.exports = { createSource, sourceConfig };
