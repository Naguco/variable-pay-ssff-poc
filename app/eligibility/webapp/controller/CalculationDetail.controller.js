sap.ui.define(["./BaseController", "sap/ui/model/json/JSONModel"], function (BaseController, JSONModel) {
  "use strict";
  return BaseController.extend("variablepay.eligibility.controller.CalculationDetail", {
    onInit: function () {
      const page = new JSONModel({ loading: true, loaded: false, error: "", result: {} });
      page.setSizeLimit(10000);
      this.getView().setModel(page, "page");
      this.router().getRoute("calculationDetail").attachPatternMatched(this._onMatched, this);
    },
    _onMatched: async function (event) {
      const id = this._id = event.getParameter("arguments").resultId;
      const page = this.getView().getModel("page");
      page.setData({ loading: true, loaded: false, error: "", result: {} });
      if (!this.isUuid(id)) { page.setProperty("/error", this.text("invalidCalculation")); page.setProperty("/loading", false); return; }
      this.byId("detailTabs").setSelectedKey("periods");
      try {
        const result = await this.read(`/CalculationRuns(${id})`, {
          $expand: "inputs($orderby=startDate,sourceRecordId),slices($orderby=sequence),counters($orderby=year,timeTypeCode),rules($orderby=code)"
        });
        if (this._id !== id) return;
        page.setProperty("/result", result); page.setProperty("/loaded", true);
      } catch (error) { if (this._id === id) page.setProperty("/error", error.message || this.text("failed")); }
      finally { if (this._id === id) page.setProperty("/loading", false); }
    },
    onBack: function () {
      const id = this.getView().getModel("page").getProperty("/result/job_ID");
      this.router().navTo("calculations", this.isUuid(id) ? { "?query": { execution: id } } : {});
    },
    onViewExecution: function () { this.router().navTo("executionDetail", { jobId: this.getView().getModel("page").getProperty("/result/job_ID") }); },
    onExit: function () { this._id = null; this.router().getRoute("calculationDetail").detachPatternMatched(this._onMatched, this); }
  });
});
