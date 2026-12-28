'use client';

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { IconChev, IconTick } from '@/components/Icons';
import {
  addDays,
  diffDays,
  formatMD,
  mondayOf,
  parseDate,
  todayIso,
} from '@/lib/dates';
import {
  getAllDependencyEdges,
  getConnectedDependencyEdges,
  getPredecessors,
  getSuccessors,
  getValidMilestones,
} from '@/lib/dependencies';
import {
  formatShortMemberName,
  formatTaskAssignees,
  getTaskAssigneeIds,
  type AssigneeOption,
  type PlanMilestone,
  type PlanPhase,
  type TaskRecord,
} from '@/lib/types';

export interface GanttChartProps {
  phases: PlanPhase[];
  milestones: PlanMilestone[];
  tasks: TaskRecord[];
  assignees: AssigneeOption[];
  dependencies?: Record<string, string[]>;
  taskAssignees?: Record<string, string[]>;
  projectDeadline: string | null;
  projectDeadlineLabel?: string;
  filterMemberId?: string;
  isPm?: boolean;
  onEditSchedule?: () => void;
  onInspectTask?: (task: TaskRecord) => void;
  onOpenDelayRescue?: (task: TaskRecord) => void;
  compact?: boolean;
}

type ZoomMode = 'month' | 'week' | 'day';

interface TickItem {
  key: string;
  date: string;
  x: number;
  label: string;
  subLabel?: string;
  major: boolean;
  isCurrent?: boolean;
}

type FlatRow =
  | {
      kind: 'phase';
      key: string;
      height: number;
      phase: PlanPhase;
      isOpen: boolean;
      isCurrent: boolean;
    }
  | {
      kind: 'group';
      key: string;
      height: number;
      label: string;
    }
  | {
      kind: 'milestone';
      key: string;
      height: number;
      milestone: PlanMilestone;
      indentPx: number;
      hasChildren: boolean;
      isOpen: boolean;
      isNext: boolean;
    }
  | {
      kind: 'task';
      key: string;
      height: number;
      task: TaskRecord;
      span: { s: string; e: string };
      indentPx: number;
    };

const LEFT_COL_WIDTH = 224;
const HEADER_HEIGHT = 56;
const PHASE_HEIGHT = 44;
const GROUP_HEIGHT = 38;
const MILESTONE_HEIGHT = 38;
const TASK_HEIGHT = 38;
const MAX_PX_PER_DAY = 72;
const WEEK_THRESHOLD_PX = 7.5;
const DAY_THRESHOLD_PX = 34;
const WK_CHARS = '日一二三四五六';

function getTaskSpan(t: TaskRecord): { s: string; e: string } | null {
  if (t.start_date && t.due_date && t.start_date <= t.due_date) {
    return { s: t.start_date, e: t.due_date };
  }
  if (t.due_date && !t.start_date) {
    return { s: t.due_date, e: t.due_date };
  }
  if (t.start_date && !t.due_date) {
    return { s: t.start_date, e: t.start_date };
  }
  return null;
}

