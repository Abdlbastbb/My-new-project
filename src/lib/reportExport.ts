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
  let y = 48;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(16);
  doc.text('SENTINEL — Security & Governance Audit Report', 40, y);
  y += 20;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10);
  doc.setTextColor(90, 100, 115);
  doc.text(
    `Organization: ${params.orgName}  |  Generated: ${new Date().toISOString()}`,
    40,
    y
  );
  y += 24;

  doc.setTextColor(20, 25, 35);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.text('Executive Operational Summary', 40, y);
  y += 16;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10);
  doc.text(
    `Active Agents: ${params.activeAgents}   |   Suspended/Revoked: ${params.blockedAgents}   |   Open Alerts: ${params.openAlerts}   |   Pending Approvals: ${params.pendingApprovals}`,
    40,
    y
  );
  y += 26;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.text(`Immutable Audit Trail (${params.logs.length} records)`, 40, y);
  y += 18;

  doc.setFont('courier', 'normal');
  doc.setFontSize(8.2);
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
  let y = 48;

  const totalCost = params.summaries.reduce((acc, s) => acc + s.totalCostUsd, 0);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(16);
  doc.text('SENTINEL — Estimated Token & Agent Performance Report', 40, y);
  y += 20;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.setTextColor(90, 100, 115);
  doc.text(
    `Organization: ${params.orgName}  |  Monthly Cap: $${params.monthlyBudgetUsd.toFixed(2)}  |  Estimated Spend: $${totalCost.toFixed(4)}`,
    40,
    y
  );
  y += 14;
  doc.text(
    'Note: Cost figures are calculated from ingested token counts & configured model rates (not verified provider invoices).',
    40,
    y
  );
  y += 26;

  doc.setTextColor(20, 25, 35);
  doc.setFont('courier', 'bold');
  doc.setFontSize(8.5);
  doc.text('Agent                      Model            Calls   Latency   Fail%     Cost (USD)  Anomaly', 40, y);
  y += 14;
  doc.setFont('courier', 'normal');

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
