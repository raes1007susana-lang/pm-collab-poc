'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { IconChev } from '@/components/Icons';
import { MemberAvatar, MemberAvatarStack } from '@/components/MemberIdentity';
import { resolveMemberDisplayName, type AssigneeOption } from '@/lib/types';

interface MultiAssigneePickerProps {
  taskId: string;
  assignees: AssigneeOption[];
  selectedIds: string[];
  actorMemberId?: string;
  isPmActor?: boolean;
  memberNicknames?: Record<string, string>;
  disabled?: boolean;
  testIdPrefix?: string;
  onChange: (nextIds: string[]) => void;
  onUpdateNickname?: (memberId: string, nickname: string) => void;
}

export function MultiAssigneePicker({
  taskId,
  assignees,
  selectedIds,
  actorMemberId,
  isPmActor,
  memberNicknames,
  disabled = false,
  testIdPrefix = 'plan-task-assignee',
  onChange,
  onUpdateNickname,
}: MultiAssigneePickerProps) {
  const [open, setOpen] = useState(false);
  const [memberSearch, setMemberSearch] = useState('');
  const [inspectMemberId, setInspectMemberId] = useState<string>('');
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
  const selectedMembers = useMemo(
    () => assignees.filter((a) => selectedSet.has(a.id)),
    [assignees, selectedSet]
  );

  const filteredAssignees = useMemo(() => {
    const q = memberSearch.trim().toLowerCase();
    if (!q) return assignees;
    return assignees.filter((m) => {
      const label = resolveMemberDisplayName(m, {
        actorMemberId,
        isPmActor,
        memberNicknames,
      }).toLowerCase();
      const email = (m.email || '').toLowerCase();
      const spec = (m.specialty || '').toLowerCase();
      return (
        label.includes(q) ||
        m.display_name.toLowerCase().includes(q) ||
        email.includes(q) ||
        spec.includes(q)
      );
    });
  }, [actorMemberId, assignees, isPmActor, memberNicknames, memberSearch]);

  const activeProfile = useMemo(
    () =>
      assignees.find((a) => a.id === inspectMemberId) ??
      selectedMembers[0] ??
      assignees[0] ??
      null,
    [assignees, inspectMemberId, selectedMembers]
  );

  const toggleMember = (memberId: string) => {
    if (selectedSet.has(memberId)) {
      onChange(selectedIds.filter((id) => id !== memberId));
    } else {
      onChange([...selectedIds, memberId]);
      setInspectMemberId(memberId);
    }
  };

  return (
    <div ref={rootRef} className="mpick">
      <button
        type="button"
        className={`fi sm mpick-btn ${selectedMembers.length === 0 ? 'empty' : ''}`}
        data-testid={`${testIdPrefix}-${taskId}`}
        aria-expanded={open}
        aria-haspopup="listbox"
        disabled={disabled}
        onClick={() => setOpen((prev) => !prev)}
      >
        <span className="mpick-lbl">
          <MemberAvatarStack
            members={selectedMembers}
            actorMemberId={actorMemberId}
            isPmActor={isPmActor}
            memberNicknames={memberNicknames}
            size="sm"
            showNames
          />
        </span>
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
                未分配
              </button>
            )}
          </div>

          {assignees.length > 3 && (
            <div style={{ padding: '4px 6px 6px' }}>
              <input
                type="text"
                className="fi sm"
                value={memberSearch}
                placeholder="搜尋姓名、暱稱或信箱..."
                onChange={(e) => setMemberSearch(e.target.value)}
              />
            </div>
          )}

          {filteredAssignees.length === 0 ? (
            <div className="mpick-empty">找不到符合的成員</div>
          ) : (
            <div className="mpick-list">
              {filteredAssignees.map((m) => {
                const checked = selectedSet.has(m.id);
                const resolvedName = resolveMemberDisplayName(m, {
                  actorMemberId,
                  isPmActor,
                  memberNicknames,
                });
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
                    <MemberAvatar
                      member={m}
                      actorMemberId={actorMemberId}
                      isPmActor={isPmActor}
                      memberNicknames={memberNicknames}
                      size="sm"
                    />
                    <span className="mpick-name">{resolvedName}</span>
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

          {activeProfile && (onUpdateNickname || activeProfile.email) && (
            <div className="mpick-profile">
              <div className="mpick-profile-row">
                <strong>
                  {resolveMemberDisplayName(activeProfile, {
                    actorMemberId,
                    isPmActor,
                    memberNicknames,
                  })}
                </strong>
                {assignees.length > 1 && (
                  <button
                    type="button"
                    className="link"
                    style={{ fontSize: 11.5, padding: 0 }}
                    onClick={() => {
                      const curIdx = assignees.findIndex(
                        (a) => a.id === activeProfile.id
                      );
                      setInspectMemberId(
                        assignees[(curIdx + 1) % assignees.length].id
                      );
                    }}
                  >
                    查看其他成員
                  </button>
                )}
              </div>
              {activeProfile.email && (
                <div className="mpick-profile-email">{activeProfile.email}</div>
              )}
              {onUpdateNickname &&
                !(
                  (actorMemberId && activeProfile.id === actorMemberId) ||
                  (isPmActor && activeProfile.role === 'pm')
                ) && (
                  <div className="mpick-profile-nick">
                    <label htmlFor={`mp-nick-${taskId}`}>暱稱</label>
                    <input
                      id={`mp-nick-${taskId}`}
                      type="text"
                      className="fi sm"
                      maxLength={20}
                      value={memberNicknames?.[activeProfile.id] ?? ''}
                      placeholder="例如：小庭（留空用短帳號）"
                      onChange={(e) =>
                        onUpdateNickname(activeProfile.id, e.target.value)
                      }
                    />
                  </div>
                )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
