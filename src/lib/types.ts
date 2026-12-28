export type ProgressStatus = 'todo' | 'in_progress' | 'blocked' | 'done';

export interface PlanPhase {
  id: string;
  name: string;
  goal: string;
  s: string; // YYYY-MM-DD or ''
  e: string; // YYYY-MM-DD or ''
}

export interface PlanMilestoneRecord {
  when: string;
  result: '通過' | '需修正';
  note: string;
}

export interface PlanMilestone {
  id: string;
  ph: string; // phase id
  name: string;
  date: string; // YYYY-MM-DD or ''
  st: 'plan' | 'ok' | 'fix';
  expect: string;
  cr: string;
  records: PlanMilestoneRecord[];
}

export type MemberRoleType = 'doer' | 'partner' | 'approver';

export interface GoogleMemberEntry {
  memberId: string;
  email: string;
  displayName: string;
  joinedAt: string;
}

export interface WbsNode {
  id: string;
  title: string;
  done?: boolean;
  subtaskId?: string; // links depth-1 node to PostgreSQL subtasks row when persisted
  children?: WbsNode[];
}

export interface TaskLifecycleState {
  cancelled?: boolean;
  cancelReason?: string;
  trashed?: boolean;
  trashedAt?: string;
  description?: string;
}

export interface ProjectPlanJson {
  phases: PlanPhase[];
  milestones: PlanMilestone[];
  dependencies?: Record<string, string[]>; // taskId -> predecessor taskIds
  taskAssignees?: Record<string, string[]>; // taskId -> memberIds (multi-assignee; falls back to task.assignee_member_id)
  memberRoles?: Record<string, MemberRoleType>; // memberId -> simple collaboration role (誰做事/誰配合/誰驗收)
  memberNicknames?: Record<string, string>; // memberId -> project-local nickname (never alters member ID or color)
  taskStates?: Record<string, TaskLifecycleState>; // taskId -> cancel / trash / description state (backward-compatible)
  wbsNodes?: Record<string, WbsNode[]>; // taskId -> recursive unlimited-depth breakdown nodes
  projectType?: string;
  shareCode?: string; // Permanent Google-auth join share code (e.g. PM-7K3M-9W)
  googleMembers?: Record<string, GoogleMemberEntry>; // auth.users.id -> permanent member binding
}

export interface ProjectRecord {
  id: string;
  name: string;
  purpose: string;
  scope_in: string;
  scope_out: string;
  deliverable: string;
  deadline: string | null; // Independent Project Deadline; null = 無固定期限
  deadline_label: string;
  weekly_goal: string;
  weekly_note: string;
  planned: boolean;
  plan_json: ProjectPlanJson;
  created_at: string;
  updated_at: string;
}

export interface AssigneeOption {
  id: string;
  display_name: string;
  role: 'pm' | 'member';
  specialty: string;
  email?: string;
}

export interface MemberRecord {
  id: string;
  project_id: string;
  display_name: string;
  role: 'pm' | 'member';
  specialty: string;
  created_at: string;
}

export interface InvitationRecord {
  id: string;
  project_id: string;
  member_id: string;
  expires_at: string;
  revoked_at: string | null;
  created_at: string;
}

export interface TaskRecord {
  id: string;
  project_id: string;
  milestone_id: string | null;
  title: string;
  title_version: number;
  start_date: string | null;
  start_date_version: number;
  due_date: string | null;
  due_date_version: number;
  assignee_member_id: string | null;
  assignee_version: number;
  progress_status: ProgressStatus;
  progress_status_version: number;
  progress_note: string;
  progress_note_version: number;
  blocker: string;
  blocker_version: number;
  created_at?: string;
  updated_at: string;
}

export interface SubtaskRecord {
  id: string;
  task_id: string;
  project_id: string;
  title: string;
  completed: boolean;
  completed_version: number;
  updated_at: string;
}

export interface ActorInfo {
  role: 'pm' | 'member';
  displayName: string;
  email?: string;
  memberId?: string;
  projectId: string;
  expiresAt?: string;
}

export interface ProjectSnapshot {
  ok: boolean;
  serverTime: string;
  actor: ActorInfo;
  project: ProjectRecord;
  assignees: AssigneeOption[];
  tasks: TaskRecord[];
  subtasks: SubtaskRecord[];
  members?: MemberRecord[];
  invitations?: InvitationRecord[];
}

