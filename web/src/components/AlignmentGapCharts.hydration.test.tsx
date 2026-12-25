import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AlignmentGapChart } from "./AlignmentGapChart";
import { AlignmentGapMeritChart } from "./AlignmentGapMeritChart";

// Both charts' axis limits. They stay exact: scaling every logarithm by the
// same factor would cancel out of the position.
const AXIS_LIMITS = new Set([5, 40_000, 2000, 8_000_000]);
const log10 = Math.log10;

afterEach(() => vi.restoreAllMocks());

// React needs the browser's dot positions to match the server's exactly, but
// Math.log10 may differ between them in the last digit.
describe("alignment-gap charts render the same when Math.log10 drifts (#397)", () => {
  it.each([
    ["merit", AlignmentGapMeritChart],
    ["endowment", AlignmentGapChart],
  ])("%s chart", (_name, Chart) => {
    const server = renderToString(<Chart />);
    for (const drift of [-Number.EPSILON, Number.EPSILON]) {
      vi.spyOn(Math, "log10").mockImplementation((x) =>
        AXIS_LIMITS.has(x) ? log10(x) : log10(x) * (1 + drift),
      );
      // A boolean, so a failure does not print two full charts.
      expect(renderToString(<Chart />) === server).toBe(true);
      expect(Math.log10).toHaveBeenCalled();
    }
  });
});
