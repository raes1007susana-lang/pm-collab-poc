'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { CascadeRescheduleModal } from '@/components/CascadeRescheduleModal';
import { GanttChart } from '@/components/GanttChart';
import { MultiAssigneePicker } from '@/components/MultiAssigneePicker';
import {
  IconChev,
  IconDown,
  IconLeft,
  IconUp,
  IconX,
} from '@/components/Icons';
import { avatarColorFor, formatMD } from '@/lib/dates';
import {
  computeCascadeImpact,
  getPredecessorReadiness,
  getValidMilestones,
  pruneDependencies,
  wouldCreateCycle,
  type CascadeImpactResult,
  type ImpactedTaskItem,
} from '@/lib/dependencies';
import {
  formatTaskAssignees,
  getTaskAssigneeIds,
  type AssigneeOption,
  type MemberRoleType,
  type PlanMilestone,
  type PlanPhase,
  type ProjectRecord,
  type ProjectSnapshot,
  type TaskRecord,
} from '@/lib/types';
import type {
  GeneratedWbsDraft,
  ProjectTemplateType,
  ReverseStakeholderInput,
} from '@/lib/wbs-generator';

const STEPS: Array<{ label: string; title: string; hint: string }> = [
  {
    label: '專案定義',
    title: '你想完成什麼專案？',
    hint: '可直接使用下方「反向拆解／匯入 Markdown」一鍵產生草案，或手動填寫專案定義。',
  },
  {
    label: '階段規劃',
    title: '這個專案分成哪些階段？',
    hint: '把專案分成幾個大段，例如 MVP 1.0',
  },
  {
    label: '里程碑',
    title: '每個階段要達成什麼成果？',
    hint: '寫下可驗收的成果，例如遊戲介紹網頁上線',
  },
  {
    label: '主要任務',
    title: '達成這些成果需要哪些主要任務？',
    hint: '把成果拆成可指派的工作，例如畫網頁線框圖',
  },
  {
    label: '時程與分工',
    title: '安排時程與分工',
    hint: '設定團隊成員、任務起訖日與前置任務，調整任務日期不會改動專案 Deadline。',
  },
  {
    label: '規劃預覽',
    title: '確認規劃',
    hint: '確認結構與甘特圖時程，按「完成規劃」即可進入專案主頁。',
  },
];

const UNGROUPED_MS_ID = '__ungrouped__';
const DIRECT_PH_ID = '__direct_project__';

function makeLocalId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

interface ProjectPlannerProps {
  projectId: string | null; // null when creating a brand-new project at /plan/new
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
  const initialStepParam = Number(searchParams.get('step') || '1');
  const clampedInitialStep =
    Number.isInteger(initialStepParam) && initialStepParam >= 1 && initialStepParam <= 6
      ? initialStepParam
      : 1;

  const [step, setStep] = useState<number>(projectId ? clampedInitialStep : 1);
  const [loading, setLoading] = useState<boolean>(Boolean(projectId));
  const [saving, setSaving] = useState(false);
  const [savedLabel, setSavedLabel] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [finishMissing, setFinishMissing] = useState<{
    needMilestone: boolean;
    needTask: boolean;
  } | null>(null);

  // Project definition fields (Step 1)
  const [activeProjectId, setActiveProjectId] = useState<string | null>(projectId);
  const [planned, setPlanned] = useState(false);
  const [name, setName] = useState('');
  const [purpose, setPurpose] = useState('');
  const [scopeIn, setScopeIn] = useState('');
  const [scopeOut, setScopeOut] = useState('');
  const [deliverable, setDeliverable] = useState('');
  const [deadline, setDeadline] = useState('');
  const [noDeadline, setNoDeadline] = useState(false);
  const [deadlineLabel, setDeadlineLabel] = useState('Deadline');

  // Reverse WBS & Markdown Importer state (Step 1)
  const [step1Mode, setStep1Mode] = useState<'reverse' | 'markdown' | 'manual'>(
    projectId ? 'manual' : 'reverse'
  );
  const [reverseOpen, setReverseOpen] = useState<boolean>(!projectId);
  const [projectType, setProjectType] = useState<ProjectTemplateType>('pilot');
  const [reverseStakeholders, setReverseStakeholders] = useState<ReverseStakeholderInput[]>([]);
  const [revStName, setRevStName] = useState('');
  const [revStRole, setRevStRole] = useState<MemberRoleType>('doer');
  const [revStSpec, setRevStSpec] = useState('');
  const [markdownInput, setMarkdownInput] = useState('');
  const [generatingWbs, setGeneratingWbs] = useState(false);
  const [applyingWbs, setApplyingWbs] = useState(false);
  const [generatedWbsResult, setGeneratedWbsResult] = useState<{
    mode: 'ai' | 'markdown' | 'template';
    draft: GeneratedWbsDraft;
  } | null>(null);

  // Plan structure (Steps 2–3, plus dependencies, multi-assignees & memberRoles)
  const [phases, setPhases] = useState<PlanPhase[]>([]);
  const [milestones, setMilestones] = useState<PlanMilestone[]>([]);
  const [dependencies, setDependencies] = useState<Record<string, string[]>>({});
  const [taskAssignees, setTaskAssignees] = useState<Record<string, string[]>>({});
  const [memberRoles, setMemberRoles] = useState<Record<string, MemberRoleType>>({});
  const [openPredPickerId, setOpenPredPickerId] = useState<string | null>(null);
  const [extraOpen, setExtraOpen] = useState<Record<string, boolean>>({});
  const [treeClosed, setTreeClosed] = useState<Record<string, boolean>>({});

  // Real DB tasks & team members (Steps 4–6)
  const [tasks, setTasks] = useState<TaskRecord[]>([]);
  const [assignees, setAssignees] = useState<AssigneeOption[]>([]);

  // Selection state for split panels
  const [selPh3, setSelPh3] = useState<string>(DIRECT_PH_ID);
  const [selMs4, setSelMs4] = useState<string>(UNGROUPED_MS_ID);
  const [newTaskMsId, setNewTaskMsId] = useState<string>(UNGROUPED_MS_ID);
  const [selPh5, setSelPh5] = useState<string>(DIRECT_PH_ID);

  // Inputs for adding task (Step 4) & collapsible member form (Step 5)
  const [newTaskName, setNewTaskName] = useState('');
  const [showAddMemberForm, setShowAddMemberForm] = useState(false);
  const [newMemberName, setNewMemberName] = useState('');
  const [newMemberSpecialty, setNewMemberSpecialty] = useState('');

  // Cascade reschedule modal state (Step 5)
  const [pendingCascade, setPendingCascade] =
    useState<PendingCascadeContext | null>(null);

  const hydrateFromSnapshot = useCallback((snap: ProjectSnapshot) => {
    const p: ProjectRecord = snap.project;
    setActiveProjectId(p.id);
    setPlanned(p.planned);
    setName(p.name);
    setPurpose(p.purpose || '');
    setScopeIn(p.scope_in || '');
    setScopeOut(p.scope_out || '');
    setDeliverable(p.deliverable || '');
    setDeadline(p.deadline || '');
    setNoDeadline(!p.deadline);
    setDeadlineLabel(p.deadline_label || 'Deadline');
    setPhases(p.plan_json?.phases ?? []);
    setMilestones(p.plan_json?.milestones ?? []);
    setDependencies(p.plan_json?.dependencies ?? {});
    setTaskAssignees(p.plan_json?.taskAssignees ?? {});
    setMemberRoles(p.plan_json?.memberRoles ?? {});
    if (
      p.plan_json?.projectType === 'pilot' ||
      p.plan_json?.projectType === 'launch' ||
      p.plan_json?.projectType === 'event' ||
      p.plan_json?.projectType === 'ops' ||
      p.plan_json?.projectType === 'custom'
    ) {
      setProjectType(p.plan_json.projectType);
    }
    setTasks(snap.tasks ?? []);
    setAssignees(snap.assignees ?? []);
  }, []);

