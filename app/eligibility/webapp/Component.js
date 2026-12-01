sap.ui.define(["sap/ui/core/UIComponent", "sap/ui/model/json/JSONModel", "sap/ui/Device"], function (UIComponent, JSONModel, Device) {
  "use strict";
  return UIComponent.extend("variablepay.eligibility.Component", {
    metadata: { manifest: "json", interfaces: ["sap.ui.core.IAsyncContentCreation"] },
    init: function () {
      UIComponent.prototype.init.apply(this, arguments);
      this._appModel = new JSONModel({ section: "executions", sideExpanded: !Device.system.phone && Device.resize.width >= 768, narrow: Device.resize.width < 600, settingsReady: false,
        sourceMode: "", sourceLabel: "", defaultStart: "", defaultEnd: "" });
      this.setModel(this._appModel, "app");
      this._onResize = event => {
        if (event.width < 768) this._appModel.setProperty("/sideExpanded", false);
        this._appModel.setProperty("/narrow", event.width < 600);
      };
      Device.resize.attachHandler(this._onResize);
      this.getRouter().initialize();
    },
    destroy: function () {
      Device.resize.detachHandler(this._onResize);
      UIComponent.prototype.destroy.apply(this, arguments);
      this._appModel.destroy();
    }
  });
});
