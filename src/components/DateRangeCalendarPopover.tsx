'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { addDays, diffDays, formatMD, todayIso } from '@/lib/dates';

interface DateRangeCalendarPopoverProps {
  mode?: 'range' | 'single';
  startDate: string | null;
  dueDate: string | null;
  disabled?: boolean;
  isError?: boolean;
  isTrial?: boolean;
  milestoneDate?: string | null;
  label: string;
  triggerLabel?: string;
  triggerClassName?: string;
  testId?: string;
  onChangeRange: (nextStart: string | null, nextDue: string | null) => void;
}

const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];

function toIso(y: number, m0: number, d: number): string {
  return `${y}-${String(m0 + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function parseYm(iso: string | null): { y: number; m0: number } {
  const base = iso && /^\d{4}-\d{2}-\d{2}$/.test(iso) ? iso : todayIso();
  const [y, m] = base.split('-').map(Number);
  return { y, m0: (m || 1) - 1 };
}

export function DateRangeCalendarPopover({
  mode = 'range',
  startDate,
  dueDate,
  disabled = false,
  isError = false,
  isTrial = false,
  milestoneDate = null,
  label,
  triggerLabel,
  triggerClassName = '',
  testId,
  onChangeRange,
}: DateRangeCalendarPopoverProps) {
  const today = todayIso();
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popRef = useRef<HTMLDivElement | null>(null);

  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const initialYm = parseYm(startDate || dueDate || today);
  const [viewYear, setViewYear] = useState(initialYm.y);
  const [viewMonth0, setViewMonth0] = useState(initialYm.m0);
  const [pickStart, setPickStart] = useState<string | null>(null);
  const [hoverIso, setHoverIso] = useState<string | null>(null);

  const updatePos = useCallback(() => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const popW = popRef.current?.offsetWidth || 292;
    const popH = popRef.current?.offsetHeight || (mode === 'range' ? 350 : 300);
    const left = Math.max(10, Math.min(rect.left, window.innerWidth - popW - 10));
    const spaceBelow = window.innerHeight - rect.bottom;
    const rawTop =
      spaceBelow >= popH + 10 || rect.top < popH + 10
        ? Math.min(rect.bottom + 6, window.innerHeight - popH - 10)
        : rect.top - popH - 6;
    setPos({ top: Math.max(10, rawTop), left });
  }, [mode]);

  useEffect(() => {
    if (!open) return;
    updatePos();
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (
        popRef.current &&
        !popRef.current.contains(target) &&
        triggerRef.current &&
        !triggerRef.current.contains(target)
      ) {
        setOpen(false);
        setPickStart(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        setPickStart(null);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('scroll', updatePos, true);
    window.addEventListener('resize', updatePos);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('scroll', updatePos, true);
      window.removeEventListener('resize', updatePos);
    };
  }, [open, updatePos]);

  const cells = useMemo(() => {
    const firstWeekday = new Date(viewYear, viewMonth0, 1).getDay();
    const daysInMonth = new Date(viewYear, viewMonth0 + 1, 0).getDate();
    const out: Array<{ iso: string; day: number } | null> = [];
    for (let i = 0; i < firstWeekday; i++) out.push(null);
    for (let d = 1; d <= daysInMonth; d++) {
      out.push({ iso: toIso(viewYear, viewMonth0, d), day: d });
    }
    return out;
  }, [viewYear, viewMonth0]);

  const displayRange = useMemo((): { start: string | null; end: string | null } => {
    if (mode === 'single') {
      return { start: dueDate || startDate, end: dueDate || startDate };
    }
    if (pickStart) {
      const h = hoverIso || pickStart;
      return h >= pickStart ? { start: pickStart, end: h } : { start: h, end: pickStart };
    }
    return {
      start: startDate || dueDate,
      end: dueDate || startDate,
    };
  }, [dueDate, hoverIso, mode, pickStart, startDate]);

  const shiftMonth = (delta: number) => {
    const d = new Date(viewYear, viewMonth0 + delta, 1);
    setViewYear(d.getFullYear());
    setViewMonth0(d.getMonth());
  };

  const applyPresetDays = (daysCount: number) => {
    const base = pickStart || startDate || today;
    const end = addDays(base, Math.max(0, daysCount - 1));
    onChangeRange(base, end);
    setPickStart(null);
    setOpen(false);
  };

  const defaultButtonText = useMemo(() => {
    if (triggerLabel) return triggerLabel;
    if (mode === 'single') {
      return dueDate ? `目標 ${formatMD(dueDate)}` : '設目標日';
    }
    if (startDate && dueDate && startDate !== dueDate) {
      return `${formatMD(startDate)} – ${formatMD(dueDate)}`;
    }
    if (dueDate) return `${formatMD(dueDate)} 截止`;
    if (startDate) return `${formatMD(startDate)} 開始`;
    return '選日期區間';
  }, [dueDate, mode, startDate, triggerLabel]);

  const daySpan =
    displayRange.start && displayRange.end
      ? Math.max(1, diffDays(displayRange.start, displayRange.end) + 1)
      : 0;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        data-testid={testId}
        aria-label={label}
        aria-expanded={open}
        className={`drc-trigger${isError ? ' err' : ''}${isTrial ? ' proposed' : ''}${
          !startDate && !dueDate ? ' empty' : ''
        }${triggerClassName ? ` ${triggerClassName}` : ''}`}
        onClick={() => {
          if (disabled) return;
          if (!open) {
            const ym = parseYm(startDate || dueDate || today);
            setViewYear(ym.y);
            setViewMonth0(ym.m0);
            setPickStart(null);
            setHoverIso(null);
            updatePos();
          }
          setOpen((v) => !v);
        }}
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect width="18" height="18" x="3" y="4" rx="2" />
          <path d="M16 2v4M8 2v4M3 10h18" />
        </svg>
        <span>{defaultButtonText}</span>
      </button>

      {open &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={popRef}
            className="drc-popover"
            style={{ top: pos.top, left: pos.left }}
            role="dialog"
            aria-label={label}
          >
          <div className="drc-status">
            {mode === 'single' ? (
              <span>{dueDate ? `目前目標：${formatMD(dueDate)}` : '點選一個日期'}</span>
            ) : pickStart ? (
              <span>
                已選開始 <strong>{formatMD(pickStart)}</strong>，再點一天設完成日
              </span>
            ) : displayRange.start && displayRange.end ? (
              <span>
                <strong>
                  {formatMD(displayRange.start)} → {formatMD(displayRange.end)}
                </strong>{' '}
                · 共 {daySpan} 天
              </span>
            ) : (
              <span>點選開始日，再點完成日畫出區間</span>
            )}
          </div>

          {mode === 'range' && (
            <div className="drc-presets">
              <button type="button" onClick={() => applyPresetDays(1)}>
                單日
              </button>
              <button type="button" onClick={() => applyPresetDays(3)}>
                3 天
              </button>
              <button type="button" onClick={() => applyPresetDays(7)}>
                1 週
              </button>
              <button type="button" onClick={() => applyPresetDays(14)}>
                2 週
              </button>
            </div>
          )}

          <div className="drc-cal-head">
            <button
              type="button"
              className="drc-nav"
              aria-label="上個月"
              onClick={() => shiftMonth(-1)}
            >
              ‹
            </button>
            <strong>
              {viewYear} 年 {viewMonth0 + 1} 月
            </strong>
            <button
              type="button"
              className="drc-nav"
              aria-label="下個月"
              onClick={() => shiftMonth(1)}
            >
              ›
            </button>
          </div>

          <div className="drc-weekdays">
            {WEEKDAYS.map((w) => (
              <span key={w}>{w}</span>
            ))}
          </div>

          <div className="drc-grid">
            {cells.map((cell, idx) => {
              if (!cell) return <span key={`blank-${idx}`} className="drc-blank" />;
              const { iso, day } = cell;
              const isStart = displayRange.start === iso;
              const isEnd = displayRange.end === iso;
              const inRange = Boolean(
                displayRange.start &&
                  displayRange.end &&
                  iso > displayRange.start &&
                  iso < displayRange.end
              );
              const isToday = iso === today;
              const isMs = Boolean(milestoneDate && iso === milestoneDate);
              return (
                <button
                  key={iso}
                  type="button"
                  onMouseEnter={() => {
                    if (pickStart) setHoverIso(iso);
                  }}
                  onClick={() => {
                    if (mode === 'single') {
                      onChangeRange(iso, iso);
                      setOpen(false);
                      return;
                    }
                    if (!pickStart) {
                      setPickStart(iso);
                      setHoverIso(iso);
                    } else {
                      const s = iso >= pickStart ? pickStart : iso;
                      const e = iso >= pickStart ? iso : pickStart;
                      onChangeRange(s, e);
                      setPickStart(null);
                      setOpen(false);
                    }
                  }}
                  className={`drc-day${isStart ? ' is-start' : ''}${isEnd ? ' is-end' : ''}${
                    inRange ? ' in-range' : ''
                  }${isToday ? ' is-today' : ''}${isMs ? ' is-ms' : ''}`}
                >
                  <span>{day}</span>
                </button>
              );
            })}
          </div>

          <div className="drc-foot">
            {milestoneDate ? (
              <span className="drc-ms-hint">圓點底線為里程碑目標 {formatMD(milestoneDate)}</span>
            ) : (
              <span />
            )}
            <div className="drc-foot-acts">
              {pickStart && (
                <button
                  type="button"
                  className="drc-foot-btn"
                  onClick={() => {
                    onChangeRange(pickStart, pickStart);
                    setPickStart(null);
                    setOpen(false);
                  }}
                >
                  只設 {formatMD(pickStart)}
                </button>
              )}
              {(startDate || dueDate) && (
                <button
                  type="button"
                  className="drc-foot-btn muted"
                  onClick={() => {
                    onChangeRange(null, null);
                    setPickStart(null);
                    setOpen(false);
                  }}
                >
                  清除
                </button>
              )}
            </div>
          </div>
          </div>,
          document.body
        )}
    </>
  );
}
