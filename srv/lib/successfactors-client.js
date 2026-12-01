'use strict';

const cds = require('@sap/cds');
const { Rule, isDeductible, CountrySource, FALLBACK_COUNTRY, MAX_KEY_LENGTH } = require('./constants');
const { toDate, parseReportingPeriod } = require('./dates');
const { literal, dateTimeLiteral, parseDate } = require('./odata-v2');
const { sanitizeUrl, remoteErrorDetails } = require('./diagnostics');

const MAX_PAGES = 1000;
const MAX_RECORDS = 10_000;
const COUNTRY_CODE = /^[A-Z]{3}$/;

const EMPLOYEE_TIME_FIELDS = [
  'externalCode', 'userId', 'timeType', 'startDate', 'endDate', 'approvalStatus', 'quantityInDays', 'undeterminedEndDate'
];
const EMP_JOB_FIELDS = ['userId', 'startDate', 'endDate', 'seqNumber', 'effectiveLatestChange', 'countryOfCompany'];

const NO_EMPJOB_COUNTRY_NOTE = 'Sweden (SWE): PoC fallback; no applicable EmpJob country was found.';

const SILENT_LOGGER = Object.freeze({ info() {}, warn() {} });

/**
 * Reads SuccessFactors OData V2 collections through CAP required remote services.
 *
 * CAP owns destination resolution, authentication and request timeouts. The destination URL
 * plus the configured `credentials.path` must resolve to the OData service root. Requests use
 * relative entity paths so server-side paging and `asOfDate` semantics are preserved.
 */
class SuccessFactorsClient {
  /**
   * @param {(serviceName: string) => Promise<object>} connect resolves a CAP remote service
   * @param {{ info: Function, warn: Function }} logger
   */
  constructor(connect = name => cds.connect.to(name), logger = cds.log('successfactors')) {
    this.connect = connect;
    this.logger = logger;
  }

  /**
   * Approved LOA records for the deductible time types, normalized for the calculator: of all
   * employees, or only of `employeeIds` when given. Threshold types are retrieved from
   * January 1 so earlier leave in the year counts.
   */
  async employeeTimes({ periodStart, periodEnd, timeTypes, employeeIds = [] }, context = {}) {
    const window = retrievalWindow(periodStart, periodEnd);
    const deductible = timeTypes.filter(type => isDeductible(type.rule));
    if (!deductible.length) return [];

    const records = await this.readCollection('SFEmployeeTime', 'EmployeeTime', {
      $format: 'json',
      $select: EMPLOYEE_TIME_FIELDS.join(','),
      $filter: employeeTimeFilter(deductible, window, employeeIds),
      $orderby: 'userId,startDate,externalCode'
    }, { ...context, periodStart, periodEnd, selectedEmployees: employeeIds.length || 'all' });

    const typesByCode = new Map(timeTypes.map(type => [type.code, type]));
    const selection = employeeIds.length ? new Set(employeeIds) : null;
    return records.flatMap(record =>
      normalizeEmployeeTime(record, typesByCode.get(record.timeType), window, selection) ?? []);
  }

  /** Company country from the EmpJob record effective on `asOfDate`, or the labelled PoC fallback. */
  async country(employeeId, asOfDate, context = {}) {
    const records = await this.readCollection('SFEmpJob', 'EmpJob', {
      $format: 'json',
      asOfDate,
      $filter: `userId eq ${literal(employeeId)}`,
      $select: EMP_JOB_FIELDS.join(','),
      $orderby: 'startDate desc,seqNumber desc'
    }, { ...context, employeeId, asOfDate });

    const applicable = applicableJobs(records, employeeId, asOfDate);
    const job = applicable[0];
    const country = normalizeCountry(job?.countryOfCompany);
    const evidence = {
      ...(country ? empJobCountry(country) : fallbackCountry(NO_EMPJOB_COUNTRY_NOTE)),
      jobStartDate: job?.start ?? null,
      jobEndDate: job?.end ?? null,
      jobSeqNumber: job?.seqNumber ?? null
    };
    this.logger.info('Employee country resolved', {
      ...context, employeeId, asOfDate,
      returnedJobRecords: records.length,
      applicableJobRecords: applicable.length,
      country: evidence.country,
      countrySource: evidence.countrySource
    });
    return evidence;
  }

  /** Reads every page of an entity set. Fails instead of returning partial data. */
  async readCollection(serviceName, entity, query, context = {}) {
    const credentials = cds.env.requires[serviceName]?.credentials ?? {};
    const logContext = { ...context, service: serviceName, destination: destinationName(credentials), entity };
    const service = await this.connectService(serviceName, logContext);
    const resource = `/${entity}`;
    const records = [];
    const requestedPaths = new Set();
    let path = `${resource}?${new URLSearchParams(query)}`;

    for (let page = 1; page <= MAX_PAGES; page++) {
      if (requestedPaths.has(path)) throw new Error('SuccessFactors repeated a pagination token.');
      requestedPaths.add(path);

      const { rows, next, durationMs } = await this.fetchPage(service, path, credentials, { ...logContext, page });
      records.push(...rows);
      this.logger.info('Remote page received', {
        ...logContext, page, durationMs, pageRecords: rows.length, totalRecords: records.length, hasNextPage: Boolean(next)
      });
      if (records.length > MAX_RECORDS) throw new Error('More than 10,000 records returned. Narrow the calculation period.');
      if (!next) return records;
      path = continuationPath(resource, next);
    }
    throw new Error('SuccessFactors exceeded the pagination limit.');
  }

  async connectService(serviceName, logContext) {
    try {
      return await this.connect(serviceName);
    } catch (error) {
      this.logger.warn('Remote service connection failed', { ...logContext, ...remoteErrorDetails(error) });
      throw error;
    }
  }

