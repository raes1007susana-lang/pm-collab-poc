'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CascadeRescheduleModal } from '@/components/CascadeRescheduleModal';
import { CuteLoadingScreen } from '@/components/CuteLoadingScreen';
import {
  IconChev,
  IconDown,
  IconLeft,
  IconUp,
  IconX,
} from '@/components/Icons';
import { SharedWbsGanttSheet } from '@/components/SharedWbsGanttSheet';
import {
  TaskInspectorDrawer,
  type DrawerPart,
  type TaskSaveResult,
  type UnifiedTaskSavePayload,
} from '@/components/TaskInspectorDrawer';
import { addDays, diffDays, formatMD, todayIso } from '@/lib/dates';
import {
  computeCascadeImpact,
  getValidMilestones,
  pruneDependencies,
  wouldCreateCycle,
  type CascadeImpactResult,
  type ImpactedTaskItem,
} from '@/lib/dependencies';
import {
  evaluatePlanDiagnostics,
  getMergedTaskWbsTree,
  PLAN_GOAL_PRESETS,
  suggestTaskSplitParts,
} from '@/lib/plan-diagnostics';
import {
  getTaskAssigneeIds,
  isTaskExcludedFromStats,
  type AssigneeOption,
  type MemberRoleType,
  type PlanMilestone,
  type PlanPhase,
  type ProjectRecord,
  type ProjectSnapshot,
  type SubtaskRecord,
  type TaskLifecycleState,
  type TaskRecord,
  type WbsNode,
} from '@/lib/types';
import {
  generateReverseWbsDraft,
  type GeneratedWbsDraft,
  type ProjectTemplateType,
  type ReverseStakeholderInput,
} from '@/lib/wbs-generator';

const FOUR_STEPS: Array<{
  num: number;
  label: string;
  sub: string;
}> = [
  { num: 1, label: '專案定義', sub: '設定目標與交件日' },
  { num: 2, label: '工作拆解', sub: '切出階段與工作' },
  { num: 3, label: '時程與分工', sub: '排期限與誰負責' },
  { num: 4, label: '檢查並送出', sub: '確認無誤・準備上線' },
];

const DIRECT_PH_ID = '__direct__';
const UNGROUPED_MS_ID = '__ungrouped__';

