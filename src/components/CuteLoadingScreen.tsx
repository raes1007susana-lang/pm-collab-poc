import React from 'react';

interface CuteLoadingScreenProps {
  title?: string;
  subtitle?: string;
  compact?: boolean;
}

export function CuteLoadingScreen({
  title = '載入中...',
  subtitle = '正在把任務、時程與團隊夥伴整理好',
  compact = false,
}: CuteLoadingScreenProps) {
  return (
    <div
      className={`cute-loading-wrap${compact ? ' compact' : ''}`}
      role="status"
      aria-live="polite"
      data-testid="cute-loading-screen"
    >
      <div className="cute-loading-card">
        <div className="cute-buddy-stage" aria-hidden="true">
          <span className="cute-float-badge b1">✓</span>
          <span className="cute-float-badge b2">✦</span>
          <svg
            className="cute-buddy-svg"
            viewBox="0 0 120 120"
            fill="none"
            xmlns="http://www.w3.org/2000/svg"
          >
            {/* Soft aura circle */}
            <circle cx="60" cy="62" r="46" fill="#eef4fa" />

            {/* Little floating pencil on the right */}
            <g className="cute-buddy-pencil">
              <rect
                x="88"
                y="34"
                width="10"
                height="34"
                rx="4"
                transform="rotate(14 88 34)"
                fill="#fbbf24"
                stroke="#1b2838"
                strokeWidth="2.5"
              />
              <path
                d="M83 68l-2 9 7-4z"
                fill="#fde68a"
                stroke="#1b2838"
                strokeWidth="2"
                strokeLinejoin="round"
              />
            </g>

            {/* Clipboard body */}
            <rect
              x="28"
              y="26"
              width="60"
              height="70"
              rx="15"
              fill="#ffffff"
              stroke="#1b2838"
              strokeWidth="3"
            />
            {/* Top clip */}
            <rect
              x="44"
              y="18"
              width="28"
              height="13"
              rx="6.5"
              fill="#2b7a6b"
              stroke="#1b2838"
              strokeWidth="2.5"
            />
            <circle cx="58" cy="24.5" r="2.2" fill="#ffffff" />

            {/* Happy eyes (with gentle blink animation) */}
            <g className="cute-buddy-eyes">
              <circle cx="47" cy="49" r="3.4" fill="#1b2838" />
              <circle cx="48.2" cy="47.8" r="1.1" fill="#ffffff" />
              <circle cx="69" cy="49" r="3.4" fill="#1b2838" />
              <circle cx="70.2" cy="47.8" r="1.1" fill="#ffffff" />
            </g>
            {/* Rosy cheeks */}
            <ellipse cx="40" cy="54.5" rx="4.2" ry="2.4" fill="#fda4af" opacity="0.7" />
            <ellipse cx="76" cy="54.5" rx="4.2" ry="2.4" fill="#fda4af" opacity="0.7" />
            {/* Cute smile */}
            <path
              d="M52.5 54.5c2 3 9 3 11 0"
              stroke="#1b2838"
              strokeWidth="2.5"
              strokeLinecap="round"
            />

            {/* Mini checklist lines inside clipboard */}
            <rect x="38" y="66" width="8" height="8" rx="2.5" fill="#d1fae5" stroke="#2b7a6b" strokeWidth="2" />
            <path d="M40.3 70.1l1.5 1.5 3-3" stroke="#2b7a6b" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
            <rect className="cute-line-1" x="50" y="68" width="26" height="4.5" rx="2.25" fill="#cbd5e1" />

            <rect x="38" y="79" width="8" height="8" rx="2.5" fill="#e0f2fe" stroke="#3c5875" strokeWidth="2" />
            <rect className="cute-line-2" x="50" y="81" width="20" height="4.5" rx="2.25" fill="#dbe5f0" />
          </svg>
          <div className="cute-buddy-shadow" />
        </div>

        <p className="cute-loading-title">{title}</p>
        <p className="cute-loading-sub">{subtitle}</p>
        <div className="cute-loading-dots" aria-hidden="true">
          <span />
          <span />
          <span />
        </div>
      </div>
    </div>
  );
}
