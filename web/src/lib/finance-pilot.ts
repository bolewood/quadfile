import "server-only";
import type { Finance } from "@/components/finance-model";
import { isFinancePilotSchool } from "./finance-pilot-enabled";
import { reviewedFinance } from "./finance-reviewed";

export function financePilot(slug: string): Finance | null {
  return isFinancePilotSchool(slug) ? reviewedFinance(slug) : null;
}
