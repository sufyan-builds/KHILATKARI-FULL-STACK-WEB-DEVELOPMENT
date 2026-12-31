import type { AppointmentStatus } from "../../types";

export const STATUS: { key: AppointmentStatus; label: string; tone: string }[] = [
  { key: "pending", label: "Pending", tone: "status-wait" },
  { key: "contacted", label: "Contacted", tone: "status-info" },
  { key: "confirmed", label: "Confirmed", tone: "status-good" },
  { key: "completed", label: "Completed", tone: "status-good" },
  { key: "rescheduled", label: "Rescheduled", tone: "status-info" },
  { key: "cancelled", label: "Cancelled", tone: "status-stop" },
];
export const statusOf = (key: string) => STATUS.find((s) => s.key === key) ?? { key, label: key, tone: "" };
