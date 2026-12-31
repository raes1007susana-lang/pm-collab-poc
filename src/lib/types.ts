export type ProgressStatus = 'todo' | 'in_progress' | 'blocked' | 'done';

export type DeliverableFormat = '連結' | '文字' | '檔案';

export type EffectiveTaskStatus =
  | 'todo'
  | 'in_progress'
  | 'blocked'
  | 'review'
  | 'revise'
  | 'done'
  | 'cancelled'
  | 'trashed';

export const EFFECTIVE_STATUS_LABELS: Record<EffectiveTaskStatus, string> = {
  todo: '待開始',
  in_progress: '進行中',
  blocked: '需要協助',
  review: '待驗收',
  revise: '要補充',
  done: '已完成',
  cancelled: '已取消',
  trashed: '垃圾桶',
};

export interface DeliverableVersion {
  version: number;
  kind: DeliverableFormat;
  value: string;
  fileName?: string;
  fileSize?: number;
  note?: string;
  byMemberId?: string;
  byName: string;
  createdAt: string;
  clientRequestId?: string;
  feedback?: string;
  feedbackByName?: string;
  feedbackAt?: string;
}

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
  trashPreviousCancelled?: boolean;
  trashPreviousCancelReason?: string;
  trashPreviousStatus?: ProgressStatus;
  description?: string;
  format?: DeliverableFormat;
  criteria?: string;
  handoffStage?: 'review' | 'revise';
  versions?: DeliverableVersion[];
  supplementReason?: string;
  blockerReply?: string;
  blockerReplyAt?: string;
  blockerAskedBy?: string;
  beforeBlockStatus?: ProgressStatus;
  beforeBlockHandoffStage?: 'review' | 'revise';
  history?: string[];
}

