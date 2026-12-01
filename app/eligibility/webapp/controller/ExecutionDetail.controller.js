sap.ui.define(["./BaseController", "sap/ui/model/json/JSONModel", "sap/ui/model/Filter", "sap/ui/model/FilterOperator", "sap/m/MessageBox"],
  function (BaseController, JSONModel, Filter, FilterOperator, MessageBox) {
  "use strict";
  return BaseController.extend("variablepay.eligibility.controller.ExecutionDetail", {
    onInit: function () {
      const page = new JSONModel({ loading: true, running: false, sending: false, loaded: false, error: "", job: {} });
      page.setSizeLimit(10000);
      this.getView().setModel(page, "page");
      this.router().getRoute("executionDetail").attachPatternMatched(this._onMatched, this);
      this.router().attachRouteMatched(this._onAnyRoute, this);
    },
    _onAnyRoute: function (event) {
      if (event.getParameter("name") !== "executionDetail") { this._active = false; this._sequence = (this._sequence || 0) + 1; clearTimeout(this._timer); }
    },
    _onMatched: function (event) {
      clearTimeout(this._timer);
      this._active = true;
      this._id = event.getParameter("arguments").jobId;
      const page = this.getView().getModel("page");
      page.setProperty("/job", {}); page.setProperty("/loaded", false); page.setProperty("/error", "");
      if (!this.isUuid(this._id)) { page.setProperty("/error", this.text("invalidExecution")); page.setProperty("/loading", false); return; }
      for (const table of ["employeesTable", "replicationTable"]) this.byId(table).getBinding("items").filter(new Filter("job_ID", FilterOperator.EQ, this._id));
      page.setProperty("/loading", true);
      this._refresh(this._id);
    },
    _refresh: async function (id) {
      if (!this._active || this._id !== id) return;
      clearTimeout(this._timer);
      const sequence = this._sequence = (this._sequence || 0) + 1;
      const page = this.getView().getModel("page");
      try {
        const job = await this.read(`/CalculationJobs(${id})`, { $expand: "rules($orderby=code)" });
        if (!this._active || this._id !== id || this._sequence !== sequence) return;
        const previous = page.getProperty("/job");
        const running = ["QUEUED", "REPLICATING", "CALCULATING"].includes(job.status);
        page.setProperty("/job", job); page.setProperty("/running", running);
        page.setProperty("/loaded", true); page.setProperty("/error", "");
        if (previous.status !== job.status || previous.processedEmployees !== job.processedEmployees) {
          for (const table of ["employeesTable", "replicationTable"]) this.byId(table).getBinding("items").refresh();
        }
        if (running) this._timer = setTimeout(() => this._refresh(id), 1500);
      } catch (error) {
        if (this._active && this._id === id && this._sequence === sequence) page.setProperty("/error", error.message || this.text("failed"));
      } finally { if (this._active && this._id === id && this._sequence === sequence) page.setProperty("/loading", false); }
    },
    onRefresh: function () { clearTimeout(this._timer); if (this.isUuid(this._id)) this._refresh(this._id); },
    onBack: function () { this.router().navTo("executions"); },
    onViewCalculations: function () { this.router().navTo("calculations", { "?query": { execution: this._id } }); },
    onSendResults: function () {
      const job = this.getView().getModel("page").getProperty("/job");
      const paragraphs = [this.text("sendConfirm", [job.successfulEmployees])];
      if (job.failedEmployees > 0) paragraphs.push(this.text("sendConfirmFailed", [job.failedEmployees]));
      if (job.sentAt) paragraphs.push(this.text("sendConfirmResend"));
      const send = this.text("send");
      MessageBox.confirm(paragraphs.join("\n\n"), {
        title: this.text("sendResults"), actions: [send, MessageBox.Action.CANCEL], emphasizedAction: send, contentWidth: "28rem",
        onClose: action => { if (action === send) this._sendResults(job.ID); }
      });
    },
    _sendResults: async function (id) {
      const page = this.getView().getModel("page");
      page.setProperty("/sending", true);
      const action = this.model().bindContext("/sendResultsToSuccessFactors(...)");
      try {
        action.setParameter("jobId", id);
        await action.invoke("$direct");
        const transfer = await action.getBoundContext().requestObject();
        if (this._id === id) await this._refresh(id);
        MessageBox.success(this.text("sendSuccess", [transfer.employeeCount, transfer.periodCount]) + "\n\n" + this.text("sendSimulatedNote"),
          { title: this.text("sendSuccessTitle"), contentWidth: "28rem" });
      } catch (error) { this.showError(error); }
      finally { action.destroy(); page.setProperty("/sending", false); }
    },
    onExit: function () {
      this._active = false; clearTimeout(this._timer);
      this.router().getRoute("executionDetail").detachPatternMatched(this._onMatched, this);
      this.router().detachRouteMatched(this._onAnyRoute, this);
    }
  });
});
