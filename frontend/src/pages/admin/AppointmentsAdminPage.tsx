import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { ChevronDown, MessageCircle, Search } from "lucide-react";
import PageHead, { LoadError } from "../../components/admin/PageHead";
import { STATUS, statusOf } from "../../components/admin/appointmentStatus";
import { notify } from "../../components/admin/feedback";
import { apiErrorMessage } from "../../services/api";
import { appointmentsService } from "../../services/appointments";
import type { Appointment, AppointmentStatus } from "../../types";
import { CITIES } from "../../data/constants";
import { longDate } from "../../utils/pakistanDate";

const PAGE_SIZE = 100; // the most the API returns at once

function whatsAppNumber(raw: string): string {
  let digits = raw.replace(/[^0-9]/g, "");
  if (digits.startsWith("00")) digits = digits.slice(2);
  if (/^03\d{9}$/.test(digits)) return `92${digits.slice(1)}`;
  if (/^3\d{9}$/.test(digits)) return `92${digits}`;
  return digits;
}

function whatsAppUrl(a: Appointment): string {
  const piece = a.interestedPiece ? ` regarding the piece "${a.interestedPiece}"` : "";
  const msg = `Hello ${a.customerName}! This is KhilatKari${piece}. We are reaching out about your private appointment request for ${a.preferredDate} in ${a.city}. Please let us know your availability to confirm the appointment.`;
  return `https://wa.me/${whatsAppNumber(a.phone)}?text=${encodeURIComponent(msg)}`;
}

function Notes({ appointment, onSaved }: { appointment: Appointment; onSaved: (a: Appointment) => void }) {
  const [text, setText] = useState(appointment.adminNotes || "");
  const [saving, setSaving] = useState(false);
  const changed = text.trim() !== (appointment.adminNotes || "");

  const save = async () => {
    if (!changed || saving) return;
    setSaving(true);
    try {
      const res = await appointmentsService.adminUpdateStatus(appointment.id, appointment.status, text);
      if (res.data) {
        onSaved(res.data);
        setText(res.data.adminNotes || "");
      }
      notify.ok("Notes saved");
    } catch (err) {
      notify.error(apiErrorMessage(err, "The notes were not saved. They are still in the box, so you can try again."));
    } finally {
      setSaving(false);
    }
  };

  const id = `notes-${appointment.id}`;
  return (
    <div>
      <label htmlFor={id} className="form-label">Private notes</label>
      <textarea
        id={id}
        rows={4}
        maxLength={1000}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={save}
        placeholder="e.g. Bring 3 ivory lehengas, client prefers sizes S-M"
        className="form-input"
      />
      <div className="flex items-center justify-between gap-3 mt-2">
        <p className="text-xs text-text-secondary">{saving ? "Saving..." : changed ? "Not saved yet" : "Only visible here, never to the customer"}</p>
        <button type="button" className="btn-quiet" disabled={!changed || saving} onClick={save}>Save notes</button>
      </div>
    </div>
  );
}

