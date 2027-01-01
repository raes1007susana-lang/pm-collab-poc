'use client';

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { addDays, diffDays, formatMD, todayIso } from '@/lib/dates';
import {
  getPredecessorReadiness,
  wouldCreateCycle,
} from '@/lib/dependencies';
import {
  countAllWbsNodes,
  getMergedTaskWbsTree,
} from '@/lib/plan-diagnostics';
import {
  getTaskAssigneeIds,
  isTaskExcludedFromStats,
  resolveMemberDisplayName,
  type AssigneeOption,
  type PlanMilestone,
  type PlanPhase,
  type SubtaskRecord,
  type TaskLifecycleState,
  type TaskRecord,
  type WbsNode,
} from '@/lib/types';
import { MemberAvatarStack } from '@/components/MemberIdentity';
import { MultiAssigneePicker } from '@/components/MultiAssigneePicker';
import { DateRangeCalendarPopover } from '@/components/DateRangeCalendarPopover';
import type { DrawerPart } from '@/components/TaskInspectorDrawer';

export type SharedGanttMode = 'assign' | 'preview' | 'execute';

export interface SharedWbsGanttSheetProps {
  mode: SharedGanttMode;
  defaultSplit?: number; // e.g. 0.55 (assign), 0.42 (preview), 0.52 (execute)
  phases: PlanPhase[];
  milestones: PlanMilestone[];
  tasks: TaskRecord[];
  subtasks: SubtaskRecord[];
  wbsNodes?: Record<string, WbsNode[]>;
  taskStates?: Record<string, TaskLifecycleState>;
  memberNicknames?: Record<string, string>;
  actorMemberId?: string;
  assignees: AssigneeOption[];
  taskAssignees: Record<string, string[]>;
  dependencies: Record<string, string[]>;
  projectDeadline: string | null;
  projectDeadlineLabel?: string;
  canEditSchedule?: boolean;
  hideEmptyMilestones?: boolean;
  highlightedTaskId?: string | null;
  flaggedTaskIds?: Set<string>;
  onPatchTaskField?: (
    task: TaskRecord,
    field: 'start_date' | 'due_date' | 'title',
    value: string
  ) => Promise<void> | void;
  onPatchTaskDates?: (
    task: TaskRecord,
    nextStart: string | null,
    nextDue: string | null
  ) => Promise<void> | void;
  onPatchMilestoneDate?: (milestoneId: string, date: string) => void;
  onSetTaskAssignees?: (
    task: TaskRecord,
    nextMemberIds: string[]
  ) => Promise<void> | void;
  onUpdateNickname?: (memberId: string, nickname: string) => void;
  onTogglePredecessor?: (taskId: string, predId: string) => Promise<void> | void;
  onRemovePredecessor?: (taskId: string, predId: string) => Promise<void> | void;
  onToggleSubtask?: (subtask: SubtaskRecord) => Promise<void> | void;
  onToggleWbsNode?: (taskId: string, nodeId: string) => Promise<void> | void;
  onTriggerDeliver?: (task: TaskRecord) => void;
  onReopenTask?: (task: TaskRecord) => Promise<void> | void;
  onInspectTask?: (task: TaskRecord, part?: DrawerPart) => void;
  onEditPhaseStructure?: (phaseId: string) => void;
}

const WEEKDAY_ZH = ['日', '一', '二', '三', '四', '五', '六'];

function clamp(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, val));
}

function parseIsoUtc(iso: string): Date {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, (m || 1) - 1, d || 1));
}

