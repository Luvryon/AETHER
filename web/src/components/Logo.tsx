/** A tombstone with a ghost cut into it. */
export function LogoMark({ className = "logo-mark" }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 34 38" aria-hidden="true">
      <path d="M2 37V15a15 15 0 0 1 30 0v22z" fill="#17121d" stroke="#efe6d4" strokeWidth="1.6" />
      <path d="M9 31V18a8 8 0 0 1 16 0v13l-2.7-2.2L20 31l-3-2.2L14 31l-2.7-2.2z" fill="#efe6d4" />
      <circle cx="14" cy="18" r="1.7" fill="#0d0a10" />
      <circle cx="20" cy="18" r="1.7" fill="#0d0a10" />
    </svg>
  );
}
