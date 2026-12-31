import React from 'react';

interface EmptyStateCardProps {
  title: string;
  description: string;
  icon?: 'folder' | 'search' | 'checklist' | 'sparkles';
  actions?: React.ReactNode;
  compact?: boolean;
  testId?: string;
}

export function EmptyStateCard({
  title,
  description,
  icon = 'checklist',
  actions,
  compact = false,
  testId,
}: EmptyStateCardProps) {
  return (
    <div
      className={`mu-empty-state${compact ? ' compact' : ''}`}
      data-testid={testId}
    >
      <span className="mu-empty-mark" aria-hidden="true">
        {icon === 'folder' && (
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" />
            <path d="M12 10v6" />
            <path d="M9 13h6" />
          </svg>
        )}
        {icon === 'search' && (
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="11" cy="11" r="8" />
            <path d="m21 21-4.3-4.3" />
            <path d="M8.5 11h5" />
          </svg>
        )}
        {icon === 'checklist' && (
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <rect width="18" height="18" x="3" y="3" rx="3" />
            <path d="m8.5 12 2.2 2.2L15.5 9.5" />
          </svg>
        )}
        {icon === 'sparkles' && (
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z" />
          </svg>
        )}
      </span>
      <h3 className="mu-empty-title">{title}</h3>
      <p className="mu-empty-desc">{description}</p>
      {actions && <div className="mu-empty-actions">{actions}</div>}
    </div>
  );
}
