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
  formatShortMemberName,
  formatTaskAssignees,
  getMemberInitial,
  getTaskAssigneeIds,
  type AssigneeOption,
  type PlanMilestone,
  type PlanPhase,
  type SubtaskRecord,
  type TaskRecord,
  type WbsNode,
} from '@/lib/types';
import { MultiAssigneePicker } from '@/components/MultiAssigneePicker';

export type SharedGanttMode = 'assign' | 'preview' | 'execute';

export interface SharedWbsGanttSheetProps {
  mode: SharedGanttMode;
  defaultSplit?: number; // e.g. 0.55 (assign), 0.35 (preview), 0.52 (execute)
  phases: PlanPhase[];
  milestones: PlanMilestone[];
  tasks: TaskRecord[];
  subtasks: SubtaskRecord[];
  wbsNodes?: Record<string, WbsNode[]>;
  assignees: AssigneeOption[];
  taskAssignees: Record<string, string[]>;
  dependencies: Record<string, string[]>;
  projectDeadline: string | null;
  projectDeadlineLabel?: string;
  canEditSchedule?: boolean;
  highlightedTaskId?: string | null;
  flaggedTaskIds?: Set<string>;
  onPatchTaskField?: (
    task: TaskRecord,
    field: 'start_date' | 'due_date' | 'title',
    value: string
  ) => Promise<void> | void;
  onPatchMilestoneDate?: (milestoneId: string, date: string) => void;
  onSetTaskAssignees?: (
    task: TaskRecord,
    nextMemberIds: string[]
  ) => Promise<void> | void;
  onTogglePredecessor?: (taskId: string, predId: string) => Promise<void> | void;
  onRemovePredecessor?: (taskId: string, predId: string) => Promise<void> | void;
  onToggleSubtask?: (subtask: SubtaskRecord) => Promise<void> | void;
  onToggleWbsNode?: (taskId: string, nodeId: string) => Promise<void> | void;
  onTriggerDeliver?: (task: TaskRecord) => void;
  onReopenTask?: (task: TaskRecord) => Promise<void> | void;
  onInspectTask?: (task: TaskRecord) => void;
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
  assignees,
  taskAssignees,
  dependencies,
  projectDeadline,
  projectDeadlineLabel = '專案截止日',
  canEditSchedule = true,
  highlightedTaskId = null,
  flaggedTaskIds,
  onPatchTaskField,
  onPatchMilestoneDate,
  onSetTaskAssignees,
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
    defaultSplit ?? (mode === 'preview' ? 0.35 : mode === 'assign' ? 0.55 : 0.52);

  const today = todayIso();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const axisRef = useRef<HTMLDivElement | null>(null);
  const rowElMapRef = useRef<Record<string, HTMLDivElement | null>>({});

  const [split, setSplit] = useState<number>(resolvedDefaultSplit);
  const [rememberSplit, setRememberSplit] = useState<number>(resolvedDefaultSplit);
  const [ganttOpen, setGanttOpen] = useState<boolean>(true);
  const [resizing, setResizing] = useState<boolean>(false);

  // When mode switches (e.g. Step 03 55/45 -> Step 04 35/65), adopt that screen's default ratio cleanly
  useEffect(() => {
    const target = defaultSplit ?? (mode === 'preview' ? 0.35 : mode === 'assign' ? 0.55 : 0.52);
    setSplit(target);
    setRememberSplit(target);
    setGanttOpen(true);
  }, [mode, defaultSplit]);

  // Collapsible phases, subtasks & predecessor pickers
  const [collapsedPhases, setCollapsedPhases] = useState<Record<string, boolean>>({});
  const [expandedTaskSubs, setExpandedTaskSubs] = useState<Record<string, boolean>>({});
  const [openPredTaskId, setOpenPredTaskId] = useState<string | null>(null);

  // Gantt window controls
  const [windowDays, setWindowDays] = useState<number>(21);
  const [axisWidth, setAxisWidth] = useState<number>(540);
  const [manualRange, setManualRange] = useState<boolean>(false);
  const [dragFlight, setDragFlight] = useState<{ taskId: string; dueIso: string } | null>(null);