export function normalizePlanJson(raw: unknown): ProjectPlanJson {
  if (!raw || typeof raw !== 'object') {
    return { phases: [], milestones: [], dependencies: {}, taskAssignees: {} };
  }
  const obj = raw as Record<string, unknown>;
  const phases: PlanPhase[] = Array.isArray(obj.phases)
    ? obj.phases
        .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
        .map((x) => ({
          id: typeof x.id === 'string' && x.id ? x.id : `ph-${Math.random().toString(36).slice(2, 8)}`,
          name: typeof x.name === 'string' ? x.name : '',
          goal: typeof x.goal === 'string' ? x.goal : '',
          s: typeof x.s === 'string' ? x.s : '',
          e: typeof x.e === 'string' ? x.e : '',
        }))
    : [];

  const milestones: PlanMilestone[] = Array.isArray(obj.milestones)
    ? obj.milestones
        .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
        .map((x) => ({
          id: typeof x.id === 'string' && x.id ? x.id : `ms-${Math.random().toString(36).slice(2, 8)}`,
          ph: typeof x.ph === 'string' ? x.ph : '',
          name: typeof x.name === 'string' ? x.name : '',
          date: typeof x.date === 'string' ? x.date : '',
          st: x.st === 'ok' || x.st === 'fix' ? x.st : 'plan',
          expect: typeof x.expect === 'string' ? x.expect : '',
          cr: typeof x.cr === 'string' ? x.cr : '',
          records: Array.isArray(x.records)
            ? x.records
                .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === 'object'))
                .map((r) => ({
                  when: typeof r.when === 'string' ? r.when : '',
                  result: r.result === '需修正' ? '需修正' : '通過',
                  note: typeof r.note === 'string' ? r.note : '',
                }))
            : [],
        }))
    : [];

  const dependencies: Record<string, string[]> = {};
  if (obj.dependencies && typeof obj.dependencies === 'object' && !Array.isArray(obj.dependencies)) {
    for (const [taskId, preds] of Object.entries(obj.dependencies as Record<string, unknown>)) {
      if (typeof taskId !== 'string' || !taskId.trim()) continue;
      if (Array.isArray(preds)) {
        const clean = Array.from(
          new Set(
            preds.filter(
              (p): p is string => typeof p === 'string' && p.trim().length > 0 && p !== taskId
            )
          )
        );
        if (clean.length > 0) {
          dependencies[taskId] = clean;
        }
      }
    }
  }

  const taskAssignees: Record<string, string[]> = {};
  if (
    obj.taskAssignees &&
    typeof obj.taskAssignees === 'object' &&
    !Array.isArray(obj.taskAssignees)
  ) {
    for (const [taskId, members] of Object.entries(
      obj.taskAssignees as Record<string, unknown>
    )) {
      if (typeof taskId !== 'string' || !taskId.trim()) continue;
      if (Array.isArray(members)) {
        taskAssignees[taskId] = Array.from(
          new Set(
            members.filter(
              (m): m is string => typeof m === 'string' && m.trim().length > 0
            )
          )
        );
      }
    }
  }

  const memberRoles: Record<string, MemberRoleType> = {};
  if (
    obj.memberRoles &&
    typeof obj.memberRoles === 'object' &&
    !Array.isArray(obj.memberRoles)
  ) {
    for (const [mid, roleVal] of Object.entries(
      obj.memberRoles as Record<string, unknown>
    )) {
      if (
        typeof mid === 'string' &&
        mid.trim() &&
        (roleVal === 'doer' || roleVal === 'partner' || roleVal === 'approver')
      ) {
        memberRoles[mid] = roleVal;
      }
    }
  }

  const projectType =
    typeof obj.projectType === 'string' && obj.projectType.trim()
      ? obj.projectType.trim().slice(0, 40)
      : undefined;

  const shareCode =
    typeof obj.shareCode === 'string' && obj.shareCode.trim()
      ? obj.shareCode.trim().toUpperCase().slice(0, 24)
      : undefined;

  const googleMembers: Record<string, GoogleMemberEntry> = {};
  if (
    obj.googleMembers &&
    typeof obj.googleMembers === 'object' &&
    !Array.isArray(obj.googleMembers)
  ) {
    for (const [uid, entry] of Object.entries(
      obj.googleMembers as Record<string, unknown>
    )) {
      if (!uid || !entry || typeof entry !== 'object') continue;
      const e = entry as Record<string, unknown>;
      if (typeof e.memberId === 'string' && e.memberId.trim()) {
        googleMembers[uid] = {
          memberId: e.memberId.trim(),
          email: typeof e.email === 'string' ? e.email.trim() : '',
          displayName: typeof e.displayName === 'string' ? e.displayName.trim() : '',
          joinedAt: typeof e.joinedAt === 'string' ? e.joinedAt : '',
        };
      }
    }
  }

  const sanitizeWbsNodes = (list: unknown, depth = 0): WbsNode[] => {
    if (!Array.isArray(list) || depth > 12) return [];
    const out: WbsNode[] = [];
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const title = typeof rec.title === 'string' ? rec.title.slice(0, 200) : '';
      const id =
        typeof rec.id === 'string' && rec.id.trim()
          ? rec.id.trim()
          : `wn-${Math.random().toString(36).slice(2, 8)}`;
      const children = sanitizeWbsNodes(rec.children, depth + 1);
      out.push({
        id,
        title,
        ...(typeof rec.done === 'boolean' ? { done: rec.done } : {}),
        ...(typeof rec.subtaskId === 'string' && rec.subtaskId.trim()
          ? { subtaskId: rec.subtaskId.trim() }
          : {}),
        ...(children.length > 0 ? { children } : {}),
      });
    }
    return out;
  };

  const memberNicknames: Record<string, string> = {};
  if (obj.memberNicknames && typeof obj.memberNicknames === 'object' && !Array.isArray(obj.memberNicknames)) {
    for (const [mid, nick] of Object.entries(obj.memberNicknames as Record<string, unknown>)) {
      if (typeof mid === 'string' && mid.trim() && typeof nick === 'string' && nick.trim()) {
        memberNicknames[mid.trim()] = nick.trim().slice(0, 30);
      }
    }
  }

  const taskStates: Record<string, TaskLifecycleState> = {};
  if (obj.taskStates && typeof obj.taskStates === 'object' && !Array.isArray(obj.taskStates)) {
    for (const [tid, st] of Object.entries(obj.taskStates as Record<string, unknown>)) {
      if (typeof tid !== 'string' || !tid.trim() || !st || typeof st !== 'object') continue;
      const s = st as Record<string, unknown>;
      const clean: TaskLifecycleState = {};
      if (s.cancelled === true) clean.cancelled = true;
      if (typeof s.cancelReason === 'string' && s.cancelReason.trim()) {
        clean.cancelReason = s.cancelReason.trim().slice(0, 300);
      }
      if (s.trashed === true) clean.trashed = true;
      if (typeof s.trashedAt === 'string' && s.trashedAt.trim()) {
        clean.trashedAt = s.trashedAt.trim();
      }
      if (typeof s.description === 'string' && s.description.trim()) {
        clean.description = s.description.slice(0, 2000);
      }
      if (Object.keys(clean).length > 0) {
        taskStates[tid.trim()] = clean;
      }
    }
  }

  const wbsNodes: Record<string, WbsNode[]> = {};
  if (obj.wbsNodes && typeof obj.wbsNodes === 'object' && !Array.isArray(obj.wbsNodes)) {
    for (const [taskId, nodes] of Object.entries(obj.wbsNodes as Record<string, unknown>)) {
      if (typeof taskId !== 'string' || !taskId.trim()) continue;
      const clean = sanitizeWbsNodes(nodes);
      if (clean.length > 0) {
        wbsNodes[taskId] = clean;
      }
    }
  }

  return {
    phases,
    milestones,
    dependencies,
    taskAssignees,
    ...(Object.keys(memberRoles).length > 0 ? { memberRoles } : {}),
    ...(Object.keys(memberNicknames).length > 0 ? { memberNicknames } : {}),
    ...(Object.keys(taskStates).length > 0 ? { taskStates } : {}),
    ...(Object.keys(wbsNodes).length > 0 ? { wbsNodes } : {}),
    ...(projectType ? { projectType } : {}),
    ...(shareCode ? { shareCode } : {}),
    ...(Object.keys(googleMembers).length > 0 ? { googleMembers } : {}),
  };
}

