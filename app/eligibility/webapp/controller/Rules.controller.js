sap.ui.define(["./BaseController", "sap/ui/model/json/JSONModel", "sap/m/MessageBox", "sap/m/MessageToast"], function (BaseController, JSONModel, MessageBox, MessageToast) {
  "use strict";
  return BaseController.extend("variablepay.eligibility.controller.Rules", {
    onInit: function () { this.getView().setModel(new JSONModel({ busy: false, newCode: "", newName: "", count: null }), "page"); },
    onTableUpdated: function (event) { this.getView().getModel("page").setProperty("/count", event.getParameter("total")); },
    onOpenAddRule: async function () {
      this._addDialogPromise ||= this.loadFragment({ name: "variablepay.eligibility.view.fragment.AddTimeType" });
      try { (await this._addDialogPromise).open(); } catch (error) { this.showError(error); }
    },
    onCancelAddRule: async function () { (await this._addDialogPromise).close(); },
    onAddRuleClosed: function () {
      const page = this.getView().getModel("page");
      page.setProperty("/newCode", ""); page.setProperty("/newName", "");
    },
    onAddRule: async function () {
      const page = this.getView().getModel("page");
      const code = page.getProperty("/newCode").trim(); const name = page.getProperty("/newName").trim();
      const binding = this.byId("rulesTable").getBinding("items");
      if (!code || !name || code.length > 40 || name.length > 100 || binding.getCurrentContexts().some(context => context.getProperty("code") === code)) {
        MessageBox.warning(this.text("newRuleInvalid")); return;
      }
      binding.create({ code, name, rule: "FULL", thresholdDays: 0 }).created().catch(function () { /* Discard cancels transient rows. */ });
      (await this._addDialogPromise).close();
    },
    onSaveRules: async function () {
      const page = this.getView().getModel("page"); page.setProperty("/busy", true);
      try {
        await this.model().submitBatch("rules");
        if (this.model().hasPendingChanges("rules")) MessageBox.error(this.text("rulesInvalid"));
        else MessageToast.show(this.text("rulesSaved"));
      } catch (error) { MessageBox.error(this.text("rulesInvalid")); }
      finally { page.setProperty("/busy", false); }
    },
    onDiscardRules: function () { this.model().resetChanges("rules"); },
    onDeleteRule: function (event) {
      const context = event.getParameter("listItem").getBindingContext();
      MessageBox.confirm(this.text("deleteConfirm"), { onClose: function (action) {
        if (action === MessageBox.Action.OK) context.delete("rules").catch(function () { /* Discard reverts changes. */ });
      } });
    }
  });
});
