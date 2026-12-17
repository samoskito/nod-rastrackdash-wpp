import { formatDateTime } from "../../../lib/date-time";

/**
 * Partes da lista de Leads usadas pelo app (/leads) e pelo link público de
 * relatório (/r/[token]/leads), para os dois lerem igual.
 */

export function lifecycleTone(lead: {
  status: string;
  lastEventName: string | null;
}): string {
  if (lead.status === "lost") {
    return " bad";
  }

  return lead.lastEventName ? "" : " warn";
}

export function lastTouchLabel(value: string | null): string {
  if (!value) {
    return "-";
  }

  return formatDateTime(value, {
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    month: "2-digit",
  });
}

export function LeadLabels({ labels }: { labels: string[] }) {
  if (labels.length === 0) {
    return null;
  }

  return (
    <span className="lead-label-list">
      {labels.map((label) => (
        <small key={label}>{label}</small>
      ))}
    </span>
  );
}
