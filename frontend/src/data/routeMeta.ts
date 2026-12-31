// Page titles and descriptions. Single source of truth, used by:
//  - the React app, on client-side navigation (components/RouteMeta.tsx)
//  - the Cloudflare Worker, in the first HTML response (cloudflare/src/seo.ts)
// Keep this file free of imports so both builds can use it.

export interface RouteMeta {
  title: string;
  description: string;
}

const BRAND = "KhilatKari";

export const PUBLIC_ROUTES: Record<string, RouteMeta> = {
  "/": {
    title: `${BRAND} — Heritage in Every Stitch`,
    description:
      "Handcrafted South Asian luxury wear: Kamdani, Mukesh, Gota, hand embroidery and bridal pieces, shown at private home appointments in Lahore, Islamabad, Rawalpindi and Peshawar.",
  },
  "/collections": {
    title: `The Collection — ${BRAND}`,
    description:
      "Browse handcrafted Chikankari, Kamdani, Gota & Mukesh, Kashmiri shawls, bridal and traditional wear, then book a private viewing.",
  },
  "/appointments": {
    title: `Book a Private Appointment — ${BRAND}`,
    description:
      "Request a private home viewing of the KhilatKari collection in Lahore, Islamabad, Rawalpindi or Peshawar. We confirm the details with you on WhatsApp.",
  },
  "/about": {
    title: `About — ${BRAND}`,
    description:
      "Why KhilatKari works exclusively by private appointment, and the South Asian needlework traditions behind every piece.",
  },
  "/contact": {
    title: `Contact — ${BRAND}`,
    description: "Reach KhilatKari on WhatsApp or Instagram to ask about a piece or arrange a private appointment.",
  },
};

export const NOT_FOUND_META: RouteMeta = {
  title: `Page Not Found — ${BRAND}`,
  description: "The requested page does not exist or has been moved.",
};

export const ADMIN_META: RouteMeta = { title: `Administration — ${BRAND}`, description: "KhilatKari administration." };

export function productMeta(p: { name: string; description?: string | null; category: string }): RouteMeta {
  const text = (p.description || `${p.name}, a handcrafted ${p.category} piece from ${BRAND}.`).replace(/\s+/g, " ").trim();
  return {
    title: `${p.name} — ${BRAND}`,
    description: text.length > 160 ? `${text.slice(0, 157).trimEnd()}...` : text,
  };
}
