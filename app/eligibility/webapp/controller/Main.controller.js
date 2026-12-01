sap.ui.define(["./BaseController", "sap/m/MessageBox"], function (BaseController, MessageBox) {
  "use strict";
  return BaseController.extend("variablepay.eligibility.controller.Main", {
    onInit: function () {
      this.router().attachRouteMatched(this._onRouteMatched, this);
      this._loadSettings();
    },
    _loadSettings: async function () {
      try {
        const settings = await this.read("/Settings(1)");
        this.appModel().setProperty("/sourceMode", settings.sourceMode);
        this.appModel().setProperty("/sourceLabel", settings.sourceLabel);
        this.appModel().setProperty("/defaultStart", settings.defaultStart);
        this.appModel().setProperty("/defaultEnd", settings.defaultEnd);
        this.appModel().setProperty("/settingsReady", true);
      } catch (error) { MessageBox.error(this.text("missingSettings")); }
    },
    _onRouteMatched: function (event) {
      const name = event.getParameter("name");
      this.appModel().setProperty("/section", name === "rules" ? "rules" : name.startsWith("calculation") ? "calculations" : "executions");
    },
    onNavigate: function (event) { this.router().navTo(event.getParameter("item").getKey()); },
    onToggleNavigation: function () { this.appModel().setProperty("/sideExpanded", !this.appModel().getProperty("/sideExpanded")); },
    onHelp: function () {
      const demo = this.appModel().getProperty("/sourceMode") === "demo";
      MessageBox.information(this.text("assumptions") + (demo ? "\n\n" + this.text("demoHint") : ""), { title: this.text("pocHelp") });
    },
    onExit: function () { this.router().detachRouteMatched(this._onRouteMatched, this); }
  });
});
