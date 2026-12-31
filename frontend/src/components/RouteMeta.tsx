import { useEffect } from "react";
import { useLocation } from "react-router-dom";
import { ADMIN_META, NOT_FOUND_META, PUBLIC_ROUTES, type RouteMeta as Meta } from "../data/routeMeta";

/**
 * Applies a title and description. The Worker already sends the right ones in the first HTML response;
 * this keeps them correct when the visitor moves between pages without a reload.
 */
export function applyMeta(meta: Meta) {
  document.title = meta.title;
  document.querySelector('meta[name="description"]')?.setAttribute("content", meta.description);
}

export default function RouteMeta() {
  const { pathname } = useLocation();

  useEffect(() => {
    const canonical = document.querySelector<HTMLLinkElement>('link[rel="canonical"]');
    if (canonical) canonical.href = new URL(pathname, canonical.href).href;
    if (pathname.startsWith("/products/")) return; // ProductDetailPage sets it once the product is loaded
    applyMeta(pathname.startsWith("/admin") ? ADMIN_META : PUBLIC_ROUTES[pathname] || NOT_FOUND_META);
  }, [pathname]);

  return null;
}