export default function AppointmentsAdminPage() {
  // Filters live in the address, so dashboard links open the right list and Back works
  const [params, setParams] = useSearchParams();
  const status = params.get("status") || "";
  const city = params.get("city") || "";
  const date = params.get("date") || "";
  const [search, setSearch] = useState("");
  const [items, setItems] = useState<Appointment[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [state, setState] = useState<"loading" | "more" | "ready" | "failed">("loading");
  const [updatingId, setUpdatingId] = useState("");
  const [openId, setOpenId] = useState(params.get("open") || "");
  const request = useRef(0);

  const load = useCallback(
    (nextPage: number) => {
      const mine = ++request.current; // a slow answer for old filters must not replace a newer one
      setState(nextPage === 1 ? "loading" : "more");
      appointmentsService
        .adminGetAll({ status: status || undefined, city: city || undefined, date: date || undefined, page: nextPage, limit: PAGE_SIZE })
        .then((res) => {
          if (mine !== request.current) return;
          const got = res.data?.appointments ?? [];
          setItems((old) => (nextPage === 1 ? got : [...old, ...got.filter((g) => !old.some((o) => o.id === g.id))]));
          setTotal(res.data?.total ?? 0);
          setPage(nextPage);
          setState("ready");
        })
        .catch(() => mine === request.current && setState("failed"));
    },
    [status, city, date]
  );
  useEffect(() => load(1), [load]);

  const setFilter = (key: string, value: string) => {
    const next = new URLSearchParams(window.location.search); // the address itself: `params` can be one change behind when filters change quickly
    next.delete("open");
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
  };

  const replace = (a: Appointment) => setItems((old) => old.map((x) => (x.id === a.id ? a : x)));

  const changeStatus = async (a: Appointment, next: AppointmentStatus) => {
    setUpdatingId(a.id);
    try {
      const res = await appointmentsService.adminUpdateStatus(a.id, next);
      if (res.data) replace(res.data);
      notify.ok(`${a.customerName} is now marked ${statusOf(next).label.toLowerCase()}`);
    } catch (err) {
      notify.error(apiErrorMessage(err, "The status was not changed. Please try again."));
    } finally {
      setUpdatingId("");
    }
  };

  const q = search.trim().toLowerCase();
  const shown = items.filter((a) =>
    [a.customerName, a.phone, a.email, a.collection, a.interestedPiece].some((v) => (v || "").toLowerCase().includes(q))
  );
  const filtered = !!(status || city || date || q);

  return (
    <div className="max-w-7xl mx-auto">
      <PageHead title="Appointments" note="Requests for private viewings. Message the customer, set the status and keep notes for your team." />

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[2fr_1fr_1fr_1fr] mb-5">
        <div className="relative">
          <Search size={17} aria-hidden className="absolute left-3.5 top-1/2 -translate-y-1/2 text-text-muted" />
          <input type="search" aria-label="Search by customer, phone or piece" placeholder="Search customer, phone or piece" value={search} onChange={(e) => setSearch(e.target.value)} className="form-input pl-11" />
        </div>
        <select aria-label="Status" value={status} onChange={(e) => setFilter("status", e.target.value)} className="form-input form-select">
          <option value="">All statuses</option>
          {STATUS.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
        </select>
        <select aria-label="City" value={city} onChange={(e) => setFilter("city", e.target.value)} className="form-input form-select">
          <option value="">All cities</option>
          {CITIES.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
        <input type="date" aria-label="Preferred date" value={date} onChange={(e) => setFilter("date", e.target.value)} className="form-input" />
      </div>

      {state === "failed" ? (
        <LoadError what="Appointments" retry={() => load(1)} />
      ) : state === "loading" ? (
        <div className="grid gap-2" aria-busy="true" aria-label="Loading appointments">
          {Array.from({ length: 5 }, (_, i) => <div key={i} className="skeleton h-20" />)}
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3 mb-3 min-h-9">
            <p className="text-sm text-text-secondary" role="status">
              {q ? `${shown.length} found in the ${items.length} loaded` : `${total} ${total === 1 ? "appointment" : "appointments"}`}
            </p>
            {filtered && (
              <button type="button" className="btn-quiet" onClick={() => { setSearch(""); setParams({}, { replace: true }); }}>
                Clear filters
              </button>
            )}
          </div>

          {shown.length === 0 ? (
            <div className="panel p-12 text-center">
              <p className="font-medium">{filtered ? "No appointments match" : "No appointments yet"}</p>
              <p className="text-sm text-text-secondary mt-1">{filtered ? "Try other filters." : "Requests made on the website appear here."}</p>
            </div>
          ) : (
            <ul className="panel divide-y divide-border" aria-label="Appointments">
              {shown.map((a) => {
                const open = openId === a.id;
                return (
                  <li key={a.id} className={open ? "bg-ivory/60" : ""}>
                    <div className="grid gap-x-5 gap-y-3 items-center p-4 sm:grid-cols-2 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1.1fr)_minmax(0,1.2fr)_10.5rem_auto]">
                      <button type="button" className="flex items-start gap-3 text-left cursor-pointer min-w-0" aria-expanded={open} aria-controls={`details-${a.id}`} onClick={() => setOpenId(open ? "" : a.id)}>
                        <ChevronDown size={18} aria-hidden className={`mt-0.5 shrink-0 text-text-muted transition-transform ${open ? "rotate-180" : ""}`} />
                        <span className="min-w-0">
                          <span className="block font-semibold">{a.customerName}</span>
                          <span className="block text-sm text-text-secondary">{a.phone}</span>
                        </span>
                      </button>
                      <div className="text-sm">
                        <p>{longDate(a.preferredDate)}</p>
                        <p className="text-text-secondary">{a.preferredTime}</p>
                      </div>
                      <div className="text-sm min-w-0">
                        <p>{a.city}</p>
                        <p className="text-text-secondary">{a.interestedPiece || a.collection}</p>
                      </div>
                      <select aria-label={`Status of ${a.customerName}`} value={a.status} disabled={updatingId === a.id} onChange={(e) => changeStatus(a, e.target.value as AppointmentStatus)} className={`form-input form-select min-h-10 py-1.5 text-sm font-semibold ${statusOf(a.status).tone}`}>
                        {STATUS.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
                      </select>
                      <a href={whatsAppUrl(a)} target="_blank" rel="noopener noreferrer" className="btn-quiet justify-center" aria-label={`Message ${a.customerName} on WhatsApp`}>
                        <MessageCircle size={16} aria-hidden className="text-[#128C4B]" /> WhatsApp
                      </a>
                    </div>
                    {open && (
                      <div id={`details-${a.id}`} className="grid gap-6 px-4 pb-5 pt-1 lg:pl-[2.9rem] lg:grid-cols-2">
                        <dl className="text-sm grid grid-cols-[8rem_1fr] gap-x-4 gap-y-2 content-start">
                          {(
                            [
                              ["Collection", a.collection],
                              ["Piece", a.interestedPiece],
                              ["Email", a.email],
                              ["Message", a.message],
                              ["Received", new Date(a.createdAt).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })],
                            ] as const
                          ).map(([k, v]) => v && (
                            <div key={k} className="contents">
                              <dt className="text-text-secondary">{k}</dt>
                              <dd className="whitespace-pre-wrap [overflow-wrap:anywhere]">{v}</dd>
                            </div>
                          ))}
                        </dl>
                        <Notes appointment={a} onSaved={replace} />
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {items.length < total && (
            <div className="text-center mt-5">
              <button type="button" className="btn-outline btn-sm" disabled={state === "more"} onClick={() => load(page + 1)}>
                {state === "more" ? "Loading..." : `Show more (${total - items.length} left)`}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