const SHARE_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

/**
 * Generates an easy-to-read permanent project share code (e.g. PM-7K3M-9W).
 */
export function generateShareCode(): string {
  let part1 = '';
  let part2 = '';
  for (let i = 0; i < 4; i++) {
    part1 += SHARE_CODE_ALPHABET[Math.floor(Math.random() * SHARE_CODE_ALPHABET.length)];
  }
  for (let i = 0; i < 2; i++) {
    part2 += SHARE_CODE_ALPHABET[Math.floor(Math.random() * SHARE_CODE_ALPHABET.length)];
  }
  return `PM-${part1}-${part2}`;
}

/**
 * Resolves all assignee member IDs for a task.
 * Backwards-compatible: if `taskAssignees` does not have an explicit entry for `task.id`,
 * falls back to legacy single `task.assignee_member_id`.
 */
export function getTaskAssigneeIds(
  task: Pick<TaskRecord, 'id' | 'assignee_member_id'>,
  taskAssignees?: Record<string, string[]>
): string[] {
  if (taskAssignees && Object.prototype.hasOwnProperty.call(taskAssignees, task.id)) {
    return taskAssignees[task.id] ?? [];
  }
  return task.assignee_member_id ? [task.assignee_member_id] : [];
}

/**
 * Formats a member's display name or email into a short, readable label without raw email domains.
 */
