import { useEffect } from "react";
import { Outlet } from "react-router-dom";
import Navbar from "../components/layout/Navbar";
import Footer from "../components/layout/Footer";
import WhatsAppButton from "../components/ui/WhatsAppButton";
import { scheduleIdleRoutePrefetch } from "../utils/routePrefetch";

export default function PublicLayout() {
  useEffect(() => {
    return scheduleIdleRoutePrefetch();
  }, []);

  return (
    <div className="min-h-screen flex flex-col">
      <a href="#main" className="skip-link">Skip to content</a>
      <Navbar />
      <main id="main" tabIndex={-1} className="outline-none flex-1 pt-(--header-h)">
        <Outlet />
      </main>
      <Footer />
      <WhatsAppButton />
    </div>
  );
}
