import { addDays, diffDays, todayIso } from '@/lib/dates';
import type { MemberRoleType } from '@/lib/types';

export type ProjectTemplateType =
  | 'pilot'
  | 'launch'
  | 'event'
  | 'ops'
  | 'custom';

export interface ReverseStakeholderInput {
  name: string;
  roleType: MemberRoleType;
  specialty?: string;
}

export interface GenerateWbsInput {
  projectName?: string;
  deliverable?: string;
  deadline?: string | null;
  projectType?: ProjectTemplateType | string;
  stakeholders?: ReverseStakeholderInput[];
  markdownContent?: string;
  today?: string;
}

export interface GeneratedPhaseDraft {
  key: string;
  name: string;
  goal: string;
}

export interface GeneratedMilestoneDraft {
  key: string;
  phaseKey: string;
  name: string;
  date: string;
  criteria: string;
}

export interface GeneratedTaskDraft {
  key: string;
  milestoneKey: string;
  title: string;
  startDate: string;
  dueDate: string;
  assigneeNames: string[];
  predecessorKeys: string[];
  subtasks: string[];
}

export interface GeneratedWbsDraft {
  projectName: string;
  purpose: string;
  deliverable: string;
  scopeIn: string;
  scopeOut: string;
  projectType: ProjectTemplateType;
  phases: GeneratedPhaseDraft[];
  milestones: GeneratedMilestoneDraft[];
  tasks: GeneratedTaskDraft[];
  notes: string[];
}

function normalizeProjectType(raw?: string): ProjectTemplateType {
  if (
    raw === 'pilot' ||
    raw === 'launch' ||
    raw === 'event' ||
    raw === 'ops' ||
    raw === 'custom'
  ) {
    return raw;
  }
  return 'pilot';
}

function clampDateBetween(dateIso: string, minIso: string, maxIso: string): string {
  if (dateIso < minIso) return minIso;
  if (dateIso > maxIso) return maxIso;
  return dateIso;
}

