using { variablepay as db } from '../db/schema';

@path: '/eligibility'
service EligibilityService {
  entity TimeTypes as projection on db.TimeTypes;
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

  action startCalculation(
    periodStart : Date not null,
    periodEnd : Date not null
  ) returns CalculationJobs;
}
