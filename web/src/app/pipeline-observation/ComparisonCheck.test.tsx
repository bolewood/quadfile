import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { ComparisonCheck } from "./ComparisonCheck";

it("cannot lose a click while page scripts are still downloading", () => {
  expect(renderToStaticMarkup(<ComparisonCheck />)).toMatch(/<button[^>]* disabled/);
});
