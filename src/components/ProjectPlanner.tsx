'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { GanttChart } from '@/components/GanttChart';
import {
  IconChev,
  IconDown,
  IconLeft,
  IconUp,
  IconX,
} from '@/components/Icons';
import { avatarColorFor, formatMD } from '@/lib/dates';
import type {
  AssigneeOption,
  PlanMilestone,
  PlanPhase,
  ProjectRecord,
  ProjectSnapshot,
  TaskRecord,
} from '@/lib/types';

const STEPS: Array<[string, string]> = [
  ['專案定義', '你想完成什麼專案？'],
  ['階段規劃', '這個專案分成哪些階段？'],
  ['里程碑', '每個階段要達成什麼成果？'],
  ['主要任務', '達成這些成果需要哪些主要任務？'],
  ['時程與分工', '安排時程與分工'],
  ['規劃預覽', '確認規劃'],
];

const UNGROUPED_MS_ID = '__ungrouped__';

function makeLocalId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

interface ProjectPlannerProps {
  projectId: string | null; // null when creating a brand-new project at /plan/new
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

  // Plan structure (Steps 2–3)
  const [phases, setPhases] = useState<PlanPhase[]>([]);
  const [milestones, setMilestones] = useState<PlanMilestone[]>([]);
  const [extraOpen, setExtraOpen] = useState<Record<string, boolean>>({});
  const [treeClosed, setTreeClosed] = useState<Record<string, boolean>>({});

  // Real DB tasks & team members (Steps 4–6)
  const [tasks, setTasks] = useState<TaskRecord[]>([]);
  const [assignees, setAssignees] = useState<AssigneeOption[]>([]);

  // Selection state for split panels
  const [selPh3, setSelPh3] = useState<string | null>(null);
  const [selMs4, setSelMs4] = useState<string | null>(null);
  const [selPh5, setSelPh5] = useState<string | null>(null);

  // Inputs for adding task (Step 4) & adding member (Step 5)
  const [newTaskName, setNewTaskName] = useState('');
  const [newMemberName, setNewMemberName] = useState('');
  const [newMemberSpecialty, setNewMemberSpecialty] = useState('');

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

  // Keep split panel selections valid
  useEffect(() => {
    if (phases.length > 0 && !phases.some((x) => x.id === selPh3)) {
      setSelPh3(phases[0].id);
    }
    if (
      phases.length > 0 &&
      selPh5 !== UNGROUPED_MS_ID &&
      !phases.some((x) => x.id === selPh5)
    ) {
      setSelPh5(phases[0].id);
    }
    const orderedMs = phases.flatMap((ph) =>
      milestones.filter((m) => m.ph === ph.id)
    );
    if (selMs4 !== UNGROUPED_MS_ID) {
      if (orderedMs.length > 0 && !orderedMs.some((m) => m.id === selMs4)) {
        setSelMs4(orderedMs[0].id);
      } else if (orderedMs.length === 0 && selMs4 !== null) {
        setSelMs4(null);
      }
    }
  }, [phases, milestones, selPh3, selMs4, selPh5]);

  const markSaved = () => {
    const d = new Date();
    setSavedLabel(
      `已儲存 ${String(d.getHours()).padStart(2, '0')}:${String(
        d.getMinutes()
      ).padStart(2, '0')}`
    );
  };

