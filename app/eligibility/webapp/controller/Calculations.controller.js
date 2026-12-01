sap.ui.define(["./BaseController", "sap/ui/model/json/JSONModel", "sap/ui/model/Filter", "sap/ui/model/FilterOperator"], function (BaseController, JSONModel, Filter, FilterOperator) {
  "use strict";
  return BaseController.extend("variablepay.eligibility.controller.Calculations", {
    onInit: function () {
      this.getView().setModel(new JSONModel({ execution: "", employee: "", country: "", count: null, activeFilters: 0 }), "page");
      this.router().getRoute("calculations").attachPatternMatched(this._onMatched, this);
    },
    _onMatched: function (event) {
      const query = event.getParameter("arguments")["?query"] || {};
      const page = this.getView().getModel("page");
      page.setProperty("/execution", this.isUuid(query.execution) ? query.execution : "");
      page.setProperty("/employee", typeof query.employee === "string" ? query.employee : "");
      page.setProperty("/country", typeof query.country === "string" ? query.country : "");
      this._applyFilters();
      this.byId("executionFilter").getBinding("items").refresh();
    },
    _applyFilters: function () {
      const page = this.getView().getModel("page");
      const filters = [];
      if (page.getProperty("/execution")) filters.push(new Filter("job_ID", FilterOperator.EQ, page.getProperty("/execution")));
      if (page.getProperty("/employee").trim()) filters.push(new Filter("employeeId", FilterOperator.Contains, page.getProperty("/employee").trim()));
      if (page.getProperty("/country").trim()) filters.push(new Filter("country", FilterOperator.EQ, page.getProperty("/country").trim().toUpperCase()));
      page.setProperty("/activeFilters", filters.length);
      this.byId("resultsTable").getBinding("items").filter(filters);
      this.byId("resultsTable").getBinding("items").refresh();
    },
    onSearch: function () {
      const page = this.getView().getModel("page");
      const query = {};
      for (const key of ["execution", "employee", "country"]) if (page.getProperty(`/${key}`).trim()) query[key] = page.getProperty(`/${key}`).trim();
      this.router().navTo("calculations", { "?query": query });
      this._applyFilters();
    },
    onReset: function () {
      const page = this.getView().getModel("page");
      page.setData({ execution: "", employee: "", country: "" }, true);
      this.router().navTo("calculations"); this._applyFilters();
    },
    onRefresh: function () { this._applyFilters(); },
    onTableUpdated: function (event) { this.getView().getModel("page").setProperty("/count", event.getParameter("total")); },
    onReview: function (event) { this.router().navTo("calculationDetail", { resultId: event.getSource().getBindingContext().getProperty("ID") }); },
    onExit: function () { this.router().getRoute("calculations").detachPatternMatched(this._onMatched, this); }
  });
});
