'use client';

import { useRouter } from 'next/navigation';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { EmptyStateCard } from '@/components/EmptyStateCard';
import { addDays, diffDays, formatMD, formatMDW, todayIso } from '@/lib/dates';
import { computeCascadeImpact, getSuccessors, getValidMilestones } from '@/lib/dependencies';
import {
  computeValidCompletionStats,
  EFFECTIVE_STATUS_LABELS,
  formatTaskAssignees,
  getEffectiveTaskStatus,
  getTaskAssigneeIds,
  getTaskOverdueDays,
  isTaskCancelled,
  isTaskExcludedFromStats,
  isTaskTrashed,
  resolveMemberDisplayName,
  type AssigneeOption,
  type PlanMilestone,
  type ProgressStatus,
  type ProjectSnapshot,
  type SubtaskRecord,
  type TaskRecord,
} from '@/lib/types';

import { MemberAvatarStack } from '@/components/MemberIdentity';
import { SharedWbsGanttSheet } from '@/components/SharedWbsGanttSheet';
import { type DrawerPart } from '@/components/TaskInspectorDrawer';

export interface SwitcherProjectItem {
  id: string;
  name: string;
  deadline: string | null;
  planned: boolean;
}

export interface SplitReceiptUndo {
  message: string;
  taskId: string;
  prevStartDate: string | null;
  prevDueDate: string | null;
}

export interface SplitProjectWorkspaceProps {
  snapshot: ProjectSnapshot;
  isPm: boolean;
  saveState: 'idle' | 'saving' | 'saved' | 'error';
  switcherProjects: SwitcherProjectItem[];
  receiptUndo: SplitReceiptUndo | null;
  onDismissReceipt: () => void;
  onUndoReceipt: (undo: SplitReceiptUndo) => Promise<void> | void;
  onInspectTask: (task: TaskRecord, part?: DrawerPart) => void;
  onOpenCreateTaskDrawer?: (ctx?: {
    title?: string;
    dueDate?: string;
    assigneeIds?: string[];
    milestoneId?: string;
  }) => void;
  onRestoreTask?: (task: TaskRecord) => Promise<void> | void;
  onOpenDelayRescue: (task: TaskRecord) => void;
  onTriggerDeliver: (task: TaskRecord) => void;
  onReopenTask: (task: TaskRecord) => Promise<void> | void;
  onToggleSubtask: (subtask: SubtaskRecord) => Promise<void> | void;
  onToggleWbsNode?: (taskId: string, nodeId: string) => Promise<void> | void;
  onQuickSaveDates: (
    task: TaskRecord,
    newStartDate: string | null,
    newDueDate: string
  ) => Promise<void> | void;
  onCreateInlineTask: (payload: {
    title: string;
    dueDate: string | null;
    assigneeMemberId: string | null;
    milestoneId: string | null;
  }) => Promise<boolean>;
  onOpenMemberDrawer: () => void;
  onOpenMilestoneOverview: () => void;
  onOpenClosurePanel?: () => void;
  onQuickStatusMove?: (task: TaskRecord, nextStatus: ProgressStatus) => Promise<void> | void;
}

const GROUPS = ['本週與逾期', '下週', '之後', '已完成', '已取消', '垃圾桶'] as const;
const WEEKDAY_ZH = ['日', '一', '二', '三', '四', '五', '六'];

function clamp(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, val));
}

function parseIsoUtc(iso: string): Date {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, (m || 1) - 1, d || 1));
}

