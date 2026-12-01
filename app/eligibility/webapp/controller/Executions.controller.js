sap.ui.define([
  "./BaseController", "sap/ui/model/json/JSONModel", "sap/m/MessageBox", "sap/m/MessageToast", "sap/m/Token"
], function (BaseController, JSONModel, MessageBox, MessageToast, Token) {
  "use strict";

  const Scope = { ALL: "ALL", SELECTED: "SELECTED" };
  const SEPARATORS = /[\s,;]+/;

  return BaseController.extend("variablepay.eligibility.controller.Executions", {
    onInit: function () {
      this.getView().setModel(new JSONModel({ busy: false, periodStart: "", periodEnd: "", scope: Scope.ALL, count: null }), "page");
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
      page.setProperty("/scope", Scope.ALL);
      try {
        const dialog = await this._newExecutionDialog();
        const employeeInput = this.byId("employeeIds");
        employeeInput.removeAllTokens();
        employeeInput.setValue("");
        dialog.open();
      } catch (error) { this.showError(error); }
    },
    onCancelExecution: async function () { (await this._newExecutionDialog()).close(); },

    onStartExecution: async function () {
      const page = this.getView().getModel("page");
      const periodStart = page.getProperty("/periodStart");
      const periodEnd = page.getProperty("/periodEnd");
      if (!this.byId("periodStart").isValidValue() || !this.byId("periodEnd").isValidValue() || !periodStart || !periodEnd || periodStart > periodEnd) {
        MessageBox.warning(this.text("invalidDates")); return;
      }
      const selected = page.getProperty("/scope") === Scope.SELECTED;
      const employeeIds = selected ? this._selectedEmployeeIds() : [];
      if (selected && !employeeIds.length) { MessageBox.warning(this.text("noEmployeesSelected")); return; }
      if (this.model().hasPendingChanges("rules")) { MessageBox.warning(this.text("pendingRules")); return; }

      page.setProperty("/busy", true);
      const action = this.model().bindContext("/startCalculation(...)");
      try {
        action.setParameter("periodStart", periodStart).setParameter("periodEnd", periodEnd);
        if (employeeIds.length) action.setParameter("employeeIds", employeeIds);
        await action.invoke("$direct");
        const job = await action.getBoundContext().requestObject();
        (await this._newExecutionDialog()).close();
        this.onRefresh();
        this.router().navTo("executionDetail", { jobId: job.ID });
        MessageToast.show(this.text("success"));
      } catch (error) { this.showError(error); }
      finally { action.destroy(); page.setProperty("/busy", false); }
    },

    _newExecutionDialog: function () {
      this._dialogPromise ||= this.loadFragment({ name: "variablepay.eligibility.view.fragment.NewExecution" }).then(dialog => {
        // Typed userIds become tokens on Enter or when the field loses focus.
        this.byId("employeeIds").addValidator(({ text }) => {
          const id = text.trim();
          return id ? new Token({ key: id, text: id }) : undefined;
        });
        return dialog;
      });
      return this._dialogPromise;
    },

    /** Token userIds plus any text still typed in the field, without duplicates. */
    _selectedEmployeeIds: function () {
      const input = this.byId("employeeIds");
      const ids = input.getTokens().map(token => token.getKey());
      ids.push(...input.getValue().split(SEPARATORS).filter(Boolean));
      return [...new Set(ids)];
    },

    onExit: function () { this.router().getRoute("executions").detachPatternMatched(this.onRefresh, this); }
  });
});
