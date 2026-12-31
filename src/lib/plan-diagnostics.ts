import { diffDays, formatMD, todayIso } from '@/lib/dates';
import { getPredecessorReadiness } from '@/lib/dependencies';
import {
  formatShortMemberName,
  getTaskAssigneeIds,
  isTaskExcludedFromStats,
  type AssigneeOption,
  type PlanMilestone,
  type PlanPhase,
  type SubtaskRecord,
  type TaskLifecycleState,
  type TaskRecord,
  type WbsNode,
} from '@/lib/types';

export interface PlanDiagnosticIssue {
  id: string;
  severity: 'error' | 'warn' | 'info';
  title: string;
  detail: string;
  targetTaskId?: string;
  affectedTaskIds: string[];
  quickAction?: 'assign_me' | 'align_milestone' | 'reschedule';
}

export interface PlanDiagnosticReport {
  issues: PlanDiagnosticIssue[];
  projectedEndDate: string | null;
  overdueDays: number;
  unassignedCount: number;
  unscheduledCount: number;
  milestoneConflictCount: number;
  overloadCount: number;
  dependencyConflictCount: number;
}

export interface GoalPreset {
  id: string;
  badge: string;
  name: string;
  goal: string;
  deadline: string;
  projectType: 'pilot' | 'launch' | 'event' | 'ops' | 'custom';
}

export const PLAN_GOAL_PRESETS: GoalPreset[] = [
  {
    id: 'venture-game',
    badge: '創投遊戲',
    name: '創投桌遊與試玩上線',
    goal: '找 5 位玩家試玩創投遊戲，整理回饋，交一份有 3 項改善建議的報告。',
    deadline: '2027-01-17',
    projectType: 'pilot',
  },
  {
    id: 'user-interview',
    badge: '使用者訪談',
    name: 'BuddyRT 使用者訪談與優化清單',
    goal: '訪談 4 位 BuddyRT 使用者，整理出 3 個最常卡住的操作步驟，交給設計師。',
    deadline: '2027-01-13',
    projectType: 'event',
  },
  {
    id: 'group-pitch',
    badge: '分組報告',
    name: '10 分鐘課堂分組簡報',
    goal: '和同學完成一份 10 分鐘的課堂簡報，每個人都要上台，並一起彩排 1 次。',
    deadline: '2027-01-08',
    projectType: 'event',
  },
  {
    id: 'volunteer-training',
    badge: '志工訓練',
    name: '導覽志工訓練與口頭演練',
    goal: '讓 8 位志工完成導覽訓練，每人至少通過 1 次口頭演練。',
    deadline: '2027-01-04',
    projectType: 'event',
  },
];

/**
 * Computes beginner-friendly planning health diagnostics for Step 04 (規劃預覽)
 * and Execution risk summaries. Every issue includes concrete targetTaskId(s) so clicking
 * locates and highlights the exact task inside the shared Gantt sheet.
 */