  async function saveProjectMeta(overrides?: {
    phases?: PlanPhase[];
    milestones?: PlanMilestone[];
    planned?: boolean;
    noDeadline?: boolean;
    deadline?: string;
  }): Promise<string | null> {
    const trimmedName = name.trim();
    if (!trimmedName) {
      setErrorMsg('請先填寫專案名稱。');
      return null;
    }

    const effNoDl = overrides?.noDeadline ?? noDeadline;
    const effDl = effNoDl ? null : (overrides?.deadline ?? deadline).trim() || null;
    const effPhases = overrides?.phases ?? phases;
    const effMiles = overrides?.milestones ?? milestones;
    const effPlanned = overrides?.planned ?? planned;

    setSaving(true);
    setErrorMsg('');

    try {
      if (!activeProjectId) {
        const res = await fetch('/api/projects', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: trimmedName,
            purpose,
            scopeIn,
            scopeOut,
            deliverable,
            deadline: effDl,
            deadlineLabel: deadlineLabel.trim() || 'Deadline',
            planned: effPlanned,
            planJson: { phases: effPhases, milestones: effMiles },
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
        markSaved();
        return data.project.id;
      }

      const res = await fetch(`/api/projects/${activeProjectId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: trimmedName,
          purpose,
          scopeIn,
          scopeOut,
          deliverable,
          deadline: effDl,
          deadlineLabel: deadlineLabel.trim() || 'Deadline',
          planned: effPlanned,
          planJson: { phases: effPhases, milestones: effMiles },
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
      markSaved();
      return activeProjectId;
    } catch {
      setErrorMsg('網路錯誤，儲存失敗。');
      return null;
    } finally {
      setSaving(false);
    }
  }

  async function goToStep(targetStep: number) {
    if (targetStep > 1 && !name.trim()) {
      setErrorMsg('請先填寫專案名稱再繼續。');
      return;
    }
    const savedId = await saveProjectMeta();
    if (!savedId) return;

    if (!projectId) {
      // Transition cleanly from /plan/new to /project/[id]/plan?step=N
      router.replace(`/project/${savedId}/plan?step=${targetStep}`);
      setStep(targetStep);
      return;
    }

    setStep(Math.min(6, Math.max(1, targetStep)));
    window.scrollTo({ top: 0 });
  }

  async function handleFinishPlan() {
    const savedId = await saveProjectMeta({ planned: true });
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
    setMilestones((prev) => prev.filter((m) => m.ph !== id));
  }

  // Step 3: Milestone helpers
  function addMilestone(phId: string) {
    const nextMs: PlanMilestone = {
      id: makeLocalId('ms'),
      ph: phId,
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

    setSaving(true);
    setErrorMsg('');
    try {
      const res = await fetch(`/api/projects/${pid}/tasks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title,
          milestoneId: milestoneId === UNGROUPED_MS_ID ? null : milestoneId,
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
      markSaved();
    } finally {
      setSaving(false);
    }
  }

  async function handlePatchTask(
    task: TaskRecord,
    field: 'title' | 'start_date' | 'due_date' | 'assignee_member_id',
    value: string
  ) {
    if (!activeProjectId) return;
    const expectedVersion =
      field === 'title'
        ? task.title_version
        : field === 'start_date'
          ? task.start_date_version
          : field === 'due_date'
            ? task.due_date_version
            : task.assignee_version;

    setSaving(true);
    setErrorMsg('');
    try {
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
        return;
      }
      if (!res.ok || !data.task) {
        setErrorMsg(data.error || '更新任務失敗');
        return;
      }
      setTasks((prev) => prev.map((t) => (t.id === task.id ? data.task! : t)));
      markSaved();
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
      setTasks((prev) => prev.filter((t) => t.id !== taskId));
      markSaved();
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
    if (n === 3) return milestones.length > 0;
    if (n === 4) return tasks.length > 0;
    if (n === 5)
      return (
        tasks.some((t) => t.start_date || t.due_date || t.assignee_member_id) ||
        phases.some((x) => x.s || x.e) ||
        milestones.some((m) => m.date)
      );
    return false;
  };

  const milestoneIdSet = new Set(milestones.map((m) => m.id));
  const ungroupedTasks = tasks.filter(
    (t) => !t.milestone_id || !milestoneIdSet.has(t.milestone_id)
  );
  const assigneeMap = new Map(assignees.map((a) => [a.id, a.display_name]));

  if (loading) {
    return (
      <div className="lst">
        <p style={{ color: 'var(--ink3)' }}>載入專案規劃...</p>
      </div>
    );
  }

  const effectiveDeadline = noDeadline ? null : deadline.trim() || null;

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
          <span className="saved" aria-live="polite">
            {saving ? '儲存中...' : savedLabel}
          </span>
        </div>
        <nav className="steps" aria-label="規劃步驟">
          {STEPS.map(([label], i) => {
            const n = i + 1;
            const cls =
              n === step ? 'cur' : n < step || stepFilled(n) ? 'done' : '';
            return (
              <button
                key={n}
                type="button"
                className={`st ${cls}`}
                data-testid={`plan-step-${n}`}
                aria-current={n === step ? 'step' : undefined}
                disabled={!name.trim() && n > 1}
                onClick={() => void goToStep(n)}
              >
                <i />
                <span>
                  <em>{n}</em>
                  {label}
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

        {/* STEP 1: 專案定義（含獨立的專案 Deadline / 無固定期限） */}
        {step === 1 && (
          <div>
            <div className="qhead">
              <div>
                <h1 className="q">{STEPS[0][1]}</h1>
                <p className="qs">
                  只有專案名稱是必填，其他都可以之後補上。專案 Deadline 獨立於各筆任務日期。
                </p>
              </div>
            </div>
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
          </div>
        )}

        {/* STEP 2: 階段規劃 */}
        {step === 2 && (
          <div>
            <div className="qhead">
              <div>
                <h1 className="q">{STEPS[1][1]}</h1>
                <p className="qs">
                  先規劃大方向，不需要決定日期、人員或任務。
                </p>
              </div>
            </div>
            <div className="sheet">
              {phases.length === 0 && (
                <p className="hint" style={{ margin: '0 0 8px' }}>
                  還沒有階段。從第一個開始，例如「第一版 MVP 開發」。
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
                    placeholder="階段名稱"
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

        {/* STEP 3: 里程碑 */}
        {step === 3 && (
          <div>
            <div className="qhead">
              <div>
                <h1 className="q">{STEPS[2][1]}</h1>
                <p className="qs">里程碑是成果節點，一個階段可以有多個里程碑。</p>
              </div>
            </div>
            {phases.length === 0 ? (
              <div className="sheet empty">
                <p>還沒有階段，里程碑需要放在階段之下。</p>
                <button className="btn" type="button" onClick={() => setStep(2)}>
                  回到階段規劃
                </button>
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
                </nav>
                {(() => {
                  const ph = phases.find((x) => x.id === selPh3) || phases[0];
                  const idx = phases.indexOf(ph);
                  const phMiles = milestones.filter((m) => m.ph === ph.id);
                  const nextPh = phases[idx + 1];
                  return (
                    <div className="sheet">
                      <div className="ctx">階段 {idx + 1}</div>
                      <h2 className="ctxh">{ph.name || '未命名階段'}</h2>
                      {ph.goal && <p className="ctxg">{ph.goal}</p>}
                      <div style={{ marginTop: 14 }}>
                        {phMiles.length === 0 && (
                          <p className="hint">這個階段還沒有里程碑。</p>
                        )}
                        {phMiles.map((m, mIdx) => (
                          <div key={m.id}>
                            <div className="irow">
                              <i className="dia" aria-hidden="true" />
                              <input
                                className="fi"
                                data-testid={`milestone-name-${mIdx}`}
                                value={m.name}
                                onChange={(e) =>
                                  updateMilestone(m.id, 'name', e.target.value)
                                }
                                placeholder="要達成的成果，例如：完成可操作 MVP"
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
                                  onChange={(e) =>
                                    updateMilestone(m.id, 'cr', e.target.value)
                                  }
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
                        onClick={() => addMilestone(ph.id)}
                      >
                        ＋ 新增里程碑
                      </button>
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
                })()}
              </div>
            )}
          </div>
        )}

        {/* STEP 4: 主要任務（直接寫入資料庫 tasks） */}
        {step === 4 && (
          <div>
            <div className="qhead">
              <div>
                <h1 className="q">{STEPS[3][1]}</h1>
                <p className="qs">
                  列出主要工作即可，子任務之後由負責人在專案主頁自行拆解。
                </p>
              </div>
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
                            onClick={() => setSelMs4(m.id)}
                          >
                            <span className="t">{m.name || '未命名里程碑'}</span>
                            <span className="c">{count ? `${count} 項` : '—'}</span>
                          </button>
                        );
                      })}
                    </div>
                  );
                })}
                <div className="ng">其他</div>
                <button
                  type="button"
                  className={`nv sub ${selMs4 === UNGROUPED_MS_ID ? 'on' : ''}`}
                  onClick={() => setSelMs4(UNGROUPED_MS_ID)}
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
                const curPh = curMs
                  ? phases.find((p) => p.id === curMs.ph) || null
                  : null;
                const curTasks = curMs
                  ? tasks.filter((t) => t.milestone_id === curMs.id)
                  : ungroupedTasks;

                return (
                  <div className="sheet">
                    <div className="ctx">
                      {curPh ? curPh.name || '未命名階段' : '專案任務'}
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
                        <p className="hint">要完成這個成果，需要做哪些主要工作？</p>
                      )}
                      {curTasks.map((t) => (
                        <div key={t.id} className="irow">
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
                        void handleAddTask(curMs ? curMs.id : UNGROUPED_MS_ID);
                      }}
                      className="irow"
                      style={{ marginTop: 14 }}
                    >
                      <input
                        className="fi"
                        data-testid="plan-new-task-input"
                        value={newTaskName}
                        onChange={(e) => setNewTaskName(e.target.value)}
                        placeholder="輸入主要任務名稱，例如：建立網頁原型"
                        autoComplete="off"
                      />
                      <button
                        className="btn dark"
                        type="submit"
                        data-testid="plan-add-task-btn"
                        disabled={saving || !newTaskName.trim()}
                      >
                        ＋ 新增任務
                      </button>
                    </form>
                  </div>
                );
              })()}
            </div>
          </div>
        )}

        {/* STEP 5: 時程與分工（團隊成員 + 階段期間 + 里程碑目標日 + 任務負責人與起訖日） */}
        {step === 5 && (
          <div>
            <div className="qhead">
              <div>
                <h1 className="q">{STEPS[4][1]}</h1>
                <p className="qs">
                  設定團隊成員、任務負責人與起訖日。這裡調整任務日期不會改動專案 Deadline。
                </p>
              </div>
            </div>

            <div className="mem">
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

              <form onSubmit={handleAddMember} className="madd">
                <input
                  className="fi sm"
                  data-testid="plan-member-name"
                  value={newMemberName}
                  onChange={(e) => setNewMemberName(e.target.value)}
                  placeholder="成員名稱"
                  autoComplete="off"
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
                  className="btn"
                  type="submit"
                  data-testid="plan-member-add-btn"
                  disabled={saving || !newMemberName.trim()}
                  style={{ minHeight: 38, padding: '4px 14px', fontSize: 14 }}
                >
                  加入
                </button>
              </form>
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
                if (selPh5 === UNGROUPED_MS_ID || phases.length === 0) {
                  return (
                    <div className="sheet">
                      <h2 className="ctxh">一般任務排程與分工</h2>
                      {ungroupedTasks.length === 0 ? (
                        <p className="hint">尚無任務，請先回「主要任務」新增。</p>
                      ) : (
                        <>
                          <div className="thd">
                            <span>主要任務</span>
                            <span>負責人</span>
                            <span>開始日期</span>
                            <span>結束日期／期限</span>
                          </div>
                          {ungroupedTasks.map((t) => {
                            const bad = Boolean(
                              t.start_date && t.due_date && t.start_date > t.due_date
                            );
                            return (
                              <div
                                key={t.id}
                                className="trow"
                                data-testid={`plan-task-row-${t.id}`}
                              >
                                <span className="tn">{t.title}</span>
                                <select
                                  className="fi sm"
                                  data-testid={`plan-task-assignee-${t.id}`}
                                  value={t.assignee_member_id ?? ''}
                                  onChange={(e) =>
                                    void handlePatchTask(
                                      t,
                                      'assignee_member_id',
                                      e.target.value
                                    )
                                  }
                                >
                                  <option value="">未分配</option>
                                  {assignees.map((m) => (
                                    <option key={m.id} value={m.id}>
                                      {m.display_name}
                                    </option>
                                  ))}
                                </select>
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
                                {bad && (
                                  <span className="warn">結束日期早於開始日期</span>
                                )}
                              </div>
                            );
                          })}
                        </>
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
                        const mTasks = tasks.filter((t) => t.milestone_id === m.id);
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
                              <>
                                <div className="thd">
                                  <span>主要任務</span>
                                  <span>負責人</span>
                                  <span>開始日期</span>
                                  <span>結束日期／期限</span>
                                </div>
                                {mTasks.map((t) => {
                                  const bad = Boolean(
                                    t.start_date &&
                                      t.due_date &&
                                      t.start_date > t.due_date
                                  );
                                  return (
                                    <div
                                      key={t.id}
                                      className="trow"
                                      data-testid={`plan-task-row-${t.id}`}
                                    >
                                      <span className="tn">{t.title}</span>
                                      <select
                                        className="fi sm"
                                        data-testid={`plan-task-assignee-${t.id}`}
                                        value={t.assignee_member_id ?? ''}
                                        onChange={(e) =>
                                          void handlePatchTask(
                                            t,
                                            'assignee_member_id',
                                            e.target.value
                                          )
                                        }
                                      >
                                        <option value="">未分配</option>
                                        {assignees.map((mem) => (
                                          <option key={mem.id} value={mem.id}>
                                            {mem.display_name}
                                          </option>
                                        ))}
                                      </select>
                                      <input
                                        className="fi sm"
                                        type="date"
                                        data-testid={`plan-task-start-${t.id}`}
                                        value={t.start_date ?? ''}
                                        onChange={(e) =>
                                          void handlePatchTask(
                                            t,
                                            'start_date',
                                            e.target.value
                                          )
                                        }
                                      />
                                      <input
                                        className="fi sm"
                                        type="date"
                                        data-testid={`plan-task-due-${t.id}`}
                                        value={t.due_date ?? ''}
                                        onChange={(e) =>
                                          void handlePatchTask(
                                            t,
                                            'due_date',
                                            e.target.value
                                          )
                                        }
                                      />
                                      {bad && (
                                        <span className="warn">
                                          結束日期早於開始日期
                                        </span>
                                      )}
                                    </div>
                                  );
                                })}
                              </>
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

        {/* STEP 6: 規劃預覽（含獨立 Deadline 標線之甘特圖預覽） */}
        {step === 6 && (
          <div>
            <div className="qhead">
              <div>
                <h1 className="q">{STEPS[5][1]}</h1>
                <p className="qs">
                  確認結構與時程。之後在專案主頁仍可隨時點「編輯專案規劃」修改。
                </p>
              </div>
            </div>

            <div className="sheet">
              <div className="sum">
                <span>
                  <b>{phases.length}</b>個階段
                </span>
                <span>
                  <b>{milestones.length}</b>個里程碑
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
                {tasks.filter((t) => !(t.start_date && t.due_date)).length > 0 && (
                  <button type="button" onClick={() => setStep(5)}>
                    {tasks.filter((t) => !(t.start_date && t.due_date)).length}{' '}
                    項任務未設完整起訖日 ›
                  </button>
                )}
                {tasks.filter((t) => !t.assignee_member_id).length > 0 && (
                  <button type="button" onClick={() => setStep(5)}>
                    {tasks.filter((t) => !t.assignee_member_id).length}{' '}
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
                          {ph.s && ph.e ? `${formatMD(ph.s)}–${formatMD(ph.e)}` : '未排程'}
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
                              .map((t) => (
                                <div key={t.id} className="tt">
                                  <i
                                    className="dot"
                                    aria-hidden="true"
                                    style={{ margin: '0 4px' }}
                                  />
                                  {t.title}
                                  <span className="r">
                                    {(t.assignee_member_id &&
                                      assigneeMap.get(t.assignee_member_id)) ||
                                      '未分配'}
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
                        ))}
                    </div>
                  );
                })}
                {ungroupedTasks.length > 0 && (
                  <div>
                    <div className="tm">一般／未歸類任務</div>
                    {ungroupedTasks.map((t) => (
                      <div key={t.id} className="tt">
                        <i className="dot" aria-hidden="true" style={{ margin: '0 4px' }} />
                        {t.title}
                        <span className="r">
                          {(t.assignee_member_id &&
                            assigneeMap.get(t.assignee_member_id)) ||
                            '未分配'}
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
                projectDeadline={effectiveDeadline}
                projectDeadlineLabel={deadlineLabel || 'Deadline'}
                compact
              />
            </div>
          </div>
        )}
      </main>

      {/* Sticky bottom navigation bar */}
      <footer className="foot">
        <div className="footin">
          <button
            className="btn"
            type="button"
            disabled={step === 1 || saving}
            onClick={() => void goToStep(step - 1)}
          >
            上一步
          </button>
          <span className="sp" />
          <span className="skip">
            {step === 1 && !name.trim()
              ? '填寫專案名稱後即可繼續'
              : step > 1 && step < 6 && !stepFilled(step)
                ? '這一步可以先跳過'
                : ''}
          </span>
          {step < 6 ? (
            <button
              className="btn dark"
              type="button"
              data-testid="plan-next-btn"
              disabled={(step === 1 && !name.trim()) || saving}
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
              onClick={() => void handleFinishPlan()}
            >
              {planned ? '儲存並返回專案主頁' : '完成規劃，進入專案主頁'}
            </button>
          )}
        </div>
      </footer>
    </div>
  );
}
