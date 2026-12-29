import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowRight, Plus, RefreshCw } from "lucide-react";
import PageHead, { LoadError } from "../../components/admin/PageHead";
import { statusOf } from "../../components/admin/appointmentStatus";
import { authService } from "../../services/auth";
import { appointmentsService } from "../../services/appointments";
import type { AdminStats, Appointment } from "../../types";
import { longDate, todayInPakistan } from "../../utils/pakistanDate";

export default function DashboardPage() {
  const [stats, setStats] = useState<AdminStats | null>(null);
  const [recent, setRecent] = useState<Appointment[] | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");

  const load = useCallback(() => {
    Promise.all([authService.getStats(), appointmentsService.adminGetAll({ limit: 5 })])
      .then(([s, a]) => {
        setStats(s.data ?? null);
        setRecent(a.data?.appointments ?? []);
        setState("ready");
      })
      .catch(() => setState("failed"));
  }, []);
  useEffect(load, [load]);
  const refresh = () => {
    setState("loading");
    load();
  };

  const figure = (n?: number) => (stats ? n ?? 0 : "–");
  const today = todayInPakistan();
  const all = "/admin/appointments";

  const attention = [
    { n: stats?.pendingAppointments ?? 0, one: "request waiting for a reply", many: "requests waiting for a reply", help: "Message the customer on WhatsApp, then mark the request as contacted.", to: `${all}?status=pending` },
    { n: stats?.todayAppointments ?? 0, one: "appointment asked for today", many: "appointments asked for today", help: "Today is the customer's preferred date.", to: `${all}?date=${today}` },
    { n: stats?.upcomingAppointments ?? 0, one: "visit coming up", many: "visits coming up", help: "Contacted or confirmed, from today onwards.", to: `${all}?status=confirmed` },
  ].filter((x) => x.n > 0);

  const cities = Object.entries(stats?.cityBreakdown ?? {});
  const most = Math.max(1, ...cities.map(([, n]) => n));

  return (
    <div className="max-w-7xl mx-auto">
      <PageHead title="Dashboard" note={longDate(today)}>
        <button type="button" onClick={refresh} disabled={state === "loading"} className="btn-outline btn-sm">
          <RefreshCw size={14} aria-hidden /> Refresh
        </button>
        <Link to="/admin/products/new" className="btn-primary btn-sm">
          <Plus size={16} aria-hidden /> Add a piece
        </Link>
      </PageHead>

      {state === "failed" ? (
        <LoadError what="The dashboard" retry={refresh} />
      ) : (
        <div aria-busy={state === "loading"} className="grid gap-6">
          <section aria-labelledby="needs-you">
            <h2 id="needs-you" className="font-display text-xl mb-3">Needs you</h2>
            {!stats ? (
              <div className="skeleton h-13.5 max-sm:h-18.5" />
            ) : attention.length === 0 ? (
              <p className="panel p-4 text-sm text-text-secondary">Nothing is waiting. New appointment requests appear here.</p>
            ) : (
              <ul className="panel divide-y divide-border">
                {attention.map((x) => (
                  <li key={x.many}>
                    <Link to={x.to} className="grid grid-cols-[3.5rem_1fr_auto] items-center gap-2 px-4 py-4 hover:bg-ivory">
                      <span className="font-display text-3xl text-gold-text tabular-nums lining-nums">{x.n}</span>
                      <span>
                        <span className="block font-semibold">{x.n === 1 ? x.one : x.many}</span>
                        <span className="block text-sm text-text-secondary">{x.help}</span>
                      </span>
                      <ArrowRight size={18} aria-hidden className="text-text-muted" />
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <div className="grid gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
            <section aria-labelledby="latest">
              <div className="flex items-baseline justify-between gap-4 mb-3">
                <h2 id="latest" className="font-display text-xl">Latest requests</h2>
                <Link to={all} className="tap text-sm underline underline-offset-4">All appointments</Link>
              </div>
              {!recent ? (
                <div className="skeleton h-64" />
              ) : recent.length === 0 ? (
                <p className="panel p-4 text-sm text-text-secondary">No requests yet. Bookings made on the website appear here.</p>
              ) : (
                <ul className="panel divide-y divide-border">
                  {recent.map((a) => (
                    <li key={a.id}>
                      <Link to={`${all}?open=${a.id}`} className="flex flex-wrap items-baseline gap-x-5 gap-y-1 px-4 py-2.5 hover:bg-ivory">
                        <span className="flex-[1_1_11rem] min-w-0">
                          <span className="block font-semibold truncate">{a.customerName}</span>
                          <span className="block text-sm text-text-secondary truncate">{a.interestedPiece || a.collection}</span>
                        </span>
                        <span className="flex-[1_1_9rem] text-sm">
                          <span className="block">{longDate(a.preferredDate)}</span>
                          <span className="block text-text-secondary">{a.city}</span>
                        </span>
                        <span className={`status text-sm ${statusOf(a.status).tone}`}>{statusOf(a.status).label}</span>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <div className={`grid gap-6 content-start ${recent ? "" : "max-lg:hidden"}`}>
              <section aria-labelledby="numbers">
                <h2 id="numbers" className="font-display text-xl mb-3">In numbers</h2>
                <dl className="panel divide-y divide-border text-sm">
                  {(
                    [
                      ["Pieces in the catalogue", stats?.totalProducts, "/admin/products"],
                      ["Featured on the homepage", stats?.featuredProducts, "/admin/products"],
                      ["Contacted", stats?.contactedAppointments, `${all}?status=contacted`],
                      ["Confirmed", stats?.confirmedAppointments, `${all}?status=confirmed`],
                      ["Completed", stats?.completedAppointments, `${all}?status=completed`],
                      ["Cancelled", stats?.cancelledAppointments, `${all}?status=cancelled`],
                      ["All appointments", stats?.totalAppointments, all],
                    ] as const
                  ).map(([label, n, to]) => (
                    <div key={label} className="flex items-baseline justify-between gap-4 px-4 py-2">
                      <dt><Link to={to} className="hover:underline underline-offset-4">{label}</Link></dt>
                      <dd className="font-semibold tabular-nums">{figure(n)}</dd>
                    </div>
                  ))}
                </dl>
              </section>
              <section aria-labelledby="cities">
                <h2 id="cities" className="font-display text-xl mb-3">Requests by city</h2>
                {cities.length === 0 ? (
                  <p className="panel p-4 text-sm text-text-secondary">No requests yet.</p>
                ) : (
                  <dl className="panel p-4 grid gap-3 text-sm">
                    {cities.map(([city, n]) => (
                      <div key={city} className="grid grid-cols-[6.5rem_1fr_2rem] items-center gap-3">
                        <dt>{city}</dt>
                        <dd aria-hidden className="h-2 bg-cream"><div className="h-full bg-gold-dark" style={{ width: `${(n / most) * 100}%` }} /></dd>
                        <dd className="text-right font-semibold tabular-nums">{n}</dd>
                      </div>
                    ))}
                  </dl>
                )}
              </section>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