export function evaluatePlanDiagnostics(params: {
  phases: PlanPhase[];
  milestones: PlanMilestone[];
  tasks: TaskRecord[];
  assignees: AssigneeOption[];
  taskAssignees: Record<string, string[]>;
  dependencies: Record<string, string[]>;
  projectDeadline: string | null;
  taskStates?: Record<string, TaskLifecycleState>;
  memberNicknames?: Record<string, string>;
  today?: string;
}): PlanDiagnosticReport {
  const {
    milestones,
    tasks,
    assignees,
    taskAssignees,
    dependencies,
    projectDeadline,
    taskStates,
    memberNicknames,
  } = params;
  const today = params.today || todayIso();
  const activeTasks = tasks.filter(
    (t) => t.progress_status !== 'done' && !isTaskExcludedFromStats(t.id, taskStates)
  );
  const msMap = new Map(milestones.map((m) => [m.id, m]));
  const assigneeMap = new Map(
    assignees.map((a) => [
      a.id,
      memberNicknames?.[a.id]?.trim() || formatShortMemberName(a.display_name),
    ])
  );

  const issues: PlanDiagnosticIssue[] = [];

  // 1. Missing structure guards
  if (milestones.filter((m) => m.name.trim()).length === 0) {
    issues.push({
      id: 'missing-milestones',
      severity: 'error',
      title: '尚未建立任何有效里程碑',
      detail: '每個階段至少需要 1 個可驗收的里程碑，大家才知道什麼程度算完成。',
      affectedTaskIds: [],
    });
  }

  // 2. Unassigned tasks
  const unassignedTasks = activeTasks.filter(
    (t) => getTaskAssigneeIds(t, taskAssignees).length === 0
  );
  if (unassignedTasks.length > 0) {
    issues.push({
      id: 'unassigned-tasks',
      severity: 'warn',
      title: `有 ${unassignedTasks.length} 項任務尚未指定負責人`,
      detail: `例如「${unassignedTasks[0].title}」。可點選此列直接指定負責人，或先指派給自己。`,
      targetTaskId: unassignedTasks[0].id,
      affectedTaskIds: unassignedTasks.map((t) => t.id),
      quickAction: 'assign_me',
    });
  }

  // 3. Task due date later than its milestone date
  const lateVsMilestone = activeTasks.filter((t) => {
    if (!t.due_date || !t.milestone_id) return false;
    const ms = msMap.get(t.milestone_id);
    return Boolean(ms?.date && t.due_date > ms.date);
  });
  if (lateVsMilestone.length > 0) {
    const first = lateVsMilestone[0];
    const ms = first.milestone_id ? msMap.get(first.milestone_id) : undefined;
    issues.push({
      id: 'late-vs-milestone',
      severity: 'error',
      title: `有 ${lateVsMilestone.length} 項任務的完成時間晚於所屬里程碑`,
      detail: `例如「${first.title}」(${formatMD(first.due_date!)}) 晚於里程碑「${ms?.name || ''}」(${ms?.date ? formatMD(ms.date) : ''})。建議提前任務或在甘特圖往左拖曳。`,
      targetTaskId: first.id,
      affectedTaskIds: lateVsMilestone.map((t) => t.id),
    });
  }

  // 4. Member same-day overload (>= 3 active tasks due on the exact same date)
  const loadByMemberDate = new Map<string, TaskRecord[]>();
  for (const t of activeTasks) {
    if (!t.due_date) continue;
    const ids = getTaskAssigneeIds(t, taskAssignees);
    for (const mid of ids) {
      const key = `${mid}::${t.due_date}`;
      const list = loadByMemberDate.get(key) ?? [];
      list.push(t);
      loadByMemberDate.set(key, list);
    }
  }
  const overloadedGroups = Array.from(loadByMemberDate.entries())
    .filter(([, list]) => list.length >= 3)
    .sort((a, b) => b[1].length - a[1].length);

  if (overloadedGroups.length > 0) {
    const [topKey, topList] = overloadedGroups[0];
    const [mid, dt] = topKey.split('::');
    const who = assigneeMap.get(mid) || '成員';
    const overloadedMembers = new Set(overloadedGroups.map(([k]) => k.split('::')[0]));
    issues.push({
      id: 'member-overload',
      severity: 'warn',
      title: `有 ${overloadedMembers.size} 位成員在同一天需要完成 ${topList.length} 項任務`,
      detail: `${who} 在 ${formatMD(dt)} 同時到期 ${topList.length} 項工作（首項：${topList[0].title}），建議錯開截止日或找夥伴分擔。`,
      targetTaskId: topList[0].id,
      affectedTaskIds: Array.from(
        new Set(overloadedGroups.flatMap(([, list]) => list.map((t) => t.id)))
      ),
    });
  }

  // 5. Project deadline overflow
  const allDueDates = activeTasks
    .map((t) => t.due_date)
    .filter((d): d is string => Boolean(d))
    .sort();
  const projectedEndDate = allDueDates.length > 0 ? allDueDates[allDueDates.length - 1] : null;
  let overdueDays = 0;
  if (projectDeadline && projectedEndDate && projectedEndDate > projectDeadline) {
    overdueDays = diffDays(projectDeadline, projectedEndDate);
    const overflowTasks = activeTasks.filter(
      (t) => Boolean(t.due_date && t.due_date > projectDeadline)
    );
    issues.push({
      id: 'exceeds-deadline',
      severity: 'error',
      title: `專案預計完成時間超過原定期限 ${overdueDays} 天`,
      detail: `目前最晚任務「${overflowTasks[overflowTasks.length - 1]?.title || ''}」預計 ${formatMD(projectedEndDate)} 完成，晚於專案期限 ${formatMD(projectDeadline)}。`,
      targetTaskId: overflowTasks[0]?.id,
      affectedTaskIds: overflowTasks.map((t) => t.id),
    });
  }

  // 6. Inverse start/due dates
  const inverseTasks = activeTasks.filter(
    (t) => Boolean(t.start_date && t.due_date && t.start_date > t.due_date)
  );
  if (inverseTasks.length > 0) {
    issues.push({
      id: 'inverse-dates',
      severity: 'error',
      title: `有 ${inverseTasks.length} 項任務的開始日期晚於截止日`,
      detail: `請修正「${inverseTasks[0].title}」的起訖日期。`,
      targetTaskId: inverseTasks[0].id,
      affectedTaskIds: inverseTasks.map((t) => t.id),
    });
  }

  // 7. Dependency start earlier than predecessor end
  const depConflicts = activeTasks.filter((t) => {
    const r = getPredecessorReadiness(t.id, tasks, dependencies);
    return Boolean(r.latestEndDate && t.start_date && t.start_date < r.latestEndDate);
  });
  if (depConflicts.length > 0) {
    issues.push({
      id: 'dep-conflicts',
      severity: 'warn',
      title: `有 ${depConflicts.length} 項任務早於前置任務完成日開始`,
      detail: `例如「${depConflicts[0].title}」可於甘特圖確認是否能並行，或延後開始日期。`,
      targetTaskId: depConflicts[0].id,
      affectedTaskIds: depConflicts.map((t) => t.id),
    });
  }

  // 8. Unscheduled dates
  const unscheduledTasks = activeTasks.filter((t) => !t.due_date);
  if (unscheduledTasks.length > 0) {
    issues.push({
      id: 'unscheduled-tasks',
      severity: 'info',
      title: `有 ${unscheduledTasks.length} 項任務尚未排定完成日`,
      detail: `可在上方點「依期限自動試排」快速產生建議時程，或留到專案後補。`,
      targetTaskId: unscheduledTasks[0].id,
      affectedTaskIds: unscheduledTasks.map((t) => t.id),
    });
  }

  // 9. Already overdue tasks (excluding tasks awaiting PM review)
  const pastDueTasks = activeTasks.filter(
    (t) =>
      Boolean(t.due_date && t.due_date < today) &&
      taskStates?.[t.id]?.handoffStage !== 'review'
  );
  if (pastDueTasks.length > 0) {
    issues.push({
      id: 'already-overdue',
      severity: 'error',
      title: `有 ${pastDueTasks.length} 項任務的日期已早於今天（${formatMD(today)}）`,
      detail: `點此定位到「${pastDueTasks[0].title}」往右拖曳調整新日期。`,
      targetTaskId: pastDueTasks[0].id,
      affectedTaskIds: pastDueTasks.map((t) => t.id),
    });
  }

  // 10. Assigned tasks missing acceptance criteria ("怎樣算做好？")
  const missingCriteriaTasks = activeTasks.filter((t) => {
    const hasOwners = getTaskAssigneeIds(t, taskAssignees).length > 0;
    const hasCriteria = Boolean((taskStates?.[t.id]?.criteria ?? '').trim());
    return hasOwners && !hasCriteria;
  });
  if (missingCriteriaTasks.length > 0) {
    issues.push({
      id: 'missing-criteria',
      severity: 'info',
      title: `有 ${missingCriteriaTasks.length} 項已指派任務尚未填寫「怎樣算做好？」`,
      detail: `建議點開「${missingCriteriaTasks[0].title}」補上完成條件，接案人才能對照交件。`,
      targetTaskId: missingCriteriaTasks[0].id,
      affectedTaskIds: missingCriteriaTasks.map((t) => t.id),
    });
  }

  return {
    issues,
    projectedEndDate,
    overdueDays,
    unassignedCount: unassignedTasks.length,
    unscheduledCount: unscheduledTasks.length,
    milestoneConflictCount: lateVsMilestone.length,
    overloadCount: overloadedGroups.length,
    dependencyConflictCount: depConflicts.length,
  };
}