export interface ProjectPlanJson {
  phases: PlanPhase[];
  milestones: PlanMilestone[];
  dependencies?: Record<string, string[]>; // taskId -> predecessor taskIds
  taskAssignees?: Record<string, string[]>; // taskId -> memberIds (multi-assignee; falls back to task.assignee_member_id)
  memberRoles?: Record<string, MemberRoleType>; // memberId -> simple collaboration role (誰做事/誰配合/誰驗收)
  memberNicknames?: Record<string, string>; // memberId -> project-local nickname (never alters member ID or color)
  taskStates?: Record<string, TaskLifecycleState>; // taskId -> cancel / trash / handoff / description state (backward-compatible)
  wbsNodes?: Record<string, WbsNode[]>; // taskId -> recursive unlimited-depth breakdown nodes
  projectType?: string;
  shareCode?: string; // Permanent Google-auth join share code (e.g. PM-7K3M-9W)
  googleMembers?: Record<string, GoogleMemberEntry>; // auth.users.id -> permanent member binding
  closed?: boolean;
  closedAt?: string;
  verifiedMilestones?: Record<string, boolean>;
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
      if (s.trashPreviousCancelled === true) clean.trashPreviousCancelled = true;
      if (typeof s.trashPreviousCancelReason === 'string' && s.trashPreviousCancelReason.trim()) {
        clean.trashPreviousCancelReason = s.trashPreviousCancelReason.trim().slice(0, 300);
      }
      if (
        s.trashPreviousStatus === 'todo' ||
        s.trashPreviousStatus === 'in_progress' ||
        s.trashPreviousStatus === 'blocked' ||
        s.trashPreviousStatus === 'done'
      ) {
        clean.trashPreviousStatus = s.trashPreviousStatus;
      }
      if (typeof s.description === 'string' && s.description.trim()) {
        clean.description = s.description.slice(0, 2000);
      }
      if (s.format === '連結' || s.format === '文字' || s.format === '檔案') {
        clean.format = s.format;
      }
      if (typeof s.criteria === 'string' && s.criteria.trim()) {
        clean.criteria = s.criteria.trim().slice(0, 1000);
      }
      if (s.handoffStage === 'review' || s.handoffStage === 'revise') {
        clean.handoffStage = s.handoffStage;
      }
      if (Array.isArray(s.versions)) {
        const cleanVersions: DeliverableVersion[] = [];
        for (const v of s.versions) {
          if (!v || typeof v !== 'object') continue;
          const vr = v as Record<string, unknown>;
          const kind =
            vr.kind === '連結' || vr.kind === '文字' || vr.kind === '檔案' ? vr.kind : '連結';
          const value = typeof vr.value === 'string' ? vr.value.slice(0, 4000) : '';
          if (!value) continue;
          cleanVersions.push({
            version:
              typeof vr.version === 'number' && Number.isFinite(vr.version)
                ? vr.version
                : cleanVersions.length + 1,
            kind,
            value,
            ...(typeof vr.fileName === 'string' && vr.fileName
              ? { fileName: vr.fileName.slice(0, 260) }
              : {}),
            ...(typeof vr.fileSize === 'number' && Number.isFinite(vr.fileSize)
              ? { fileSize: vr.fileSize }
              : {}),
            ...(typeof vr.note === 'string' && vr.note
              ? { note: vr.note.slice(0, 1000) }
              : {}),
            ...(typeof vr.byMemberId === 'string' && vr.byMemberId
              ? { byMemberId: vr.byMemberId.slice(0, 80) }
              : {}),
            byName: typeof vr.byName === 'string' ? vr.byName.slice(0, 80) : '協作者',
            createdAt: typeof vr.createdAt === 'string' ? vr.createdAt : '',
            ...(typeof vr.clientRequestId === 'string' && vr.clientRequestId
              ? { clientRequestId: vr.clientRequestId.slice(0, 80) }
              : {}),
            ...(typeof vr.feedback === 'string' && vr.feedback
              ? { feedback: vr.feedback.slice(0, 1000) }
              : {}),
            ...(typeof vr.feedbackByName === 'string' && vr.feedbackByName
              ? { feedbackByName: vr.feedbackByName.slice(0, 80) }
              : {}),
            ...(typeof vr.feedbackAt === 'string' && vr.feedbackAt
              ? { feedbackAt: vr.feedbackAt }
              : {}),
          });
        }
        if (cleanVersions.length > 0) clean.versions = cleanVersions;
      }
      if (typeof s.supplementReason === 'string' && s.supplementReason.trim()) {
        clean.supplementReason = s.supplementReason.trim().slice(0, 1000);
      }
      if (typeof s.blockerReply === 'string' && s.blockerReply.trim()) {
        clean.blockerReply = s.blockerReply.trim().slice(0, 1000);
      }
      if (typeof s.blockerReplyAt === 'string' && s.blockerReplyAt.trim()) {
        clean.blockerReplyAt = s.blockerReplyAt.trim();
      }
      if (typeof s.blockerAskedBy === 'string' && s.blockerAskedBy.trim()) {
        clean.blockerAskedBy = s.blockerAskedBy.trim().slice(0, 80);
      }
      if (
        s.beforeBlockStatus === 'todo' ||
        s.beforeBlockStatus === 'in_progress' ||
        s.beforeBlockStatus === 'blocked' ||
        s.beforeBlockStatus === 'done'
      ) {
        clean.beforeBlockStatus = s.beforeBlockStatus;
      }
      if (s.beforeBlockHandoffStage === 'review' || s.beforeBlockHandoffStage === 'revise') {
        clean.beforeBlockHandoffStage = s.beforeBlockHandoffStage;
      }
      if (Array.isArray(s.history)) {
        const cleanHist = s.history
          .filter((h): h is string => typeof h === 'string' && h.trim().length > 0)
          .slice(-40)
          .map((h) => h.slice(0, 300));
        if (cleanHist.length > 0) clean.history = cleanHist;
      }
      if (Object.keys(clean).length > 0) {
        taskStates[tid.trim()] = clean;
      }
    }
  }

  const verifiedMilestones: Record<string, boolean> = {};
  if (
    obj.verifiedMilestones &&
    typeof obj.verifiedMilestones === 'object' &&
    !Array.isArray(obj.verifiedMilestones)
  ) {
    for (const [msId, val] of Object.entries(
      obj.verifiedMilestones as Record<string, unknown>
    )) {
      if (msId.trim() && val === true) {
        verifiedMilestones[msId.trim()] = true;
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
    ...(obj.closed === true ? { closed: true } : {}),
    ...(typeof obj.closedAt === 'string' && obj.closedAt.trim()
      ? { closedAt: obj.closedAt.trim() }
      : {}),
    ...(Object.keys(verifiedMilestones).length > 0 ? { verifiedMilestones } : {}),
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

/**
 * Resolves the unified dual-role status for display and filtering.
 * Submission to review keeps underlying DB `progress_status === 'in_progress'`
 * so completion counts never increment before PM acceptance.
 */
export function getEffectiveTaskStatus(
  task: Pick<TaskRecord, 'id' | 'progress_status' | 'blocker'>,
  taskStates?: Record<string, TaskLifecycleState>
): EffectiveTaskStatus {
  const st = taskStates?.[task.id];
  if (st?.trashed) return 'trashed';
  if (st?.cancelled) return 'cancelled';
  if (task.progress_status === 'done') return 'done';
  if (task.progress_status === 'blocked' || Boolean(task.blocker?.trim())) return 'blocked';
  if (st?.handoffStage === 'review') return 'review';
  if (st?.handoffStage === 'revise') return 'revise';
  if (task.progress_status === 'in_progress') return 'in_progress';
  return 'todo';
}

/**
 * Computes overdue days (>0) using UTC midnight comparison.
 * Tasks already done, cancelled, trashed, or awaiting PM acceptance (`review`)
 * NEVER mark the assignee overdue.
 */
export function getTaskOverdueDays(
  task: Pick<TaskRecord, 'id' | 'progress_status' | 'blocker' | 'due_date'>,
  taskStates: Record<string, TaskLifecycleState> | undefined,
  todayIsoStr: string
): number {
  if (!task.due_date || !/^\d{4}-\d{2}-\d{2}$/.test(task.due_date)) return 0;
  const eff = getEffectiveTaskStatus(task, taskStates);
  if (eff === 'done' || eff === 'cancelled' || eff === 'trashed' || eff === 'review') {
    return 0;
  }
  if (task.due_date >= todayIsoStr) return 0;
  const msToday = Date.parse(`${todayIsoStr}T00:00:00Z`);
  const msDue = Date.parse(`${task.due_date}T00:00:00Z`);
  if (!Number.isFinite(msToday) || !Number.isFinite(msDue)) return 0;
  return Math.max(0, Math.round((msToday - msDue) / 86400000));
}

export function isTaskOverdue(
  task: Pick<TaskRecord, 'id' | 'progress_status' | 'blocker' | 'due_date'>,
  taskStates: Record<string, TaskLifecycleState> | undefined,
  todayIsoStr: string
): boolean {
  return getTaskOverdueDays(task, taskStates, todayIsoStr) > 0;
}
