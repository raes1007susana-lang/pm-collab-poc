'use client';

import {
  getMemberAvatarMark,
  resolveMemberDisplayName,
  stableMemberThemeIndex,
  type AssigneeOption,
} from '@/lib/types';

export const MEMBER_AVATAR_THEMES: Array<{
  name: string;
  color: string;
  background: string;
}> = [
  { name: 'me', color: '#184f89', background: '#d4e7ff' },
  { name: 'pine', color: '#155f50', background: '#c6eddf' },
  { name: 'iris', color: '#613e94', background: '#e6d9ff' },
  { name: 'amber', color: '#814006', background: '#ffe0bb' },
  { name: 'pink', color: '#902e55', background: '#f9d5e1' },
];

export function getMemberTheme(memberId: string, isSelf: boolean) {
  if (isSelf) return MEMBER_AVATAR_THEMES[0];
  // Strictly keyed by memberId hash (offset by +1 into pine/iris/amber/pink/me)
  const idx = stableMemberThemeIndex(memberId);
  return MEMBER_AVATAR_THEMES[idx === 0 ? 1 : idx];
}

export interface MemberAvatarProps {
  member: Pick<AssigneeOption, 'id' | 'display_name' | 'role' | 'email'>;
  actorMemberId?: string;
  isPmActor?: boolean;
  memberNicknames?: Record<string, string>;
  size?: 'sm' | 'md';
}

export function MemberAvatar({
  member,
  actorMemberId,
  isPmActor,
  memberNicknames,
  size = 'md',
}: MemberAvatarProps) {
  const isSelf =
    (actorMemberId && member.id === actorMemberId) ||
    Boolean(isPmActor && member.role === 'pm');
  const theme = getMemberTheme(member.id, isSelf);
  const mark = getMemberAvatarMark(member, memberNicknames);

  return (
    <span
      aria-hidden="true"
      className={`pm-face ${size === 'sm' ? 'sm' : ''} ${isSelf ? 'me' : theme.name}`}
      style={{
        color: theme.color,
        backgroundColor: theme.background,
      }}
      data-member-id={member.id}
    >
      {isSelf ? (
        <>
          <span className="pm-self-id">我</span>
          <span className="pm-self-mark">{mark === '?' ? '我' : mark}</span>
        </>
      ) : (
        mark
      )}
    </span>
  );
}

export interface MemberAvatarStackProps {
  members: Array<Pick<AssigneeOption, 'id' | 'display_name' | 'role' | 'email'>>;
  actorMemberId?: string;
  isPmActor?: boolean;
  memberNicknames?: Record<string, string>;
  maxVisible?: number;
  size?: 'sm' | 'md';
  showNames?: boolean;
  fallbackText?: string;
}

export function MemberAvatarStack({
  members,
  actorMemberId,
  isPmActor,
  memberNicknames,
  maxVisible = 2,
  size = 'md',
  showNames = true,
  fallbackText = '未分配',
}: MemberAvatarStackProps) {
  const visible = members.slice(0, maxVisible);
  const extraCount = members.length - visible.length;

  const displayNames = members.map((m) =>
    resolveMemberDisplayName(m, { actorMemberId, isPmActor, memberNicknames })
  );
  const fullNamesLabel =
    members.length > 0 ? displayNames.join('、') : fallbackText;
  const compactLabel =
    members.length > 1
      ? `${members.length} 人`
      : members.length === 1
        ? displayNames[0]
        : fallbackText;

  return (
    <span
      className={`pm-assignee-wrap ${members.length === 0 ? 'free' : ''}`}
      title={fullNamesLabel}
    >
      <span className="pm-stack" aria-hidden="true">
        {members.length === 0 ? (
          <span className={`pm-face none ${size === 'sm' ? 'sm' : ''}`}>＋</span>
        ) : (
          <>
            {visible.map((m) => (
              <MemberAvatar
                key={m.id}
                member={m}
                actorMemberId={actorMemberId}
                isPmActor={isPmActor}
                memberNicknames={memberNicknames}
                size={size}
              />
            ))}
            {extraCount > 0 && (
              <span className={`pm-face extra ${size === 'sm' ? 'sm' : ''}`}>
                +{extraCount}
              </span>
            )}
          </>
        )}
      </span>
      {showNames && (
        <span className="pm-who-name">{compactLabel}</span>
      )}
    </span>
  );
}
