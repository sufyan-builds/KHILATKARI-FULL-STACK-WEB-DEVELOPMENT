import { useEffect, useState } from "react";
import { MessageCircle } from "lucide-react";
import { WHATSAPP_URL, BRAND } from "../../data/constants";

interface WhatsAppButtonProps {
  message?: string;
}

export default function WhatsAppButton({ message }: WhatsAppButtonProps) {
  const url = message ? WHATSAPP_URL(message) : WHATSAPP_URL("Hello! I'd like to book an appointment with KhilatKari.");

  // Steps aside while someone reads down the page, so it never sits on text or buttons. It returns on the first
  // scroll up and at the end of the page. The WhatsApp icon in the header stays visible all the time.
  const [away, setAway] = useState(false);
  useEffect(() => {
    let last = window.scrollY;
    const onScroll = () => {
      const y = window.scrollY;
      const atEnd = y + window.innerHeight >= document.documentElement.scrollHeight - 8;
      if (y < 40 || atEnd) setAway(false);
      else if (Math.abs(y - last) < 8) return;
      else setAway(y > last);
      last = y;
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  return (
    <aside aria-label="WhatsApp Consultation" className={`fixed float-safe z-40 flex items-center group pointer-events-none transition-[opacity,translate] duration-300 focus-within:opacity-100 focus-within:translate-y-0 ${away ? "opacity-0 translate-y-4" : ""}`}>
      <span className="mr-3 px-3 py-1.5 bg-[#1C1814] text-[#FAF8F5] text-xs font-medium tracking-wider shadow-lg rounded-sm opacity-0 group-hover:opacity-100 transition-opacity duration-300 pointer-events-none hidden sm:inline-block">
        Chat with Stylist
      </span>
      <a
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={`Chat with KhilatKari on WhatsApp (${BRAND.whatsappDisplay})`}
        className={`${away ? "" : "pointer-events-auto"} w-12 h-12 bg-[#25D366] hover:bg-[#20bd5a] text-white rounded-full flex items-center justify-center shadow-xl hover:scale-105 active:scale-95 transition-all duration-300`}
      >
        <MessageCircle size={24} className="fill-white/20" />
      </a>
    </aside>
  );
}
