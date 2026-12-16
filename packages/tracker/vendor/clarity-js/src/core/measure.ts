import { Code, Metric, Setting, Severity } from "@clarity-types/data";
import { report } from "@src/core/report";
import * as limit from "@src/data/limit";
import { Check } from "@clarity-types/data";

let errors = 0; // Modified by Convertlyft (E1, SPEED-SCALE-BUILD): error kill switch
import * as metric from "@src/data/metric";
import * as internal from "@src/diagnostic/internal";

// tslint:disable-next-line: ban-types
export default function (method: Function): Function {
    return function (): void {
        let start = performance.now();
        // Modified by Convertlyft (E1, SPEED-SCALE-BUILD): upstream rethrew, so a recorder fault became an
        // uncaught error in the customer's own error monitoring. We report, swallow,
        // and stop recording the page after Setting.ErrorLimit faults.
        try { method.apply(this, arguments); } catch (ex) {
            report(ex);
            if (++errors >= Setting.ErrorLimit && limit.data) { limit.trigger(Check.Shutdown); }
            return;
        }
        let duration = performance.now() - start;
        metric.sum(Metric.TotalCost, duration);
        if (duration > Setting.LongTask) {
            metric.count(Metric.LongTaskCount);
            metric.max(Metric.ThreadBlockedTime, duration);
            method.dn && internal.log(Code.FunctionExecutionTime, Severity.Info, method.dn + "-" + duration);
        }
    };
}
