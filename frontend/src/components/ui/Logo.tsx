export default function Logo({ className = "w-12 h-12", eager = false }: { className?: string; eager?: boolean }) {
  return (
    <picture className={`${className} shrink-0 block rounded-full overflow-hidden border border-gold/50 bg-ivory`}>
      <source srcSet="/images/logo-circle.webp" type="image/webp" />
      <img src="/images/logo-circle.png" alt="" className="w-full h-full object-cover" width="192" height="192" loading={eager ? "eager" : "lazy"} decoding="async" />
    </picture>
  );
}
