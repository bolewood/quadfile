// Shared by the request guard and the server-only finance reader.
export function financePreviewEnabled(): boolean {
  return process.env.NODE_ENV === "development" && !process.env.VERCEL && process.env.FINANCE_PREVIEW === "1";
}