  async fetchPage(service, path, credentials, logContext) {
    const request = {
      ...logContext,
      method: 'GET',
      requestPath: sanitizeUrl(`${service.path || credentials.path || ''}${path}`),
      requestTimeoutMs: service.requestTimeout ?? credentials.requestTimeout
    };
    this.logger.info('Remote request started', request);
    const started = Date.now();
    let result;
    try {
      result = await service.send({ method: 'GET', path, headers: { Accept: 'application/json' } });
    } catch (error) {
      this.logger.warn('Remote request failed', {
        ...request, durationMs: Date.now() - started, ...remoteErrorDetails(error)
      });
      throw error;
    }
    // CAP unwraps d.results and exposes the V2 __next link as a non-enumerable $next.
    if (!Array.isArray(result)) throw new Error('SuccessFactors returned an unexpected OData V2 collection.');
    return { rows: result, next: result.$next, durationMs: Date.now() - started };
  }
}

const destinationName = credentials =>
  typeof credentials.destination === 'string' ? credentials.destination : '[configured destination object]';

/**
 * Never follows an absolute continuation URL (or its host). The next request reuses the
 * configured service and entity and keeps only the opaque query of the continuation link.
 */
function continuationPath(resource, next) {
  const url = new URL(next, `https://relative.invalid${resource}`);
  if (!url.pathname.replace(/\/$/, '').endsWith(resource) || !url.search) {
    throw new Error('SuccessFactors returned an invalid continuation resource.');
  }
  return `${resource}${url.search}`;
}

function retrievalWindow(periodStart, periodEnd) {
  const { allowanceStart } = parseReportingPeriod(periodStart, periodEnd);
  return { periodStart, periodEnd, allowanceStart: toDate(allowanceStart) };
}

/** Earliest end date a record of this type may have to still matter for the calculation. */
const lowerBound = (type, window) => type.rule === Rule.THRESHOLD ? window.allowanceStart : window.periodStart;

function employeeTimeFilter(types, window, employeeIds) {
  const byType = types.map(type =>
    `(timeType eq ${literal(type.code)} and endDate ge ${dateTimeLiteral(lowerBound(type, window))})`);
  const conditions = [
    "approvalStatus eq 'APPROVED'",
    ...employeeIds.length ? [`(${employeeIds.map(id => `userId eq ${literal(id)}`).join(' or ')})`] : [],
    `startDate le ${dateTimeLiteral(window.periodEnd)}`,
    `(${byType.join(' or ')})`
  ];
  return conditions.join(' and ');
}

/**
 * Validates one EmployeeTime record and maps it to the replication format. Returns null for
 * records outside the retrieval criteria: they are rechecked here instead of trusting the
 * remote query behaviour.
 */
function normalizeEmployeeTime(record, type, window, selection) {
  if (record.approvalStatus !== 'APPROVED' || !type || type.rule === Rule.NONE) return null;
  if (typeof record.userId !== 'string' || !record.userId.trim() || record.userId.length > MAX_KEY_LENGTH) {
    throw new Error('SuccessFactors returned an invalid userId.');
  }
  if (selection && !selection.has(record.userId)) return null;
  if (!record.externalCode || record.externalCode.length > MAX_KEY_LENGTH) {
    throw new Error('SuccessFactors returned an invalid source record key.');
  }
  if (record.undeterminedEndDate) throw new Error('Open-ended LOA records are not supported in this PoC.');

  const startDate = parseDate(record.startDate);
  const endDate = parseDate(record.endDate);
  if (startDate > endDate) throw new Error('SuccessFactors returned invalid LOA dates.');
  if (startDate > window.periodEnd || endDate < lowerBound(type, window)) return null;

  return {
    employeeId: record.userId,
    sourceRecordId: record.externalCode,
    timeTypeCode: type.code,
    timeTypeName: type.name,
    rule: type.rule,
    thresholdDays: type.thresholdDays,
    approvalStatus: record.approvalStatus,
    startDate,
    endDate,
    reportedQuantityDays: parseQuantity(record.quantityInDays)
  };
}

function parseQuantity(value) {
  if (value == null) return null;
  const quantity = Number(value);
  if (!Number.isFinite(quantity) || quantity < 0) throw new Error('Invalid absence quantity from SuccessFactors.');
  return quantity;
}

/** EmpJob records of the employee effective on `asOfDate`, latest start and sequence first. */
function applicableJobs(records, employeeId, asOfDate) {
  return records
    .filter(record => record.userId === employeeId)
    .map(record => ({ ...record, start: parseDate(record.startDate), end: parseDate(record.endDate) }))
    .filter(job => job.start <= asOfDate && job.end >= asOfDate && job.effectiveLatestChange !== false)
    .sort((a, b) => b.start.localeCompare(a.start) || compareSequence(b.seqNumber, a.seqNumber));
}

/** seqNumber is a numeric string that may exceed Number precision. */
const compareSequence = (a, b) => {
  const left = BigInt(a);
  const right = BigInt(b);
  return left > right ? 1 : left < right ? -1 : 0;
};

function normalizeCountry(value) {
  const country = value?.trim().toUpperCase();
  if (country && !COUNTRY_CODE.test(country)) throw new Error('EmpJob returned an invalid country code.');
  return country || null;
}

const empJobCountry = country => ({
  country,
  countrySource: CountrySource.EMPJOB,
  countryNote: 'Company country effective at calculation start.'
});

const fallbackCountry = note => ({
  country: FALLBACK_COUNTRY,
  countrySource: CountrySource.POC_FALLBACK,
  countryNote: note
});

module.exports = { SuccessFactorsClient, SILENT_LOGGER, fallbackCountry };
