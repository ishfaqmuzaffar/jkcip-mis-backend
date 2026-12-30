// Generic shape every report returns, so the frontend can render and export
// any of them without report-specific UI code.
export interface ReportKpi {
  label: string;
  value: number | string;
  format?: 'number' | 'currency' | 'percent' | 'text';
}

export interface ReportTable {
  title: string;
  columns: string[];
  rows: (string | number | boolean | null)[][];
}

export interface ReportSection {
  title: string;
  kpis?: ReportKpi[];
  table?: ReportTable;
}

export interface ReportResult {
  reportType: string;
  title: string;
  periodLabel: string;
  scopeLabel: string;
  generatedAt: string;
  sections: ReportSection[];
}

export const REPORT_TYPES = [
  { id: 'mpr', title: 'Monthly Progress Report', subtitle: 'New applications, approvals and subsidy flow for the month', frequency: 'MONTHLY' },
  { id: 'qpr', title: 'Quarterly Progress Report', subtitle: 'IFAD-cycle quarter (FY Apr–Mar): flow, disaggregation and AWPB budget', frequency: 'QUARTERLY' },
  { id: 'annual', title: 'Annual Progress Report', subtitle: 'Full financial-year progress across districts, components and AWPB', frequency: 'ANNUAL' },
  { id: 'logframe', title: 'Logframe & IFAD Core Indicators (RIMS)', subtitle: 'All indicators — targets vs. actuals by reporting year', frequency: 'ANNUAL' },
  { id: 'outreach', title: 'Outreach, Gender & Targeting', subtitle: 'Women / youth / SC-ST-OBC-PHH reach, district and category-wise', frequency: 'SNAPSHOT' },
  { id: 'awpb_financial', title: 'AWPB & Financial Progress', subtitle: 'Budget approval status, scheme and project utilisation', frequency: 'ANNUAL' },
  { id: 'component_progress', title: 'Component & Scheme Progress', subtitle: 'Component → sub-component → scheme with approval and budget stats', frequency: 'SNAPSHOT' },
] as const;

export type ReportTypeId = typeof REPORT_TYPES[number]['id'];

export interface ReportQuery {
  year: number;
  month?: number;   // 1–12, for MONTHLY reports
  quarter?: number;  // 1–4, for QUARTERLY reports (FY quarter, Q1 = Apr–Jun)
}
