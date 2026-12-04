import {
  AlertOctagon,
  AlertTriangle,
  Ban,
  CheckCircle2,
  Clock,
  KeyRound,
  PauseCircle,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import type {
  AgentStatus,
  ApprovalStatus,
  EventDecision,
  ExecutionOutcome,
  RiskLevel,
} from '../lib/sentinelEngine';

export function AgentStatusLabel({ status }: { status: AgentStatus }) {
  const config: Record<AgentStatus, { color: string; Icon: typeof CheckCircle2 }> = {
    ACTIVE: { color: 'text-[var(--snt-ok-text)]', Icon: CheckCircle2 },
    PAUSED: { color: 'text-[var(--snt-warn-text)]', Icon: PauseCircle },
    BLOCKED: { color: 'text-[var(--snt-crit-text)]', Icon: Ban },
    REVOKED: { color: 'text-[var(--snt-crit-text)]', Icon: KeyRound },
    OFFLINE: { color: 'text-[var(--snt-text-muted)]', Icon: Clock },
  };
  const { color, Icon } = config[status] ?? config.OFFLINE;
  return (
    <span className={`inline-flex items-center gap-1.5 text-xs font-mono font-medium ${color}`}>
      <Icon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
      <span>{status}</span>
    </span>
  );
}

export function RiskLevelLabel({ level }: { level: RiskLevel }) {
  const config: Record<RiskLevel, { color: string; Icon: typeof ShieldCheck }> = {
    LOW: { color: 'text-[var(--snt-text-secondary)]', Icon: ShieldCheck },
    MEDIUM: { color: 'text-[var(--snt-warn-text)]', Icon: AlertTriangle },
    HIGH: { color: 'text-[var(--snt-warn-text)]', Icon: ShieldAlert },
    CRITICAL: { color: 'text-[var(--snt-crit-text)]', Icon: AlertOctagon },
  };
  const { color, Icon } = config[level] ?? config.LOW;
  return (
    <span className={`inline-flex items-center gap-1.5 text-xs font-mono font-medium ${color}`}>
      <Icon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
      <span>{level}</span>
    </span>
  );
}

export function DecisionLabel({ decision }: { decision: EventDecision }) {
  if (decision === 'allowed') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--snt-ok-text)]">
        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        <span>Allowed</span>
      </span>
    );
  }
  if (decision === 'pending_approval') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--snt-warn-text)]">
        <Clock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        <span>Pending Approval</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--snt-crit-text)]">
      <Ban className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
      <span>Blocked</span>
    </span>
  );
}

export function ApprovalStateLabel({
  status,
  outcome,
}: {
  status: ApprovalStatus;
  outcome: ExecutionOutcome;
}) {
  if (status === 'approved' && outcome === 'executed') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--snt-text-primary)]">
        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        <span>Approved · Executed</span>
      </span>
    );
  }
  if (status === 'approved') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--snt-ok-text)]">
        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        <span>Approved · Ready to Execute</span>
      </span>
    );
  }
  if (status === 'rejected') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--snt-crit-text)]">
        <Ban className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        <span>Rejected</span>
      </span>
    );
  }
  if (status === 'expired') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--snt-text-muted)]">
        <Clock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        <span>Expired</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--snt-warn-text)]">
      <Clock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
      <span>Pending</span>
    </span>
  );
}

export function formatRelativeTime(ms: number): string {
  const diff = Math.max(0, Date.now() - ms);
  const sec = Math.floor(diff / 1000);
  if (sec < 60) return `${sec}s ago`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const days = Math.floor(hr / 24);
  return `${days}d ago`;
}