function resolveDateToken(token: string, refYear: number): string | null {
  const isoMatch = token.match(/\b(20\d{2})-(\d{1,2})-(\d{1,2})\b/);
  if (isoMatch) {
    const [, y, m, d] = isoMatch;
    return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
  }
  const slashFull = token.match(/\b(20\d{2})\/(\d{1,2})\/(\d{1,2})\b/);
  if (slashFull) {
    const [, y, m, d] = slashFull;
    return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
  }
  const mdMatch = token.match(/\b(\d{1,2})\/(\d{1,2})\b/);
  if (mdMatch) {
    const m = Number(mdMatch[1]);
    const d = Number(mdMatch[2]);
    if (m >= 1 && m <= 12 && d >= 1 && d <= 31) {
      return `${refYear}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
  }
  return null;
}

/**
 * Parses pasted/uploaded Markdown into structured phases, milestones, and tasks.
 * Supports headings (#/##/###), bullet lists (- / * / 1. / - [ ]), inline dates, and @member mentions.
 */
export function parseMarkdownToWbs(
  markdown: string,
  input: GenerateWbsInput
): GeneratedWbsDraft | null {
  const lines = markdown
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l.trim().length > 0);

  if (lines.length === 0) return null;

  const today = input.today || todayIso();
  const refYear = Number(today.slice(0, 4)) || new Date().getFullYear();
  const stakeholders = input.stakeholders ?? [];
  const stakeholderNames = stakeholders
    .map((s) => s.name.trim())
    .filter(Boolean);

  let parsedProjectName = (input.projectName || '').trim();
  let parsedDeliverable = (input.deliverable || '').trim();
  let parsedPurpose = '';

  const phases: GeneratedPhaseDraft[] = [];
  const milestones: GeneratedMilestoneDraft[] = [];
  const tasks: GeneratedTaskDraft[] = [];

  let currentPhaseKey = '';
  let currentMsKey = '';
  let lastTaskKey = '';

  const ensureDefaultPhase = () => {
    if (!currentPhaseKey) {
      currentPhaseKey = 'ph-1';
      phases.push({
        key: currentPhaseKey,
        name: '階段一：準備與對齊',
        goal: '確認交付標準與分工',
      });
    }
  };

  const ensureDefaultMilestone = () => {
    ensureDefaultPhase();
    if (!currentMsKey) {
      currentMsKey = `ms-${milestones.length + 1}`;
      milestones.push({
        key: currentMsKey,
        phaseKey: currentPhaseKey,
        name: '核心成果驗收',
        date: '',
        criteria: parsedDeliverable || '確認關鍵產出完成',
      });
    }
  };

  const matchAssignees = (text: string): string[] => {
    const matched: string[] = [];
    for (const sName of stakeholderNames) {
      if (text.includes(sName)) {
        matched.push(sName);
      }
    }
    const atMatches = text.match(/@([^\s,，、)）]+)/g);
    if (atMatches) {
      for (const m of atMatches) {
        const clean = m.slice(1).trim();
        if (clean && !matched.includes(clean)) matched.push(clean);
      }
    }
    return matched;
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();

    if (/^#\s+/.test(line)) {
      const heading = line.replace(/^#\s+/, '').trim();
      if (!parsedProjectName && heading) {
        parsedProjectName = heading.slice(0, 80);
      }
      continue;
    }

    if (/^##\s+/.test(line)) {
      const h2 = line.replace(/^##\s+/, '').trim();
      if (!h2) continue;
      // Treat H2 as Phase (and create a matching Milestone if tasks follow directly)
      currentPhaseKey = `ph-${phases.length + 1}`;
      phases.push({
        key: currentPhaseKey,
        name: h2.slice(0, 80),
        goal: '',
      });
      currentMsKey = '';
      lastTaskKey = '';
      continue;
    }

    if (/^###\s+/.test(line)) {
      const h3 = line.replace(/^###\s+/, '').trim();
      if (!h3) continue;
      ensureDefaultPhase();
      const dt = resolveDateToken(h3, refYear) || '';
      currentMsKey = `ms-${milestones.length + 1}`;
      milestones.push({
        key: currentMsKey,
        phaseKey: currentPhaseKey,
        name: h3.replace(/\b20\d{2}[-/]\d{1,2}[-/]\d{1,2}\b/g, '').trim() || h3,
        date: dt,
        criteria: '',
      });
      lastTaskKey = '';
      continue;
    }

    // Check indented sub-bullets under a task (2+ leading spaces)
    if (/^\s{2,}[-*]\s+/.test(rawLine) && lastTaskKey) {
      const subText = rawLine
        .trim()
        .replace(/^[-*]\s+(?:\[[ xX]\]\s*)?/, '')
        .trim();
      const prevTask = tasks.find((t) => t.key === lastTaskKey);
      if (prevTask && subText) {
        prevTask.subtasks.push(subText.slice(0, 120));
      }
      continue;
    }

    // Top-level bullet / numbered list -> Task!
    if (/^(?:[-*+]\s+|\d+[.)]\s+)/.test(line)) {
      const body = line
        .replace(/^(?:[-*+]\s+|\d+[.)]\s+)/, '')
        .replace(/^\[[ xX]\]\s*/, '')
        .trim();
      if (!body) continue;

      ensureDefaultMilestone();
      const parsedDate = resolveDateToken(body, refYear);
      const assigneeNames = matchAssignees(body);
      const cleanTitle = body
        .replace(/@([^\s,，、)）]+)/g, '')
        .replace(/\((?:20\d{2}[-/])?\d{1,2}\/\d{1,2}[^)]*\)/g, '')
        .replace(/\s{2,}/g, ' ')
        .trim();

      const tKey = `tk-${tasks.length + 1}`;
      tasks.push({
        key: tKey,
        milestoneKey: currentMsKey,
        title: (cleanTitle || body).slice(0, 120),
        startDate: '',
        dueDate: parsedDate || '',
        assigneeNames,
        predecessorKeys: [],
        subtasks: [],
      });
      lastTaskKey = tKey;
      continue;
    }

    // Plain prose line: capture purpose / deliverable hints
    if (!parsedPurpose && line.length >= 6 && !line.startsWith('>')) {
      parsedPurpose = line.slice(0, 220);
    }
    if (!parsedDeliverable && /(?:交付|產出|上線|成果|目標)[:：]/.test(line)) {
      parsedDeliverable = line.replace(/^.*?[:：]\s*/, '').slice(0, 160);
    }
  }

  if (tasks.length === 0) return null;

  // Backward-fill any missing dates cleanly
  const targetDeadline =
    input.deadline && /^\d{4}-\d{2}-\d{2}$/.test(input.deadline)
      ? input.deadline
      : addDays(today, Math.max(14, tasks.length * 4));
  const totalSpan = Math.max(7, diffDays(today, targetDeadline));
  const stepDays = Math.max(2, Math.floor(totalSpan / Math.max(tasks.length, 1)));

  tasks.forEach((tk, idx) => {
    if (!tk.dueDate) {
      const estDue = addDays(today, Math.min(totalSpan, (idx + 1) * stepDays));
      tk.dueDate = clampDateBetween(estDue, today, targetDeadline);
    }
    if (!tk.startDate) {
      const estStart = addDays(tk.dueDate, -Math.max(1, Math.min(4, stepDays - 1)));
      tk.startDate = estStart < today ? today : estStart;
      if (tk.startDate > tk.dueDate) tk.startDate = tk.dueDate;
    }
    if (idx > 0 && tk.predecessorKeys.length === 0 && tk.milestoneKey === tasks[idx - 1].milestoneKey) {
      // Link sequential tasks inside same milestone lightly if dates don't overlap inversely
      if (tasks[idx - 1].dueDate < tk.startDate) {
        tk.predecessorKeys.push(tasks[idx - 1].key);
      }
    }
  });

  // Ensure every milestone has a target date (latest due date of its tasks)
  for (const ms of milestones) {
    if (!ms.date) {
      const msTasks = tasks.filter((t) => t.milestoneKey === ms.key && t.dueDate);
      if (msTasks.length > 0) {
        ms.date = msTasks.map((t) => t.dueDate).sort().slice(-1)[0];
      } else {
        ms.date = targetDeadline;
      }
    }
  }

  return {
    projectName: parsedProjectName || 'Markdown 匯入專案',
    purpose: parsedPurpose || (parsedDeliverable ? `完成並交付「${parsedDeliverable}」` : '依匯入文件拆解執行與協作'),
    deliverable: parsedDeliverable || milestones[milestones.length - 1]?.name || '完成專案交付',
    scopeIn: '包含本次 Markdown 拆解之階段成果與跨專業協作項目',
    scopeOut: '未列於本計畫之延伸迭代需求（留待下階段評估）',
    projectType: normalizeProjectType(input.projectType),
    phases,
    milestones,
    tasks,
    notes: [
      `已從 Markdown 解析出 ${phases.length} 個階段、${milestones.length} 個里程碑、${tasks.length} 項任務。`,
      '所有日期與負責人皆可在下一步自由調整。',
    ],
  };
}

/**
 * Generates a reverse-planned WBS draft from deliverable, deadline, project type, and stakeholder roles.
 * Works deterministically offline without an external LLM key (graceful degradation).
 */
export function generateReverseWbsDraft(input: GenerateWbsInput): GeneratedWbsDraft {
  const markdown = (input.markdownContent || '').trim();
  if (markdown) {
    const parsed = parseMarkdownToWbs(markdown, input);
    if (parsed) {
      return parsed;
    }
  }

  const today = input.today || todayIso();
  const projectType = normalizeProjectType(input.projectType);
  const deliverable =
    (input.deliverable || '').trim() ||
    (projectType === 'pilot'
      ? '完成試跑驗收與標準操作流程定案'
      : projectType === 'launch'
        ? '完成產品上線與使用追蹤'
        : projectType === 'event'
          ? '順利完成活動／教育訓練與會後紀錄'
          : '完成跨部門流程與核銷機制建置');

  const projectName =
    (input.projectName || '').trim() ||
    deliverable.slice(0, 28) ||
    '新專案計畫';

  const targetDeadline =
    input.deadline && /^\d{4}-\d{2}-\d{2}$/.test(input.deadline) && input.deadline >= addDays(today, 5)
      ? input.deadline
      : addDays(today, 28);

  const stakeholders = input.stakeholders ?? [];
  const doers = stakeholders.filter((s) => s.roleType === 'doer').map((s) => s.name);
  const partners = stakeholders.filter((s) => s.roleType === 'partner').map((s) => s.name);
  const approvers = stakeholders.filter((s) => s.roleType === 'approver').map((s) => s.name);

  const primaryDoer = doers[0] ? [doers[0]] : [];
  const secondaryDoer = doers[1] ? [doers[1]] : primaryDoer;
  const partnerNames = partners.length > 0 ? [partners[0]] : primaryDoer;
  const approverNames = approvers.length > 0 ? [approvers[0]] : [];

  const totalDays = Math.max(12, diffDays(today, targetDeadline));
  const atFraction = (frac: number) =>
    clampDateBetween(addDays(today, Math.round(totalDays * frac)), today, targetDeadline);

  type TemplateBlueprint = {
    phases: Array<{ key: string; name: string; goal: string }>;
    milestones: Array<{ key: string; phaseKey: string; name: string; frac: number; criteria: string }>;
    tasks: Array<{
      key: string;
      milestoneKey: string;
      title: string;
      startFrac: number;
      endFrac: number;
      role: 'doer1' | 'doer2' | 'partner' | 'approver';
      preds: string[];
      subtasks: string[];
    }>;
  };

  const partnerLabel = partners[0] || '外部／跨部門窗口';

  const blueprints: Record<ProjectTemplateType, TemplateBlueprint> = {
    pilot: {
      phases: [
        { key: 'ph-1', name: '階段一：前置對齊與準備', goal: '對齊範圍、SOP 與配合窗口' },
        { key: 'ph-2', name: '階段二：小規模試跑（Pilot）', goal: '實際演練並蒐集卡點與回饋' },
        { key: 'ph-3', name: '階段三：修正定案與正式交付', goal: '完成驗收並交出最終成果' },
      ],
      milestones: [
        { key: 'ms-1', phaseKey: 'ph-1', name: '前置作業與窗口就緒', frac: 0.35, criteria: 'SOP 初稿、表單與配合窗口確認完畢' },
        { key: 'ms-2', phaseKey: 'ph-2', name: '完成試跑與問題彙整', frac: 0.72, criteria: '試跑執行完成並產出改善清單' },
        { key: 'ms-3', phaseKey: 'ph-3', name: `正式交付：${deliverable.slice(0, 22)}`, frac: 1.0, criteria: 'PM 驗收所有交付項目無誤' },
      ],
      tasks: [
        { key: 't1', milestoneKey: 'ms-1', title: '定義交付範圍與檢核清單', startFrac: 0, endFrac: 0.16, role: 'approver', preds: [], subtasks: ['列出這次一定做 vs 暫不做的項目', '確認驗收標準'] },
        { key: 't2', milestoneKey: 'ms-1', title: `與${partnerLabel}對齊配合方式與時程`, startFrac: 0.08, endFrac: 0.25, role: 'partner', preds: ['t1'], subtasks: ['確認對方窗口與交件格式', '確認前置需簽核或準備事項'] },
        { key: 't3', milestoneKey: 'ms-1', title: '完成操作手冊／執行表單初稿', startFrac: 0.18, endFrac: 0.35, role: 'doer1', preds: ['t1'], subtasks: ['建立實際執行步驟', '讓執行者先走讀一次'] },
        { key: 't4', milestoneKey: 'ms-2', title: '執行試跑（Pilot Run）與紀錄卡點', startFrac: 0.38, endFrac: 0.62, role: 'doer2', preds: ['t2', 't3'], subtasks: ['實測完整流程', '記錄卡關原因與耗時'] },
        { key: 't5', milestoneKey: 'ms-2', title: '彙整回饋並完成必要修正', startFrac: 0.62, endFrac: 0.75, role: 'doer1', preds: ['t4'], subtasks: ['修正高優先錯誤', '更新操作說明'] },
        { key: 't6', milestoneKey: 'ms-3', title: `最終確認與正式交付（${deliverable.slice(0, 18)}）`, startFrac: 0.78, endFrac: 1.0, role: 'approver', preds: ['t5'], subtasks: ['確認所有配合窗口已完成交接', '留存最終版本連結'] },
      ],
    },
    launch: {
      phases: [
        { key: 'ph-1', name: '階段一：規格定案與設計', goal: '確立需求與介面雛形' },
        { key: 'ph-2', name: '階段二：開發實作與串接', goal: '完成核心功能與驗證' },
        { key: 'ph-3', name: '階段三：測試與正式上線', goal: '完成驗收測試並交付上線' },
      ],
      milestones: [
        { key: 'ms-1', phaseKey: 'ph-1', name: '需求與設計定案', frac: 0.3, criteria: '主要畫面與規格確認不再大改' },
        { key: 'ms-2', phaseKey: 'ph-2', name: '功能完成可內測', frac: 0.72, criteria: '主流程可操作且資料正確' },
        { key: 'ms-3', phaseKey: 'ph-3', name: `正式上線：${deliverable.slice(0, 22)}`, frac: 1.0, criteria: '上線檢查表全數通過' },
      ],
      tasks: [
        { key: 't1', milestoneKey: 'ms-1', title: '盤點核心功能與上線驗收條件', startFrac: 0, endFrac: 0.15, role: 'approver', preds: [], subtasks: ['確認 MVP 必備功能', '確認上線目標日期'] },
        { key: 't2', milestoneKey: 'ms-1', title: '完成畫面原型／文案與流程定稿', startFrac: 0.12, endFrac: 0.3, role: 'doer1', preds: ['t1'], subtasks: ['整理畫面草稿', '與相關人員確認文案'] },
        { key: 't3', milestoneKey: 'ms-2', title: '核心功能建置與資料串接', startFrac: 0.31, endFrac: 0.65, role: 'doer2', preds: ['t2'], subtasks: ['完成主要頁面／API', '自測邊界條件'] },
        { key: 't4', milestoneKey: 'ms-2', title: `與${partnerLabel}確認權限、帳號或外部設定`, startFrac: 0.45, endFrac: 0.72, role: 'partner', preds: ['t2'], subtasks: ['申請必要帳號或金鑰', '確認外部合規細節'] },
        { key: 't5', milestoneKey: 'ms-3', title: '內部驗收測試與 Bug 修補', startFrac: 0.73, endFrac: 0.9, role: 'doer1', preds: ['t3', 't4'], subtasks: ['跑一次完整使用流程', '修復阻礙型問題'] },
        { key: 't6', milestoneKey: 'ms-3', title: '正式部署上線與通知相關人', startFrac: 0.9, endFrac: 1.0, role: 'approver', preds: ['t5'], subtasks: ['確認正式環境運作正常', '發送完成通知'] },
      ],
    },
    event: {
      phases: [
        { key: 'ph-1', name: '階段一：企劃與資源確認', goal: '敲定時間、場地與講師／對象' },
        { key: 'ph-2', name: '階段二：教材準備與通知執行', goal: '備齊簡報教材與報名追蹤' },
        { key: 'ph-3', name: '階段三：現場執行與會後追蹤', goal: '完成活動並整理紀錄' },
      ],
      milestones: [
        { key: 'ms-1', phaseKey: 'ph-1', name: '時間對象與流程確認', frac: 0.32, criteria: '參與名單與議程定案' },
        { key: 'ms-2', phaseKey: 'ph-2', name: '教材與行前測試就緒', frac: 0.75, criteria: '簡報定稿且完成彩排' },
        { key: 'ms-3', phaseKey: 'ph-3', name: `完成交付：${deliverable.slice(0, 22)}`, frac: 1.0, criteria: '活動完成並產出紀錄回饋' },
      ],
      tasks: [
        { key: 't1', milestoneKey: 'ms-1', title: '確認目標對象、時間與議程大綱', startFrac: 0, endFrac: 0.18, role: 'approver', preds: [], subtasks: ['敲定日期與時段', '確認預期達成目標'] },
        { key: 't2', milestoneKey: 'ms-1', title: `聯繫${partnerLabel}確認場地／設備或配合時間`, startFrac: 0.14, endFrac: 0.32, role: 'partner', preds: ['t1'], subtasks: ['發出行事曆邀請', '確認所需設備清單'] },
        { key: 't3', milestoneKey: 'ms-2', title: '製作簡報、操作指南與演練腳本', startFrac: 0.33, endFrac: 0.62, role: 'doer1', preds: ['t1'], subtasks: ['完成初稿', '內部走讀順稿'] },
        { key: 't4', milestoneKey: 'ms-2', title: '行前提醒與設備／教材最後確認', startFrac: 0.65, endFrac: 0.82, role: 'doer2', preds: ['t2', 't3'], subtasks: ['發出會前通知', '測試投影／線上會議環境'] },
        { key: 't5', milestoneKey: 'ms-3', title: '正式執行活動並彙整回饋紀錄', startFrac: 0.84, endFrac: 1.0, role: 'approver', preds: ['t4'], subtasks: ['現場紀錄問題與待辦', '會後寄出摘要紀錄'] },
      ],
    },
    ops: {
      phases: [
        { key: 'ph-1', name: '階段一：現況盤點與規則制定', goal: '釐清各部門邊界與表單欄位' },
        { key: 'ph-2', name: '階段二：審核對齊與試行', goal: '確認行政、財務或法務合規' },
        { key: 'ph-3', name: '階段三：公告上線與交接', goal: '團隊正式採用新流程' },
      ],
      milestones: [
        { key: 'ms-1', phaseKey: 'ph-1', name: 'SOP 與表單草案完成', frac: 0.35, criteria: '流程圖與表單欄位完成' },
        { key: 'ms-2', phaseKey: 'ph-2', name: '跨部門確認通過', frac: 0.72, criteria: '配合窗口同意流程可行' },
        { key: 'ms-3', phaseKey: 'ph-3', name: `正式上線：${deliverable.slice(0, 22)}`, frac: 1.0, criteria: '團隊完成說明並開始使用' },
      ],
      tasks: [
        { key: 't1', milestoneKey: 'ms-1', title: '盤點現有痛點與必要交付欄位', startFrac: 0, endFrac: 0.18, role: 'doer1', preds: [], subtasks: ['整理目前卡住的步驟', '列出需留存的紀錄項目'] },
        { key: 't2', milestoneKey: 'ms-1', title: '草擬標準作業流程（SOP）與表單', startFrac: 0.18, endFrac: 0.35, role: 'doer1', preds: ['t1'], subtasks: ['寫出 Step-by-step 指引', '設計簡易登記表單'] },
        { key: 't3', milestoneKey: 'ms-2', title: `請${partnerLabel}審閱合規／核銷細節`, startFrac: 0.36, endFrac: 0.68, role: 'partner', preds: ['t2'], subtasks: ['確認審批節點', '依回饋調整欄位'] },
        { key: 't4', milestoneKey: 'ms-3', title: '小規模試行並修正卡點', startFrac: 0.7, endFrac: 0.88, role: 'doer2', preds: ['t3'], subtasks: ['實際跑一筆測試案件'] },
        { key: 't5', milestoneKey: 'ms-3', title: '正式公告流程並驗收結案', startFrac: 0.88, endFrac: 1.0, role: 'approver', preds: ['t4'], subtasks: ['歸檔最終版文件', '通知所有使用成員'] },
      ],
    },
    custom: {
      phases: [
        { key: 'ph-1', name: '階段一：啟動與拆解', goal: '對齊目標與分工' },
        { key: 'ph-2', name: '階段二：核心執行', goal: '推進主要工作項目' },
        { key: 'ph-3', name: '階段三：驗收交付', goal: '完成檢查並正式結案' },
      ],
      milestones: [
        { key: 'ms-1', phaseKey: 'ph-1', name: '規劃與分工確認', frac: 0.3, criteria: '任務負責人與時程確認' },
        { key: 'ms-2', phaseKey: 'ph-2', name: '主要產出完成', frac: 0.75, criteria: '核心工作達到可檢查狀態' },
        { key: 'ms-3', phaseKey: 'ph-3', name: `完成交付：${deliverable.slice(0, 22)}`, frac: 1.0, criteria: 'PM 驗收所有交付項目' },
      ],
      tasks: [
        { key: 't1', milestoneKey: 'ms-1', title: '確認最終交付清單與驗收標準', startFrac: 0, endFrac: 0.18, role: 'approver', preds: [] , subtasks: ['確認需要誰配合', '設定里程碑檢核點'] },
        { key: 't2', milestoneKey: 'ms-1', title: `與${partnerLabel}確認配合介面與時程`, startFrac: 0.14, endFrac: 0.3, role: 'partner', preds: ['t1'], subtasks: ['對齊交付格式與時間'] },
        { key: 't3', milestoneKey: 'ms-2', title: '執行主要產出與核心作業', startFrac: 0.32, endFrac: 0.72, role: 'doer1', preds: ['t2'], subtasks: ['完成初版產出', '定期回報進度'] },
        { key: 't4', milestoneKey: 'ms-3', title: '成果檢核、修補與正式交付', startFrac: 0.74, endFrac: 1.0, role: 'approver', preds: ['t3'], subtasks: ['依驗收標準逐項確認', '整理交付紀錄'] },
      ],
    },
  };

  const bp = blueprints[projectType];
  const pickAssignees = (role: 'doer1' | 'doer2' | 'partner' | 'approver'): string[] => {
    if (role === 'doer1') return primaryDoer;
    if (role === 'doer2') return secondaryDoer;
    if (role === 'partner') return partnerNames;
    return approverNames;
  };

  const milestones: GeneratedMilestoneDraft[] = bp.milestones.map((m) => ({
    key: m.key,
    phaseKey: m.phaseKey,
    name: m.name,
    date: atFraction(m.frac),
    criteria: m.criteria,
  }));

  const tasks: GeneratedTaskDraft[] = bp.tasks.map((t) => {
    const startDate = atFraction(t.startFrac);
    const rawDue = atFraction(t.endFrac);
    const dueDate = rawDue < startDate ? startDate : rawDue;
    return {
      key: t.key,
      milestoneKey: t.milestoneKey,
      title: t.title,
      startDate,
      dueDate,
      assigneeNames: pickAssignees(t.role),
      predecessorKeys: t.preds,
      subtasks: t.subtasks,
    };
  });

  const notes: string[] = [
    `已從「${deliverable}」（目標 ${targetDeadline}）反向倒推出 ${bp.phases.length} 個階段、${milestones.length} 個里程碑與 ${tasks.length} 項建議任務。`,
  ];
  if (partners.length > 0) {
    notes.push(`已針對配合窗口（${partners.join('、')}）自動加入前期的跨團隊對齊任務，避免後期卡關。`);
  }
  if (approvers.length === 0) {
    notes.push('預設由 PM 自己擔任各里程碑的驗收確認人，之後隨時可在右側抽屜或分工頁調整。');
  }

  return {
    projectName,
    purpose: `在 ${targetDeadline} 前順利交付「${deliverable}」`,
    deliverable,
    scopeIn: `包含達成「${deliverable}」所需之準備、跨專業配合與試跑驗收項目`,
    scopeOut: '正式交付範圍外之長期優化項目（列為後續追蹤）',
    projectType,
    phases: bp.phases,
    milestones,
    tasks,
    notes,
  };
}