  const loadExistingProject = useCallback(
    async (pid: string) => {
      setLoading(true);
      setErrorMsg('');
      try {
        const res = await fetch(`/api/projects/${pid}`, { cache: 'no-store' });
        if (res.status === 401 || res.status === 403) {
          setErrorMsg('請先以專案 PM 帳號登入後再進行專案規劃。');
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

  const phaseIdSet = useMemo(() => new Set(phases.map((p) => p.id)), [phases]);
  const directMilestones = useMemo(
    () => milestones.filter((m) => !m.ph || !phaseIdSet.has(m.ph)),
    [milestones, phaseIdSet]
  );
  const validMilestones = useMemo(
    () => getValidMilestones(milestones),
    [milestones]
  );
  const orderedMilestones = useMemo(
    () => [
      ...phases.flatMap((ph) => milestones.filter((m) => m.ph === ph.id)),
      ...directMilestones,
    ],
    [phases, milestones, directMilestones]
  );

  // Keep split panel selections valid across phase/milestone additions & deletions
  const ungroupedCount = tasks.filter(
    (t) => !t.milestone_id || !milestones.some((m) => m.id === t.milestone_id)
  ).length;

  useEffect(() => {
    if (phases.length > 0) {
      const validSel3 =
        phases.some((x) => x.id === selPh3) ||
        (selPh3 === DIRECT_PH_ID && directMilestones.length > 0);
      if (!validSel3) {
        setSelPh3(phases[0].id);
      }
    } else if (selPh3 !== DIRECT_PH_ID) {
      setSelPh3(DIRECT_PH_ID);
    }

    if (phases.length > 0) {
      const validSel5 =
        phases.some((x) => x.id === selPh5) ||
        (selPh5 === DIRECT_PH_ID && directMilestones.length > 0) ||
        (selPh5 === UNGROUPED_MS_ID && ungroupedCount > 0);
      if (!validSel5) {
        setSelPh5(phases[0].id);
      }
    } else if (directMilestones.length > 0) {
      const validSel5 =
        selPh5 === DIRECT_PH_ID ||
        (selPh5 === UNGROUPED_MS_ID && ungroupedCount > 0);
      if (!validSel5) {
        setSelPh5(DIRECT_PH_ID);
      }
    } else if (selPh5 !== UNGROUPED_MS_ID) {
      setSelPh5(UNGROUPED_MS_ID);
    }

    if (selMs4 !== UNGROUPED_MS_ID) {
      if (
        orderedMilestones.length > 0 &&
        !orderedMilestones.some((m) => m.id === selMs4)
      ) {
        setSelMs4(orderedMilestones[0].id);
        setNewTaskMsId(orderedMilestones[0].id);
      } else if (orderedMilestones.length === 0) {
        setSelMs4(UNGROUPED_MS_ID);
        setNewTaskMsId(UNGROUPED_MS_ID);
      }
    } else if (
      orderedMilestones.length > 0 &&
      tasks.length === 0 &&
      step === 4
    ) {
      // Auto-select first milestone when entering Step 4 with no tasks yet
      setSelMs4(orderedMilestones[0].id);
      setNewTaskMsId(orderedMilestones[0].id);
    }
  }, [
    phases,
    directMilestones.length,
    orderedMilestones,
    selPh3,
    selMs4,
    selPh5,
    tasks.length,
    ungroupedCount,
    step,
  ]);

  // Clear finish validation banner once requirements are satisfied
  useEffect(() => {
    if (!finishMissing) return;
    const stillNeedMs = validMilestones.length === 0;
    const stillNeedTask = tasks.length === 0;
    if (!stillNeedMs && !stillNeedTask) {
      setFinishMissing(null);
    }
  }, [finishMissing, validMilestones.length, tasks.length]);

  const markSaved = (prefix = '已儲存') => {
    const d = new Date();
    setSavedLabel(
      `${prefix} ${String(d.getHours()).padStart(2, '0')}:${String(
        d.getMinutes()
      ).padStart(2, '0')}`
    );
  };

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
    projectType?: ProjectTemplateType;
    planned?: boolean;
    noDeadline?: boolean;
    deadline?: string;
    labelPrefix?: string;
  }): Promise<string | null> {
    const trimmedName = (overrides?.name ?? name).trim();
    if (!trimmedName) {
      setErrorMsg('請先填寫專案名稱。');
      return null;
    }

    const effNoDl = overrides?.noDeadline ?? noDeadline;
    const effDl = effNoDl ? null : (overrides?.deadline ?? deadline).trim() || null;
    const effPhases = overrides?.phases ?? phases;
    const effMiles = overrides?.milestones ?? milestones;
    const effDeps = overrides?.dependencies ?? dependencies;
    const effTaskAssignees = overrides?.taskAssignees ?? taskAssignees;
    const effMemberRoles = overrides?.memberRoles ?? memberRoles;
    const effProjectType = overrides?.projectType ?? projectType;
    const effPlanned = overrides?.planned ?? planned;

    setSaving(true);
    setErrorMsg('');

    try {
      const planJsonPayload = {
        phases: effPhases,
        milestones: effMiles,
        dependencies: effDeps,
        taskAssignees: effTaskAssignees,
        memberRoles: effMemberRoles,
        projectType: effProjectType,
      };

      if (!activeProjectId) {
        const res = await fetch('/api/projects', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: trimmedName,
            purpose: overrides?.purpose ?? purpose,
            scopeIn: overrides?.scopeIn ?? scopeIn,
            scopeOut: overrides?.scopeOut ?? scopeOut,
            deliverable: overrides?.deliverable ?? deliverable,
            deadline: effDl,
            deadlineLabel: deadlineLabel.trim() || 'Deadline',
            planned: effPlanned,
            planJson: planJsonPayload,
          }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          project?: ProjectRecord;
          error?: string;
        };
        if (!res.ok || !data.project) {
          setErrorMsg(data.error || '建立專案失敗');
          return null;
        }
        setActiveProjectId(data.project.id);
        markSaved(overrides?.labelPrefix ?? '已儲存草稿');
        return data.project.id;
      }

      const res = await fetch(`/api/projects/${activeProjectId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: trimmedName,
          purpose: overrides?.purpose ?? purpose,
          scopeIn: overrides?.scopeIn ?? scopeIn,
          scopeOut: overrides?.scopeOut ?? scopeOut,
          deliverable: overrides?.deliverable ?? deliverable,
          deadline: effDl,
          deadlineLabel: deadlineLabel.trim() || 'Deadline',
          planned: effPlanned,
          planJson: planJsonPayload,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
      };
      if (!res.ok) {
        setErrorMsg(data.error || '儲存專案規劃失敗');
        return null;
      }
      markSaved(overrides?.labelPrefix ?? '已儲存');
      return activeProjectId;
    } catch {
      setErrorMsg('網路錯誤，儲存失敗。');
      return null;
    } finally {
      setSaving(false);
    }
  }

  function handleAddReverseStakeholder() {
    const cleanName = revStName.trim();
    if (!cleanName) return;
    setReverseStakeholders((prev) => [
      ...prev.filter((x) => x.name !== cleanName),
      { name: cleanName, roleType: revStRole, specialty: revStSpec.trim() },
    ]);
    setRevStName('');
    setRevStSpec('');
  }

  async function handleMarkdownFileUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    setMarkdownInput(text.slice(0, 12000));
    e.target.value = '';
  }

  async function handleGenerateWbsDraft() {
    setGeneratingWbs(true);
    setErrorMsg('');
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
          markdownContent: step1Mode === 'markdown' ? markdownInput : '',
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        mode?: 'ai' | 'markdown' | 'template';
        draft?: GeneratedWbsDraft;
        error?: string;
      };
      if (!res.ok || !data.ok || !data.draft) {
        setErrorMsg(data.error || '產生草案失敗，請檢查輸入內容。');
        return;
      }
      setGeneratedWbsResult({ mode: data.mode || 'template', draft: data.draft });
    } catch {
      setErrorMsg('網路錯誤，無法產生 WBS 草案。');
    } finally {
      setGeneratingWbs(false);
    }
  }

  async function handleApplyWbsDraft(options?: { goHome?: boolean }) {
    if (!generatedWbsResult) return;
    const goHome = Boolean(options?.goHome);
    const draft = generatedWbsResult.draft;
    setApplyingWbs(true);
    setErrorMsg('');

    try {
      const resolvedName = (draft.projectName.trim() || name.trim() || '新專案').slice(0, 120);
      const resolvedPurpose = purpose.trim() || draft.purpose;
      const resolvedDeliverable = deliverable.trim() || draft.deliverable;
      const resolvedScopeIn = scopeIn.trim() || draft.scopeIn;
      const resolvedScopeOut = scopeOut.trim() || draft.scopeOut;

      setName(resolvedName);
      setPurpose(resolvedPurpose);
      setDeliverable(resolvedDeliverable);
      setScopeIn(resolvedScopeIn);
      setScopeOut(resolvedScopeOut);

      // 1. Build phases & milestones with stable local IDs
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
          ph: phaseKeyToId.get(m.phaseKey) || '',
          name: m.name,
          date: m.date || '',
          st: 'plan',
          expect: '',
          cr: m.criteria || '',
          records: [],
        };
      });

      const pid = await saveProjectMeta({
        name: resolvedName,
        purpose: resolvedPurpose,
        deliverable: resolvedDeliverable,
        scopeIn: resolvedScopeIn,
        scopeOut: resolvedScopeOut,
        phases: newPhases,
        milestones: newMilestones,
        projectType: draft.projectType,
        labelPrefix: '已建立草案',
      });
      if (!pid) return;

      // 2. Ensure stakeholders exist as project members & record their 3-type roles
      const currentAssignees = [...assignees];
      const nextMemberRoles: Record<string, MemberRoleType> = { ...memberRoles };
      const nameToMemberId = new Map<string, string>();
      for (const a of currentAssignees) {
        nameToMemberId.set(a.display_name, a.id);
      }

      for (const st of reverseStakeholders) {
        const existingId = nameToMemberId.get(st.name);
        if (existingId) {
          nextMemberRoles[existingId] = st.roleType;
          continue;
        }
        const mRes = await fetch(`/api/projects/${pid}/members`, {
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
          nameToMemberId.set(mData.member.display_name, mData.member.id);
          nextMemberRoles[mData.member.id] = st.roleType;
        }
      }

      // 3. Create tasks & subtasks in DB, mapping keys to real UUIDs
      const createdTasks: TaskRecord[] = [...tasks];
      const taskKeyToId = new Map<string, string>();
      const nextTaskAssignees: Record<string, string[]> = { ...taskAssignees };

      for (const tk of draft.tasks) {
        const msId = msKeyToId.get(tk.milestoneKey) ?? null;
        const matchedMemberIds = tk.assigneeNames
          .map((nm) => nameToMemberId.get(nm))
          .filter((id): id is string => Boolean(id));
        const primaryAssigneeId = matchedMemberIds[0] ?? null;

        const tRes = await fetch(`/api/projects/${pid}/tasks`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: tk.title,
            milestoneId: msId,
            assigneeMemberId: primaryAssigneeId,
            startDate: tk.startDate || null,
            dueDate: tk.dueDate || null,
            initialSubtaskTitle: tk.subtasks[0] || '',
          }),
        });
        const tData = (await tRes.json().catch(() => ({}))) as {
          task?: TaskRecord;
        };
        if (tRes.ok && tData.task) {
          createdTasks.push(tData.task);
          taskKeyToId.set(tk.key, tData.task.id);
          if (matchedMemberIds.length > 0) {
            nextTaskAssignees[tData.task.id] = matchedMemberIds;
          }
          for (const subTitle of tk.subtasks.slice(1)) {
            await fetch(`/api/projects/${pid}/tasks/${tData.task.id}/subtasks`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                title: subTitle,
                clientRequestId: makeLocalId('sub'),
              }),
            });
          }
        }
      }

      // 4. Wire dependencies using real task IDs
      const nextDeps: Record<string, string[]> = { ...dependencies };
      for (const tk of draft.tasks) {
        const realId = taskKeyToId.get(tk.key);
        if (!realId) continue;
        const realPreds = tk.predecessorKeys
          .map((pk) => taskKeyToId.get(pk))
          .filter((id): id is string => Boolean(id) && id !== realId);
        if (realPreds.length > 0) {
          nextDeps[realId] = realPreds;
        }
      }

      setPhases(newPhases);
      setMilestones(newMilestones);
      setAssignees(currentAssignees);
      setTasks(createdTasks);
      setTaskAssignees(nextTaskAssignees);
      setDependencies(nextDeps);
      setMemberRoles(nextMemberRoles);

      await saveProjectMeta({
        name: resolvedName,
        purpose: resolvedPurpose,
        deliverable: resolvedDeliverable,
        scopeIn: resolvedScopeIn,
        scopeOut: resolvedScopeOut,
        planned: goHome ? true : undefined,
        phases: newPhases,
        milestones: newMilestones,
        dependencies: nextDeps,
        taskAssignees: nextTaskAssignees,
        memberRoles: nextMemberRoles,
        projectType: draft.projectType,
        labelPrefix: goHome ? '已完成快速開案' : '已套用草案',
      });

      setGeneratedWbsResult(null);
      setReverseOpen(false);
      if (goHome) {
        router.push(`/project/${pid}`);
        return;
      }
      if (!projectId) {
        router.replace(`/project/${pid}/plan?step=5`);
      }
      setStep(5);
      window.scrollTo({ top: 0 });
    } finally {
      setApplyingWbs(false);
    }
  }

  async function goToStep(targetStep: number) {
    if (targetStep > 1 && !name.trim()) {
      setErrorMsg('請先填寫專案名稱再繼續。');
      return;
    }
    const savedId = await saveProjectMeta({ labelPrefix: '已儲存草稿' });
    if (!savedId) return;

    if (!projectId) {
      router.replace(`/project/${savedId}/plan?step=${targetStep}`);
      setStep(targetStep);
      return;
    }

    setStep(Math.min(6, Math.max(1, targetStep)));
    window.scrollTo({ top: 0 });
  }

  async function handleSaveDraft() {
    const savedId = await saveProjectMeta({ labelPrefix: '草稿已儲存' });
    if (!savedId) return;
    if (!projectId) {
      router.replace(`/project/${savedId}/plan?step=${step}`);
    }
  }

  async function handleFinishPlan() {
    const needMilestone = validMilestones.length === 0;
    const needTask = tasks.length === 0;
    if (needMilestone || needTask) {
      setFinishMissing({ needMilestone, needTask });
      setErrorMsg('');
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }

    setFinishMissing(null);
    const savedId = await saveProjectMeta({
      planned: true,
      milestones: validMilestones,
      labelPrefix: '已完成規劃',
    });
    if (!savedId) return;
    router.push(`/project/${savedId}`);
  }

  // Step 2: Phase helpers
  function addPhase() {
    const nextPh: PlanPhase = {
      id: makeLocalId('ph'),
      name: '',
      goal: '',
      s: '',
      e: '',
    };
    setPhases((prev) => [...prev, nextPh]);
  }

  function updatePhase(id: string, field: keyof PlanPhase, val: string) {
    setPhases((prev) =>
      prev.map((x) => (x.id === id ? { ...x, [field]: val } : x))
    );
  }

  function movePhase(id: string, dir: -1 | 1) {
    setPhases((prev) => {
      const i = prev.findIndex((x) => x.id === id);
      const j = i + dir;
      if (i < 0 || j < 0 || j >= prev.length) return prev;
      const copy = prev.slice();
      [copy[i], copy[j]] = [copy[j], copy[i]];
      return copy;
    });
  }

  function removePhase(id: string) {
    setPhases((prev) => prev.filter((x) => x.id !== id));
    // Reassign milestones in deleted phase to direct project milestones instead of losing them
    setMilestones((prev) =>
      prev.map((m) => (m.ph === id ? { ...m, ph: '' } : m))
    );
  }

  // Step 3: Milestone helpers
  function addMilestone(phId: string) {
    const nextMs: PlanMilestone = {
      id: makeLocalId('ms'),
      ph: phId === DIRECT_PH_ID ? '' : phId,
      name: '',
      date: '',
      st: 'plan',
      expect: '',
      cr: '',
      records: [],
    };
    setMilestones((prev) => [...prev, nextMs]);
  }

  function updateMilestone(id: string, field: keyof PlanMilestone, val: string) {
    setMilestones((prev) =>
      prev.map((m) => (m.id === id ? { ...m, [field]: val } : m))
    );
  }

  function removeMilestone(id: string) {
    setMilestones((prev) => prev.filter((m) => m.id !== id));
  }

  // Step 4: Real DB task creation & removal
  async function handleAddTask(milestoneId: string | null) {
    const title = newTaskName.trim();
    if (!title) return;

    const pid = activeProjectId || (await saveProjectMeta());
    if (!pid) return;

    const resolvedMsId =
      milestoneId && milestoneId !== UNGROUPED_MS_ID ? milestoneId : null;

    setSaving(true);
    setErrorMsg('');
    try {
      const res = await fetch(`/api/projects/${pid}/tasks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title,
          milestoneId: resolvedMsId,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        task?: TaskRecord;
        error?: string;
      };
      if (!res.ok || !data.task) {
        setErrorMsg(data.error || '新增任務失敗');
        return;
      }
      setTasks((prev) => [...prev, data.task!]);
      setNewTaskName('');
      // Switch active left-nav selection to the chosen milestone so user sees the newly created task immediately
      setSelMs4(resolvedMsId ?? UNGROUPED_MS_ID);
      markSaved();
    } finally {
      setSaving(false);
    }
  }

  async function patchTaskRaw(
    task: TaskRecord,
    field:
      | 'title'
      | 'start_date'
      | 'due_date'
      | 'assignee_member_id'
      | 'milestone_id',
    value: string
  ): Promise<TaskRecord | null> {
    if (!activeProjectId) return null;
    const expectedVersion =
      field === 'title'
        ? task.title_version
        : field === 'start_date'
          ? task.start_date_version
          : field === 'due_date'
            ? task.due_date_version
            : field === 'assignee_member_id'
              ? task.assignee_version
              : 1;

    const res = await fetch(
      `/api/projects/${activeProjectId}/tasks/${task.id}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          field,
          expectedVersion,
          value: value === '' ? null : value,
        }),
      }
    );
    const data = (await res.json().catch(() => ({}))) as {
      task?: TaskRecord;
      current_task?: TaskRecord;
      error?: string;
    };
    if (res.status === 409 && data.current_task) {
      setTasks((prev) =>
        prev.map((t) => (t.id === task.id ? data.current_task! : t))
      );
      setErrorMsg('該欄位剛被更新，已同步為最新版本，請再次確認。');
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
    field:
      | 'title'
      | 'start_date'
      | 'due_date'
      | 'assignee_member_id'
      | 'milestone_id',
    value: string
  ) {
    if (!activeProjectId) return;

    // Check finish-to-start dependency impact when changing start_date or due_date
    if (field === 'due_date' || field === 'start_date') {
      const nextStart =
        field === 'start_date' ? value || null : task.start_date;
      const nextDue = field === 'due_date' ? value || null : task.due_date;
      const effDeadline = noDeadline ? null : deadline.trim() || null;

      const impact = computeCascadeImpact({
        changedTaskId: task.id,
        newStartDate: nextStart,
        newDueDate: nextDue,
        tasks,
        dependencies,
        milestones: validMilestones,
        projectDeadline: effDeadline,
        projectDeadlineLabel: deadlineLabel.trim() || 'Deadline',
        assigneeMap,
        taskAssignees,
      });

      if (impact && impact.impactedTasks.length > 0) {
        setPendingCascade({ task, field, value, impact });
        return;
      }
    }

    setSaving(true);
    setErrorMsg('');
    try {
      const updated = await patchTaskRaw(task, field, value);
      if (updated) markSaved();
    } finally {
      setSaving(false);
    }
  }

  async function handleConfirmCascade(selectedItems: ImpactedTaskItem[]) {
    if (!pendingCascade) return;
    const { task, field, value } = pendingCascade;
    setSaving(true);
    setErrorMsg('');
    try {
      await patchTaskRaw(task, field, value);
      for (const item of selectedItems) {
        const curTask = tasks.find((t) => t.id === item.taskId);
        if (!curTask) continue;
        const afterStart = await patchTaskRaw(
          curTask,
          'start_date',
          item.newStartDate
        );
        const taskForDue = afterStart ?? curTask;
        await patchTaskRaw(taskForDue, 'due_date', item.newDueDate);
      }
      setPendingCascade(null);
      markSaved(
        selectedItems.length > 0
          ? `已同步順延 ${selectedItems.length} 項任務`
          : '已儲存'
      );
    } finally {
      setSaving(false);
    }
  }

  async function handleCascadeOnlyTrigger() {
    if (!pendingCascade) return;
    const { task, field, value } = pendingCascade;
    setSaving(true);
    setErrorMsg('');
    try {
      await patchTaskRaw(task, field, value);
      setPendingCascade(null);
      markSaved();
    } finally {
      setSaving(false);
    }
  }

  async function handleTogglePredecessor(taskId: string, predId: string) {
    const current = dependencies[taskId] ?? [];
    const nextDeps = { ...dependencies };
    if (current.includes(predId)) {
      const filtered = current.filter((id) => id !== predId);
      if (filtered.length === 0) {
        delete nextDeps[taskId];
      } else {
        nextDeps[taskId] = filtered;
      }
    } else {
      if (wouldCreateCycle(taskId, predId, dependencies)) {
        setErrorMsg('不能設定此前置任務，否則會造成循環依賴。');
        return;
      }
      nextDeps[taskId] = [...current, predId];
    }
    setDependencies(nextDeps);
    await saveProjectMeta({ dependencies: nextDeps });
  }

  async function handleRemovePredecessor(taskId: string, predId: string) {
    const current = dependencies[taskId] ?? [];
    const filtered = current.filter((id) => id !== predId);
    const nextDeps = { ...dependencies };
    if (filtered.length === 0) {
      delete nextDeps[taskId];
    } else {
      nextDeps[taskId] = filtered;
    }
    setDependencies(nextDeps);
    await saveProjectMeta({ dependencies: nextDeps });
  }

  async function handleSetTaskAssignees(
    task: TaskRecord,
    nextMemberIds: string[]
  ) {
    const nextMap = { ...taskAssignees, [task.id]: nextMemberIds };
    setTaskAssignees(nextMap);

    const primaryId = nextMemberIds[0] ?? '';
    setSaving(true);
    setErrorMsg('');
    try {
      if ((task.assignee_member_id ?? '') !== primaryId) {
        await patchTaskRaw(task, 'assignee_member_id', primaryId);
      }
      await saveProjectMeta({ taskAssignees: nextMap });
    } finally {
      setSaving(false);
    }
  }

  async function handleArchiveTask(taskId: string) {
    if (!activeProjectId) return;
    setSaving(true);
    setErrorMsg('');
    try {
      const res = await fetch(
        `/api/projects/${activeProjectId}/tasks/${taskId}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ archive: true }),
        }
      );
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        setErrorMsg(err.error || '移除任務失敗');
        return;
      }
      const nextTasks = tasks.filter((t) => t.id !== taskId);
      setTasks(nextTasks);
      const nextDeps = pruneDependencies(
        dependencies,
        new Set(nextTasks.map((t) => t.id))
      );
      const nextAssignees = { ...taskAssignees };
      const hadAssigneeEntry = Object.prototype.hasOwnProperty.call(
        nextAssignees,
        taskId
      );
      delete nextAssignees[taskId];

      if (
        JSON.stringify(nextDeps) !== JSON.stringify(dependencies) ||
        hadAssigneeEntry
      ) {
        setDependencies(nextDeps);
        setTaskAssignees(nextAssignees);
        await saveProjectMeta({
          dependencies: nextDeps,
          taskAssignees: nextAssignees,
        });
      } else {
        markSaved();
      }
    } finally {
      setSaving(false);
    }
  }

  // Step 5: Add team member
  async function handleAddMember(e: React.FormEvent) {
    e.preventDefault();
    const displayName = newMemberName.trim();
    if (!displayName) return;

    const pid = activeProjectId || (await saveProjectMeta());
    if (!pid) return;

    setSaving(true);
    setErrorMsg('');
    try {
      const res = await fetch(`/api/projects/${pid}/members`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          displayName,
          specialty: newMemberSpecialty.trim(),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        member?: AssigneeOption;
        error?: string;
      };
      if (!res.ok || !data.member) {
        setErrorMsg(data.error || '加入成員失敗');
        return;
      }
      setAssignees((prev) => [...prev, data.member!]);
      setNewMemberName('');
      setNewMemberSpecialty('');
      markSaved();
    } finally {
      setSaving(false);
    }
  }

  const stepFilled = (n: number): boolean => {
    if (n === 1) return Boolean(name.trim());
    if (n === 2) return phases.some((x) => x.name.trim());
    if (n === 3) return validMilestones.length > 0;
    if (n === 4) return tasks.length > 0;
    if (n === 5)
      return (
        tasks.some(
          (t) =>
            t.start_date ||
            t.due_date ||
            getTaskAssigneeIds(t, taskAssignees).length > 0
        ) ||
        phases.some((x) => x.s || x.e) ||
        milestones.some((m) => m.date) ||
        Object.keys(dependencies).length > 0
      );
    if (n === 6) return planned;
    return false;
  };

  const milestoneIdSet = useMemo(
    () => new Set(milestones.map((m) => m.id)),
    [milestones]
  );
  const ungroupedTasks = useMemo(
    () =>
      tasks.filter(
        (t) => !t.milestone_id || !milestoneIdSet.has(t.milestone_id)
      ),
    [tasks, milestoneIdSet]
  );
  const assigneeMap = useMemo(
    () => new Map(assignees.map((a) => [a.id, a.display_name])),
    [assignees]
  );
  const taskTitleMap = useMemo(
    () => new Map(tasks.map((t) => [t.id, t.title])),
    [tasks]
  );

  if (loading) {
    return (
      <div className="lst">
        <p style={{ color: 'var(--ink3)' }}>載入專案規劃...</p>
      </div>
    );
  }

  const effectiveDeadline = noDeadline ? null : deadline.trim() || null;

  // Reusable Step 5 task schedule row with Multi-Assignee & Multi-Predecessor controls
  const renderStep5TaskList = (list: TaskRecord[]) => (
    <>
      <div className="thd">
        <span>主要任務</span>
        <span>負責人（可複選）</span>
        <span>開始日期</span>
        <span>結束日期／期限</span>
      </div>
      {list.map((t) => {
        const bad = Boolean(
          t.start_date && t.due_date && t.start_date > t.due_date
        );
        const selectedAssigneeIds = getTaskAssigneeIds(t, taskAssignees);
        const currentPredIds = (dependencies[t.id] ?? []).filter((pid) =>
          taskTitleMap.has(pid)
        );
        const currentPredSet = new Set(currentPredIds);
        const otherTasks = tasks.filter((other) => other.id !== t.id);
        const isPredOpen = openPredPickerId === t.id;
        const readiness = getPredecessorReadiness(t.id, tasks, dependencies);

        return (
          <div
            key={t.id}
            className="trow-block"
            data-testid={`plan-task-row-${t.id}`}
          >
            <div className="trow">
              <span className="tn">{t.title}</span>
              <MultiAssigneePicker
                taskId={t.id}
                assignees={assignees}
                selectedIds={selectedAssigneeIds}
                disabled={saving}
                testIdPrefix="plan-task-assignee"
                onChange={(nextIds) => void handleSetTaskAssignees(t, nextIds)}
              />
              <input
                className="fi sm"
                type="date"
                data-testid={`plan-task-start-${t.id}`}
                value={t.start_date ?? ''}
                onChange={(e) =>
                  void handlePatchTask(t, 'start_date', e.target.value)
                }
              />
              <input
                className="fi sm"
                type="date"
                data-testid={`plan-task-due-${t.id}`}
                value={t.due_date ?? ''}
                onChange={(e) =>
                  void handlePatchTask(t, 'due_date', e.target.value)
                }
              />
              {bad && <span className="warn">結束日期早於開始日期</span>}
            </div>

            <div className="tdep-area">
              <div className="tdep-row">
                <span className="tdep-lbl">前置任務</span>
                <div className="tdep-chips">
                  {currentPredIds.length === 0 ? (
                    <span className="tdep-none">無前置任務</span>
                  ) : (
                    currentPredIds.map((pid) => (
                      <span
                        key={pid}
                        className="tdep-chip"
                        data-testid={`plan-task-pred-chip-${t.id}-${pid}`}
                      >
                        <span>{taskTitleMap.get(pid)}</span>
                        <button
                          type="button"
                          className="tdep-chip-x"
                          data-testid={`plan-task-pred-remove-${t.id}-${pid}`}
                          aria-label={`移除前置任務 ${taskTitleMap.get(pid)}`}
                          onClick={() => void handleRemovePredecessor(t.id, pid)}
                        >
                          ×
                        </button>
                      </span>
                    ))
                  )}
                </div>
                {otherTasks.length > 0 && (
                  <button
                    type="button"
                    className="tdep-toggle-btn"
                    data-testid={`plan-task-pred-toggle-${t.id}`}
                    aria-expanded={isPredOpen}
                    onClick={() =>
                      setOpenPredPickerId((prev) => (prev === t.id ? null : t.id))
                    }
                  >
                    {isPredOpen
                      ? '完成選擇'
                      : currentPredIds.length > 0
                        ? `調整前置（${currentPredIds.length}）`
                        : '＋ 選擇前置任務'}
                  </button>
                )}
                {readiness.latestEndDate && (
                  <span className="tdep-meta">
                    最晚前置日 {formatMD(readiness.latestEndDate)}
                  </span>
                )}
              </div>

              {isPredOpen && otherTasks.length > 0 && (
                <div
                  className="tdep-panel"
                  data-testid={`plan-task-pred-panel-${t.id}`}
                >
                  <div className="tdep-panel-hint">
                    勾選前置任務（可複選；所有前置都完成後，此任務才具備開始條件）：
                  </div>
                  <div className="tdep-check-list">
                    {otherTasks.map((other) => {
                      const checked = currentPredSet.has(other.id);
                      const createsCycle =
                        !checked &&
                        wouldCreateCycle(t.id, other.id, dependencies);
                      return (
                        <label
                          key={other.id}
                          className={`tdep-check-item ${
                            checked ? 'checked' : ''
                          } ${createsCycle ? 'disabled' : ''}`}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={createsCycle || saving}
                            data-testid={`plan-task-pred-check-${t.id}-${other.id}`}
                            onChange={() =>
                              void handleTogglePredecessor(t.id, other.id)
                            }
                          />
                          <span className="tdep-check-title">{other.title}</span>
                          {other.due_date && (
                            <span className="tdep-check-dt">
                              {formatMD(other.due_date)}
                            </span>
                          )}
                          {createsCycle && (
                            <span className="tdep-cycle-tag">會造成循環依賴</span>
                          )}
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          </div>
        );
      })}
    </>
  );

  // Reusable milestone list renderer for Step 3 (works for both a phase and direct project milestones)
  const renderMilestoneEditorList = (phId: string, list: PlanMilestone[]) => (
    <>
      <div style={{ marginTop: 14 }}>
        {list.length === 0 && (
          <p className="hint">
            還沒有里程碑。寫下這個階段或專案要驗收的具體成果。
          </p>
        )}
        {list.map((m, mIdx) => (
          <div key={m.id}>
            <div className="irow">
              <i className="dia" aria-hidden="true" />
              <input
                className="fi"
                data-testid={`milestone-name-${mIdx}`}
                value={m.name}
                onChange={(e) => updateMilestone(m.id, 'name', e.target.value)}
                placeholder="要達成的成果，例如：遊戲介紹網頁上線"
                autoComplete="off"
              />
              <button
                className="more"
                type="button"
                onClick={() =>
                  setExtraOpen((prev) => ({
                    ...prev,
                    [m.id]: !prev[m.id],
                  }))
                }
              >
                {m.cr ? '驗收標準 ✓' : '＋ 驗收標準'}
              </button>
              <button
                className="ib"
                type="button"
                aria-label="刪除里程碑"
                onClick={() => removeMilestone(m.id)}
              >
                <IconX />
              </button>
            </div>
            {extraOpen[m.id] && (
              <div className="extra">
                <input
                  className="fi sm"
                  value={m.cr}
                  onChange={(e) => updateMilestone(m.id, 'cr', e.target.value)}
                  placeholder="怎樣算達成（選填）"
                  autoComplete="off"
                />
              </div>
            )}
          </div>
        ))}
      </div>
      <button
        className="add"
        type="button"
        data-testid="plan-add-milestone"
        onClick={() => addMilestone(phId)}
      >
        ＋ 新增里程碑
      </button>
    </>
  );

  return (
    <div data-testid="project-planner-page">
      {/* Top sticky bar + 6-step bar */}
      <header className="top">
        <div className="topin">
          <Link href="/" className="back">
            <IconLeft />
            我的專案
          </Link>
          {activeProjectId && planned && (
            <Link href={`/project/${activeProjectId}`} className="back">
              返回專案主頁
            </Link>
          )}
          <div className="ttl">
            專案規劃｜<b>{name.trim() || '未命名專案'}</b>
          </div>
          <span className="saved" aria-live="polite" data-testid="plan-saved-label">
            {saving ? '儲存中...' : savedLabel}
          </span>
        </div>

        {/* 6-Step Progress Bar:
            目前步驟 = 深藍 #01497C + 粗體
            已填步驟 = 淺藍 #A9D6E5 + ✓
            待填步驟 = 淺灰 */}
        <nav className="steps" aria-label="規劃步驟">
          {STEPS.map((stInfo, i) => {
            const n = i + 1;
            const isCur = n === step;
            const isFilled = !isCur && stepFilled(n);
            const stateClass = isCur ? 'cur' : isFilled ? 'done' : 'pending';
            return (
              <button
                key={n}
                type="button"
                className={`st ${stateClass}`}
                data-testid={`plan-step-${n}`}
                data-step-state={stateClass}
                aria-current={isCur ? 'step' : undefined}
                disabled={!name.trim() && n > 1}
                onClick={() => void goToStep(n)}
              >
                <i />
                <span className="st-lbl">
                  <em className="st-badge" aria-hidden="true">
                    {isFilled ? '✓' : n}
                  </em>
                  <span className="st-txt">{stInfo.label}</span>
                </span>
              </button>
            );
          })}
        </nav>
      </header>

      <main className={`stage${step <= 2 ? ' narrow' : ''}`}>
        {errorMsg && (
          <p className="flash fx" style={{ marginTop: 0, marginBottom: 18 }}>
            {errorMsg}
          </p>
        )}

        {finishMissing && (
          <div
            className="finish-alert"
            role="alert"
            data-testid="finish-validation-error"
          >
            <div className="finish-alert-title">
              尚無法完成規劃，請先補齊必填步驟：
            </div>
            <ul className="finish-alert-list">
              {finishMissing.needMilestone && (
                <li>
                  缺少<strong>里程碑</strong>：請回到<strong>第 3 步「里程碑」</strong>
                  新增至少 1 個有效里程碑。
                </li>
              )}
              {finishMissing.needTask && (
                <li>
                  缺少<strong>主要任務</strong>：請回到<strong>第 4 步「主要任務」</strong>
                  新增至少 1 項主要任務。
                </li>
              )}
            </ul>
            <div className="finish-alert-actions">
              {finishMissing.needMilestone && (
                <button
                  type="button"
                  className="btn dark"
                  data-testid="goto-fix-step-3"
                  style={{ minHeight: 36, fontSize: 14, padding: '4px 16px' }}
                  onClick={() => {
                    setFinishMissing(null);
                    setStep(3);
                  }}
                >
                  回到第 3 步補里程碑
                </button>
              )}
              {finishMissing.needTask && (
                <button
                  type="button"
                  className="btn dark"
                  data-testid="goto-fix-step-4"
                  style={{ minHeight: 36, fontSize: 14, padding: '4px 16px' }}
                  onClick={() => {
                    setFinishMissing(null);
                    setStep(4);
                  }}
                >
                  回到第 4 步補主要任務
                </button>
              )}
            </div>
          </div>
        )}

        {/* STEP 1: 新手 3 步快速開案 / Markdown 匯入 / 完整手動規劃分流 */}
        {step === 1 && (
          <div>
            <div className="qhead">
              <div>
                <h1 className="q">先說明最後要交什麼，再拆出第一件事</h1>
                <p className="qs">
                  第一次帶專案不用先填完複雜表格；選一種最適合你現在狀態的開始方式即可。
                </p>
              </div>
            </div>

            <div className="step1-mode-tabs" role="tablist" aria-label="建立專案方式">
              <button
                type="button"
                role="tab"
                aria-selected={step1Mode === 'reverse'}
                data-testid="step1-tab-reverse"
                className={`step1-mode-tab ${step1Mode === 'reverse' ? 'on' : ''}`}
                onClick={() => {
                  setStep1Mode('reverse');
                  setReverseOpen(true);
                }}
              >
                從成果倒推（新手推薦）
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={step1Mode === 'markdown'}
                data-testid="step1-tab-markdown"
                className={`step1-mode-tab ${step1Mode === 'markdown' ? 'on' : ''}`}
                onClick={() => {
                  setStep1Mode('markdown');
                  setReverseOpen(true);
                }}
              >
                貼上會議紀錄 Markdown
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={step1Mode === 'manual'}
                data-testid="step1-tab-manual"
                className={`step1-mode-tab ${step1Mode === 'manual' ? 'on' : ''}`}
                onClick={() => {
                  setStep1Mode('manual');
                  setReverseOpen(false);
                }}
              >
                自己填完整規劃（6 步）
              </button>
            </div>

            {(step1Mode === 'reverse' || step1Mode === 'markdown') && (
              <div className="sheet rev-wbs-card" data-testid="reverse-wbs-panel">
                {step1Mode === 'reverse' ? (
                  <>
                    <div className="rev-wbs-grid">
                      <div>
                        <label className="lbl" htmlFor="rev-del" style={{ marginTop: 0 }}>
                          1. 最後要交出什麼成果？
                        </label>
                        <input
                          id="rev-del"
                          className="fi sm"
                          data-testid="rev-deliverable-input"
                          value={deliverable}
                          onChange={(e) => setDeliverable(e.target.value)}
                          placeholder="例如：找 5 位玩家完成桌遊試玩，交出回饋摘要"
                        />
                      </div>
                      <div>
                        <label className="lbl" htmlFor="rev-dl" style={{ marginTop: 0 }}>
                          2. 哪天要用？（選填）
                        </label>
                        <input
                          id="rev-dl"
                          type="date"
                          className="fi sm"
                          data-testid="rev-deadline-input"
                          value={noDeadline ? '' : deadline}
                          disabled={noDeadline}
                          onChange={(e) => setDeadline(e.target.value)}
                        />
                      </div>
                    </div>

                    <label className="lbl">3. 這是什麼類型的小專案？</label>
                    <div className="rev-type-pills" role="group" aria-label="專案類型">
                      {(
                        [
                          ['pilot', '流程導入 / 試跑 Pilot'],
                          ['launch', '產品 / 網頁上線'],
                          ['event', '試玩 / 活動 / 訓練'],
                          ['ops', '行政 SOP / 採購核銷'],
                          ['custom', '一般專案'],
                        ] as Array<[ProjectTemplateType, string]>
                      ).map(([val, label]) => (
                        <button
                          key={val}
                          type="button"
                          className={`rev-type-btn ${projectType === val ? 'on' : ''}`}
                          onClick={() => setProjectType(val)}
                        >
                          {label}
                        </button>
                      ))}
                    </div>

                    <div className="rev-wbs-actions" style={{ marginTop: 18 }}>
                      <button
                        type="button"
                        className="btn dark"
                        data-testid="generate-wbs-draft-btn"
                        disabled={generatingWbs || applyingWbs}
                        onClick={() => void handleGenerateWbsDraft()}
                      >
                        {generatingWbs ? '正在幫你拆解...' : '先幫我拆成幾件事 →'}
                      </button>
                    </div>

                    <details className="rev-stakeholder-fold">
                      <summary>
                        進階選填：先加入參與夥伴（區分誰做事 / 誰配合 / 誰驗收）
                        {reverseStakeholders.length > 0 ? `（已加 ${reverseStakeholders.length} 位）` : ''}
                      </summary>
                      <p className="rev-role-hint">
                        小專案預設由 <strong>PM 自己</strong> 擔任里程碑驗收確認人；若已經確定窗口或執行者，可先加入排進草案。
                      </p>
                      <div className="rev-stakeholder-form">
                        <input
                          className="fi sm"
                          data-testid="rev-stakeholder-name"
                          value={revStName}
                          onChange={(e) => setRevStName(e.target.value)}
                          placeholder="姓名或窗口（如 Miki）"
                        />
                        <select
                          className="fi sm"
                          data-testid="rev-stakeholder-role"
                          value={revStRole}
                          onChange={(e) => setRevStRole(e.target.value as MemberRoleType)}
                        >
                          <option value="doer">做事的人（執行）</option>
                          <option value="partner">配合的人（窗口／廠商）</option>
                          <option value="approver">驗收的人（PM／主管）</option>
                        </select>
                        <input
                          className="fi sm"
                          value={revStSpec}
                          onChange={(e) => setRevStSpec(e.target.value)}
                          placeholder="部門／專業（選填）"
                        />
                        <button
                          type="button"
                          className="btn"
                          data-testid="rev-stakeholder-add"
                          style={{ minHeight: 38, padding: '4px 16px', fontSize: 13.5, whiteSpace: 'nowrap' }}
                          onClick={handleAddReverseStakeholder}
                        >
                          ＋ 加入
                        </button>
                      </div>

                      {reverseStakeholders.length > 0 && (
                        <div className="rev-stakeholder-chips">
                          {reverseStakeholders.map((st) => (
                            <span key={st.name} className="rev-st-chip">
                              <strong>{st.name}</strong>
                              <em>
                                {st.roleType === 'doer'
                                  ? '做事'
                                  : st.roleType === 'partner'
                                    ? '配合'
                                    : '驗收'}
                              </em>
                              {st.specialty && <span>· {st.specialty}</span>}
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
                    </details>
                  </>
                ) : (
                  <>
                    <div className="rev-md-head" style={{ marginTop: 0 }}>
                      <label className="lbl" htmlFor="rev-md" style={{ margin: 0 }}>
                        貼上會議紀錄、專案筆記或上傳 .md 檔案
                      </label>
                      <label className="rev-md-upload">
                        <input
                          type="file"
                          accept=".md,.markdown,.txt"
                          onChange={(e) => void handleMarkdownFileUpload(e)}
                          style={{ display: 'none' }}
                        />
                        上傳 .md 檔案
                      </label>
                    </div>
                    <textarea
                      id="rev-md"
                      className="fi rev-md-textarea"
                      data-testid="rev-markdown-input"
                      value={markdownInput}
                      onChange={(e) => setMarkdownInput(e.target.value)}
                      placeholder={`可貼上會議紀錄或簡單清單，例如：\n# 桌遊試玩與回饋整理\n## 階段一：邀約人選\n### 玩家名單確認 (1/10)\n- [ ] 找齊 5 位玩家並確認場次 @Miki\n- [ ] 準備試玩記錄表 (1/12)\n## 階段二：執行與回饋\n### 完成回饋摘要 (1/17)\n- [ ] 執行試玩並彙整回饋摘要`}
                    />
                    <div className="rev-wbs-actions">
                      <button
                        type="button"
                        className="btn dark"
                        data-testid="generate-wbs-draft-btn"
                        disabled={generatingWbs || applyingWbs}
                        onClick={() => void handleGenerateWbsDraft()}
                      >
                        {generatingWbs ? '正在解析 Markdown...' : '從 Markdown 產生可修改草案 →'}
                      </button>
                    </div>
                  </>
                )}

                {generatedWbsResult && (
                  <div className="rev-preview-box" data-testid="generated-wbs-preview">
                    <div className="rev-preview-head">
                      <div style={{ flex: 1, minWidth: 220 }}>
                        <span className="rev-mode-pill">
                          {generatedWbsResult.mode === 'ai'
                            ? 'AI 智慧拆解'
                            : generatedWbsResult.mode === 'markdown'
                              ? 'Markdown 結構化解析'
                              : '反向拆解草案（可直接編輯名稱）'}
                        </span>
                        <input
                          className="fi sm"
                          aria-label="暫擬專案名稱"
                          value={generatedWbsResult.draft.projectName}
                          onChange={(e) => {
                            const nextTitle = e.target.value;
                            setName(nextTitle);
                            setGeneratedWbsResult((prev) =>
                              prev
                                ? {
                                    ...prev,
                                    draft: { ...prev.draft, projectName: nextTitle },
                                  }
                                : null
                            );
                          }}
                          style={{ marginTop: 6, fontWeight: 700, fontSize: 16 }}
                        />
                      </div>
                      <div className="rev-apply-actions">
                        <button
                          type="button"
                          className="btn dark"
                          data-testid="apply-wbs-go-home-btn"
                          disabled={applyingWbs}
                          onClick={() => void handleApplyWbsDraft({ goHome: true })}
                        >
                          {applyingWbs ? '建立中...' : '建立並立即開始交辦 →'}
                        </button>
                        <button
                          type="button"
                          className="btn"
                          data-testid="apply-wbs-draft-btn"
                          disabled={applyingWbs}
                          onClick={() => void handleApplyWbsDraft({ goHome: false })}
                        >
                          進階微調時程（步驟 5）
                        </button>
                      </div>
                    </div>

                    {(generatedWbsResult.draft.missingQuestions ?? []).length > 0 && (
                      <div className="rev-missing-box" data-testid="wbs-missing-questions">
                        <strong>先檢查還缺的條件（補上更不易漏事）：</strong>
                        <ul>
                          {generatedWbsResult.draft.missingQuestions!.map((qText, i) => (
                            <li key={i}>{qText}</li>
                          ))}
                        </ul>
                      </div>
                    )}

                    {(generatedWbsResult.draft.dateWarnings ?? []).length > 0 && (
                      <div className="rev-date-warn-box" data-testid="wbs-date-warnings">
                        <strong>已自動校正日期邏輯：</strong>
                        <ul>
                          {generatedWbsResult.draft.dateWarnings!.map((wText, i) => (
                            <li key={i}>{wText}</li>
                          ))}
                        </ul>
                      </div>
                    )}

                    <ul className="rev-preview-notes">
                      {generatedWbsResult.draft.notes.map((n, idx) => (
                        <li key={idx}>{n}</li>
                      ))}
                    </ul>

                    <div className="rev-preview-tree">
                      {generatedWbsResult.draft.milestones.map((ms) => {
                        const msTasks = generatedWbsResult.draft.tasks.filter(
                          (t) => t.milestoneKey === ms.key
                        );
                        return (
                          <div key={ms.key} className="rev-prev-ms">
                            <div className="rev-prev-ms-head">
                              <i className="dia" aria-hidden="true" />
                              <strong>{ms.name}</strong>
                              <span>目標 {formatMD(ms.date)}</span>
                            </div>
                            <ul>
                              {msTasks.map((tk) => (
                                <li key={tk.key}>
                                  <input
                                    className="fi sm rev-prev-tk-edit"
                                    aria-label={`編輯建議任務 ${tk.title}`}
                                    value={tk.title}
                                    onChange={(e) => {
                                      const val = e.target.value;
                                      setGeneratedWbsResult((prev) =>
                                        prev
                                          ? {
                                              ...prev,
                                              draft: {
                                                ...prev.draft,
                                                tasks: prev.draft.tasks.map((item) =>
                                                  item.key === tk.key
                                                    ? { ...item, title: val }
                                                    : item
                                                ),
                                              },
                                            }
                                          : null
                                      );
                                    }}
                                  />
                                  <span className="rev-prev-tk-meta">
                                    {tk.assigneeNames.length > 0
                                      ? `${tk.assigneeNames.join('、')} · `
                                      : ''}
                                    {formatMD(tk.startDate)}–{formatMD(tk.dueDate)}
                                  </span>
                                </li>
                              ))}
                            </ul>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            )}

            {step1Mode === 'manual' && (
              <div className="sheet">
                <label className="lbl" htmlFor="p-name" style={{ marginTop: 0 }}>
                  專案名稱 *
                </label>
                <input
                  className="fi"
                  id="p-name"
                  data-testid="plan-project-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="例如：創投遊戲開發"
                  autoComplete="off"
                />

                <label className="lbl" htmlFor="p-purpose">
                  專案目的
                </label>
                <textarea
                  className="fi"
                  id="p-purpose"
                  data-testid="plan-project-purpose"
                  value={purpose}
                  onChange={(e) => setPurpose(e.target.value)}
                  placeholder="這個專案要達成什麼？"
                />

                <div className="two">
                  <div>
                    <label className="lbl" htmlFor="p-in">
                      Scope：包含
                    </label>
                    <textarea
                      className="fi"
                      id="p-in"
                      value={scopeIn}
                      onChange={(e) => setScopeIn(e.target.value)}
                      placeholder="這次會做的範圍"
                    />
                  </div>
                  <div>
                    <label className="lbl" htmlFor="p-out">
                      Scope：不包含
                    </label>
                    <textarea
                      className="fi"
                      id="p-out"
                      value={scopeOut}
                      onChange={(e) => setScopeOut(e.target.value)}
                      placeholder="這次不做的範圍"
                    />
                  </div>
                </div>

                <label className="lbl" htmlFor="p-del">
                  最終交付成果
                </label>
                <input
                  className="fi"
                  id="p-del"
                  value={deliverable}
                  onChange={(e) => setDeliverable(e.target.value)}
                  placeholder="專案結束時要交出什麼"
                  autoComplete="off"
                />

                <label className="lbl" htmlFor="p-dl">
                  專案 Deadline（獨立標線，不受單筆任務日期影響）
                </label>
                <div className="dlrow">
                  <input
                    className="fi"
                    type="date"
                    id="p-dl"
                    data-testid="plan-project-deadline"
                    value={noDeadline ? '' : deadline}
                    disabled={noDeadline}
                    onChange={(e) => setDeadline(e.target.value)}
                    style={{ width: 200 }}
                  />
                  <input
                    className="fi sm"
                    data-testid="plan-deadline-label"
                    value={deadlineLabel}
                    disabled={noDeadline}
                    onChange={(e) => setDeadlineLabel(e.target.value)}
                    placeholder="標記名稱（例如 Pitch Day）"
                    style={{ width: 180 }}
                  />
                  <label className="chk">
                    <input
                      type="checkbox"
                      data-testid="plan-no-deadline"
                      checked={noDeadline}
                      onChange={(e) => {
                        setNoDeadline(e.target.checked);
                        if (e.target.checked) setDeadline('');
                      }}
                    />
                    無固定期限
                  </label>
                </div>
              </div>
            )}
          </div>
        )}

        {/* STEP 2: 階段規劃（可略過） */}
        {step === 2 && (
          <div>
            <div className="qhead">
              <div>
                <h1 className="q">{STEPS[1].title}</h1>
                <p className="qs" data-testid="step-2-hint">
                  {STEPS[1].hint}
                </p>
              </div>
              <button
                type="button"
                className="btn"
                data-testid="plan-skip-step-2"
                onClick={() => void goToStep(3)}
                style={{ minHeight: 38, fontSize: 14, padding: '4px 16px' }}
              >
                略過階段，直接設里程碑 →
              </button>
            </div>
            <div className="sheet">
              {phases.length === 0 && (
                <p className="hint" style={{ margin: '0 0 10px' }}>
                  階段為選填。如果專案規模較單純，可以直接按右上角「略過階段」或下方「下一步」，直接建立里程碑。
                </p>
              )}
              {phases.map((ph, idx) => (
                <div key={ph.id} className="lrow">
                  <span className="num">{String(idx + 1).padStart(2, '0')}</span>
                  <input
                    className="fi"
                    data-testid={`phase-name-${idx}`}
                    value={ph.name}
                    onChange={(e) => updatePhase(ph.id, 'name', e.target.value)}
                    placeholder="階段名稱，例如：MVP 1.0"
                    autoComplete="off"
                  />
                  <input
                    className="fi goal"
                    value={ph.goal}
                    onChange={(e) => updatePhase(ph.id, 'goal', e.target.value)}
                    placeholder="大方向（選填）"
                    autoComplete="off"
                  />
                  <span className="acts">
                    <button
                      className="ib"
                      type="button"
                      disabled={idx === 0}
                      aria-label="上移"
                      onClick={() => movePhase(ph.id, -1)}
                    >
                      <IconUp />
                    </button>
                    <button
                      className="ib"
                      type="button"
                      disabled={idx === phases.length - 1}
                      aria-label="下移"
                      onClick={() => movePhase(ph.id, 1)}
                    >
                      <IconDown />
                    </button>
                    <button
                      className="ib"
                      type="button"
                      aria-label="刪除階段"
                      onClick={() => removePhase(ph.id)}
                    >
                      <IconX />
                    </button>
                  </span>
                </div>
              ))}
              <button
                className="add"
                type="button"
                data-testid="plan-add-phase"
                onClick={addPhase}
              >
                ＋ 新增階段
              </button>
            </div>
          </div>
        )}

        {/* STEP 3: 里程碑（必填；略過階段後仍可直接於專案下新增） */}
        {step === 3 && (
          <div>
            <div className="qhead">
              <div>
                <h1 className="q">{STEPS[2].title}</h1>
                <p className="qs" data-testid="step-3-hint">
                  {STEPS[2].hint}
                </p>
              </div>
              <span className="req-badge">必填（完成規劃前至少 1 個）</span>
            </div>

            {phases.length === 0 ? (
              <div className="sheet" data-testid="direct-milestone-sheet">
                <div className="ctx">專案里程碑（未分階段）</div>
                <h2 className="ctxh">{name.trim() || '本專案'}</h2>
                <p className="ctxg">
                  已略過階段規劃，你可以直接在專案下新增可驗收的里程碑；之後有需要仍可回第 2 步補上階段。
                </p>
                {renderMilestoneEditorList(DIRECT_PH_ID, directMilestones)}
              </div>
            ) : (
              <div className="split">
                <nav className="nav" aria-label="階段">
                  {phases.map((ph) => {
                    const count = milestones.filter((m) => m.ph === ph.id).length;
                    return (
                      <button
                        key={ph.id}
                        type="button"
                        className={`nv ${ph.id === selPh3 ? 'on' : ''}`}
                        onClick={() => setSelPh3(ph.id)}
                      >
                        <span className="t">{ph.name || '未命名階段'}</span>
                        <span className="c">{count ? `${count} 個` : '—'}</span>
                      </button>
                    );
                  })}
                  {directMilestones.length > 0 && (
                    <button
                      type="button"
                      className={`nv ${selPh3 === DIRECT_PH_ID ? 'on' : ''}`}
                      onClick={() => setSelPh3(DIRECT_PH_ID)}
                    >
                      <span className="t">專案直屬里程碑</span>
                      <span className="c">{directMilestones.length} 個</span>
                    </button>
                  )}
                </nav>

                {selPh3 === DIRECT_PH_ID ? (
                  <div className="sheet">
                    <div className="ctx">未歸屬階段</div>
                    <h2 className="ctxh">專案直屬里程碑</h2>
                    {renderMilestoneEditorList(DIRECT_PH_ID, directMilestones)}
                  </div>
                ) : (
                  (() => {
                    const ph = phases.find((x) => x.id === selPh3) || phases[0];
                    const idx = phases.indexOf(ph);
                    const phMiles = milestones.filter((m) => m.ph === ph.id);
                    const nextPh = phases[idx + 1];
                    return (
                      <div className="sheet">
                        <div className="ctx">階段 {idx + 1}</div>
                        <h2 className="ctxh">{ph.name || '未命名階段'}</h2>
                        {ph.goal && <p className="ctxg">{ph.goal}</p>}
                        {renderMilestoneEditorList(ph.id, phMiles)}
                        {nextPh && (
                          <div className="nextlink">
                            <button
                              className="link"
                              type="button"
                              onClick={() => setSelPh3(nextPh.id)}
                            >
                              接著規劃：{nextPh.name || '下一個階段'} →
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })()
                )}
              </div>
            )}
          </div>
        )}

        {/* STEP 4: 主要任務（必填；新增主要任務時可選所屬里程碑） */}
        {step === 4 && (
          <div>
            <div className="qhead">
              <div>
                <h1 className="q">{STEPS[3].title}</h1>
                <p className="qs" data-testid="step-4-hint">
                  {STEPS[3].hint}
                </p>
              </div>
              <span className="req-badge">必填（完成規劃前至少 1 項）</span>
            </div>

            <div className="split">
              <nav className="nav" aria-label="里程碑">
                {phases.map((ph) => {
                  const phMs = milestones.filter((m) => m.ph === ph.id);
                  if (!phMs.length) return null;
                  return (
                    <div key={ph.id}>
                      <div className="ng">{ph.name || '未命名階段'}</div>
                      {phMs.map((m) => {
                        const count = tasks.filter(
                          (t) => t.milestone_id === m.id
                        ).length;
                        return (
                          <button
                            key={m.id}
                            type="button"
                            className={`nv sub ${m.id === selMs4 ? 'on' : ''}`}
                            onClick={() => {
                              setSelMs4(m.id);
                              setNewTaskMsId(m.id);
                            }}
                          >
                            <span className="t">{m.name || '未命名里程碑'}</span>
                            <span className="c">{count ? `${count} 項` : '—'}</span>
                          </button>
                        );
                      })}
                    </div>
                  );
                })}

                {directMilestones.length > 0 && (
                  <div>
                    <div className="ng">專案里程碑</div>
                    {directMilestones.map((m) => {
                      const count = tasks.filter(
                        (t) => t.milestone_id === m.id
                      ).length;
                      return (
                        <button
                          key={m.id}
                          type="button"
                          className={`nv sub ${m.id === selMs4 ? 'on' : ''}`}
                          onClick={() => {
                            setSelMs4(m.id);
                            setNewTaskMsId(m.id);
                          }}
                        >
                          <span className="t">{m.name || '未命名里程碑'}</span>
                          <span className="c">{count ? `${count} 項` : '—'}</span>
                        </button>
                      );
                    })}
                  </div>
                )}

                <div className="ng">其他</div>
                <button
                  type="button"
                  className={`nv sub ${selMs4 === UNGROUPED_MS_ID ? 'on' : ''}`}
                  onClick={() => {
                    setSelMs4(UNGROUPED_MS_ID);
                    setNewTaskMsId(UNGROUPED_MS_ID);
                  }}
                >
                  <span className="t">一般／未歸類任務</span>
                  <span className="c">
                    {ungroupedTasks.length ? `${ungroupedTasks.length} 項` : '—'}
                  </span>
                </button>
              </nav>

              {(() => {
                const curMs =
                  selMs4 && selMs4 !== UNGROUPED_MS_ID
                    ? milestones.find((m) => m.id === selMs4) || null
                    : null;
                const curPh = curMs?.ph
                  ? phases.find((p) => p.id === curMs.ph) || null
                  : null;
                const curTasks = curMs
                  ? tasks.filter((t) => t.milestone_id === curMs.id)
                  : ungroupedTasks;

                return (
                  <div className="sheet">
                    <div className="ctx">
                      {curPh
                        ? curPh.name || '未命名階段'
                        : curMs
                          ? '專案里程碑'
                          : '專案任務'}
                    </div>
                    <h2
                      className="ctxh"
                      style={{ display: 'flex', alignItems: 'center', gap: 4 }}
                    >
                      {curMs && <i className="dia" aria-hidden="true" />}
                      {curMs ? curMs.name || '未命名里程碑' : '一般／未歸類任務'}
                    </h2>
                    {curMs?.cr && <p className="ctxg">驗收標準：{curMs.cr}</p>}

                    <div style={{ marginTop: 14 }}>
                      {curTasks.length === 0 && (
                        <p className="hint">
                          要完成這個成果，需要做哪些主要工作？子任務之後由負責人在專案主頁自行拆解。
                        </p>
                      )}
                      {curTasks.map((t) => (
                        <div key={t.id} className="irow task-edit-row">
                          <i className="dot" aria-hidden="true" />
                          <input
                            className="fi"
                            defaultValue={t.title}
                            onBlur={(e) => {
                              const nextVal = e.target.value.trim();
                              if (nextVal && nextVal !== t.title) {
                                void handlePatchTask(t, 'title', nextVal);
                              }
                            }}
                            aria-label="主要任務名稱"
                          />
                          {orderedMilestones.length > 0 && (
                            <select
                              className="fi sm task-ms-select"
                              aria-label="所屬里程碑"
                              value={t.milestone_id ?? ''}
                              onChange={(e) =>
                                void handlePatchTask(
                                  t,
                                  'milestone_id',
                                  e.target.value
                                )
                              }
                            >
                              <option value="">一般／未歸類</option>
                              {orderedMilestones.map((m) => (
                                <option key={m.id} value={m.id}>
                                  {m.name || '未命名里程碑'}
                                </option>
                              ))}
                            </select>
                          )}
                          <button
                            className="ib"
                            type="button"
                            aria-label="移除任務"
                            onClick={() => void handleArchiveTask(t.id)}
                          >
                            <IconX />
                          </button>
                        </div>
                      ))}
                    </div>

                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        void handleAddTask(newTaskMsId);
                      }}
                      className="add-task-form"
                    >
                      <div className="add-task-row">
                        <input
                          className="fi"
                          data-testid="plan-new-task-input"
                          value={newTaskName}
                          onChange={(e) => setNewTaskName(e.target.value)}
                          placeholder="輸入主要任務名稱，例如：畫網頁線框圖"
                          autoComplete="off"
                        />
                        <select
                          className="fi sm add-task-ms-sel"
                          data-testid="plan-new-task-milestone"
                          aria-label="選擇所屬里程碑"
                          value={newTaskMsId}
                          onChange={(e) => {
                            setNewTaskMsId(e.target.value);
                            setSelMs4(e.target.value);
                          }}
                        >
                          {orderedMilestones.map((m) => (
                            <option key={m.id} value={m.id}>
                              里程碑：{m.name || '未命名里程碑'}
                            </option>
                          ))}
                          <option value={UNGROUPED_MS_ID}>
                            不指定里程碑（一般任務）
                          </option>
                        </select>
                        <button
                          className="btn dark"
                          type="submit"
                          data-testid="plan-add-task-btn"
                          disabled={saving || !newTaskName.trim()}
                          style={{ whiteSpace: 'nowrap' }}
                        >
                          ＋ 新增任務
                        </button>
                      </div>
                    </form>
                  </div>
                );
              })()}
            </div>
          </div>
        )}

        {/* STEP 5: 時程與分工（清楚的新增成員入口 + 階段/里程碑/任務排程 + 前置任務） */}
        {step === 5 && (
          <div>
            <div className="qhead">
              <div>
                <h1 className="q">{STEPS[4].title}</h1>
                <p className="qs">{STEPS[4].hint}</p>
              </div>
            </div>

            {/* 團隊成員區：有文字的新增成員按鈕 + 引導文案，點了才顯示輸入欄位 */}
            <div className="mem mem-v2" data-testid="plan-team-section">
              <div className="mem-top">
                <div className="mem-list">
                  <h3>團隊成員</h3>
                  {assignees.length === 0 ? (
                    <span style={{ fontSize: 14, color: 'var(--mute)' }}>
                      尚未加入成員
                    </span>
                  ) : (
                    assignees.map((m, idx) => (
                      <span key={m.id} className="mc">
                        <span
                          className="av"
                          style={{ background: avatarColorFor(m.id, idx) }}
                        >
                          {(m.display_name || '?')[0]}
                        </span>
                        {m.display_name}
                        {(m.specialty || m.role === 'pm') && (
                          <span style={{ color: 'var(--mute)', fontSize: 12 }}>
                            {m.specialty || 'PM'}
                          </span>
                        )}
                      </span>
                    ))
                  )}
                </div>

                <div className="mem-entry">
                  <button
                    type="button"
                    className="btn mem-toggle-btn"
                    data-testid="plan-open-add-member"
                    aria-expanded={showAddMemberForm}
                    onClick={() => setShowAddMemberForm((prev) => !prev)}
                  >
                    {showAddMemberForm ? '收合新增成員' : '＋ 新增成員'}
                  </button>
                  <p className="mem-guide" data-testid="plan-member-guide">
                    你可以先自己規劃，也可以先加名字安排分工。準備好再分享專屬連結，組員點開即可看專案，免註冊、免登入。
                  </p>
                </div>
              </div>

              {showAddMemberForm && (
                <form
                  onSubmit={handleAddMember}
                  className="madd-v2"
                  data-testid="plan-add-member-form"
                >
                  <input
                    className="fi sm"
                    data-testid="plan-member-name"
                    value={newMemberName}
                    onChange={(e) => setNewMemberName(e.target.value)}
                    placeholder="成員名稱"
                    autoComplete="off"
                    autoFocus
                  />
                  <input
                    className="fi sm"
                    data-testid="plan-member-specialty"
                    value={newMemberSpecialty}
                    onChange={(e) => setNewMemberSpecialty(e.target.value)}
                    placeholder="專業（選填）"
                    autoComplete="off"
                  />
                  <button
                    className="btn dark"
                    type="submit"
                    data-testid="plan-member-add-btn"
                    disabled={saving || !newMemberName.trim()}
                    style={{ minHeight: 38, padding: '4px 16px', fontSize: 14 }}
                  >
                    加入成員
                  </button>
                  <button
                    type="button"
                    className="link"
                    style={{ color: 'var(--ink3)' }}
                    onClick={() => setShowAddMemberForm(false)}
                  >
                    取消
                  </button>
                </form>
              )}
            </div>

            <div className="split">
              <nav className="nav" aria-label="階段排程">
                {phases.map((ph) => {
                  const phMs = milestones.filter((m) => m.ph === ph.id);
                  const phTs = phMs.flatMap((m) =>
                    tasks.filter((t) => t.milestone_id === m.id)
                  );
                  const total = 1 + phMs.length + phTs.length;
                  const done =
                    (ph.s && ph.e ? 1 : 0) +
                    phMs.filter((m) => m.date).length +
                    phTs.filter((t) => t.start_date && t.due_date).length;
                  return (
                    <button
                      key={ph.id}
                      type="button"
                      className={`nv ${ph.id === selPh5 ? 'on' : ''}`}
                      onClick={() => setSelPh5(ph.id)}
                    >
                      <span className="t">{ph.name || '未命名階段'}</span>
                      <span className="c">
                        已排 {done}/{total}
                      </span>
                    </button>
                  );
                })}

                {directMilestones.length > 0 && (
                  <button
                    type="button"
                    className={`nv ${selPh5 === DIRECT_PH_ID ? 'on' : ''}`}
                    onClick={() => setSelPh5(DIRECT_PH_ID)}
                  >
                    <span className="t">專案里程碑</span>
                    <span className="c">{directMilestones.length} 個</span>
                  </button>
                )}

                {ungroupedTasks.length > 0 && (
                  <button
                    type="button"
                    className={`nv ${selPh5 === UNGROUPED_MS_ID ? 'on' : ''}`}
                    onClick={() => setSelPh5(UNGROUPED_MS_ID)}
                  >
                    <span className="t">一般／未歸類任務</span>
                    <span className="c">{ungroupedTasks.length} 項</span>
                  </button>
                )}
              </nav>

              {(() => {
                if (selPh5 === UNGROUPED_MS_ID) {
                  return (
                    <div className="sheet">
                      <h2 className="ctxh">一般任務排程與分工</h2>
                      {ungroupedTasks.length === 0 ? (
                        <p className="hint">尚無任務，請先回「主要任務」新增。</p>
                      ) : (
                        renderStep5TaskList(ungroupedTasks)
                      )}
                    </div>
                  );
                }

                if (selPh5 === DIRECT_PH_ID || phases.length === 0) {
                  return (
                    <div className="sheet">
                      <div className="ctx">未分階段</div>
                      <h2 className="ctxh">專案里程碑與任務排程</h2>
                      {directMilestones.length === 0 ? (
                        <p className="hint">尚無里程碑，請先回第 3 步新增。</p>
                      ) : (
                        directMilestones.map((m) => {
                          const mTasks = tasks.filter(
                            (t) => t.milestone_id === m.id
                          );
                          return (
                            <div key={m.id} className="blk">
                              <div className="mrow">
                                <span className="nm">
                                  <i className="dia" aria-hidden="true" />
                                  {m.name || '未命名里程碑'}
                                </span>
                                <label className="prow">
                                  目標日期
                                  <input
                                    className="fi sm"
                                    type="date"
                                    data-testid={`plan-milestone-date-${m.id}`}
                                    value={m.date}
                                    onChange={(e) =>
                                      updateMilestone(m.id, 'date', e.target.value)
                                    }
                                    style={{ width: 150 }}
                                  />
                                </label>
                              </div>
                              {mTasks.length === 0 ? (
                                <p className="hint" style={{ marginLeft: 26 }}>
                                  這個里程碑還沒有主要任務。
                                </p>
                              ) : (
                                renderStep5TaskList(mTasks)
                              )}
                            </div>
                          );
                        })
                      )}
                    </div>
                  );
                }

                const ph = phases.find((x) => x.id === selPh5) || phases[0];
                const idx = phases.indexOf(ph);
                const phMiles = milestones.filter((m) => m.ph === ph.id);
                const phBad = Boolean(ph.s && ph.e && ph.s > ph.e);

                return (
                  <div className="sheet">
                    <div className="ctx">階段 {idx + 1}</div>
                    <h2 className="ctxh">{ph.name || '未命名階段'}</h2>
                    <div className="prow" style={{ marginTop: 10 }}>
                      預估期間
                      <input
                        className="fi sm"
                        type="date"
                        value={ph.s}
                        onChange={(e) => updatePhase(ph.id, 's', e.target.value)}
                      />
                      –
                      <input
                        className="fi sm"
                        type="date"
                        value={ph.e}
                        onChange={(e) => updatePhase(ph.id, 'e', e.target.value)}
                      />
                      {phBad && <span className="warn">結束日期早於開始日期</span>}
                    </div>

                    {phMiles.length === 0 ? (
                      <p className="hint">這個階段還沒有里程碑。</p>
                    ) : (
                      phMiles.map((m) => {
                        const mTasks = tasks.filter(
                          (t) => t.milestone_id === m.id
                        );
                        return (
                          <div key={m.id} className="blk">
                            <div className="mrow">
                              <span className="nm">
                                <i className="dia" aria-hidden="true" />
                                {m.name || '未命名里程碑'}
                              </span>
                              <label className="prow">
                                目標日期
                                <input
                                  className="fi sm"
                                  type="date"
                                  data-testid={`plan-milestone-date-${m.id}`}
                                  value={m.date}
                                  onChange={(e) =>
                                    updateMilestone(m.id, 'date', e.target.value)
                                  }
                                  style={{ width: 150 }}
                                />
                              </label>
                            </div>

                            {mTasks.length === 0 ? (
                              <p className="hint" style={{ marginLeft: 26 }}>
                                這個里程碑還沒有主要任務。
                              </p>
                            ) : (
                              renderStep5TaskList(mTasks)
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                );
              })()}
            </div>
          </div>
        )}

        {/* STEP 6: 規劃預覽 */}
        {step === 6 && (
          <div>
            <div className="qhead">
              <div>
                <h1 className="q">{STEPS[5].title}</h1>
                <p className="qs">{STEPS[5].hint}</p>
              </div>
            </div>

            <div className="sheet">
              <div className="sum">
                <span>
                  <b>{phases.length}</b>個階段
                </span>
                <span>
                  <b>{validMilestones.length}</b>個有效里程碑
                </span>
                <span>
                  <b>{tasks.length}</b>項主要任務
                </span>
                <span>
                  <b>{assignees.length}</b>位成員
                </span>
              </div>
              <div className="att">
                {effectiveDeadline ? (
                  <span className="okline">
                    專案 {deadlineLabel || 'Deadline'}：{effectiveDeadline}
                  </span>
                ) : (
                  <span style={{ color: 'var(--ink3)' }}>專案期限：無固定期限</span>
                )}
                {validMilestones.length === 0 && (
                  <button type="button" onClick={() => setStep(3)}>
                    尚未建立里程碑（請回第 3 步補齊）›
                  </button>
                )}
                {tasks.length === 0 && (
                  <button type="button" onClick={() => setStep(4)}>
                    尚未建立主要任務（請回第 4 步補齊）›
                  </button>
                )}
                {tasks.filter((t) => !(t.start_date && t.due_date)).length > 0 && (
                  <button type="button" onClick={() => setStep(5)}>
                    {tasks.filter((t) => !(t.start_date && t.due_date)).length}{' '}
                    項任務未設完整起訖日 ›
                  </button>
                )}
                {tasks.filter((t) => getTaskAssigneeIds(t, taskAssignees).length === 0).length > 0 && (
                  <button type="button" onClick={() => setStep(5)}>
                    {tasks.filter((t) => getTaskAssigneeIds(t, taskAssignees).length === 0).length}{' '}
                    項任務未分配負責人 ›
                  </button>
                )}
              </div>
            </div>

            <div className="sheet sec">
              <div className="sech">
                <h3>規劃結構</h3>
                <span>
                  <button
                    className="link"
                    type="button"
                    onClick={() => setStep(2)}
                  >
                    修改階段
                  </button>
                  　
                  <button
                    className="link"
                    type="button"
                    onClick={() => setStep(3)}
                  >
                    修改里程碑
                  </button>
                  　
                  <button
                    className="link"
                    type="button"
                    onClick={() => setStep(4)}
                  >
                    修改任務
                  </button>
                </span>
              </div>
              <div className="tree">
                {phases.map((ph) => {
                  const open = !treeClosed[ph.id];
                  const phMiles = milestones.filter((m) => m.ph === ph.id);
                  return (
                    <div key={ph.id}>
                      <button
                        type="button"
                        className="tp"
                        aria-expanded={open}
                        onClick={() =>
                          setTreeClosed((prev) => ({
                            ...prev,
                            [ph.id]: !prev[ph.id],
                          }))
                        }
                      >
                        <IconChev />
                        {ph.name || '未命名階段'}
                        <span className="r">
                          {ph.s && ph.e
                            ? `${formatMD(ph.s)}–${formatMD(ph.e)}`
                            : '未排程'}
                        </span>
                      </button>
                      {open &&
                        phMiles.map((m) => (
                          <div key={m.id}>
                            <div className="tm">
                              <i className="dia" aria-hidden="true" />
                              {m.name || '未命名里程碑'}
                              <span className="r">
                                {m.date ? formatMD(m.date) : '未排程'}
                              </span>
                            </div>
                            {tasks
                              .filter((t) => t.milestone_id === m.id)
                              .map((t) => {
                                const preds = (dependencies[t.id] ?? [])
                                  .map((pid) => taskTitleMap.get(pid))
                                  .filter(Boolean);
                                return (
                                  <div key={t.id} className="tt">
                                    <i
                                      className="dot"
                                      aria-hidden="true"
                                      style={{ margin: '0 4px' }}
                                    />
                                    <span>
                                      {t.title}
                                      {preds.length > 0 && (
                                        <span className="tt-dep">
                                          （前置：{preds.join('、')}）
                                        </span>
                                      )}
                                    </span>
                                    <span className="r">
                                      {formatTaskAssignees(t, taskAssignees, assigneeMap)}
                                      ・
                                      {t.start_date && t.due_date
                                        ? `${formatMD(t.start_date)}–${formatMD(t.due_date)}`
                                        : t.due_date
                                          ? formatMD(t.due_date)
                                          : '未排程'}
                                    </span>
                                  </div>
                                );
                              })}
                          </div>
                        ))}
                    </div>
                  );
                })}

                {directMilestones.map((m) => (
                  <div key={m.id}>
                    <div className="tm" style={{ paddingLeft: phases.length > 0 ? 26 : 0 }}>
                      <i className="dia" aria-hidden="true" />
                      {m.name || '未命名里程碑'}
                      <span className="r">
                        {m.date ? formatMD(m.date) : '未排程'}
                      </span>
                    </div>
                    {tasks
                      .filter((t) => t.milestone_id === m.id)
                      .map((t) => {
                        const preds = (dependencies[t.id] ?? [])
                          .map((pid) => taskTitleMap.get(pid))
                          .filter(Boolean);
                        return (
                          <div
                            key={t.id}
                            className="tt"
                            style={{ paddingLeft: phases.length > 0 ? 52 : 26 }}
                          >
                            <i
                              className="dot"
                              aria-hidden="true"
                              style={{ margin: '0 4px' }}
                            />
                            <span>
                              {t.title}
                              {preds.length > 0 && (
                                <span className="tt-dep">
                                  （前置：{preds.join('、')}）
                                </span>
                              )}
                            </span>
                            <span className="r">
                              {formatTaskAssignees(t, taskAssignees, assigneeMap)}
                              ・
                              {t.start_date && t.due_date
                                ? `${formatMD(t.start_date)}–${formatMD(t.due_date)}`
                                : t.due_date
                                  ? formatMD(t.due_date)
                                  : '未排程'}
                            </span>
                          </div>
                        );
                      })}
                  </div>
                ))}

                {ungroupedTasks.length > 0 && (
                  <div>
                    <div className="tm">一般／未歸類任務</div>
                    {ungroupedTasks.map((t) => (
                      <div key={t.id} className="tt">
                        <i
                          className="dot"
                          aria-hidden="true"
                          style={{ margin: '0 4px' }}
                        />
                        {t.title}
                        <span className="r">
                          {formatTaskAssignees(t, taskAssignees, assigneeMap)}
                          ・
                          {t.start_date && t.due_date
                            ? `${formatMD(t.start_date)}–${formatMD(t.due_date)}`
                            : t.due_date
                              ? formatMD(t.due_date)
                              : '未排程'}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <div className="sheet sec">
              <div className="sech">
                <h3>時程預覽（甘特圖）</h3>
                <button className="link" type="button" onClick={() => setStep(5)}>
                  修改時程與分工
                </button>
              </div>
              <GanttChart
                phases={phases}
                milestones={milestones}
                tasks={tasks}
                assignees={assignees}
                dependencies={dependencies}
                taskAssignees={taskAssignees}
                projectDeadline={effectiveDeadline}
                projectDeadlineLabel={deadlineLabel || 'Deadline'}
                compact
              />
            </div>
          </div>
        )}
      </main>

      {/* Sticky bottom navigation bar */}
      {!(step === 1 && step1Mode !== 'manual') ? (
        <footer className="foot">
          <div className="footin">
            {step > 1 && (
              <button
                className="btn"
                type="button"
                disabled={saving}
                style={{ whiteSpace: 'nowrap' }}
                onClick={() => void goToStep(step - 1)}
              >
                上一步
              </button>
            )}
            <button
              className="btn"
              type="button"
              data-testid="plan-save-draft-btn"
              disabled={!name.trim() || saving}
              style={{ whiteSpace: 'nowrap' }}
              onClick={() => void handleSaveDraft()}
            >
              存草稿
            </button>
            <span className="sp" />
            <span className="skip">
              {step === 1 && !name.trim()
                ? '填寫專案名稱後即可繼續'
                : step === 2 && !stepFilled(2)
                  ? '第 2 步可略過'
                  : step === 3 && !stepFilled(3)
                    ? '第 3 步為完成規劃必填（可先存草稿）'
                    : step === 4 && !stepFilled(4)
                      ? '第 4 步為完成規劃必填（可先存草稿）'
                      : ''}
            </span>
            {step < 6 ? (
              <button
                className="btn dark"
                type="button"
                data-testid="plan-next-btn"
                disabled={(step === 1 && !name.trim()) || saving}
                style={{ whiteSpace: 'nowrap' }}
                onClick={() => void goToStep(step + 1)}
              >
                下一步 →
              </button>
            ) : (
              <button
                className="btn dark"
                type="button"
                data-testid="plan-finish-btn"
                disabled={saving}
                style={{ whiteSpace: 'nowrap' }}
                onClick={() => void handleFinishPlan()}
              >
                {planned ? '儲存並返回主頁' : '完成規劃，進主頁'}
              </button>
            )}
          </div>
        </footer>
      ) : (
        <footer className="foot foot-compact">
          <div className="footin">
            <span className="skip" style={{ marginLeft: 0 }}>
              拆完草案即可直接開始交辦，或切回「自己填完整規劃」慢慢設定
            </span>
            <span className="sp" />
            <button
              type="button"
              className="link"
              style={{ whiteSpace: 'nowrap', fontSize: 13 }}
              onClick={() => {
                setStep1Mode('manual');
                setReverseOpen(false);
              }}
            >
              改用完整 6 步規劃 →
            </button>
          </div>
        </footer>
      )}

      {pendingCascade && (
        <CascadeRescheduleModal
          impact={pendingCascade.impact}
          saving={saving}
          onConfirm={(selected) => void handleConfirmCascade(selected)}
          onOnlyTrigger={() => void handleCascadeOnlyTrigger()}
          onCancel={() => setPendingCascade(null)}
        />
      )}
    </div>
  );
}
