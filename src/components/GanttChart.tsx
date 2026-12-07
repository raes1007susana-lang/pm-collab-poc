'use client';

import { useState } from 'react';
import { addDays, diffDays, formatMD, mondayOf, todayIso } from '@/lib/dates';
import type {
  AssigneeOption,
  PlanMilestone,
  PlanPhase,
  TaskRecord,
} from '@/lib/types';
import { IconChev } from '@/components/Icons';

interface GanttChartProps {
  phases: PlanPhase[];
  milestones: PlanMilestone[];
  tasks: TaskRecord[];
  assignees: AssigneeOption[];
  projectDeadline: string | null;
  projectDeadlineLabel?: string;
  filterMemberId?: string;
  isPm?: boolean;
  onEditSchedule?: () => void;
  compact?: boolean;
}

function getTaskSpan(t: TaskRecord): { s: string; e: string } | null {
  if (t.start_date && t.due_date && t.start_date <= t.due_date) {
    return { s: t.start_date, e: t.due_date };
  }
  if (t.due_date && !t.start_date) {
    // Legacy task with only due_date still displays cleanly as a single-day marker
    return { s: t.due_date, e: t.due_date };
  }
  if (t.start_date && !t.due_date) {
    return { s: t.start_date, e: t.start_date };
  }
  return null;
}

