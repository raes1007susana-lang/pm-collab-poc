'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { MemberAvatarStack } from '@/components/MemberIdentity';
import { formatMDW } from '@/lib/dates';
import {
  EFFECTIVE_STATUS_LABELS,
  getEffectiveTaskStatus,
  getTaskAssigneeIds,
  getTaskOverdueDays,
  resolveMemberDisplayName,
  type AssigneeOption,
  type DeliverableFormat,
  type ProjectSnapshot,
  type TaskRecord,
} from '@/lib/types';

export interface AssigneeWorkDraft {
  result: string;
  memo: string;
  issue: string;
  fileName: string;
  clientRequestId: string;
}

export interface AssigneeWorkViewProps {
  snapshot: ProjectSnapshot;
  today: string;
  initialTaskId?: string | null;
  onAction: (
    task: TaskRecord,
    action: 'start_working' | 'deliver' | 'report_blocker' | 'unblock',
    payload?: {
      kind?: DeliverableFormat;
      value?: string;
      fileName?: string;
      fileSize?: number;
      note?: string;
      issue?: string;
      clientRequestId?: string;
    }
  ) => Promise<{ ok: boolean; error?: string }>;
  onToggleBoardBelow?: () => void;
  boardBelowOpen?: boolean;
}

function makeClientId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `req-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function AssigneeWorkView({
  snapshot,
  today,
  initialTaskId = null,
  onAction,
  onToggleBoardBelow,
  boardBelowOpen = false,
}: AssigneeWorkViewProps) {
  const project = snapshot.project;
  const taskStates = useMemo(() => project.plan_json?.taskStates ?? {}, [project.plan_json?.taskStates]);
  const taskAssignees = useMemo(
    () => project.plan_json?.taskAssignees ?? {},
    [project.plan_json?.taskAssignees]
  );
  const memberNicknames = useMemo(
    () => project.plan_json?.memberNicknames ?? {},
    [project.plan_json?.memberNicknames]
  );
  const actorMemberId = snapshot.actor.memberId;
  const actorKey = actorMemberId || snapshot.actor.email || snapshot.actor.displayName || 'member';
  const projectClosed = Boolean(project.plan_json?.closed);

  const pmOption = useMemo(
    () => snapshot.assignees.find((a) => a.role === 'pm') ?? null,
    [snapshot.assignees]
  );
  const pmDisplayName = pmOption
    ? resolveMemberDisplayName(pmOption, { actorMemberId, isPmActor: false, memberNicknames })
    : '專案負責人';

  // Tasks belonging to this collaborator (non-trashed), prioritized by urgency
  const myTasks = useMemo(() => {
    const order = {
      revise: 0,
      due_today: 1,
      todo: 2,
      in_progress: 2,
      blocked: 3,
      review: 4,
      done: 5,
      cancelled: 6,
    };

    const mine = snapshot.tasks.filter((t) => {
      const st = taskStates[t.id];
      if (st?.trashed) return false;
      const owners = getTaskAssigneeIds(t, taskAssignees);
      if (actorMemberId) return owners.includes(actorMemberId);
      return true;
    });

    return [...mine].sort((a, b) => {
      const ea = getEffectiveTaskStatus(a, taskStates);
      const eb = getEffectiveTaskStatus(b, taskStates);
      const rank = (t: TaskRecord, eff: string) => {
        if (eff === 'revise') return order.revise;
        if (eff === 'blocked') return order.blocked;
        if (eff === 'review') return order.review;
        if (eff === 'done') return order.done;
        if (eff === 'cancelled') return order.cancelled;
        if (t.due_date && t.due_date <= today) return order.due_today;
        return order.todo;
      };
      const ra = rank(a, ea);
      const rb = rank(b, eb);
      if (ra !== rb) return ra - rb;
      return String(a.due_date || '9999').localeCompare(b.due_date || '9999');
    });
  }, [actorMemberId, snapshot.tasks, taskAssignees, taskStates, today]);

  const [selectedTaskId, setSelectedTaskId] = useState<string>(() => {
    if (initialTaskId && myTasks.some((t) => t.id === initialTaskId)) return initialTaskId;
    return myTasks.find((t) => {
      const eff = getEffectiveTaskStatus(t, taskStates);
      return eff !== 'done' && eff !== 'cancelled';
    })?.id ?? myTasks[0]?.id ?? '';
  });

  useEffect(() => {
    if (initialTaskId && myTasks.some((t) => t.id === initialTaskId)) {
      setSelectedTaskId(initialTaskId);
    } else if (!selectedTaskId || !myTasks.some((t) => t.id === selectedTaskId)) {
      const firstActive = myTasks.find((t) => {
        const eff = getEffectiveTaskStatus(t, taskStates);
        return eff !== 'done' && eff !== 'cancelled';
      });
      if (firstActive || myTasks[0]) {
        setSelectedTaskId((firstActive ?? myTasks[0]).id);
      }
    }
  }, [initialTaskId, myTasks, selectedTaskId, taskStates]);

  const activeTask = useMemo(
    () => myTasks.find((t) => t.id === selectedTaskId) ?? null,
    [myTasks, selectedTaskId]
  );

  const [mode, setMode] = useState<'deliver' | 'issue'>('deliver');
  const [drafts, setDrafts] = useState<Record<string, AssigneeWorkDraft>>({});
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [successMsg, setSuccessMsg] = useState('');
  const pendingFilesRef = useRef<Record<string, File | null>>({});

  // Restore draft from sessionStorage isolated by project + actor + task
  useEffect(() => {
    if (!activeTask) return;
    setMode('deliver');
    setErrorMsg('');
    const storageKey = `pm-collab-work-draft:${project.id}:${actorKey}:${activeTask.id}`;
    try {
      const raw = window.sessionStorage.getItem(storageKey);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<AssigneeWorkDraft>;
        setDrafts((prev) => ({
          ...prev,
          [activeTask.id]: {
            result: parsed.result ?? '',
            memo: parsed.memo ?? '',
            issue: parsed.issue ?? '',
            fileName: parsed.fileName ?? '',
            clientRequestId: parsed.clientRequestId || makeClientId(),
          },
        }));
      }
    } catch {
      // ignore storage errors
    }
  }, [activeTask, actorKey, project.id]);

  const currentDraft: AssigneeWorkDraft = activeTask
    ? drafts[activeTask.id] ?? {
        result: '',
        memo: '',
        issue: '',
        fileName: '',
        clientRequestId: makeClientId(),
      }
    : { result: '', memo: '', issue: '', fileName: '', clientRequestId: '' };

  function updateDraft(patch: Partial<AssigneeWorkDraft>) {
    if (!activeTask) return;
    const next: AssigneeWorkDraft = {
      ...currentDraft,
      ...patch,
      clientRequestId: patch.clientRequestId ?? (currentDraft.clientRequestId || makeClientId()),
    };
    setDrafts((prev) => ({ ...prev, [activeTask.id]: next }));
    const storageKey = `pm-collab-work-draft:${project.id}:${actorKey}:${activeTask.id}`;
    try {
      window.sessionStorage.setItem(storageKey, JSON.stringify(next));
    } catch {
      // ignore quota error
    }
  }

  function clearDraft(taskId: string) {
    setDrafts((prev) => {
      const copy = { ...prev };
      delete copy[taskId];
      return copy;
    });
    delete pendingFilesRef.current[taskId];
    const storageKey = `pm-collab-work-draft:${project.id}:${actorKey}:${taskId}`;
    try {
      window.sessionStorage.removeItem(storageKey);
    } catch {
      // ignore
    }
  }

  const actionableTasks = myTasks.filter((t) => {
    const eff = getEffectiveTaskStatus(t, taskStates);
    return eff === 'revise' || eff === 'todo' || eff === 'in_progress';
  });
  const waitingTasks = myTasks.filter((t) => {
    const eff = getEffectiveTaskStatus(t, taskStates);
    return eff === 'blocked' || eff === 'review';
  });
  const finishedTasks = myTasks.filter((t) => {
    const eff = getEffectiveTaskStatus(t, taskStates);
    return eff === 'done' || eff === 'cancelled';
  });

  if (myTasks.length === 0) {
    return (
      <section className="assign-work-shell" data-testid="assignee-focused-empty">
        <div className="assign-work-card">
          <div className="assign-kicker">{project.name}</div>
          <h1 className="assign-h1">目前沒有指派給你的待交任務</h1>
          <p className="assign-sub">
            {pmDisplayName} 尚未指派具體任務給你，你可以先展開下方專案清單查看整體進度。
          </p>
          {onToggleBoardBelow && (
            <button type="button" className="btn dark" onClick={onToggleBoardBelow}>
              {boardBelowOpen ? '收起專案清單' : '查看專案清單與時程'}
            </button>
          )}
        </div>
      </section>
    );
  }

  const activeState = activeTask ? taskStates[activeTask.id] : undefined;
  const activeEff = activeTask ? getEffectiveTaskStatus(activeTask, taskStates) : 'todo';
  const activeOverdueDays = activeTask ? getTaskOverdueDays(activeTask, taskStates, today) : 0;
  const activeFormat: DeliverableFormat = activeState?.format || '連結';
  const activeVersions = activeState?.versions ?? [];
  const activeHistory = activeState?.history ?? [];
  const activeOwners = activeTask
    ? (() => {
        const idSet = new Set(getTaskAssigneeIds(activeTask, taskAssignees));
        return snapshot.assignees.filter((a) => idSet.has(a.id));
      })()
    : ([] as AssigneeOption[]);

  async function handleSubmitDeliver() {
    if (!activeTask || submitting) return;
    setErrorMsg('');
    setSuccessMsg('');

    const fileObj = pendingFilesRef.current[activeTask.id] ?? null;
    if (activeFormat === '連結') {
      const val = currentDraft.result.trim();
      try {
        if (!/^https?:\/\//i.test(val) || !new URL(val).hostname) {
          setErrorMsg('請貼上完整連結，需以 https:// 或 http:// 開頭。');
          return;
        }
      } catch {
        setErrorMsg('請貼上完整連結，需以 https:// 或 http:// 開頭。');
        return;
      }
    } else if (activeFormat === '文字') {
      if (!currentDraft.result.trim()) {
        setErrorMsg('請先填寫要交付的文字內容。');
        return;
      }
    } else if (activeFormat === '檔案') {
      if (!fileObj) {
        setErrorMsg(
          currentDraft.fileName
            ? `連線或重整後需重新選取檔案，請重新選擇「${currentDraft.fileName}」。`
            : '請先選擇要交付的檔案。'
        );
        return;
      }
    }

    const reqId = currentDraft.clientRequestId || makeClientId();
    if (!currentDraft.clientRequestId) {
      updateDraft({ clientRequestId: reqId });
    }

    setSubmitting(true);
    try {
      const res = await onAction(activeTask, 'deliver', {
        kind: activeFormat,
        value: activeFormat === '檔案' ? fileObj!.name : currentDraft.result.trim(),
        fileName: fileObj?.name,
        fileSize: fileObj?.size,
        note: currentDraft.memo.trim(),
        clientRequestId: reqId,
      });
      if (!res.ok) {
        // Retain all typed content + file name prompt for safe retry
        setErrorMsg(res.error || '送出失敗，已保留你填寫的內容，請再按一次重送。');
        return;
      }
      clearDraft(activeTask.id);
      setSuccessMsg(`已送出第 ${activeVersions.length + 1} 版成果，正在等待 ${pmDisplayName} 驗收。`);
    } catch {
      setErrorMsg('網路連線失敗，系統已保留你填寫的內容，恢復連線後可直接再送一次。');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleReportBlocker() {
    if (!activeTask || submitting) return;
    setErrorMsg('');
    setSuccessMsg('');
    if (!currentDraft.issue.trim()) {
      setErrorMsg('請先寫一句你卡住的地方與希望對方決定的事。');
      return;
    }
    setSubmitting(true);
    try {
      const res = await onAction(activeTask, 'report_blocker', {
        issue: currentDraft.issue.trim(),
      });
      if (!res.ok) {
        setErrorMsg(res.error || '回報失敗，文字已保留，請重試。');
        return;
      }
      updateDraft({ issue: '' });
      setMode('deliver');
      setSuccessMsg(`已通知 ${pmDisplayName}，期限尚未更動。`);
    } catch {
      setErrorMsg('網路連線失敗，已保留文字，請重試。');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section className="assign-work-shell" data-testid="assignee-focused-workspace">
      {/* Task Picker Strip: Today / Needs Revision / Waiting / Done */}
      <div className="assign-queue-bar" aria-label="我的任務切換">
        <div className="assign-queue-head">
          <strong>我的待交清單（{actionableTasks.length} 項待交）</strong>
          {onToggleBoardBelow && (
            <button
              type="button"
              className="link"
              data-testid="assignee-toggle-board-btn"
              onClick={onToggleBoardBelow}
            >
              {boardBelowOpen ? '收起專案全貌 ▴' : '展開專案清單與甘特圖 ▾'}
            </button>
          )}
        </div>
        <div className="assign-tabs" role="tablist">
          {[...actionableTasks, ...waitingTasks, ...finishedTasks].map((t) => {
            const eff = getEffectiveTaskStatus(t, taskStates);
            const lateDays = getTaskOverdueDays(t, taskStates, today);
            const selected = t.id === activeTask?.id;
            return (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={selected}
                data-testid={`assignee-task-tab-${t.id}`}
                className={`assign-tab ${selected ? 'active' : ''} eff-${eff}`}
                onClick={() => setSelectedTaskId(t.id)}
              >
                <span className="assign-tab-badge">
                  {eff === 'revise'
                    ? '要補充'
                    : lateDays > 0
                      ? `逾期 ${lateDays} 天`
                      : t.due_date === today && eff !== 'review' && eff !== 'done'
                        ? '今天要交'
                        : EFFECTIVE_STATUS_LABELS[eff]}
                </span>
                <span className="assign-tab-title">{t.title}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Main Split Card: Left Contract / Right Deliver or Blocker */}
      {activeTask && (
        <div className="assign-work-grid" data-testid={`assignee-work-card-${activeTask.id}`}>
          {/* Left: Contract Details (4 core questions answered immediately) */}
          <div className="assign-contract-col">
            <div className="assign-kicker">{project.name}</div>
            <h1 className="assign-h1" data-testid="assignee-task-title">
              {activeTask.title}
            </h1>

            <div className="assign-meta-row">
              <span className={`pa-eff-badge eff-${activeEff}`} data-testid="assignee-task-status">
                {EFFECTIVE_STATUS_LABELS[activeEff]}
              </span>
              {activeOverdueDays > 0 ? (
                <span className="pa-eff-badge eff-late" data-testid="assignee-overdue-badge">
                  已逾期 {activeOverdueDays} 天
                </span>
              ) : (
                <span className="assign-due-txt">
                  {activeTask.due_date ? `${formatMDW(activeTask.due_date)} 到期` : '日期待定'}
                  {' · '}交 {activeFormat}
                </span>
              )}
            </div>

            <div className="assign-who-line">
              <MemberAvatarStack
                members={activeOwners}
                actorMemberId={actorMemberId}
                isPmActor={false}
                memberNicknames={memberNicknames}
                size="sm"
                showNames
                fallbackText="我"
              />
              <span className="assign-arrow">→</span>
              <span>由 {pmDisplayName} 指派及驗收</span>
            </div>

            <div className="assign-rule" />

            <h2 className="assign-h2">怎樣算做好？</h2>
            <p className="assign-criteria" data-testid="assignee-task-criteria">
              {activeState?.criteria?.trim() ||
                `完成「${activeTask.title}」並附上${activeFormat}讓 ${pmDisplayName} 確認。`}
            </p>

            {activeState?.description && (
              <details className="assign-details">
                <summary>為什麼需要這份成果？</summary>
                <p className="assign-note">{activeState.description}</p>
              </details>
            )}

            {activeState?.blockerReply && (
              <div className="assign-info ok" data-testid="assignee-pm-reply-banner">
                <strong>{pmDisplayName} 回覆：</strong>
                <span>{activeState.blockerReply}</span>
              </div>
            )}
          </div>

          {/* Right: Focused Deliver / Resubmit / Blocker Panel */}
          <div className="assign-action-col">
            {projectClosed && (
              <div className="assign-info neutral" data-testid="assignee-closed-banner">
                此專案已結案，以下保留最終交件版本與驗收結論供回看。
              </div>
            )}

            {errorMsg && (
              <div className="assign-info warn" role="alert" data-testid="assignee-error-banner">
                {errorMsg}
              </div>
            )}
            {successMsg && (
              <div className="assign-info ok" role="status" data-testid="assignee-success-banner">
                {successMsg}
              </div>
            )}

            {activeEff === 'cancelled' ? (
              <div data-testid="assignee-cancelled-state">
                <h2 className="assign-action-title">這件事不用做了</h2>
                <p className="assign-sub">
                  {activeState?.cancelReason || `${pmDisplayName} 已取消這項任務，原紀錄已保留。`}
                </p>
              </div>
            ) : activeEff === 'done' ? (
              <div data-testid="assignee-done-state">
                <h2 className="assign-action-title">{pmDisplayName} 已確認完成 ✓</h2>
                <p className="assign-sub">
                  {projectClosed
                    ? '專案已結案，可隨時回看交付內容。'
                    : `這項工作已完成${activeVersions.length > 0 ? `（確認第 ${activeVersions.length} 版）` : ''}。`}
                </p>
                {activeVersions.length > 0 && (
                  <div className="assign-ver-card">
                    <div className="assign-sub">
                      第 {activeVersions.length} 版 · {activeVersions[activeVersions.length - 1].kind}
                    </div>
                    <div className="assign-ver-val">
                      {activeVersions[activeVersions.length - 1].value}
                    </div>
                  </div>
                )}
              </div>
            ) : activeEff === 'review' ? (
              <div data-testid="assignee-review-state">
                <h2 className="assign-action-title">
                  已交第 {activeVersions.length} 版，等 {pmDisplayName} 確認
                </h2>
                <p className="assign-sub">
                  送交驗收中不會計算逾期；若需要補充調整，會在這裡看到具體原因。
                </p>
                {activeVersions.length > 0 && (
                  <div className="assign-ver-card" data-testid="assignee-submitted-version">
                    <div className="assign-sub">
                      第 {activeVersions.length} 版 · {activeVersions[activeVersions.length - 1].kind}
                    </div>
                    <div className="assign-ver-val">
                      {activeVersions[activeVersions.length - 1].value}
                    </div>
                    {activeVersions[activeVersions.length - 1].note && (
                      <div className="assign-sub">
                        說明：{activeVersions[activeVersions.length - 1].note}
                      </div>
                    )}
                  </div>
                )}
              </div>
            ) : activeEff === 'blocked' ? (
              <div data-testid="assignee-blocked-state">
                <h2 className="assign-action-title">已讓 {pmDisplayName} 知道卡點</h2>
                <div className="assign-info warn">{activeTask.blocker}</div>
                <p className="assign-sub" style={{ marginTop: 8 }}>
                  目前等待 {pmDisplayName} 回覆與決定，原有期限尚未更動。
                </p>
                {!projectClosed && (
                  <div className="assign-btn-row">
                    <button
                      type="button"
                      className="btn"
                      data-testid="assignee-unblock-btn"
                      disabled={submitting}
                      onClick={() => void onAction(activeTask, 'unblock')}
                    >
                      已解決，繼續做 ✓
                    </button>
                  </div>
                )}
              </div>
            ) : projectClosed ? (
              <p className="assign-sub">專案已結案，無法再新增交件。</p>
            ) : mode === 'issue' ? (
              <div data-testid="assignee-blocker-form">
                <h2 className="assign-action-title">你需要 {pmDisplayName} 幫什麼忙？</h2>
                <label className="assign-field">
                  <span>遇到的問題與希望對方決定的事</span>
                  <textarea
                    rows={3}
                    data-testid="assignee-blocker-input"
                    value={currentDraft.issue}
                    placeholder="例如：測試帳號還不能登入，可以先提供共用帳號或改期嗎？"
                    onChange={(e) => updateDraft({ issue: e.target.value })}
                  />
                </label>
                <div className="assign-btn-row">
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      setErrorMsg('');
                      setMode('deliver');
                    }}
                  >
                    返回交件
                  </button>
                  <button
                    type="button"
                    className="btn dark"
                    data-testid="assignee-blocker-submit-btn"
                    disabled={submitting}
                    onClick={() => void handleReportBlocker()}
                  >
                    {submitting ? '送出中...' : `送給 ${pmDisplayName}`}
                  </button>
                </div>
              </div>
            ) : (
              <div data-testid="assignee-deliver-form">
                <div className="assign-action-head">
                  <h2 className="assign-action-title">
                    {activeEff === 'revise'
                      ? `補交第 ${activeVersions.length + 1} 版`
                      : `交給 ${pmDisplayName}`}
                  </h2>
                  {activeEff === 'todo' && (
                    <button
                      type="button"
                      className="link"
                      data-testid="assignee-start-working-btn"
                      disabled={submitting}
                      onClick={() => void onAction(activeTask, 'start_working')}
                    >
                      我開始做了 ▸
                    </button>
                  )}
                </div>

                {activeEff === 'revise' && activeState?.supplementReason && (
                  <div className="assign-info warn" data-testid="assignee-revise-reason">
                    <strong>請補充：</strong>
                    <span>{activeState.supplementReason}</span>
                  </div>
                )}

                {activeFormat === '檔案' ? (
                  <div className="assign-field">
                    <span>選擇要交付的檔案</span>
                    <input
                      type="file"
                      data-testid="assignee-deliver-file-input"
                      onChange={(e) => {
                        const f = e.target.files?.[0] ?? null;
                        pendingFilesRef.current[activeTask.id] = f;
                        updateDraft({ fileName: f?.name || '' });
                        setErrorMsg('');
                      }}
                    />
                    <div className="assign-sub" data-testid="assignee-file-status">
                      {pendingFilesRef.current[activeTask.id]
                        ? `已選擇檔案：${currentDraft.fileName}`
                        : currentDraft.fileName
                          ? `請重新選擇「${currentDraft.fileName}」後再送出`
                          : '支援常見文件、圖片或簡報檔案'}
                    </div>
                  </div>
                ) : (
                  <label className="assign-field">
                    <span>{activeFormat === '連結' ? '貼上成果連結' : '填寫交件內容'}</span>
                    {activeFormat === '連結' ? (
                      <input
                        type="url"
                        inputMode="url"
                        autoCapitalize="off"
                        spellCheck={false}
                        data-testid="assignee-deliver-value-input"
                        value={currentDraft.result}
                        placeholder="https://..."
                        onChange={(e) => updateDraft({ result: e.target.value })}
                      />
                    ) : (
                      <textarea
                        rows={3}
                        data-testid="assignee-deliver-value-input"
                        value={currentDraft.result}
                        placeholder="寫下你完成的結果或摘要..."
                        onChange={(e) => updateDraft({ result: e.target.value })}
                      />
                    )}
                  </label>
                )}

                <label className="assign-field">
                  <span>給 {pmDisplayName} 的說明（選填）</span>
                  <textarea
                    rows={2}
                    data-testid="assignee-deliver-memo-input"
                    value={currentDraft.memo}
                    placeholder="例如：檔案已放上雲端硬碟，或補充需要提醒的事。"
                    onChange={(e) => updateDraft({ memo: e.target.value })}
                  />
                </label>

                <div className="assign-btn-row">
                  <button
                    type="button"
                    className="btn"
                    data-testid="assignee-stuck-btn"
                    onClick={() => {
                      setErrorMsg('');
                      setMode('issue');
                    }}
                  >
                    我卡住了
                  </button>
                  <button
                    type="button"
                    className="btn dark"
                    data-testid="assignee-deliver-submit-btn"
                    disabled={submitting}
                    onClick={() => void handleSubmitDeliver()}
                  >
                    {submitting
                      ? '送出中...'
                      : activeEff === 'revise'
                        ? `重新交給 ${pmDisplayName}`
                        : `送出給 ${pmDisplayName}`}
                  </button>
                </div>
                <p className="assign-sub" style={{ marginTop: 8 }}>
                  送出後會等 {pmDisplayName} 驗收；若連線失敗，系統會保留你的文字與紀錄供重送。
                </p>
              </div>
            )}

            {/* Version & History details */}
            {(activeVersions.length > 0 || activeHistory.length > 0) && (
              <details className="assign-details" style={{ marginTop: 14 }}>
                <summary>
                  交件與歷程紀錄 · {activeVersions.length} 版 / {activeHistory.length} 筆
                </summary>
                <div style={{ paddingTop: 6 }}>
                  {[...activeVersions].reverse().map((v) => (
                    <div key={v.version} className="assign-ver-card" style={{ marginBottom: 8 }}>
                      <div className="assign-sub">
                        第 {v.version} 版 · {v.byName} · {v.kind}
                      </div>
                      <div className="assign-ver-val">{v.value}</div>
                      {v.note && <div className="assign-sub">說明：{v.note}</div>}
                      {v.feedback && (
                        <div className="assign-info warn" style={{ marginTop: 6, padding: '6px 10px' }}>
                          請補充：{v.feedback}
                        </div>
                      )}
                    </div>
                  ))}
                  {activeHistory.length > 0 && (
                    <div className="assign-hist-list">
                      {[...activeHistory].reverse().map((h, i) => (
                        <div key={i} className="assign-sub">
                          · {h}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </details>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
