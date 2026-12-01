sap.ui.define(["./BaseController", "sap/ui/model/json/JSONModel", "sap/m/MessageBox", "sap/m/MessageToast"], function (BaseController, JSONModel, MessageBox, MessageToast) {
  "use strict";
  return BaseController.extend("variablepay.eligibility.controller.Rules", {
    onInit: function () { this.getView().setModel(new JSONModel({ busy: false, newCode: "", newName: "" }), "page"); },
    onAddRule: function () {
      const page = this.getView().getModel("page");
      const code = page.getProperty("/newCode").trim(); const name = page.getProperty("/newName").trim();
      const binding = this.byId("rulesTable").getBinding("items");
      if (!code || !name || code.length > 40 || name.length > 100 || binding.getCurrentContexts().some(context => context.getProperty("code") === code)) {
        MessageBox.warning(this.text("newRuleInvalid")); return;
      }
      binding.create({ code, name, rule: "FULL", thresholdDays: 0 }).created().catch(function () { /* Discard cancels transient rows. */ });
      page.setProperty("/newCode", ""); page.setProperty("/newName", "");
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
      const context = event.getSource().getBindingContext();
      MessageBox.confirm(this.text("deleteConfirm"), { onClose: function (action) {
        if (action === MessageBox.Action.OK) context.delete("rules").catch(function () { /* Discard reverts changes. */ });
      } });
    }
  });
});
