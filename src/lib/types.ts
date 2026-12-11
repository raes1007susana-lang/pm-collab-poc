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

export interface ProjectPlanJson {
  phases: PlanPhase[];
  milestones: PlanMilestone[];
  dependencies?: Record<string, string[]>; // taskId -> predecessor taskIds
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
    return { phases: [], milestones: [], dependencies: {} };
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

  return { phases, milestones, dependencies };
}
