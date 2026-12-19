import { SOCIAL_LINKS, type SocialLink } from "./social";

// Icon-only follow links for MTS on Instagram + Facebook (Dec 19).
// Inline SVGs drawn in the same stroke style as the site's Lucide icons;
// no text, opens in a new tab.
function SocialIcon({ kind }: { kind: SocialLink["key"] }) {
  if (kind === "instagram") {
    return (
      <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <rect width="20" height="20" x="2" y="2" rx="5" ry="5" />
        <path d="M16 11.37A4 4 0 1 1 12.63 8 4 4 0 0 1 16 11.37z" />
        <line x1="17.5" x2="17.51" y1="6.5" y2="6.5" />
      </svg>
    );
  }
  return (
    <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M18 2h-3a5 5 0 0 0-5 5v3H7v4h3v8h4v-8h3l1-4h-4V7a1 1 0 0 1 1-1h3z" />
    </svg>
  );
}

export function SocialLinks({ className = "" }: { className?: string }) {
  return (
    <div className={`flex items-center gap-1.5 ${className}`}>
      {SOCIAL_LINKS.map((s) => (
        <a
          key={s.key}
          href={s.href}
          target="_blank"
          rel="noreferrer"
          aria-label={s.label}
          title={s.label}
          className="inline-flex items-center justify-center rounded-full p-2 text-[var(--dim)] transition-colors hover:text-[#f7b955]"
          style={{ boxShadow: "inset 0 0 0 1px rgba(255,255,255,0.08)", background: "rgba(255,255,255,0.03)" }}
        >
          <SocialIcon kind={s.key} />
        </a>
      ))}
    </div>
  );
}
