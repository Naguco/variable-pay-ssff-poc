sap.ui.define(["sap/ui/core/format/DateFormat", "sap/ui/core/format/NumberFormat"], function (DateFormat, NumberFormat) {
  "use strict";

  // Formatters are referenced as ".formatter.x" from views, so `this` is the (Base)Controller.
  const isoDate = DateFormat.getDateInstance({ pattern: "yyyy-MM-dd" });
  const mediumDate = DateFormat.getDateInstance({ style: "medium" });
  const dateInterval = DateFormat.getDateInstance({ format: "yMMMd", interval: true });
  const percentNumber = NumberFormat.getFloatInstance({ minFractionDigits: 2, maxFractionDigits: 2 });

  const toDate = value => value instanceof Date ? value : typeof value === "string" && value ? isoDate.parse(value.slice(0, 10)) : null;

  const statusStates = {
    COMPLETED: "Success", COMPLETED_WITH_ERRORS: "Warning", FAILED: "Error",
    QUEUED: "Information", REPLICATING: "Information", CALCULATING: "Information", PENDING: "None"
  };
  const statusIcons = {
    COMPLETED: "sap-icon://status-positive", COMPLETED_WITH_ERRORS: "sap-icon://status-critical", FAILED: "sap-icon://status-negative",
    QUEUED: "sap-icon://pending", REPLICATING: "sap-icon://synchronize", CALCULATING: "sap-icon://synchronize", PENDING: "sap-icon://pending"
  };

  const MAX_LISTED_EMPLOYEES = 3;

  // `context` is the controller (".formatter.x" bindings) or a control.
  const bundleOf = context =>
    (context.getOwnerComponent ? context.getOwnerComponent().getModel("i18n") : context.getModel("i18n")).getResourceBundle();

  const labelFor = function (prefix, value) {
    if (!value) return "";
    const key = prefix + value;
    const bundle = bundleOf(this);
    return bundle.hasText(key) ? bundle.getText(key) : value;
  };

  const selectedIds = selectedEmployees => (selectedEmployees || "").split(", ").filter(Boolean);

  return {
    date: function (value) { const date = toDate(value); return date ? mediumDate.format(date) : ""; },
    optionalDate: function (value) { const date = toDate(value); return date ? mediumDate.format(date) : "–"; },
    period: function (start, end) {
      const from = toDate(start); const to = toDate(end);
      return from && to ? dateInterval.format([from, to]) : "";
    },
    percent: function (value) { return value === null || value === undefined || value === "" ? "" : percentNumber.format(Number(value)); },
    statusText: function (status) { return labelFor.call(this, "status", status); },
    statusState: function (status) { return statusStates[status] || "None"; },
    statusIcon: function (status) { return statusIcons[status] || ""; },
    ruleText: function (rule) { return labelFor.call(this, "rule", rule); },
    sourceText: function (source) { return labelFor.call(this, "source", source); },
    countrySourceText: function (source) { return labelFor.call(this, "countrySource", source); },
    countrySourceState: function (source) { return source === "POC_FALLBACK" ? "Warning" : "None"; },
    /** Short scope label for lists: "All employees" or "Selected employees (n)". */
    scopeSummary: function (scope, selectedEmployees) {
      return scope === "SELECTED"
        ? bundleOf(this).getText("scopeSummarySelected", [selectedIds(selectedEmployees).length])
        : bundleOf(this).getText("scopeSummaryAll");
    },
    /** Scope for detail pages, listing the first selected userIds. */
    scopeText: function (scope, selectedEmployees) {
      if (scope !== "SELECTED") return bundleOf(this).getText("scopeAllDetail");
      const ids = selectedIds(selectedEmployees);
      const listed = ids.slice(0, MAX_LISTED_EMPLOYEES).join(", ");
      return ids.length > MAX_LISTED_EMPLOYEES
        ? bundleOf(this).getText("scopeSelectedMore", [listed, ids.length - MAX_LISTED_EMPLOYEES])
        : listed;
    },
    threshold: function (rule, days) { return rule === "THRESHOLD" ? String(days ?? "") : "–"; },
    progress: function (processed, total) { return total > 0 ? Math.round(100 * (processed || 0) / total) : 0; }
  };
});
