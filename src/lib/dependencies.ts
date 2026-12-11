import { addDays, diffDays } from '@/lib/dates';
import {
  formatTaskAssignees,
  type PlanMilestone,
  type TaskRecord,
} from '@/lib/types';

export interface ScheduleConflict {
  type: 'milestone' | 'deadline';
  label: string;
  targetDate: string;
  overDays: number;
}

export interface ImpactedTaskItem {
  taskId: string;
  title: string;
  assigneeName: string;
  oldStartDate: string | null;
  oldDueDate: string | null;
  newStartDate: string;
  newDueDate: string;
  shiftDays: number;
  blockedByTitle: string;
  conflicts: ScheduleConflict[];
}

export interface CascadeImpactResult {
  triggerTaskId: string;
  triggerTitle: string;
  triggerNewStartDate: string | null;
  triggerNewDueDate: string | null;
  triggerConflicts: ScheduleConflict[];
  impactedTasks: ImpactedTaskItem[];
}

export interface DependencyEdge {
  from: string; // predecessor taskId
  to: string; // successor taskId
  direct: boolean;
}

export function getValidMilestones(milestones: PlanMilestone[]): PlanMilestone[] {
  return milestones.filter((m) => m.name.trim().length > 0);
}

export function getPredecessors(
  taskId: string,
  dependencies: Record<string, string[]>
): string[] {
  return dependencies[taskId] ?? [];
}

export function getSuccessors(
  taskId: string,
  dependencies: Record<string, string[]>
): string[] {
  const result: string[] = [];
  for (const [succId, preds] of Object.entries(dependencies)) {
    if (preds.includes(taskId)) {
      result.push(succId);
    }
  }
  return result;
}

/**
 * Returns every dependency edge in the project (used when "顯示依賴線" is ON).
 */
export function getAllDependencyEdges(
  dependencies: Record<string, string[]>
): Array<{ from: string; to: string }> {
  const edges: Array<{ from: string; to: string }> = [];
  const seen = new Set<string>();
  for (const [to, preds] of Object.entries(dependencies)) {
    for (const from of preds) {
      if (from === to) continue;
      const key = `${from}->${to}`;
      if (seen.has(key)) continue;
      seen.add(key);
      edges.push({ from, to });
    }
  }
  return edges;
}

/**
 * Computes readiness info across all predecessors of a task:
 * all predecessors must be `done` before the successor is ready to start,
 * and scheduling references the latest end date among all predecessors.
 */
export function getPredecessorReadiness(
  taskId: string,
  tasks: TaskRecord[],
  dependencies: Record<string, string[]>
): {
  total: number;
  doneCount: number;
  allDone: boolean;
  latestEndDate: string | null;
  latestPredTitle: string | null;
} {
  const predIds = dependencies[taskId] ?? [];
  if (predIds.length === 0) {
    return {
      total: 0,
      doneCount: 0,
      allDone: true,
      latestEndDate: null,
      latestPredTitle: null,
    };
  }
  const taskMap = new Map(tasks.map((t) => [t.id, t]));
  const predTasks = predIds
    .map((id) => taskMap.get(id))
    .filter((t): t is TaskRecord => Boolean(t));

  let doneCount = 0;
  let latestEndDate: string | null = null;
  let latestPredTitle: string | null = null;

  for (const pt of predTasks) {
    if (pt.progress_status === 'done') doneCount++;
    const end = pt.due_date || pt.start_date;
    if (end && (!latestEndDate || end > latestEndDate)) {
      latestEndDate = end;
      latestPredTitle = pt.title;
    }
  }

  return {
    total: predTasks.length,
    doneCount,
    allDone: predTasks.length === 0 || doneCount === predTasks.length,
    latestEndDate,
    latestPredTitle,
  };
}

/**
 * Returns true if adding edge (predId -> taskId) would create a dependency cycle.
 */
export function wouldCreateCycle(
  taskId: string,
  predId: string,
  dependencies: Record<string, string[]>
): boolean {
  if (taskId === predId) return true;
  const visited = new Set<string>();
  const stack = [predId];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (cur === taskId) return true;
    if (visited.has(cur)) continue;
    visited.add(cur);
    for (const p of dependencies[cur] ?? []) {
      stack.push(p);
    }
  }
  return false;
}

