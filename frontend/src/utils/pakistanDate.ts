/** Today's date (YYYY-MM-DD) in Pakistan, where the business works, whatever the device clock's zone is. */
export const todayInPakistan = () => new Date(Date.now() + 5 * 3600_000).toISOString().slice(0, 10);

/** "2027-01-15" as "Fri, 15 Jan 2027". Text that is not a date is returned unchanged. */
export function longDate(ymd: string): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  return Number.isNaN(d.getTime())
    ? ymd
    : d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}
