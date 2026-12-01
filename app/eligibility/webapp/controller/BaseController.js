sap.ui.define(["sap/ui/core/mvc/Controller", "sap/m/MessageBox", "../model/formatter"], function (Controller, MessageBox, formatter) {
  "use strict";
  return Controller.extend("variablepay.eligibility.controller.BaseController", {
    formatter: formatter,
    router: function () { return this.getOwnerComponent().getRouter(); },
    model: function () { return this.getOwnerComponent().getModel(); },
    appModel: function () { return this.getOwnerComponent().getModel("app"); },
    text: function (key, args) { return this.getOwnerComponent().getModel("i18n").getResourceBundle().getText(key, args); },
    read: async function (path, parameters) {
      const binding = this.model().bindContext(path, null, parameters);
      try { return await binding.requestObject(); } finally { binding.destroy(); }
    },
    isUuid: function (value) { return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value); },
    showError: function (error) { MessageBox.error(error.message || this.text("failed")); }
  });
});
