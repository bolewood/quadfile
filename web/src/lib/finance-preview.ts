import "server-only";
import type { Finance } from "@/components/finance-model";
import { financePreviewEnabled } from "./finance-preview-enabled";
import { reviewedFinance } from "./finance-reviewed";

// The same reviewed files as the pilot, for local development only. A draft in
// .finance-preview shows here once its digests are released, never before.
export function financePreview(slug: string): Finance | null {
  return financePreviewEnabled() ? reviewedFinance(slug) : null;
}
