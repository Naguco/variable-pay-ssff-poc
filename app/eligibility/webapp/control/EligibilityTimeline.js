sap.ui.define(["sap/ui/core/Control", "sap/ui/core/format/DateFormat"], function (Control, DateFormat) {
  "use strict";

  const DAY = 86400000;
  const toUtc = value => {
    const [year, month, day] = String(value).slice(0, 10).split("-").map(Number);
    return Date.UTC(year, month - 1, day);
  };

  /**
   * Horizontal bar of a reporting period, split into eligible and non-eligible slices
   * proportional to their calendar days, with month ticks for periods up to two years.
   */
  return Control.extend("variablepay.eligibility.control.EligibilityTimeline", {
    metadata: {
      properties: {
        slices: { type: "object", defaultValue: null },
        eligibleText: { type: "string", defaultValue: "Eligible" },
        ineligibleText: { type: "string", defaultValue: "Not eligible" },
        daysText: { type: "string", defaultValue: "days" },
        ariaLabel: { type: "string", defaultValue: "" }
      }
    },
    renderer: {
      apiVersion: 2,
      render: function (rm, control) {
        const slices = (Array.isArray(control.getSlices()) ? control.getSlices() : []).filter(slice => slice.days > 0);
        const total = slices.reduce((sum, slice) => sum + slice.days, 0);
        const dateFormat = DateFormat.getDateInstance({ format: "yMMMd", interval: true, UTC: true });
        rm.openStart("div", control).class("vpTimeline").openEnd();
        if (!total) { rm.close("div"); return; }

        rm.openStart("div").class("vpTimelineBar").attr("role", "img").attr("aria-label", control.getAriaLabel()).openEnd();
        for (const slice of slices) {
          const label = `${dateFormat.format([new Date(toUtc(slice.startDate)), new Date(toUtc(slice.endDate))])}: `
            + `${slice.eligible ? control.getEligibleText() : control.getIneligibleText()} (${slice.days} ${control.getDaysText()})`;
          rm.openStart("div").class("vpTimelineSegment").class(slice.eligible ? "vpTimelineSegment--eligible" : "vpTimelineSegment--ineligible")
            .style("flex-grow", String(slice.days)).attr("title", label).openEnd().close("div");
        }
        rm.close("div");

        const start = toUtc(slices[0].startDate);
        const end = toUtc(slices[slices.length - 1].endDate) + DAY;
        const span = (end - start) / DAY;
        if (span <= 731) {
          const monthFormat = DateFormat.getDateInstance({ pattern: span > 400 ? "MMM yy" : "MMM", UTC: true });
          rm.openStart("div").class("vpTimelineScale").attr("aria-hidden", "true").openEnd();
          const first = new Date(start);
          for (let tick = Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), 1); tick < end;) {
            if (tick >= start && (end - tick) / DAY >= 14) {
              rm.openStart("span").class("vpTimelineTick").style("left", `${(100 * (tick - start) / DAY / span).toFixed(3)}%`).openEnd()
                .text(monthFormat.format(new Date(tick))).close("span");
            }
            const date = new Date(tick);
            tick = Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1);
          }
          rm.close("div");
        }

        rm.openStart("div").class("vpTimelineLegend").attr("aria-hidden", "true").openEnd();
        for (const [modifier, text] of [["eligible", control.getEligibleText()], ["ineligible", control.getIneligibleText()]]) {
          rm.openStart("span").class("vpTimelineLegendItem").openEnd();
          rm.openStart("span").class("vpTimelineSwatch").class(`vpTimelineSegment--${modifier}`).openEnd().close("span");
          rm.text(text).close("span");
        }
        rm.close("div");
        rm.close("div");
      }
    }
  });
});