/**
 * Removes references to deleted/archived task IDs from dependencies map.
 */
export function pruneDependencies(
  dependencies: Record<string, string[]>,
  validTaskIds: Set<string>
): Record<string, string[]> {
  const next: Record<string, string[]> = {};
  for (const [taskId, preds] of Object.entries(dependencies)) {
    if (!validTaskIds.has(taskId)) continue;
    const clean = preds.filter((p) => p !== taskId && validTaskIds.has(p));
    if (clean.length > 0) {
      next[taskId] = Array.from(new Set(clean));
    }
  }
  return next;
}

/**
 * Finds all upstream (predecessor) and downstream (successor) edges connected to selectedTaskId.
 */
export function getConnectedDependencyEdges(
  selectedTaskId: string,
  dependencies: Record<string, string[]>
): { edges: DependencyEdge[]; connectedTaskIds: Set<string> } {
  const edges: DependencyEdge[] = [];
  const edgeKeys = new Set<string>();
  const connectedTaskIds = new Set<string>([selectedTaskId]);

  const addEdge = (from: string, to: string, direct: boolean) => {
    const key = `${from}->${to}`;
    if (edgeKeys.has(key)) return;
    edgeKeys.add(key);
    edges.push({ from, to, direct });
    connectedTaskIds.add(from);
    connectedTaskIds.add(to);
  };

  // Walk upstream (predecessors)
  const upVisited = new Set<string>([selectedTaskId]);
  const upQueue: Array<{ id: string; depth: number }> = [
    { id: selectedTaskId, depth: 0 },
  ];
  while (upQueue.length > 0) {
    const { id, depth } = upQueue.shift()!;
    for (const pred of dependencies[id] ?? []) {
      addEdge(pred, id, depth === 0);
      if (!upVisited.has(pred)) {
        upVisited.add(pred);
        upQueue.push({ id: pred, depth: depth + 1 });
      }
    }
  }

  // Walk downstream (successors)
  const downVisited = new Set<string>([selectedTaskId]);
  const downQueue: Array<{ id: string; depth: number }> = [
    { id: selectedTaskId, depth: 0 },
  ];
  while (downQueue.length > 0) {
    const { id, depth } = downQueue.shift()!;
    for (const succ of getSuccessors(id, dependencies)) {
      addEdge(id, succ, depth === 0);
      if (!downVisited.has(succ)) {
        downVisited.add(succ);
        downQueue.push({ id: succ, depth: depth + 1 });
      }
    }
  }

  return { edges, connectedTaskIds };
}

function detectDateConflicts(
  dueDate: string | null,
  milestoneId: string | null,
  milestoneMap: Map<string, PlanMilestone>,
  projectDeadline: string | null,
  projectDeadlineLabel: string
): ScheduleConflict[] {
  if (!dueDate) return [];
  const conflicts: ScheduleConflict[] = [];

  if (milestoneId) {
    const m = milestoneMap.get(milestoneId);
    if (m && m.date && dueDate > m.date) {
      conflicts.push({
        type: 'milestone',
        label: `里程碑「${m.name || '未命名里程碑'}」`,
        targetDate: m.date,
        overDays: diffDays(m.date, dueDate),
      });
    }
  }

  if (projectDeadline && dueDate > projectDeadline) {
    conflicts.push({
      type: 'deadline',
      label: `專案 ${projectDeadlineLabel || 'Deadline'}`,
      targetDate: projectDeadline,
      overDays: diffDays(projectDeadline, dueDate),
    });
  }

  return conflicts;
}

/**
 * Computes downstream tasks that are genuinely blocked (finish-to-start collision)
 * when `changedTaskId` moves to `[newStartDate, newDueDate]`.
 *
 * Multi-predecessor rule:
 * - Only triggers when the changed/propagated predecessor actually collides with a successor's start date.
 * - Suggested new start date respects the LATEST end date across ALL predecessors of that successor (+ 1 day).
 */
