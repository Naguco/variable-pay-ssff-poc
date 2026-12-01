'use strict';

const cds = require('@sap/cds');
const { validatePeriod, toDate, toDay } = require('./calculator');
const { sanitizeUrl, remoteErrorDetails } = require('./diagnostics');
const LOG = cds.log('successfactors');

const literal = value => `'${String(value).replaceAll("'", "''")}'`;

function odataDate(value) {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    toDay(value);
    return value;
  }
  const match = typeof value === 'string' && /^\/Date\((-?\d+)(?:[+-]\d{4})?\)\/$/.exec(value);
  if (!match) throw new Error('SuccessFactors returned an invalid or missing date.');
  const date = new Date(Number(match[1]));
  if (!Number.isFinite(date.getTime())) throw new Error('SuccessFactors returned an invalid date.');
  return date.toISOString().slice(0, 10);
}

/** CAP owns destination resolution, authentication and request timeouts.
 * Destination URL + credentials.path must resolve to the OData service root.
 * We use relative
 * OData paths so server-side paging and SuccessFactors asOfDate are retained.
 */
class SuccessFactorsClient {
  constructor(connect = name => cds.connect.to(name), logger = LOG) {
    this.connect = connect;
    this.logger = logger;
  }

  async readCollection(serviceName, entity, params, context = {}) {
    const configured = cds.env.requires[serviceName]?.credentials || {};
    const details = { ...context, service: serviceName,
      destination: typeof configured.destination === 'string' ? configured.destination : '[configured destination object]', entity };
    let service;
    try { service = await this.connect(serviceName); }
    catch (error) {
      this.logger?.warn('Remote service connection failed', { ...details, ...remoteErrorDetails(error) });
      throw error;
    }
    const resource = `/${entity}`;
    let path = `${resource}?${new URLSearchParams(params)}`;
    const records = [];
    const seen = new Set();
    for (let page = 0; page < 1000; page++) {
      if (seen.has(path)) throw new Error('SuccessFactors repeated a pagination token.');
      seen.add(path);
      const request = { ...details, method: 'GET', page: page + 1,
        requestPath: sanitizeUrl(`${service.path || configured.path || ''}${path}`),
        requestTimeoutMs: service.requestTimeout ?? configured.requestTimeout };
      this.logger?.info('Remote request started', request);
      const started = Date.now();
      let result;
      try { result = await service.send({ method: 'GET', path, headers: { Accept: 'application/json' } }); }
      catch (error) {
        this.logger?.warn('Remote request failed', { ...request, durationMs: Date.now() - started, ...remoteErrorDetails(error) });
        throw error;
      }
      // CAP unwraps d.results and preserves V2 __next as a non-enumerable $next.
      if (!Array.isArray(result)) throw new Error('SuccessFactors returned an unexpected OData V2 collection.');
      records.push(...result);
      this.logger?.info('Remote page received', { ...details, page: page + 1, durationMs: Date.now() - started,
        pageRecords: result.length, totalRecords: records.length, hasNextPage: Boolean(result.$next) });
      if (records.length > 10000) throw new Error('More than 10,000 records returned. Narrow the calculation period.');
      if (!result.$next) return records;
      // Never send an absolute continuation URL (or its host) to CAP. Reuse
      // the configured remote service and entity, retaining the opaque query.
      const next = new URL(result.$next, `https://relative.invalid${resource}`);
      if (!next.pathname.replace(/\/$/, '').endsWith(resource) || !next.search) {
        throw new Error('SuccessFactors returned an invalid continuation resource.');
      }
      path = `${resource}${next.search}`;
    }
    throw new Error('SuccessFactors exceeded the pagination limit.');
  }

