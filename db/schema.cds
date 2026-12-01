namespace variablepay;

using { cuid } from '@sap/cds/common';

entity TimeTypes {
  key code      : String(40);
  name          : String(100) not null;
  @assert.range rule : String(20) enum { FULL; THRESHOLD; NONE; } not null;
  @assert.range: [0, 366] thresholdDays : Integer default 0 not null;
}

// A one-time job persists its targeted replication before employee calculations.
// This is not a continuously synchronized employee-time or employee-master replica.
entity CalculationJobs : cuid {
  periodStart       : Date;
  periodEnd         : Date;
  // ALL: every employee with relevant approved LOA. SELECTED: only the requested userIds.
  employeeScope     : String(10) default 'ALL';
  selectedEmployees : String(5500);
  source            : String(30);
  status            : String(30);
  createdAt         : Timestamp;
  fetchedAt         : Timestamp;
  completedAt       : Timestamp;
  message           : String(500);
  recordCount       : Integer default 0;
  employeeCount     : Integer default 0;
  processedEmployees : Integer default 0;
  successfulEmployees : Integer default 0;
  failedEmployees   : Integer default 0;
  // Latest writeback of this job's results to SuccessFactors (MDF upsert, simulated in this PoC).
  sentAt            : Timestamp;
  sentEmployees     : Integer default 0;
  sentPeriods       : Integer default 0;
  sendMessage       : String(500);
  rules             : Composition of many JobRules on rules.job = $self;
  replicatedTimes   : Composition of many ReplicatedTimes on replicatedTimes.job = $self;
  employees         : Composition of many JobEmployees on employees.job = $self;
  results           : Composition of many CalculationRuns on results.job = $self;
}

entity JobRules : cuid {
  job           : Association to CalculationJobs;
  code          : String(40);
  name          : String(100);
  rule          : String(20);
  thresholdDays : Integer;
}

entity ReplicatedTimes : cuid {
  job                  : Association to CalculationJobs;
  employeeId           : String(100);
  sourceRecordId       : String(100);
  timeTypeCode         : String(40);
  timeTypeName         : String(100);
  approvalStatus       : String(20);
  rule                 : String(20);
  thresholdDays        : Integer;
  startDate            : Date;
  endDate              : Date;
  reportedQuantityDays : Decimal(10,3);
}

entity JobEmployees : cuid {
  job          : Association to CalculationJobs;
  employeeId   : String(100);
  recordCount  : Integer;
  status       : String(20);
  message      : String(500);
  result       : Association to CalculationRuns;
}

entity CalculationRuns : cuid {
  job               : Association to CalculationJobs;
  employeeId        : String(100);
  country           : String(3);
  countrySource     : String(30);
  countryNote       : String(300);
  jobStartDate      : Date;
  jobEndDate        : Date;
  jobSeqNumber      : String(30);
  periodStart       : Date;
  periodEnd         : Date;
  fetchedAt         : Timestamp;
  calculatedAt      : Timestamp;
  ruleVersion       : String(40);
  source            : String(30);
  totalDays         : Integer;
  eligibleDays      : Integer;
  deductedDays      : Integer;
  eligiblePercent   : Decimal(7,2);
  rules             : Composition of many AppliedRules on rules.run = $self;
  inputs            : Composition of many CalculationInputs on inputs.run = $self;
  counters          : Composition of many AnnualCounters on counters.run = $self;
  slices            : Composition of many EligibilitySlices on slices.run = $self;
}

entity AppliedRules : cuid {
  run           : Association to CalculationRuns;
  code          : String(40);
  name          : String(100);
  rule          : String(20);
  thresholdDays : Integer;
}

entity CalculationInputs : cuid {
  run                  : Association to CalculationRuns;
  sourceRecordId       : String(100);
  timeTypeCode         : String(40);
  timeTypeName         : String(100);
  approvalStatus       : String(20);
  rule                 : String(20);
  thresholdDays        : Integer;
  startDate            : Date;
  endDate              : Date;
  loaDays              : Integer;
  consideredStart      : Date;
  consideredEnd        : Date;
  purpose              : String(50);
  reportedQuantityDays : Decimal(10,3);
  deductedDaysInPeriod : Integer;
}

entity AnnualCounters : cuid {
  run                    : Association to CalculationRuns;
  year                   : Integer;
  timeTypeCode           : String(40);
  thresholdDays          : Integer;
  qualifyingDays         : Integer;
  qualifyingDaysBeforePeriod : Integer;
  deductedDaysInPeriod   : Integer;
  firstDeductedDate      : Date;
}

entity EligibilitySlices : cuid {
  run        : Association to CalculationRuns;
  sequence   : Integer;
  startDate  : Date;
  endDate    : Date;
  days       : Integer;
  eligible   : Boolean;
  reason     : String(2000);
}
