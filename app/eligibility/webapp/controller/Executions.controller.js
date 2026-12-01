sap.ui.define(["./BaseController", "sap/ui/model/json/JSONModel", "sap/m/MessageBox", "sap/m/MessageToast"], function (BaseController, JSONModel, MessageBox, MessageToast) {
  "use strict";
  return BaseController.extend("variablepay.eligibility.controller.Executions", {
    onInit: function () {
      this.getView().setModel(new JSONModel({ busy: false, periodStart: "", periodEnd: "", count: null }), "page");
      this.router().getRoute("executions").attachPatternMatched(this.onRefresh, this);
    },
    onRefresh: function () { this.byId("executionsTable").getBinding("items").refresh(); },
    onTableUpdated: function (event) { this.getView().getModel("page").setProperty("/count", event.getParameter("total")); },
    onReview: function (event) { this.router().navTo("executionDetail", { jobId: event.getSource().getBindingContext().getProperty("ID") }); },
    onNewExecution: async function () {
      if (this.model().hasPendingChanges("rules")) { MessageBox.warning(this.text("pendingRules")); return; }
      const page = this.getView().getModel("page");
      page.setProperty("/periodStart", this.appModel().getProperty("/defaultStart"));
      page.setProperty("/periodEnd", this.appModel().getProperty("/defaultEnd"));
      this._dialogPromise ||= this.loadFragment({ name: "variablepay.eligibility.view.fragment.NewExecution" });
      try { (await this._dialogPromise).open(); } catch (error) { this.showError(error); }
    },
    onCancelExecution: async function () { (await this._dialogPromise).close(); },
    onStartExecution: async function () {
      const page = this.getView().getModel("page");
      const periodStart = page.getProperty("/periodStart");
      const periodEnd = page.getProperty("/periodEnd");
      if (!this.byId("periodStart").isValidValue() || !this.byId("periodEnd").isValidValue() || !periodStart || !periodEnd || periodStart > periodEnd) {
        MessageBox.warning(this.text("invalidDates")); return;
      }
      if (this.model().hasPendingChanges("rules")) { MessageBox.warning(this.text("pendingRules")); return; }
      page.setProperty("/busy", true);
      const action = this.model().bindContext("/startCalculation(...)");
      try {
        action.setParameter("periodStart", periodStart).setParameter("periodEnd", periodEnd);
        await action.invoke("$direct");
        const job = await action.getBoundContext().requestObject();
        (await this._dialogPromise).close();
        this.onRefresh();
        this.router().navTo("executionDetail", { jobId: job.ID });
        MessageToast.show(this.text("success"));
      } catch (error) { this.showError(error); }
      finally { action.destroy(); page.setProperty("/busy", false); }
    },
    onExit: function () { this.router().getRoute("executions").detachPatternMatched(this.onRefresh, this); }
  });
});