export function SharedWbsGanttSheet({
  mode,
  defaultSplit,
  phases,
  milestones,
  tasks,
  subtasks,
  wbsNodes,
  taskStates,
  memberNicknames,
  actorMemberId,
  assignees,
  taskAssignees,
  dependencies,
  projectDeadline,
  projectDeadlineLabel = '總期限',
  canEditSchedule = true,
  hideEmptyMilestones = false,
  highlightedTaskId = null,
  flaggedTaskIds,
  onPatchTaskField,
  onPatchTaskDates,
  onPatchMilestoneDate,
  onSetTaskAssignees,
  onUpdateNickname,
  onTogglePredecessor,
  onRemovePredecessor,
  onToggleSubtask,
  onToggleWbsNode,
  onTriggerDeliver,
  onReopenTask,
  onInspectTask,
  onEditPhaseStructure,
}: SharedWbsGanttSheetProps) {
  const resolvedDefaultSplit =
    defaultSplit ?? (mode === 'preview' ? 0.42 : mode === 'assign' ? 0.55 : 0.52);

  const today = todayIso();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const axisRef = useRef<HTMLDivElement | null>(null);
  const rowElMapRef = useRef<Record<string, HTMLDivElement | null>>({});

  const [split, setSplit] = useState<number>(resolvedDefaultSplit);
  const [rememberSplit, setRememberSplit] = useState<number>(resolvedDefaultSplit);
  const [ganttOpen, setGanttOpen] = useState<boolean>(true);
  const [resizing, setResizing] = useState<boolean>(false);

  // When mode switches (e.g. Step 03 -> Step 04), adopt that screen's default ratio cleanly
  useEffect(() => {
    const target = defaultSplit ?? (mode === 'preview' ? 0.42 : mode === 'assign' ? 0.55 : 0.52);
    setSplit(target);
    setRememberSplit(target);
    setGanttOpen(true);
  }, [mode, defaultSplit]);

  // Collapsible phases, subtasks & predecessor pickers
  const [collapsedPhases, setCollapsedPhases] = useState<Record<string, boolean>>({});
  const [expandedTaskSubs, setExpandedTaskSubs] = useState<Record<string, boolean>>({});
  const [openPredTaskId, setOpenPredTaskId] = useState<string | null>(null);

  // Gantt window controls: default to 'fit' so all project bars are visible at once
  const [zoomMode, setZoomMode] = useState<'fit' | 14 | 30 | 60>('fit');
  const [axisWidth, setAxisWidth] = useState<number>(540);
  const [manualRange, setManualRange] = useState<boolean>(false);
  const [dragFlight, setDragFlight] = useState<{ taskId: string; dueIso: string } | null>(null);
  const [trialEdit, setTrialEdit] = useState<{ taskId: string; prevDue: string | null; nextDue: string } | null>(null);
  const [lastUndo, setLastUndo] = useState<{ task: TaskRecord; prevDue: string | null; label: string } | null>(null);

  const visibleWbsTasks = useMemo(
    () => tasks.filter((t) => !isTaskExcludedFromStats(t.id, taskStates)),
    [tasks, taskStates]
  );

  // Auto-fit timeline origin & span covering active tasks + milestones so bars render instead of offscreen links
  const fitBounds = useMemo(() => {
    const allDates = [
      ...visibleWbsTasks.flatMap((t) => [t.start_date, t.due_date]),
      ...milestones.map((m) => m.date),
    ]
      .filter((d): d is string => Boolean(d))
      .sort();
    if (allDates.length === 0) {
      return { origin: -2, days: 21 };
    }
    const minIso = allDates[0];
    const maxIso = allDates[allDates.length - 1];
    const minOff = diffDays(today, minIso) - 2;
    const maxOff = diffDays(today, maxIso) + 3;
    const rawSpan = maxOff - minOff + 1;
    const days = clamp(rawSpan, 14, 150);
    return { origin: minOff, days };
  }, [milestones, today, visibleWbsTasks]);

  const windowDays = zoomMode === 'fit' ? fitBounds.days : zoomMode;
  const [originOffset, setOriginOffset] = useState<number>(fitBounds.origin);

  useEffect(() => {
    if (!manualRange) {
      setOriginOffset(zoomMode === 'fit' ? fitBounds.origin : Math.min(-2, fitBounds.origin));
    }
  }, [fitBounds.origin, manualRange, zoomMode]);

  // Responsive axis width observation
  useEffect(() => {
    const el = rootRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const obs = new ResizeObserver(() => {
      if (axisRef.current) {
        setAxisWidth(axisRef.current.getBoundingClientRect().width || 540);
      }
    });
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  const milestoneMap = useMemo(
    () => new Map<string, PlanMilestone>(milestones.map((m) => [m.id, m])),
    [milestones]
  );
  const assigneeById = useMemo(
    () => new Map<string, AssigneeOption>(assignees.map((a) => [a.id, a])),
    [assignees]
  );
  const taskTitleMap = useMemo(
    () => new Map<string, string>(visibleWbsTasks.map((t) => [t.id, t.title])),
    [visibleWbsTasks]
  );
  const subtaskById = useMemo(
    () => new Map<string, SubtaskRecord>(subtasks.map((s) => [s.id, s])),
    [subtasks]
  );

  // When parent highlights a task (e.g. clicking Diagnostic issue in Step 04), auto-unfold its phase, shift timeline & scroll into view
  useEffect(() => {
    if (!highlightedTaskId) return;
    const target = visibleWbsTasks.find((t) => t.id === highlightedTaskId);
    if (!target) return;

    const ms = target.milestone_id ? milestoneMap.get(target.milestone_id) : undefined;
    const phId = ms?.ph || '__direct__';
    setCollapsedPhases((prev) => ({ ...prev, [phId]: false }));

    const targetIso = target.due_date || target.start_date || today;
    const delta = diffDays(today, targetIso);
    if (delta < originOffset || delta >= originOffset + windowDays) {
      setManualRange(true);
      setOriginOffset(clamp(delta - Math.floor(windowDays * 0.65), -90, 180));
    }

    const rowEl = rowElMapRef.current[highlightedTaskId];
    if (rowEl) {
      rowEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [highlightedTaskId, milestoneMap, originOffset, visibleWbsTasks, today, windowDays]);

  const phaseIdSet = useMemo(() => new Set(phases.map((p) => p.id)), [phases]);
  const validMilestones = useMemo(
    () => milestones.filter((m) => m.name.trim()),
    [milestones]
  );
  const milestoneIdSet = useMemo(
    () => new Set(validMilestones.map((m) => m.id)),
    [validMilestones]
  );

  const directMilestones = useMemo(
    () => validMilestones.filter((m) => !m.ph || !phaseIdSet.has(m.ph)),
    [validMilestones, phaseIdSet]
  );
  const ungroupedTasks = useMemo(
    () => visibleWbsTasks.filter((t) => !t.milestone_id || !milestoneIdSet.has(t.milestone_id)),
    [visibleWbsTasks, milestoneIdSet]
  );

  const structuredGroups = useMemo(() => {
    const groups: Array<{
      id: string;
      title: string;
      goal: string;
      isDirect?: boolean;
      isUngrouped?: boolean;
      milestones: Array<{
        milestone: PlanMilestone | null;
        tasks: TaskRecord[];
      }>;
    }> = [];

    phases.forEach((ph, idx) => {
      const phMs = validMilestones
        .filter((m) => m.ph === ph.id)
        .map((m) => ({
          milestone: m,
          tasks: visibleWbsTasks.filter((t) => t.milestone_id === m.id),
        }))
        .filter((item) => !hideEmptyMilestones || item.tasks.length > 0);
      if (hideEmptyMilestones && phMs.length === 0) return;
      groups.push({
        id: ph.id,
        title: ph.name.trim() || `階段 ${String(idx + 1).padStart(2, '0')}`,
        goal: ph.goal || '',
        milestones: phMs,
      });
    });

    if (directMilestones.length > 0) {
      const directList = directMilestones
        .map((m) => ({
          milestone: m,
          tasks: visibleWbsTasks.filter((t) => t.milestone_id === m.id),
        }))
        .filter((item) => !hideEmptyMilestones || item.tasks.length > 0);
      if (directList.length > 0) {
        groups.push({
          id: '__direct__',
          title: phases.length > 0 ? '未歸類到階段的里程碑' : '專案里程碑與工作項目',
          goal: '',
          isDirect: true,
          milestones: directList,
        });
      }
    }

    if (ungroupedTasks.length > 0) {
      groups.push({
        id: '__ungrouped__',
        title: '其他／未歸類任務',
        goal: '',
        isUngrouped: true,
        milestones: [{ milestone: null, tasks: ungroupedTasks }],
      });
    }

    return groups;
  }, [phases, validMilestones, visibleWbsTasks, directMilestones, ungroupedTasks, hideEmptyMilestones]);

  const effectiveDates = useCallback(
    (task: TaskRecord): { startIso: string; dueIso: string; hasDates: boolean; isTrial: boolean } => {
      const isDragging = dragFlight?.taskId === task.id;
      const isTrial = trialEdit?.taskId === task.id;
      const overrideDue = isDragging
        ? dragFlight.dueIso
        : isTrial
          ? trialEdit.nextDue
          : task.due_date;
      const rawDue = overrideDue || task.start_date || today;
      const rawStart = task.start_date || overrideDue || today;
      const safeStart = rawStart <= rawDue ? rawStart : rawDue;
      return {
        startIso: safeStart,
        dueIso: rawDue,
        hasDates: Boolean(overrideDue || task.start_date),
        isTrial: Boolean(isDragging || isTrial),
      };
    },
    [dragFlight, trialEdit, today]
  );

  // Axis days with adaptive stride for panoramic multi-month views
  const axisDays = useMemo(() => {
    const pxPerDay = axisWidth / Math.max(1, windowDays);
    const stride =
      pxPerDay >= 22 ? 1 : pxPerDay >= 12 ? 2 : pxPerDay >= 7 ? 5 : pxPerDay >= 4 ? 7 : 14;
    const arr: Array<{
      offset: number;
      iso: string;
      dayNum: number;
      topLabel: string;
      isNow: boolean;
      isWeekend: boolean;
      isDeadline: boolean;
      isMonthFirst: boolean;
      visible: boolean;
    }> = [];
    for (let i = 0; i < windowDays; i++) {
      const offset = originOffset + i;
      const iso = addDays(today, offset);
      const d = parseIsoUtc(iso);
      const wd = d.getUTCDay();
      const dayNum = d.getUTCDate();
      const monthNum = d.getUTCMonth() + 1;
      const isMonthFirst = dayNum === 1;
      const isDeadline = Boolean(projectDeadline && iso === projectDeadline);
      const visible =
        stride >= 5
          ? isMonthFirst || i % stride === 0 || isDeadline
          : offset === 0 || isMonthFirst || isDeadline || i % stride === 0;
      const topLabel =
        offset === 0 && pxPerDay >= 10
          ? '今'
          : isMonthFirst
            ? `${monthNum}月`
            : stride >= 5
              ? `${monthNum}月`
              : WEEKDAY_ZH[wd];
      arr.push({
        offset,
        iso,
        dayNum,
        topLabel,
        isNow: offset === 0,
        isWeekend: wd === 0 || wd === 6,
        isDeadline,
        isMonthFirst,
        visible,
      });
    }
    return arr;
  }, [axisWidth, originOffset, projectDeadline, today, windowDays]);

  const todayOffset = -originOffset;
  const showTodayStripe = originOffset <= 0 && originOffset + windowDays > 0;
  const deadlineOffset =
    projectDeadline ? diffDays(today, projectDeadline) - originOffset : null;
  const showDeadlineLine =
    deadlineOffset !== null && deadlineOffset >= 0 && deadlineOffset < windowDays;

  const toggleGantt = (next: boolean) => {
    if (next === ganttOpen) return;
    if (!next) {
      setRememberSplit(split);
    } else {
      setSplit(rememberSplit);
    }
    setGanttOpen(next);
  };

  // Resizable center seam drag handler
  const handleSeamPointerDown = (e: ReactPointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0 || !e.isPrimary) return;
    e.preventDefault();
    const seam = e.currentTarget;
    const sheet = sheetRef.current;
    if (!sheet) return;

    const rect = sheet.getBoundingClientRect();
    const startX = e.clientX;
    const initSplit = split;
    const oldOpen = ganttOpen;
    const lo = 0.28;
    const hi = 0.74;
    let dragged = false;
    let lastX = startX;

    seam.setPointerCapture(e.pointerId);

    const applyMove = (clientX: number) => {
      const next = oldOpen
        ? initSplit + (clientX - startX) / Math.max(rect.width, 320)
        : 1 - (startX - clientX + 16) / Math.max(rect.width, 320);
      if ((oldOpen && next > hi + 0.06) || (!oldOpen && startX - clientX < 12)) {
        setGanttOpen(false);
      } else {
        setGanttOpen(true);
        const clamped = clamp(next, lo, hi);
        setSplit(clamped);
        setRememberSplit(clamped);
      }
    };

    const onMove = (ev: PointerEvent) => {
      lastX = ev.clientX;
      if (!dragged && Math.abs(lastX - startX) < 4) return;
      dragged = true;
      setResizing(true);
      applyMove(lastX);
    };

    const onEnd = () => {
      seam.onpointermove = null;
      seam.onpointerup = null;
      seam.onpointercancel = null;
      setResizing(false);
      if (!dragged) {
        toggleGantt(!oldOpen);
      }
    };

    seam.onpointermove = onMove;
    seam.onpointerup = onEnd;
    seam.onpointercancel = onEnd;
  };

  const handleSeamKeyDown = (e: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      toggleGantt(!ganttOpen);
      return;
    }
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      if (!ganttOpen) {
        if (e.key === 'ArrowLeft') setGanttOpen(true);
        return;
      }
      const next = clamp(split + (e.key === 'ArrowLeft' ? -0.04 : 0.04), 0.28, 0.74);
      setSplit(next);
      setRememberSplit(next);
    }
  };

  // Drag right edge of Gantt bar to enter trial due-date mode (confirm before commit)
  const handleBarGrabPointerDown = (
    e: ReactPointerEvent<HTMLButtonElement>,
    task: TaskRecord,
    trackEl: HTMLDivElement
  ) => {
    if (!canEditSchedule || e.button !== 0 || !e.isPrimary) return;
    e.preventDefault();
    e.stopPropagation();

    const handle = e.currentTarget;
    const unitPx = Math.max(trackEl.getBoundingClientRect().width || 320, 120) / windowDays;
    const { startIso, dueIso } = effectiveDates(task);
    const initOffset = diffDays(today, dueIso);
    const minOffset = Math.max(diffDays(today, startIso), originOffset);
    const maxOffset = originOffset + windowDays - 1;
    const startX = e.clientX;
    let currentOffset = initOffset;
    let moved = false;

    handle.setPointerCapture(e.pointerId);

    const onMove = (ev: PointerEvent) => {
      if (!moved && Math.abs(ev.clientX - startX) < 3) return;
      moved = true;
      currentOffset = clamp(
        initOffset + Math.round((ev.clientX - startX) / unitPx),
        minOffset,
        maxOffset
      );
      setDragFlight({ taskId: task.id, dueIso: addDays(today, currentOffset) });
    };

    const onEnd = (commit: boolean) => {
      handle.onpointermove = null;
      handle.onpointerup = null;
      handle.onpointercancel = null;
      setDragFlight(null);
      if (commit && moved) {
        const finalDue = addDays(today, currentOffset);
        if (finalDue !== task.due_date) {
          setTrialEdit({
            taskId: task.id,
            prevDue: task.due_date,
            nextDue: finalDue,
          });
        }
      }
    };

    handle.onpointermove = onMove;
    handle.onpointerup = () => onEnd(true);
    handle.onpointercancel = () => onEnd(false);
  };

  // Recursive render of WBS nested subtasks & deeper children inside task row
  const renderNestedNodes = (
    task: TaskRecord,
    nodes: WbsNode[],
    depth: number
  ): React.ReactNode => {
    return nodes.map((node) => {
      const dbSub = node.subtaskId ? subtaskById.get(node.subtaskId) : undefined;
      const isChecked = dbSub ? dbSub.completed : Boolean(node.done);
      const hasChildren = Boolean(node.children && node.children.length > 0);
      return (
        <div key={node.id}>
          <div className="swg-row swg-subrow">
            <div className="swg-left">
              <div
                className="swg-subcell"
                style={{ paddingLeft: 18 + depth * 18 }}
              >
                <span className="swg-branch" aria-hidden="true">└</span>
                <label className="swg-subchk">
                  <input
                    type="checkbox"
                    checked={isChecked}
                    onChange={() => {
                      if (dbSub && onToggleSubtask) {
                        void onToggleSubtask(dbSub);
                      } else if (onToggleWbsNode) {
                        void onToggleWbsNode(task.id, node.id);
                      }
                    }}
                  />
                  <span className={isChecked ? 'swg-done-txt' : ''}>
                    {node.title || '未命名細項'}
                  </span>
                </label>
                {hasChildren && (
                  <span className="swg-sub-tag">
                    {node.children!.length} 項細拆
                  </span>
                )}
              </div>
            </div>
            {ganttOpen && (
              <div className="swg-right swg-track swg-subtrack">
                {showTodayStripe && (
                  <div
                    className="swg-stripe"
                    style={{ left: `${(todayOffset / windowDays) * 100}%`, width: `${100 / windowDays}%` }}
                  />
                )}
              </div>
            )}
          </div>
          {hasChildren && renderNestedNodes(task, node.children!, depth + 1)}
        </div>
      );
    });
  };

  const periodStartIso = addDays(today, originOffset);
  const periodEndIso = addDays(today, originOffset + windowDays - 1);
  const allPhasesCollapsed =
    structuredGroups.length > 0 &&
    structuredGroups.every((g) => Boolean(collapsedPhases[g.id]));

  const toggleAllPhases = () => {
    const nextVal = !allPhasesCollapsed;
    const next: Record<string, boolean> = {};
    for (const g of structuredGroups) {
      next[g.id] = nextVal;
    }
    setCollapsedPhases(next);
  };

  return (
    <div
      ref={rootRef}
      className={`swg-root mode-${mode}${ganttOpen ? '' : ' gantt-closed'}`}
      data-testid={`shared-gantt-${mode}`}
    >
      {/* Shared Utility Toolbar */}
      <div className="swg-toolbar">
        <div className="swg-toolbar-l">
          <button
            type="button"
            className="swg-btn-ghost"
            onClick={toggleAllPhases}
          >
            {allPhasesCollapsed ? '全部展開階段' : '全部收合階段'}
          </button>
          <span className="swg-toolbar-tip">
            {ganttOpen ? '拖曳中線可調寬度，點日期用單一日曆拉起訖區間' : '僅顯示任務清單'}
          </span>
        </div>

        <div className="swg-toolbar-r">
          {ganttOpen && (
            <div className="swg-period">
              <button
                type="button"
                className="swg-nav-btn"
                aria-label="時間軸往左一週"
                onClick={() => {
                  if (zoomMode === 'fit') setZoomMode(30);
                  setManualRange(true);
                  setOriginOffset((o) => o - 7);
                }}
              >
                ‹
              </button>
              <span className="swg-period-txt">
                {formatMD(periodStartIso)} – {formatMD(periodEndIso)}
              </span>
              <button
                type="button"
                className="swg-nav-btn"
                aria-label="時間軸往右一週"
                onClick={() => {
                  if (zoomMode === 'fit') setZoomMode(30);
                  setManualRange(true);
                  setOriginOffset((o) => o + 7);
                }}
              >
                ›
              </button>
              <button
                type="button"
                className="swg-btn-ghost"
                onClick={() => {
                  setManualRange(true);
                  if (zoomMode === 'fit') setZoomMode(30);
                  setOriginOffset(-4);
                }}
              >
                看今天
              </button>
              <select
                aria-label="甘特圖檢視範圍"
                className="swg-zoom-sel"
                value={String(zoomMode)}
                onChange={(e) => {
                  const val = e.target.value;
                  if (val === 'fit') {
                    setZoomMode('fit');
                    setManualRange(false);
                  } else {
                    setZoomMode(Number(val) as 14 | 30 | 60);
                    setManualRange(false);
                  }
                }}
              >
                <option value="fit">全景（全部）</option>
                <option value="14">14 天</option>
                <option value="30">30 天</option>
                <option value="60">60 天</option>
              </select>
            </div>
          )}

          <button
            type="button"
            className="swg-toggle-gantt"
            aria-expanded={ganttOpen}
            data-testid={`shared-toggle-gantt-${mode}`}
            onClick={() => toggleGantt(!ganttOpen)}
          >
            {ganttOpen ? '收起甘特圖' : '展開甘特圖'}
          </button>
        </div>
      </div>

      {/* Trial Reschedule Confirm Bar or Undo Bar */}
      {trialEdit && (() => {
        const targetTask = visibleWbsTasks.find((t) => t.id === trialEdit.taskId);
        if (!targetTask) return null;
        return (
          <div className="swg-trial-bar" data-testid="swg-trial-reschedule-bar" role="status">
            <span>
              試排「<strong>{targetTask.title}</strong>」截止日：
              {trialEdit.prevDue ? formatMD(trialEdit.prevDue) : '未排'} →{' '}
              <b>{formatMD(trialEdit.nextDue)}</b>
            </span>
            <div className="swg-trial-acts">
              <button
                type="button"
                className="swg-btn-ghost"
                onClick={() => setTrialEdit(null)}
              >
                取消試排
              </button>
              <button
                type="button"
                className="swg-btn-primary"
                data-testid="swg-confirm-trial-btn"
                onClick={async () => {
                  const snapPrev = trialEdit.prevDue;
                  const nextDue = trialEdit.nextDue;
                  setTrialEdit(null);
                  if (onPatchTaskField) {
                    await onPatchTaskField(targetTask, 'due_date', nextDue);
                    setLastUndo({
                      task: targetTask,
                      prevDue: snapPrev,
                      label: `已將「${targetTask.title}」調整至 ${formatMD(nextDue)}`,
                    });
                  }
                }}
              >
                確認改期 ✓
              </button>
            </div>
          </div>
        );
      })()}

      {!trialEdit && lastUndo && (
        <div className="swg-trial-bar ok" data-testid="swg-undo-bar" role="status">
          <span>{lastUndo.label}</span>
          <div className="swg-trial-acts">
            <button
              type="button"
              className="swg-btn-ghost"
              data-testid="swg-undo-btn"
              onClick={async () => {
                const u = lastUndo;
                setLastUndo(null);
                if (onPatchTaskField) {
                  await onPatchTaskField(u.task, 'due_date', u.prevDue || '');
                }
              }}
            >
              復原
            </button>
            <button
              type="button"
              className="swg-btn-ghost"
              onClick={() => setLastUndo(null)}
            >
              關閉
            </button>
          </div>
        </div>
      )}

      {/* Resizable Split Sheet */}
      <div className="swg-scroll-wrap scroll-area scroll-area-inline">
      <div
        ref={sheetRef}
        className={`swg-sheet${resizing ? ' resizing' : ''}`}
        style={
          {
            '--cut': `${clamp(split, 0.28, 0.74) * 100}%`,
            '--nd': windowDays,
          } as CSSProperties
        }
      >
        {/* Header Row */}
        <div className="swg-row swg-head">
          <div className="swg-left">
            <div className={`swg-fields fields-${mode}`}>
              <span>工作項目</span>
              <span>負責人</span>
              <span>{mode === 'assign' ? '日期區間' : '時程 / 截止'}</span>
            </div>
          </div>

          {ganttOpen && (
            <div className="swg-right swg-axis" ref={axisRef}>
              {axisDays.map((d) => (
                <span
                  key={d.iso}
                  className={`swg-day${d.isNow ? ' now' : ''}${
                    d.isWeekend ? ' weekend' : ''
                  }${d.isDeadline ? ' deadline-col' : ''}${
                    d.visible ? '' : ' muteday'
                  }`}
                  title={d.isDeadline ? `${projectDeadlineLabel} (${formatMD(d.iso)})` : formatMD(d.iso)}
                >
                  <span>{d.isDeadline && !d.isNow ? '限' : d.topLabel}</span>
                  <b>{d.dayNum}</b>
                </span>
              ))}
            </div>
          )}
        </div>

        {/* Rows Body */}
        <div className="swg-body">
          {tasks.length === 0 && validMilestones.length === 0 ? (
            <div className="swg-empty">
              目前尚未建立里程碑與任務。請先回到上一步「02 工作拆解」建立階段與工作項目。
            </div>
          ) : (
            structuredGroups.map((grp, gIdx) => {
              const isPhaseCollapsed = Boolean(collapsedPhases[grp.id]);
              const grpTasks = grp.milestones.flatMap((m) => m.tasks);
              const grpDates = grpTasks
                .flatMap((t) => [t.start_date, t.due_date])
                .filter((d): d is string => Boolean(d))
                .sort();
              const grpStart = grpDates[0];
              const grpEnd = grpDates[grpDates.length - 1];

              return (
                <div key={grp.id} className="swg-phase-block">
                  {/* Phase Row */}
                  <div className="swg-row swg-phase-row">
                    <div className="swg-left">
                      <div className="swg-phase-inner">
                        <button
                          type="button"
                          className="swg-phase-toggle"
                          aria-expanded={!isPhaseCollapsed}
                          data-testid={`shared-phase-toggle-${grp.id}`}
                          onClick={() =>
                            setCollapsedPhases((prev) => ({
                              ...prev,
                              [grp.id]: !isPhaseCollapsed,
                            }))
                          }
                        >
                          <span className="swg-chev">{isPhaseCollapsed ? '▸' : '▾'}</span>
                          {!grp.isDirect && !grp.isUngrouped && (
                            <span className="swg-phase-num">
                              {String(gIdx + 1).padStart(2, '0')}
                            </span>
                          )}
                          <span className="swg-phase-name">{grp.title}</span>
                          <span className="swg-phase-cnt">
                            {grpTasks.length} 項任務
                          </span>
                        </button>
                        {grpStart && grpEnd && (
                          <span className="swg-phase-span">
                            {formatMD(grpStart)}–{formatMD(grpEnd)}
                          </span>
                        )}
                        {!grp.isDirect && !grp.isUngrouped && mode !== 'preview' && onEditPhaseStructure && (
                          <button
                            type="button"
                            className="swg-phase-edit"
                            onClick={() => onEditPhaseStructure(grp.id)}
                          >
                            調整階段
                          </button>
                        )}
                      </div>
                    </div>

                    {ganttOpen && (
                      <div className="swg-right swg-track">
                        {showTodayStripe && (
                          <div
                            className="swg-stripe"
                            style={{
                              left: `${(todayOffset / windowDays) * 100}%`,
                              width: `${100 / windowDays}%`,
                            }}
                          />
                        )}
                        {showDeadlineLine && deadlineOffset !== null && (
                          <div
                            className="swg-deadline-line"
                            style={{
                              left: `${((deadlineOffset + 1) / windowDays) * 100}%`,
                            }}
                          />
                        )}
                        {grpStart && grpEnd && (
                          <div
                            className="swg-phase-band"
                            style={{
                              left: `${(clamp(diffDays(today, grpStart) - originOffset, 0, windowDays) / windowDays) * 100}%`,
                              width: `${(Math.max(1, clamp(diffDays(today, grpEnd) - originOffset + 1, 0, windowDays) - clamp(diffDays(today, grpStart) - originOffset, 0, windowDays)) / windowDays) * 100}%`,
                            }}
                          />
                        )}
                      </div>
                    )}
                  </div>

                  {/* Milestones + Tasks inside this Phase */}
                  {!isPhaseCollapsed &&
                    grp.milestones.map(({ milestone, tasks: msTasks }) => {
                      const msOff =
                        milestone?.date
                          ? diffDays(today, milestone.date) - originOffset
                          : null;
                      const msVisible =
                        msOff !== null && msOff >= 0 && msOff < windowDays;

                      return (
                        <div key={milestone?.id ?? 'ungrouped-ms'}>
                          {milestone && (
                            <div className="swg-row swg-ms-row">
                              <div className="swg-left">
                                <div className="swg-ms-inner">
                                  <span className="swg-ms-dot" aria-hidden="true" />
                                  <span className="swg-ms-name">
                                    {milestone.name}
                                  </span>
                                  <div className="swg-ms-date-box">
                                    {canEditSchedule && onPatchMilestoneDate ? (
                                      <DateRangeCalendarPopover
                                        mode="single"
                                        startDate={milestone.date || null}
                                        dueDate={milestone.date || null}
                                        label={`${milestone.name} 目標日期`}
                                        triggerClassName="swg-ms-date-btn"
                                        onChangeRange={(_, nextDate) =>
                                          onPatchMilestoneDate(milestone.id, nextDate || '')
                                        }
                                      />
                                    ) : (
                                      <span className="swg-date-txt">
                                        目標 {milestone.date ? formatMD(milestone.date) : '待定'}
                                      </span>
                                    )}
                                  </div>
                                </div>
                              </div>

                              {ganttOpen && (
                                <div className="swg-right swg-track">
                                  {showTodayStripe && (
                                    <div
                                      className="swg-stripe"
                                      style={{
                                        left: `${(todayOffset / windowDays) * 100}%`,
                                        width: `${100 / windowDays}%`,
                                      }}
                                    />
                                  )}
                                  {showDeadlineLine && deadlineOffset !== null && (
                                    <div
                                      className="swg-deadline-line"
                                      style={{
                                        left: `${((deadlineOffset + 1) / windowDays) * 100}%`,
                                      }}
                                    />
                                  )}
                                  {msVisible && msOff !== null && (
                                    <span
                                      className="swg-gantt-diamond"
                                      style={{
                                        left: `${((msOff + 0.5) / windowDays) * 100}%`,
                                      }}
                                      title={`里程碑「${milestone.name}」目標日 ${formatMD(milestone.date)}`}
                                    />
                                  )}
                                </div>
                              )}
                            </div>
                          )}

                          {msTasks.length === 0 ? (
                            <div className="swg-row swg-empty-ms">
                              <div className="swg-left">
                                <span>此里程碑尚無主要任務</span>
                              </div>
                              {ganttOpen && <div className="swg-right" />}
                            </div>
                          ) : (
                            msTasks.map((task) => {
                              const { startIso, dueIso, hasDates, isTrial } = effectiveDates(task);
                              const tree = getMergedTaskWbsTree(task.id, subtasks, wbsNodes);
                              const counts = countAllWbsNodes(tree);
                              const isSubsExpanded = Boolean(expandedTaskSubs[task.id]);
                              const selectedIds = getTaskAssigneeIds(task, taskAssignees);
                              const ownerMembers = selectedIds
                                .map((id) => assigneeById.get(id))
                                .filter((m): m is AssigneeOption => Boolean(m));
                              const isDone = task.progress_status === 'done';
                              const isUnassigned = !isDone && selectedIds.length === 0;
                              const isLateVsMs = Boolean(
                                !isDone &&
                                  milestone?.date &&
                                  dueIso &&
                                  hasDates &&
                                  dueIso > milestone.date
                              );
                              const isOverDeadline = Boolean(
                                !isDone &&
                                  projectDeadline &&
                                  hasDates &&
                                  dueIso > projectDeadline
                              );
                              const isInverse = Boolean(
                                task.start_date &&
                                  task.due_date &&
                                  task.start_date > task.due_date
                              );
                              const isHighlighted = highlightedTaskId === task.id;
                              const isFlagged = flaggedTaskIds?.has(task.id) ?? false;
                              const hasConflict =
                                isLateVsMs || isOverDeadline || isInverse || isFlagged;

                              const predIds = (dependencies[task.id] ?? []).filter((pid) =>
                                taskTitleMap.has(pid)
                              );
                              const predSet = new Set(predIds);
                              const readiness = getPredecessorReadiness(
                                task.id,
                                visibleWbsTasks,
                                dependencies
                              );
                              const isPredOpen = openPredTaskId === task.id;

                              // Gantt coordinates
                              const startOff = diffDays(today, startIso);
                              const dueOff = diffDays(today, dueIso);
                              const visStart = Math.max(originOffset, startOff);
                              const visEnd = Math.min(originOffset + windowDays - 1, dueOff);
                              const barVisible =
                                hasDates &&
                                dueOff >= originOffset &&
                                startOff < originOffset + windowDays;
                              const leftPct =
                                ((visStart - originOffset) / windowDays) * 100;
                              const widthPct =
                                ((Math.max(1, visEnd - visStart + 1)) / windowDays) * 100;
                              const endPct =
                                ((clamp(dueOff, originOffset, originOffset + windowDays - 1) -
                                  originOffset +
                                  1) /
                                  windowDays) *
                                100;

                              const ownerLabel = ownerMembers.length > 0
                                ? ownerMembers
                                    .map((m) =>
                                      resolveMemberDisplayName(m, {
                                        actorMemberId,
                                        isPmActor: canEditSchedule,
                                        memberNicknames,
                                      })
                                    )
                                    .join('、')
                                : '未分配';

                              return (
                                <div
                                  key={task.id}
                                  ref={(el) => {
                                    rowElMapRef.current[task.id] = el;
                                  }}
                                >
                                  <div
                                    data-testid={`shared-task-row-${task.id}`}
                                    className={`swg-row swg-task-row${
                                      isHighlighted ? ' highlighted' : ''
                                    }${hasConflict ? ' has-conflict' : ''}${
                                      isDone ? ' done' : ''
                                    }`}
                                  >
                                    <div className="swg-left">
                                      <div className={`swg-fields fields-${mode}`}>
                                        {/* Column 1: Expand sub + Deliver/Status + Title + Tags */}
                                        <div className="swg-title-col">
                                          {mode === 'execute' && (
                                            <button
                                              type="button"
                                              role="checkbox"
                                              aria-checked={isDone}
                                              className={`swg-deliver-chk${isDone ? ' done' : ''}`}
                                              aria-label={
                                                isDone ? `撤回已完成 ${task.title}` : `確認交付 ${task.title}`
                                              }
                                              onClick={() => {
                                                if (isDone && onReopenTask) {
                                                  void onReopenTask(task);
                                                } else if (onTriggerDeliver) {
                                                  onTriggerDeliver(task);
                                                }
                                              }}
                                            >
                                              {isDone ? '✓' : ''}
                                            </button>
                                          )}

                                          {counts.total > 0 ? (
                                            <button
                                              type="button"
                                              className="swg-sub-exp"
                                              aria-expanded={isSubsExpanded}
                                              title={isSubsExpanded ? '收合子任務' : '展開子任務與細拆工作'}
                                              onClick={() =>
                                                setExpandedTaskSubs((prev) => ({
                                                  ...prev,
                                                  [task.id]: !isSubsExpanded,
                                                }))
                                              }
                                            >
                                              {isSubsExpanded ? '▾' : '▸'} {counts.total}
                                            </button>
                                          ) : (
                                            <span className="swg-task-dot" aria-hidden="true" />
                                          )}

                                          <div className="swg-title-main">
                                            <button
                                              type="button"
                                              className="swg-title-btn"
                                              onClick={() => onInspectTask?.(task, '')}
                                            >
                                              <span className={`swg-task-title${isDone ? ' done' : ''}`}>
                                                {task.title}
                                              </span>
                                            </button>
                                            <div className="swg-task-badges">
                                              {mode === 'execute' &&
                                                !isDone &&
                                                task.due_date &&
                                                task.due_date < today && (
                                                  <span className="swg-tag err">逾期</span>
                                                )}
                                              {isLateVsMs && (
                                                <span className="swg-tag err">晚於里程碑</span>
                                              )}
                                              {isOverDeadline && (
                                                <span className="swg-tag err">超期限</span>
                                              )}
                                              {isUnassigned && (
                                                <span className="swg-tag warn">未分工</span>
                                              )}
                                              {predIds.length > 0 && (
                                                <span className="swg-tag muted">
                                                  需等 {predIds.length} 項
                                                </span>
                                              )}
                                              {mode === 'assign' &&
                                                canEditSchedule &&
                                                onTogglePredecessor &&
                                                visibleWbsTasks.length > 1 && (
                                                  <button
                                                    type="button"
                                                    className={`swg-pred-btn${predIds.length === 0 && !isPredOpen ? ' is-empty' : ''}`}
                                                    onClick={() =>
                                                      setOpenPredTaskId((prev) =>
                                                        prev === task.id ? null : task.id
                                                      )
                                                    }
                                                  >
                                                    {isPredOpen
                                                      ? '收起順序'
                                                      : predIds.length > 0
                                                        ? '調整順序'
                                                        : '等誰做完'}
                                                  </button>
                                                )}
                                            </div>
                                          </div>
                                        </div>

                                        {/* Column 2: Assignee (dot / stacked avatars -> Drawer 'members' or inline MultiAssigneePicker) */}
                                        <div className="swg-owner-col">
                                          {mode === 'assign' && canEditSchedule && onSetTaskAssignees ? (
                                            <MultiAssigneePicker
                                              taskId={task.id}
                                              assignees={assignees}
                                              selectedIds={selectedIds}
                                              actorMemberId={actorMemberId}
                                              isPmActor={canEditSchedule}
                                              memberNicknames={memberNicknames}
                                              testIdPrefix={`shared-assignee-${mode}`}
                                              onChange={(nextIds) =>
                                                void onSetTaskAssignees(task, nextIds)
                                              }
                                              onUpdateNickname={onUpdateNickname}
                                            />
                                          ) : onInspectTask ? (
                                            <button
                                              type="button"
                                              className="swg-owner-trigger"
                                              aria-label={`${task.title} 的負責人：${ownerLabel}`}
                                              onClick={() => onInspectTask(task, 'members')}
                                            >
                                              <MemberAvatarStack
                                                members={ownerMembers}
                                                actorMemberId={actorMemberId}
                                                isPmActor={canEditSchedule}
                                                memberNicknames={memberNicknames}
                                                size="sm"
                                                showNames
                                              />
                                            </button>
                                          ) : (
                                            <MemberAvatarStack
                                              members={ownerMembers}
                                              actorMemberId={actorMemberId}
                                              isPmActor={canEditSchedule}
                                              memberNicknames={memberNicknames}
                                              size="sm"
                                              showNames
                                            />
                                          )}
                                        </div>

                                        {/* Column 3: Unified Single-Calendar Date Range */}
                                        <div className="swg-due-col">
                                          {canEditSchedule && (onPatchTaskDates || onPatchTaskField) ? (
                                            <DateRangeCalendarPopover
                                              mode="range"
                                              startDate={task.start_date}
                                              dueDate={isTrial ? dueIso : task.due_date}
                                              disabled={!canEditSchedule}
                                              isError={isLateVsMs || isOverDeadline || isInverse}
                                              isTrial={isTrial}
                                              milestoneDate={milestone?.date || null}
                                              label={`設定「${task.title}」起訖區間`}
                                              testId={`swg-date-range-${task.id}`}
                                              onChangeRange={(nextStart, nextDue) => {
                                                if (onPatchTaskDates) {
                                                  void onPatchTaskDates(task, nextStart, nextDue);
                                                } else if (onPatchTaskField) {
                                                  if ((nextStart || '') !== (task.start_date || '')) {
                                                    void onPatchTaskField(task, 'start_date', nextStart || '');
                                                  }
                                                  if ((nextDue || '') !== (task.due_date || '')) {
                                                    void onPatchTaskField(task, 'due_date', nextDue || '');
                                                  }
                                                }
                                              }}
                                            />
                                          ) : onInspectTask ? (
                                            <button
                                              type="button"
                                              className={`swg-date-trigger${
                                                isLateVsMs || isOverDeadline ? ' err' : ''
                                              }${isTrial ? ' proposed' : ''}`}
                                              aria-label={`調整 ${task.title} 排程`}
                                              onClick={() => onInspectTask(task, 'dates')}
                                            >
                                              {hasDates
                                                ? startIso !== dueIso
                                                  ? `${formatMD(startIso)}–${formatMD(dueIso)}`
                                                  : formatMD(dueIso)
                                                : '未排'}
                                            </button>
                                          ) : (
                                            <span
                                              className={`swg-date-txt${
                                                isLateVsMs || isOverDeadline ? ' err' : ''
                                              }`}
                                            >
                                              {hasDates
                                                ? startIso !== dueIso
                                                  ? `${formatMD(startIso)}–${formatMD(dueIso)}`
                                                  : formatMD(dueIso)
                                                : '未排'}
                                            </span>
                                          )}
                                        </div>
                                      </div>

                                      {/* Optional inline predecessor picker inside assign mode */}
                                      {isPredOpen && onTogglePredecessor && (
                                        <div className="swg-pred-panel">
                                          <div className="swg-pred-head">
                                            <span>勾選要先完成的前置任務：</span>
                                            {readiness.latestEndDate && (
                                              <span>
                                                前置最晚 {formatMD(readiness.latestEndDate)}
                                              </span>
                                            )}
                                          </div>
                                          <div className="swg-pred-list">
                                            {tasks
                                              .filter((other) => other.id !== task.id)
                                              .map((other) => {
                                                const checked = predSet.has(other.id);
                                                const cycle =
                                                  !checked &&
                                                  wouldCreateCycle(
                                                    task.id,
                                                    other.id,
                                                    dependencies
                                                  );
                                                return (
                                                  <label
                                                    key={other.id}
                                                    className={`swg-pred-item${
                                                      checked ? ' on' : ''
                                                    }${cycle ? ' disabled' : ''}`}
                                                  >
                                                    <input
                                                      type="checkbox"
                                                      checked={checked}
                                                      disabled={cycle}
                                                      onChange={() =>
                                                        void onTogglePredecessor(
                                                          task.id,
                                                          other.id
                                                        )
                                                      }
                                                    />
                                                    <span>{other.title}</span>
                                                    {other.due_date && (
                                                      <em>{formatMD(other.due_date)}</em>
                                                    )}
                                                  </label>
                                                );
                                              })}
                                          </div>
                                          {predIds.length > 0 && onRemovePredecessor && (
                                            <button
                                              type="button"
                                              className="swg-btn-ghost"
                                              style={{ marginTop: 6, fontSize: 12 }}
                                              onClick={() => {
                                                predIds.forEach(
                                                  (pid) =>
                                                    void onRemovePredecessor(
                                                      task.id,
                                                      pid
                                                    )
                                                );
                                              }}
                                            >
                                              清除全部前置
                                            </button>
                                          )}
                                        </div>
                                      )}
                                    </div>

                                    {/* Right Gantt Track */}
                                    {ganttOpen && (
                                      <div
                                        className="swg-right swg-track"
                                        data-track-task={task.id}
                                      >
                                        {showTodayStripe && (
                                          <div
                                            className="swg-stripe"
                                            style={{
                                              left: `${(todayOffset / windowDays) * 100}%`,
                                              width: `${100 / windowDays}%`,
                                            }}
                                          />
                                        )}
                                        {showDeadlineLine && deadlineOffset !== null && (
                                          <div
                                            className="swg-deadline-line"
                                            style={{
                                              left: `${((deadlineOffset + 1) / windowDays) * 100}%`,
                                            }}
                                          />
                                        )}

                                        {!hasDates ? (
                                          canEditSchedule && onPatchTaskField ? (
                                            <button
                                              type="button"
                                              className="swg-quick-schedule"
                                              onClick={() => {
                                                void onPatchTaskField(
                                                  task,
                                                  'start_date',
                                                  today
                                                );
                                                void onPatchTaskField(
                                                  task,
                                                  'due_date',
                                                  addDays(today, 3)
                                                );
                                              }}
                                            >
                                              ＋ 點此排入今日起 3 天
                                            </button>
                                          ) : (
                                            <span className="swg-unscheduled">未排程</span>
                                          )
                                        ) : barVisible ? (
                                          <>
                                            <div
                                              className={`swg-bar${
                                                isDone
                                                  ? ' done'
                                                  : isTrial
                                                    ? ' trial'
                                                    : hasConflict
                                                      ? ' risk'
                                                      : task.progress_status === 'in_progress'
                                                        ? ' doing'
                                                        : ''
                                              }${
                                                dragFlight?.taskId === task.id
                                                  ? ' dragging'
                                                  : ''
                                              }`}
                                              style={{
                                                left: `${leftPct}%`,
                                                width: `${widthPct}%`,
                                              }}
                                              title={`${task.title}（${formatMD(startIso)} – ${formatMD(dueIso)}）${ownerLabel !== '未分配' ? `· ${ownerLabel}` : ''}`}
                                            >
                                              {widthPct > 12 && (
                                                <span className="swg-bar-lbl">
                                                  {formatMD(dueIso)}
                                                </span>
                                              )}
                                            </div>
                                            {canEditSchedule && (
                                              <button
                                                type="button"
                                                className="swg-bar-grab"
                                                style={{ left: `calc(${endPct}% - 14px)` }}
                                                aria-label={`左右拖曳調整「${task.title}」的截止日（目前 ${formatMD(dueIso)}）`}
                                                onPointerDown={(e) => {
                                                  const track = e.currentTarget
                                                    .parentElement as HTMLDivElement | null;
                                                  if (track) {
                                                    handleBarGrabPointerDown(
                                                      e,
                                                      task,
                                                      track
                                                    );
                                                  }
                                                }}
                                                onKeyDown={(e) => {
                                                  if (
                                                    (e.key === 'ArrowLeft' ||
                                                      e.key === 'ArrowRight')
                                                  ) {
                                                    e.preventDefault();
                                                    const delta =
                                                      e.key === 'ArrowLeft' ? -1 : 1;
                                                    const nextIso = addDays(dueIso, delta);
                                                    if (nextIso >= startIso) {
                                                      setTrialEdit({
                                                        taskId: task.id,
                                                        prevDue: task.due_date,
                                                        nextDue: nextIso,
                                                      });
                                                    }
                                                  }
                                                }}
                                              />
                                            )}
                                          </>
                                        ) : (
                                          <button
                                            type="button"
                                            className={`swg-offscreen-jump ${
                                              dueOff < originOffset ? 'left' : 'right'
                                            }`}
                                            title={`此任務落在目前時間範圍外（${formatMD(startIso)}–${formatMD(dueIso)}），點此跳轉`}
                                            onClick={() => {
                                              setManualRange(true);
                                              setOriginOffset(
                                                diffDays(today, startIso) - 2
                                              );
                                            }}
                                          >
                                            {dueOff < originOffset
                                              ? `‹ ${formatMD(dueIso)}`
                                              : `${formatMD(dueIso)} ›`}
                                          </button>
                                        )}
                                      </div>
                                    )}
                                  </div>

                                  {/* Expanded Subtasks & Unlimited-depth WBS Children */}
                                  {isSubsExpanded &&
                                    tree.length > 0 &&
                                    renderNestedNodes(task, tree, 0)}
                                </div>
                              );
                            })
                          )}
                        </div>
                      );
                    })}
                </div>
              );
            })
          )}
        </div>

        {/* Draggable Center Divider Seam */}
        <button
          type="button"
          className="swg-seam"
          aria-label={
            ganttOpen
              ? '左右拖曳調整任務清單與甘特圖寬度比例，雙擊或按 Enter 收起甘特圖'
              : '展開甘特圖'
          }
          onPointerDown={handleSeamPointerDown}
          onKeyDown={handleSeamKeyDown}
        >
          <span className="swg-seam-knob">{ganttOpen ? '⋮' : '‹'}</span>
        </button>
      </div>
      </div>
    </div>
  );
}