function toIsoDate(y: number, mZeroBased: number, d: number): string {
  const dt = new Date(y, mZeroBased, d);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(
    dt.getDate()
  ).padStart(2, '0')}`;
}

function firstOfMonthIso(iso: string): string {
  const d = parseDate(iso);
  return toIsoDate(d.getFullYear(), d.getMonth(), 1);
}

function nextMonthIso(iso: string): string {
  const d = parseDate(iso);
  return toIsoDate(d.getFullYear(), d.getMonth() + 1, 1);
}

function buildTicks(
  rangeStart: string,
  rangeEnd: string,
  pxPerDay: number,
  today: string
): { mode: ZoomMode; ticks: TickItem[]; weekendBands: Array<{ x: number; w: number }> } {
  const totalDays = diffDays(rangeStart, rangeEnd) + 1;
  const xOf = (iso: string) => diffDays(rangeStart, iso) * pxPerDay;
  const weekendBands: Array<{ x: number; w: number }> = [];

  if (pxPerDay >= DAY_THRESHOLD_PX) {
    // Day mode: show every day, plus subtle weekend shading
    const ticks: TickItem[] = [];
    const showWeekday = pxPerDay >= 50;
    let lastLabelRight = -1000;
    const estWidth = showWeekday ? 48 : 34;

    for (let i = 0; i < totalDays; i++) {
      const iso = addDays(rangeStart, i);
      const dt = parseDate(iso);
      const dow = dt.getDay();
      const x = i * pxPerDay;
      if (dow === 0 || dow === 6) {
        weekendBands.push({ x, w: pxPerDay });
      }
      const canLabel = x >= lastLabelRight + 4;
      if (canLabel) {
        lastLabelRight = x + estWidth;
      }
      ticks.push({
        key: `d-${iso}`,
        date: iso,
        x,
        label: canLabel
          ? showWeekday
            ? `${dt.getMonth() + 1}/${dt.getDate()} ${WK_CHARS[dow]}`
            : `${dt.getMonth() + 1}/${dt.getDate()}`
          : '',
        major: dow === 1 || dt.getDate() === 1,
        isCurrent: iso === today,
      });
    }
    return { mode: 'day', ticks, weekendBands };
  }

  if (pxPerDay >= WEEK_THRESHOLD_PX) {
    // Week mode: Mondays formatted as M/D (e.g. 11/23, 11/30, 12/7)
    const ticks: TickItem[] = [];
    const wkToday = mondayOf(today);
    let cursor = mondayOf(rangeStart);
    if (cursor < rangeStart) {
      cursor = addDays(cursor, 7);
    }
    let lastLabelRight = -1000;
    const minLabelGap = 46;

    while (cursor <= rangeEnd) {
      const x = xOf(cursor);
      const canLabel = x >= lastLabelRight + 6;
      if (canLabel) {
        lastLabelRight = x + minLabelGap;
      }
      ticks.push({
        key: `w-${cursor}`,
        date: cursor,
        x,
        label: canLabel ? formatMD(cursor) : '',
        major: true,
        isCurrent: cursor === wkToday,
      });
      cursor = addDays(cursor, 7);
    }
    return { mode: 'week', ticks, weekendBands };
  }

  // Month mode: Major ticks on 1st of each month (e.g. 9/1, 10/1, 11/1);
  // Minor ticks on 15th shown faintly as "15" only when horizontal space allows.
  // Prioritize 1st-of-month labels on narrow viewports so labels never overlap.
  const majorDates: string[] = [];
  let cursor = firstOfMonthIso(rangeStart);
  if (cursor < rangeStart) {
    cursor = nextMonthIso(cursor);
  }
  while (cursor <= rangeEnd) {
    majorDates.push(cursor);
    cursor = nextMonthIso(cursor);
  }

  const majorTicks: TickItem[] = [];
  let lastMajorLabelRight = -1000;
  const majorLabelWidth = 34;
  const labeledMajorXs: number[] = [];

  for (const iso of majorDates) {
    const dt = parseDate(iso);
    const x = xOf(iso);
    const canLabel = x >= lastMajorLabelRight + 8;
    if (canLabel) {
      lastMajorLabelRight = x + majorLabelWidth;
      labeledMajorXs.push(x);
    }
    majorTicks.push({
      key: `m-${iso}`,
      date: iso,
      x,
      label: canLabel ? `${dt.getMonth() + 1}/1` : '',
      subLabel:
        canLabel && (dt.getMonth() === 0 || iso === majorDates[0])
          ? String(dt.getFullYear())
          : undefined,
      major: true,
      isCurrent:
        iso.slice(0, 7) === today.slice(0, 7),
    });
  }

  const ticks: TickItem[] = [...majorTicks];

  // Add 15th minor ticks with clearance check against neighboring major labels
  const minorMinClearance = 28;
  let mCursor = firstOfMonthIso(rangeStart);
  while (mCursor <= rangeEnd) {
    const dt = parseDate(mCursor);
    const midIso = toIsoDate(dt.getFullYear(), dt.getMonth(), 15);
    if (midIso >= rangeStart && midIso <= rangeEnd) {
      const x = xOf(midIso);
      const hasRoom = labeledMajorXs.every(
        (mx) => Math.abs(x - mx) >= minorMinClearance
      );
      ticks.push({
        key: `m15-${midIso}`,
        date: midIso,
        x,
        label: hasRoom ? '15' : '',
        major: false,
      });
    }
    mCursor = nextMonthIso(mCursor);
  }

  ticks.sort((a, b) => a.x - b.x);
  return { mode: 'month', ticks, weekendBands };
}

export function GanttChart({
  phases,
  milestones,
  tasks,
  assignees,
  dependencies = {},
  taskAssignees,
  projectDeadline,
  projectDeadlineLabel = 'Deadline',
  filterMemberId = 'all',
  isPm = false,
  onEditSchedule,
  onInspectTask,
  onOpenDelayRescue,
  compact = false,
}: GanttChartProps) {
  const [phClosed, setPhClosed] = useState<Record<string, boolean>>({});
  const [msClosed, setMsClosed] = useState<Record<string, boolean>>({});
  const [onlyDelayFilter, setOnlyDelayFilter] = useState<boolean>(false);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [showDependencies, setShowDependencies] = useState<boolean>(true);
  const [zoomPxPerDay, setZoomPxPerDay] = useState<number | null>(null);
  const [forceIncludeToday, setForceIncludeToday] = useState(false);
  const [viewportWidth, setViewportWidth] = useState<number>(860);
  const [isPanning, setIsPanning] = useState(false);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const pendingScrollLeftRef = useRef<number | null>(null);
  const panStateRef = useRef<{
    active: boolean;
    moved: boolean;
    startX: number;
    startScrollLeft: number;
  }>({ active: false, moved: false, startX: 0, startScrollLeft: 0 });

  const today = todayIso();
  const assigneeMap = useMemo(
    () => new Map(assignees.map((a) => [a.id, a.display_name])),
    [assignees]
  );

  const validMilestones = useMemo(
    () => getValidMilestones(milestones),
    [milestones]
  );
  const phaseIdSet = useMemo(() => new Set(phases.map((p) => p.id)), [phases]);
  const milestoneIds = useMemo(
    () => new Set(validMilestones.map((m) => m.id)),
    [validMilestones]
  );
  const taskMap = useMemo(() => new Map(tasks.map((t) => [t.id, t])), [tasks]);

  // Collect all scheduled dates
  const dated = useMemo(() => {
    const arr: string[] = [];
    for (const ph of phases) {
      if (ph.s && ph.e && ph.s <= ph.e) arr.push(ph.s, ph.e);
    }
    for (const m of validMilestones) {
      if (m.date) arr.push(m.date);
    }
    for (const t of tasks) {
      const sp = getTaskSpan(t);
      if (sp) arr.push(sp.s, sp.e);
    }
    return arr;
  }, [phases, validMilestones, tasks]);

  const unscheduledNames = useMemo(
    () => [
      ...phases.filter((x) => !(x.s && x.e)).map((x) => x.name || '未命名階段'),
      ...validMilestones
        .filter((m) => !m.date)
        .map((m) => m.name || '未命名里程碑'),
      ...tasks.filter((t) => !getTaskSpan(t)).map((t) => t.title || '未命名任務'),
    ],
    [phases, validMilestones, tasks]
  );

  // Measure timeline viewport width responsively
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const measure = () => {
      const nextW = Math.max(280, el.clientWidth - LEFT_COL_WIDTH);
      setViewportWidth((prev) => (Math.abs(prev - nextW) > 1 ? nextW : prev));
    };
    measure();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(measure);
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [dated.length]);

  // Compute full timeline bounds [rangeStart, rangeEnd]
  const { rangeStart, rangeEnd, totalDays } = useMemo(() => {
    if (dated.length === 0) {
      return { rangeStart: today, rangeEnd: addDays(today, 27), totalDays: 28 };
    }
    const baseDates = [...dated];
    if (projectDeadline) baseDates.push(projectDeadline);
    baseDates.sort();
    const minItem = baseDates[0];
    const maxItem = baseDates[baseDates.length - 1];

    // Include today automatically if it's within 35 days of the project span, or when explicitly requested
    const includeToday =
      forceIncludeToday ||
      (today >= addDays(minItem, -35) && today <= addDays(maxItem, 35));
    if (includeToday) {
      baseDates.push(today);
      baseDates.sort();
    }

    const earliest = baseDates[0];
    const latest = baseDates[baseDates.length - 1];
    const rawSpan = diffDays(earliest, latest) + 1;

    let start: string;
    let end: string;

    if (rawSpan >= 75) {
      // Long-term project (e.g. Sep -> next Jun): align cleanly to 1st of starting month
      start = firstOfMonthIso(earliest);
      end = addDays(latest, 7);
    } else {
      // Short/medium project (e.g. late Nov -> mid Jan): align cleanly to Monday
      start = mondayOf(addDays(earliest, -2));
      end = addDays(latest, 5);
      if (diffDays(start, end) < 13) {
        end = addDays(start, 13);
      }
    }

    return {
      rangeStart: start,
      rangeEnd: end,
      totalDays: diffDays(start, end) + 1,
    };
  }, [dated, projectDeadline, today, forceIncludeToday]);

  const fitPxPerDay = useMemo(
    () => Math.max(1.2, (viewportWidth - 16) / Math.max(totalDays, 1)),
    [viewportWidth, totalDays]
  );

  const pxPerDay = useMemo(() => {
    if (zoomPxPerDay === null) return fitPxPerDay;
    return Math.min(MAX_PX_PER_DAY, Math.max(fitPxPerDay, zoomPxPerDay));
  }, [zoomPxPerDay, fitPxPerDay]);

  const isFullView = zoomPxPerDay === null || pxPerDay <= fitPxPerDay * 1.015;
  const timelineWidth = Math.max(
    viewportWidth,
    Math.ceil(totalDays * pxPerDay) + 16
  );

  const dayToX = useCallback(
    (iso: string) => diffDays(rangeStart, iso) * pxPerDay,
    [rangeStart, pxPerDay]
  );
  const dayCenterX = useCallback(
    (iso: string) => (diffDays(rangeStart, iso) + 0.5) * pxPerDay,
    [rangeStart, pxPerDay]
  );

  // Sync scrollLeft synchronously before paint after zoom changes
  useLayoutEffect(() => {
    if (pendingScrollLeftRef.current !== null && scrollRef.current) {
      scrollRef.current.scrollLeft = pendingScrollLeftRef.current;
      pendingScrollLeftRef.current = null;
    }
  }, [pxPerDay, rangeStart, rangeEnd]);

  // Keep latest values in a ref for the non-passive native wheel listener
  const wheelStateRef = useRef({
    pxPerDay,
    fitPxPerDay,
    viewportWidth,
  });
  wheelStateRef.current = { pxPerDay, fitPxPerDay, viewportWidth };

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;

    const handleWheel = (e: WheelEvent) => {
      const rect = el.getBoundingClientRect();
      const cursorInTimeline = e.clientX - rect.left - LEFT_COL_WIDTH;
      // Only zoom when cursor hovers over the timeline area (right of fixed task column)
      if (cursorInTimeline < 0) return;

      // Let pure horizontal trackpad gestures scroll naturally
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX) || e.deltaY === 0) return;

      e.preventDefault();

      const { pxPerDay: curPx, fitPxPerDay: curFit } = wheelStateRef.current;
      const anchorDayFloat = (el.scrollLeft + cursorInTimeline) / curPx;

      // Wheel up (deltaY < 0) -> Zoom IN; Wheel down (deltaY > 0) -> Zoom OUT
      const stepFactor = e.deltaY < 0 ? 1.28 : 1 / 1.28;
      const rawNext = curPx * stepFactor;

      if (rawNext <= curFit * 1.015) {
        pendingScrollLeftRef.current = 0;
        setZoomPxPerDay(null);
        return;
      }

      const nextPx = Math.min(MAX_PX_PER_DAY, Math.max(curFit, rawNext));
      pendingScrollLeftRef.current = Math.max(
        0,
        anchorDayFloat * nextPx - cursorInTimeline
      );
      setZoomPxPerDay(nextPx);
    };

    el.addEventListener('wheel', handleWheel, { passive: false });
    return () => el.removeEventListener('wheel', handleWheel);
  }, [dated.length]);

  const zoomAtCenter = useCallback(
    (factor: number) => {
      const el = scrollRef.current;
      const centerOffset = viewportWidth / 2;
      const curScroll = el ? el.scrollLeft : 0;
      const anchorDayFloat = (curScroll + centerOffset) / pxPerDay;
      const rawNext = pxPerDay * factor;

      if (rawNext <= fitPxPerDay * 1.015) {
        pendingScrollLeftRef.current = 0;
        setZoomPxPerDay(null);
        return;
      }

      const nextPx = Math.min(MAX_PX_PER_DAY, Math.max(fitPxPerDay, rawNext));
      pendingScrollLeftRef.current = Math.max(
        0,
        anchorDayFloat * nextPx - centerOffset
      );
      setZoomPxPerDay(nextPx);
    },
    [pxPerDay, fitPxPerDay, viewportWidth]
  );

  const handleZoomFit = useCallback(() => {
    setForceIncludeToday(false);
    pendingScrollLeftRef.current = 0;
    setZoomPxPerDay(null);
    if (scrollRef.current) {
      scrollRef.current.scrollLeft = 0;
    }
  }, []);

  const handleGoToToday = useCallback(() => {
    const needsRangeExpand = today < rangeStart || today > rangeEnd;
    if (needsRangeExpand) {
      setForceIncludeToday(true);
    }
    const targetPx = Math.max(pxPerDay, Math.min(18, MAX_PX_PER_DAY));
    const el = scrollRef.current;
    const desiredScroll = Math.max(
      0,
      (diffDays(rangeStart, today) + 0.5) * targetPx - viewportWidth / 2
    );
    if (targetPx > fitPxPerDay * 1.015) {
      pendingScrollLeftRef.current = desiredScroll;
      setZoomPxPerDay(targetPx);
    } else if (el) {
      el.scrollTo({ left: desiredScroll, behavior: 'smooth' });
    }
  }, [today, rangeStart, rangeEnd, pxPerDay, fitPxPerDay, viewportWidth]);

  // Drag-to-pan on empty timeline space
  const handleTimelineMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement;
    if (target.closest('button, [data-gantt-clickable="true"]')) return;
    const el = scrollRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (e.clientX - rect.left < LEFT_COL_WIDTH) return;

    panStateRef.current = {
      active: true,
      moved: false,
      startX: e.clientX,
      startScrollLeft: el.scrollLeft,
    };
    setIsPanning(true);
  };

  useEffect(() => {
    if (!isPanning) return;
    const onMove = (e: MouseEvent) => {
      if (!panStateRef.current.active || !scrollRef.current) return;
      const dx = e.clientX - panStateRef.current.startX;
      if (Math.abs(dx) > 3) panStateRef.current.moved = true;
      scrollRef.current.scrollLeft = panStateRef.current.startScrollLeft - dx;
    };
    const onUp = () => {
      panStateRef.current.active = false;
      setIsPanning(false);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [isPanning]);

  const { mode: zoomMode, ticks, weekendBands } = useMemo(
    () => buildTicks(rangeStart, rangeEnd, pxPerDay, today),
    [rangeStart, rangeEnd, pxPerDay, today]
  );

  const overdueTaskIdSet = useMemo(() => {
    const s = new Set<string>();
    for (const t of tasks) {
      if (t.progress_status !== 'done' && t.due_date && t.due_date < today) {
        s.add(t.id);
      }
    }
    return s;
  }, [tasks, today]);

  const delayedOrBlockedCount = useMemo(
    () =>
      tasks.filter(
        (t) =>
          t.progress_status !== 'done' &&
          (overdueTaskIdSet.has(t.id) ||
            Boolean(t.blocker) ||
            t.progress_status === 'blocked')
      ).length,
    [tasks, overdueTaskIdSet]
  );

  // Build ordered flat rows (supporting phases, direct project milestones, and ungrouped tasks)
  const { rows, taskGeometry, totalBodyHeight } = useMemo(() => {
    const sortMs = (list: PlanMilestone[]) =>
      list
        .slice()
        .sort((a, b) =>
          (a.date || '9999') < (b.date || '9999')
            ? -1
            : (a.date || '9999') > (b.date || '9999')
              ? 1
              : 0
        );

    const directMiles = sortMs(
      validMilestones.filter((m) => !m.ph || !phaseIdSet.has(m.ph))
    );
    const orderedMiles = [
      ...phases.flatMap((ph) =>
        sortMs(validMilestones.filter((m) => m.ph === ph.id))
      ),
      ...directMiles,
    ];
    const nextMilestone = orderedMiles.find((m) => m.st !== 'ok') || null;
    const curPhaseId = nextMilestone ? nextMilestone.ph : phases[0]?.id;

    const matchesDelayFilter = (t: TaskRecord) =>
      !onlyDelayFilter ||
      (t.progress_status !== 'done' &&
        (overdueTaskIdSet.has(t.id) ||
          Boolean(t.blocker) ||
          t.progress_status === 'blocked'));

    const flatRows: FlatRow[] = [];

    const pushMilestoneAndTasks = (
      m: PlanMilestone,
      msIndent: number,
      taskIndent: number
    ) => {
      const mTasks = tasks
        .filter((t) => t.milestone_id === m.id && getTaskSpan(t) && matchesDelayFilter(t))
        .slice()
        .sort((a, b) => (getTaskSpan(a)!.s < getTaskSpan(b)!.s ? -1 : 1));
      if (onlyDelayFilter && mTasks.length === 0) return;

      const isMsOpen = onlyDelayFilter ? true : !msClosed[m.id];
      flatRows.push({
        kind: 'milestone',
        key: `ms-${m.id}`,
        height: MILESTONE_HEIGHT,
        milestone: m,
        indentPx: msIndent,
        hasChildren: mTasks.length > 0,
        isOpen: isMsOpen,
        isNext: Boolean(nextMilestone && nextMilestone.id === m.id),
      });
      if (isMsOpen) {
        for (const t of mTasks) {
          const sp = getTaskSpan(t);
          if (!sp) continue;
          flatRows.push({
            kind: 'task',
            key: `tk-${t.id}`,
            height: TASK_HEIGHT,
            task: t,
            span: sp,
            indentPx: taskIndent,
          });
        }
      }
    };

    // 1. Phases -> Milestones -> Tasks
    for (const ph of phases) {
      const phMiles = sortMs(validMilestones.filter((m) => m.ph === ph.id));
      if (onlyDelayFilter) {
        const hasDelayedInPh = phMiles.some((m) =>
          tasks.some((t) => t.milestone_id === m.id && getTaskSpan(t) && matchesDelayFilter(t))
        );
        if (!hasDelayedInPh) continue;
      }
      const isPhOpen = onlyDelayFilter ? true : !phClosed[ph.id];
      flatRows.push({
        kind: 'phase',
        key: `ph-${ph.id}`,
        height: PHASE_HEIGHT,
        phase: ph,
        isOpen: isPhOpen,
        isCurrent: ph.id === curPhaseId,
      });
      if (isPhOpen) {
        for (const m of phMiles) {
          pushMilestoneAndTasks(m, 28, 52);
        }
      }
    }

    // 2. Direct project milestones (when Step 2 skipped or unphased milestones exist)
    const visibleDirectMiles = onlyDelayFilter
      ? directMiles.filter((m) =>
          tasks.some((t) => t.milestone_id === m.id && getTaskSpan(t) && matchesDelayFilter(t))
        )
      : directMiles;

    if (visibleDirectMiles.length > 0) {
      if (phases.length > 0) {
        flatRows.push({
          kind: 'group',
          key: 'grp-direct-ms',
          height: GROUP_HEIGHT,
          label: '專案里程碑',
        });
      }
      for (const m of visibleDirectMiles) {
        pushMilestoneAndTasks(m, phases.length > 0 ? 20 : 12, phases.length > 0 ? 44 : 36);
      }
    }

    // 3. Ungrouped scheduled tasks
    const ungroupedScheduledTasks = tasks
      .filter(
        (t) =>
          (!t.milestone_id || !milestoneIds.has(t.milestone_id)) &&
          getTaskSpan(t) &&
          matchesDelayFilter(t)
      )
      .slice()
      .sort((a, b) => (getTaskSpan(a)!.s < getTaskSpan(b)!.s ? -1 : 1));

    if (ungroupedScheduledTasks.length > 0) {
      if (phases.length > 0 || visibleDirectMiles.length > 0) {
        flatRows.push({
          kind: 'group',
          key: 'grp-ungrouped',
          height: GROUP_HEIGHT,
          label: '一般任務',
        });
      }
      for (const t of ungroupedScheduledTasks) {
        const sp = getTaskSpan(t);
        if (!sp) continue;
        flatRows.push({
          kind: 'task',
          key: `tk-${t.id}`,
          height: TASK_HEIGHT,
          task: t,
          span: sp,
          indentPx: phases.length > 0 || visibleDirectMiles.length > 0 ? 32 : 16,
        });
      }
    }

    // Compute exact pixel rects for every visible task bar (used for SVG dependency lines)
    const geom = new Map<
      string,
      { leftX: number; rightX: number; centerY: number }
    >();
    let yCursor = HEADER_HEIGHT;
    for (const row of flatRows) {
      if (row.kind === 'task') {
        const leftX = dayToX(row.span.s);
        const barW = Math.max(
          (diffDays(row.span.s, row.span.e) + 1) * pxPerDay,
          row.task.progress_status === 'done' ? 18 : 12
        );
        geom.set(row.task.id, {
          leftX,
          rightX: leftX + barW,
          centerY: yCursor + row.height / 2,
        });
      }
      yCursor += row.height;
    }

    return {
      rows: flatRows,
      taskGeometry: geom,
      totalBodyHeight: yCursor,
    };
  }, [
    phases,
    validMilestones,
    phaseIdSet,
    milestoneIds,
    tasks,
    phClosed,
    msClosed,
    onlyDelayFilter,
    overdueTaskIdSet,
    dayToX,
    pxPerDay,
  ]);

  // All project dependency edges (shown whenever "顯示依賴線" is ON)
  const allDependencyEdges = useMemo(
    () => getAllDependencyEdges(dependencies),
    [dependencies]
  );

  // Dependency graph for currently selected task
  const dependencyOverlay = useMemo(() => {
    if (!selectedTaskId) return null;
    if (!taskMap.has(selectedTaskId)) return null;
    const { edges, connectedTaskIds } = getConnectedDependencyEdges(
      selectedTaskId,
      dependencies
    );
    const directPreds = getPredecessors(selectedTaskId, dependencies).filter((id) =>
      taskMap.has(id)
    );
    const directSuccs = getSuccessors(selectedTaskId, dependencies).filter((id) =>
      taskMap.has(id)
    );
    const edgeRoleMap = new Map<string, 'direct' | 'chain'>();
    for (const e of edges) {
      edgeRoleMap.set(`${e.from}->${e.to}`, e.direct ? 'direct' : 'chain');
    }
    return { edges, edgeRoleMap, connectedTaskIds, directPreds, directSuccs };
  }, [selectedTaskId, dependencies, taskMap]);

  // Clicking a task automatically expands any collapsed phase/milestone containing its connected tasks
  const handleSelectTask = useCallback(
    (taskId: string) => {
      if (selectedTaskId === taskId) {
        setSelectedTaskId(null);
        return;
      }
      setSelectedTaskId(taskId);
      const { connectedTaskIds } = getConnectedDependencyEdges(taskId, dependencies);
      if (connectedTaskIds.size > 1) {
        setPhClosed((prev) => {
          const next = { ...prev };
          let changed = false;
          for (const cid of connectedTaskIds) {
            const tk = taskMap.get(cid);
            if (tk?.milestone_id) {
              const ms = validMilestones.find((m) => m.id === tk.milestone_id);
              if (ms?.ph && next[ms.ph]) {
                next[ms.ph] = false;
                changed = true;
              }
            }
          }
          return changed ? next : prev;
        });
        setMsClosed((prev) => {
          const next = { ...prev };
          let changed = false;
          for (const cid of connectedTaskIds) {
            const tk = taskMap.get(cid);
            if (tk?.milestone_id && next[tk.milestone_id]) {
              next[tk.milestone_id] = false;
              changed = true;
            }
          }
          return changed ? next : prev;
        });
      }
    },
    [selectedTaskId, dependencies, taskMap, validMilestones]
  );

  if (dated.length === 0) {
    return (
      <div data-testid="gantt-section">
        <div className="gempty">
          <span>尚無已排程的任務或階段。設定任務起訖日後，這裡會自動顯示甘特圖。</span>
          {isPm && onEditSchedule && (
            <button className="btn" type="button" onClick={onEditSchedule}>
              到規劃流程設定時程
            </button>
          )}
        </div>
        {unscheduledNames.length > 0 && (
          <p className="uns">未排程：{unscheduledNames.join('、')}</p>
        )}
      </div>
    );
  }

  const acceptedMilestones = useMemo(
    () => validMilestones.filter((m) => m.st === 'ok'),
    [validMilestones]
  );
  const allAcceptedCollapsed =
    acceptedMilestones.length > 0 &&
    acceptedMilestones.every((m) => Boolean(msClosed[m.id]));

  const toggleCollapseAccepted = () => {
    setMsClosed((prev) => {
      const next = { ...prev };
      const target = !allAcceptedCollapsed;
      for (const m of acceptedMilestones) {
        next[m.id] = target;
      }
      return next;
    });
  };

  const todayInRange = today >= rangeStart && today <= rangeEnd;
  const todayX = dayCenterX(today);
  const deadlineInRange = Boolean(
    projectDeadline && projectDeadline >= rangeStart && projectDeadline <= rangeEnd
  );
  const deadlineX = projectDeadline ? dayCenterX(projectDeadline) : 0;

  const zoomModeLabel =
    zoomMode === 'month' ? '月尺度' : zoomMode === 'week' ? '週尺度' : '日尺度';

  const selectedTask = selectedTaskId ? taskMap.get(selectedTaskId) ?? null : null;

  return (
    <div data-testid="gantt-section">
      <div className="gbox">
        {/* Primary action toolbar */}
        <div className="gtoolbar" role="toolbar" aria-label="甘特圖操作列">
          <div className="gctrls">
            <span className="gscale-pill" data-testid="gantt-zoom-mode" data-zoom-mode={zoomMode}>
              {zoomModeLabel}
            </span>
            <div className="gzoom-group" role="group" aria-label="時間軸縮放">
              <button
                type="button"
                className="gbtn"
                data-testid="gantt-zoom-out"
                aria-label="縮小時間軸"
                title="縮小（滾輪向下）"
                disabled={isFullView}
                onClick={() => zoomAtCenter(1 / 1.35)}
              >
                −
              </button>
              <button
                type="button"
                className="gbtn"
                data-testid="gantt-zoom-in"
                aria-label="放大時間軸"
                title="放大（滾輪向上）"
                disabled={pxPerDay >= MAX_PX_PER_DAY - 0.5}
                onClick={() => zoomAtCenter(1.35)}
              >
                ＋
              </button>
            </div>
            <button
              type="button"
              className="gbtn text"
              data-testid="gantt-goto-today"
              onClick={handleGoToToday}
              title={`聚焦今日（${formatMD(today)}）附近`}
            >
              今日 {formatMD(today)}
            </button>
            <button
              type="button"
              className={`gbtn text ${isFullView ? 'active' : ''}`}
              data-testid="gantt-zoom-fit"
              onClick={handleZoomFit}
            >
              全期
            </button>
            {delayedOrBlockedCount > 0 && (
              <button
                type="button"
                className={`gbtn text gbtn-delay ${onlyDelayFilter ? 'active' : ''}`}
                data-testid="gantt-filter-overdue"
                aria-pressed={onlyDelayFilter}
                onClick={() => setOnlyDelayFilter((prev) => !prev)}
              >
                僅看延誤／卡關 ({delayedOrBlockedCount})
              </button>
            )}
            {acceptedMilestones.length > 0 && (
              <button
                type="button"
                className="gbtn text"
                onClick={toggleCollapseAccepted}
              >
                {allAcceptedCollapsed ? '展開已驗收' : '收合已驗收'}
              </button>
            )}
            <button
              type="button"
              role="switch"
              aria-checked={showDependencies}
              className={`gdep-switch ${showDependencies ? 'on' : ''}`}
              data-testid="gantt-toggle-deps"
              onClick={() => setShowDependencies((prev) => !prev)}
            >
              <span className="gdep-track" aria-hidden="true">
                <i className="gdep-thumb" />
              </span>
              <span>顯示依賴線</span>
            </button>
          </div>
        </div>

        {/* Secondary status legend */}
        <div className="glegend-bar" aria-label="狀態圖例">
          <div className="glegend">
            <span className="gleg-item">
              <i className="gleg-bar delay" />已逾期 / Delay
            </span>
            <span className="gleg-item">
              <i className="gleg-bar done">✓</i>已完成
            </span>
            <span className="gleg-item">
              <i className="gleg-bar prog" />進行中
            </span>
            <span className="gleg-item">
              <i className="gleg-bar todo" />待開始
            </span>
            <span className="gleg-item">
              <i className="gleg-dia ok" />已驗收里程碑
            </span>
            <span className="gleg-item">
              <i className="gleg-dia plan" />待驗收里程碑
            </span>
          </div>
        </div>

        {/* Horizontally scrollable area with sticky fixed left column */}
        <div
          ref={scrollRef}
          className={`gscroll ${isPanning ? 'panning' : ''}`}
          data-testid="gantt-scroll-container"
          data-zoom-mode={zoomMode}
          data-px-per-day={pxPerDay.toFixed(2)}
          onMouseDown={handleTimelineMouseDown}
        >
          <div
            className="gcanvas"
            style={{
              width: LEFT_COL_WIDTH + timelineWidth,
              minHeight: totalBodyHeight,
            }}
          >
            {/* Vertical grid lines, past-time shading, weekend shading, Today & Project Deadline lines */}
            <div
              className="gov-v2"
              style={{
                left: LEFT_COL_WIDTH,
                width: timelineWidth,
                height: totalBodyHeight,
              }}
            >
              {/* Subtle past-time zone wash before Today so overdue tasks stand out immediately */}
              {todayInRange && todayX > 0 && (
                <i
                  aria-hidden="true"
                  style={{
                    position: 'absolute',
                    left: 0,
                    width: todayX,
                    top: HEADER_HEIGHT,
                    bottom: 0,
                    background: 'rgba(241, 245, 249, 0.58)',
                  }}
                />
              )}

              {/* Weekend subtle bands in day mode */}
              {weekendBands.map((wb, idx) => (
                <i
                  key={`wknd-${idx}`}
                  style={{
                    position: 'absolute',
                    left: wb.x,
                    width: wb.w,
                    top: HEADER_HEIGHT,
                    bottom: 0,
                    background: 'rgba(148, 163, 184, 0.055)',
                  }}
                />
              ))}

              {/* Gridlines aligned with ticks */}
              {ticks.map((tk) => (
                <i
                  key={`grid-${tk.key}`}
                  style={{
                    position: 'absolute',
                    left: tk.x,
                    top: HEADER_HEIGHT,
                    bottom: 0,
                    borderLeft: tk.major
                      ? '1px solid #EFF3F7'
                      : '1px dashed #F5F7FA',
                  }}
                />
              ))}

              {/* Today vertical marker with explicit date */}
              {todayInRange && (
                <>
                  <i
                    data-testid="gantt-today-line"
                    style={{
                      position: 'absolute',
                      left: todayX,
                      top: HEADER_HEIGHT,
                      bottom: 0,
                      width: 2,
                      background: '#0F766E',
                      zIndex: 2,
                    }}
                  />
                  <span
                    data-testid="gantt-today-badge"
                    title={`今日 ${today}`}
                    style={{
                      position: 'absolute',
                      left: Math.max(36, Math.min(timelineWidth - 38, todayX)),
                      top: HEADER_HEIGHT - 2,
                      transform: 'translate(-50%, -100%)',
                      fontSize: 11,
                      color: '#FFFFFF',
                      background: '#0F766E',
                      borderRadius: 4,
                      padding: '1px 7px',
                      fontWeight: 700,
                      whiteSpace: 'nowrap',
                      zIndex: 5,
                    }}
                  >
                    今日 {formatMD(today)}
                  </span>
                </>
              )}

              {/* Independent Project Deadline vertical marker */}
              {projectDeadline && deadlineInRange && (
                <>
                  <i
                    data-testid="gantt-deadline-line"
                    style={{
                      position: 'absolute',
                      left: deadlineX,
                      top: HEADER_HEIGHT,
                      bottom: 0,
                      width: 2,
                      background: '#01497C',
                      zIndex: 2,
                    }}
                  />
                  <span
                    data-testid="gantt-deadline-badge"
                    title={`${projectDeadlineLabel} ${projectDeadline}`}
                    style={{
                      position: 'absolute',
                      left: Math.max(52, Math.min(timelineWidth - 12, deadlineX)),
                      top: HEADER_HEIGHT - 2,
                      transform:
                        deadlineX > timelineWidth - 90
                          ? 'translate(-100%, -100%)'
                          : 'translate(-50%, -100%)',
                      fontSize: 11,
                      color: '#fff',
                      background: '#01497C',
                      borderRadius: 4,
                      padding: '0 6px',
                      fontWeight: 700,
                      whiteSpace: 'nowrap',
                      zIndex: 5,
                    }}
                  >
                    {projectDeadlineLabel || 'Deadline'} {formatMD(projectDeadline)}
                  </span>
                </>
              )}
            </div>

            {/* SVG Dependency Lines overlay (controlled by "顯示依賴線" switch) */}
            {showDependencies && allDependencyEdges.length > 0 && (
              <svg
                className="gdep-svg"
                data-testid="gantt-dependency-svg"
                width={timelineWidth}
                height={totalBodyHeight}
                style={{ left: LEFT_COL_WIDTH }}
                aria-hidden="true"
              >
                <defs>
                  <marker
                    id="gdep-arrow-default"
                    viewBox="0 0 10 10"
                    refX="8"
                    refY="5"
                    markerWidth="5.5"
                    markerHeight="5.5"
                    orient="auto-start-reverse"
                  >
                    <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#5C8AA6" />
                  </marker>
                  <marker
                    id="gdep-arrow-direct"
                    viewBox="0 0 10 10"
                    refX="8"
                    refY="5"
                    markerWidth="6.5"
                    markerHeight="6.5"
                    orient="auto-start-reverse"
                  >
                    <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#01497C" />
                  </marker>
                  <marker
                    id="gdep-arrow-chain"
                    viewBox="0 0 10 10"
                    refX="8"
                    refY="5"
                    markerWidth="5.5"
                    markerHeight="5.5"
                    orient="auto-start-reverse"
                  >
                    <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#2A6F97" />
                  </marker>
                  <marker
                    id="gdep-arrow-muted"
                    viewBox="0 0 10 10"
                    refX="8"
                    refY="5"
                    markerWidth="5"
                    markerHeight="5"
                    orient="auto-start-reverse"
                  >
                    <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#CBD5E1" />
                  </marker>
                </defs>
                {allDependencyEdges
                  .slice()
                  .sort((a, b) => {
                    // Draw highlighted edges on top of muted ones
                    const aKey = `${a.from}->${a.to}`;
                    const bKey = `${b.from}->${b.to}`;
                    const aHi = dependencyOverlay?.edgeRoleMap.has(aKey) ? 1 : 0;
                    const bHi = dependencyOverlay?.edgeRoleMap.has(bKey) ? 1 : 0;
                    return aHi - bHi;
                  })
                  .map((edge) => {
                    const fromRect = taskGeometry.get(edge.from);
                    const toRect = taskGeometry.get(edge.to);
                    if (!fromRect || !toRect) return null;

                    const edgeKey = `${edge.from}->${edge.to}`;
                    const role = dependencyOverlay
                      ? dependencyOverlay.edgeRoleMap.get(edgeKey) ?? 'muted'
                      : 'default';

                    const x1 = fromRect.rightX;
                    const y1 = fromRect.centerY;
                    const x2 = toRect.leftX;
                    const y2 = toRect.centerY;

                    let d: string;
                    if (x2 >= x1 + 14) {
                      const midX = x1 + Math.min(18, (x2 - x1) / 2);
                      d = `M ${x1} ${y1} L ${midX} ${y1} L ${midX} ${y2} L ${x2 - 2} ${y2}`;
                    } else {
                      const outX = x1 + 10;
                      const inX = Math.max(4, x2 - 12);
                      const midY =
                        y1 < y2 ? y1 + TASK_HEIGHT / 2 : y1 - TASK_HEIGHT / 2;
                      d = `M ${x1} ${y1} L ${outX} ${y1} L ${outX} ${midY} L ${inX} ${midY} L ${inX} ${y2} L ${x2 - 2} ${y2}`;
                    }

                    const stroke =
                      role === 'direct'
                        ? '#01497C'
                        : role === 'chain'
                          ? '#2A6F97'
                          : role === 'muted'
                            ? '#CBD5E1'
                            : '#8AA7BC';
                    const strokeWidth =
                      role === 'direct'
                        ? 2.2
                        : role === 'chain'
                          ? 1.7
                          : role === 'muted'
                            ? 1.0
                            : 1.3;
                    const strokeOpacity =
                      role === 'muted' ? 0.22 : role === 'default' ? 0.42 : 1;
                    const markerEnd =
                      role === 'direct'
                        ? 'url(#gdep-arrow-direct)'
                        : role === 'chain'
                          ? 'url(#gdep-arrow-chain)'
                          : role === 'muted'
                            ? 'url(#gdep-arrow-muted)'
                            : 'url(#gdep-arrow-default)';

                    return (
                      <path
                        key={edgeKey}
                        data-testid={`gantt-dep-line-${edge.from}-${edge.to}`}
                        data-dep-role={role}
                        d={d}
                        fill="none"
                        stroke={stroke}
                        strokeWidth={strokeWidth}
                        strokeOpacity={strokeOpacity}
                        strokeDasharray={role === 'chain' ? '4 3' : undefined}
                        markerEnd={markerEnd}
                      />
                    );
                  })}
              </svg>
            )}

            {/* Header Row */}
            <div className="grw-v2 hd" style={{ height: HEADER_HEIGHT }}>
              <div
                className="glb-v2 hd"
                style={{ width: LEFT_COL_WIDTH, height: HEADER_HEIGHT }}
              >
                <span>項目 / 任務</span>
              </div>
              <div
                className="gtk-v2 hd"
                style={{ width: timelineWidth, height: HEADER_HEIGHT }}
              >
                {ticks.map((tk) => (
                  <span
                    key={tk.key}
                    data-testid={tk.label ? 'gantt-tick' : undefined}
                    data-tick-type={tk.major ? 'major' : 'minor'}
                    data-tick-date={tk.date}
                    className={`gtick ${tk.major ? 'major' : 'minor'} ${
                      tk.isCurrent ? 'cur' : ''
                    }`}
                    style={{ left: tk.x + 4 }}
                  >
                    {tk.subLabel && <em className="gtick-yr">{tk.subLabel}</em>}
                    {tk.label}
                  </span>
                ))}
              </div>
            </div>

            {/* Body Rows */}
            {rows.map((row) => {
              if (row.kind === 'phase') {
                const ph = row.phase;
                return (
                  <div
                    key={row.key}
                    className="grw-v2 ph"
                    style={{ height: row.height }}
                  >
                    <div
                      className="glb-v2"
                      style={{
                        width: LEFT_COL_WIDTH,
                        paddingLeft: 10,
                        fontWeight: 700,
                        color: row.isCurrent ? 'var(--ink)' : 'var(--ink2)',
                      }}
                    >
                      <button
                        type="button"
                        className="gcar"
                        aria-expanded={row.isOpen}
                        aria-label={row.isOpen ? '收合階段' : '展開階段'}
                        onClick={() =>
                          setPhClosed((prev) => ({
                            ...prev,
                            [ph.id]: !prev[ph.id],
                          }))
                        }
                      >
                        <IconChev />
                      </button>
                      <span className="nm">{ph.name || '未命名階段'}</span>
                    </div>
                    <div
                      className="gtk-v2"
                      style={{ width: timelineWidth, height: row.height }}
                    >
                      {ph.s && ph.e && ph.s <= ph.e && (
                        <i
                          title={`${ph.name} ${formatMD(ph.s)}–${formatMD(ph.e)}`}
                          style={{
                            position: 'absolute',
                            left: dayToX(ph.s),
                            width: Math.max(
                              (diffDays(ph.s, ph.e) + 1) * pxPerDay,
                              12
                            ),
                            top: 12,
                            height: 20,
                            borderRadius: 10,
                            background: row.isCurrent ? '#B9D6E5' : '#E2E8F0',
                          }}
                        />
                      )}
                    </div>
                  </div>
                );
              }

              if (row.kind === 'group') {
                return (
                  <div
                    key={row.key}
                    className="grw-v2 ph"
                    style={{ height: row.height }}
                  >
                    <div
                      className="glb-v2"
                      style={{
                        width: LEFT_COL_WIDTH,
                        paddingLeft: 16,
                        fontWeight: 700,
                        color: 'var(--ink2)',
                      }}
                    >
                      <span className="nm">{row.label}</span>
                    </div>
                    <div
                      className="gtk-v2"
                      style={{ width: timelineWidth, height: row.height }}
                    />
                  </div>
                );
              }

              if (row.kind === 'milestone') {
                const m = row.milestone;
                const diaStyle: React.CSSProperties =
                  m.st === 'ok'
                    ? {
                        background: '#01497C',
                        border: '2px solid #01497C',
                      }
                    : m.st === 'fix'
                      ? {
                          background: '#FFFFFF',
                          border: '2.5px solid #B06A4C',
                        }
                      : row.isNext
                        ? {
                            background: '#FFFFFF',
                            border: '2.5px solid #01497C',
                          }
                        : {
                            background: '#FFFFFF',
                            border: '2px solid #468FAF',
                          };

                return (
                  <div
                    key={row.key}
                    className="grw-v2 ms"
                    style={{ height: row.height }}
                  >
                    <div
                      className="glb-v2"
                      style={{
                        width: LEFT_COL_WIDTH,
                        paddingLeft: row.indentPx,
                        fontSize: compact ? 14 : 15,
                        fontWeight: row.isNext ? 700 : 500,
                        color:
                          m.st === 'ok'
                            ? '#01497C'
                            : row.isNext
                              ? 'var(--ink)'
                              : 'var(--ink2)',
                      }}
                    >
                      {row.hasChildren ? (
                        <button
                          type="button"
                          className="gcar"
                          aria-expanded={row.isOpen}
                          aria-label={row.isOpen ? '收合里程碑' : '展開里程碑'}
                          onClick={() =>
                            setMsClosed((prev) => ({
                              ...prev,
                              [m.id]: !prev[m.id],
                            }))
                          }
                        >
                          <IconChev />
                        </button>
                      ) : (
                        <span style={{ width: 24, flex: 'none' }} />
                      )}
                      <i
                        className={`mdia ${
                          m.st === 'ok' ? 'ok' : m.st === 'fix' ? 'fx' : ''
                        }`}
                        data-milestone-status={m.st}
                      />
                      <span className="nm">{m.name || '未命名里程碑'}</span>
                    </div>
                    <div
                      className="gtk-v2"
                      style={{ width: timelineWidth, height: row.height }}
                    >
                      {m.date ? (
                        <>
                          <i
                            data-testid={`gantt-milestone-${m.id}`}
                            data-milestone-status={m.st}
                            title={`${m.name}｜${
                              m.st === 'ok'
                                ? '已驗收'
                                : m.st === 'fix'
                                  ? '需修正'
                                  : '待驗收'
                            }｜${formatMD(m.date)}`}
                            style={{
                              position: 'absolute',
                              left: dayCenterX(m.date) - 7,
                              top: 12,
                              width: 14,
                              height: 14,
                              transform: 'rotate(45deg)',
                              borderRadius: 2,
                              ...diaStyle,
                            }}
                          />
                          <span
                            style={{
                              position: 'absolute',
                              left: dayCenterX(m.date) + 13,
                              top: 9,
                              fontSize: 12,
                              color:
                                m.st === 'ok'
                                  ? '#01497C'
                                  : m.st === 'fix'
                                    ? 'var(--warn)'
                                    : 'var(--ink3)',
                              fontWeight: row.isNext || m.st === 'ok' ? 600 : 400,
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {formatMD(m.date)}
                            {m.st === 'ok' ? ' 已驗收' : ''}
                          </span>
                        </>
                      ) : (
                        <span
                          style={{
                            position: 'absolute',
                            left: 8,
                            top: 9,
                            fontSize: 12,
                            color: 'var(--mute)',
                          }}
                        >
                          未排程
                        </span>
                      )}
                    </div>
                  </div>
                );
              }

              // Task row
              const t = row.task;
              const sp = row.span;
              const leftX = dayToX(sp.s);
              const done = t.progress_status === 'done';
              const inProgress = t.progress_status === 'in_progress';
              const isBlocked =
                (Boolean(t.blocker) || t.progress_status === 'blocked') && !done;
              const isOverdue = overdueTaskIdSet.has(t.id);
              const overdueDays =
                isOverdue && t.due_date ? Math.abs(diffDays(today, t.due_date)) : 0;

              const barWidth = Math.max(
                (diffDays(sp.s, sp.e) + 1) * pxPerDay,
                done ? 18 : 12
              );
              const endX = leftX + barWidth;
              const taskAssigneeIds = getTaskAssigneeIds(t, taskAssignees);
              const memberDim =
                filterMemberId !== 'all' &&
                !taskAssigneeIds.includes(filterMemberId);
              const depDim =
                showDependencies &&
                dependencyOverlay !== null &&
                !dependencyOverlay.connectedTaskIds.has(t.id);
              const isSelected = selectedTaskId === t.id;
              const hasDeps =
                getPredecessors(t.id, dependencies).length > 0 ||
                getSuccessors(t.id, dependencies).length > 0;

              const shortOwnerNames = taskAssigneeIds
                .map((id) => assigneeMap.get(id))
                .filter((n): n is string => Boolean(n))
                .map((n) => formatShortMemberName(n));
              const ownerShort =
                shortOwnerNames.length > 0 ? shortOwnerNames.join('、') : '未分配';
              const fullOwnerName = formatTaskAssignees(
                t,
                taskAssignees,
                assigneeMap
              );

              // Status bar styling:
              // 已完成 = 深藍 #01497C 加 ✓
              // 已逾期 = 珊瑚紅警示條 (#FEE2E2 / #DC2626)
              // 進行中 = 中藍 #2A6F97
              // 待開始 = 淺色外框
              const barStyle: React.CSSProperties = done
                ? {
                    background: '#01497C',
                    border: '1.5px solid #01497C',
                    color: '#FFFFFF',
                  }
                : isOverdue
                  ? {
                      background: '#FEE2E2',
                      border: '1.5px solid #DC2626',
                      boxShadow: 'inset 4px 0 0 #B91C1C',
                    }
                  : inProgress || isBlocked
                    ? {
                        background: '#2A6F97',
                        border: '1.5px solid #2A6F97',
                        boxShadow: isBlocked ? 'inset 4px 0 0 #B06A4C' : undefined,
                      }
                    : {
                        background: '#F4F9FC',
                        border: '1.5px solid #61A5C2',
                      };

              const placeLabelLeft = endX > timelineWidth - 110 && leftX > 110;

              return (
                <div
                  key={row.key}
                  className={`grw-v2 tk ${isSelected ? 'selected' : ''} ${
                    isOverdue ? 'overdue' : ''
                  }`}
                  data-testid={`gantt-task-${t.id}`}
                  style={{
                    height: row.height,
                    opacity: memberDim ? 0.3 : depDim ? 0.42 : 1,
                  }}
                >
                  <button
                    type="button"
                    className="glb-v2 glb-btn"
                    data-gantt-clickable="true"
                    onClick={() => handleSelectTask(t.id)}
                    style={{
                      width: LEFT_COL_WIDTH,
                      paddingLeft: row.indentPx,
                      fontSize: compact ? 13 : 14,
                      color: isSelected
                        ? '#01497C'
                        : isOverdue
                          ? '#991B1B'
                          : done
                            ? 'var(--ink2)'
                            : 'var(--ink)',
                      fontWeight: isSelected || isOverdue ? 700 : 400,
                    }}
                    title={`點擊檢視「${t.title}」詳情與前後置依賴`}
                  >
                    {isOverdue && (
                      <span
                        className="gdelay-dot"
                        title={`已逾期 ${overdueDays} 天`}
                        aria-hidden="true"
                      />
                    )}
                    <span className="nm">{t.title}</span>
                    {hasDeps && (
                      <span className="gdep-dot" title="有前置或後續依賴" />
                    )}
                  </button>
                  <div
                    className="gtk-v2"
                    style={{ width: timelineWidth, height: row.height }}
                  >
                    <button
                      type="button"
                      data-gantt-clickable="true"
                      data-testid={`gantt-task-bar-${t.id}`}
                      data-status={t.progress_status}
                      data-overdue={isOverdue ? 'true' : 'false'}
                      className={`gbar ${isSelected ? 'selected' : ''}`}
                      onClick={() => handleSelectTask(t.id)}
                      title={`${t.title}｜${fullOwnerName}｜${formatMD(sp.s)}–${formatMD(
                        sp.e
                      )}${isOverdue ? `（已逾期 ${overdueDays} 天）` : ''}`}
                      style={{
                        left: leftX,
                        width: barWidth,
                        ...barStyle,
                      }}
                    >
                      {done && (
                        <span className="gbar-check" aria-label="已完成">
                          <IconTick />
                        </span>
                      )}
                    </button>
                    <span
                      className="gbar-note"
                      style={{
                        ...(placeLabelLeft
                          ? { right: timelineWidth - leftX + 6 }
                          : { left: endX + 6 }),
                        color: isOverdue
                          ? '#B91C1C'
                          : isBlocked
                            ? 'var(--warn)'
                            : 'var(--ink2)',
                        fontWeight: isOverdue || isBlocked ? 600 : 400,
                      }}
                    >
                      {isOverdue ? `逾期 ${overdueDays} 天 · ` : ''}
                      {ownerShort}
                      {isBlocked ? '・卡關' : ''}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Sticky Bottom Selected-Task Quick Action Bar (no need to scroll back to top!) */}
        {selectedTask && dependencyOverlay && (() => {
          const selDone = selectedTask.progress_status === 'done';
          const selOverdue =
            !selDone &&
            Boolean(selectedTask.due_date) &&
            selectedTask.due_date! < today;
          const selOverDays =
            selOverdue && selectedTask.due_date
              ? Math.abs(diffDays(today, selectedTask.due_date))
              : 0;
          const selOwners = getTaskAssigneeIds(selectedTask, taskAssignees)
            .map((id) => assigneeMap.get(id))
            .filter((n): n is string => Boolean(n))
            .map((n) => formatShortMemberName(n));

          return (
            <div
              className={`gdep-bar gdep-bar-sticky ${selOverdue ? 'is-overdue' : ''}`}
              data-testid="gantt-dependency-banner"
            >
              <div className="gdep-bar-info">
                <div className="gdep-bar-title">
                  <strong>{selectedTask.title}</strong>
                  {selOverdue && (
                    <span className="due-badge overdue">逾期 {selOverDays} 天</span>
                  )}
                  <span className="gdep-bar-meta">
                    {selOwners.length > 0 ? selOwners.join('、') : '未分配'}
                    {selectedTask.due_date ? ` · 期限 ${formatMD(selectedTask.due_date)}` : ''}
                  </span>
                </div>
                <div className="gdep-bar-deps">
                  {dependencyOverlay.directPreds.length > 0
                    ? `前置 ${dependencyOverlay.directPreds
                        .map((id) => taskMap.get(id)?.title || '')
                        .filter(Boolean)
                        .join('、')}`
                    : '無前置任務'}
                  {' ｜ '}
                  {dependencyOverlay.directSuccs.length > 0
                    ? `後續 ${dependencyOverlay.directSuccs
                        .map((id) => taskMap.get(id)?.title || '')
                        .filter(Boolean)
                        .join('、')}`
                    : '無後續任務'}
                </div>
              </div>
              <div className="gdep-bar-actions">
                {selOverdue && isPm && onOpenDelayRescue && (
                  <button
                    type="button"
                    className="btn rescue-trigger-btn"
                    style={{ minHeight: 30, padding: '2px 12px', fontSize: 12.5 }}
                    onClick={() => onOpenDelayRescue(selectedTask)}
                  >
                    Delay 急救 ›
                  </button>
                )}
                {onInspectTask && (
                  <button
                    type="button"
                    className="btn dark"
                    data-testid="gantt-open-inspector-btn"
                    style={{ minHeight: 30, padding: '2px 14px', fontSize: 12.5 }}
                    onClick={() => onInspectTask(selectedTask)}
                  >
                    開啟任務詳情 ›
                  </button>
                )}
                <button
                  type="button"
                  className="link"
                  style={{ padding: '0 4px', fontSize: 12.5 }}
                  onClick={() => setSelectedTaskId(null)}
                >
                  清除選取
                </button>
              </div>
            </div>
          );
        })()}

        <div className="gfoot-hint">
          <span>
            游標停在時間軸上可滾輪縮放、按住拖曳左右移動；點擊任何任務條可於下方查看關聯與開啟詳情。
          </span>
        </div>
      </div>

      {unscheduledNames.length > 0 && (
        <p className="uns">未排程：{unscheduledNames.join('、')}</p>
      )}
    </div>
  );
}
