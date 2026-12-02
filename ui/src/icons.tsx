// Status icons: one 14px circle family whose fill encodes progress through the pipeline (see ui/DESIGN.md).
import type { Status } from "../../src/types";

const pie = (frac: number) => {
  const a = 2 * Math.PI * frac - Math.PI / 2;
  return `M7 7 L7 3 A4 4 0 ${frac > 0.5 ? 1 : 0} 1 ${7 + 4 * Math.cos(a)} ${7 + 4 * Math.sin(a)} Z`;
};

export function StatusIcon({ status, size = 14 }: { status: Status; size?: number }) {
  const ring = <circle cx="7" cy="7" r="6" fill="none" stroke="currentColor" strokeWidth="1.5" />;
  const body = {
    suggested: <circle cx="7" cy="7" r="6" fill="none" stroke="currentColor" strokeWidth="1.5" strokeDasharray="2.4 2.3" />,
    applied: (
      <>
        {ring}
        <path d={pie(1 / 3)} fill="currentColor" />
      </>
    ),
    interviewing: (
      <>
        {ring}
        <path d={pie(2 / 3)} fill="currentColor" />
      </>
    ),
    offer: (
      <>
        <circle cx="7" cy="7" r="7" fill="currentColor" />
        <path d="M4 7.2 6.1 9.2 10 5" fill="none" stroke="var(--panel)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
      </>
    ),
    skipped: (
      <>
        {ring}
        <path d="M3 11 11 3" stroke="currentColor" strokeWidth="1.5" />
      </>
    ),
    rejected: (
      <>
        <circle cx="7" cy="7" r="7" fill="currentColor" />
        <path d="M4.6 4.6 9.4 9.4M9.4 4.6 4.6 9.4" stroke="var(--panel)" strokeWidth="1.6" strokeLinecap="round" />
      </>
    ),
    withdrawn: (
      <>
        {ring}
        <path d="M4.8 4.8 9.2 9.2M9.2 4.8 4.8 9.2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      </>
    ),
    ghosted: (
      <>
        {ring}
        <path d="M7 4v3.2l2 1.3" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      </>
    ),
  }[status];
  return (
    <svg className={`si s-${status}`} width={size} height={size} viewBox="0 0 14 14" aria-label={status} role="img">
      {body}
    </svg>
  );
}

/** Small neutral glyphs for views without a single status. */
export function ViewIcon({ kind }: { kind: "fresh" | "all" }) {
  return (
    <svg className="si" width="14" height="14" viewBox="0 0 14 14" aria-hidden>
      {kind === "fresh" ? (
        <path
          d="M7 1.5v3M7 9.5v3M1.5 7h3M9.5 7h3M3.2 3.2l1.6 1.6M9.2 9.2l1.6 1.6M10.8 3.2 9.2 4.8M4.8 9.2l-1.6 1.6"
          stroke="currentColor"
          strokeWidth="1.4"
          strokeLinecap="round"
        />
      ) : (
        <path d="M2 3.5h10M2 7h10M2 10.5h10" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      )}
    </svg>
  );
}

// Brand mark: a pickaxe (prospecting), drawn in the same stroke style as the status icons.
export function PickaxeIcon({ size = 16 }: { size?: number }) {
  return (
    <svg
      className="brand-icon"
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M4 2.5Q12.5 3.5 13.5 12" />
      <path d="M10.6 5.4 2.5 13.5" />
    </svg>
  );
}
