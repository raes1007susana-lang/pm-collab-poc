'use client';

import { useEffect, useRef, useState } from 'react';
import { IconChev } from '@/components/Icons';
import { avatarColorFor } from '@/lib/dates';
import type { AssigneeOption } from '@/lib/types';

interface MultiAssigneePickerProps {
  taskId: string;
  assignees: AssigneeOption[];
  selectedIds: string[];
  disabled?: boolean;
  testIdPrefix?: string;
  onChange: (nextIds: string[]) => void;
}

export function MultiAssigneePicker({
  taskId,
  assignees,
  selectedIds,
  disabled = false,
  testIdPrefix = 'plan-task-assignee',
  onChange,
}: MultiAssigneePickerProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const selectedSet = new Set(selectedIds);
  const selectedNames = assignees
    .filter((a) => selectedSet.has(a.id))
    .map((a) => a.display_name);

  const label = selectedNames.length > 0 ? selectedNames.join('、') : '未分配';

  const toggleMember = (memberId: string) => {
    if (selectedSet.has(memberId)) {
      onChange(selectedIds.filter((id) => id !== memberId));
    } else {
      onChange([...selectedIds, memberId]);
    }
  };

  return (
    <div ref={rootRef} className="mpick">
      <button
        type="button"
        className={`fi sm mpick-btn ${selectedNames.length === 0 ? 'empty' : ''}`}
        data-testid={`${testIdPrefix}-${taskId}`}
        aria-expanded={open}
        aria-haspopup="listbox"
        disabled={disabled}
        title={label}
        onClick={() => setOpen((prev) => !prev)}
      >
        <span className="mpick-lbl">{label}</span>
        <span className="mpick-chev" aria-hidden="true">
          <IconChev />
        </span>
      </button>

      {open && (
        <div
          className="mpick-menu"
          role="listbox"
          aria-multiselectable="true"
          data-testid={`${testIdPrefix}-menu-${taskId}`}
        >
          <div className="mpick-menu-head">
            <span>勾選負責人（可複選）</span>
            {selectedIds.length > 0 && (
              <button
                type="button"
                className="link"
                style={{ padding: 0, fontSize: 12 }}
                onClick={() => onChange([])}
              >
                清除
              </button>
            )}
          </div>
          {assignees.length === 0 ? (
            <div className="mpick-empty">尚未新增團隊成員</div>
          ) : (
            <div className="mpick-list">
              {assignees.map((m, idx) => {
                const checked = selectedSet.has(m.id);
                return (
                  <label
                    key={m.id}
                    className={`mpick-opt ${checked ? 'checked' : ''}`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      data-testid={`${testIdPrefix}-opt-${taskId}-${m.id}`}
                      onChange={() => toggleMember(m.id)}
                    />
                    <span
                      className="av sm"
                      style={{ background: avatarColorFor(m.id, idx) }}
                    >
                      {(m.display_name || '?')[0]}
                    </span>
                    <span className="mpick-name">{m.display_name}</span>
                    {(m.specialty || m.role === 'pm') && (
                      <span className="mpick-role">
                        {m.specialty || 'PM'}
                      </span>
                    )}
                  </label>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
