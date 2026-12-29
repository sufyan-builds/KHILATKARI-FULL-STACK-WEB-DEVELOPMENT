import { useEffect, useRef, useState } from "react";
import { Outlet, NavLink, useNavigate, Link, useLocation, Navigate } from "react-router-dom";
import { CalendarDays, ExternalLink, Images, Layers, LayoutDashboard, LogOut, Menu, Shirt, Sliders, UserRound, X } from "lucide-react";
import { authService } from "../services/auth";
import { AdminFeedback } from "../components/admin/feedback";
import Logo from "../components/ui/Logo";

const GROUPS = [
  {
    title: "Today",
    items: [
      { to: "/admin", label: "Dashboard", icon: LayoutDashboard, end: true },
      { to: "/admin/appointments", label: "Appointments", icon: CalendarDays },
    ],
  },
  {
    title: "Boutique",
    items: [
      { to: "/admin/products", label: "Products", icon: Shirt },
      { to: "/admin/categories", label: "Categories", icon: Layers },
    ],
  },
  {
    title: "Website",
    items: [
      { to: "/admin/visuals", label: "Pages and visuals", icon: Sliders },
      { to: "/admin/media", label: "Media library", icon: Images },
    ],
  },
];

export default function AdminLayout() {
  const navigate = useNavigate();
  const location = useLocation();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [session, setSession] = useState<"checking" | "in" | "out" | "error">(() =>
    authService.isAuthenticated() ? "in" : "checking"
  );
  const [logoutError, setLogoutError] = useState(false);
  const [pending, setPending] = useState(0);
  const menuButton = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const username = authService.getUsername();

  // The number of requests waiting, refreshed as the admin moves between pages
  useEffect(() => {
    if (session !== "in") return;
    let gone = false;
    authService
      .getStats()
      .then((r) => !gone && setPending(r.data?.pendingAppointments ?? 0))
      .catch(() => {}); // only a hint; the pages report their own errors
    return () => {
      gone = true;
    };
  }, [session, location.pathname]);

  useEffect(() => {
    if (!mobileOpen) return;
    const opener = menuButton.current;
    closeButton.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setMobileOpen(false);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      opener?.focus();
    };
  }, [mobileOpen]);

  // After a page reload only the server knows whether the HttpOnly session cookie is still valid
  useEffect(() => {
    if (session !== "checking") return;
    let cancelled = false;
    authService
      .restore()
      .then((s) => !cancelled && setSession(s ? "in" : "out"))
      .catch(() => !cancelled && setSession("error"));
    return () => {
      cancelled = true;
    };
  }, [session]);

  // Must call all hooks before any early return (Rules of Hooks)
  useEffect(() => {
    setMobileOpen(false);
  }, [location]);

  // Synchronous route guard to prevent unauthenticated layout/content flash
  if (session === "checking" || session === "error") {
    return (
      <div className="min-h-screen bg-[#F7F5F0] flex items-center justify-center p-6 text-center text-sm text-[#6B5B4E]">
        {session === "checking" ? (
          <p role="status">Checking your session...</p>
        ) : (
          <div role="alert">
            <p className="mb-4">The server could not be reached. Please check your connection.</p>
            <button type="button" className="btn-primary" onClick={() => setSession("checking")}>
              Try again
            </button>
          </div>
        )}
      </div>
    );
  }
  if (session === "out") {
    return <Navigate to="/admin/login" replace state={{ from: location }} />;
  }

  const handleLogout = async () => {
    setLogoutError(false);
    try {
      await authService.logout();
      navigate("/admin/login");
    } catch {
      setLogoutError(true); // still signed in: say so instead of pretending otherwise
    }
  };


  const sidebar = (
    <>
      <Link to="/admin" className="flex items-center gap-3 px-3 pb-4">
        <Logo className="w-11 h-11" eager />
        <span className="font-display text-xl text-gold-light">KhilatKari</span>
      </Link>
      <nav aria-label="Administration" className="grid gap-3">
        {GROUPS.map((group) => (
          <div key={group.title}>
            <p className="px-3.5 pb-1 text-[0.8125rem] text-[#B5A596]">{group.title}</p>
            {group.items.map(({ to, label, icon: Icon, end }) => (
              <NavLink key={to} to={to} end={end} className="side-link">
                <Icon size={18} aria-hidden />
                {label}
                {to === "/admin/appointments" && pending > 0 && (
                  <span className="side-count" title={`${pending} pending`}>
                    {pending}
                    <span className="sr-only"> pending</span>
                  </span>
                )}
              </NavLink>
            ))}
          </div>
        ))}
      </nav>
      <div className="mt-auto pt-3 border-t border-choc">
        <NavLink to="/admin/account" className="side-link">
          <UserRound size={18} aria-hidden />
          <span className="truncate">{username}</span>
          <span className="sr-only">, my account</span>
        </NavLink>
        <Link to="/" target="_blank" rel="noopener noreferrer" className="side-link">
          <ExternalLink size={18} aria-hidden /> View website
        </Link>
        <button type="button" onClick={handleLogout} className="side-link w-full cursor-pointer">
          <LogOut size={18} aria-hidden /> Sign out
        </button>
      </div>
    </>
  );

  return (
    <div className="admin-area safe-x min-h-screen bg-ivory lg:grid lg:grid-cols-[14rem_minmax(0,1fr)]">
      <a href="#admin-main" className="skip-link">Skip to content</a>
      {logoutError && (
        <p role="alert" className="fixed top-0 inset-x-0 z-50 bg-danger text-white text-center text-sm p-3">
          Sign-out did not reach the server, so you are still signed in. Please try again.
        </p>
      )}

      <aside className="on-dark hidden lg:flex sticky top-0 h-dvh overflow-y-auto flex-col bg-choc-deep px-2.5 py-4">{sidebar}</aside>

      {mobileOpen && (
        <div className="on-dark fixed inset-0 z-50 flex lg:hidden" role="dialog" aria-modal="true" aria-label="Menu">
          <div className="relative w-72 max-w-[85vw] overflow-y-auto flex flex-col bg-choc-deep pr-3 pl-[max(0.75rem,env(safe-area-inset-left))] pt-6 pb-[calc(1.5rem+env(safe-area-inset-bottom))]">
            <button ref={closeButton} type="button" onClick={() => setMobileOpen(false)} className="icon-btn absolute right-2 top-2 text-white" aria-label="Close menu">
              <X size={20} />
            </button>
            {sidebar}
          </div>
          <button type="button" tabIndex={-1} aria-hidden className="flex-1 bg-text-primary/60" onClick={() => setMobileOpen(false)} />
        </div>
      )}

      <div className="min-w-0">
        <header className="lg:hidden sticky top-0 z-30 h-14 bg-white border-b border-border flex items-center gap-3 px-4">
          <button ref={menuButton} type="button" onClick={() => setMobileOpen(true)} className="icon-btn" aria-label="Open menu" aria-expanded={mobileOpen}>
            <Menu size={22} />
          </button>
          <Logo className="w-9 h-9" eager />
          <span className="font-display text-lg">KhilatKari</span>
        </header>
        <main id="admin-main" tabIndex={-1} className="p-4 sm:p-6 max-lg:pb-20 lg:px-8 lg:py-6 outline-none">
          <Outlet />
        </main>
      </div>
      <AdminFeedback />
    </div>
  );
}