export function formatShortMemberName(rawName: string): string {
  const trimmed = (rawName || '').trim();
  if (!trimmed) return '未命名';
  if (trimmed.includes('@')) {
    const local = trimmed.split('@')[0].trim();
    if (!local) return '成員';
    const firstPart = local.split(/[._+-]/)[0]?.trim() ?? '';
    if (firstPart.length >= 2 && firstPart.length <= 9) {
      return firstPart;
    }
    if (local.length <= 9) return local;
    return `${local.slice(0, 8)}…`;
  }
  return trimmed;
}

/**
 * Returns a deterministic 0..4 theme index strictly keyed by stable member ID.
 * Renaming or reordering members will NEVER alter their avatar color.
 */
export function stableMemberThemeIndex(memberId: string): number {
  let hash = 0;
  for (let i = 0; i < memberId.length; i++) {
    hash = (hash * 31 + memberId.charCodeAt(i)) >>> 0;
  }
  return hash % 5;
}

/**
 * Resolves the display label for a member:
 * 1) Self -> '我'
 * 2) Project-local nickname (non-email)
 * 3) Display name (non-email)
 * 4) Short alias derived from email local part
 */
export function resolveMemberDisplayName(
  member: Pick<AssigneeOption, 'id' | 'display_name' | 'role' | 'email'>,
  options?: {
    actorMemberId?: string;
    isPmActor?: boolean;
    memberNicknames?: Record<string, string>;
  }
): string {
  const isSelf =
    (options?.actorMemberId && member.id === options.actorMemberId) ||
    Boolean(options?.isPmActor && member.role === 'pm');
  if (isSelf) return '我';

  const nick = (options?.memberNicknames?.[member.id] ?? '').trim();
  if (nick && !nick.includes('@')) return nick;

  const dn = (member.display_name || '').trim();
  if (dn && !dn.includes('@')) return dn;

  const emailSource = (member.email || dn).trim();
  return formatShortMemberName(emailSource);
}

/**
 * Returns a consistent 1-2 character avatar mark strictly from stable identity fields.
 */
export function getMemberAvatarMark(
  member: Pick<AssigneeOption, 'id' | 'display_name' | 'role' | 'email'>,
  memberNicknames?: Record<string, string>
): string {
  const nick = (memberNicknames?.[member.id] ?? '').trim();
  if (nick && !nick.includes('@')) return Array.from(nick)[0].toUpperCase();
  const dn = (member.display_name || '').trim();
  if (dn && !dn.includes('@')) return Array.from(dn)[0].toUpperCase();
  const email = (member.email || dn).trim();
  if (email.includes('@')) {
    const parts = email.split('@')[0].split(/[._+-]/).filter(Boolean);
    if (parts.length >= 2) {
      return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
    }
    return (parts[0]?.[0] || '?').toUpperCase();
  }
  return '?';
}

export function getMemberInitial(rawName: string): string {
  const short = formatShortMemberName(rawName);
  return (short[0] || '?').toUpperCase();
}

export function isTaskCancelled(
  taskId: string,
  taskStates?: Record<string, TaskLifecycleState>
): boolean {
  return Boolean(taskStates?.[taskId]?.cancelled);
}

export function isTaskTrashed(
  taskId: string,
  taskStates?: Record<string, TaskLifecycleState>
): boolean {
  return Boolean(taskStates?.[taskId]?.trashed);
}

export function isTaskExcludedFromStats(
  taskId: string,
  taskStates?: Record<string, TaskLifecycleState>
): boolean {
  const st = taskStates?.[taskId];
  return Boolean(st?.cancelled || st?.trashed);
}

/**
 * Computes valid task completion stats excluding cancelled and trashed tasks
 * from both numerator and denominator.
 */
export function computeValidCompletionStats(
  tasks: Array<Pick<TaskRecord, 'id' | 'progress_status'>>,
  taskStates?: Record<string, TaskLifecycleState>
): { done: number; total: number; pct: number } {
  const eligible = tasks.filter((t) => !isTaskExcludedFromStats(t.id, taskStates));
  const done = eligible.filter((t) => t.progress_status === 'done').length;
  const total = eligible.length;
  return {
    done,
    total,
    pct: total > 0 ? Math.round((done / total) * 100) : 0,
  };
}

/**
 * Formats all assigned member names joined by "、", or "未分配" if none.
 */
export function formatTaskAssignees(
  task: Pick<TaskRecord, 'id' | 'assignee_member_id'>,
  taskAssignees: Record<string, string[]> | undefined,
  assigneeMap: Map<string, string>
): string {
  const ids = getTaskAssigneeIds(task, taskAssignees);
  const names = ids
    .map((id) => assigneeMap.get(id))
    .filter((n): n is string => Boolean(n));
  return names.length > 0 ? names.join('、') : '未分配';
}