export function GanttChart({
  phases,
  milestones,
  tasks,
  assignees,
  projectDeadline,
  projectDeadlineLabel = 'Deadline',
  filterMemberId = 'all',
  isPm = false,
  onEditSchedule,
  compact = false,
}: GanttChartProps) {
  const [phClosed, setPhClosed] = useState<Record<string, boolean>>({});
  const [msClosed, setMsClosed] = useState<Record<string, boolean>>({});

  const today = todayIso();
  const assigneeMap = new Map(assignees.map((a) => [a.id, a.display_name]));
  const milestoneIds = new Set(milestones.map((m) => m.id));

  const dated: string[] = [];
  for (const ph of phases) {
    if (ph.s && ph.e && ph.s <= ph.e) dated.push(ph.s, ph.e);
  }
  for (const m of milestones) {
    if (m.date) dated.push(m.date);
  }
  for (const t of tasks) {
    const sp = getTaskSpan(t);
    if (sp) dated.push(sp.s, sp.e);
  }

  const unscheduledNames: string[] = [
    ...phases.filter((x) => !(x.s && x.e)).map((x) => x.name || '未命名階段'),
    ...milestones.filter((m) => !m.date).map((m) => m.name || '未命名里程碑'),
    ...tasks.filter((t) => !getTaskSpan(t)).map((t) => t.title || '未命名任務'),
  ];

  // Even when projectDeadline is removed (null), any scheduled task/phase/milestone renders the Gantt chart!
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

  const allDates = [...dated, today];
  if (projectDeadline) {
    allDates.push(projectDeadline);
  }
  allDates.sort();

  const g0 = mondayOf(allDates[0]);
  let g1 = addDays(allDates[allDates.length - 1], 3);
  if (diffDays(g0, g1) < 27) {
    g1 = addDays(g0, 27);
  }

  const span = diffDays(g0, g1) + 1;
  const X = (v: string) => (diffDays(g0, v) / span) * 100;
  const C = (v: string) => ((diffDays(g0, v) + 0.5) / span) * 100;
  const weeks = Math.ceil(span / 7);
  const wkS = mondayOf(today);

  const ticks: Array<{ label: string; left: number; isCurrentWeek: boolean }> = [];
  for (let i = 0; i < span; i += 7) {
    const v = addDays(g0, i);
    ticks.push({
      label: weeks > 10 && (i / 7) % 2 === 1 ? '' : formatMD(v),
      left: (i / span) * 100,
      isCurrentWeek: v === wkS,
    });
  }

  const sortedMilesOf = (phId: string) =>
    milestones
      .filter((m) => m.ph === phId)
      .slice()
      .sort((a, b) =>
        (a.date || '9999') < (b.date || '9999')
          ? -1
          : (a.date || '9999') > (b.date || '9999')
            ? 1
            : 0
      );

  const orderedMiles = phases.flatMap((ph) => sortedMilesOf(ph.id));
  const nextMilestone = orderedMiles.find((m) => m.st !== 'ok') || null;
  const curPhaseId = nextMilestone ? nextMilestone.ph : phases[0]?.id;

  const ungroupedScheduledTasks = tasks
    .filter((t) => (!t.milestone_id || !milestoneIds.has(t.milestone_id)) && getTaskSpan(t))
    .slice()
    .sort((a, b) => (getTaskSpan(a)!.s < getTaskSpan(b)!.s ? -1 : 1));

  const renderTaskBarRow = (t: TaskRecord, indentPx: number) => {
    const sp = getTaskSpan(t);
    if (!sp) return null;
    const L = X(sp.s);
    const W = Math.max(((diffDays(sp.s, sp.e) + 1) / span) * 100, 1.4);
    const end = L + W;
    const done = t.progress_status === 'done';
    const isBlocked = Boolean(t.blocker || t.progress_status === 'blocked') && !done;
    const dim = filterMemberId !== 'all' && t.assignee_member_id !== filterMemberId;
    const ownerName = t.assignee_member_id
      ? assigneeMap.get(t.assignee_member_id) ?? '未分配'
      : '未分配';
    const note = `${ownerName}${isBlocked ? '・卡關' : ''}`;

    return (
      <div
        key={t.id}
        className="grw tk"
        data-testid={`gantt-task-${t.id}`}
        style={dim ? { opacity: 0.3 } : undefined}
      >
        <span
          className="glb"
          style={{
            paddingLeft: indentPx,
            fontSize: compact ? 14 : 15,
            color: done ? 'var(--mute)' : undefined,
          }}
        >
          <span className="nm">{t.title}</span>
        </span>
        <div className="gtk">
          <i
            data-testid={`gantt-task-bar-${t.id}`}
            title={`${t.title}｜${ownerName}｜${formatMD(sp.s)}–${formatMD(sp.e)}`}
            style={{
              position: 'absolute',
              left: `${L}%`,
              width: `${W}%`,
              top: 7,
              height: 14,
              borderRadius: 7,
              background: done ? '#DCE3EA' : 'var(--brand2)',
              boxShadow: isBlocked ? 'inset 4px 0 0 #B06A4C' : undefined,
            }}
          />
          <span
            style={{
              position: 'absolute',
              top: 3,
              fontSize: 13,
              whiteSpace: 'nowrap',
              ...(end > 82
                ? { right: `calc(${100 - L}% + 6px)` }
                : { left: `calc(${end}% + 6px)` }),
              color: isBlocked ? 'var(--warn)' : 'var(--ink2)',
              fontWeight: isBlocked ? 500 : 400,
            }}
          >
            {note}
          </span>
        </div>
        <span />
      </div>
    );
  };

  return (
    <div data-testid="gantt-section">
      <div className="gbox">
        <div className="gin">
          {/* Vertical overlays: current week band, week grid, Today marker, independent Project Deadline marker */}
          <div className="gov">
            <i
              style={{
                position: 'absolute',
                left: `${X(wkS)}%`,
                width: `${(7 / span) * 100}%`,
                top: 0,
                bottom: 0,
                background: 'rgba(127, 153, 180, 0.09)',
              }}
            />
            {ticks.map((tk, idx) => (
              <i
                key={idx}
                style={{
                  position: 'absolute',
                  left: `${tk.left}%`,
                  top: 0,
                  bottom: 0,
                  borderLeft: '1px solid var(--row)',
                }}
              />
            ))}
            {/* Today vertical line */}
            <i
              style={{
                position: 'absolute',
                left: `${C(today)}%`,
                top: 52,
                bottom: 0,
                width: 2,
                background: '#B06A4C',
              }}
            />
            <span
              style={{
                position: 'absolute',
                left: `${C(today)}%`,
                top: 50,
                transform: 'translate(-50%, -100%)',
                fontSize: 12,
                color: '#fff',
                background: '#B06A4C',
                borderRadius: 4,
                padding: '0 6px',
                fontWeight: 700,
                whiteSpace: 'nowrap',
              }}
            >
              今日
            </span>

            {/* Independent Project Deadline vertical line (rendered ONLY when projectDeadline is set) */}
            {projectDeadline && (
              <>
                <i
                  data-testid="gantt-deadline-line"
                  style={{
                    position: 'absolute',
                    left: `${C(projectDeadline)}%`,
                    top: 52,
                    bottom: 0,
                    width: 2,
                    background: 'var(--brand)',
                  }}
                />
                <span
                  data-testid="gantt-deadline-badge"
                  title={`${projectDeadlineLabel} ${projectDeadline}`}
                  style={{
                    position: 'absolute',
                    left: `${C(projectDeadline)}%`,
                    top: 50,
                    transform: 'translate(-85%, -100%)',
                    fontSize: 12,
                    color: '#fff',
                    background: 'var(--brand)',
                    borderRadius: 4,
                    padding: '0 6px',
                    fontWeight: 700,
                    whiteSpace: 'nowrap',
                  }}
                >
                  {projectDeadlineLabel || 'Deadline'} {formatMD(projectDeadline)}
                </span>
              </>
            )}
          </div>

          {/* Header tick row */}
          <div className="grw hd">
            <span />
            <div style={{ position: 'relative', height: '100%' }}>
              {ticks.map((tk, idx) => (
                <span
                  key={idx}
                  style={{
                    position: 'absolute',
                    top: 6,
                    left: `calc(${tk.left}% + 4px)`,
                    color: tk.isCurrentWeek ? 'var(--ink)' : undefined,
                    fontWeight: tk.isCurrentWeek ? 700 : 400,
                  }}
                >
                  {tk.label}
                </span>
              ))}
            </div>
            <span />
          </div>

          {/* Phase -> Milestone -> Task rows */}
          {phases.map((ph) => {
            const isPhOpen = !phClosed[ph.id];
            const isCurrentPh = ph.id === curPhaseId;
            const phMiles = sortedMilesOf(ph.id);

            return (
              <div key={ph.id}>
                <div className="grw ph">
                  <span
                    className="glb"
                    style={{
                      paddingLeft: 12,
                      fontWeight: 700,
                      color: isCurrentPh ? undefined : 'var(--ink2)',
                    }}
                  >
                    <button
                      type="button"
                      className="gcar"
                      aria-expanded={isPhOpen}
                      aria-label={isPhOpen ? '收合階段' : '展開階段'}
                      onClick={() =>
                        setPhClosed((prev) => ({ ...prev, [ph.id]: !prev[ph.id] }))
                      }
                    >
                      <IconChev />
                    </button>
                    <span className="nm">{ph.name || '未命名階段'}</span>
                  </span>
                  <div className="gtk">
                    {ph.s && ph.e && ph.s <= ph.e && (
                      <i
                        title={`${ph.name} ${formatMD(ph.s)}–${formatMD(ph.e)}`}
                        style={{
                          position: 'absolute',
                          left: `${X(ph.s)}%`,
                          width: `${((diffDays(ph.s, ph.e) + 1) / span) * 100}%`,
                          top: 4,
                          height: 20,
                          borderRadius: 10,
                          background: isCurrentPh ? '#9FB2C6' : '#DCE3EA',
                        }}
                      />
                    )}
                  </div>
                  <span />
                </div>

                {isPhOpen &&
                  phMiles.map((m) => {
                    const mTasks = tasks
                      .filter((t) => t.milestone_id === m.id && getTaskSpan(t))
                      .slice()
                      .sort((a, b) =>
                        getTaskSpan(a)!.s < getTaskSpan(b)!.s ? -1 : 1
                      );
                    const isMsOpen = !msClosed[m.id];
                    const isNext = nextMilestone && nextMilestone.id === m.id;
                    const diaStyle: React.CSSProperties =
                      m.st === 'ok'
                        ? { background: 'var(--brand)' }
                        : m.st === 'fix'
                          ? { border: '3px solid #A0662F', background: '#fff' }
                          : isNext
                            ? { border: '3px solid var(--brand)', background: '#fff' }
                            : { border: '2px solid #9FAFC1', background: '#fff' };

                    return (
                      <div key={m.id}>
                        <div className="grw ms">
                          <span
                            className="glb"
                            style={{
                              paddingLeft: 32,
                              fontSize: 15,
                              fontWeight: isNext ? 700 : 400,
                              color:
                                m.st === 'ok'
                                  ? 'var(--ink3)'
                                  : isNext
                                    ? 'var(--ink)'
                                    : 'var(--ink2)',
                            }}
                          >
                            {mTasks.length > 0 ? (
                              <button
                                type="button"
                                className="gcar"
                                aria-expanded={isMsOpen}
                                aria-label={isMsOpen ? '收合里程碑' : '展開里程碑'}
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
                            />
                            <span className="nm">{m.name || '未命名里程碑'}</span>
                          </span>
                          <div className="gtk">
                            {m.date ? (
                              <>
                                <i
                                  title={`${m.name} ${formatMD(m.date)}`}
                                  style={{
                                    position: 'absolute',
                                    left: `calc(${C(m.date)}% - 7px)`,
                                    top: 7,
                                    width: 14,
                                    height: 14,
                                    transform: 'rotate(45deg)',
                                    ...diaStyle,
                                  }}
                                />
                                {isNext && (
                                  <span
                                    style={{
                                      position: 'absolute',
                                      left: `calc(${C(m.date)}% + 14px)`,
                                      top: 3,
                                      fontSize: 13,
                                      color: 'var(--brand)',
                                      fontWeight: 500,
                                      whiteSpace: 'nowrap',
                                    }}
                                  >
                                    {formatMD(m.date)}
                                  </span>
                                )}
                              </>
                            ) : (
                              <span
                                style={{
                                  position: 'absolute',
                                  left: 4,
                                  top: 3,
                                  fontSize: 13,
                                  color: 'var(--mute)',
                                }}
                              >
                                未排程
                              </span>
                            )}
                          </div>
                          <span />
                        </div>

                        {isMsOpen && mTasks.map((t) => renderTaskBarRow(t, 58))}
                      </div>
                    );
                  })}
              </div>
            );
          })}

          {/* Scheduled tasks not bound to a specific milestone (including existing legacy tasks) */}
          {ungroupedScheduledTasks.length > 0 && (
            <div>
              {phases.length > 0 && (
                <div className="grw ph">
                  <span
                    className="glb"
                    style={{ paddingLeft: 20, fontWeight: 700, color: 'var(--ink2)' }}
                  >
                    <span className="nm">一般任務</span>
                  </span>
                  <div className="gtk" />
                  <span />
                </div>
              )}
              {ungroupedScheduledTasks.map((t) =>
                renderTaskBarRow(t, phases.length > 0 ? 36 : 20)
              )}
            </div>
          )}
        </div>
      </div>

      {unscheduledNames.length > 0 && (
        <p className="uns">未排程：{unscheduledNames.join('、')}</p>
      )}
    </div>
  );
}
