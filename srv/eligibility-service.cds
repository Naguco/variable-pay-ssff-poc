using { variablepay as db } from '../db/schema';

@path: '/eligibility'
@cds.server.body_parser.limit: '3mb'
service EligibilityService {
  entity TimeTypes as projection on db.TimeTypes;
  type TimeTypeImportRow {
    code : String(40);
    name : String(100);
    rule : String(20);
    thresholdDays : Integer;
    line : Integer;
    operation : String(10);
  }
  type TimeTypeImportPreview {
    added : Integer;
    updated : Integer;
    rows : many TimeTypeImportRow;
  }
  type TimeTypeImportResult { added : Integer; updated : Integer; }
  type TimeTypeDeletionResult { deleted : Integer; }
  action previewTimeTypeRules(csv : LargeString not null) returns TimeTypeImportPreview;
  action importTimeTypeRules(csv : LargeString not null) returns TimeTypeImportResult;
  action deleteAllTimeTypeRules() returns TimeTypeDeletionResult;
  @readonly entity CalculationJobs as projection on db.CalculationJobs;
  @readonly entity JobRules as projection on db.JobRules;
  @readonly entity ReplicatedTimes as projection on db.ReplicatedTimes;
  @readonly entity JobEmployees as projection on db.JobEmployees;
  @readonly entity CalculationRuns as projection on db.CalculationRuns;
  @readonly entity AppliedRules as projection on db.AppliedRules;
  @readonly entity CalculationInputs as projection on db.CalculationInputs;
  @readonly entity AnnualCounters as projection on db.AnnualCounters;
  @readonly entity EligibilitySlices as projection on db.EligibilitySlices;

  @readonly @cds.persistence.skip
  entity Settings {
    key ID : Integer;
    sourceMode : String(10);
    sourceLabel : String(100);
    defaultStart : Date;
    defaultEnd : Date;
  }

  type ResultTransfer {
    jobId         : UUID;
    mode          : String(20);
    target        : String(100);
    employeeCount : Integer;
    periodCount   : Integer;
    sentAt        : Timestamp;
    message       : String(500);
  }

  // Sends the saved results of one execution to SuccessFactors (custom MDF object via the
  // MDF OData API upsert). Simulated in this PoC: the payload is built but not transferred.
  action sendResultsToSuccessFactors(jobId : UUID not null) returns ResultTransfer;

  // Without employeeIds, the job calculates every employee with relevant approved LOA.
  // With employeeIds (up to 50 SuccessFactors userIds), it calculates only those employees.
  action startCalculation(
    periodStart : Date not null,
    periodEnd : Date not null,
    employeeIds : many String(100)
  ) returns CalculationJobs;
}
