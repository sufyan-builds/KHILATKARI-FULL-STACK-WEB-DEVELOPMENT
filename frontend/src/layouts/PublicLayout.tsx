import { Suspense, useEffect } from "react";
import { Outlet, useLocation } from "react-router-dom";
import ErrorBoundary from "../components/ui/ErrorBoundary";
import Navbar from "../components/layout/Navbar";
import Footer from "../components/layout/Footer";
import WhatsAppButton from "../components/ui/WhatsAppButton";
import { scheduleIdleRoutePrefetch } from "../utils/routePrefetch";

export default function PublicLayout() {
  const { pathname } = useLocation();

  useEffect(() => {
    return scheduleIdleRoutePrefetch();
  }, []);

  return (
    <div className="min-h-screen flex flex-col">
      <Navbar />
      <main className="flex-1 pt-16 md:pt-20">
        {/* Navigation and footer stay in place while a page loads or if it fails */}
        <ErrorBoundary resetKey={pathname}>
          <Suspense fallback={<div className="min-h-screen" aria-busy="true" />}>
            <Outlet />
          </Suspense>
        </ErrorBoundary>
      </main>
      <Footer />
      <WhatsAppButton />
    </div>
  );
}