  async employeeTimes(periodStart, periodEnd, types, context = {}) {
    const { lookback } = validatePeriod(periodStart, periodEnd);
    const conditions = types.filter(type => ['FULL', 'THRESHOLD'].includes(type.rule)).map(type => {
      const lowerBound = type.rule === 'THRESHOLD' ? toDate(lookback) : periodStart;
      return `(timeType eq ${literal(type.code)} and endDate ge datetime'${lowerBound}T00:00:00')`;
    });
    if (!conditions.length) return [];
    const records = await this.readCollection('SFEmployeeTime', 'EmployeeTime', {
      '$format': 'json',
      '$select': 'externalCode,userId,timeType,startDate,endDate,approvalStatus,quantityInDays,undeterminedEndDate',
      '$filter': `approvalStatus eq 'APPROVED' and startDate le datetime'${periodEnd}T00:00:00' and (${conditions.join(' or ')})`,
      '$orderby': 'userId,startDate,externalCode'
    }, { ...context, periodStart, periodEnd });
    const byCode = new Map(types.map(type => [type.code, type]));
    return records.flatMap(record => {
      // Recheck critical filters rather than trusting a sandbox's query behavior.
      const type = byCode.get(record.timeType);
      if (record.approvalStatus !== 'APPROVED' || !type || type.rule === 'NONE') return [];
      if (typeof record.userId !== 'string' || !record.userId.trim() || record.userId.length > 100) throw new Error('SuccessFactors returned an invalid userId.');
      if (!record.externalCode || record.externalCode.length > 100) throw new Error('SuccessFactors returned an invalid source record key.');
      if (record.undeterminedEndDate) throw new Error('Open-ended LOA records are not supported in this PoC.');
      const startDate = odataDate(record.startDate);
      const endDate = odataDate(record.endDate);
      if (startDate > endDate) throw new Error('SuccessFactors returned invalid LOA dates.');
      const lowerBound = type.rule === 'THRESHOLD' ? toDate(lookback) : periodStart;
      if (startDate > periodEnd || endDate < lowerBound) return [];
      const quantity = record.quantityInDays == null ? null : Number(record.quantityInDays);
      if (quantity !== null && (!Number.isFinite(quantity) || quantity < 0)) throw new Error('Invalid absence quantity from SuccessFactors.');
      return [{
        employeeId: record.userId, sourceRecordId: record.externalCode, timeTypeCode: type.code, timeTypeName: type.name,
        rule: type.rule, thresholdDays: type.thresholdDays, approvalStatus: record.approvalStatus,
        startDate, endDate, reportedQuantityDays: quantity
      }];
    });
  }

  async country(employeeId, asOfDate, context = {}) {
    const records = await this.readCollection('SFEmpJob', 'EmpJob', {
      '$format': 'json', asOfDate,
      '$filter': `userId eq ${literal(employeeId)}`,
      '$select': 'userId,startDate,endDate,seqNumber,effectiveLatestChange,countryOfCompany',
      '$orderby': 'startDate desc,seqNumber desc'
    }, { ...context, employeeId, asOfDate });
    const applicable = records.filter(record => record.userId === employeeId).map(record => ({
      ...record, start: odataDate(record.startDate), end: odataDate(record.endDate)
    })).filter(record => record.start <= asOfDate && record.end >= asOfDate && record.effectiveLatestChange !== false)
      .sort((a, b) => b.start.localeCompare(a.start) || (BigInt(b.seqNumber) > BigInt(a.seqNumber) ? 1 : BigInt(b.seqNumber) < BigInt(a.seqNumber) ? -1 : 0));
    const job = applicable[0];
    const country = job?.countryOfCompany?.trim().toUpperCase();
    if (country && !/^[A-Z]{3}$/.test(country)) throw new Error('EmpJob returned an invalid country code.');
    this.logger?.info('Employee country resolved', { ...context, employeeId, asOfDate, returnedJobRecords: records.length,
      applicableJobRecords: applicable.length, country: country || 'SWE', countrySource: country ? 'EMPJOB' : 'POC_FALLBACK' });
    return {
      country: country || 'SWE', countrySource: country ? 'EMPJOB' : 'POC_FALLBACK',
      countryNote: country ? 'Company country effective at calculation start.' : 'Sweden (SWE): PoC fallback; no applicable EmpJob country was found.',
      jobStartDate: job?.start ?? null, jobEndDate: job?.end ?? null, jobSeqNumber: job?.seqNumber ?? null
    };
  }
}

module.exports = { SuccessFactorsClient, odataDate, literal };