  // Compute smart default timeline origin based on tasks
  const autoOriginOffset = useMemo(() => {
    const allDates = tasks
      .flatMap((t) => [t.start_date, t.due_date])
      .filter((d): d is string => Boolean(d))
      .sort();
    if (allDates.length === 0) return -2;
    const minOff = diffDays(today, allDates[0]);
    return Math.min(-1, minOff - 1);
  }, [tasks, today]);

  const [originOffset, setOriginOffset] = useState<number>(autoOriginOffset);

  useEffect(() => {
    if (!manualRange) {
      setOriginOffset(autoOriginOffset);
    }
  }, [autoOriginOffset, manualRange]);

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
  const assigneeMap = useMemo(
    () => new Map<string, string>(assignees.map((a) => [a.id, a.display_name])),
    [assignees]
  );
  const taskTitleMap = useMemo(
    () => new Map<string, string>(tasks.map((t) => [t.id, t.title])),
    [tasks]
  );
  const subtaskById = useMemo(
    () => new Map<string, SubtaskRecord>(subtasks.map((s) => [s.id, s])),
    [subtasks]
  );

  // When parent highlights a task (e.g. clicking Diagnostic issue in Step 04), auto-unfold its phase, shift timeline & scroll into view
  useEffect(() => {
    if (!highlightedTaskId) return;
    const target = tasks.find((t) => t.id === highlightedTaskId);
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
  }, [highlightedTaskId, milestoneMap, originOffset, tasks, today, windowDays]);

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
    () => tasks.filter((t) => !t.milestone_id || !milestoneIdSet.has(t.milestone_id)),
    [tasks, milestoneIdSet]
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
      const phMs = validMilestones.filter((m) => m.ph === ph.id);
      groups.push({
        id: ph.id,
        title: ph.name.trim() || `階段 ${String(idx + 1).padStart(2, '0')}`,
        goal: ph.goal || '',
        milestones: phMs.map((m) => ({
          milestone: m,
          tasks: tasks.filter((t) => t.milestone_id === m.id),
        })),
      });
    });

    if (directMilestones.length > 0) {
      groups.push({
        id: '__direct__',
        title: phases.length > 0 ? '未歸類到階段的里程碑' : '專案里程碑與工作項目',
        goal: '',
        isDirect: true,
        milestones: directMilestones.map((m) => ({
          milestone: m,
          tasks: tasks.filter((t) => t.milestone_id === m.id),
        })),
      });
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
  }, [phases, validMilestones, tasks, directMilestones, ungroupedTasks]);

  const effectiveDates = useCallback(
    (task: TaskRecord): { startIso: string; dueIso: string; hasDates: boolean } => {
      const overrideDue =
        dragFlight?.taskId === task.id ? dragFlight.dueIso : task.due_date;
      const rawDue = overrideDue || task.start_date || today;
      const rawStart = task.start_date || overrideDue || today;
      const safeStart = rawStart <= rawDue ? rawStart : rawDue;
      return {
        startIso: safeStart,
        dueIso: rawDue,
        hasDates: Boolean(overrideDue || task.start_date),
      };
    },
    [dragFlight, today]
  );

  // Axis days
  const axisDays = useMemo(() => {
    const pxPerDay = axisWidth / windowDays;
    const stride = pxPerDay >= 20 ? 1 : pxPerDay >= 12 ? 2 : 3;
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
        offset === 0 ||
        isMonthFirst ||
        isDeadline ||
        offset % stride === 0;
      const topLabel =
        offset === 0
          ? '今'
          : isMonthFirst && pxPerDay >= 18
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

  // Drag right edge of Gantt bar to adjust due date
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
        if (finalDue !== task.due_date && onPatchTaskField) {
          void onPatchTaskField(task, 'due_date', finalDue);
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
          <span className="swg-ratio-badge">
            {ganttOpen
              ? `清單 ${Math.round(split * 100)}% ／ 甘特圖 ${Math.round((1 - split) * 100)}%`
              : '僅顯示任務清單（可右側拉出甘特圖）'}
          </span>
          <button
            type="button"
            className="swg-btn-ghost"
            onClick={toggleAllPhases}
          >
            {allPhasesCollapsed ? '全部展開階段' : '全部收合階段'}
          </button>
        </div>

        <div className="swg-toolbar-r">
          {ganttOpen && (
            <div className="swg-period">
              <button
                type="button"
                className="swg-nav-btn"
                aria-label="時間軸往左一週"
                onClick={() => {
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
                  setManualRange(false);
                  setOriginOffset(-2);
                }}
              >
                今天
              </button>
              <select
                aria-label="甘特圖天數範圍"
                className="swg-zoom-sel"
                value={windowDays}
                onChange={(e) => setWindowDays(Number(e.target.value))}
              >
                <option value={14}>14 天</option>
                <option value={21}>21 天</option>
                <option value={30}>30 天</option>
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

      {/* Resizable Split Sheet */}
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
              <span>工作項目（階段 › 里程碑 › 任務）</span>
              <span>負責人</span>
              {mode === 'assign' ? (
                <>
                  <span>開始日</span>
                  <span>完成日</span>
                </>
              ) : (
                <span>截止日</span>
              )}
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
                        {!grp.isDirect && !grp.isUngrouped && onEditPhaseStructure && (
                          <button
                            type="button"
                            className="swg-phase-edit"
                            onClick={() => onEditPhaseStructure(grp.id)}
                          >
                            拆解 ↗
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
                                  <span className="swg-ms-dia" aria-hidden="true">◆</span>
                                  <span className="swg-ms-name">
                                    {milestone.name}
                                  </span>
                                  <div className="swg-ms-date-box">
                                    <span className="swg-tiny-lbl">目標</span>
                                    {canEditSchedule && onPatchMilestoneDate ? (
                                      <input
                                        type="date"
                                        className="swg-date-inp sm"
                                        aria-label={`${milestone.name} 目標日期`}
                                        value={milestone.date}
                                        onChange={(e) =>
                                          onPatchMilestoneDate(milestone.id, e.target.value)
                                        }
                                      />
                                    ) : (
                                      <span className="swg-date-txt">
                                        {milestone.date ? formatMD(milestone.date) : '待定'}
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
                              const { startIso, dueIso, hasDates } = effectiveDates(task);
                              const tree = getMergedTaskWbsTree(task.id, subtasks, wbsNodes);
                              const counts = countAllWbsNodes(tree);
                              const isSubsExpanded = Boolean(expandedTaskSubs[task.id]);
                              const selectedIds = getTaskAssigneeIds(task, taskAssignees);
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
                                tasks,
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

                              const ownerLabel = formatTaskAssignees(
                                task,
                                taskAssignees,
                                assigneeMap
                              );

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
                                            <span
                                              className={`swg-task-title${
                                                isDone ? ' done' : ''
                                              }`}
                                              onClick={() => {
                                                if (mode === 'execute' && onInspectTask) {
                                                  onInspectTask(task);
                                                }
                                              }}
                                            >
                                              {task.title}
                                            </span>
                                            <div className="swg-task-badges">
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
                                                  前置 {predIds.length}
                                                </span>
                                              )}
                                              {mode === 'assign' &&
                                                canEditSchedule &&
                                                onTogglePredecessor &&
                                                tasks.length > 1 && (
                                                  <button
                                                    type="button"
                                                    className="swg-pred-btn"
                                                    onClick={() =>
                                                      setOpenPredTaskId((prev) =>
                                                        prev === task.id ? null : task.id
                                                      )
                                                    }
                                                  >
                                                    {isPredOpen ? '收起前置' : '前置設定'}
                                                  </button>
                                                )}
                                            </div>
                                          </div>
                                        </div>

                                        {/* Column 2: Assignee */}
                                        <div className="swg-owner-col">
                                          {canEditSchedule && onSetTaskAssignees ? (
                                            <MultiAssigneePicker
                                              taskId={task.id}
                                              assignees={assignees}
                                              selectedIds={selectedIds}
                                              testIdPrefix={`shared-assignee-${mode}`}
                                              onChange={(nextIds) =>
                                                void onSetTaskAssignees(task, nextIds)
                                              }
                                            />
                                          ) : (
                                            <span className="swg-owner-readonly" title={ownerLabel}>
                                              {selectedIds[0] && (
                                                <span className="swg-av">
                                                  {getMemberInitial(
                                                    assigneeMap.get(selectedIds[0]) || '成'
                                                  )}
                                                </span>
                                              )}
                                              {ownerLabel === '未分配'
                                                ? '未分配'
                                                : selectedIds
                                                    .map((id) =>
                                                      formatShortMemberName(
                                                        assigneeMap.get(id) || '成員'
                                                      )
                                                    )
                                                    .join('、')}
                                            </span>
                                          )}
                                        </div>

                                        {/* Column 3 & 4: Dates */}
                                        {mode === 'assign' ? (
                                          <>
                                            <input
                                              type="date"
                                              className={`swg-date-inp${isInverse ? ' err' : ''}`}
                                              aria-label={`${task.title} 開始日`}
                                              disabled={!canEditSchedule}
                                              value={task.start_date ?? ''}
                                              onChange={(e) =>
                                                onPatchTaskField?.(
                                                  task,
                                                  'start_date',
                                                  e.target.value
                                                )
                                              }
                                            />
                                            <input
                                              type="date"
                                              className={`swg-date-inp${
                                                isLateVsMs || isOverDeadline || isInverse
                                                  ? ' err'
                                                  : ''
                                              }`}
                                              aria-label={`${task.title} 完成日`}
                                              disabled={!canEditSchedule}
                                              value={
                                                dragFlight?.taskId === task.id
                                                  ? dragFlight.dueIso
                                                  : task.due_date ?? ''
                                              }
                                              onChange={(e) =>
                                                onPatchTaskField?.(
                                                  task,
                                                  'due_date',
                                                  e.target.value
                                                )
                                              }
                                            />
                                          </>
                                        ) : (
                                          <div className="swg-due-col">
                                            {canEditSchedule && onPatchTaskField ? (
                                              <input
                                                type="date"
                                                className={`swg-date-inp${
                                                  isLateVsMs || isOverDeadline || isInverse
                                                    ? ' err'
                                                    : ''
                                                }`}
                                                aria-label={`${task.title} 完成日`}
                                                value={
                                                  dragFlight?.taskId === task.id
                                                    ? dragFlight.dueIso
                                                    : task.due_date ?? ''
                                                }
                                                onChange={(e) =>
                                                  onPatchTaskField(
                                                    task,
                                                    'due_date',
                                                    e.target.value
                                                  )
                                                }
                                              />
                                            ) : (
                                              <span
                                                className={`swg-date-txt${
                                                  isLateVsMs || isOverDeadline ? ' err' : ''
                                                }`}
                                              >
                                                {hasDates ? formatMD(dueIso) : '未排'}
                                              </span>
                                            )}
                                          </div>
                                        )}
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
                                                  {dragFlight?.taskId === task.id
                                                    ? formatMD(dragFlight.dueIso)
                                                    : formatMD(dueIso)}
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
                                                      e.key === 'ArrowRight') &&
                                                    onPatchTaskField
                                                  ) {
                                                    e.preventDefault();
                                                    const delta =
                                                      e.key === 'ArrowLeft' ? -1 : 1;
                                                    const nextIso = addDays(dueIso, delta);
                                                    if (nextIso >= startIso) {
                                                      void onPatchTaskField(
                                                        task,
                                                        'due_date',
                                                        nextIso
                                                      );
                                                    }
                                                  }
                                                }}
                                              />
                                            )}
                                          </>
                                        ) : (
                                          <button
                                            type="button"
                                            className="swg-offscreen-jump"
                                            onClick={() => {
                                              setManualRange(true);
                                              setOriginOffset(
                                                diffDays(today, startIso) - 2
                                              );
                                            }}
                                          >
                                            移至 {formatMD(dueIso)} →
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
  );
}
