'use strict';

/** Lifecycle of a calculation job (CalculationJobs.status). */
const JobStatus = Object.freeze({
  QUEUED: 'QUEUED',
  REPLICATING: 'REPLICATING',
  CALCULATING: 'CALCULATING',
  COMPLETED: 'COMPLETED',
  COMPLETED_WITH_ERRORS: 'COMPLETED_WITH_ERRORS',
  FAILED: 'FAILED'
});

/** Statuses of a job that has not finished yet. Only one such job may exist at a time. */
const ACTIVE_JOB_STATUSES = Object.freeze([JobStatus.QUEUED, JobStatus.REPLICATING, JobStatus.CALCULATING]);

/** Processing outcome of one employee within a job (JobEmployees.status). */
const EmployeeStatus = Object.freeze({
  PENDING: 'PENDING',
  COMPLETED: 'COMPLETED',
  FAILED: 'FAILED'
});

/** How a configured time type affects variable-pay eligibility (TimeTypes.rule). */
const Rule = Object.freeze({
  /** Every leave day is non-eligible. */
  FULL: 'FULL',
  /** Leave days above the annual allowance are non-eligible. */
  THRESHOLD: 'THRESHOLD',
  /** Leave never affects eligibility and is not retrieved. */
  NONE: 'NONE'
});

const isDeductible = rule => rule === Rule.FULL || rule === Rule.THRESHOLD;

/** Which employees a job calculates (CalculationJobs.employeeScope). */
const EmployeeScope = Object.freeze({
  /** Every employee found in relevant approved LOA. */
  ALL: 'ALL',
  /** Only the requested userIds; each gets a result even without relevant LOA. */
  SELECTED: 'SELECTED'
});

const MAX_SELECTED_EMPLOYEES = 50;

/** Maximum length of a SuccessFactors userId and of a source record key. */
const MAX_KEY_LENGTH = 100;

/** Origin of the input data of a job (CalculationJobs.source). */
const Source = Object.freeze({
  DEMO: 'SYNTHETIC_DEMO',
  SUCCESSFACTORS: 'SUCCESSFACTORS'
});

/** Origin of the company country used for a result (CalculationRuns.countrySource). */
const CountrySource = Object.freeze({
  EMPJOB: 'EMPJOB',
  POC_FALLBACK: 'POC_FALLBACK'
});

/** PoC assumption: employees without an applicable EmpJob country are treated as Sweden. */
const FALLBACK_COUNTRY = 'SWE';

module.exports = {
  JobStatus,
  ACTIVE_JOB_STATUSES,
  EmployeeStatus,
  Rule,
  isDeductible,
  EmployeeScope,
  MAX_SELECTED_EMPLOYEES,
  MAX_KEY_LENGTH,
  Source,
  CountrySource,
  FALLBACK_COUNTRY
};