/**
 * Generates contextual split suggestions for a task title ("先做 / 接著做") to teach beginners
 * how to decompose oversized work items into assignable deliverables.
 */
export function suggestTaskSplitParts(label: string): [string, string] {
  const s = label.trim();
  if (/試玩|桌遊|版本/.test(s) && /備好|準備/.test(s)) {
    return ['確認遊戲連結／道具能順利跑完一輪', '做好回饋表並確認能收到一筆測試紀錄'];
  }
  if (/招募|找齊|名單/.test(s)) {
    return ['整理候選名單與聯絡方式', '逐一寄出邀請並確認可出席時段'];
  }
  if (/試玩並記錄|訪談並彙整/.test(s)) {
    return [s.split(/並|記錄/)[0].trim() || '完成現場執行', '彙整每位對象卡住的步驟與原話'];
  }
  if (/簡報|投影片/.test(s)) {
    return ['先列出每頁一句重點大綱與講者分配', s];
  }
  if (/流程|SOP|表單/.test(s)) {
    return ['寫下必填欄位與誰核准的步驟草稿', '找一位實際使用的人試走一次流程'];
  }
  const parts = s
    .split(/，|並且|並|再把|接著|、/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length >= 2) {
    return [parts[0], parts.slice(1).join('，')];
  }
  return [`先整理「${s.slice(0, 14)}」所需的資料或草稿`, `完成「${s.slice(0, 14)}」並確認可以交出`];
}

