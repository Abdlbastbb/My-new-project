import { jsPDF } from 'jspdf';
import {
  buildAuditCsv,
  buildCostCsv,
  type AgentCostSummary,
  type AuditLogRecord,
} from './sentinelEngine';

function triggerDownload(filename: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function drawPdfBrandHeader(doc: jsPDF, title: string, subtitle: string): number {
  // Architectural Enforcement Mark in pure deep black (#09090B)
  doc.setFillColor(9, 9, 11);
  doc.rect(40, 36, 3.5, 18, 'F');
  doc.rect(54.5, 36, 3.5, 18, 'F');
  doc.rect(45.5, 36, 7, 3.5, 'F');
  doc.rect(45.5, 50.5, 7, 3.5, 'F');
  doc.setFillColor(113, 113, 122);
  doc.rect(45.5, 43.25, 7, 3.5, 'F');

  doc.setTextColor(9, 9, 11);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  doc.text(`SENTINEL — ${title}`, 68, 49);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(82, 82, 91);
  doc.text(subtitle, 40, 72);

  doc.setDrawColor(228, 228, 231);
  doc.setLineWidth(0.75);
  doc.line(40, 82, 555, 82);

  return 100;
}

export function exportAuditLogsCsv(orgSlug: string, logs: AuditLogRecord[]): void {
  const csv = buildAuditCsv(logs);
  triggerDownload(
    `sentinel-audit-${orgSlug}-${new Date().toISOString().slice(0, 10)}.csv`,
    new Blob([csv], { type: 'text/csv;charset=utf-8;' })
  );
}

export function exportCostReportCsv(orgSlug: string, summaries: AgentCostSummary[]): void {
  const csv = buildCostCsv(summaries);
  triggerDownload(
    `sentinel-cost-report-${orgSlug}-${new Date().toISOString().slice(0, 10)}.csv`,
    new Blob([csv], { type: 'text/csv;charset=utf-8;' })
  );
}

export function exportAuditPdf(params: {
  orgName: string;
  orgSlug: string;
  logs: AuditLogRecord[];
  activeAgents: number;
  blockedAgents: number;
  openAlerts: number;
  pendingApprovals: number;
}): void {
  const doc = new jsPDF({ unit: 'pt', format: 'a4' });
  let y = drawPdfBrandHeader(
    doc,
    'Security & Governance Audit Report',
    `Organization: ${params.orgName}  |  Generated: ${new Date().toISOString()}`
  );

  doc.setTextColor(9, 9, 11);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.text('Executive Operational Summary', 40, y);
  y += 16;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.setTextColor(39, 39, 42);
  doc.text(
    `Active Agents: ${params.activeAgents}   |   Suspended/Revoked: ${params.blockedAgents}   |   Open Alerts: ${params.openAlerts}   |   Pending Approvals: ${params.pendingApprovals}`,
    40,
    y
  );
  y += 26;

  doc.setTextColor(9, 9, 11);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.text(`Immutable Audit Trail (${params.logs.length} records)`, 40, y);
  y += 18;

  doc.setFont('courier', 'normal');
  doc.setFontSize(8.2);
  doc.setTextColor(39, 39, 42);
  for (const log of params.logs.slice(0, 80)) {
    if (y > 760) {
      doc.addPage();
      y = 48;
    }
    const ts = new Date(log.createdAtMs).toISOString().replace('T', ' ').slice(0, 19);
    const hashLabel = log.entryHash ? ` [sha256:${log.entryHash.slice(0, 10)}]` : '';
    const line1 = `${ts} UTC [${log.severity}] [${log.action}] ${log.actorEmail} -> ${log.targetType}:${log.targetId}${hashLabel}`;
    const wrapped = doc.splitTextToSize(`${line1}\n  ${log.summary}`, 515);
    doc.text(wrapped, 40, y);
    y += wrapped.length * 10.5 + 6;
  }

  doc.save(`sentinel-audit-${params.orgSlug}-${new Date().toISOString().slice(0, 10)}.pdf`);
}

export function exportCostPdf(params: {
  orgName: string;
  orgSlug: string;
  monthlyBudgetUsd: number;
  summaries: AgentCostSummary[];
}): void {
  const doc = new jsPDF({ unit: 'pt', format: 'a4' });
  const totalCost = params.summaries.reduce((acc, s) => acc + s.totalCostUsd, 0);

  let y = drawPdfBrandHeader(
    doc,
    'Estimated Token & Agent Performance Report',
    `Organization: ${params.orgName}  |  Monthly Cap: $${params.monthlyBudgetUsd.toFixed(2)}  |  Estimated Spend: $${totalCost.toFixed(4)}`
  );

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(82, 82, 91);
  doc.text(
    'Note: Cost figures are calculated from ingested token counts & configured model rates (not verified provider invoices).',
    40,
    y
  );
  y += 24;

  doc.setTextColor(9, 9, 11);
  doc.setFont('courier', 'bold');
  doc.setFontSize(8.5);
  doc.text('Agent                      Model            Calls   Latency   Fail%     Cost (USD)  Anomaly', 40, y);
  y += 14;
  doc.setFont('courier', 'normal');
  doc.setTextColor(39, 39, 42);

  for (const row of params.summaries) {
    if (y > 760) {
      doc.addPage();
      y = 48;
    }
    const line = [
      row.agentName.slice(0, 24).padEnd(26, ' '),
      row.model.slice(0, 15).padEnd(16, ' '),
      String(row.requestCount).padStart(5, ' '),
      `${row.avgLatencyMs}ms`.padStart(8, ' '),
      `${row.failureRatePct.toFixed(1)}%`.padStart(6, ' '),
      `$${row.totalCostUsd.toFixed(4)}`.padStart(12, ' '),
      row.isCostAnomaly ? '  FLAG' : '  OK',
    ].join(' ');
    doc.text(line, 40, y);
    y += 15;
  }

  doc.save(`sentinel-cost-${params.orgSlug}-${new Date().toISOString().slice(0, 10)}.pdf`);
}