function makeLocalId(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID().slice(0, 8)}`;
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

function makeUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function mapUrlStep(rawStep: number): number {
  if (!Number.isInteger(rawStep) || rawStep < 1) return 1;
  if (rawStep === 1) return 1;
  if (rawStep >= 2 && rawStep <= 4) {
    // Support both new 4-step (?step=2..4) and legacy bookmarks (?step=5 -> 3, ?step=6 -> 4)
    return rawStep;
  }
  if (rawStep === 5) return 3;
  if (rawStep >= 6) return 4;
  return 1;
}

interface ProjectPlannerProps {
  projectId: string | null; // null at /plan/new
}

interface PendingCascadeContext {
  task: TaskRecord;
  field: 'start_date' | 'due_date';
  value: string;
  impact: CascadeImpactResult;
}

export function ProjectPlanner({ projectId }: ProjectPlannerProps) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const rawStepParam = Number(searchParams.get('step') || '1');
  // Preserve direct query routing: ?step=2 -> Step 2 (工作拆解), ?step=3 -> Step 3, ?step=4 -> Step 4
  const initialStep = projectId ? mapUrlStep(rawStepParam) : 1;

  const [step, setStep] = useState<number>(initialStep);
  const [maxVisitedStep, setMaxVisitedStep] = useState<number>(
    projectId ? Math.max(4, initialStep) : 1
  );
  const [loading, setLoading] = useState<boolean>(Boolean(projectId));
  const [saving, setSaving] = useState<boolean>(false);
  const [savedLabel, setSavedLabel] = useState<string>('');
  const [errorMsg, setErrorMsg] = useState<string>('');
  const [noticeMsg, setNoticeMsg] = useState<{
    text: string;
    tone: 'ok' | 'warn';
  } | null>(null);
  const [guides, setGuides] = useState<boolean>(true);
  const [localPreviewMode, setLocalPreviewMode] = useState<boolean>(false);

  // Core Project Fields (Step 01)
  const [activeProjectId, setActiveProjectId] = useState<string | null>(projectId);
  const [planned, setPlanned] = useState<boolean>(false);
  const [step1Tab, setStep1Tab] = useState<'goal' | 'markdown'>('goal');
  const [selectedPresetIdx, setSelectedPresetIdx] = useState<number>(
    projectId ? -1 : 0
  );
  const [goal, setGoal] = useState<string>(
    projectId ? '' : PLAN_GOAL_PRESETS[0].goal
  );
  const [name, setName] = useState<string>(
    projectId ? '' : PLAN_GOAL_PRESETS[0].name
  );
  const [customName, setCustomName] = useState<boolean>(Boolean(projectId));
  const [deliverable, setDeliverable] = useState<string>(
    projectId ? '' : PLAN_GOAL_PRESETS[0].goal
  );
  const [customProof, setCustomProof] = useState<boolean>(Boolean(projectId));
  const [purpose, setPurpose] = useState<string>('');
  const [scopeIn, setScopeIn] = useState<string>('');
  const [scopeOut, setScopeOut] = useState<string>('');
  const [deadline, setDeadline] = useState<string>(
    projectId ? '' : PLAN_GOAL_PRESETS[0].deadline
  );
  const [noDeadline, setNoDeadline] = useState<boolean>(false);
  const [deadlineLabel, setDeadlineLabel] = useState<string>('Deadline');
  const [projectType, setProjectType] = useState<ProjectTemplateType>(
    projectId ? 'pilot' : PLAN_GOAL_PRESETS[0].projectType
  );

  // Step 01 helpers: 3-question scaffold, criteria editor, stakeholders & Markdown
  const [scaffoldOpen, setScaffoldOpen] = useState<boolean>(false);
  const [scaffold, setScaffold] = useState<[string, string, string]>(['', '', '']);
  const [editingProof, setEditingProof] = useState<boolean>(false);
  const [stakeholderBoxOpen, setStakeholderBoxOpen] = useState<boolean>(false);
  const [reverseStakeholders, setReverseStakeholders] = useState<ReverseStakeholderInput[]>([]);
  const [revStName, setRevStName] = useState<string>('');
  const [revStRole, setRevStRole] = useState<MemberRoleType>('doer');
  const [revStSpec, setRevStSpec] = useState<string>('');
  const [markdownInput, setMarkdownInput] = useState<string>('');
  const [builtGoalSignature, setBuiltGoalSignature] = useState<string | null>(null);
  const [goalChangePrompt, setGoalChangePrompt] = useState<boolean>(false);
  const [generatingWbs, setGeneratingWbs] = useState<boolean>(false);
  const [wbsCoachingTips, setWbsCoachingTips] = useState<string[]>([]);

  // WBS Hierarchy Data (Step 02–04)
  const [phases, setPhases] = useState<PlanPhase[]>([]);
  const [milestones, setMilestones] = useState<PlanMilestone[]>([]);
  const [tasks, setTasks] = useState<TaskRecord[]>([]);
  const [subtasks, setSubtasks] = useState<SubtaskRecord[]>([]);
  const [wbsNodes, setWbsNodes] = useState<Record<string, WbsNode[]>>({});
  const [dependencies, setDependencies] = useState<Record<string, string[]>>({});
  const [taskAssignees, setTaskAssignees] = useState<Record<string, string[]>>({});
  const [memberRoles, setMemberRoles] = useState<Record<string, MemberRoleType>>({});
  const [memberNicknames, setMemberNicknames] = useState<Record<string, string>>({});
  const [taskStates, setTaskStates] = useState<Record<string, TaskLifecycleState>>({});
  const [actorMemberId, setActorMemberId] = useState<string | null>('local-pm');
  const [assignees, setAssignees] = useState<AssigneeOption[]>([
    { id: 'local-pm', display_name: '我（PM）', role: 'pm', specialty: '專案協調與驗收' },
  ]);

  // Unified Task Drawer state inside Planner (Step 02 / 03 / 04)
  const [drawerMode, setDrawerMode] = useState<'create' | 'edit' | null>(null);
  const [drawerTaskId, setDrawerTaskId] = useState<string | null>(null);
  const [drawerPart, setDrawerPart] = useState<DrawerPart>('');
  const [drawerCreateCtx, setDrawerCreateCtx] = useState<{
    title?: string;
    milestoneId?: string;
    startDate?: string;
    dueDate?: string;
    assigneeIds?: string[];
    subtaskTitles?: string[];
  }>();

  // Baseline snapshot refs so editing a published project buffers draft edits safely until submitted
  const initialTasksRef = useRef<Map<string, TaskRecord>>(new Map());
  const initialSubtasksRef = useRef<Set<string>>(new Set());

  // Step 02 UI selections & collapsible WBS state
  const [selPhaseId, setSelPhaseId] = useState<string>('');
  const [selMilestoneId, setSelMilestoneId] = useState<string>('');
  const [editingMsCriteriaId, setEditingMsCriteriaId] = useState<string | null>(null);
  // IMPORTANT: Beginner default = only collapsed to Main Tasks! Subtasks expand on click.
  const [expandedTaskIds, setExpandedTaskIds] = useState<Record<string, boolean>>({});
  const [collapsedWbsNodeIds, setCollapsedWbsNodeIds] = useState<Record<string, boolean>>({});
  const [splittingTaskId, setSplittingTaskId] = useState<string | null>(null);
  const [splitDraftA, setSplitDraftA] = useState<string>('');
  const [splitDraftB, setSplitDraftB] = useState<string>('');
  const [newTaskTitle, setNewTaskTitle] = useState<string>('');
  const [newSubInputs, setNewSubInputs] = useState<Record<string, string>>({});
  const [newChildInputs, setNewChildInputs] = useState<Record<string, string>>({});
  const [addingChildParentId, setAddingChildParentId] = useState<string | null>(null);
  const [showFullWbsOverview, setShowFullWbsOverview] = useState<boolean>(false);

  // Step 03 UI controls
  const [showAddMemberForm, setShowAddMemberForm] = useState<boolean>(false);
  const [newMemberName, setNewMemberName] = useState<string>('');
  const [newMemberSpecialty, setNewMemberSpecialty] = useState<string>('');
  const [newMemberRoleType, setNewMemberRoleType] = useState<MemberRoleType>('doer');
  const [pendingCascade, setPendingCascade] =
    useState<PendingCascadeContext | null>(null);

  // Step 04 UI diagnostic locate state
  const [highlightedTaskId, setHighlightedTaskId] = useState<string | null>(null);
  const [flaggedTaskIds, setFlaggedTaskIds] = useState<Set<string>>(new Set());

  // Entry 16: Diff preview before applying generated/imported WBS onto existing work
  const [pendingDraftDiff, setPendingDraftDiff] = useState<{
    draft: GeneratedWbsDraft;
    toAddTitles: string[];
    toKeepTitles: string[];
    toOverwriteSummary: string[];
  } | null>(null);

  const wbsSaveTimerRef = useRef<number | null>(null);
  const today = todayIso();

  // Suggest live name & deliverable checklist from goal sentence in Step 01
  const syncLiveSuggestionFromGoal = useCallback(
    (nextGoal: string, forceName = false, forceProof = false) => {
      const trimmed = nextGoal.trim();
      if (!trimmed) {
        if (!customName || forceName) setName('');
        if (!customProof || forceProof) setDeliverable('');
        return;
      }
      const previewDraft = generateReverseWbsDraft({
        deliverable: trimmed,
        deadline: noDeadline ? null : deadline || null,
        projectType,
        today,
      });
      if (!customName || forceName) {
        setName(previewDraft.projectName);
      }
      if (!customProof || forceProof) {
        const proofLines = previewDraft.milestones
          .map((m) => m.criteria || m.name)
          .filter(Boolean);
        setDeliverable(
          proofLines.length > 0 ? proofLines.join('\n') : previewDraft.deliverable
        );
      }
    },
    [customName, customProof, deadline, noDeadline, projectType, today]
  );

  // Initialize live suggestion on /plan/new preset load & check PM auth status cleanly
  useEffect(() => {
    if (!projectId) {
      if (goal && (!deliverable || deliverable === goal)) {
        syncLiveSuggestionFromGoal(goal, false, true);
      }
      void fetch('/api/auth/me', { cache: 'no-store' })
        .then(async (res) => {
          if (!res.ok) return;
          const data = (await res.json()) as { authenticated?: boolean };
          if (!data.authenticated) {
            setLocalPreviewMode(true);
          }
        })
        .catch(() => {
          setLocalPreviewMode(true);
        });
    }
    // Run once at mount for /plan/new preset preview
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const hydrateFromSnapshot = useCallback((snap: ProjectSnapshot) => {
    const p: ProjectRecord = snap.project;
    setActiveProjectId(p.id);
    setPlanned(p.planned);
    setName(p.name);
    setCustomName(true);
    setPurpose(p.purpose || '');
    setGoal(p.purpose || p.deliverable || p.name || '');
    setScopeIn(p.scope_in || '');
    setScopeOut(p.scope_out || '');
    setDeliverable(p.deliverable || '');
    setCustomProof(Boolean(p.deliverable));
    setDeadline(p.deadline || '');
    setNoDeadline(!p.deadline);
    setDeadlineLabel(p.deadline_label || 'Deadline');
    const pj = p.plan_json;
    setPhases(pj?.phases ?? []);
    setMilestones(pj?.milestones ?? []);
    setDependencies(pj?.dependencies ?? {});
    setTaskAssignees(pj?.taskAssignees ?? {});
    setMemberRoles(pj?.memberRoles ?? {});
    setMemberNicknames(pj?.memberNicknames ?? {});
    setTaskStates(pj?.taskStates ?? {});
    setWbsNodes(pj?.wbsNodes ?? {});
    setActorMemberId(
      snap.actor?.memberId ??
        (snap.assignees ?? []).find((a) => a.role === 'pm')?.id ??
        null
    );
    if (
      pj?.projectType === 'pilot' ||
      pj?.projectType === 'launch' ||
      pj?.projectType === 'event' ||
      pj?.projectType === 'ops' ||
      pj?.projectType === 'custom'
    ) {
      setProjectType(pj.projectType);
    }
    const loadedTasks = snap.tasks ?? [];
    const loadedSubs = snap.subtasks ?? [];
    initialTasksRef.current = new Map(loadedTasks.map((t) => [t.id, t]));
    initialSubtasksRef.current = new Set(loadedSubs.map((s) => s.id));
    setTasks(loadedTasks);
    setSubtasks(loadedSubs);
    setAssignees(snap.assignees ?? []);
    setBuiltGoalSignature((p.purpose || p.deliverable || p.name || '').trim());
    setMaxVisitedStep(4);
  }, []);

  const loadExistingProject = useCallback(
    async (pid: string) => {
      setLoading(true);
      setErrorMsg('');
      try {
        const res = await fetch(`/api/projects/${pid}`, { cache: 'no-store' });
        if (res.status === 401 || res.status === 403) {
          setErrorMsg('請先以專案 PM 帳號登入後再編輯專案規劃。');
          return;
        }
        if (!res.ok) {
          const err = (await res.json().catch(() => ({}))) as { error?: string };
          setErrorMsg(err.error || '無法載入專案資料');
          return;
        }
        const data = (await res.json()) as ProjectSnapshot;
        if (data.actor.role !== 'pm') {
          setErrorMsg('僅專案 PM 可編輯專案規劃。');
          return;
        }
        hydrateFromSnapshot(data);
      } finally {
        setLoading(false);
      }
    },
    [hydrateFromSnapshot]
  );

  useEffect(() => {
    if (projectId) {
      void loadExistingProject(projectId);
    }
  }, [projectId, loadExistingProject]);

  // Derived WBS references
  const phaseIdSet = useMemo(() => new Set(phases.map((p) => p.id)), [phases]);
  const directMilestones = useMemo(
    () => milestones.filter((m) => !m.ph || !phaseIdSet.has(m.ph)),
    [milestones, phaseIdSet]
  );
  const validMilestones = useMemo(
    () => getValidMilestones(milestones),
    [milestones]
  );
  const milestoneIdSet = useMemo(
    () => new Set(milestones.map((m) => m.id)),
    [milestones]
  );
  const ungroupedTasks = useMemo(
    () => tasks.filter((t) => !t.milestone_id || !milestoneIdSet.has(t.milestone_id)),
    [tasks, milestoneIdSet]
  );

  // Keep Step 02 selections valid cleanly
  useEffect(() => {
    const hasActivePh =
      phases.some((p) => p.id === selPhaseId) ||
      (selPhaseId === DIRECT_PH_ID && (directMilestones.length > 0 || phases.length === 0));
    if (!hasActivePh) {
      if (phases.length > 0) {
        setSelPhaseId(phases[0].id);
      } else {
        setSelPhaseId(DIRECT_PH_ID);
      }
    }
  }, [phases, directMilestones.length, selPhaseId]);

  const currentPhaseMilestones = useMemo(() => {
    if (selPhaseId === DIRECT_PH_ID || phases.length === 0) {
      return directMilestones;
    }
    return milestones.filter((m) => m.ph === selPhaseId);
  }, [selPhaseId, phases.length, directMilestones, milestones]);

  useEffect(() => {
    const valid =
      currentPhaseMilestones.some((m) => m.id === selMilestoneId) ||
      (selMilestoneId === UNGROUPED_MS_ID && ungroupedTasks.length > 0);
    if (!valid) {
      if (currentPhaseMilestones.length > 0) {
        setSelMilestoneId(currentPhaseMilestones[0].id);
      } else if (ungroupedTasks.length > 0) {
        setSelMilestoneId(UNGROUPED_MS_ID);
      } else {
        setSelMilestoneId('');
      }
    }
  }, [currentPhaseMilestones, selMilestoneId, ungroupedTasks.length]);

  const markSaved = (prefix = '已儲存') => {
    const d = new Date();
    setSavedLabel(
      `${prefix} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
    );
  };

  // Persist Project Metadata + plan_json (supports graceful local preview fallback if not signed in)
  async function saveProjectMeta(overrides?: {
    name?: string;
    purpose?: string;
    scopeIn?: string;
    scopeOut?: string;
    deliverable?: string;
    phases?: PlanPhase[];
    milestones?: PlanMilestone[];
    dependencies?: Record<string, string[]>;
    taskAssignees?: Record<string, string[]>;
    memberRoles?: Record<string, MemberRoleType>;
    memberNicknames?: Record<string, string>;
    taskStates?: Record<string, TaskLifecycleState>;
    wbsNodes?: Record<string, WbsNode[]>;
    projectType?: ProjectTemplateType;
    planned?: boolean;
    noDeadline?: boolean;
    deadline?: string;
    labelPrefix?: string;
    forcePersist?: boolean;
  }): Promise<{ id: string | null; isLocalOnly: boolean }> {
    const trimmedName = (overrides?.name ?? name).trim() || goal.trim().slice(0, 28);
    if (!trimmedName) {
      setErrorMsg('請先填寫專案名稱或目標。');
      return { id: null, isLocalOnly: true };
    }

    if (localPreviewMode) {
      markSaved('本地試排');
      return { id: activeProjectId || 'local-preview', isLocalOnly: true };
    }

    // Do NOT overwrite an already-published project just from auto-save / switching to Step 4 Preview
    if (planned && !overrides?.forcePersist) {
      markSaved(overrides?.labelPrefix || '草稿暫存（未覆蓋已發布計畫）');
      return { id: activeProjectId, isLocalOnly: false };
    }

    const effNoDl = overrides?.noDeadline ?? noDeadline;
    const effDl = effNoDl ? null : (overrides?.deadline ?? deadline).trim() || null;
    const planJsonPayload = {
      phases: overrides?.phases ?? phases,
      milestones: overrides?.milestones ?? milestones,
      dependencies: overrides?.dependencies ?? dependencies,
      taskAssignees: overrides?.taskAssignees ?? taskAssignees,
      memberRoles: overrides?.memberRoles ?? memberRoles,
      memberNicknames: overrides?.memberNicknames ?? memberNicknames,
      taskStates: overrides?.taskStates ?? taskStates,
      wbsNodes: overrides?.wbsNodes ?? wbsNodes,
      projectType: overrides?.projectType ?? projectType,
    };

    setSaving(true);
    setErrorMsg('');

    try {
      if (!activeProjectId) {
        const res = await fetch('/api/projects', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: trimmedName,
            purpose: overrides?.purpose ?? (goal.trim() || purpose),
            scopeIn: overrides?.scopeIn ?? scopeIn,
            scopeOut: overrides?.scopeOut ?? scopeOut,
            deliverable: overrides?.deliverable ?? deliverable,
            deadline: effDl,
            deadlineLabel: deadlineLabel.trim() || 'Deadline',
            planned: overrides?.planned ?? planned,
            planJson: planJsonPayload,
          }),
        });

        if (res.status === 401 || res.status === 403 || res.status >= 500) {
          // Seamless fallback so interactive preview/demo never hits a brick wall
          setLocalPreviewMode(true);
          markSaved('試排預覽中');
          return { id: 'local-preview', isLocalOnly: true };
        }

        const data = (await res.json().catch(() => ({}))) as {
          project?: ProjectRecord;
          error?: string;
        };
        if (!res.ok || !data.project) {
          setErrorMsg(data.error || '建立專案失敗');
          return { id: null, isLocalOnly: true };
        }
        setActiveProjectId(data.project.id);
        markSaved(overrides?.labelPrefix ?? '已儲存草稿');
        return { id: data.project.id, isLocalOnly: false };
      }

      const res = await fetch(`/api/projects/${activeProjectId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: trimmedName,
          purpose: overrides?.purpose ?? (goal.trim() || purpose),
          scopeIn: overrides?.scopeIn ?? scopeIn,
          scopeOut: overrides?.scopeOut ?? scopeOut,
          deliverable: overrides?.deliverable ?? deliverable,
          deadline: effDl,
          deadlineLabel: deadlineLabel.trim() || 'Deadline',
          planned: overrides?.planned ?? planned,
          planJson: planJsonPayload,
        }),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        setErrorMsg(err.error || '儲存專案規劃失敗');
        return { id: activeProjectId, isLocalOnly: false };
      }
      markSaved(overrides?.labelPrefix ?? '已儲存');
      return { id: activeProjectId, isLocalOnly: false };
    } catch {
      setLocalPreviewMode(true);
      markSaved('離線試排');
      return { id: 'local-preview', isLocalOnly: true };
    } finally {
      setSaving(false);
    }
  }

  const scheduleMetaSave = useCallback(
    (nextWbsNodes?: Record<string, WbsNode[]>, nextPhases?: PlanPhase[], nextMiles?: PlanMilestone[]) => {
      if (wbsSaveTimerRef.current) {
        window.clearTimeout(wbsSaveTimerRef.current);
      }
      wbsSaveTimerRef.current = window.setTimeout(() => {
        if (!localPreviewMode && !planned && activeProjectId) {
          void saveProjectMeta({
            ...(nextWbsNodes ? { wbsNodes: nextWbsNodes } : {}),
            ...(nextPhases ? { phases: nextPhases } : {}),
            ...(nextMiles ? { milestones: nextMiles } : {}),
            labelPrefix: '已自動儲存',
          });
        } else if (planned) {
          markSaved('草稿暫存');
        }
      }, 450);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [activeProjectId, localPreviewMode, planned]
  );

  // Convert GeneratedWbsDraft into real Phases, Milestones, Tasks, Subtasks & recursive WbsNodes
  async function applyDraftToWorkspace(draft: GeneratedWbsDraft) {
    const resolvedName = (name.trim() || draft.projectName.trim() || '新專案').slice(0, 120);
    const resolvedDeliverable = deliverable.trim() || draft.deliverable;
    const resolvedPurpose = goal.trim() || draft.purpose;

    setName(resolvedName);
    setPurpose(resolvedPurpose);
    setDeliverable(resolvedDeliverable);
    setScopeIn(scopeIn.trim() || draft.scopeIn);
    setScopeOut(scopeOut.trim() || draft.scopeOut);
    setProjectType(draft.projectType);
    setWbsCoachingTips([
      ...(draft.missingQuestions ?? []),
      ...(draft.dateWarnings ?? []),
    ]);

    const phaseKeyToId = new Map<string, string>();
    const newPhases: PlanPhase[] = draft.phases.map((p) => {
      const id = makeLocalId('ph');
      phaseKeyToId.set(p.key, id);
      return { id, name: p.name, goal: p.goal || '', s: '', e: '' };
    });

    const msKeyToId = new Map<string, string>();
    const newMilestones: PlanMilestone[] = draft.milestones.map((m) => {
      const id = makeLocalId('ms');
      msKeyToId.set(m.key, id);
      return {
        id,
        ph: phaseKeyToId.get(m.phaseKey) || newPhases[0]?.id || '',
        name: m.name,
        date: m.date || '',
        st: 'plan',
        expect: '',
        cr: m.criteria || '',
        records: [],
      };
    });

    const saveRes = await saveProjectMeta({
      name: resolvedName,
      purpose: resolvedPurpose,
      deliverable: resolvedDeliverable,
      scopeIn: scopeIn.trim() || draft.scopeIn,
      scopeOut: scopeOut.trim() || draft.scopeOut,
      phases: newPhases,
      milestones: newMilestones,
      projectType: draft.projectType,
      labelPrefix: '已建立 WBS 草案',
    });

    const currentAssignees = [...assignees];
    const nextMemberRoles: Record<string, MemberRoleType> = { ...memberRoles };
    const nameToId = new Map<string, string>();
    for (const a of currentAssignees) {
      nameToId.set(a.display_name, a.id);
    }

    // Create stakeholders as members (server or local preview)
    for (const st of reverseStakeholders) {
      if (nameToId.has(st.name)) {
        nextMemberRoles[nameToId.get(st.name)!] = st.roleType;
        continue;
      }
      if (!saveRes.isLocalOnly && saveRes.id) {
        const mRes = await fetch(`/api/projects/${saveRes.id}/members`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            displayName: st.name,
            specialty: st.specialty || '',
          }),
        });
        const mData = (await mRes.json().catch(() => ({}))) as {
          member?: AssigneeOption;
        };
        if (mRes.ok && mData.member) {
          currentAssignees.push(mData.member);
          nameToId.set(mData.member.display_name, mData.member.id);
          nextMemberRoles[mData.member.id] = st.roleType;
          continue;
        }
      }
      const localMem: AssigneeOption = {
        id: makeLocalId('mem'),
        display_name: st.name,
        role: 'member',
        specialty: st.specialty || '',
      };
      currentAssignees.push(localMem);
      nameToId.set(localMem.display_name, localMem.id);
      nextMemberRoles[localMem.id] = st.roleType;
    }

    // Build real tasks & subtasks + initial WbsNodes tree
    const nextTasks: TaskRecord[] = [];
    const nextSubtasks: SubtaskRecord[] = [];
    const nextWbsNodes: Record<string, WbsNode[]> = {};
    const taskKeyToId = new Map<string, string>();
    const nextTaskAssignees: Record<string, string[]> = {};
    const nextTaskStates: Record<string, TaskLifecycleState> = {};
    const nowIso = new Date().toISOString();

    for (const tk of draft.tasks) {
      const msId = msKeyToId.get(tk.milestoneKey) ?? null;
      const matchedIds = tk.assigneeNames
        .map((nm) => nameToId.get(nm))
        .filter((id): id is string => Boolean(id));
      const primaryAssignee = matchedIds[0] ?? null;

      let createdTask: TaskRecord | null = null;
      const createdSubsForTask: SubtaskRecord[] = [];

      if (!saveRes.isLocalOnly && saveRes.id) {
        const tRes = await fetch(`/api/projects/${saveRes.id}/tasks`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: tk.title,
            milestoneId: msId,
            assigneeMemberId: primaryAssignee,
            startDate: tk.startDate || null,
            dueDate: tk.dueDate || null,
            initialSubtaskTitle: tk.subtasks[0] || '',
          }),
        });
        const tData = (await tRes.json().catch(() => ({}))) as {
          task?: TaskRecord;
          subtask?: SubtaskRecord;
        };
        if (tRes.ok && tData.task) {
          createdTask = tData.task;
          if (tData.subtask) {
            createdSubsForTask.push(tData.subtask);
          }
          for (const subTitle of tk.subtasks.slice(1)) {
            const sRes = await fetch(
              `/api/projects/${saveRes.id}/tasks/${createdTask.id}/subtasks`,
              {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  title: subTitle,
                  clientRequestId: makeUuid(),
                }),
              }
            );
            const sData = (await sRes.json().catch(() => ({}))) as {
              subtask?: SubtaskRecord;
            };
            if (sRes.ok && sData.subtask) {
              createdSubsForTask.push(sData.subtask);
            }
          }
        }
      }

      if (!createdTask) {
        const tid = makeUuid();
        createdTask = {
          id: tid,
          project_id: saveRes.id || 'local-preview',
          milestone_id: msId,
          title: tk.title,
          title_version: 1,
          start_date: tk.startDate || null,
          start_date_version: 1,
          due_date: tk.dueDate || null,
          due_date_version: 1,
          assignee_member_id: primaryAssignee,
          assignee_version: 1,
          progress_status: 'todo',
          progress_status_version: 1,
          progress_note: '',
          progress_note_version: 1,
          blocker: '',
          blocker_version: 1,
          created_at: nowIso,
          updated_at: nowIso,
        };
        for (const subTitle of tk.subtasks) {
          createdSubsForTask.push({
            id: makeUuid(),
            task_id: tid,
            project_id: saveRes.id || 'local-preview',
            title: subTitle,
            completed: false,
            completed_version: 1,
            updated_at: nowIso,
          });
        }
      }

      nextTasks.push(createdTask);
      nextSubtasks.push(...createdSubsForTask);
      taskKeyToId.set(tk.key, createdTask.id);
      if (matchedIds.length > 0) {
        nextTaskAssignees[createdTask.id] = matchedIds;
      }
      if (tk.format || tk.criteria) {
        nextTaskStates[createdTask.id] = {
          ...(tk.format ? { format: tk.format } : {}),
          ...(tk.criteria ? { criteria: tk.criteria } : {}),
        };
      }
      if (createdSubsForTask.length > 0) {
        nextWbsNodes[createdTask.id] = createdSubsForTask.map((s) => ({
          id: `sub-${s.id}`,
          subtaskId: s.id,
          title: s.title,
          done: s.completed,
        }));
      }
    }

    const nextDeps: Record<string, string[]> = {};
    for (const tk of draft.tasks) {
      const realId = taskKeyToId.get(tk.key);
      if (!realId) continue;
      const preds = tk.predecessorKeys
        .map((pk) => taskKeyToId.get(pk))
        .filter((id): id is string => Boolean(id) && id !== realId);
      if (preds.length > 0) {
        nextDeps[realId] = preds;
      }
    }

    setPhases(newPhases);
    setMilestones(newMilestones);
    setAssignees(currentAssignees);
    setTasks(nextTasks);
    setSubtasks(nextSubtasks);
    setWbsNodes(nextWbsNodes);
    setTaskAssignees(nextTaskAssignees);
    setTaskStates(nextTaskStates);
    setDependencies(nextDeps);
    setMemberRoles(nextMemberRoles);
    setExpandedTaskIds({}); // Beginner default: collapsed to Main Tasks only
    setSelPhaseId(newPhases[0]?.id || DIRECT_PH_ID);
    setSelMilestoneId(newMilestones[0]?.id || '');
    setBuiltGoalSignature(goal.trim());
    setGoalChangePrompt(false);
    setPendingDraftDiff(null);

    if (!saveRes.isLocalOnly && saveRes.id) {
      await saveProjectMeta({
        name: resolvedName,
        purpose: resolvedPurpose,
        deliverable: resolvedDeliverable,
        phases: newPhases,
        milestones: newMilestones,
        dependencies: nextDeps,
        taskAssignees: nextTaskAssignees,
        taskStates: nextTaskStates,
        memberRoles: nextMemberRoles,
        wbsNodes: nextWbsNodes,
        projectType: draft.projectType,
        labelPrefix: '已建立 WBS 草案',
      });
      if (!projectId) {
        router.replace(`/project/${saveRes.id}/plan?step=2`);
      }
    }
  }

  function buildDraftDiffSummary(draft: GeneratedWbsDraft) {
    const norm = (s: string) => s.trim().toLowerCase();
    const existingSet = new Set(tasks.map((t) => norm(t.title)));
    const toAddTitles = draft.tasks
      .filter((tk) => !existingSet.has(norm(tk.title)))
      .map((tk) => tk.title);
    const toKeepTitles = tasks.map((t) => t.title);
    const toOverwriteSummary: string[] = [];
    if (draft.projectName && draft.projectName !== name.trim() && name.trim()) {
      toOverwriteSummary.push(`專案名稱（保留現有「${name.trim()}」）`);
    }
    return { draft, toAddTitles, toKeepTitles, toOverwriteSummary };
  }

  async function applyDraftDiffChoice(choice: 'merge' | 'replace' | 'cancel') {
    if (!pendingDraftDiff) return;
    if (choice === 'cancel') {
      setPendingDraftDiff(null);
      return;
    }
    const { draft } = pendingDraftDiff;
    if (choice === 'replace') {
      await applyDraftToWorkspace(draft);
      setPendingDraftDiff(null);
      setStep(2);
      setMaxVisitedStep((m) => Math.max(m, 2));
      window.scrollTo({ top: 0 });
      return;
    }

    // Merge mode: NEVER overwrite existing manual titles, assignees, or progress!
    const norm = (s: string) => s.trim().toLowerCase();
    const existingSet = new Set(tasks.map((t) => norm(t.title)));
    const missingDraftTasks = draft.tasks.filter((tk) => !existingSet.has(norm(tk.title)));

    if (missingDraftTasks.length === 0) {
      setPendingDraftDiff(null);
      setNoticeMsg({
        text: '所有草案項目皆已存在，已完整保留你的現有標題、分工與進度。',
        tone: 'ok',
      });
      setStep(2);
      setMaxVisitedStep((m) => Math.max(m, 2));
      return;
    }

    const fallbackMsId = validMilestones[0]?.id || milestones[0]?.id || null;
    const addedTasks: TaskRecord[] = [];
    const nextTaskStates = { ...taskStates };
    const nextTaskAssignees = { ...taskAssignees };
    const nowIso = new Date().toISOString();

    for (const tk of missingDraftTasks) {
      const tid = makeUuid();
      const matchedIds = tk.assigneeNames
        .map((nm) => assignees.find((a) => a.display_name === nm)?.id)
        .filter((id): id is string => Boolean(id));
      addedTasks.push({
        id: tid,
        project_id: activeProjectId || 'local-preview',
        milestone_id: fallbackMsId,
        title: tk.title,
        title_version: 1,
        start_date: tk.startDate || null,
        start_date_version: 1,
        due_date: tk.dueDate || null,
        due_date_version: 1,
        assignee_member_id: matchedIds[0] ?? null,
        assignee_version: 1,
        progress_status: 'todo',
        progress_status_version: 1,
        progress_note: '',
        progress_note_version: 1,
        blocker: '',
        blocker_version: 1,
        created_at: nowIso,
        updated_at: nowIso,
      });
      if (matchedIds.length > 0) nextTaskAssignees[tid] = matchedIds;
      if (tk.format || tk.criteria) {
        nextTaskStates[tid] = {
          ...(tk.format ? { format: tk.format } : {}),
          ...(tk.criteria ? { criteria: tk.criteria } : {}),
        };
      }
    }

    setTasks((prev) => [...prev, ...addedTasks]);
    setTaskStates(nextTaskStates);
    setTaskAssignees(nextTaskAssignees);
    setPendingDraftDiff(null);
    setBuiltGoalSignature(goal.trim());
    setNoticeMsg({
      text: `已新增 ${addedTasks.length} 項缺漏任務，完整保留 ${tasks.length} 項既有任務與手動分工。`,
      tone: 'ok',
    });
    setStep(2);
    setMaxVisitedStep((m) => Math.max(m, 2));
    window.scrollTo({ top: 0 });
  }

  // Step 01 -> Step 02 action
  async function handleStep1Next(how?: 'keep' | 'rebuild') {
    setErrorMsg('');
    if (step1Tab === 'markdown') {
      if (!markdownInput.trim()) {
        setErrorMsg('請先貼上會議紀錄或上傳 .md 筆記內容。');
        return;
      }
      setGeneratingWbs(true);
      let apiFailed = false;
      try {
        let draft: GeneratedWbsDraft | null = null;
        if (!localPreviewMode) {
          try {
            const res = await fetch('/api/plan/generate-wbs', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                projectName: name.trim(),
                deliverable: deliverable.trim(),
                deadline: noDeadline ? null : deadline.trim() || null,
                projectType,
                stakeholders: reverseStakeholders,
                markdownContent: markdownInput,
              }),
            });
            if (res.ok) {
              const json = (await res.json()) as { draft?: GeneratedWbsDraft };
              if (json.draft) draft = json.draft;
            } else {
              apiFailed = true;
            }
          } catch {
            apiFailed = true;
          }
        }
        if (!draft) {
          draft = generateReverseWbsDraft({
            projectName: name.trim(),
            deliverable: deliverable.trim(),
            deadline: noDeadline ? null : deadline.trim() || null,
            projectType,
            stakeholders: reverseStakeholders,
            markdownContent: markdownInput,
            today,
          });
        }
        if (tasks.length > 0 && !how) {
          setPendingDraftDiff(buildDraftDiffSummary(draft));
          return;
        }
        await applyDraftToWorkspace(draft);
        if (apiFailed) {
          setNoticeMsg({
            text: '雲端拆解暫時無法連線，已透過本地筆記解析保留你的內容，可隨時手動修改。',
            tone: 'ok',
          });
        }
        setStep(2);
        setMaxVisitedStep((m) => Math.max(m, 2));
        window.scrollTo({ top: 0 });
      } finally {
        setGeneratingWbs(false);
      }
      return;
    }

    if (!goal.trim() && !name.trim()) {
      setErrorMsg('先寫下一句你想完成的事，或點擊一個範例試試。');
      return;
    }

    const sig = goal.trim();
    if (
      !how &&
      builtGoalSignature !== null &&
      sig !== builtGoalSignature &&
      (phases.length > 0 || tasks.length > 0)
    ) {
      setGoalChangePrompt(true);
      return;
    }

    if (how === 'keep') {
      setGoalChangePrompt(false);
      setBuiltGoalSignature(sig);
      await saveProjectMeta({ labelPrefix: '保留原清單與分工' });
      setNoticeMsg({ text: '已保留原本的階段、任務與負責人設定。', tone: 'ok' });
      setStep(2);
      setMaxVisitedStep((m) => Math.max(m, 2));
      return;
    }

    if (builtGoalSignature === null || how === 'rebuild' || (phases.length === 0 && tasks.length === 0)) {
      setGeneratingWbs(true);
      let apiFailed = false;
      try {
        let draft: GeneratedWbsDraft | null = null;
        if (!localPreviewMode) {
          try {
            const res = await fetch('/api/plan/generate-wbs', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                projectName: name.trim(),
                deliverable: goal.trim() || deliverable.trim(),
                deadline: noDeadline ? null : deadline.trim() || null,
                projectType,
                stakeholders: reverseStakeholders,
              }),
            });
            if (res.ok) {
              const json = (await res.json()) as { draft?: GeneratedWbsDraft };
              if (json.draft) draft = json.draft;
            } else {
              apiFailed = true;
            }
          } catch {
            apiFailed = true;
          }
        }
        if (!draft) {
          draft = generateReverseWbsDraft({
            projectName: name.trim(),
            deliverable: goal.trim() || deliverable.trim(),
            deadline: noDeadline ? null : deadline.trim() || null,
            projectType,
            stakeholders: reverseStakeholders,
            today,
          });
        }
        if (how === 'rebuild' && tasks.length > 0) {
          setGoalChangePrompt(false);
          setPendingDraftDiff(buildDraftDiffSummary(draft));
          return;
        }
        await applyDraftToWorkspace(draft);
        if (apiFailed) {
          setNoticeMsg({
            text: '雲端 AI 拆解暫時無法連線，已帶入本地建議草案並保留你填入的目標。',
            tone: 'ok',
          });
        }
        setStep(2);
        setMaxVisitedStep((m) => Math.max(m, 2));
        window.scrollTo({ top: 0 });
      } catch {
        setErrorMsg('目前無法自動產生草案，已完整保留你輸入的內容。你可直接點右上角進入「02 工作拆解」手動新增。');
        setMaxVisitedStep((m) => Math.max(m, 2));
      } finally {
        setGeneratingWbs(false);
      }
      return;
    }

    await saveProjectMeta({ labelPrefix: '已更新目標' });
    setStep(2);
    setMaxVisitedStep((m) => Math.max(m, 2));
  }

  // Step navigation
  async function goToStep(target: number) {
    setErrorMsg('');
    setNoticeMsg(null);
    if (target > 1 && step === 1 && phases.length === 0 && tasks.length === 0) {
      await handleStep1Next();
      return;
    }
    if (step !== target) {
      await saveProjectMeta({ labelPrefix: '已儲存草稿' });
    }
    const clamped = Math.min(4, Math.max(1, target));
    setStep(clamped);
    setMaxVisitedStep((m) => Math.max(m, clamped));
    if (activeProjectId && !localPreviewMode && projectId) {
      window.history.replaceState(null, '', `/project/${activeProjectId}/plan?step=${clamped}`);
    }
    window.scrollTo({ top: 0 });
  }

  // Step 02: Phase CRUD
  function handleAddPhase() {
    const num = String(phases.length + 1).padStart(2, '0');
    const newPh: PlanPhase = {
      id: makeLocalId('ph'),
      name: `階段 ${num}：新增階段`,
      goal: '',
      s: '',
      e: '',
    };
    const next = [...phases, newPh];
    setPhases(next);
    setSelPhaseId(newPh.id);
    setSelMilestoneId('');
    scheduleMetaSave(undefined, next);
  }

  function handleUpdatePhase(phId: string, field: 'name' | 'goal', value: string) {
    const next = phases.map((p) => (p.id === phId ? { ...p, [field]: value } : p));
    setPhases(next);
    scheduleMetaSave(undefined, next);
  }

  function handleMovePhase(phId: string, dir: -1 | 1) {
    const idx = phases.findIndex((p) => p.id === phId);
    const nextIdx = idx + dir;
    if (idx < 0 || nextIdx < 0 || nextIdx >= phases.length) return;
    const copy = phases.slice();
    [copy[idx], copy[nextIdx]] = [copy[nextIdx], copy[idx]];
    setPhases(copy);
    scheduleMetaSave(undefined, copy);
  }

  function handleRemovePhase(phId: string) {
    const nextPhases = phases.filter((p) => p.id !== phId);
    const nextMiles = milestones.map((m) => (m.ph === phId ? { ...m, ph: '' } : m));
    setPhases(nextPhases);
    setMilestones(nextMiles);
    scheduleMetaSave(undefined, nextPhases, nextMiles);
    setNoticeMsg({ text: '已移除階段，所屬里程碑保留於未歸類項目。', tone: 'ok' });
  }

  // Step 02: Milestone CRUD inside active phase
  function handleAddMilestone(phId: string) {
    const newMs: PlanMilestone = {
      id: makeLocalId('ms'),
      ph: phId === DIRECT_PH_ID ? '' : phId,
      name: '新里程碑：確認階段交付成果',
      date: '',
      st: 'plan',
      expect: '',
      cr: '',
      records: [],
    };
    const next = [...milestones, newMs];
    setMilestones(next);
    setSelMilestoneId(newMs.id);
    setEditingMsCriteriaId(newMs.id);
    scheduleMetaSave(undefined, undefined, next);
  }

  function handleUpdateMilestone(msId: string, field: keyof PlanMilestone, value: string) {
    const next = milestones.map((m) => (m.id === msId ? { ...m, [field]: value } : m));
    setMilestones(next);
    scheduleMetaSave(undefined, undefined, next);
  }

  function handleMoveMilestone(msId: string, dir: -1 | 1) {
    const sameGroup = currentPhaseMilestones;
    const gIdx = sameGroup.findIndex((m) => m.id === msId);
    const target = sameGroup[gIdx + dir];
    if (!target) return;
    const i1 = milestones.findIndex((m) => m.id === msId);
    const i2 = milestones.findIndex((m) => m.id === target.id);
    const copy = milestones.slice();
    [copy[i1], copy[i2]] = [copy[i2], copy[i1]];
    setMilestones(copy);
    scheduleMetaSave(undefined, undefined, copy);
  }

  function handleRemoveMilestone(msId: string) {
    const nextMiles = milestones.filter((m) => m.id !== msId);
    setMilestones(nextMiles);
    scheduleMetaSave(undefined, undefined, nextMiles);
    setNoticeMsg({ text: '已移除里程碑，既有任務將保留在未歸類清單中。', tone: 'ok' });
  }

  // Step 02: Main Task CRUD
  async function handleAddMainTask(explicitTitle?: string, milestoneIdOverride?: string) {
    const clean = (explicitTitle ?? newTaskTitle).trim();
    if (!clean) return;
    const targetMsId =
      milestoneIdOverride ??
      (selMilestoneId && selMilestoneId !== UNGROUPED_MS_ID ? selMilestoneId : null);

    let created: TaskRecord | null = null;
    if (!localPreviewMode && !planned && activeProjectId) {
      const res = await fetch(`/api/projects/${activeProjectId}/tasks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: clean, milestoneId: targetMsId }),
      });
      const data = (await res.json().catch(() => ({}))) as { task?: TaskRecord };
      if (res.ok && data.task) {
        created = data.task;
      }
    }

    if (!created) {
      const nowIso = new Date().toISOString();
      created = {
        id: makeUuid(),
        project_id: activeProjectId || 'local-preview',
        milestone_id: targetMsId,
        title: clean,
        title_version: 1,
        start_date: null,
        start_date_version: 1,
        due_date: null,
        due_date_version: 1,
        assignee_member_id: null,
        assignee_version: 1,
        progress_status: 'todo',
        progress_status_version: 1,
        progress_note: '',
        progress_note_version: 1,
        blocker: '',
        blocker_version: 1,
        created_at: nowIso,
        updated_at: nowIso,
      };
    }

    setTasks((prev) => [...prev, created!]);
    if (!explicitTitle) setNewTaskTitle('');
    if (planned) markSaved('草稿暫存');
    return created;
  }

  async function patchTaskRaw(
    task: TaskRecord,
    field: 'title' | 'start_date' | 'due_date' | 'assignee_member_id' | 'milestone_id' | 'progress_status',
    value: string
  ): Promise<TaskRecord | null> {
    if (localPreviewMode || planned || !activeProjectId) {
      const nextVal = value === '' ? null : value;
      let updatedLocal: TaskRecord | null = null;
      setTasks((prev) =>
        prev.map((t) => {
          if (t.id !== task.id) return t;
          updatedLocal = {
            ...t,
            [field]: field === 'progress_status' ? (nextVal || 'todo') : nextVal,
            updated_at: new Date().toISOString(),
          } as TaskRecord;
          return updatedLocal;
        })
      );
      if (planned) markSaved('草稿暫存');
      return updatedLocal;
    }

    const expectedVersion =
      field === 'title'
        ? task.title_version
        : field === 'start_date'
          ? task.start_date_version
          : field === 'due_date'
            ? task.due_date_version
            : field === 'assignee_member_id'
              ? task.assignee_version
              : field === 'progress_status'
                ? task.progress_status_version
                : 1;

    const res = await fetch(`/api/projects/${activeProjectId}/tasks/${task.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        field,
        expectedVersion,
        value: value === '' ? null : value,
      }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      task?: TaskRecord;
      current_task?: TaskRecord;
      error?: string;
    };
    if (res.status === 409 && data.current_task) {
      setTasks((prev) => prev.map((t) => (t.id === task.id ? data.current_task! : t)));
      setErrorMsg('該欄位剛被協作者更新，已同步最新版本。');
      return null;
    }
    if (!res.ok || !data.task) {
      setErrorMsg(data.error || '更新任務失敗');
      return null;
    }
    setTasks((prev) => prev.map((t) => (t.id === task.id ? data.task! : t)));
    return data.task;
  }

  async function handlePatchTask(
    task: TaskRecord,
    field: 'title' | 'start_date' | 'due_date' | 'assignee_member_id' | 'milestone_id',
    value: string
  ) {
    if (field === 'due_date' || field === 'start_date') {
      const nextStart = field === 'start_date' ? value || null : task.start_date;
      const nextDue = field === 'due_date' ? value || null : task.due_date;
      const effDl = noDeadline ? null : deadline.trim() || null;
      const impact = computeCascadeImpact({
        changedTaskId: task.id,
        newStartDate: nextStart,
        newDueDate: nextDue,
        tasks,
        dependencies,
        milestones: validMilestones,
        projectDeadline: effDl,
        projectDeadlineLabel: deadlineLabel || 'Deadline',
        assigneeMap,
        taskAssignees,
      });
      if (impact && impact.impactedTasks.length > 0) {
        setPendingCascade({ task, field, value, impact });
        return;
      }
    }
    const updated = await patchTaskRaw(task, field, value);
    if (updated) markSaved(planned ? '草稿暫存' : '已儲存');
  }

  async function handlePatchTaskDates(
    task: TaskRecord,
    nextStart: string | null,
    nextDue: string | null
  ) {
    const startChanged = (nextStart || null) !== (task.start_date || null);
    const dueChanged = (nextDue || null) !== (task.due_date || null);
    if (!startChanged && !dueChanged) return;

    if (dueChanged) {
      const effDl = noDeadline ? null : deadline.trim() || null;
      const impact = computeCascadeImpact({
        changedTaskId: task.id,
        newStartDate: nextStart,
        newDueDate: nextDue,
        tasks,
        dependencies,
        milestones: validMilestones,
        projectDeadline: effDl,
        projectDeadlineLabel: deadlineLabel || '總期限',
        assigneeMap,
        taskAssignees,
      });
      if (impact && impact.impactedTasks.length > 0) {
        if (startChanged) {
          const afterStart = await patchTaskRaw(task, 'start_date', nextStart || '');
          if (afterStart) {
            setPendingCascade({
              task: afterStart,
              field: 'due_date',
              value: nextDue || '',
              impact,
            });
            return;
          }
        }
        setPendingCascade({
          task,
          field: 'due_date',
          value: nextDue || '',
          impact,
        });
        return;
      }
    }

    let cur: TaskRecord | null = task;
    if (startChanged) {
      cur = await patchTaskRaw(cur, 'start_date', nextStart || '');
    }
    if (cur && dueChanged) {
      cur = await patchTaskRaw(cur, 'due_date', nextDue || '');
    }
    if (cur) markSaved(planned ? '草稿暫存' : '已儲存');
  }

  async function handleConfirmCascade(selectedItems: ImpactedTaskItem[]) {
    if (!pendingCascade) return;
    const { task, field, value } = pendingCascade;
    setSaving(true);
    try {
      await patchTaskRaw(task, field, value);
      for (const item of selectedItems) {
        const cur = tasks.find((t) => t.id === item.taskId);
        if (!cur) continue;
        const afterStart = await patchTaskRaw(cur, 'start_date', item.newStartDate);
        await patchTaskRaw(afterStart ?? cur, 'due_date', item.newDueDate);
      }
      setPendingCascade(null);
      markSaved(selectedItems.length > 0 ? `已同步順延 ${selectedItems.length} 項任務` : '已儲存');
    } finally {
      setSaving(false);
    }
  }

  async function handleArchiveTask(taskId: string) {
    if (!localPreviewMode && !planned && activeProjectId) {
      await fetch(`/api/projects/${activeProjectId}/tasks/${taskId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ archive: true }),
      });
    }
    const nextTasks = tasks.filter((t) => t.id !== taskId);
    setTasks(nextTasks);
    setSubtasks((prev) => prev.filter((s) => s.task_id !== taskId));
    const nextWbs = { ...wbsNodes };
    delete nextWbs[taskId];
    setWbsNodes(nextWbs);
    const nextDeps = pruneDependencies(dependencies, new Set(nextTasks.map((t) => t.id)));
    setDependencies(nextDeps);
    scheduleMetaSave(nextWbs);
  }

  // Split one large Main Task into 2 Main Tasks OR 2 Subtasks underneath it
  async function handleApplyTaskSplit(
    parentTask: TaskRecord,
    asSubtasks: boolean
  ) {
    const a = splitDraftA.trim();
    const b = splitDraftB.trim();
    if (!a || !b) {
      setErrorMsg('「先做」與「接著做」都要填入具體工作內容。');
      return;
    }

    if (asSubtasks) {
      await handleAddLevel1Subtask(parentTask.id, a);
      await handleAddLevel1Subtask(parentTask.id, b);
      setExpandedTaskIds((prev) => ({ ...prev, [parentTask.id]: true }));
      setNoticeMsg({ text: `已將「${parentTask.title}」細拆為 2 項子任務。`, tone: 'ok' });
    } else {
      await patchTaskRaw(parentTask, 'title', a);
      await handleAddMainTask(b, parentTask.milestone_id || undefined);
      setNoticeMsg({ text: '已拆成 2 項前後銜接的主要任務，可在下一步調整時程。', tone: 'ok' });
    }
    setSplittingTaskId(null);
  }

  // Level-1 Subtask + Recursive Unlimited-Depth WbsNode Helpers
  async function handleAddLevel1Subtask(taskId: string, titleOverride?: string) {
    const title = (titleOverride ?? newSubInputs[taskId] ?? '').trim();
    if (!title) return;

    let createdSub: SubtaskRecord | null = null;
    if (!localPreviewMode && !planned && activeProjectId) {
      const res = await fetch(`/api/projects/${activeProjectId}/tasks/${taskId}/subtasks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title, clientRequestId: makeUuid() }),
      });
      const data = (await res.json().catch(() => ({}))) as { subtask?: SubtaskRecord };
      if (res.ok && data.subtask) {
        createdSub = data.subtask;
      }
    }

    if (!createdSub) {
      createdSub = {
        id: makeUuid(),
        task_id: taskId,
        project_id: activeProjectId || 'local-preview',
        title,
        completed: false,
        completed_version: 1,
        updated_at: new Date().toISOString(),
      };
    }

    setSubtasks((prev) => [...prev, createdSub!]);
    const currentTree = getMergedTaskWbsTree(taskId, subtasks, wbsNodes);
    const nextTree: WbsNode[] = [
      ...currentTree,
      {
        id: `sub-${createdSub.id}`,
        subtaskId: createdSub.id,
        title: createdSub.title,
        done: false,
      },
    ];
    const nextMap = { ...wbsNodes, [taskId]: nextTree };
    setWbsNodes(nextMap);
    setExpandedTaskIds((prev) => ({ ...prev, [taskId]: true }));
    if (!titleOverride) {
      setNewSubInputs((prev) => ({ ...prev, [taskId]: '' }));
    }
    scheduleMetaSave(nextMap);
  }

  function mutateNodeTree(
    nodes: WbsNode[],
    targetNodeId: string,
    action:
      | { type: 'rename'; title: string }
      | { type: 'toggle' }
      | { type: 'addChild'; child: WbsNode }
      | { type: 'delete' }
  ): WbsNode[] {
    const out: WbsNode[] = [];
    for (const node of nodes) {
      if (node.id === targetNodeId) {
        if (action.type === 'delete') continue;
        if (action.type === 'rename') {
          out.push({ ...node, title: action.title });
          continue;
        }
        if (action.type === 'toggle') {
          out.push({ ...node, done: !node.done });
          continue;
        }
        if (action.type === 'addChild') {
          out.push({
            ...node,
            children: [...(node.children ?? []), action.child],
          });
          continue;
        }
      }
      if (node.children && node.children.length > 0) {
        out.push({
          ...node,
          children: mutateNodeTree(node.children, targetNodeId, action),
        });
      } else {
        out.push(node);
      }
    }
    return out;
  }

  async function handleToggleSubtaskRecord(sub: SubtaskRecord) {
    const nextVal = !sub.completed;
    setSubtasks((prev) =>
      prev.map((s) => (s.id === sub.id ? { ...s, completed: nextVal } : s))
    );
    if (!localPreviewMode && !planned && activeProjectId) {
      await fetch(`/api/projects/${activeProjectId}/subtasks/${sub.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          completed: nextVal,
          expectedCompletedVersion: sub.completed_version,
        }),
      });
    } else if (planned) {
      markSaved('草稿暫存');
    }
  }

  async function handleToggleWbsNode(taskId: string, nodeId: string) {
    const curTree = getMergedTaskWbsTree(taskId, subtasks, wbsNodes);
    const nextTree = mutateNodeTree(curTree, nodeId, { type: 'toggle' });
    const nextMap = { ...wbsNodes, [taskId]: nextTree };
    setWbsNodes(nextMap);
    scheduleMetaSave(nextMap);
  }

  function handleAddChildWbsNode(taskId: string, parentNodeId: string) {
    const title = (newChildInputs[parentNodeId] ?? '').trim();
    if (!title) return;
    const child: WbsNode = {
      id: makeLocalId('wn'),
      title,
      done: false,
    };
    const curTree = getMergedTaskWbsTree(taskId, subtasks, wbsNodes);
    const nextTree = mutateNodeTree(curTree, parentNodeId, { type: 'addChild', child });
    const nextMap = { ...wbsNodes, [taskId]: nextTree };
    setWbsNodes(nextMap);
    setNewChildInputs((prev) => ({ ...prev, [parentNodeId]: '' }));
    setAddingChildParentId(null);
    setCollapsedWbsNodeIds((prev) => ({ ...prev, [parentNodeId]: false }));
    scheduleMetaSave(nextMap);
  }

  function handleRenameWbsNode(taskId: string, node: WbsNode, newTitle: string) {
    if (node.subtaskId) {
      setSubtasks((prev) =>
        prev.map((s) => (s.id === node.subtaskId ? { ...s, title: newTitle } : s))
      );
    }
    const curTree = getMergedTaskWbsTree(taskId, subtasks, wbsNodes);
    const nextTree = mutateNodeTree(curTree, node.id, { type: 'rename', title: newTitle });
    const nextMap = { ...wbsNodes, [taskId]: nextTree };
    setWbsNodes(nextMap);
    scheduleMetaSave(nextMap);
  }

  function handleDeleteWbsNode(taskId: string, node: WbsNode) {
    if (node.subtaskId) {
      setSubtasks((prev) => prev.filter((s) => s.id !== node.subtaskId));
    }
    const curTree = getMergedTaskWbsTree(taskId, subtasks, wbsNodes);
    const nextTree = mutateNodeTree(curTree, node.id, { type: 'delete' });
    const nextMap = { ...wbsNodes, [taskId]: nextTree };
    setWbsNodes(nextMap);
    scheduleMetaSave(nextMap);
  }

  // Step 03: Assignee, Dependencies, Auto-schedule & Add Member
  async function handleSetTaskAssignees(task: TaskRecord, nextMemberIds: string[]) {
    const nextMap = { ...taskAssignees, [task.id]: nextMemberIds };
    setTaskAssignees(nextMap);
    const primary = nextMemberIds[0] ?? '';
    if ((task.assignee_member_id ?? '') !== primary) {
      await patchTaskRaw(task, 'assignee_member_id', primary);
    }
    if (!localPreviewMode && !planned && activeProjectId) {
      await saveProjectMeta({ taskAssignees: nextMap });
    } else if (planned) {
      markSaved('草稿暫存');
    }
  }

  async function handleTogglePredecessor(taskId: string, predId: string) {
    const cur = dependencies[taskId] ?? [];
    const nextDeps = { ...dependencies };
    if (cur.includes(predId)) {
      const filtered = cur.filter((id) => id !== predId);
      if (filtered.length === 0) delete nextDeps[taskId];
      else nextDeps[taskId] = filtered;
    } else {
      if (wouldCreateCycle(taskId, predId, dependencies)) {
        setErrorMsg('不能設定此前置任務，否則會形成循環依賴。');
        return;
      }
      nextDeps[taskId] = [...cur, predId];
    }
    setDependencies(nextDeps);
    if (!localPreviewMode && !planned && activeProjectId) {
      await saveProjectMeta({ dependencies: nextDeps });
    } else if (planned) {
      markSaved('草稿暫存');
    }
  }

  async function handleRemovePredecessor(taskId: string, predId: string) {
    const cur = dependencies[taskId] ?? [];
    const filtered = cur.filter((id) => id !== predId);
    const nextDeps = { ...dependencies };
    if (filtered.length === 0) delete nextDeps[taskId];
    else nextDeps[taskId] = filtered;
    setDependencies(nextDeps);
    if (!localPreviewMode && !planned && activeProjectId) {
      await saveProjectMeta({ dependencies: nextDeps });
    } else if (planned) {
      markSaved('草稿暫存');
    }
  }

  async function handleAssignUnassignedToMe() {
    const me = assignees.find((a) => a.role === 'pm') || assignees[0];
    if (!me) return;
    const unassigned = tasks.filter(
      (t) =>
        t.progress_status !== 'done' &&
        !isTaskExcludedFromStats(t.id, taskStates) &&
        getTaskAssigneeIds(t, taskAssignees).length === 0
    );
    if (unassigned.length === 0) return;

    const nextMap = { ...taskAssignees };
    for (const t of unassigned) {
      nextMap[t.id] = [me.id];
      await patchTaskRaw(t, 'assignee_member_id', me.id);
    }
    setTaskAssignees(nextMap);
    if (!localPreviewMode && !planned && activeProjectId) {
      await saveProjectMeta({ taskAssignees: nextMap });
    } else if (planned) {
      markSaved('草稿暫存');
    }
    setNoticeMsg({
      text: `已把 ${unassigned.length} 項尚未分工的任務先指派給「${me.display_name}」。`,
      tone: 'ok',
    });
  }

  async function handleAutoDistributeDates() {
    if (tasks.length === 0) return;
    const targetEnd =
      !noDeadline && deadline && deadline >= addDays(today, 3)
        ? deadline
        : addDays(today, Math.max(14, tasks.length * 3));
    const span = Math.max(4, diffDays(today, targetEnd));
    const openTasks = tasks.filter(
      (t) => t.progress_status !== 'done' && !isTaskExcludedFromStats(t.id, taskStates)
    );
    if (openTasks.length === 0) return;

    // Distribute milestone dates + task start/due dates cleanly respecting milestones
    const msOrder = validMilestones;
    const nextMiles = milestones.map((m) => {
      const idx = msOrder.findIndex((x) => x.id === m.id);
      if (idx < 0 || msOrder.length === 0) return m;
      const frac = (idx + 1) / msOrder.length;
      const estDate = addDays(today, Math.max(2, Math.round(span * frac)));
      return { ...m, date: m.date || estDate };
    });
    const msMap = new Map(nextMiles.map((m) => [m.id, m]));
    setMilestones(nextMiles);

    for (let i = 0; i < openTasks.length; i++) {
      const t = openTasks[i];
      const startOff = Math.floor((i * span) / openTasks.length);
      const dueOff = Math.max(
        startOff + 1,
        Math.ceil(((i + 1) * span) / openTasks.length)
      );
      let nextStart = addDays(today, startOff);
      let nextDue = addDays(today, Math.min(span, dueOff));
      const ms = t.milestone_id ? msMap.get(t.milestone_id) : undefined;
      if (ms?.date && nextDue > ms.date) {
        nextDue = ms.date;
        if (nextStart > nextDue) nextStart = nextDue;
      }
      const afterStart = await patchTaskRaw(t, 'start_date', nextStart);
      await patchTaskRaw(afterStart ?? t, 'due_date', nextDue);
    }
    if (!localPreviewMode && !planned && activeProjectId) {
      await saveProjectMeta({ milestones: nextMiles });
    } else if (planned) {
      markSaved('草稿暫存');
    }
    setNoticeMsg({
      text: `已依目標期限（${formatMD(targetEnd)}）重排 ${openTasks.length} 項任務時程，且不晚於所屬里程碑。`,
      tone: 'ok',
    });
  }

  async function handleAddMemberSubmit(e: React.FormEvent) {
    e.preventDefault();
    const displayName = newMemberName.trim();
    if (!displayName) return;

    let added: AssigneeOption | null = null;
    if (!localPreviewMode && activeProjectId) {
      const res = await fetch(`/api/projects/${activeProjectId}/members`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          displayName,
          specialty: newMemberSpecialty.trim(),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { member?: AssigneeOption };
      if (res.ok && data.member) added = data.member;
    }

    if (!added) {
      added = {
        id: makeLocalId('mem'),
        display_name: displayName,
        role: 'member',
        specialty: newMemberSpecialty.trim(),
      };
    }

    const nextRoles = { ...memberRoles, [added.id]: newMemberRoleType };
    setAssignees((prev) => [...prev, added!]);
    setMemberRoles(nextRoles);
    setNewMemberName('');
    setNewMemberSpecialty('');
    setShowAddMemberForm(false);
    if (!localPreviewMode && !planned && activeProjectId) {
      await saveProjectMeta({ memberRoles: nextRoles });
    } else if (planned) {
      markSaved('草稿暫存');
    }
  }

  // Unified Task Drawer Handlers inside Planner (Step 02 / 03 / 04)
  function openPlannerCreateDrawer(ctx?: {
    title?: string;
    milestoneId?: string;
    startDate?: string;
    dueDate?: string;
    assigneeIds?: string[];
    subtaskTitles?: string[];
  }) {
    setDrawerTaskId(null);
    setDrawerPart('');
    setDrawerCreateCtx(ctx);
    setDrawerMode('create');
  }

  function openPlannerTaskDrawer(task: TaskRecord, part: DrawerPart = '') {
    setDrawerCreateCtx(undefined);
    setDrawerTaskId(task.id);
    setDrawerPart(part);
    setDrawerMode('edit');
  }

  function closePlannerDrawer() {
    setDrawerMode(null);
    setDrawerTaskId(null);
    setDrawerCreateCtx(undefined);
  }

  async function handlePlannerSaveDrawerDraft(
    payload: UnifiedTaskSavePayload
  ): Promise<TaskSaveResult> {
    if (drawerMode === 'create') {
      const targetMsId = payload.milestoneId || null;
      let created: TaskRecord | null = null;
      if (!localPreviewMode && !planned && activeProjectId) {
        const res = await fetch(`/api/projects/${activeProjectId}/tasks`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: payload.title.trim(),
            milestoneId: targetMsId,
            startDate: payload.startDate,
            dueDate: payload.dueDate,
            assigneeMemberId: payload.assigneeIds[0] || null,
          }),
        });
        if (!res.ok) {
          const err = (await res.json().catch(() => ({}))) as { error?: string };
          return { ok: false, error: err.error || '建立任務失敗，已保留輸入內容。' };
        }
        const data = (await res.json().catch(() => ({}))) as { task?: TaskRecord };
        created = data.task ?? null;
      }

      if (!created) {
        const nowIso = new Date().toISOString();
        created = {
          id: makeUuid(),
          project_id: activeProjectId || 'local-preview',
          milestone_id: targetMsId,
          title: payload.title.trim(),
          title_version: 1,
          start_date: payload.startDate,
          start_date_version: 1,
          due_date: payload.dueDate,
          due_date_version: 1,
          assignee_member_id: payload.assigneeIds[0] || null,
          assignee_version: 1,
          progress_status: payload.progressStatus,
          progress_status_version: 1,
          progress_note: payload.description,
          progress_note_version: 1,
          blocker: '',
          blocker_version: 1,
          created_at: nowIso,
          updated_at: nowIso,
        };
      }

      const newSubs: SubtaskRecord[] = [];
      const newNodes: WbsNode[] = [];
      for (const subTitle of payload.initialSubtasks ?? []) {
        const clean = subTitle.trim();
        if (!clean) continue;
        let subObj: SubtaskRecord | null = null;
        if (!localPreviewMode && !planned && activeProjectId) {
          const sRes = await fetch(
            `/api/projects/${activeProjectId}/tasks/${created.id}/subtasks`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ title: clean, clientRequestId: makeUuid() }),
            }
          );
          const sData = (await sRes.json().catch(() => ({}))) as { subtask?: SubtaskRecord };
          if (sRes.ok && sData.subtask) subObj = sData.subtask;
        }
        if (!subObj) {
          subObj = {
            id: makeUuid(),
            task_id: created.id,
            project_id: activeProjectId || 'local-preview',
            title: clean,
            completed: false,
            completed_version: 1,
            updated_at: new Date().toISOString(),
          };
        }
        newSubs.push(subObj);
        newNodes.push({
          id: `sub-${subObj.id}`,
          subtaskId: subObj.id,
          title: subObj.title,
          done: false,
        });
      }

      const nextTaskAssignees = {
        ...taskAssignees,
        ...(payload.assigneeIds.length > 0 ? { [created.id]: payload.assigneeIds } : {}),
      };
      const nextTaskStates: Record<string, TaskLifecycleState> = {
        ...taskStates,
        [created.id]: {
          ...(payload.description.trim() ? { description: payload.description.trim() } : {}),
          format: payload.format,
          ...(payload.criteria.trim() ? { criteria: payload.criteria.trim() } : {}),
        },
      };
      const nextNicknames = payload.memberNicknames ?? memberNicknames;
      const nextWbs = newNodes.length > 0 ? { ...wbsNodes, [created.id]: newNodes } : wbsNodes;

      setTasks((prev) => [...prev, created!]);
      if (newSubs.length > 0) setSubtasks((prev) => [...prev, ...newSubs]);
      if (newNodes.length > 0) setWbsNodes(nextWbs);
      setTaskAssignees(nextTaskAssignees);
      setTaskStates(nextTaskStates);
      if (payload.memberNicknames) setMemberNicknames(nextNicknames);

      if (!localPreviewMode && !planned && activeProjectId) {
        await saveProjectMeta({
          taskAssignees: nextTaskAssignees,
          taskStates: nextTaskStates,
          memberNicknames: nextNicknames,
          wbsNodes: nextWbs,
        });
      } else {
        markSaved(planned ? '草稿暫存' : '已新增任務');
      }
      setNoticeMsg({ text: `已建立任務「${created.title}」。`, tone: 'ok' });
      return { ok: true };
    }

    const target = tasks.find((t) => t.id === drawerTaskId);
    if (!target) return { ok: false, error: '找不到要更新的任務。' };

    if (payload.title.trim() !== target.title) {
      await patchTaskRaw(target, 'title', payload.title.trim());
    }
    if (payload.progressStatus !== target.progress_status) {
      await patchTaskRaw(target, 'progress_status', payload.progressStatus);
    }
    if ((payload.startDate ?? null) !== (target.start_date ?? null)) {
      await patchTaskRaw(target, 'start_date', payload.startDate || '');
    }
    if ((payload.dueDate ?? null) !== (target.due_date ?? null)) {
      await patchTaskRaw(target, 'due_date', payload.dueDate || '');
    }
    if ((payload.milestoneId ?? null) !== (target.milestone_id ?? null)) {
      await patchTaskRaw(target, 'milestone_id', payload.milestoneId || '');
    }
    if ((payload.assigneeIds[0] ?? null) !== (target.assignee_member_id ?? null)) {
      await patchTaskRaw(target, 'assignee_member_id', payload.assigneeIds[0] || '');
    }

    const nextTaskAssignees = {
      ...taskAssignees,
      [target.id]: payload.assigneeIds,
    };
    const nextTaskStates: Record<string, TaskLifecycleState> = {
      ...taskStates,
      [target.id]: {
        ...(taskStates[target.id] ?? {}),
        description: payload.description,
        format: payload.format,
        criteria: payload.criteria,
      },
    };
    const nextNicknames = payload.memberNicknames ?? memberNicknames;

    setTaskAssignees(nextTaskAssignees);
    setTaskStates(nextTaskStates);
    if (payload.memberNicknames) setMemberNicknames(nextNicknames);

    if (!localPreviewMode && !planned && activeProjectId) {
      await saveProjectMeta({
        taskAssignees: nextTaskAssignees,
        taskStates: nextTaskStates,
        memberNicknames: nextNicknames,
      });
    } else {
      markSaved(planned ? '草稿暫存' : '已更新任務');
    }
    return { ok: true };
  }

  async function handlePlannerCancelTask(
    task: TaskRecord,
    reason: string,
    linkedTaskIds: string[]
  ): Promise<TaskSaveResult> {
    const nextStates: Record<string, TaskLifecycleState> = {
      ...taskStates,
      [task.id]: {
        ...(taskStates[task.id] ?? {}),
        cancelled: true,
        cancelReason: reason,
        trashed: false,
      },
    };
    for (const lid of linkedTaskIds) {
      nextStates[lid] = {
        ...(taskStates[lid] ?? {}),
        cancelled: true,
        cancelReason: reason ? `連帶取消：${reason}` : '連帶取消',
        trashed: false,
      };
    }
    setTaskStates(nextStates);
    if (!localPreviewMode && !planned && activeProjectId) {
      await saveProjectMeta({ taskStates: nextStates });
    } else if (planned) {
      markSaved('草稿暫存');
    }
    return { ok: true };
  }

  async function handlePlannerTrashTask(task: TaskRecord): Promise<TaskSaveResult> {
    const nextStates: Record<string, TaskLifecycleState> = {
      ...taskStates,
      [task.id]: {
        ...(taskStates[task.id] ?? {}),
        trashed: true,
        trashedAt: new Date().toISOString(),
      },
    };
    setTaskStates(nextStates);
    if (!localPreviewMode && !planned && activeProjectId) {
      await saveProjectMeta({ taskStates: nextStates });
    } else if (planned) {
      markSaved('草稿暫存');
    }
    return { ok: true };
  }

  async function handlePlannerRestoreTask(task: TaskRecord): Promise<TaskSaveResult> {
    const cur = taskStates[task.id] ?? {};
    const nextStates: Record<string, TaskLifecycleState> = {
      ...taskStates,
      [task.id]: {
        ...cur,
        cancelled: false,
        trashed: false,
        trashedAt: undefined,
      },
    };
    setTaskStates(nextStates);
    if (!localPreviewMode && !planned && activeProjectId) {
      await saveProjectMeta({ taskStates: nextStates });
    } else if (planned) {
      markSaved('草稿暫存');
    }
    return { ok: true };
  }

  // Step 04: Finish Plan & Enter Execution Workspace
  async function handleFinishPlan() {
    if (validMilestones.length === 0) {
      setErrorMsg('請先在「02 工作拆解」至少保留 1 個有效里程碑。');
      return;
    }
    if (tasks.length === 0) {
      setErrorMsg('請先在「02 工作拆解」至少建立 1 項主要任務。');
      return;
    }

    // When editing an already-published project, flush buffered task/subtask diffs only on explicit submit!
    let finalTaskAssignees = taskAssignees;
    let finalDeps = dependencies;
    let finalWbs = wbsNodes;
    let finalStates = taskStates;

    if (!localPreviewMode && planned && activeProjectId) {
      setSaving(true);
      try {
        const currentIds = new Set(tasks.map((t) => t.id));
        // 1. Archive tasks removed during planning
        for (const origId of initialTasksRef.current.keys()) {
          if (!currentIds.has(origId)) {
            await fetch(`/api/projects/${activeProjectId}/tasks/${origId}`, {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ archive: true }),
            });
          }
        }

        const idMap = new Map<string, string>();
        // 2. Create newly added draft tasks OR patch edited existing tasks
        for (const t of tasks) {
          const orig = initialTasksRef.current.get(t.id);
          if (!orig) {
            const createRes = await fetch(`/api/projects/${activeProjectId}/tasks`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                title: t.title,
                milestoneId: t.milestone_id,
                startDate: t.start_date,
                dueDate: t.due_date,
                assigneeMemberId: t.assignee_member_id,
              }),
            });
            const createData = (await createRes.json().catch(() => ({}))) as {
              task?: TaskRecord;
            };
            if (createRes.ok && createData.task) {
              idMap.set(t.id, createData.task.id);
            }
          } else {
            const patchOne = async (
              field:
                | 'title'
                | 'start_date'
                | 'due_date'
                | 'assignee_member_id'
                | 'milestone_id'
                | 'progress_status',
              expectedVersion: number,
              value: string | null
            ) => {
              await fetch(`/api/projects/${activeProjectId}/tasks/${t.id}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ field, expectedVersion, value }),
              });
            };
            if (t.title !== orig.title) {
              await patchOne('title', orig.title_version, t.title);
            }
            if ((t.start_date ?? null) !== (orig.start_date ?? null)) {
              await patchOne('start_date', orig.start_date_version, t.start_date);
            }
            if ((t.due_date ?? null) !== (orig.due_date ?? null)) {
              await patchOne('due_date', orig.due_date_version, t.due_date);
            }
            if ((t.assignee_member_id ?? null) !== (orig.assignee_member_id ?? null)) {
              await patchOne('assignee_member_id', orig.assignee_version, t.assignee_member_id);
            }
            if ((t.milestone_id ?? null) !== (orig.milestone_id ?? null)) {
              await patchOne('milestone_id', 1, t.milestone_id);
            }
            if (t.progress_status !== orig.progress_status) {
              await patchOne('progress_status', orig.progress_status_version, t.progress_status);
            }
          }
        }

        // 3. Create newly added subtasks
        for (const sub of subtasks) {
          if (initialSubtasksRef.current.has(sub.id)) continue;
          const targetTid = idMap.get(sub.task_id) ?? sub.task_id;
          await fetch(`/api/projects/${activeProjectId}/tasks/${targetTid}/subtasks`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ title: sub.title, clientRequestId: makeUuid() }),
          });
        }

        // 4. Remap plan_json keys for newly created tasks
        if (idMap.size > 0) {
          const remapId = (id: string) => idMap.get(id) ?? id;
          finalTaskAssignees = Object.fromEntries(
            Object.entries(taskAssignees).map(([k, v]) => [remapId(k), v])
          );
          finalDeps = Object.fromEntries(
            Object.entries(dependencies).map(([k, v]) => [remapId(k), v.map(remapId)])
          );
          finalWbs = Object.fromEntries(
            Object.entries(wbsNodes).map(([k, v]) => [remapId(k), v])
          );
          finalStates = Object.fromEntries(
            Object.entries(taskStates).map(([k, v]) => [remapId(k), v])
          );
        }
      } finally {
        setSaving(false);
      }
    }

    const res = await saveProjectMeta({
      planned: true,
      forcePersist: true,
      milestones: validMilestones,
      taskAssignees: finalTaskAssignees,
      dependencies: finalDeps,
      wbsNodes: finalWbs,
      taskStates: finalStates,
      memberNicknames,
      labelPrefix: '已完成規劃',
    });

    if (res.isLocalOnly) {
      setNoticeMsg({
        text: '這是一份未登入狀態的本地試排草案。登入 Google 帳號後即可將此完整計畫存入資料庫並邀請團隊協作。',
        tone: 'warn',
      });
      return;
    }
    if (res.id) {
      router.push(`/project/${res.id}`);
    }
  }

  const effectiveDeadline = noDeadline ? null : deadline.trim() || null;
  const assigneeMap = useMemo(
    () => new Map(assignees.map((a) => [a.id, a.display_name])),
    [assignees]
  );

  const diagnosticReport = useMemo(
    () =>
      evaluatePlanDiagnostics({
        phases,
        milestones: validMilestones,
        tasks,
        assignees,
        taskAssignees,
        dependencies,
        taskStates,
        memberNicknames,
        projectDeadline: effectiveDeadline,
        today,
      }),
    [
      phases,
      validMilestones,
      tasks,
      assignees,
      taskAssignees,
      dependencies,
      taskStates,
      memberNicknames,
      effectiveDeadline,
      today,
    ]
  );

  const currentMilestoneObj = useMemo(
    () => milestones.find((m) => m.id === selMilestoneId) || null,
    [milestones, selMilestoneId]
  );

  const currentMilestoneTasks = useMemo(() => {
    if (selMilestoneId === UNGROUPED_MS_ID) return ungroupedTasks;
    if (!selMilestoneId) return [];
    return tasks.filter((t) => t.milestone_id === selMilestoneId);
  }, [selMilestoneId, tasks, ungroupedTasks]);

  const currentPhaseObj = useMemo(
    () => phases.find((p) => p.id === selPhaseId) || null,
    [phases, selPhaseId]
  );

  // Recursive WBS Node renderer for Step 02 (unlimited depth!)
  const renderWbsTreeNodes = (
    taskId: string,
    nodes: WbsNode[],
    depth: number
  ): React.ReactNode => {
    return (
      <div className={`pc-wbs-children depth-${Math.min(depth, 4)}`}>
        {nodes.map((node, nIdx) => {
          const hasChildren = Boolean(node.children && node.children.length > 0);
          const isCollapsed = Boolean(collapsedWbsNodeIds[node.id]);
          const isAddingChild = addingChildParentId === node.id;
          return (
            <div key={node.id} className="pc-wbs-node-wrap">
              <div className="pc-wbs-node-row">
                <button
                  type="button"
                  className="pc-wbs-exp"
                  aria-expanded={!isCollapsed}
                  aria-label={hasChildren ? '展開或收合子項目' : '無下一層細項'}
                  disabled={!hasChildren}
                  onClick={() =>
                    setCollapsedWbsNodeIds((prev) => ({
                      ...prev,
                      [node.id]: !isCollapsed,
                    }))
                  }
                >
                  {hasChildren ? (isCollapsed ? '▸' : '▾') : '·'}
                </button>
                <span className="pc-wbs-lvl-tag">
                  {depth === 1 ? `子 ${nIdx + 1}` : `L${depth}`}
                </span>
                <input
                  type="text"
                  className="pc-wbs-title-inp"
                  value={node.title}
                  aria-label={`細部工作 ${node.title}`}
                  placeholder="輸入具體動作..."
                  onChange={(e) => handleRenameWbsNode(taskId, node, e.target.value)}
                />
                <div className="pc-wbs-node-acts">
                  <button
                    type="button"
                    className="pc-chip-btn"
                    title="不限制層級，繼續往下拆小"
                    onClick={() =>
                      setAddingChildParentId((prev) =>
                        prev === node.id ? null : node.id
                      )
                    }
                  >
                    ＋ 再拆一層
                  </button>
                  <button
                    type="button"
                    className="pc-icon-btn"
                    aria-label={`刪除 ${node.title}`}
                    onClick={() => handleDeleteWbsNode(taskId, node)}
                  >
                    <IconX />
                  </button>
                </div>
              </div>

              {isAddingChild && (
                <div className="pc-add-child-row">
                  <input
                    type="text"
                    className="pc-inp sm"
                    value={newChildInputs[node.id] || ''}
                    placeholder={`繼續拆解「${node.title}」的下一步驟...`}
                    onChange={(e) =>
                      setNewChildInputs((prev) => ({
                        ...prev,
                        [node.id]: e.target.value,
                      }))
                    }
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleAddChildWbsNode(taskId, node.id);
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="pc-btn-secondary"
                    onClick={() => handleAddChildWbsNode(taskId, node.id)}
                  >
                    新增子層
                  </button>
                </div>
              )}

              {hasChildren &&
                !isCollapsed &&
                renderWbsTreeNodes(taskId, node.children!, depth + 1)}
            </div>
          );
        })}
      </div>
    );
  };

  if (loading) {
    return (
      <CuteLoadingScreen
        title="正在載入專案規劃..."
        subtitle="把階段、里程碑和甘特圖時間軸一起展開給你"
      />
    );
  }

  const proofPoints = deliverable
    .trim()
    .split(/\n+/)
    .map((l) => l.trim())
    .filter(Boolean);

  // Real readiness metrics so beginners always know where they are & when they can submit
  const hasDefinition = Boolean(name.trim() || goal.trim());
  const hasWbs = tasks.length > 0;
  const assignedCount = tasks.filter((t) => (taskAssignees[t.id] ?? []).length > 0).length;
  const datedCount = tasks.filter((t) => Boolean(t.due_date)).length;
  const scheduleDone = hasWbs && assignedCount === tasks.length && datedCount === tasks.length;
  const readyToSubmit = hasDefinition && hasWbs;

  const stepMetaText = (num: number): string => {
    if (num === 1) {
      return hasDefinition ? '已定目標與期限' : '填寫成果與交件日';
    }
    if (num === 2) {
      return hasWbs ? `${phases.length} 階段 · ${tasks.length} 項工作` : '拆出階段與工作';
    }
    if (num === 3) {
      if (!hasWbs) return '排期限與負責人';
      return scheduleDone
        ? `已分工 ${assignedCount}/${tasks.length}`
        : `分工 ${assignedCount}/${tasks.length} · 期限 ${datedCount}/${tasks.length}`;
    }
    if (step === 4) {
      return diagnosticReport.issues.length === 0
        ? '健檢通過・可立即送出'
        : `${diagnosticReport.issues.length} 項提醒・也可送出`;
    }
    return readyToSubmit ? '可前往檢查並送出' : '完成前段後送出';
  };

  return (
    <div
      id="pm-create"
      className={guides ? '' : 'hush'}
      data-testid="project-planner-page"
    >
      <div className="pc-frame">
        {/* Single Unified Goal-Oriented Planner Header */}
        <header className="pc-bar pc-bar-unified">
          <div className="pc-bar-top-row">
            <div className="pc-bar-left">
              {activeProjectId && planned && !localPreviewMode ? (
                <>
                  <Link href={`/project/${activeProjectId}`} className="pc-nav-link">
                    <IconLeft />
                    <span>返回執行主頁</span>
                  </Link>
                  <Link href="/" className="pc-nav-sublink">
                    我的專案
                  </Link>
                </>
              ) : (
                <Link href="/" className="pc-nav-link">
                  <IconLeft />
                  <span>我的專案</span>
                </Link>
              )}
              <span className="pc-bar-sep" aria-hidden="true">›</span>
              <strong className="pc-bar-title">
                {projectId ? `調整規劃｜${name || '專案'}` : '建立新專案'}
              </strong>
            </div>

            <div className="pc-bar-right">
              <div
                className={`pc-journey-pill${step === 4 && readyToSubmit ? ' ready' : ''}`}
                data-testid="planner-journey-status"
              >
                {step < 4 ? (
                  <>
                    <span>
                      進度 <b>{step}/4</b> · {step === 3 ? '下一步即可送出' : `還差 ${4 - step} 步準備送出`}
                    </span>
                    {readyToSubmit && (
                      <button
                        type="button"
                        className="pc-journey-jump"
                        onClick={() => void goToStep(4)}
                      >
                        直接去送出 →
                      </button>
                    )}
                  </>
                ) : (
                  <>
                    <span>
                      {diagnosticReport.issues.length === 0
                        ? '✓ 已完成檢核・可立即送出'
                        : `最後一步 · ${diagnosticReport.issues.length} 項提醒可調整`}
                    </span>
                    <button
                      type="button"
                      className="pc-journey-submit"
                      disabled={saving}
                      onClick={() => void handleFinishPlan()}
                    >
                      {planned ? '儲存並返回 ✓' : '送出開始執行 ✓'}
                    </button>
                  </>
                )}
              </div>
              <span className="pc-saved" data-testid="plan-saved-label">
                {saving ? '儲存中...' : savedLabel}
              </span>
              <button
                type="button"
                className="pc-hint-toggle"
                aria-pressed={guides}
                onClick={() => setGuides((g) => !g)}
              >
                {guides ? '收起引導' : '顯示引導'}
              </button>
            </div>
          </div>

          {/* Integrated Visual Journey Track (Where am I -> What's done -> Finish Line) */}
          <nav className="pc-journey-track" aria-label="規劃進度與送出導覽">
            <div
              className="mu-prog-segmented pc-journey-segmented"
              role="progressbar"
              aria-valuenow={step}
              aria-valuemin={1}
              aria-valuemax={4}
              aria-label={`目前規劃進度第 ${step} 步，共 4 步`}
            >
              {FOUR_STEPS.map((st) => (
                <span
                  key={st.num}
                  className={
                    st.num < step
                      ? 'filled'
                      : st.num === step
                        ? 'active'
                        : ''
                  }
                />
              ))}
            </div>
            <div className="pc-journey-nodes">
              {FOUR_STEPS.map((st) => {
                const isCurrent = step === st.num;
                const isDoneStep =
                  !isCurrent &&
                  ((st.num === 1 && hasDefinition) ||
                    (st.num === 2 && hasWbs) ||
                    (st.num === 3 && scheduleDone) ||
                    st.num < step);
                const canClick =
                  st.num === 1 ||
                  st.num <= maxVisitedStep ||
                  Boolean(goal.trim() || name.trim());
                return (
                  <button
                    key={st.num}
                    type="button"
                    className={`pc-jnode${isDoneStep ? ' done' : ''}${st.num === 4 ? ' goal' : ''}`}
                    aria-current={isCurrent ? 'step' : undefined}
                    data-testid={`plan-step-${st.num}`}
                    disabled={!canClick}
                    onClick={() => void goToStep(st.num)}
                  >
                    <span className="pc-jnode-dot">
                      {isDoneStep ? '✓' : st.num === 4 && !isCurrent ? '⚑' : `0${st.num}`}
                    </span>
                    <span className="pc-jnode-txt">
                      <strong>
                        {st.label}
                        {isCurrent && <em className="pc-jnode-now">目前在這</em>}
                      </strong>
                      <small>{stepMetaText(st.num)}</small>
                    </span>
                  </button>
                );
              })}
            </div>
          </nav>
        </header>

        {localPreviewMode && (
          <div className="pc-preview-banner">
            目前為免登入互動試排模式，所有 4 步驟與甘特圖皆可直接操作（登入帳號後可正式建立並邀請團隊協作）。
          </div>
        )}

        {noticeMsg && (
          <div
            className={`pc-notice ${noticeMsg.tone === 'warn' ? 'warn' : ''}`}
            role="status"
          >
            <span>{noticeMsg.text}</span>
            <button
              type="button"
              className="pc-icon-btn"
              aria-label="關閉訊息"
              onClick={() => setNoticeMsg(null)}
            >
              <IconX />
            </button>
          </div>
        )}

        {errorMsg && (
          <div className="pc-notice warn" role="alert">
            <span>{errorMsg}</span>
            <button
              type="button"
              className="pc-icon-btn"
              aria-label="關閉錯誤"
              onClick={() => setErrorMsg('')}
            >
              <IconX />
            </button>
          </div>
        )}

        <div className="pc-page">
          {/* ==============================================================
              STEP 01: 專案定義（我到底想完成什麼？）
             ============================================================== */}
          {step === 1 && (
            <section aria-label="步驟一：專案定義">
              <div className="pc-head-row">
                <div>
                  <h1 className="pc-title">專案結束時，你想交出什麼？</h1>
                  <p className="pc-intro guide">
                    先用一句話說說看，要幫誰做什麼、最後會留下什麼成果。階段、里程碑與細節工作下一步再一起拆。
                  </p>
                </div>
                <div className="pc-mode-switch" role="tablist" aria-label="輸入方式">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={step1Tab === 'goal'}
                    className={step1Tab === 'goal' ? 'on' : ''}
                    onClick={() => setStep1Tab('goal')}
                  >
                    目標一句話（推薦）
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={step1Tab === 'markdown'}
                    className={step1Tab === 'markdown' ? 'on' : ''}
                    onClick={() => setStep1Tab('markdown')}
                  >
                    匯入會議紀錄 Markdown
                  </button>
                </div>
              </div>

              {step1Tab === 'goal' ? (
                <div className="pc-cols">
                  <div>
                    <div className="pc-row-between">
                      <label className="pc-field-lbl" htmlFor="pc-goal-input">
                        我想完成的事
                      </label>
                      <button
                        type="button"
                        className="pc-link guide"
                        onClick={() => setScaffoldOpen((o) => !o)}
                      >
                        {scaffoldOpen ? '收起填空引導' : '不知道怎麼寫？'}
                      </button>
                    </div>

                    {scaffoldOpen && (
                      <div className="pc-scaffold guide">
                        <p className="pc-mini">
                          跟著這三個問題填空，系統會幫你組合成清楚的專案目標：
                        </p>
                        <input
                          type="text"
                          className="pc-inp"
                          value={scaffold[0]}
                          placeholder="要找誰？（例如：5 位玩家、4 位受訪者）"
                          onChange={(e) =>
                            setScaffold([e.target.value, scaffold[1], scaffold[2]])
                          }
                        />
                        <input
                          type="text"
                          className="pc-inp"
                          value={scaffold[1]}
                          placeholder="一起做什麼？（例如：試玩遊戲並收集操作卡點）"
                          onChange={(e) =>
                            setScaffold([scaffold[0], e.target.value, scaffold[2]])
                          }
                        />
                        <input
                          type="text"
                          className="pc-inp"
                          value={scaffold[2]}
                          placeholder="最後交出什麼？（例如：1 份含 3 項改善建議的報告）"
                          onChange={(e) =>
                            setScaffold([scaffold[0], scaffold[1], e.target.value])
                          }
                        />
                        <button
                          type="button"
                          className="pc-btn-secondary"
                          onClick={() => {
                            const [who, what, out] = scaffold.map((s) => s.trim());
                            const composed = [
                              who ? `找 ${who}` : '',
                              what,
                              out ? `交出 ${out}` : '',
                            ]
                              .filter(Boolean)
                              .join('，');
                            if (!composed) {
                              setErrorMsg('請至少先填入其中一格提示。');
                              return;
                            }
                            const nextG = composed + '。';
                            setGoal(nextG);
                            setSelectedPresetIdx(-1);
                            setScaffoldOpen(false);
                            syncLiveSuggestionFromGoal(nextG);
                          }}
                        >
                          填入我的目標 ↵
                        </button>
                      </div>
                    )}

                    <textarea
                      id="pc-goal-input"
                      data-testid="step1-goal-textarea"
                      className="pc-goal-box"
                      rows={3}
                      value={goal}
                      placeholder="例如：找 5 位玩家試玩創投遊戲，整理回饋，交一份有 3 項改善建議的報告。"
                      onChange={(e) => {
                        const v = e.target.value;
                        setGoal(v);
                        setSelectedPresetIdx(-1);
                        syncLiveSuggestionFromGoal(v);
                      }}
                    />

                    <div className="pc-samples">
                      <span className="pc-mini">試試範例</span>
                      {PLAN_GOAL_PRESETS.map((preset, idx) => (
                        <button
                          key={preset.id}
                          type="button"
                          className={selectedPresetIdx === idx ? 'chosen' : ''}
                          onClick={() => {
                            setSelectedPresetIdx(idx);
                            setGoal(preset.goal);
                            setName(preset.name);
                            setCustomName(false);
                            setCustomProof(false);
                            setDeadline(preset.deadline);
                            setNoDeadline(false);
                            setProjectType(preset.projectType);
                            syncLiveSuggestionFromGoal(preset.goal, true, true);
                            setName(preset.name);
                          }}
                        >
                          {preset.badge}
                        </button>
                      ))}
                      <button
                        type="button"
                        className={selectedPresetIdx === -1 ? 'chosen' : ''}
                        onClick={() => {
                          setSelectedPresetIdx(-1);
                          setGoal('');
                          setName('');
                          setDeliverable('');
                          setCustomName(false);
                          setCustomProof(false);
                        }}
                      >
                        自己寫
                      </button>
                    </div>

                    <div className="pc-duefield">
                      <label className="pc-field-lbl" htmlFor="pc-deadline-inp">
                        希望哪一天完成？ <span className="pc-mini">選填</span>
                      </label>
                      <div className="pc-duebox">
                        <input
                          id="pc-deadline-inp"
                          type="date"
                          className="pc-inp"
                          disabled={noDeadline}
                          value={noDeadline ? '' : deadline}
                          onChange={(e) => {
                            setDeadline(e.target.value);
                            setNoDeadline(false);
                          }}
                        />
                        <label className="pc-check">
                          <input
                            type="checkbox"
                            checked={noDeadline}
                            onChange={(e) => setNoDeadline(e.target.checked)}
                          />
                          還沒決定日期
                        </label>
                      </div>
                      <p className="pc-mini guide" style={{ marginTop: 6 }}>
                        有日期系統就能幫你試算節奏，後面每個階段與任務都還能隨時微調。
                      </p>
                    </div>

                    {/* Optional quick stakeholder setup (hidden until clicked so zero clutter) */}
                    <div className="pc-stakeholder-fold">
                      <button
                        type="button"
                        className="pc-link"
                        onClick={() => setStakeholderBoxOpen((o) => !o)}
                      >
                        {stakeholderBoxOpen
                          ? '▾ 收起合作夥伴清單'
                          : `▸ 這件事會牽涉哪些人？（誰做事／誰配合／誰驗收，已加 ${reverseStakeholders.length} 人）`}
                      </button>
                      {stakeholderBoxOpen && (
                        <div className="pc-stakeholder-card">
                          <p className="pc-mini">
                            不用一開始就加齊所有人，先寫下主要做事或配合窗口就好；進階分工也可在第三步再補。
                          </p>
                          <div className="pc-st-form">
                            <input
                              type="text"
                              className="pc-inp sm"
                              value={revStName}
                              placeholder="姓名／暱稱（如：小美）"
                              onChange={(e) => setRevStName(e.target.value)}
                            />
                            <select
                              className="pc-inp sm"
                              aria-label="協作角色"
                              value={revStRole}
                              onChange={(e) =>
                                setRevStRole(e.target.value as MemberRoleType)
                              }
                            >
                              <option value="doer">負責做事</option>
                              <option value="partner">外部／跨部配合</option>
                              <option value="approver">驗收確認</option>
                            </select>
                            <input
                              type="text"
                              className="pc-inp sm"
                              value={revStSpec}
                              placeholder="專長或單位（選填）"
                              onChange={(e) => setRevStSpec(e.target.value)}
                            />
                            <button
                              type="button"
                              className="pc-btn-secondary"
                              onClick={() => {
                                const nm = revStName.trim();
                                if (!nm) return;
                                setReverseStakeholders((prev) => [
                                  ...prev.filter((x) => x.name !== nm),
                                  {
                                    name: nm,
                                    roleType: revStRole,
                                    specialty: revStSpec.trim(),
                                  },
                                ]);
                                setRevStName('');
                                setRevStSpec('');
                              }}
                            >
                              ＋ 加入
                            </button>
                          </div>
                          {reverseStakeholders.length > 0 && (
                            <div className="pc-st-chips">
                              {reverseStakeholders.map((st) => (
                                <span key={st.name} className="pc-st-chip">
                                  <strong>{st.name}</strong>
                                  <small>
                                    {st.roleType === 'doer'
                                      ? '做事'
                                      : st.roleType === 'partner'
                                        ? '配合'
                                        : '驗收'}
                                  </small>
                                  <button
                                    type="button"
                                    aria-label={`移除 ${st.name}`}
                                    onClick={() =>
                                      setReverseStakeholders((prev) =>
                                        prev.filter((x) => x.name !== st.name)
                                      )
                                    }
                                  >
                                    ×
                                  </button>
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Right Live Preview Window (Master UI Onboarding .window pattern) */}
                  <div className="pc-paper onb-window">
                    <div className="onb-win-bar">
                      <span className="onb-win-dots" aria-hidden="true">
                        <i /><i /><i />
                      </span>
                      <span className={`onb-win-status${goal.trim() || name.trim() ? ' ready' : ''}`}>
                        <span className="onb-status-dot" aria-hidden="true" />
                        {goal.trim() || name.trim() ? '專案藍圖已就緒' : '即時拼裝中'}
                      </span>
                      <button
                        type="button"
                        className="pc-link"
                        style={{ marginLeft: 'auto', fontSize: 12 }}
                        onClick={() => void goToStep(2)}
                      >
                        略過引導，直接去拆工作 →
                      </button>
                    </div>

                    <label className="pc-mini" htmlFor="pc-name-live" style={{ marginTop: 12, display: 'block' }}>
                      專案名稱
                    </label>
                    <input
                      id="pc-name-live"
                      data-testid="step1-project-name"
                      type="text"
                      className="pc-namefield"
                      value={name}
                      maxLength={100}
                      placeholder="依目標建議專案名稱"
                      onChange={(e) => {
                        setName(e.target.value);
                        setCustomName(true);
                      }}
                    />

                    <div className="onb-meta-pills">
                      <span className="onb-meta-pill">
                        {noDeadline
                          ? '日期未定（稍後再排）'
                          : deadline
                            ? `目標日 ${deadline}`
                            : '尚未設定目標日'}
                      </span>
                      <span className="onb-meta-pill">
                        {reverseStakeholders.length > 0
                          ? `已加 ${reverseStakeholders.length} 位協作對象`
                          : '成員稍後分配'}
                      </span>
                    </div>

                    <div className="pc-row-between" style={{ marginTop: 18 }}>
                      <strong className="pc-cap">怎樣算做完？（交付驗收）</strong>
                      <button
                        type="button"
                        className="pc-link"
                        onClick={() => setEditingProof((e) => !e)}
                      >
                        {editingProof ? '✓ 收好' : '✎ 修改'}
                      </button>
                    </div>

                    {editingProof ? (
                      <div style={{ marginTop: 8 }}>
                        <textarea
                          rows={4}
                          className="pc-inp"
                          value={deliverable}
                          placeholder="寫下可逐一確認的完成條件（每行一項）"
                          onChange={(e) => {
                            setDeliverable(e.target.value);
                            setCustomProof(true);
                          }}
                        />
                        <button
                          type="button"
                          className="pc-link"
                          style={{ marginTop: 6 }}
                          onClick={() => {
                            setCustomProof(false);
                            syncLiveSuggestionFromGoal(goal, false, true);
                          }}
                        >
                          ↺ 套用建議條件
                        </button>
                      </div>
                    ) : proofPoints.length > 0 ? (
                      <div className="pc-proof-list">
                        {proofPoints.map((pt, i) => (
                          <div key={i} className="pc-proof-item">
                            <span className="pc-check-ico" aria-hidden="true">✓</span>
                            <span>{pt}</span>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div className="onb-skeleton-wrap" aria-label="等待輸入專案目標">
                        <div className="onb-skel-line lg" />
                        <div className="onb-skel-line md" />
                        <p className="pc-mini" style={{ marginTop: 8 }}>
                          例如：「5 位玩家都試玩過，每個人都留下一份紀錄與 3 項改善建議」。
                        </p>
                      </div>
                    )}

                    <div className="pc-rule guide" />
                    <p className="pc-mini guide">
                      💡 想像你把成果交給對象時，他能照這幾點直接確認「做完了」嗎？
                    </p>
                  </div>
                </div>
              ) : (
                <div className="pc-cols">
                  <div>
                    <label className="pc-field-lbl" htmlFor="pc-md-box">
                      貼上會議紀錄、需求文字或專案大綱（支援 `#` 標題與 `-` 清單）
                    </label>
                    <textarea
                      id="pc-md-box"
                      rows={9}
                      className="pc-inp"
                      value={markdownInput}
                      placeholder={`# 專案名稱\n## 階段一：準備與規劃\n### 里程碑：名單確認 (01/05)\n- 找齊 5 位玩家並確認時段 @小美\n  - 整理名單\n  - 寄出邀請`}
                      onChange={(e) => setMarkdownInput(e.target.value)}
                    />
                    <div style={{ marginTop: 10 }}>
                      <label className="pc-upload-btn">
                        上傳 .md 檔案
                        <input
                          type="file"
                          accept=".md,.markdown,.txt"
                          style={{ display: 'none' }}
                          onChange={async (e) => {
                            const f = e.target.files?.[0];
                            if (!f) return;
                            setMarkdownInput((await f.text()).slice(0, 12000));
                            e.target.value = '';
                          }}
                        />
                      </label>
                    </div>
                  </div>
                  <div className="pc-paper">
                    <strong className="pc-cap">自動解析提示</strong>
                    <ul className="pc-md-tips">
                      <li>`## 標題` 會轉成一個「階段」</li>
                      <li>`### 標題` 會轉成該階段下的「里程碑」</li>
                      <li>`- 項目` 會轉成主要任務（有 `@名字` 會自動帶入負責人）</li>
                      <li>縮排 `  - 子項目` 會自動保留成下層子任務</li>
                    </ul>
                  </div>
                </div>
              )}

              {goalChangePrompt && (
                <div className="pc-goal-prompt" role="alert">
                  <strong>目標有變動，要保留之前拆好的階段與分工嗎？</strong>
                  <p className="pc-mini">
                    重新拆解會依新目標產生建議的階段、里程碑與 {tasks.length} 項左右任務；若你已經微調了很多工作，可以保留原本清單再進第二步改。
                  </p>
                  <div className="pc-row">
                    <button
                      type="button"
                      className="pc-btn-secondary"
                      onClick={() => void handleStep1Next('keep')}
                    >
                      保留現有清單與分工
                    </button>
                    <button
                      type="button"
                      className="pc-btn-primary"
                      onClick={() => void handleStep1Next('rebuild')}
                    >
                      查看差異並產生草案
                    </button>
                  </div>
                </div>
              )}

              {pendingDraftDiff && (
                <div className="pc-goal-prompt" role="region" aria-label="套用草案前確認" data-testid="planner-draft-diff-panel">
                  <strong>套用草案前先核對變更（不會默默覆蓋你的手動編輯）</strong>
                  <div className="pc-diff-grid">
                    <div>
                      <div className="pc-diff-lbl add">將新增（{pendingDraftDiff.toAddTitles.length}）</div>
                      <ul>
                        {pendingDraftDiff.toAddTitles.slice(0, 6).map((t, i) => (
                          <li key={i}>＋ {t}</li>
                        ))}
                        {pendingDraftDiff.toAddTitles.length === 0 && <li>（無新增項目）</li>}
                      </ul>
                    </div>
                    <div>
                      <div className="pc-diff-lbl keep">將保留（{pendingDraftDiff.toKeepTitles.length}）</div>
                      <ul>
                        {pendingDraftDiff.toKeepTitles.slice(0, 6).map((t, i) => (
                          <li key={i}>✓ {t}（保留原標題與分工）</li>
                        ))}
                      </ul>
                    </div>
                    <div>
                      <div className="pc-diff-lbl over">可能覆蓋項目</div>
                      <ul>
                        {pendingDraftDiff.toOverwriteSummary.length > 0 ? (
                          pendingDraftDiff.toOverwriteSummary.map((s, i) => <li key={i}>↺ {s}</li>)
                        ) : (
                          <li>選擇「只補缺漏項目」時不會覆蓋任何現有任務。</li>
                        )}
                      </ul>
                    </div>
                  </div>
                  <div className="pc-row">
                    <button
                      type="button"
                      className="pc-btn-secondary"
                      onClick={() => void applyDraftDiffChoice('cancel')}
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      className="pc-btn-secondary"
                      data-testid="diff-replace-all-btn"
                      onClick={() => void applyDraftDiffChoice('replace')}
                    >
                      全部改用新草案
                    </button>
                    <button
                      type="button"
                      className="pc-btn-primary"
                      data-testid="diff-merge-missing-btn"
                      onClick={() => void applyDraftDiffChoice('merge')}
                    >
                      只補缺漏項目（保留手動內容）
                    </button>
                  </div>
                </div>
              )}
            </section>
          )}

          {/* ==============================================================
              STEP 02: 工作拆解（三層漸進引導 + 無限層級細拆）
             ============================================================== */}
          {step === 2 && (
            <section aria-label="步驟二：工作拆解" data-testid="step2-wbs-workspace">
              <div className="pc-head-row">
                <div>
                  <h1 className="pc-title">
                    把這件事分成階段、定好里程碑，再拆出具體工作
                  </h1>
                  <p className="pc-intro guide">
                    一個畫面上完成三層思考：左邊先切出「階段」，右上方寫下該階段要看到的「里程碑」，右下方拆出「主要任務」與可無限往下拆的「子任務」。
                  </p>
                </div>
                <div className="pc-wbs-stats">
                  <span>
                    <b>{phases.length}</b> 階段
                  </span>
                  <span>
                    <b>{validMilestones.length}</b> 里程碑
                  </span>
                  <span>
                    <b>{tasks.length}</b> 主要任務
                  </span>
                  <button
                    type="button"
                    className="pc-link"
                    onClick={() => setShowFullWbsOverview((o) => !o)}
                  >
                    {showFullWbsOverview ? '收起全覽樹' : '檢視完整階層樹'}
                  </button>
                </div>
              </div>

              {wbsCoachingTips.length > 0 && guides && (
                <div className="pc-coach-strip guide">
                  <strong className="pc-coach-head">建立專案時可以順便想一下：</strong>
                  <ul>
                    {wbsCoachingTips.slice(0, 3).map((tip, i) => (
                      <li key={i}>{tip}</li>
                    ))}
                  </ul>
                </div>
              )}

              {showFullWbsOverview && (
                <div className="pc-overview-box">
                  <div className="pc-row-between">
                    <strong className="pc-cap">整份工作分解結構（WBS 總覽）</strong>
                    <button
                      type="button"
                      className="pc-link"
                      onClick={() => setShowFullWbsOverview(false)}
                    >
                      關閉
                    </button>
                  </div>
                  <div className="pc-overview-tree">
                    {phases.map((ph, idx) => {
                      const phMiles = milestones.filter((m) => m.ph === ph.id);
                      return (
                        <div key={ph.id} className="pc-ov-ph">
                          <div className="pc-ov-ph-title">
                            <span>{String(idx + 1).padStart(2, '0')}</span>
                            <strong>{ph.name}</strong>
                          </div>
                          {phMiles.map((m) => (
                            <div key={m.id} className="pc-ov-ms">
                              <div className="pc-ov-ms-title">
                                {m.name}
                              </div>
                              {tasks
                                .filter((t) => t.milestone_id === m.id)
                                .map((t, ti) => (
                                  <div key={t.id} className="pc-ov-tk">
                                    <span>{String(ti + 1).padStart(2, '0')}</span> {t.title}
                                  </div>
                                ))}
                            </div>
                          ))}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Split Workspace: 2-1 Left Phase Rail | 2-2 + 2-3 Right Milestone & Recursive Tasks */}
              <div className="pc-wbs-grid">
                {/* 2-1: Left Phase Rail */}
                <aside className="pc-phase-rail" aria-label="2-1 階段規劃">
                  <div className="pc-rail-head">
                    <span className="pc-layer-badge">2-1 先規劃階段</span>
                    <p className="pc-rail-q guide">
                      如果把這個專案從開始到完成分成幾個階段，你覺得會經過哪些過程？
                    </p>
                  </div>

                  <div className="pc-rail-list">
                    {phases.map((ph, idx) => {
                      const isSel = ph.id === selPhaseId;
                      const phMsCount = milestones.filter((m) => m.ph === ph.id).length;
                      const phTaskCount = tasks.filter((t) =>
                        milestones.some((m) => m.ph === ph.id && m.id === t.milestone_id)
                      ).length;
                      return (
                        <div
                          key={ph.id}
                          className={`pc-rail-item${isSel ? ' active' : ''}`}
                        >
                          <button
                            type="button"
                            className="pc-rail-btn"
                            aria-pressed={isSel}
                            data-testid={`step2-phase-btn-${idx}`}
                            onClick={() => setSelPhaseId(ph.id)}
                          >
                            <span className="pc-phase-idx">
                              {String(idx + 1).padStart(2, '0')}
                            </span>
                            <span className="pc-rail-meta">
                              <strong>{ph.name || '未命名階段'}</strong>
                              <small>
                                {phMsCount} 里程碑 · {phTaskCount} 任務
                              </small>
                            </span>
                          </button>
                          <div className="pc-rail-sort">
                            <button
                              type="button"
                              aria-label="階段上移"
                              disabled={idx === 0}
                              onClick={() => handleMovePhase(ph.id, -1)}
                            >
                              <IconUp />
                            </button>
                            <button
                              type="button"
                              aria-label="階段下移"
                              disabled={idx === phases.length - 1}
                              onClick={() => handleMovePhase(ph.id, 1)}
                            >
                              <IconDown />
                            </button>
                          </div>
                        </div>
                      );
                    })}

                    {(directMilestones.length > 0 || phases.length === 0) && (
                      <button
                        type="button"
                        className={`pc-rail-direct${
                          selPhaseId === DIRECT_PH_ID ? ' active' : ''
                        }`}
                        onClick={() => setSelPhaseId(DIRECT_PH_ID)}
                      >
                        未分階段項目（{directMilestones.length} 個里程碑）
                      </button>
                    )}
                  </div>

                  <button
                    type="button"
                    className="pc-add-dashed"
                    data-testid="step2-add-phase"
                    onClick={handleAddPhase}
                  >
                    ＋ 新增階段
                  </button>
                </aside>

                {/* Right Canvas: 2-2 Milestone Definition + 2-3 Unlimited Recursive Task Breakdown */}
                <div className="pc-wbs-canvas">
                  {/* Phase title bar & 2-2 Milestone selector */}
                  <div className="pc-phase-box">
                    <div className="pc-row-between">
                      <span className="pc-layer-badge">2-2 點進階段，建立里程碑</span>
                      {currentPhaseObj && (
                        <button
                          type="button"
                          className="pc-danger-link"
                          onClick={() => handleRemovePhase(currentPhaseObj.id)}
                        >
                          刪除此階段
                        </button>
                      )}
                    </div>

                    {currentPhaseObj && (
                      <div className="pc-phase-edit-row">
                        <input
                          type="text"
                          className="pc-phase-title-inp"
                          aria-label="階段名稱"
                          value={currentPhaseObj.name}
                          placeholder="例如：04 使用者測試"
                          onChange={(e) =>
                            handleUpdatePhase(currentPhaseObj.id, 'name', e.target.value)
                          }
                        />
                        <input
                          type="text"
                          className="pc-phase-goal-inp"
                          aria-label="階段目標說明"
                          value={currentPhaseObj.goal}
                          placeholder="一句話說明這階段在做什麼（選填）"
                          onChange={(e) =>
                            handleUpdatePhase(currentPhaseObj.id, 'goal', e.target.value)
                          }
                        />
                      </div>
                    )}

                    <p className="pc-ms-question guide">
                      你需要看到什麼成果，才會認為「
                      <b>{currentPhaseObj?.name || '這個專案'}</b>」已經完成？
                    </p>

                    {/* Milestone Pills inside Selected Phase */}
                    <div className="pc-ms-tabs">
                      {currentPhaseMilestones.map((ms) => {
                        const isSel = ms.id === selMilestoneId;
                        const cnt = tasks.filter((t) => t.milestone_id === ms.id).length;
                        return (
                          <button
                            key={ms.id}
                            type="button"
                            className={`pc-ms-pill${isSel ? ' active' : ''}`}
                            aria-pressed={isSel}
                            data-testid={`step2-ms-pill-${ms.id}`}
                            onClick={() => setSelMilestoneId(ms.id)}
                          >
                            <span className="pc-ms-dot" aria-hidden="true" />
                            <span className="pc-ms-pill-txt">
                              {ms.name || '未命名里程碑'}
                            </span>
                            <small>{cnt} 任務</small>
                          </button>
                        );
                      })}
                      {ungroupedTasks.length > 0 && (
                        <button
                          type="button"
                          className={`pc-ms-pill${
                            selMilestoneId === UNGROUPED_MS_ID ? ' active' : ''
                          }`}
                          onClick={() => setSelMilestoneId(UNGROUPED_MS_ID)}
                        >
                          <span>未綁定里程碑</span>
                          <small>{ungroupedTasks.length}</small>
                        </button>
                      )}
                      <button
                        type="button"
                        className="pc-ms-add-btn"
                        data-testid="step2-add-milestone"
                        onClick={() => handleAddMilestone(selPhaseId || DIRECT_PH_ID)}
                      >
                        ＋ 新增里程碑
                      </button>
                    </div>

                    {/* Selected Milestone Detail Editor */}
                    {currentMilestoneObj && (
                      <div className="pc-ms-card">
                        <div className="pc-ms-card-top">
                          <span className="pc-ms-dot lg" aria-hidden="true" />
                          <input
                            type="text"
                            className="pc-ms-name-inp"
                            aria-label="里程碑名稱"
                            value={currentMilestoneObj.name}
                            placeholder="例如：完成第一輪封閉測試"
                            onChange={(e) =>
                              handleUpdateMilestone(
                                currentMilestoneObj.id,
                                'name',
                                e.target.value
                              )
                            }
                          />
                          <div className="pc-ms-actions">
                            <button
                              type="button"
                              className="pc-icon-btn"
                              aria-label="里程碑前移"
                              onClick={() =>
                                handleMoveMilestone(currentMilestoneObj.id, -1)
                              }
                            >
                              <IconUp />
                            </button>
                            <button
                              type="button"
                              className="pc-icon-btn"
                              aria-label="里程碑後移"
                              onClick={() =>
                                handleMoveMilestone(currentMilestoneObj.id, 1)
                              }
                            >
                              <IconDown />
                            </button>
                            <button
                              type="button"
                              className="pc-link"
                              onClick={() =>
                                setEditingMsCriteriaId((id) =>
                                  id === currentMilestoneObj.id
                                    ? null
                                    : currentMilestoneObj.id
                                )
                              }
                            >
                              {editingMsCriteriaId === currentMilestoneObj.id
                                ? '收起標準'
                                : currentMilestoneObj.cr
                                  ? '驗收標準 ✓'
                                  : '＋ 驗收標準'}
                            </button>
                            <button
                              type="button"
                              className="pc-icon-btn"
                              aria-label="移除里程碑"
                              onClick={() => handleRemoveMilestone(currentMilestoneObj.id)}
                            >
                              <IconX />
                            </button>
                          </div>
                        </div>

                        {(editingMsCriteriaId === currentMilestoneObj.id ||
                          currentMilestoneObj.cr) && (
                          <div className="pc-ms-criteria-row">
                            <label className="pc-mini">怎樣算達成此里程碑？</label>
                            <input
                              type="text"
                              className="pc-inp sm"
                              value={currentMilestoneObj.cr}
                              placeholder="例如：收齊 5 位玩家試玩回饋表，無嚴重閃退問題"
                              onChange={(e) =>
                                handleUpdateMilestone(
                                  currentMilestoneObj.id,
                                  'cr',
                                  e.target.value
                                )
                              }
                            />
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {/* 2-3: Task Breakdown + Unlimited Depth Tree */}
                  <div className="pc-tasks-box">
                    <div className="pc-row-between">
                      <span className="pc-layer-badge">
                        2-3 往下拆解任務（保留上下層，不限制拆解深度）
                      </span>
                      <span className="pc-mini">
                        {currentMilestoneTasks.length} 項主要任務
                      </span>
                    </div>

                    <div className="pc-teaching-callout guide">
                      <strong>新手自我檢查：</strong>
                      <span>
                        這件事可以直接交給一個人，並且讓他清楚知道要交付什麼嗎？如果還不行，可以再拆小一點。
                      </span>
                    </div>

                    {currentMilestoneTasks.length === 0 ? (
                      <div className="pc-empty-box">
                        {currentMilestoneObj
                          ? `為「${currentMilestoneObj.name}」新增第一項主要任務吧！`
                          : '請先在上方選取或建立一個里程碑，再拆解需要執行的工作。'}
                      </div>
                    ) : (
                      <div className="pc-task-tree-list">
                        {currentMilestoneTasks.map((task, tIdx) => {
                          const tree = getMergedTaskWbsTree(task.id, subtasks, wbsNodes);
                          const isExpanded = Boolean(expandedTaskIds[task.id]);
                          const isSplitting = splittingTaskId === task.id;
                          return (
                            <div
                              key={task.id}
                              className={`pc-main-task-card${isExpanded ? ' expanded' : ''}`}
                              data-testid={`step2-task-${task.id}`}
                            >
                              <div className="pc-main-task-row">
                                <button
                                  type="button"
                                  className="pc-task-exp-btn"
                                  aria-expanded={isExpanded}
                                  data-testid={`step2-expand-task-${task.id}`}
                                  title={
                                    isExpanded
                                      ? '收合子任務'
                                      : tree.length > 0
                                        ? `展開 ${tree.length} 項子任務`
                                        : '展開或新增子任務'
                                  }
                                  onClick={() =>
                                    setExpandedTaskIds((prev) => ({
                                      ...prev,
                                      [task.id]: !isExpanded,
                                    }))
                                  }
                                >
                                  <span>{isExpanded ? '▾' : '▸'}</span>
                                  <small>{String(tIdx + 1).padStart(2, '0')}</small>
                                </button>

                                <input
                                  type="text"
                                  className="pc-task-title-inp"
                                  aria-label="主要任務名稱"
                                  value={task.title}
                                  onChange={(e) => {
                                    const val = e.target.value;
                                    setTasks((prev) =>
                                      prev.map((x) =>
                                        x.id === task.id ? { ...x, title: val } : x
                                      )
                                    );
                                  }}
                                  onBlur={(e) =>
                                    void patchTaskRaw(task, 'title', e.target.value.trim() || task.title)
                                  }
                                />

                                {!isExpanded && tree.length > 0 && (
                                  <button
                                    type="button"
                                    className="pc-sub-count-pill"
                                    onClick={() =>
                                      setExpandedTaskIds((prev) => ({
                                        ...prev,
                                        [task.id]: true,
                                      }))
                                    }
                                  >
                                    {tree.length} 子任務 ▸
                                  </button>
                                )}

                                <div className="pc-task-row-acts">
                                  <button
                                    type="button"
                                    className="pc-chip-btn subtle"
                                    data-testid={`step2-inspect-task-${task.id}`}
                                    onClick={() => openPlannerTaskDrawer(task, '')}
                                  >
                                    詳情
                                  </button>
                                  <button
                                    type="button"
                                    className="pc-chip-btn"
                                    data-testid={`step2-add-sub-${task.id}`}
                                    onClick={() => {
                                      setExpandedTaskIds((prev) => ({
                                        ...prev,
                                        [task.id]: true,
                                      }));
                                    }}
                                  >
                                    ＋ 新增子任務
                                  </button>
                                  <button
                                    type="button"
                                    className="pc-chip-btn subtle"
                                    onClick={() => {
                                      if (isSplitting) {
                                        setSplittingTaskId(null);
                                      } else {
                                        const [sA, sB] = suggestTaskSplitParts(task.title);
                                        setSplitDraftA(sA);
                                        setSplitDraftB(sB);
                                        setSplittingTaskId(task.id);
                                      }
                                    }}
                                  >
                                    {isSplitting ? '收起拆小' : '拆小'}
                                  </button>
                                  <button
                                    type="button"
                                    className="pc-icon-btn"
                                    aria-label={`移除任務 ${task.title}`}
                                    onClick={() => void handleArchiveTask(task.id)}
                                  >
                                    <IconX />
                                  </button>
                                </div>
                              </div>

                              {/* Guided Task Split Box */}
                              {isSplitting && (
                                <div className="pc-split-helper">
                                  <strong>
                                    先做完哪一小步，後面才做得下去？
                                  </strong>
                                  <div className="pc-split-inputs">
                                    <div>
                                      <label className="pc-mini">先做</label>
                                      <input
                                        type="text"
                                        className="pc-inp sm"
                                        value={splitDraftA}
                                        onChange={(e) => setSplitDraftA(e.target.value)}
                                      />
                                    </div>
                                    <div>
                                      <label className="pc-mini">接著做</label>
                                      <input
                                        type="text"
                                        className="pc-inp sm"
                                        value={splitDraftB}
                                        onChange={(e) => setSplitDraftB(e.target.value)}
                                      />
                                    </div>
                                  </div>
                                  <div className="pc-row">
                                    <button
                                      type="button"
                                      className="pc-btn-secondary"
                                      onClick={() => void handleApplyTaskSplit(task, true)}
                                    >
                                      納入「{task.title.slice(0, 12)}」的子任務
                                    </button>
                                    <button
                                      type="button"
                                      className="pc-btn-outline"
                                      onClick={() => void handleApplyTaskSplit(task, false)}
                                    >
                                      獨立拆成兩項主要任務
                                    </button>
                                    <button
                                      type="button"
                                      className="pc-link"
                                      onClick={() => setSplittingTaskId(null)}
                                    >
                                      取消
                                    </button>
                                  </div>
                                </div>
                              )}

                              {/* Expanded Subtasks + Unlimited Nested Tree */}
                              {isExpanded && (
                                <div className="pc-sub-panel">
                                  {tree.length > 0 &&
                                    renderWbsTreeNodes(task.id, tree, 1)}
                                  <div className="pc-add-sub-row">
                                    <input
                                      type="text"
                                      className="pc-inp sm"
                                      value={newSubInputs[task.id] || ''}
                                      placeholder="輸入具體子任務（按 Enter 新增）..."
                                      onChange={(e) =>
                                        setNewSubInputs((prev) => ({
                                          ...prev,
                                          [task.id]: e.target.value,
                                        }))
                                      }
                                      onKeyDown={(e) => {
                                        if (e.key === 'Enter') {
                                          e.preventDefault();
                                          void handleAddLevel1Subtask(task.id);
                                        }
                                      }}
                                    />
                                    <button
                                      type="button"
                                      className="pc-btn-secondary"
                                      onClick={() => void handleAddLevel1Subtask(task.id)}
                                    >
                                      ＋ 新增子任務
                                    </button>
                                  </div>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {/* Add Main Task Bar */}
                    <div className="pc-add-main-task">
                      <input
                        type="text"
                        className="pc-inp"
                        data-testid="step2-new-task-input"
                        value={newTaskTitle}
                        placeholder="新增一項主要任務，例如：招募 5 位測試玩家..."
                        onChange={(e) => setNewTaskTitle(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            void handleAddMainTask();
                          }
                        }}
                      />
                      <button
                        type="button"
                        className="pc-btn-secondary"
                        data-testid="step2-add-task-btn"
                        disabled={!newTaskTitle.trim()}
                        onClick={() => void handleAddMainTask()}
                      >
                        ＋ 新增主要任務
                      </button>
                      <button
                        type="button"
                        className="pc-btn-outline"
                        data-testid="step2-open-create-drawer-btn"
                        onClick={() =>
                          openPlannerCreateDrawer({
                            title: newTaskTitle.trim() || undefined,
                            milestoneId:
                              selMilestoneId && selMilestoneId !== UNGROUPED_MS_ID
                                ? selMilestoneId
                                : undefined,
                          })
                        }
                      >
                        填寫完整任務
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            </section>
          )}

          {/* ==============================================================
              STEP 03: 時程與分工（共用任務清單 55% ／ 甘特圖 45%）
             ============================================================== */}
          {step === 3 && (
            <section aria-label="步驟三：時程與分工" data-testid="step3-assign-workspace">
              <div className="pc-head-row">
                <div>
                  <h1 className="pc-title">誰先開始，什麼時候交給下一位？</h1>
                  <p className="pc-intro guide">
                    左邊預設為任務清單（55%），右邊為互動甘特圖（45%）。可自由拖曳中線調整比例、展開子任務，或直接拉動甘特圖色條尾端修改日期。
                  </p>
                </div>
              </div>

              {/* Controls Toolbar */}
              <div className="pc-assign-bar">
                <div className="pc-assign-group">
                  <label className="pc-mini" htmlFor="pc-step3-dl">
                    專案期限
                  </label>
                  <input
                    id="pc-step3-dl"
                    type="date"
                    className="pc-inp sm"
                    disabled={noDeadline}
                    value={noDeadline ? '' : deadline}
                    onChange={(e) => {
                      setDeadline(e.target.value);
                      setNoDeadline(false);
                    }}
                  />
                  <label className="pc-check">
                    <input
                      type="checkbox"
                      checked={noDeadline}
                      onChange={(e) => setNoDeadline(e.target.checked)}
                    />
                    無固定期限
                  </label>
                  <button
                    type="button"
                    className="pc-btn-outline"
                    onClick={() => void handleAutoDistributeDates()}
                  >
                    依期限自動試排
                  </button>
                </div>

                <div className="pc-assign-group">
                  <button
                    type="button"
                    className="pc-btn-outline"
                    onClick={() => void handleAssignUnassignedToMe()}
                  >
                    未分工的先給我
                  </button>
                  <button
                    type="button"
                    className="pc-btn-secondary"
                    onClick={() => setShowAddMemberForm((s) => !s)}
                  >
                    {showAddMemberForm ? '收起新增成員' : '＋ 新增團隊成員'}
                  </button>
                </div>
              </div>

              {showAddMemberForm && (
                <form className="pc-add-member-form" onSubmit={(e) => void handleAddMemberSubmit(e)}>
                  <input
                    type="text"
                    className="pc-inp sm"
                    value={newMemberName}
                    placeholder="夥伴姓名／暱稱"
                    required
                    onChange={(e) => setNewMemberName(e.target.value)}
                  />
                  <select
                    className="pc-inp sm"
                    aria-label="協作定位"
                    value={newMemberRoleType}
                    onChange={(e) =>
                      setNewMemberRoleType(e.target.value as MemberRoleType)
                    }
                  >
                    <option value="doer">負責做事</option>
                    <option value="partner">配合窗口</option>
                    <option value="approver">驗收確認</option>
                  </select>
                  <input
                    type="text"
                    className="pc-inp sm"
                    value={newMemberSpecialty}
                    placeholder="專業／角色（選填）"
                    onChange={(e) => setNewMemberSpecialty(e.target.value)}
                  />
                  <button type="submit" className="pc-btn-primary">
                    加入團隊
                  </button>
                </form>
              )}

              <SharedWbsGanttSheet
                mode="assign"
                defaultSplit={0.55}
                phases={phases}
                milestones={milestones}
                tasks={tasks}
                subtasks={subtasks}
                wbsNodes={wbsNodes}
                assignees={assignees}
                taskAssignees={taskAssignees}
                dependencies={dependencies}
                taskStates={taskStates}
                memberNicknames={memberNicknames}
                actorMemberId={actorMemberId ?? undefined}
                projectDeadline={effectiveDeadline}
                projectDeadlineLabel={deadlineLabel}
                canEditSchedule
                onPatchTaskField={handlePatchTask}
                onPatchTaskDates={handlePatchTaskDates}
                onPatchMilestoneDate={(msId, dateVal) =>
                  handleUpdateMilestone(msId, 'date', dateVal)
                }
                onSetTaskAssignees={handleSetTaskAssignees}
                onTogglePredecessor={handleTogglePredecessor}
                onRemovePredecessor={handleRemovePredecessor}
                onToggleSubtask={handleToggleSubtaskRecord}
                onToggleWbsNode={handleToggleWbsNode}
                onInspectTask={(task, part) => openPlannerTaskDrawer(task, part ?? '')}
                onEditPhaseStructure={(phId) => {
                  setSelPhaseId(phId);
                  void goToStep(2);
                }}
              />
            </section>
          )}

          {/* ==============================================================
              STEP 04: 規劃預覽（共用任務清單 35% ／ 甘特圖 65% + 新手健檢診斷）
             ============================================================== */}
          {step === 4 && (
            <section aria-label="步驟四：檢查並送出" data-testid="step4-preview-workspace">
              <div className="pc-head-row">
                <div>
                  <h1 className="pc-title">最後檢查：整個計畫準備送出了嗎？</h1>
                  <p className="pc-intro guide">
                    你已經走到最後一步！點選下方任一健檢提醒即可直接在甘特圖修正；確認沒問題後，點擊右上或右下「送出」就能正式開始管理專案。
                  </p>
                </div>
                <div className="pc-wbs-stats">
                  <span>
                    <b>{phases.length}</b> 階段
                  </span>
                  <span>
                    <b>{validMilestones.length}</b> 里程碑
                  </span>
                  <span>
                    <b>{tasks.length}</b> 任務
                  </span>
                  <span>
                    <b>{assignees.length}</b> 成員
                  </span>
                </div>
              </div>

              {/* Planning Health Diagnostics Card */}
              <div
                className={`pc-diag-card${
                  diagnosticReport.issues.length === 0 ? ' clean' : ''
                }`}
                data-testid="step4-diagnostics-panel"
              >
                <div className="pc-row-between">
                  <div>
                    <strong className="pc-cap">
                      {diagnosticReport.issues.length === 0
                        ? '✓ 計畫檢查通過：分工、里程碑與時程皆在掌控內'
                        : `發現 ${diagnosticReport.issues.length} 個可能需要調整的地方（點項目直接定位）`}
                    </strong>
                    <p className="pc-mini">
                      {effectiveDeadline
                        ? `目標交付日 ${formatMD(effectiveDeadline)}`
                        : '專案期限待定'}
                      {diagnosticReport.projectedEndDate
                        ? ` · 依目前排程預計 ${formatMD(
                            diagnosticReport.projectedEndDate
                          )} 完成`
                        : ''}
                    </p>
                  </div>
                  <div className="pc-row">
                    {diagnosticReport.unassignedCount > 0 && (
                      <button
                        type="button"
                        className="pc-btn-secondary"
                        onClick={() => void handleAssignUnassignedToMe()}
                      >
                        未分工的先給我
                      </button>
                    )}
                    <button
                      type="button"
                      className="pc-link"
                      onClick={() => void goToStep(2)}
                    >
                      修改工作拆解
                    </button>
                  </div>
                </div>

                {diagnosticReport.issues.length > 0 && (
                  <div className="pc-diag-list">
                    {diagnosticReport.issues.map((issue) => (
                      <button
                        key={issue.id}
                        type="button"
                        className={`pc-diag-item sev-${issue.severity}${
                          highlightedTaskId &&
                          issue.affectedTaskIds.includes(highlightedTaskId)
                            ? ' active'
                            : ''
                        }`}
                        data-testid={`diag-issue-${issue.id}`}
                        onClick={() => {
                          if (issue.targetTaskId) {
                            setHighlightedTaskId(issue.targetTaskId);
                            setFlaggedTaskIds(new Set(issue.affectedTaskIds));
                          } else if (issue.id === 'missing-milestones') {
                            void goToStep(2);
                          }
                        }}
                      >
                        <span className="pc-diag-dot" aria-hidden="true">
                          {issue.severity === 'error'
                            ? '!'
                            : issue.severity === 'warn'
                              ? '▲'
                              : 'i'}
                        </span>
                        <span className="pc-diag-txt">
                          <strong>{issue.title}</strong>
                          <small>{issue.detail}</small>
                        </span>
                        {issue.targetTaskId && (
                          <span className="pc-diag-jump">定位任務 →</span>
                        )}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <SharedWbsGanttSheet
                mode="preview"
                defaultSplit={0.42}
                phases={phases}
                milestones={milestones}
                tasks={tasks}
                subtasks={subtasks}
                wbsNodes={wbsNodes}
                assignees={assignees}
                taskAssignees={taskAssignees}
                dependencies={dependencies}
                taskStates={taskStates}
                memberNicknames={memberNicknames}
                actorMemberId={actorMemberId ?? undefined}
                projectDeadline={effectiveDeadline}
                projectDeadlineLabel={deadlineLabel}
                canEditSchedule
                highlightedTaskId={highlightedTaskId}
                flaggedTaskIds={flaggedTaskIds}
                onPatchTaskField={handlePatchTask}
                onPatchTaskDates={handlePatchTaskDates}
                onPatchMilestoneDate={(msId, dateVal) =>
                  handleUpdateMilestone(msId, 'date', dateVal)
                }
                onSetTaskAssignees={handleSetTaskAssignees}
                onToggleSubtask={handleToggleSubtaskRecord}
                onToggleWbsNode={handleToggleWbsNode}
                onInspectTask={(task, part) => openPlannerTaskDrawer(task, part ?? '')}
                onEditPhaseStructure={(phId) => {
                  setSelPhaseId(phId);
                  void goToStep(2);
                }}
              />
            </section>
          )}
        </div>

        {/* Sticky Bottom Footer Actions */}
        <footer className="pc-bottom">
          <div className="pc-bottom-l">
            <button
              type="button"
              className="pc-link"
              data-testid="plan-save-draft-btn"
              disabled={saving}
              onClick={() => void saveProjectMeta({ labelPrefix: '草稿已儲存' })}
            >
              儲存草稿
            </button>
            <span className="pc-mini">
              {step === 1
                ? '完成第 1 步（1/4）：先寫下成果與期限，接下來就能拆工作'
                : step === 2
                  ? `完成第 2 步（2/4）：已有 ${phases.length} 階段 · ${tasks.length} 任務，下一步排時程與分工`
                  : step === 3
                    ? '第 3 步（3/4）：排好誰做與截止日 → 下一步就是最後檢查並送出'
                    : '第 4 步（4/4・最後一步）：確認無誤即可點右側送出開始執行'}
            </span>
          </div>

          <div className="pc-bottom-r">
            {step > 1 && (
              <button
                type="button"
                className="pc-btn-outline"
                disabled={saving || generatingWbs}
                onClick={() => void goToStep(step - 1)}
              >
                ← 上一步
              </button>
            )}

            {step === 1 && (
              <button
                type="button"
                className="pc-btn-primary"
                data-testid="plan-next-btn"
                disabled={saving || generatingWbs}
                onClick={() => void handleStep1Next()}
              >
                {generatingWbs
                  ? '正在拆解階段與任務...'
                  : '下一步：工作拆解 (2/4) →'}
              </button>
            )}

            {step === 2 && (
              <button
                type="button"
                className="pc-btn-primary"
                data-testid="plan-next-btn"
                disabled={saving}
                onClick={() => void goToStep(3)}
              >
                下一步：時程與分工 (3/4) →
              </button>
            )}

            {step === 3 && (
              <button
                type="button"
                className="pc-btn-primary"
                data-testid="plan-next-btn"
                disabled={saving}
                onClick={() => void goToStep(4)}
              >
                下一步：最後檢查並送出 (4/4) →
              </button>
            )}

            {step === 4 && (
              <button
                type="button"
                className="pc-btn-primary"
                data-testid="plan-finish-btn"
                disabled={saving}
                onClick={() => void handleFinishPlan()}
              >
                {planned ? '確認送出・儲存並返回主頁 ✓' : '確認送出・開始執行專案 ✓'}
              </button>
            )}
          </div>
        </footer>
      </div>

      {pendingCascade && (
        <CascadeRescheduleModal
          impact={pendingCascade.impact}
          saving={saving}
          onConfirm={(selected) => void handleConfirmCascade(selected)}
          onOnlyTrigger={async () => {
            await patchTaskRaw(
              pendingCascade.task,
              pendingCascade.field,
              pendingCascade.value
            );
            setPendingCascade(null);
            markSaved(planned ? '草稿暫存' : '已儲存');
          }}
          onCancel={() => setPendingCascade(null)}
        />
      )}

      {(drawerMode === 'create' || (drawerMode === 'edit' && drawerTaskId)) && (() => {
        const activeDrawerTask =
          drawerMode === 'create'
            ? null
            : tasks.find((t) => t.id === drawerTaskId) ?? null;
        if (drawerMode === 'edit' && !activeDrawerTask) return null;
        const activeIdx = activeDrawerTask
          ? Math.max(0, tasks.findIndex((t) => t.id === activeDrawerTask.id))
          : tasks.length;
        return (
          <TaskInspectorDrawer
            mode={drawerMode === 'create' ? 'create' : 'edit'}
            task={activeDrawerTask}
            taskIndex={activeIdx}
            subtasks={
              activeDrawerTask
                ? subtasks.filter((s) => s.task_id === activeDrawerTask.id)
                : []
            }
            assignees={assignees}
            taskAssignees={taskAssignees}
            dependencies={dependencies}
            allTasks={tasks}
            phases={phases}
            milestones={validMilestones}
            taskStates={taskStates}
            memberRoles={memberRoles}
            memberNicknames={memberNicknames}
            actorMemberId={actorMemberId ?? undefined}
            isPm
            isPlanMode
            today={today}
            initialPart={drawerPart}
            initialContext={drawerCreateCtx}
            onClose={closePlannerDrawer}
            onSaveTaskDraft={handlePlannerSaveDrawerDraft}
            onCancelTask={handlePlannerCancelTask}
            onTrashTask={handlePlannerTrashTask}
            onRestoreTask={handlePlannerRestoreTask}
            onToggleSubtask={(st) => void handleToggleSubtaskRecord(st)}
            onAddSubtask={async (tid, title) => {
              await handleAddLevel1Subtask(tid, title);
              return true;
            }}
            onSelectTask={(tid, part = '') => {
              const found = tasks.find((t) => t.id === tid);
              if (found) openPlannerTaskDrawer(found, part);
            }}
          />
        );
      })()}
    </div>
  );
}