/**
 * Merges DB SubtaskRecord[] (depth 1) with recursive plan_json.wbsNodes (depth 1..N)
 * into a unified renderable tree per main task.
 */
export function getMergedTaskWbsTree(
  taskId: string,
  dbSubtasks: SubtaskRecord[],
  wbsNodesMap: Record<string, WbsNode[]> | undefined
): WbsNode[] {
  const subs = dbSubtasks.filter((s) => s.task_id === taskId);
  const stored = wbsNodesMap?.[taskId] ?? [];

  if (subs.length === 0) {
    return stored;
  }

  const bySubId = new Map<string, WbsNode>();
  const byTitle = new Map<string, WbsNode>();
  for (const n of stored) {
    if (n.subtaskId) bySubId.set(n.subtaskId, n);
    if (n.title.trim()) byTitle.set(n.title.trim(), n);
  }

  const merged: WbsNode[] = subs.map((sub) => {
    const matched = bySubId.get(sub.id) || byTitle.get(sub.title.trim());
    return {
      id: matched?.id || `sub-${sub.id}`,
      subtaskId: sub.id,
      title: sub.title,
      done: sub.completed,
      children: matched?.children,
    };
  });

  // Append any extra pure plan_json nodes not linked to DB subtasks yet
  const usedIds = new Set(merged.map((m) => m.id));
  for (const extra of stored) {
    if (!usedIds.has(extra.id) && !(extra.subtaskId && subs.some((s) => s.id === extra.subtaskId))) {
      merged.push(extra);
    }
  }
  return merged;
}

export function countAllWbsNodes(nodes: WbsNode[]): { total: number; done: number } {
  let total = 0;
  let done = 0;
  for (const n of nodes) {
    total += 1;
    if (n.done) done += 1;
    if (n.children && n.children.length > 0) {
      const sub = countAllWbsNodes(n.children);
      total += sub.total;
      done += sub.done;
    }
  }
  return { total, done };
}
