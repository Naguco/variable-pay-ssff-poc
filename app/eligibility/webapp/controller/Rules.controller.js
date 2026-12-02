sap.ui.define(["./BaseController", "sap/ui/model/json/JSONModel", "sap/m/MessageBox", "sap/m/MessageToast"], function (BaseController, JSONModel, MessageBox, MessageToast) {
  "use strict";
  return BaseController.extend("variablepay.eligibility.controller.Rules", {
    onInit: function () {
      const page = new JSONModel({ busy: false, newCode: "", newName: "", count: null });
      page.setSizeLimit(5000);
      this.getView().setModel(page, "page");
      this._resetImport();
    },
    _resetImport: function () {
      this._importVersion = (this._importVersion || 0) + 1;
      this.getView().getModel("page").setProperty("/import", { busy: false, validated: false, csv: "", rows: [], added: 0, updated: 0, error: "" });
    },
    _checkPendingRules: function () {
      if (!this.model().hasPendingChanges("rules")) return false;
      MessageBox.warning(this.text("pendingRuleManagement")); return true;
    },
    _invoke: async function (name, parameters = {}) {
      const action = this.model().bindContext(`/${name}(...)`);
      try {
        for (const [key, value] of Object.entries(parameters)) action.setParameter(key, value);
        await action.invoke("$direct");
        return await action.getBoundContext().requestObject();
      } finally { action.destroy(); }
    },
    _refreshRules: function () { this.byId("rulesTable").getBinding("items").refresh(); },
    onOpenImport: async function () {
      if (this._checkPendingRules()) return;
      this._resetImport();
      this._importDialogPromise ||= this.loadFragment({ name: "variablepay.eligibility.view.fragment.ImportTimeTypes" });
      try {
        const dialog = await this._importDialogPromise;
        this.byId("csvFile").clear();
        dialog.open();
      } catch (error) { this.showError(error); }
    },
    onCancelImport: async function () { (await this._importDialogPromise).close(); },
    onImportClosed: function () { this._resetImport(); this.byId("csvFile").clear(); },
    onCsvTypeMismatch: function () { this._resetImport(); this.getView().getModel("page").setProperty("/import/error", this.text("csvTypeError")); },
    onCsvSizeExceeded: function () { this._resetImport(); this.getView().getModel("page").setProperty("/import/error", this.text("csvSizeError")); },
    onCsvSelected: async function (event) {
      const file = event.getParameter("files")?.[0];
      if (!file) return;
      this._resetImport();
      const version = this._importVersion;
      const page = this.getView().getModel("page");
      if (!/\.csv$/i.test(file.name)) { page.setProperty("/import/error", this.text("csvTypeError")); return; }
      if (file.size > 1024 * 1024) { page.setProperty("/import/error", this.text("csvSizeError")); return; }
      page.setProperty("/import/busy", true);
      try {
        const csv = await file.text();
        if (this._importVersion !== version) return;
        const preview = await this._invoke("previewTimeTypeRules", { csv });
        if (this._importVersion !== version) return;
        page.setProperty("/import", { ...preview, csv, busy: false, validated: true, error: "" });
      } catch (error) { if (this._importVersion === version) page.setProperty("/import/error", error.message || this.text("rulesInvalid")); }
      finally { if (this._importVersion === version) page.setProperty("/import/busy", false); }
    },
    onConfirmImport: async function () {
      const page = this.getView().getModel("page");
      if (!page.getProperty("/import/validated") || this._checkPendingRules()) return;
      page.setProperty("/import/busy", true);
      try {
        const result = await this._invoke("importTimeTypeRules", { csv: page.getProperty("/import/csv") });
        (await this._importDialogPromise).close();
        this._refreshRules();
        MessageToast.show(this.text("csvImported", [result.added, result.updated]));
      } catch (error) { page.setProperty("/import/error", error.message || this.text("rulesInvalid")); }
      finally { page.setProperty("/import/busy", false); }
    },
    onDeleteAllRules: function () {
      if (this._checkPendingRules()) return;
      const action = this.text("deleteAllRules");
      MessageBox.warning(this.text("deleteAllRulesConfirm"), { title: action, actions: [action, MessageBox.Action.CANCEL], emphasizedAction: MessageBox.Action.CANCEL,
        onClose: async selected => {
          if (selected !== action || this._checkPendingRules()) return;
          const page = this.getView().getModel("page"); page.setProperty("/busy", true);
          try {
            const result = await this._invoke("deleteAllTimeTypeRules");
            this._refreshRules();
            MessageToast.show(this.text("allRulesDeleted", [result.deleted]));
          } catch (error) { this.showError(error); }
          finally { page.setProperty("/busy", false); }
        }
      });
    },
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
    },
    onExit: function () { this._importVersion = (this._importVersion || 0) + 1; }
  });
});
