// MTS social follow links (Dec 19): single source for the header/footer
// icon links so the URLs can never drift between placements.
export interface SocialLink {
  key: "instagram" | "facebook";
  label: string;
  href: string;
}

export const SOCIAL_LINKS: SocialLink[] = [
  { key: "instagram", label: "Follow MTS on Instagram", href: "https://www.instagram.com/mts.halal" },
  { key: "facebook", label: "Follow MTS on Facebook", href: "https://www.facebook.com/profile.php?id=61597472174019" },
];
