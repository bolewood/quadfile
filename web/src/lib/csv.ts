export function csvEscape(value: string | null): string {
  let s = value ?? "";
  // Neutralize spreadsheet formula injection (CWE-1236): cells starting
  // with =, @, tab, or a +/- expression execute as formulas when the CSV
  // is opened in Excel, and values here come from third-party school
  // documents. Detection probes past leading whitespace (Excel ignores
  // it); plain signed numbers ("-5", "+3.2", "-1,234") stay as
  // published. The sibling XLSX path is immune (typed inline strings).
  const probe = s.replace(/^\s+/, "");
  if (
    /^[=@\t]/.test(probe) ||
    (/^[+-]/.test(probe) && !/^[+-](\d{1,3}(,\d{3})*|\d+)(\.\d+)?%?$/.test(probe))
  ) {
    s = `'${s}`;
  }
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