export function SplitProjectWorkspace({
  snapshot,
  isPm,
  saveState,
  switcherProjects,
  receiptUndo,
  onDismissReceipt,
  onUndoReceipt,
  onInspectTask,
  onOpenCreateTaskDrawer,
  onRestoreTask,
  onOpenDelayRescue,
  onTriggerDeliver,
  onReopenTask,
  onToggleSubtask,
  onToggleWbsNode,
  onQuickSaveDates,
  onCreateInlineTask,
  onOpenMemberDrawer,
  onOpenMilestoneOverview,
  onOpenClosurePanel,
  onQuickStatusMove,
}: SplitProjectWorkspaceProps) {
  const router = useRouter();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const axisRef = useRef<HTMLDivElement | null>(null);
  const seamRef = useRef<HTMLButtonElement | null>(null);
  const findWrapRef = useRef<HTMLDivElement | null>(null);
  const projectsBtnRef = useRef<HTMLButtonElement | null>(null);
  const projectsMenuRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const today = todayIso();
  const project = snapshot.project;
  const milestones = project.plan_json?.milestones ?? [];
  const validMilestones = useMemo(() => getValidMilestones(milestones), [milestones]);
  const dependencies = project.plan_json?.dependencies ?? {};
  const taskAssignees = project.plan_json?.taskAssignees ?? {};
  const taskStates = useMemo(() => project.plan_json?.taskStates ?? {}, [project.plan_json?.taskStates]);
  const memberNicknames = useMemo(
    () => project.plan_json?.memberNicknames ?? {},
    [project.plan_json?.memberNicknames]
  );

  const milestoneMap = useMemo(
    () => new Map<string, PlanMilestone>(validMilestones.map((m) => [m.id, m])),
    [validMilestones]
  );
  const assigneeObjMap = useMemo(
    () => new Map<string, AssigneeOption>(snapshot.assignees.map((a) => [a.id, a])),
    [snapshot.assignees]
  );
  const actorMemberId = snapshot.actor.memberId;

  const assigneeMap = useMemo(
    () =>
      new Map<string, string>(
        snapshot.assignees.map((a) => [
          a.id,
          resolveMemberDisplayName(a, { actorMemberId, isPmActor: isPm, memberNicknames }),
        ])
      ),
    [actorMemberId, isPm, memberNicknames, snapshot.assignees]
  );
  const nonPmCount = useMemo(
    () => (snapshot.members ?? []).filter((m) => m.role === 'member').length,
    [snapshot.members]
  );

  // Split / Board / App Shell view UI state
  const [listMode, setListMode] = useState<'urgency' | 'wbs' | 'board'>('urgency');
  const [shellRailOpen, setShellRailOpen] = useState<boolean>(false);
  const [dragBoardTaskId, setDragBoardTaskId] = useState<string | null>(null);
  const [dragOverCol, setDragOverCol] = useState<string | null>(null);
  const [split, setSplit] = useState<number>(0.48);
  const [rememberSplit, setRememberSplit] = useState<number>(0.48);
  const [ganttOpen, setGanttOpen] = useState<boolean>(true);
  const mobileInitRef = useRef(false);
  useEffect(() => {
    if (mobileInitRef.current) return;
    mobileInitRef.current = true;
    if (typeof window !== 'undefined' && window.innerWidth < 640) {
      setGanttOpen(false);
    }
  }, []);
  const [quietMode, setQuietMode] = useState<boolean>(false);
  const [windowDays, setWindowDays] = useState<number>(16);
  const [axisWidth, setAxisWidth] = useState<number>(520);
  const [originOffset, setOriginOffset] = useState<number>(-4);
  const [manualRange, setManualRange] = useState<boolean>(false);
  const [resizing, setResizing] = useState<boolean>(false);

  // Popovers & Filters
  const [projectsOpen, setProjectsOpen] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [mobileSearchOpen, setMobileSearchOpen] = useState<boolean>(false);
  const [suggestOpen, setSuggestOpen] = useState<boolean>(false);
  const [onlyMine, setOnlyMine] = useState<boolean>(
    snapshot.actor.role === 'member' && Boolean(snapshot.actor.memberId)
  );
  const [showTrash, setShowTrash] = useState<boolean>(false);
  const [foldedGroups, setFoldedGroups] = useState<Record<number, boolean>>({
    2: true,
    3: true,
    4: true,
  });
  const [reviewOpen, setReviewOpen] = useState<boolean>(false);

  // Selected row + inline date preview
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [previewDueDate, setPreviewDueDate] = useState<string | null>(null);
  const [dragFlight, setDragFlight] = useState<{ taskId: string; dateIso: string } | null>(null);

  const selectedServerDue = useMemo(
    () => snapshot.tasks.find((t) => t.id === selectedTaskId)?.due_date ?? null,
    [selectedTaskId, snapshot.tasks]
  );
  useEffect(() => {
    setPreviewDueDate(null);
  }, [selectedTaskId, selectedServerDue]);

  // Inline quick add task (retains active filters)
  const [addOpen, setAddOpen] = useState<boolean>(false);
  const [addTitle, setAddTitle] = useState<string>('');
  const [addDueDate, setAddDueDate] = useState<string>(addDays(today, 3));
  const [addAssigneeId, setAddAssigneeId] = useState<string>('');
  const [addMilestoneId, setAddMilestoneId] = useState<string>('');
  const [addingTask, setAddingTask] = useState<boolean>(false);

  const completionStats = useMemo(
    () => computeValidCompletionStats(snapshot.tasks, taskStates),
    [snapshot.tasks, taskStates]
  );

  const trashedCount = useMemo(
    () => snapshot.tasks.filter((t) => isTaskTrashed(t.id, taskStates)).length,
    [snapshot.tasks, taskStates]
  );

  const isTaskMine = useCallback(
    (task: TaskRecord): boolean => {
      if (!actorMemberId) return false;
      return getTaskAssigneeIds(task, taskAssignees).includes(actorMemberId);
    },
    [actorMemberId, taskAssignees]
  );

  const getRowAssignees = useCallback(
    (task: TaskRecord): AssigneeOption[] => {
      const ids = getTaskAssigneeIds(task, taskAssignees);
      return ids.map(
        (id) => assigneeObjMap.get(id) ?? { id, display_name: '成員', role: 'member', specialty: '' }
      );
    },
    [assigneeObjMap, taskAssignees]
  );

  const formatOwnerLabel = useCallback(
    (task: TaskRecord): { full: string; short: string; unassigned: boolean } => {
      const ids = getTaskAssigneeIds(task, taskAssignees);
      if (ids.length === 0) {
        return { full: '未分配', short: '未分配', unassigned: true };
      }
      const names = ids.map((id) => {
        if (actorMemberId && id === actorMemberId) return '我';
        const m = assigneeObjMap.get(id);
        return m ? resolveMemberDisplayName(m, { actorMemberId, isPmActor: isPm, memberNicknames }) : '成員';
      });
      const full = formatTaskAssignees(task, taskAssignees, assigneeMap);
      return {
        full,
        short: names.join('、'),
        unassigned: false,
      };
    },
    [actorMemberId, assigneeMap, assigneeObjMap, isPm, memberNicknames, taskAssignees]
  );

  const effectiveDates = useCallback(
    (task: TaskRecord): { startIso: string; dueIso: string; hasDates: boolean } => {
      const rawDue =
        selectedTaskId === task.id && previewDueDate
          ? previewDueDate
          : task.due_date || task.start_date || today;
      const rawStart = task.start_date || task.due_date || today;
      const safeStart = rawStart <= rawDue ? rawStart : rawDue;
      return {
        startIso: safeStart,
        dueIso: rawDue,
        hasDates: Boolean(task.due_date || task.start_date),
      };
    },
    [previewDueDate, selectedTaskId, today]
  );

  const statusLabelFor = useCallback(
    (task: TaskRecord, dueIso: string): string => {
      const eff = getEffectiveTaskStatus(task, taskStates);
      if (eff === 'trashed') return '已刪除';
      if (eff === 'cancelled') return '已取消';
      if (eff === 'done') return '已完成';
      if (eff === 'blocked') return '需要協助';
      if (eff === 'review') return '待驗收';
      if (eff === 'revise') return '要補充';
      if (task.due_date && dueIso < today) {
        const d = getTaskOverdueDays({ ...task, due_date: dueIso }, taskStates, today);
        return d > 0 ? `已逾期 ${d} 天` : '逾期';
      }
      return EFFECTIVE_STATUS_LABELS[eff];
    },
    [taskStates, today]
  );

  const sectionFor = useCallback(
    (task: TaskRecord): number => {
      if (isTaskTrashed(task.id, taskStates)) return 5;
      if (isTaskCancelled(task.id, taskStates)) return 4;
      if (task.progress_status === 'done') return 3;
      if (!task.due_date) return 0;
      const delta = diffDays(today, task.due_date);
      if (delta <= 6) return 0;
      if (delta <= 13) return 1;
      return 2;
    },
    [taskStates, today]
  );

  const matchesFilter = useCallback(
    (task: TaskRecord): boolean => {
      const trashed = isTaskTrashed(task.id, taskStates);
      const cancelled = isTaskCancelled(task.id, taskStates);
      const eff = getEffectiveTaskStatus(task, taskStates);
      const qRaw = searchQuery.trim().toLowerCase();
      const searchingTrash = qRaw.includes('垃圾桶') || qRaw.includes('已刪除');
      const searchingCancelled = qRaw.includes('已取消');

      if (showTrash) {
        if (!trashed) return false;
      } else if (trashed && !searchingTrash) {
        return false;
      }

      if (onlyMine && !isTaskMine(task)) return false;
      const words = qRaw.split(/\s+/).filter(Boolean);
      if (words.length === 0) return true;

      const { dueIso } = effectiveDates(task);
      const dueMd = task.due_date ? formatMD(task.due_date) : '';
      const owner = formatOwnerLabel(task);
      const ms = task.milestone_id ? milestoneMap.get(task.milestone_id) : undefined;
      const stText = statusLabelFor(task, dueIso);
      const delta = task.due_date ? diffDays(today, task.due_date) : null;
      const cancelReason = taskStates[task.id]?.cancelReason || '';

      const hay = [
        task.title,
        owner.full,
        owner.short,
        ms?.name || '',
        stText,
        EFFECTIVE_STATUS_LABELS[eff],
        dueMd,
        isTaskMine(task) ? '我負責的' : '',
        owner.unassigned ? '未分配' : '',
        eff === 'blocked' ? '卡關 需要協助' : '',
        eff === 'review' ? '待驗收 驗收' : '',
        eff === 'revise' ? '要補充 補件' : '',
        delta !== null && delta >= 0 && delta <= 6 && !cancelled && !trashed ? '本週到期' : '',
        task.progress_status === 'done' && !cancelled && !trashed ? '已完成' : '',
        task.progress_status !== 'done' && !cancelled && !trashed ? '待辦' : '',
        cancelled ? '已取消' : '',
        trashed ? '垃圾桶 已刪除' : '',
        cancelReason,
        task.blocker || '',
      ]
        .join(' ')
        .toLowerCase();

      if (searchingCancelled && cancelled) return true;

      return words.every((w) => {
        const mdMatch = w.match(/^(\d{1,2})\/(\d{1,2})$/);
        if (mdMatch && task.due_date) {
          return dueMd === `${Number(mdMatch[1])}/${Number(mdMatch[2])}`;
        }
        return hay.includes(w);
      });
    },
    [
      effectiveDates,
      formatOwnerLabel,
      isTaskMine,
      milestoneMap,
      onlyMine,
      searchQuery,
      showTrash,
      statusLabelFor,
      taskStates,
      today,
    ]
  );

  const visibleTasks = useMemo(
    () => snapshot.tasks.filter(matchesFilter),
    [matchesFilter, snapshot.tasks]
  );

  const activeSubsetCount = useMemo(
    () =>
      visibleTasks.filter(
        (t) => t.progress_status !== 'done' && !isTaskExcludedFromStats(t.id, taskStates)
      ).length,
    [taskStates, visibleTasks]
  );

  // Priority #1 task for Focus Hero
  const priorityTask = useMemo(() => {
    const active = snapshot.tasks.filter(
      (t) => t.progress_status !== 'done' && !isTaskExcludedFromStats(t.id, taskStates)
    );
    if (active.length === 0) return null;

    const score = (t: TaskRecord): [number, number, string] => {
      const mineRank = isTaskMine(t) ? 0 : 1;
      const eff = getEffectiveTaskStatus(t, taskStates);
      const lateDays = getTaskOverdueDays(t, taskStates, today);
      const isDueToday = Boolean(t.due_date && t.due_date === today && eff !== 'review');
      const urgency =
        eff === 'blocked'
          ? 0
          : eff === 'review'
            ? 1
            : lateDays > 0
              ? 2
              : eff === 'revise'
                ? 3
                : isDueToday
                  ? 4
                  : eff === 'in_progress'
                    ? 5
                    : 6;
      const firstKey = isPm ? urgency : mineRank * 10 + urgency;
      return [firstKey, urgency, t.due_date || '9999-12-31'];
    };

    return active
      .slice()
      .sort((a, b) => {
        const sa = score(a);
        const sb = score(b);
        if (sa[0] !== sb[0]) return sa[0] - sb[0];
        if (sa[1] !== sb[1]) return sa[1] - sb[1];
        return sa[2] < sb[2] ? -1 : sa[2] > sb[2] ? 1 : 0;
      })[0];
  }, [isPm, isTaskMine, snapshot.tasks, taskStates, today]);

  const prioritySubtasks = useMemo(
    () =>
      priorityTask
        ? snapshot.subtasks.filter((s) => s.task_id === priorityTask.id)
        : [],
    [priorityTask, snapshot.subtasks]
  );

  const totalMiles = validMilestones.length;
  const acceptedMiles = validMilestones.filter((m) => m.st === 'ok').length;
  const validTasksForCompletion = useMemo(
    () => snapshot.tasks.filter((t) => !isTaskExcludedFromStats(t.id, taskStates)),
    [snapshot.tasks, taskStates]
  );
  const projectCompleted =
    totalMiles > 0
      ? acceptedMiles === totalMiles
      : validTasksForCompletion.length > 0 &&
        validTasksForCompletion.every((t) => t.progress_status === 'done');

  // Responsive bounds helper matching prototype math
  const computeBounds = useCallback((): [number, number] => {
    const w = sheetRef.current?.clientWidth || 800;
    const low = w < 600 ? Math.min(0.46, Math.max(0.32, 144 / w)) : Math.max(0.245, 214 / w);
    const high = w < 600 ? Math.max(0.55, Math.min(0.73, 1 - 138 / w)) : Math.min(0.79, 1 - 206 / w);
    return [low, high];
  }, []);

  // ResizeObserver for responsive 10-day vs 16-day window & axis width
  useEffect(() => {
    const rootEl = rootRef.current;
    if (!rootEl || typeof ResizeObserver === 'undefined') return;
    let lastW = 0;
    const observer = new ResizeObserver(() => {
      const w = rootEl.getBoundingClientRect().width;
      if (!w) return;
      if (axisRef.current) {
        setAxisWidth(axisRef.current.getBoundingClientRect().width || 520);
      }
      if (w !== lastW) {
        lastW = w;
        const count = w < 590 ? 10 : 16;
        setWindowDays((prev) => {
          if (prev !== count && !manualRange) {
            setOriginOffset(count === 10 ? -3 : -4);
          }
          return count;
        });
        const [lo, hi] = computeBounds();
        setSplit((prev) => clamp(prev, lo, hi));
      }
    });
    observer.observe(rootEl);
    return () => observer.disconnect();
  }, [computeBounds, manualRange]);

  // Dismiss popovers on outside click / Escape
  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (findWrapRef.current && !findWrapRef.current.contains(target)) {
        setSuggestOpen(false);
      }
      if (
        projectsBtnRef.current &&
        !projectsBtnRef.current.contains(target) &&
        projectsMenuRef.current &&
        !projectsMenuRef.current.contains(target)
      ) {
        setProjectsOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setProjectsOpen(false);
        setSuggestOpen(false);
        if (document.activeElement !== searchInputRef.current) {
          setSelectedTaskId(null);
          setPreviewDueDate(null);
        }
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  const effectiveFolded = useCallback(
    (gi: number): boolean => {
      if (searchQuery.trim()) return false;
      if (onlyMine && gi !== 3) return false;
      return Boolean(foldedGroups[gi]);
    },
    [foldedGroups, onlyMine, searchQuery]
  );

  const showDateInGantt = useCallback(
    (targetIso: string) => {
      const delta = diffDays(today, targetIso);
      if (delta < originOffset || delta >= originOffset + windowDays) {
        const nextOrigin = delta - Math.max(1, Math.floor(windowDays * 0.69));
        setOriginOffset(clamp(nextOrigin, -60, 120));
        setManualRange(true);
      }
    },
    [originOffset, today, windowDays]
  );

  const toggleGanttOpen = useCallback(
    (nextOpen: boolean) => {
      if (nextOpen !== ganttOpen) {
        if (!nextOpen) {
          setRememberSplit(split);
        } else {
          setSplit(rememberSplit);
        }
      }
      setGanttOpen(nextOpen);
    },
    [ganttOpen, rememberSplit, split]
  );

  const handleSeamPointerDown = (e: ReactPointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0 || !e.isPrimary) return;
    e.preventDefault();
    const seam = e.currentTarget;
    const sheet = sheetRef.current;
    if (!sheet) return;

    const rect = sheet.getBoundingClientRect();
    const initialSplit = split;
    const oldOpen = ganttOpen;
    const startX = e.clientX;
    const oldRemember = rememberSplit;
    const [lo, hi] = computeBounds();
    let dragged = false;
    let lastX = startX;
    let rafId = 0;

    const update = () => {
      rafId = 0;
      const x = oldOpen
        ? initialSplit + (lastX - startX) / rect.width
        : 1 - (startX - lastX + 15) / rect.width;
      const shouldClose =
        (oldOpen && x > hi + 0.055) || (!oldOpen && startX - lastX < 10);

      if (shouldClose) {
        setGanttOpen(false);
        setRememberSplit(oldOpen ? initialSplit : oldRemember);
      } else {
        setGanttOpen(true);
        const clamped = clamp(x, lo, hi);
        setSplit(clamped);
      }
    };

    const onMove = (ev: PointerEvent) => {
      lastX = ev.clientX;
      if (!dragged && Math.abs(lastX - startX) < 4) return;
      dragged = true;
      setResizing(true);
      if (!rafId) rafId = window.requestAnimationFrame(update);
    };

    const onStop = (ok: boolean) => {
      if (rafId) window.cancelAnimationFrame(rafId);
      seam.onpointermove = null;
      seam.onpointerup = null;
      seam.onpointercancel = null;
      seam.onlostpointercapture = null;
      setResizing(false);

      if (!ok) {
        setGanttOpen(oldOpen);
        setRememberSplit(oldRemember);
        setSplit(initialSplit);
      } else if (dragged) {
        update();
        if (ganttOpen) setRememberSplit(split);
      } else {
        toggleGanttOpen(!oldOpen);
      }
    };

    seam.setPointerCapture(e.pointerId);
    seam.onpointermove = onMove;
    seam.onpointerup = () => onStop(true);
    seam.onpointercancel = () => onStop(false);
    seam.onlostpointercapture = () => onStop(false);
  };

  const handleSeamKeyDown = (e: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End', 'Enter', ' '].includes(e.key)) return;
    e.preventDefault();
    if (e.key === 'Enter' || e.key === ' ') {
      toggleGanttOpen(!ganttOpen);
      return;
    }
    if (e.key === 'End') {
      toggleGanttOpen(false);
      return;
    }
    const [lo, hi] = computeBounds();
    if (!ganttOpen) {
      if (e.key === 'ArrowRight') return;
      setGanttOpen(true);
      setSplit(hi);
      setRememberSplit(hi);
      return;
    }
    if (e.key === 'ArrowRight' && split >= hi - 0.001) {
      toggleGanttOpen(false);
      return;
    }
    const next =
      e.key === 'Home' ? lo : clamp(split + (e.key === 'ArrowLeft' ? -0.05 : 0.05), lo, hi);
    setSplit(next);
    setRememberSplit(next);
  };

  const handleStretchPointerDown = (
    e: ReactPointerEvent<HTMLButtonElement>,
    task: TaskRecord,
    trackEl: HTMLDivElement
  ) => {
    if (!isPm || e.button !== 0 || !e.isPrimary) return;
    e.stopPropagation();
    const cap = e.currentTarget;
    const unitPx = (trackEl.getBoundingClientRect().width || 300) / windowDays;
    const { startIso, dueIso } = effectiveDates(task);
    const initOffset = diffDays(today, dueIso);
    const minOffset = Math.max(diffDays(today, startIso), originOffset);
    const maxOffset = originOffset + windowDays - 1;
    const startX = e.clientX;
    let dragged = false;
    let currentOffset = initOffset;

    cap.setPointerCapture(e.pointerId);

    const onMove = (ev: PointerEvent) => {
      if (!dragged && Math.abs(ev.clientX - startX) < 3) return;
      if (!dragged) {
        dragged = true;
        setSelectedTaskId(task.id);
      }
      currentOffset = clamp(
        initOffset + Math.round((ev.clientX - startX) / unitPx),
        minOffset,
        maxOffset
      );
      const nextIso = addDays(today, currentOffset);
      setPreviewDueDate(nextIso);
      setDragFlight({ taskId: task.id, dateIso: nextIso });
    };

    const onStop = (ok: boolean) => {
      cap.onpointermove = null;
      cap.onpointerup = null;
      cap.onpointercancel = null;
      cap.onlostpointercapture = null;
      setDragFlight(null);
      if (dragged) {
        const finalIso = addDays(today, ok ? currentOffset : initOffset);
        setPreviewDueDate(finalIso);
      } else {
        setSelectedTaskId((prev) => (prev === task.id ? null : task.id));
        setPreviewDueDate(null);
      }
    };

    cap.onpointermove = onMove;
    cap.onpointerup = () => onStop(true);
    cap.onpointercancel = () => onStop(false);
    cap.onlostpointercapture = () => onStop(false);
  };

  const axisDays = useMemo(() => {
    const stride = axisWidth / windowDays >= 17 ? 1 : axisWidth / windowDays >= 12 ? 2 : 3;
    const list: Array<{
      offset: number;
      iso: string;
      dayNum: number;
      topLabel: string;
      isNow: boolean;
      isWeekend: boolean;
      visible: boolean;
      isMonthFirst: boolean;
    }> = [];
    for (let i = 0; i < windowDays; i++) {
      const offset = originOffset + i;
      const iso = addDays(today, offset);
      const d = parseIsoUtc(iso);
      const wd = d.getUTCDay();
      const dayNum = d.getUTCDate();
      const monthNum = d.getUTCMonth() + 1;
      const isMonthFirst = dayNum === 1;
      const show =
        offset === 0 ||
        isMonthFirst ||
        (offset % stride === 0 && !(stride === 3 && Math.abs(offset % 10) < 2));
      const topLabel =
        offset === 0
          ? '今'
          : isMonthFirst && axisWidth / windowDays >= 23
            ? `${monthNum}月`
            : WEEKDAY_ZH[wd];
      list.push({
        offset,
        iso,
        dayNum,
        topLabel,
        isNow: offset === 0,
        isWeekend: wd === 0 || wd === 6,
        visible: show,
        isMonthFirst,
      });
    }
    return list;
  }, [axisWidth, originOffset, today, windowDays]);

  const todayStripeOffset = -originOffset;
  const showTodayStripe = originOffset <= 0 && originOffset + windowDays > 0;
  const monthEdgeOffsets = axisDays.filter((d) => d.isMonthFirst).map((d) => d.offset - originOffset);

  const applySearch = (term: string) => {
    setSearchQuery(term);
    setSuggestOpen(false);
    if (term.trim()) {
      const matched = snapshot.tasks.filter((t) => {
        if (isTaskTrashed(t.id, taskStates) && !term.includes('垃圾桶')) return false;
        if (onlyMine && !isTaskMine(t)) return false;
        const owner = formatOwnerLabel(t);
        const ms = t.milestone_id ? milestoneMap.get(t.milestone_id) : undefined;
        const dueMd = t.due_date ? formatMD(t.due_date) : '';
        const stText = statusLabelFor(t, t.due_date || today);
        const hay = [
          t.title,
          owner.full,
          owner.short,
          ms?.name || '',
          stText,
          dueMd,
          isTaskMine(t) ? '我負責的' : '',
          t.due_date && diffDays(today, t.due_date) >= 0 && diffDays(today, t.due_date) <= 6 ? '本週到期' : '',
          isTaskCancelled(t.id, taskStates) ? '已取消' : '',
          isTaskTrashed(t.id, taskStates) ? '垃圾桶 已刪除' : '',
          t.progress_status === 'done' ? '已完成' : '待辦',
        ]
          .join(' ')
          .toLowerCase();
        return term
          .trim()
          .toLowerCase()
          .split(/\s+/)
          .every((w) => hay.includes(w));
      });
      if (matched.length > 0) {
        const allOut = matched.every((t) => {
          const { startIso, dueIso } = effectiveDates(t);
          const sOff = diffDays(today, startIso);
          const dOff = diffDays(today, dueIso);
          return dOff < originOffset || sOff >= originOffset + windowDays;
        });
        if (allOut && matched[0].due_date) {
          showDateInGantt(matched[0].due_date);
        }
      }
    } else if (!manualRange) {
      setOriginOffset(windowDays === 10 ? -3 : -4);
    }
  };

  const handleOpenPriorityInSplit = (task: TaskRecord) => {
    setSearchQuery('');
    setSuggestOpen(false);
    setFoldedGroups((prev) => ({ ...prev, [sectionFor(task)]: false }));
    setGanttOpen(true);
    if (task.due_date) showDateInGantt(task.due_date);
    setSelectedTaskId(task.id);
    setPreviewDueDate(null);
    setReviewOpen(false);
  };

  const handleSubmitInlineAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    const title = addTitle.trim();
    if (!title || addingTask) return;
    setAddingTask(true);
    try {
      const ok = await onCreateInlineTask({
        title,
        dueDate: addDueDate || null,
        assigneeMemberId: addAssigneeId || null,
        milestoneId: addMilestoneId || null,
      });
      if (ok) {
        setAddTitle('');
        setAddOpen(false);
      }
    } finally {
      setAddingTask(false);
    }
  };

  const [boundsLo, boundsHi] = computeBounds();
  const splitPct = Math.round(clamp(split, boundsLo, boundsHi) * 100);
  const periodStartIso = addDays(today, originOffset);
  const periodEndIso = addDays(today, originOffset + windowDays - 1);

  const priorityEff = priorityTask
    ? getEffectiveTaskStatus(priorityTask, taskStates)
    : 'todo';
  const priorityOverdueDays = priorityTask
    ? getTaskOverdueDays(priorityTask, taskStates, today)
    : 0;
  const priorityBlocked = priorityEff === 'blocked';
  const priorityReview = priorityEff === 'review';
  const priorityRevise = priorityEff === 'revise';
  const priorityDueToday =
    Boolean(priorityTask?.due_date && priorityTask.due_date === today) &&
    !priorityReview;
  const prioritySubDone = prioritySubtasks.filter((s) => s.completed).length;
  const priorityState = priorityTask ? taskStates[priorityTask.id] : undefined;
  const pendingActionCount = Math.max(0, completionStats.total - completionStats.done);

  const projectOverdueDays =
    !projectCompleted && project.deadline && project.deadline < today
      ? Math.abs(diffDays(today, project.deadline))
      : 0;

  return (
    <div className="pm-duet-outer">
      <div
        id="pm-duet"
        ref={rootRef}
        lang="zh-Hant"
        className={`${ganttOpen ? '' : 'closed'} ${quietMode ? 'quiet-mode' : ''}`}
      >
        <div className={`duet-app-shell${shellRailOpen ? ' expanded' : ''}`}>
          {/* Master UI App Shell Sidebar (Collapsible 56px icon rail <-> 224px sidebar) */}
          <aside className="duet-rail" aria-label="工作區導覽側欄">
            <div className="duet-rail-head">
              <button
                type="button"
                className="duet-rail-toggle"
                data-testid="app-shell-rail-toggle"
                aria-expanded={shellRailOpen}
                aria-label={shellRailOpen ? '收合側邊導覽列' : '展開側邊導覽列'}
                title={shellRailOpen ? '收合側欄' : '展開側欄（專案／快捷篩選）'}
                onClick={() => setShellRailOpen((o) => !o)}
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <rect width="18" height="18" x="3" y="3" rx="2" />
                  <path d="M9 3v18" />
                </svg>
                {shellRailOpen && <span>專案導覽</span>}
              </button>
            </div>

            <nav className="duet-rail-nav" aria-label="快捷切換">
              <button
                type="button"
                className={`duet-rail-item${!searchQuery && !showTrash && listMode === 'urgency' ? ' active' : ''}`}
                title="所有待辦清單"
                onClick={() => {
                  setShowTrash(false);
                  setSearchQuery('');
                  setListMode('urgency');
                }}
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01" />
                </svg>
                {shellRailOpen && (
                  <>
                    <span className="duet-rail-lbl">任務清單</span>
                    {pendingActionCount > 0 && (
                      <span className="duet-rail-badge">{pendingActionCount}</span>
                    )}
                  </>
                )}
              </button>

              <button
                type="button"
                className={`duet-rail-item${listMode === 'board' ? ' active' : ''}`}
                title="切換看板檢視"
                onClick={() => {
                  setShowTrash(false);
                  setListMode('board');
                }}
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <rect width="6" height="14" x="3" y="5" rx="1" />
                  <rect width="6" height="9" x="11" y="5" rx="1" />
                  <rect width="4" height="12" x="19" y="5" rx="1" />
                </svg>
                {shellRailOpen && <span className="duet-rail-lbl">看板檢視</span>}
              </button>

              <button
                type="button"
                className={`duet-rail-item${listMode === 'wbs' ? ' active' : ''}`}
                title="階段時間軸檢視"
                onClick={() => {
                  setShowTrash(false);
                  setListMode('wbs');
                }}
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M3 5h6M3 12h12M3 19h18" />
                </svg>
                {shellRailOpen && <span className="duet-rail-lbl">階段時間軸</span>}
              </button>

              <button
                type="button"
                className={`duet-rail-item${searchQuery === '待驗收' ? ' active' : ''}`}
                title="篩選待驗收項目"
                onClick={() => applySearch('待驗收')}
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M9 11l3 3L22 4" />
                  <path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" />
                </svg>
                {shellRailOpen && <span className="duet-rail-lbl">待驗收</span>}
              </button>

              {shellRailOpen && (
                <div className="duet-rail-sec">
                  <div className="duet-rail-sec-title">切換專案</div>
                  {switcherProjects.slice(0, 6).map((sp) => (
                    <button
                      key={sp.id}
                      type="button"
                      className={`duet-rail-proj${sp.id === project.id ? ' chosen' : ''}`}
                      onClick={() => {
                        if (sp.id !== project.id) {
                          router.push(sp.planned ? `/project/${sp.id}` : `/project/${sp.id}/plan`);
                        }
                      }}
                    >
                      <span className="duet-rail-dot" aria-hidden="true" />
                      <span className="duet-rail-proj-name">{sp.name || '未命名專案'}</span>
                    </button>
                  ))}
                  <button
                    type="button"
                    className="duet-rail-proj"
                    onClick={() => router.push('/')}
                  >
                    <span className="duet-rail-proj-name">← 我的專案總覽</span>
                  </button>
                </div>
              )}
            </nav>
          </aside>

        <div className="surface">
          {/* ===== Top Bar (.bar-top) ===== */}
          <div className="bar-top">
            <button
              ref={projectsBtnRef}
              type="button"
              className="crumb duet-btn-outlined"
              aria-expanded={projectsOpen}
              aria-label="我的專案"
              aria-controls="pm-which"
              onClick={() => setProjectsOpen((p) => !p)}
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect width="18" height="18" x="3" y="3" rx="2" />
                <path d="M9 3v18" />
              </svg>
              <span className="t">
                我的專案{pendingActionCount > 0 ? ` · ${pendingActionCount} 待處理` : ''} ▾
              </span>
              <span className="crumb-m" aria-hidden="true">專案 ▾</span>
            </button>

            {projectsOpen && (
              <div className="projects float" id="pm-which" ref={projectsMenuRef}>
                {switcherProjects.map((sp) => {
                  const chosen = sp.id === project.id;
                  return (
                    <button
                      key={sp.id}
                      type="button"
                      className={chosen ? 'chosen' : ''}
                      onClick={() => {
                        setProjectsOpen(false);
                        if (!chosen) {
                          router.push(sp.planned ? `/project/${sp.id}` : `/project/${sp.id}/plan`);
                        }
                      }}
                    >
                      {chosen ? (
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <path d="M20 6 9 17l-5-5" />
                        </svg>
                      ) : (
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8" />
                          <path d="M3 10a2 2 0 0 1 .709-1.528l7-6a2 2 0 0 1 2.582 0l7 6A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
                        </svg>
                      )}
                      {sp.name || '未命名專案'}
                      <span>
                        {!sp.planned ? '草稿' : sp.deadline ? formatMD(sp.deadline) : ''}
                      </span>
                    </button>
                  );
                })}
                <div className="projects-menu-sep" />
                {isPm ? (
                  <>
                    <button type="button" onClick={() => router.push('/')}>
                      回到專案總覽列表
                    </button>
                    <button type="button" onClick={() => router.push('/plan/new')}>
                      ＋ 建立新專案
                    </button>
                  </>
                ) : (
                  <button type="button" onClick={() => router.push('/')}>
                    前往 Google 登入／分享碼頁
                  </button>
                )}
              </div>
            )}

            <svg className="sep" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="m9 18 6-6-6-6" />
            </svg>
            <h1 className="name" data-testid="project-title">
              {project.name}
            </h1>

            {/* Search + Lookup Popover */}
            <div
              className={`find${mobileSearchOpen || searchQuery.trim() ? ' mobile-open' : ''}`}
              ref={findWrapRef}
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="m21 21-4.34-4.34" />
                <circle cx="11" cy="11" r="8" />
              </svg>
              <input
                ref={searchInputRef}
                type="text"
                autoComplete="off"
                aria-label="搜尋任務、負責人或狀態"
                data-testid="split-search-input"
                placeholder="搜尋任務、負責人或狀態"
                value={searchQuery}
                onFocus={() => {
                  if (!searchQuery.trim()) setSuggestOpen(true);
                }}
                onClick={() => {
                  if (!searchQuery.trim()) setSuggestOpen(true);
                }}
                onChange={(e) => {
                  const val = e.target.value;
                  setSearchQuery(val);
                  if (!val.trim()) {
                    setSuggestOpen(false);
                    if (!manualRange) setOriginOffset(windowDays === 10 ? -3 : -4);
                  } else {
                    applySearch(val);
                  }
                }}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                  if (e.key === 'Enter') setSuggestOpen(false);
                  if (e.key === 'Escape') {
                    setSearchQuery('');
                    setSuggestOpen(false);
                    setMobileSearchOpen(false);
                    searchInputRef.current?.blur();
                  }
                }}
              />
              {searchQuery && (
                <button
                  type="button"
                  className="clear icon"
                  aria-label="清除搜尋"
                  onClick={() => {
                    setSearchQuery('');
                    setSuggestOpen(false);
                  }}
                >
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M18 6 6 18" />
                    <path d="m6 6 12 12" />
                  </svg>
                </button>
              )}

              {suggestOpen && !searchQuery.trim() && (
                <div className="lookup float">
                  <div className="ex">快速尋找</div>
                  {['待驗收', '需要協助', '逾期', '未分配', '我負責的', '本週到期', '已取消'].map((term) => (
                    <button key={term} type="button" onClick={() => applySearch(term)}>
                      {term}
                    </button>
                  ))}
                  <div className="ex guidance">
                    也可以輸入任務名稱、夥伴姓名或日期，例如 1/1。
                  </div>
                </div>
              )}
            </div>

            <button
              type="button"
              className={`mobile-search-btn duet-btn-subtle${mobileSearchOpen || searchQuery.trim() ? ' on' : ''}`}
              aria-label="搜尋任務"
              aria-expanded={mobileSearchOpen || Boolean(searchQuery.trim())}
              onClick={() => {
                const next = !(mobileSearchOpen || Boolean(searchQuery.trim()));
                setMobileSearchOpen(next);
                if (next) {
                  window.requestAnimationFrame(() => searchInputRef.current?.focus());
                } else {
                  setSuggestOpen(false);
                }
              }}
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="m21 21-4.34-4.34" />
                <circle cx="11" cy="11" r="8" />
              </svg>
            </button>

            <button
              type="button"
              className="helpkey duet-btn-subtle"
              aria-pressed={!quietMode}
              onClick={() => setQuietMode((q) => !q)}
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M12 7v14" />
                <path d="M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z" />
              </svg>
              <span>{quietMode ? '顯示引導' : '收起引導'}</span>
            </button>

            {isPm && (
              <div className="bar-top-pm-actions">
                <button
                  type="button"
                  className="helpkey duet-btn-outlined"
                  data-testid="open-member-mgmt-btn"
                  title="開啟成員管理與分享碼面板"
                  onClick={onOpenMemberDrawer}
                >
                  <span>成員與分享{nonPmCount > 0 ? ` (${nonPmCount})` : ''}</span>
                </button>
                <button
                  type="button"
                  className="helpkey duet-btn-outlined"
                  onClick={() => router.push(`/project/${project.id}/plan?step=2`)}
                >
                  <span>編輯規劃</span>
                </button>
                {onOpenClosurePanel && (
                  <button
                    type="button"
                    className={`helpkey ${
                      project.plan_json?.closed ||
                      (completionStats.total > 0 && completionStats.done >= completionStats.total)
                        ? 'duet-btn-outlined'
                        : 'duet-btn-subtle'
                    }`}
                    data-testid="open-closure-panel-btn"
                    onClick={onOpenClosurePanel}
                  >
                    <span>{project.plan_json?.closed ? '已結案 · 看成果' : '結案檢查'}</span>
                  </button>
                )}
              </div>
            )}
          </div>

          {/* ===== Focus Hero (.focus) ===== */}
          <section className="contentarea">
            <div className="focus" data-testid="focus-hero">
              <div>
                <div className="focusline">
                  <b
                    className={`inline ${
                      priorityOverdueDays > 0 || priorityBlocked || priorityRevise
                        ? 'urgent'
                        : 'positive'
                    }`}
                  >
                    {priorityBlocked ? (
                      <>
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <circle cx="12" cy="12" r="10" />
                          <line x1="12" x2="12" y1="8" y2="12" />
                          <line x1="12" x2="12.01" y1="16" y2="16" />
                        </svg>
                        <span className="focuslabel">等你回覆</span>
                      </>
                    ) : priorityReview ? (
                      <span className="focuslabel">
                        等你驗收 · 第 {priorityState?.versions?.length ?? 1} 版
                      </span>
                    ) : priorityOverdueDays > 0 ? (
                      <>
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <circle cx="12" cy="12" r="10" />
                          <line x1="12" x2="12" y1="8" y2="12" />
                          <line x1="12" x2="12.01" y1="16" y2="16" />
                        </svg>
                        <span className="focuslabel">已逾期 {priorityOverdueDays} 天</span>
                      </>
                    ) : priorityRevise ? (
                      <span className="focuslabel">等待對方補件</span>
                    ) : priorityDueToday ? (
                      <span className="focuslabel">今天到期</span>
                    ) : priorityTask ? (
                      <span className="focuslabel">
                        {priorityTask.due_date
                          ? `下一到期 ${formatMD(priorityTask.due_date)}`
                          : '進行中'}
                      </span>
                    ) : (
                      <span className="focuslabel">目前無待辦任務</span>
                    )}
                  </b>
                  <span>今天 {formatMDW(today)}</span>
                  {project.deadline && (
                    <span>
                      {projectOverdueDays > 0
                        ? `· 專案已逾期 ${projectOverdueDays} 天（原 ${formatMD(project.deadline)}）`
                        : `· ${formatMD(project.deadline)} ${
                            project.deadline_label === 'Deadline'
                              ? '總期限'
                              : project.deadline_label || '總期限'
                          }`}
                    </span>
                  )}
                  <button
                    type="button"
                    className="focus-ms-btn"
                    data-testid="open-milestone-overview-btn"
                    title="開啟右側里程碑總覽與驗收面板"
                    onClick={onOpenMilestoneOverview}
                  >
                    里程碑驗收 {acceptedMiles}/{totalMiles}
                  </button>
                  {saveState === 'saving' && <span className="focus-save">儲存中...</span>}
                  {saveState === 'saved' && <span className="focus-save ok">已儲存</span>}
                  {saveState === 'error' && <span className="focus-save err">儲存失敗</span>}
                </div>

                <h2 className="f-title">
                  {priorityTask
                    ? priorityBlocked
                      ? `先回覆求助：「${priorityTask.title}」`
                      : priorityReview
                        ? `先驗收成果：「${priorityTask.title}」`
                        : priorityOverdueDays > 0
                          ? `先確認「${priorityTask.title}」能不能交`
                          : `先處理：${priorityTask.title}`
                    : project.weekly_goal || '所有任務都已完成！'}
                </h2>

                <div className="f-tip guidance">
                  {priorityTask ? (
                    priorityBlocked ? (
                      <>求助內容：{priorityTask.blocker || '等待你決定下一步做法'}</>
                    ) : priorityReview ? (
                      <>
                        已交付第 {priorityState?.versions?.length ?? 1} 版成果
                        {priorityState?.criteria ? ` · 完成條件：${priorityState.criteria}` : ' · 請對照完成條件驗收或請對方補充'}
                      </>
                    ) : prioritySubtasks.length > 0 ? (
                      <>
                        核對 {prioritySubtasks.length - prioritySubDone > 0 ? `${prioritySubtasks.length - prioritySubDone} 項待確認檢核` : '所有檢核已勾選'}
                        {priorityTask.milestone_id && milestoneMap.get(priorityTask.milestone_id)?.cr
                          ? `（驗收條件：${milestoneMap.get(priorityTask.milestone_id)!.cr}）`
                          : '。點左側清單勾選框即可直接交付，或點擊任務列試排新日期。'}
                      </>
                    ) : (
                      <>
                        負責人：<strong>{formatOwnerLabel(priorityTask).short}</strong>
                        {priorityState?.criteria
                          ? ` · 驗收條件：${priorityState.criteria}`
                          : priorityTask.milestone_id && milestoneMap.get(priorityTask.milestone_id)?.cr
                            ? ` · 這次要交：${milestoneMap.get(priorityTask.milestone_id)!.cr}`
                            : ' · 點擊任一任務列的左側勾選框即可「確認交付」，點擊任務名稱可改期或看詳情。'}
                      </>
                    )
                  ) : (
                    '可點擊上方「結案檢查」核對里程碑並正式結案，或下方新增下一階段工作。'
                  )}
                </div>
              </div>

              {priorityTask ? (
                <div className="focus-cta-stack">
                  {priorityReview || priorityBlocked ? (
                    <button
                      type="button"
                      className="solid inspect"
                      data-testid="focus-handoff-btn"
                      onClick={() => onInspectTask(priorityTask, '')}
                    >
                      <span>{priorityReview ? '驗收成果' : '回覆求助'}</span>
                    </button>
                  ) : prioritySubtasks.length > 0 ? (
                    <button
                      type="button"
                      className="solid inspect"
                      aria-expanded={reviewOpen}
                      aria-controls="pm-check"
                      onClick={() => setReviewOpen((r) => !r)}
                    >
                      <span>
                        {reviewOpen
                          ? `收起檢核 ${prioritySubDone}/${prioritySubtasks.length}`
                          : `查看檢核 ${prioritySubDone}/${prioritySubtasks.length}`}
                      </span>
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M5 12h14" />
                        <path d="m12 5 7 7-7 7" />
                      </svg>
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="solid inspect"
                      data-testid="focus-deliver-btn"
                      onClick={() => onTriggerDeliver(priorityTask)}
                    >
                      <span>確認完成 ✓</span>
                    </button>
                  )}
                  <button
                    type="button"
                    className="duet-btn-outlined focus-drawer-btn"
                    title="開啟右側任務詳情抽屜"
                    onClick={() => onInspectTask(priorityTask)}
                  >
                    <span>任務詳情</span>
                  </button>
                </div>
              ) : (
                isPm && (
                  <button
                    type="button"
                    className="solid inspect"
                    onClick={() => setAddOpen(true)}
                  >
                    <span>＋ 新增一件工作</span>
                  </button>
                )
              )}
            </div>

            {/* Inline Quick Checklist (.review) */}
            {priorityTask && reviewOpen && (
              <div className="review" id="pm-check">
                {prioritySubtasks.map((st) => (
                  <label key={st.id}>
                    <input
                      type="checkbox"
                      checked={st.completed}
                      onChange={() => void onToggleSubtask(st)}
                    />
                    <span>{st.title}</span>
                  </label>
                ))}
                <div className="inline">
                  <button
                    type="button"
                    className="solid submit"
                    onClick={() => onTriggerDeliver(priorityTask)}
                  >
                    確認交付 ✓
                  </button>
                  {isPm && (
                    <button
                      type="button"
                      className="reschedule"
                      onClick={() => handleOpenPriorityInSplit(priorityTask)}
                    >
                      試排新日期
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => onInspectTask(priorityTask)}
                  >
                    開啟任務詳情（留言／卡關）
                  </button>
                </div>
              </div>
            )}

            {/* ===== Utility Bar (.utility) ===== */}
            <div className="utility">
              <div className="duet-utility-top">
                <div className="text-no" aria-live="polite" data-testid="workspace-completion-stats">
                  待辦<small className="total">{activeSubsetCount}</small>
                  <small className="total" style={{ marginLeft: 8 }} title="有效任務完成率（已排除取消與刪除任務）">
                    已完成 {completionStats.done} / {completionStats.total}
                  </small>
                </div>
                {actorMemberId && (
                  <label className="mine" data-testid="only-mine-toggle">
                    <input
                      type="checkbox"
                      checked={onlyMine}
                      onChange={(e) => setOnlyMine(e.target.checked)}
                    />
                    只看我的
                  </label>
                )}
                {isPm && (
                  <button
                    type="button"
                    className={`inline-add-btn inline-add-cta${addOpen ? ' active' : ''}`}
                    data-testid="inline-add-task-toggle"
                    aria-expanded={addOpen}
                    onClick={() => setAddOpen((a) => !a)}
                  >
                    {addOpen ? '✕ 收起新增工作' : '＋ 新增工作'}
                  </button>
                )}
                {isPm && (trashedCount > 0 || showTrash) && (
                  <button
                    type="button"
                    className={`inline-add-btn ${showTrash ? 'solid' : 'duet-btn-subtle'}`}
                    data-testid="toggle-trash-btn"
                    onClick={() => {
                      const next = !showTrash;
                      setShowTrash(next);
                      if (next) {
                        setFoldedGroups((prev) => ({ ...prev, 5: false }));
                      }
                    }}
                  >
                    {showTrash ? '返回正常任務' : `垃圾桶 (${trashedCount})`}
                  </button>
                )}
              </div>

              <div className="duet-utility-bottom">
                <div className="duet-view-switch" role="tablist" aria-label="任務排列方式">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={listMode === 'urgency'}
                    className={listMode === 'urgency' ? 'on' : ''}
                    onClick={() => setListMode('urgency')}
                  >
                    依到期順序
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={listMode === 'wbs'}
                    data-testid="workspace-wbs-view-tab"
                    className={listMode === 'wbs' ? 'on' : ''}
                    onClick={() => setListMode('wbs')}
                  >
                    階段時間軸
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={listMode === 'board'}
                    data-testid="workspace-board-view-tab"
                    className={listMode === 'board' ? 'on' : ''}
                    onClick={() => setListMode('board')}
                  >
                    看板
                  </button>
                </div>

                {listMode === 'urgency' && (
                  <>
                    <div className="period">
                      <button
                        type="button"
                        className="icon back"
                        aria-label="往前一週"
                        onClick={() => {
                          setManualRange(true);
                          setOriginOffset((o) => clamp(o - 7, -60, 120));
                        }}
                      >
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <path d="m15 18-6-6 6-6" />
                        </svg>
                      </button>
                      <span className="periodtext">
                        {formatMD(periodStartIso)} – {formatMD(periodEndIso)}
                      </span>
                      <button
                        type="button"
                        className="icon forward"
                        aria-label="往後一週"
                        onClick={() => {
                          setManualRange(true);
                          setOriginOffset((o) => clamp(o + 7, -60, 120));
                        }}
                      >
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <path d="m9 18 6-6-6-6" />
                        </svg>
                      </button>
                      <button
                        type="button"
                        className="tod duet-btn-subtle"
                        onClick={() => {
                          setManualRange(false);
                          setOriginOffset(windowDays === 10 ? -3 : -4);
                        }}
                      >
                        今天
                      </button>
                    </div>

                    <button
                      type="button"
                      className="toggle"
                      aria-expanded={ganttOpen}
                      data-testid="toggle-gantt-btn"
                      onClick={() => toggleGanttOpen(!ganttOpen)}
                    >
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M6 5h12" />
                        <path d="M4 12h10" />
                        <path d="M12 19h8" />
                      </svg>
                      <span>{ganttOpen ? '收起甘特圖' : '展開甘特圖'}</span>
                    </button>
                  </>
                )}
              </div>
            </div>

            {/* Redesigned High-Contrast Inline Quick-Add Composer Card */}
            {isPm && addOpen && (
              <form
                className="inline-add-bar"
                data-testid="inline-add-task-form"
                onSubmit={(e) => void handleSubmitInlineAdd(e)}
              >
                <div className="inline-add-head">
                  <div className="inline-add-head-txt">
                    <strong>＋ 交辦／新增一項工作</strong>
                    <span>先填名稱即可建立；需要驗收標準或子任務請點右側完整表單</span>
                  </div>
                  {onOpenCreateTaskDrawer && (
                    <button
                      type="button"
                      className="inline-add-detail-btn"
                      data-testid="inline-add-open-drawer-btn"
                      onClick={() => {
                        setAddOpen(false);
                        onOpenCreateTaskDrawer({
                          title: addTitle.trim() || undefined,
                          dueDate: addDueDate || undefined,
                          assigneeIds: addAssigneeId ? [addAssigneeId] : undefined,
                          milestoneId: addMilestoneId || undefined,
                        });
                      }}
                    >
                      <span>＋ 填寫詳細設定（驗收標準・子任務）</span>
                    </button>
                  )}
                </div>

                <div className="inline-add-grid">
                  <label className="inline-add-field title">
                    <span>工作名稱 <em>*</em></span>
                    <input
                      className="inline-add-input"
                      data-testid="inline-add-task-title"
                      value={addTitle}
                      onChange={(e) => setAddTitle(e.target.value)}
                      placeholder="例如：確認診所教育訓練簡報並約定試講時間"
                      required
                    />
                  </label>
                  <label className="inline-add-field">
                    <span>截止日期</span>
                    <input
                      type="date"
                      className="inline-add-date"
                      aria-label="截止日"
                      value={addDueDate}
                      onChange={(e) => setAddDueDate(e.target.value)}
                    />
                  </label>
                  <label className="inline-add-field">
                    <span>誰來負責</span>
                    <select
                      className="inline-add-sel"
                      aria-label="負責人"
                      value={addAssigneeId}
                      onChange={(e) => setAddAssigneeId(e.target.value)}
                    >
                      <option value="">未分配負責人</option>
                      {snapshot.assignees.map((a) => (
                        <option key={a.id} value={a.id}>
                          {resolveMemberDisplayName(a, {
                            actorMemberId,
                            isPmActor: isPm,
                            memberNicknames,
                          })}
                        </option>
                      ))}
                    </select>
                  </label>
                  {validMilestones.length > 0 && (
                    <label className="inline-add-field">
                      <span>歸屬里程碑</span>
                      <select
                        className="inline-add-sel"
                        aria-label="歸屬里程碑"
                        value={addMilestoneId}
                        onChange={(e) => setAddMilestoneId(e.target.value)}
                      >
                        <option value="">不綁定里程碑</option>
                        {validMilestones.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                </div>

                <div className="inline-add-actions">
                  <button
                    type="button"
                    className="duet-btn-subtle"
                    style={{ minHeight: 36, padding: '5px 14px', fontWeight: 600 }}
                    onClick={() => setAddOpen(false)}
                  >
                    取消
                  </button>
                  <button
                    type="submit"
                    className="inline-add-submit"
                    disabled={addingTask || !addTitle.trim()}
                  >
                    {addingTask ? '新增中...' : '＋ 立即新增工作'}
                  </button>
                </div>
              </form>
            )}

            {/* Undo Receipt Bar (.receipt) */}
            {receiptUndo && (
              <div className="receipt" data-testid="split-receipt-bar">
                <span aria-live="polite">{receiptUndo.message}</span>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button
                    type="button"
                    onClick={() => void onUndoReceipt(receiptUndo)}
                  >
                    復原
                  </button>
                  <button type="button" onClick={onDismissReceipt}>
                    關閉
                  </button>
                </div>
              </div>
            )}

            {(searchQuery.trim() || showTrash) && (
              <div className="duet-results-bar" role="status" data-testid="workspace-results-bar">
                <span>
                  {showTrash
                    ? `垃圾桶共 ${visibleTasks.length} 項任務`
                    : `符合「${searchQuery.trim()}」共 ${visibleTasks.length} 項結果`}
                </span>
                <button
                  type="button"
                  className="rs-clear-btn"
                  onClick={() => {
                    setSearchQuery('');
                    setShowTrash(false);
                  }}
                >
                  清除篩選
                </button>
              </div>
            )}

            {listMode === 'wbs' ? (
              visibleTasks.length === 0 && (searchQuery.trim() || onlyMine || showTrash) ? (
                <EmptyStateCard
                  compact
                  icon={searchQuery.trim() || onlyMine ? 'search' : 'checklist'}
                  title={showTrash ? '垃圾桶目前是空的' : '找不到符合條件的工作'}
                  description="試著清除搜尋關鍵字或切換檢視條件，即可查看全部階段與任務。"
                  actions={
                    <button
                      type="button"
                      className="btn"
                      onClick={() => {
                        setOnlyMine(false);
                        setSearchQuery('');
                        setShowTrash(false);
                      }}
                    >
                      顯示全部任務
                    </button>
                  }
                />
              ) : (
                <SharedWbsGanttSheet
                  mode="execute"
                  defaultSplit={0.55}
                  phases={project.plan_json?.phases ?? []}
                  milestones={milestones}
                  tasks={visibleTasks}
                  subtasks={snapshot.subtasks}
                  wbsNodes={project.plan_json?.wbsNodes}
                  assignees={snapshot.assignees}
                  taskAssignees={taskAssignees}
                  dependencies={dependencies}
                  taskStates={taskStates}
                  memberNicknames={memberNicknames}
                  actorMemberId={actorMemberId}
                  projectDeadline={project.deadline}
                  projectDeadlineLabel={project.deadline_label}
                  canEditSchedule={isPm}
                  hideEmptyMilestones={Boolean(searchQuery.trim() || onlyMine || showTrash)}
                  onPatchTaskField={(t, field, val) => {
                    if (field === 'due_date') {
                      void onQuickSaveDates(t, t.start_date, val);
                    } else if (field === 'start_date') {
                      void onQuickSaveDates(t, val || null, t.due_date || today);
                    }
                  }}
                  onPatchTaskDates={(t, startIso, dueIso) => {
                    void onQuickSaveDates(t, startIso, dueIso || t.due_date || today);
                  }}
                  onToggleSubtask={onToggleSubtask}
                  onToggleWbsNode={onToggleWbsNode}
                  onTriggerDeliver={onTriggerDeliver}
                  onReopenTask={onReopenTask}
                  onInspectTask={onInspectTask}
                  onEditPhaseStructure={
                    isPm
                      ? () => router.push(`/project/${project.id}/plan?step=2`)
                      : undefined
                  }
                />
              )
            ) : listMode === 'board' ? (
              /* ===== Master UI Kanban Board (.kanban) ===== */
              <div
                className="kanban scroll-area scroll-area-inline"
                data-testid="workspace-kanban-board"
              >
                {(
                  [
                    { key: 'todo', title: '待開始', targetStatus: 'todo' as ProgressStatus },
                    { key: 'in_progress', title: '進行中／待補', targetStatus: 'in_progress' as ProgressStatus },
                    { key: 'review_blocked', title: '待驗收／卡關', targetStatus: 'in_progress' as ProgressStatus },
                    { key: 'done', title: '已完成', targetStatus: 'done' as ProgressStatus },
                  ] as const
                ).map((col) => {
                  const colTasks = visibleTasks.filter((t) => {
                    if (isTaskCancelled(t.id, taskStates) || isTaskTrashed(t.id, taskStates)) {
                      return false;
                    }
                    const eff = getEffectiveTaskStatus(t, taskStates);
                    if (col.key === 'todo') return eff === 'todo';
                    if (col.key === 'in_progress') return eff === 'in_progress' || eff === 'revise';
                    if (col.key === 'review_blocked') return eff === 'review' || eff === 'blocked';
                    return eff === 'done';
                  });
                  return (
                    <section
                      key={col.key}
                      className={`kanban-column col-${col.key}${dragOverCol === col.key ? ' drag-over' : ''}`}
                      data-testid={`kanban-col-${col.key}`}
                      onDragOver={(e) => {
                        if (!isPm || projectCompleted || col.key === 'review_blocked') return;
                        e.preventDefault();
                        setDragOverCol(col.key);
                      }}
                      onDragLeave={() => setDragOverCol((c) => (c === col.key ? null : c))}
                      onDrop={(e) => {
                        e.preventDefault();
                        setDragOverCol(null);
                        if (!isPm || projectCompleted || !dragBoardTaskId) return;
                        const t = visibleTasks.find((x) => x.id === dragBoardTaskId);
                        setDragBoardTaskId(null);
                        if (!t) return;
                        if (col.key === 'done') {
                          onTriggerDeliver(t);
                        } else if (col.key === 'todo') {
                          void onReopenTask(t);
                        } else if (col.key === 'in_progress') {
                          void onQuickStatusMove?.(t, 'in_progress');
                        }
                      }}
                    >
                      <header className="kanban-header">
                        <h2 className="kanban-title">
                          <span className="kanban-col-dot" aria-hidden="true" />
                          {col.title}
                        </h2>
                        <span className="kanban-count">{colTasks.length}</span>
                      </header>
                      <ol className="kanban-items">
                        {colTasks.length === 0 ? (
                          <li className="kanban-empty">目前沒有此狀態的任務</li>
                        ) : (
                          colTasks.map((t) => {
                            const eff = getEffectiveTaskStatus(t, taskStates);
                            const late = getTaskOverdueDays(t, taskStates, today);
                            const owners = getRowAssignees(t);
                            return (
                              <li
                                key={t.id}
                                className={`kanban-card eff-${eff}`}
                                draggable={isPm && !projectCompleted}
                                onDragStart={() => setDragBoardTaskId(t.id)}
                                onDragEnd={() => {
                                  setDragBoardTaskId(null);
                                  setDragOverCol(null);
                                }}
                                data-testid={`kanban-card-${t.id}`}
                              >
                                <div className="kanban-card-top">
                                  <span className={`pa-eff-badge eff-${eff}`}>
                                    {EFFECTIVE_STATUS_LABELS[eff]}
                                  </span>
                                  {late > 0 && (
                                    <span className="kanban-late">逾期 {late} 天</span>
                                  )}
                                </div>
                                <button
                                  type="button"
                                  className="kanban-card-title"
                                  onClick={() => onInspectTask(t, '')}
                                >
                                  {t.title}
                                </button>
                                <div className="kanban-card-meta">
                                  <MemberAvatarStack
                                    members={owners}
                                    actorMemberId={actorMemberId}
                                    isPmActor={isPm}
                                    memberNicknames={memberNicknames}
                                    size="sm"
                                    showNames
                                    fallbackText="未分配"
                                  />
                                  {t.due_date && (
                                    <span className="kanban-due">{formatMD(t.due_date)}</span>
                                  )}
                                </div>
                                {isPm && !projectCompleted && (
                                  <div className="kanban-card-acts">
                                    {eff === 'todo' && onQuickStatusMove && (
                                      <button
                                        type="button"
                                        className="kanban-mini-btn"
                                        onClick={() => void onQuickStatusMove(t, 'in_progress')}
                                      >
                                        開始進行 →
                                      </button>
                                    )}
                                    {(eff === 'review' || eff === 'blocked') && (
                                      <button
                                        type="button"
                                        className="kanban-mini-btn primary"
                                        onClick={() => onInspectTask(t, '')}
                                      >
                                        {eff === 'review' ? '進入驗收 ›' : '處理卡關 ›'}
                                      </button>
                                    )}
                                    {(eff === 'in_progress' || eff === 'revise') && (
                                      <button
                                        type="button"
                                        className="kanban-mini-btn"
                                        onClick={() => onTriggerDeliver(t)}
                                      >
                                        確認完成 ✓
                                      </button>
                                    )}
                                  </div>
                                )}
                              </li>
                            );
                          })
                        )}
                      </ol>
                    </section>
                  );
                })}
              </div>
            ) : (
            /* ===== Split Sheet (.sheet) ===== */
            <div className="duet-gantt-scroll scroll-area scroll-area-inline">
            <div
              className={`sheet ${resizing ? 'resizing' : ''}`}
              ref={sheetRef}
              style={
                {
                  '--cut': `${clamp(split, boundsLo, boundsHi) * 100}%`,
                  '--nd': windowDays,
                  '--tx': todayStripeOffset,
                } as React.CSSProperties
              }
            >
              {/* Header row */}
              <div className="srow head">
                <div className="left">
                  <div className="cell head-cell">
                    <span>工作項目</span>
                    <span className="owner">負責人</span>
                    <span className="state">狀態</span>
                    <span className="datecell">截止日</span>
                    <span className="head-more" aria-hidden="true" />
                  </div>
                </div>
                <div
                  className="time axis"
                  ref={axisRef}
                  style={{ '--nd': windowDays } as React.CSSProperties}
                >
                  {axisDays.map((d) => (
                    <span
                      key={d.iso}
                      aria-label={formatMD(d.iso)}
                      className={`${d.isNow ? 'now ' : d.isWeekend ? 'weekend ' : ''}${
                        d.visible ? '' : 'muteday'
                      }`}
                    >
                      <span style={d.isMonthFirst ? { whiteSpace: 'nowrap' } : undefined}>
                        {d.topLabel}
                      </span>
                      <b>{d.dayNum}</b>
                    </span>
                  ))}
                </div>
              </div>

              {/* Task & Gantt rows */}
              <div className="rows">
                {visibleTasks.length === 0 ? (
                  <EmptyStateCard
                    compact
                    icon={searchQuery.trim() || onlyMine ? 'search' : 'checklist'}
                    title={
                      showTrash
                        ? '垃圾桶目前是空的'
                        : searchQuery.trim() || onlyMine
                          ? '找不到符合條件的工作'
                          : '目前還沒有任何工作項目'
                    }
                    description={
                      showTrash
                        ? '被移除的任務會暫時放在這裡，需要時隨時都能還原。'
                        : searchQuery.trim() || onlyMine
                          ? '試著清除搜尋關鍵字或取消「只看我的」，即可看到全部任務。'
                          : '點擊上方「＋ 新增工作」，先寫下一件要交付的事和日期就可以開始。'
                    }
                    actions={
                      searchQuery.trim() || onlyMine ? (
                        <button
                          type="button"
                          className="btn"
                          onClick={() => {
                            setOnlyMine(false);
                            setSearchQuery('');
                          }}
                        >
                          顯示全部任務
                        </button>
                      ) : (
                        isPm && !showTrash && (
                          <button
                            type="button"
                            className="btn dark"
                            onClick={() => setAddOpen(true)}
                          >
                            ＋ 新增第一項工作
                          </button>
                        )
                      )
                    }
                  />
                ) : (
                  GROUPS.map((groupLabel, gi) => {
                    const chunk = visibleTasks
                      .filter((t) => sectionFor(t) === gi)
                      .slice()
                      .sort((a, b) => {
                        const ad = a.due_date || '9999-12-31';
                        const bd = b.due_date || '9999-12-31';
                        if (ad !== bd) return ad < bd ? -1 : 1;
                        return a.title.localeCompare(b.title, 'zh-Hant');
                      });

                    if (chunk.length === 0) return null;
                    const isFolded = effectiveFolded(gi);
                    const groupPresetDate =
                      gi === 0
                        ? today
                        : gi === 1
                          ? addDays(today, 7)
                          : gi === 2
                            ? addDays(today, 14)
                            : null;

                    return (
                      <div key={groupLabel}>
                        <div className="srow group">
                          <div className="left group-left-flex">
                            <button
                              type="button"
                              aria-expanded={!isFolded}
                              onClick={() =>
                                setFoldedGroups((prev) => ({ ...prev, [gi]: !isFolded }))
                              }
                            >
                              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                <path d="m6 9 6 6 6-6" />
                              </svg>
                              {groupLabel} <span className="qty">{chunk.length} 項</span>
                            </button>
                            {isPm && groupPresetDate && !showTrash && (
                              <button
                                type="button"
                                className="group-quick-add"
                                title={`在此區間（${formatMD(groupPresetDate)}）快速新增工作`}
                                onClick={() => {
                                  setAddDueDate(groupPresetDate);
                                  setAddOpen(true);
                                }}
                              >
                                ＋ 新增
                              </button>
                            )}
                          </div>
                          <div
                            className="time"
                            style={{ '--unit': `calc(100% / ${windowDays})` } as React.CSSProperties}
                          >
                            {showTodayStripe && (
                              <div
                                className="stripe"
                                style={{ '--tx': todayStripeOffset } as React.CSSProperties}
                              />
                            )}
                            {monthEdgeOffsets.map((mOff) => (
                              <div
                                key={mOff}
                                className="month-edge"
                                style={{ '--jan': mOff } as React.CSSProperties}
                              />
                            ))}
                          </div>
                        </div>

                        {!isFolded &&
                          chunk.map((task) => {
                            const { startIso, dueIso, hasDates } = effectiveDates(task);
                            const isSelected = selectedTaskId === task.id;
                            const isPendingPreview =
                              isSelected &&
                              Boolean(previewDueDate) &&
                              previewDueDate !== (task.due_date || today);
                            const isCancelled = isTaskCancelled(task.id, taskStates);
                            const isTrashed = isTaskTrashed(task.id, taskStates);
                            const isInactive = isCancelled || isTrashed;
                            const rowEff = getEffectiveTaskStatus(task, taskStates);
                            const isDone = rowEff === 'done';
                            const isBlocked = !isInactive && rowEff === 'blocked';
                            const isReview = !isInactive && rowEff === 'review';
                            const isRevise = !isInactive && rowEff === 'revise';
                            const isLate =
                              !isInactive &&
                              !isDone &&
                              !isReview &&
                              Boolean(task.due_date) &&
                              dueIso < today;
                            const isWorking = !isInactive && rowEff === 'in_progress';
                            const owner = formatOwnerLabel(task);
                            const rowAssignees = getRowAssignees(task);
                            const stLabel = statusLabelFor(task, dueIso);
                            const taskSubs = snapshot.subtasks.filter((s) => s.task_id === task.id);
                            const subDoneCount = taskSubs.filter((s) => s.completed).length;

                            const startOffset = diffDays(today, startIso);
                            const dueOffset = diffDays(today, dueIso);
                            const clippedLeft = startOffset < originOffset;
                            const clippedRight = dueOffset >= originOffset + windowDays;
                            const completelyBefore = dueOffset < originOffset;
                            const completelyAfter = startOffset >= originOffset + windowDays;
                            const visLeft = Math.max(originOffset, startOffset);
                            const visRight = Math.min(dueOffset, originOffset + windowDays - 1);

                            const barClass = `spanbar ${
                              isPendingPreview
                                ? 'pending'
                                : isDone
                                  ? 'done'
                                  : isLate || isBlocked || isRevise
                                    ? 'past'
                                    : isWorking || isReview
                                      ? 'ongoing'
                                      : startOffset > 6
                                        ? 'later'
                                        : ''
                            }${clippedLeft ? ' clipped' : ''}${clippedRight ? ' endcut' : ''}`;

                            const previewDateVal = previewDueDate || task.due_date || today;
                            const hasDateChange =
                              Boolean(previewDueDate) &&
                              previewDueDate !== (task.due_date || '');
                            const linkedMs = task.milestone_id
                              ? milestoneMap.get(task.milestone_id)
                              : undefined;
                            const msOverDays =
                              linkedMs?.date && previewDateVal > linkedMs.date
                                ? diffDays(linkedMs.date, previewDateVal)
                                : 0;
                            const deadlineOverDays =
                              project.deadline && previewDateVal > project.deadline
                                ? diffDays(project.deadline, previewDateVal)
                                : 0;
                            const previewOverdueDays =
                              !isDone && !isReview && previewDateVal < today
                                ? Math.abs(diffDays(today, previewDateVal))
                                : 0;
                            const downstreamCount = getSuccessors(task.id, dependencies).length;
                            const cascadeCheck = hasDateChange
                              ? computeCascadeImpact({
                                  changedTaskId: task.id,
                                  newStartDate: startIso,
                                  newDueDate: previewDateVal,
                                  tasks: snapshot.tasks,
                                  dependencies,
                                  milestones: validMilestones,
                                  projectDeadline: project.deadline,
                                  projectDeadlineLabel: project.deadline_label || '專案截止日',
                                  assigneeMap,
                                  taskAssignees,
                                })
                              : null;

                            return (
                              <div key={task.id}>
                                <div
                                  data-id={task.id}
                                  data-testid={`task-row-${task.id}`}
                                  className={`srow taskrow${isLate || isBlocked || isRevise ? ' late' : ''}${
                                    isSelected ? ' selected' : ''
                                  }${isCancelled ? ' cancelled' : ''}${isTrashed ? ' trashed' : ''}`}
                                >
                                  <div className="left left-split-cell">
                                    {/* Direct 1-click Deliver checkbox (distinct icon for cancelled/trashed) */}
                                    {isInactive ? (
                                      <span
                                        className="row-deliver-chk inactive"
                                        aria-hidden="true"
                                        title={isTrashed ? '已移至垃圾桶' : '已取消'}
                                      >
                                        {isCancelled ? '⊘' : ''}
                                      </span>
                                    ) : (
                                      <button
                                        type="button"
                                        role="checkbox"
                                        aria-checked={isDone}
                                        data-testid={`task-checkbox-${task.id}`}
                                        className={`row-deliver-chk ${isDone ? 'done' : isReview ? 'review' : ''}`}
                                        title={
                                          isDone
                                            ? '點擊撤回完成狀態'
                                            : isReview
                                              ? '查看交件並驗收'
                                              : '點擊確認交付'
                                        }
                                        aria-label={
                                          isDone
                                            ? `撤回已完成：${task.title}`
                                            : isReview
                                              ? `驗收成果：${task.title}`
                                              : `確認交付：${task.title}`
                                        }
                                        onClick={(ev) => {
                                          ev.stopPropagation();
                                          if (isDone) {
                                            void onReopenTask(task);
                                          } else if (isReview) {
                                            onInspectTask(task, '');
                                          } else {
                                            onTriggerDeliver(task);
                                          }
                                        }}
                                      >
                                        {isDone && (
                                          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                            <path d="M20 6 9 17l-5-5" />
                                          </svg>
                                        )}
                                      </button>
                                    )}

                                    <div className="cell" role="group" aria-label={task.title}>
                                      <button
                                        type="button"
                                        className={`taskname cell-title-btn ${
                                          isCancelled
                                            ? 'cancelled'
                                            : isDone
                                              ? 'done'
                                              : isLate || isBlocked || isRevise
                                                ? 'hot'
                                                : isWorking || isReview
                                                  ? 'doing'
                                                  : ''
                                        }`}
                                        data-testid={`task-open-${task.id}`}
                                        onClick={() => onInspectTask(task, '')}
                                      >
                                        <span>{task.title}</span>
                                        {taskSubs.length > 0 && (
                                          <em className="row-sub-cnt">
                                            {subDoneCount}/{taskSubs.length}
                                          </em>
                                        )}
                                      </button>

                                      <button
                                        type="button"
                                        className="owner owner-btn"
                                        data-testid={`task-owner-open-${task.id}`}
                                        title={owner.full}
                                        aria-label={`調整負責人：${owner.full}`}
                                        onClick={(ev) => {
                                          ev.stopPropagation();
                                          onInspectTask(task, 'members');
                                        }}
                                      >
                                        <MemberAvatarStack
                                          members={rowAssignees}
                                          actorMemberId={actorMemberId}
                                          isPmActor={isPm}
                                          memberNicknames={memberNicknames}
                                          maxVisible={2}
                                          showNames={false}
                                        />
                                        <span className="owner-name">{owner.short}</span>
                                      </button>

                                      <button
                                        type="button"
                                        className={`state state-btn ${
                                          isLate || isBlocked || isRevise
                                            ? 'over'
                                            : isWorking || isReview
                                              ? 'work'
                                              : ''
                                        }`}
                                        onClick={() => onInspectTask(task, '')}
                                      >
                                        {stLabel}
                                      </button>

                                      <button
                                        type="button"
                                        className={`datecell datecell-btn ${isLate ? 'late' : ''}`}
                                        data-testid={`task-date-open-${task.id}`}
                                        aria-label={`調整排程：${task.due_date ? formatMD(dueIso) : '未排'}`}
                                        onClick={(ev) => {
                                          ev.stopPropagation();
                                          onInspectTask(task, 'dates');
                                        }}
                                      >
                                        <span className={`dd${isPendingPreview ? ' proposed' : ''}`}>
                                          {task.due_date || isPendingPreview
                                            ? formatMD(dueIso)
                                            : '未排'}
                                        </span>
                                      </button>

                                      {isInactive && isPm && onRestoreTask ? (
                                        <button
                                          type="button"
                                          className="row-restore-btn"
                                          data-testid={`task-restore-${task.id}`}
                                          onClick={(ev) => {
                                            ev.stopPropagation();
                                            void onRestoreTask(task);
                                          }}
                                        >
                                          還原
                                        </button>
                                      ) : isPm && isLate ? (
                                        <button
                                          type="button"
                                          className="row-rescue-btn"
                                          data-testid={`task-rescue-open-${task.id}`}
                                          aria-label={`延誤急救或改期：${task.title}`}
                                          title="開啟延誤急救選項"
                                          onClick={(ev) => {
                                            ev.stopPropagation();
                                            onOpenDelayRescue(task);
                                          }}
                                        >
                                          急救
                                        </button>
                                      ) : (
                                        <button
                                          type="button"
                                          className="row-more-btn"
                                          data-testid={`task-more-open-${task.id}`}
                                          aria-label={`任務詳情：${task.title}`}
                                          title="開啟任務詳情與更多操作"
                                          onClick={(ev) => {
                                            ev.stopPropagation();
                                            onInspectTask(task, '');
                                          }}
                                        >
                                          詳情
                                        </button>
                                      )}
                                    </div>
                                  </div>

                                  <div
                                    className="time track"
                                    style={
                                      {
                                        '--unit': `calc(100% / ${windowDays})`,
                                        '--s': visLeft - originOffset,
                                        '--end': visRight - originOffset + 1,
                                        '--len': Math.max(1, visRight - visLeft + 1),
                                      } as React.CSSProperties
                                    }
                                  >
                                    {showTodayStripe && (
                                      <div
                                        className="stripe"
                                        style={{ '--tx': todayStripeOffset } as React.CSSProperties}
                                      />
                                    )}
                                    {monthEdgeOffsets.map((mOff) => (
                                      <div
                                        key={mOff}
                                        className="month-edge"
                                        style={{ '--jan': mOff } as React.CSSProperties}
                                      />
                                    ))}

                                    {isInactive ? (
                                      <span className="outside muted-inactive">
                                        {isTrashed ? '已移至垃圾桶' : '已取消（不列入排程）'}
                                      </span>
                                    ) : !hasDates ? (
                                      <button
                                        type="button"
                                        className="outside after"
                                        onClick={() => onInspectTask(task, 'dates')}
                                      >
                                        設定日期
                                      </button>
                                    ) : completelyBefore || completelyAfter ? (
                                      <button
                                        type="button"
                                        className={`outside ${completelyBefore ? 'before' : 'after'}`}
                                        onClick={() => showDateInGantt(dueIso)}
                                      >
                                        {completelyBefore
                                          ? `‹ ${formatMD(dueIso)}`
                                          : `${formatMD(dueIso)} ›`}
                                      </button>
                                    ) : (
                                      <>
                                        <span className={barClass} />
                                        {isPm && !isDone && !clippedRight && (
                                          <button
                                            type="button"
                                            className={`stretch${isPendingPreview ? ' pending' : ''}`}
                                            aria-label={`${task.title}，截止 ${formatMD(dueIso)}。拖曳調整截止日`}
                                            onPointerDown={(ev) => {
                                              const tr = ev.currentTarget.parentElement as HTMLDivElement;
                                              handleStretchPointerDown(ev, task, tr);
                                            }}
                                            onKeyDown={(ev) => {
                                              if (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight') {
                                                ev.preventDefault();
                                                setSelectedTaskId(task.id);
                                                const cur = previewDueDate || task.due_date || today;
                                                setPreviewDueDate(
                                                  addDays(cur, ev.key === 'ArrowRight' ? 1 : -1)
                                                );
                                              }
                                            }}
                                          />
                                        )}
                                        {dragFlight?.taskId === task.id && (
                                          <span className="flight">
                                            {formatMD(dragFlight.dateIso)}
                                          </span>
                                        )}
                                        {clippedRight && !isDone && (
                                          <button
                                            type="button"
                                            className="outside after"
                                            style={{ zIndex: 1, background: 'var(--paper)' }}
                                            onClick={() => showDateInGantt(dueIso)}
                                          >
                                            {formatMD(dueIso)} ›
                                          </button>
                                        )}
                                      </>
                                    )}
                                  </div>
                                </div>

                                {/* Inline Quick Action & Reschedule Bar (.editor) */}
                                {isSelected && (
                                  <div className="editor" data-testid={`inline-editor-${task.id}`}>
                                    <div className="read" aria-live="polite">
                                      <strong>
                                        {hasDateChange
                                          ? `${task.due_date ? formatMD(task.due_date) : '未定'} → ${formatMD(previewDateVal)}　${task.title}`
                                          : `${owner.short}　·　${
                                              task.start_date ? formatMD(task.start_date) : '未定'
                                            } – ${
                                              task.due_date ? formatMD(task.due_date) : '未定'
                                            }　·　${stLabel}${
                                              taskSubs.length > 0
                                                ? `　·　子任務 ${subDoneCount}/${taskSubs.length}`
                                                : ''
                                            }`}
                                      </strong>
                                      <div
                                        className={`impact${
                                          msOverDays > 0 || deadlineOverDays > 0 || previewOverdueDays > 0
                                            ? ' danger'
                                            : ''
                                        }`}
                                      >
                                        {msOverDays > 0 ? (
                                          <>
                                            比里程碑「{linkedMs?.name}」晚 {msOverDays} 天。
                                          </>
                                        ) : linkedMs?.date ? (
                                          <>
                                            「{linkedMs.name}」預定 {formatMD(linkedMs.date)} 驗收
                                            {linkedMs.cr ? `（標準：${linkedMs.cr}）` : ''}。
                                          </>
                                        ) : null}
                                        {deadlineOverDays > 0 && (
                                          <>也會超過專案截止日 {deadlineOverDays} 天。</>
                                        )}
                                        {hasDateChange && (
                                          <>
                                            {cascadeCheck && cascadeCheck.impactedTasks.length > 0
                                              ? `將連動影響 ${cascadeCheck.impactedTasks.length} 項後續任務。`
                                              : downstreamCount === 0
                                                ? '目前沒有會被連帶延誤的後續任務。'
                                                : '未卡住後續相依任務。'}
                                          </>
                                        )}
                                        {previewOverdueDays > 0 && (
                                          <>已逾期 {previewOverdueDays} 天。</>
                                        )}
                                      </div>
                                    </div>

                                    <div className="edit-actions">
                                      {!isDone ? (
                                        <button
                                          type="button"
                                          className="editor-deliver-btn"
                                          data-testid={`editor-deliver-${task.id}`}
                                          onClick={() => onTriggerDeliver(task)}
                                        >
                                          確認交付 ✓
                                        </button>
                                      ) : (
                                        <button
                                          type="button"
                                          className="duet-btn-outlined"
                                          onClick={() => void onReopenTask(task)}
                                        >
                                          撤回交付
                                        </button>
                                      )}

                                      {isPm && !isDone && (
                                        <input
                                          type="date"
                                          className="date-input"
                                          aria-label="調整截止日"
                                          value={previewDateVal}
                                          onChange={(e) => {
                                            if (!e.target.value) return;
                                            setPreviewDueDate(e.target.value);
                                            showDateInGantt(e.target.value);
                                          }}
                                        />
                                      )}

                                      {isPm && hasDateChange && (
                                        <button
                                          type="button"
                                          className="solid commit"
                                          disabled={saveState === 'saving'}
                                          onClick={() => {
                                            const nextDue = previewDateVal;
                                            setSelectedTaskId(null);
                                            setPreviewDueDate(null);
                                            void onQuickSaveDates(task, task.start_date, nextDue);
                                          }}
                                        >
                                          確認改期
                                        </button>
                                      )}

                                      <button
                                        type="button"
                                        className="duet-btn-outlined"
                                        title="開啟右側任務詳情抽屜：管理子任務、留言與卡關回報"
                                        onClick={() => onInspectTask(task)}
                                      >
                                        任務詳情
                                      </button>

                                      {isPm && isLate && (
                                        <button
                                          type="button"
                                          className="duet-btn-outlined"
                                          onClick={() => {
                                            setSelectedTaskId(null);
                                            setPreviewDueDate(null);
                                            onOpenDelayRescue(task);
                                          }}
                                        >
                                          Delay 急救
                                        </button>
                                      )}

                                      <button
                                        type="button"
                                        onClick={() => {
                                          setSelectedTaskId(null);
                                          setPreviewDueDate(null);
                                        }}
                                      >
                                        {hasDateChange ? '取消' : '關閉'}
                                      </button>
                                    </div>
                                  </div>
                                )}
                              </div>
                            );
                          })}
                      </div>
                    );
                  })
                )}
              </div>

              {/* Draggable Split Seam */}
              <button
                ref={seamRef}
                type="button"
                className="seam"
                role="separator"
                aria-orientation="vertical"
                aria-label="調整清單與甘特圖比例，拖曳或按左右方向鍵，按 Enter 收合"
                aria-valuemin={Math.round(boundsLo * 100)}
                aria-valuemax={Math.round(boundsHi * 100)}
                aria-valuenow={ganttOpen ? splitPct : 100}
                onPointerDown={handleSeamPointerDown}
                onKeyDown={handleSeamKeyDown}
                onClick={(e) => {
                  if (e.detail === 0) toggleGanttOpen(!ganttOpen);
                }}
              >
                <span className="grip">
                  <svg className="dragmark" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <circle cx="9" cy="12" r="1" />
                    <circle cx="9" cy="5" r="1" />
                    <circle cx="9" cy="19" r="1" />
                    <circle cx="15" cy="12" r="1" />
                    <circle cx="15" cy="5" r="1" />
                    <circle cx="15" cy="19" r="1" />
                  </svg>
                  <svg className="openmark" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="m11 17-5-5 5-5" />
                    <path d="m18 17-5-5 5-5" />
                  </svg>
                  <em>甘特圖</em>
                </span>
                <span className="split-meter">
                  {ganttOpen ? `${splitPct} / ${100 - splitPct}` : '只看清單'}
                </span>
              </button>
            </div>
            </div>
            )}

            {/* Footer Legend (.foot) */}
            <div className="foot">
              <span className="key">逾期／卡關</span>
              <span className="key">進行中</span>
              <span className="key">待開始</span>
              <span className="hint guidance">
                {ganttOpen
                  ? '點左側勾選框直接「確認交付」；點任務列可改期或打開「任務詳情」；拖曳中線可調甘特圖比例。'
                  : '把右側「甘特圖」往左拉，就能對照每一項任務的時間。'}
              </span>
            </div>
          </section>
        </div>
        </div>
      </div>
    </div>
  );
}
