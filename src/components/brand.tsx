/**
 * The Ayn (أَيْنَ) mark.
 *
 * Ayn — أَيْنَ — is the Arabic word for "where". The mark is a gold bookmark
 * ribbon resting on an open book (you are here), and the emblem sets the name
 * itself, أَيْنَ, in Amiri Quran.
 */
export function AynMark({ size = 32, className }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 48 48"
      fill="none"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      <path d="M19 4h10v18l-5-4.6L19 22z" fill="var(--gold)" />
      <path
        d="M5 31c6.6-4.2 13.4-2.2 19 4 5.6-6.2 12.4-8.2 19-4"
        stroke="currentColor"
        strokeWidth="4.4"
      />
      <path
        d="M8.5 38.5c5.4-3 10.6-1.6 15.5 3 4.9-4.6 10.1-6 15.5-3"
        stroke="currentColor"
        strokeWidth="2.6"
        opacity=".55"
      />
    </svg>
  );
}

export function Emblem() {
  return (
    <div className="emblem" lang="ar" dir="rtl">
      <span className="emblem-ar" lang="ar" dir="rtl">
        أَيْنَ
      </span>
    </div>
  );
}

/** The wordmark: ayn with its Arabic name beside it. */
export function Wordmark() {
  return (
    <span>
      ayn<span className="brand-ar" lang="ar" dir="rtl">أَيْنَ</span>
    </span>
  );
}