export function computeCascadeImpact(params: {
  changedTaskId: string;
  newStartDate: string | null;
  newDueDate: string | null;
  tasks: TaskRecord[];
  dependencies: Record<string, string[]>;
  milestones: PlanMilestone[];
  projectDeadline: string | null;
  projectDeadlineLabel: string;
  assigneeMap: Map<string, string>;
  taskAssignees?: Record<string, string[]>;
}): CascadeImpactResult | null {
  const {
    changedTaskId,
    newStartDate,
    newDueDate,
    tasks,
    dependencies,
    milestones,
    projectDeadline,
    projectDeadlineLabel,
    assigneeMap,
    taskAssignees,
  } = params;

  const taskMap = new Map(tasks.map((t) => [t.id, t]));
  const triggerTask = taskMap.get(changedTaskId);
  if (!triggerTask) return null;

  const triggerEnd = newDueDate || newStartDate;
  if (!triggerEnd) return null;

  const milestoneMap = new Map(milestones.map((m) => [m.id, m]));

  // Track effective end dates for every task (initialized with current schedule, updated for trigger + cascaded tasks)
  const effectiveEnd = new Map<string, string>();
  for (const t of tasks) {
    const end = t.due_date || t.start_date;
    if (end) effectiveEnd.set(t.id, end);
  }
  effectiveEnd.set(changedTaskId, triggerEnd);

  const impactedMap = new Map<string, ImpactedTaskItem>();
  const order: string[] = [];

  const queue: string[] = [changedTaskId];
  let safetyCounter = 0;
  const maxSteps = Math.max(tasks.length * tasks.length + 20, 100);

  while (queue.length > 0 && safetyCounter < maxSteps) {
    safetyCounter++;
    const predId = queue.shift()!;
    const predEnd = effectiveEnd.get(predId);
    const predTask = taskMap.get(predId);
    if (!predEnd || !predTask) continue;

    const minFromThisPred = addDays(predEnd, 1);

    for (const succId of getSuccessors(predId, dependencies)) {
      if (succId === changedTaskId) continue;
      const succ = taskMap.get(succId);
      if (!succ) continue;

      const origStart = succ.start_date || succ.due_date;
      const origEnd = succ.due_date || succ.start_date;
      if (!origStart || !origEnd) continue; // unscheduled task cannot collide

      const duration = Math.max(0, diffDays(origStart, origEnd));
      const existingImpact = impactedMap.get(succId);
      const currentStart = existingImpact ? existingImpact.newStartDate : origStart;

      // Only trigger if THIS predecessor's updated finish genuinely collides with succ's current start
      if (minFromThisPred > currentStart) {
        // Respect the LATEST completion date across ALL predecessors of `succ`
        let latestAllPredEnd = predEnd;
        let blockingTitle = predTask.title;
        for (const otherPredId of dependencies[succId] ?? []) {
          const otherEnd = effectiveEnd.get(otherPredId);
          if (otherEnd && otherEnd > latestAllPredEnd) {
            latestAllPredEnd = otherEnd;
            blockingTitle = taskMap.get(otherPredId)?.title ?? blockingTitle;
          }
        }

        const nextStart = addDays(latestAllPredEnd, 1);
        const nextEnd = addDays(nextStart, duration);
        const shiftDays = diffDays(origStart, nextStart);
        const conflicts = detectDateConflicts(
          nextEnd,
          succ.milestone_id,
          milestoneMap,
          projectDeadline,
          projectDeadlineLabel
        );

        if (!existingImpact) {
          order.push(succId);
        }

        impactedMap.set(succId, {
          taskId: succ.id,
          title: succ.title,
          assigneeName: formatTaskAssignees(succ, taskAssignees, assigneeMap),
          oldStartDate: succ.start_date,
          oldDueDate: succ.due_date,
          newStartDate: nextStart,
          newDueDate: nextEnd,
          shiftDays,
          blockedByTitle: blockingTitle,
          conflicts,
        });

        effectiveEnd.set(succId, nextEnd);
        queue.push(succId);
      }
    }
  }

  if (order.length === 0) return null;

  const triggerConflicts = detectDateConflicts(
    triggerEnd,
    triggerTask.milestone_id,
    milestoneMap,
    projectDeadline,
    projectDeadlineLabel
  );

  return {
    triggerTaskId: triggerTask.id,
    triggerTitle: triggerTask.title,
    triggerNewStartDate: newStartDate,
    triggerNewDueDate: newDueDate,
    triggerConflicts,
    impactedTasks: order.map((id) => impactedMap.get(id)!),
  };
}
