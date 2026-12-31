'use client';

import { IconX } from '@/components/Icons';
import { getValidMilestones } from '@/lib/dependencies';
import {
  computeValidCompletionStats,
  getEffectiveTaskStatus,
  type ProjectSnapshot,
  type TaskRecord,
} from '@/lib/types';

export interface ProjectClosurePanelProps {
  snapshot: ProjectSnapshot;
  isPm: boolean;
  saving?: boolean;
  errorMsg?: string;
  onClosePanel: () => void;
  onInspectTask: (task: TaskRecord) => void;
  onVerifyMilestone: (milestoneId: string) => Promise<void> | void;
  onConfirmCloseProject: () => Promise<void> | void;
  onReopenProject: () => Promise<void> | void;
}

export function ProjectClosurePanel({
  snapshot,
  isPm,
  saving = false,
  errorMsg = '',
  onClosePanel,
  onInspectTask,
  onVerifyMilestone,
  onConfirmCloseProject,
  onReopenProject,
}: ProjectClosurePanelProps) {
  const project = snapshot.project;
  const planJson = project.plan_json;
  const taskStates = planJson?.taskStates ?? {};
  const verifiedMap = planJson?.verifiedMilestones ?? {};
  const isClosed = Boolean(planJson?.closed);
  const milestones = getValidMilestones(planJson?.milestones ?? []);

  const activeTasks = snapshot.tasks.filter(
    (t) => !taskStates[t.id]?.cancelled && !taskStates[t.id]?.trashed
  );
  const cancelledTasks = snapshot.tasks.filter((t) => Boolean(taskStates[t.id]?.cancelled));
  const incompleteTasks = activeTasks.filter(
    (t) => t.progress_status !== 'done' || Boolean(taskStates[t.id]?.handoffStage)
  );
  const stats = computeValidCompletionStats(snapshot.tasks, taskStates);
  const unverifiedMilestones = milestones.filter(
    (m) => !(verifiedMap[m.id] || m.st === 'ok')
  );

  const looseTasks = activeTasks.filter(
    (t) => !t.milestone_id || !milestones.some((m) => m.id === t.milestone_id)
  );
  const canClose =
    isPm &&
    !isClosed &&
    activeTasks.length > 0 &&
    incompleteTasks.length === 0 &&
    unverifiedMilestones.length === 0;

  return (
    <div className="ov" data-testid="project-closure-drawer">
      <button
        type="button"
        className="bg"
        aria-label="關閉結案檢查"
        onClick={onClosePanel}
      />
      <section className="dr pa-drawer" role="dialog" aria-modal="true" aria-label="專案結案與成果回看">
        <div className="pa-top-line">
          <span className="pa-crumb">
            {isClosed ? '專案已結案 · 成果回看' : '結案前檢查'}
          </span>
          <button
            type="button"
            className="pa-ico-btn"
            data-testid="closure-close-btn"
            aria-label="關閉"
            onClick={onClosePanel}
          >
            <IconX />
          </button>
        </div>

        <h2 style={{ margin: '2px 0 4px', fontSize: 20 }}>
          {isClosed ? `${project.name}（已結案）` : '最後核對一次交付成果'}
        </h2>
        <p className="pa-sub">
          完成 {stats.done} / {stats.total}（{cancelledTasks.length} 項已取消不計入）
          {project.deliverable ? ` · 預期成果：${project.deliverable}` : ''}
        </p>

        {errorMsg && (
          <div className="pa-issue-alert" role="alert">
            {errorMsg}
          </div>
        )}

        {!isClosed && incompleteTasks.length > 0 && (
          <div className="pa-handoff-box warn" data-testid="closure-incomplete-warning">
            <strong>尚有 {incompleteTasks.length} 項有效任務未驗收完成</strong>
            <p className="pa-sub" style={{ margin: '4px 0 8px' }}>
              結案不會自動把未交付任務標為完成；請先逐一驗收或取消不再執行的項目：
            </p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {incompleteTasks.map((t) => {
                const eff = getEffectiveTaskStatus(t, taskStates);
                return (
                  <button
                    key={t.id}
                    type="button"
                    className="closure-task-link"
                    onClick={() => {
                      onClosePanel();
                      onInspectTask(t);
                    }}
                  >
                    <span>{t.title}</span>
                    <span className="pa-sub">
                      {eff === 'review'
                        ? '待驗收 →'
                        : eff === 'blocked'
                          ? '卡關中 →'
                          : '未完成 →'}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Milestones checklist & verified outcomes */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {milestones.map((m) => {
            const msTasks = activeTasks.filter((t) => t.milestone_id === m.id);
            const msPending = msTasks.filter(
              (t) => t.progress_status !== 'done' || Boolean(taskStates[t.id]?.handoffStage)
            );
            const verified = Boolean(verifiedMap[m.id] || m.st === 'ok');
            return (
              <div key={m.id} className="closure-ms-card" data-testid={`closure-ms-${m.id}`}>
                <div className="pa-expand-head">
                  <strong>◆ {m.name}</strong>
                  {verified ? (
                    <span className="pa-positive" style={{ fontSize: 13 }}>
                      ✓ 已核對
                    </span>
                  ) : msPending.length > 0 ? (
                    <span className="pa-sub">尚有 {msPending.length} 項未完成</span>
                  ) : isPm ? (
                    <button
                      type="button"
                      className="pa-btn-outline"
                      data-testid={`closure-verify-ms-${m.id}`}
                      disabled={saving}
                      onClick={() => void onVerifyMilestone(m.id)}
                    >
                      {msTasks.length > 0 ? '成果已達成 ✓' : '確認略過空里程碑'}
                    </button>
                  ) : (
                    <span className="pa-sub">待 PM 核對</span>
                  )}
                </div>

                {msTasks
                  .filter((t) => t.progress_status === 'done')
                  .map((t) => {
                    const st = taskStates[t.id];
                    const latestVer = st?.versions?.[st.versions.length - 1];
                    return (
                      <details key={t.id} className="closure-done-detail">
                        <summary>✓ {t.title}</summary>
                        <div className="pa-sub" style={{ paddingLeft: 10 }}>
                          {st?.criteria && <div>驗收條件：{st.criteria}</div>}
                          {latestVer && (
                            <div>
                              第 {latestVer.version} 版（{latestVer.kind}）：{latestVer.value}
                            </div>
                          )}
                        </div>
                      </details>
                    );
                  })}
              </div>
            );
          })}

          {looseTasks.length > 0 && (
            <div className="closure-ms-card">
              <strong>未歸屬里程碑之任務（{looseTasks.length}）</strong>
              {looseTasks
                .filter((t) => t.progress_status === 'done')
                .map((t) => (
                  <div key={t.id} className="pa-sub" style={{ marginTop: 4 }}>
                    ✓ {t.title}
                  </div>
                ))}
            </div>
          )}

          {cancelledTasks.length > 0 && (
            <details className="pa-preview-details">
              <summary>已取消之任務紀錄 · {cancelledTasks.length}</summary>
              <div className="pa-versions-list">
                {cancelledTasks.map((t) => (
                  <div key={t.id} className="pa-sub" style={{ padding: '4px 0' }}>
                    · {t.title}（{taskStates[t.id]?.cancelReason || '未填寫原因'}）
                  </div>
                ))}
              </div>
            </details>
          )}
        </div>

        <div className="pa-d-foot" style={{ marginTop: 12 }}>
          <div className="pa-foot-left">
            {isClosed && (
              <span className="pa-positive">✓ 專案已於結案狀態保留完整紀錄</span>
            )}
          </div>
          <div className="pa-foot-actions">
            <button type="button" className="pa-btn-muted" onClick={onClosePanel}>
              返回
            </button>
            {isPm && isClosed && (
              <button
                type="button"
                className="pa-btn-outline"
                data-testid="closure-reopen-btn"
                disabled={saving}
                onClick={() => void onReopenProject()}
              >
                重新開啟專案
              </button>
            )}
            {isPm && !isClosed && (
              <button
                type="button"
                className="pa-btn-solid"
                data-testid="closure-confirm-btn"
                disabled={saving || !canClose}
                onClick={() => void onConfirmCloseProject()}
              >
                {saving
                  ? '結案中...'
                  : canClose
                    ? '確認結案 ✓'
                    : activeTasks.length === 0
                      ? '至少需 1 項已完成任務'
                      : incompleteTasks.length > 0
                        ? '尚有未完成任務'
                        : '請先核對全部里程碑'}
              </button>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
