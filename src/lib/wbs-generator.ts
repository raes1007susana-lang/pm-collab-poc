import { addDays, diffDays, formatMD, todayIso } from '@/lib/dates';
import type { DeliverableFormat, MemberRoleType } from '@/lib/types';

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
  format?: DeliverableFormat;
  criteria?: string;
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
  missingQuestions?: string[];
  dateWarnings?: string[];
}

interface ExtractedSemantics {
  countLabel: string; // e.g., "5 位玩家", "8 位志工", "30 人"
  countNum: number | null;
  subjectLabel: string; // e.g., "玩家", "志工"
  outputArtifact: string; // e.g., "回饋摘要", "通過紀錄"
  eventTopic: string; // e.g., "新品發表茶會"
  isPlaytest: boolean;
  isTraining: boolean;
  isOralCheck: boolean;
  isInterview: boolean;
  isEventGathering: boolean;
  isPresentation: boolean;
  isWebsiteOrApp: boolean;
  isSopOrProcurement: boolean;
  hasExplicitVenueNeed: boolean;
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

function extractGoalSemantics(text: string): ExtractedSemantics {
  const cleaned = text.trim();
  // Match Chinese or Arabic numbers + classifier + subject (e.g., "5 位玩家", "8位志工", "30人")
  const qtyMatch = cleaned.match(
    /(\d+)\s*(位|名|人|場|次|份|組|頁|家|間|位夥伴|個)\s*([\u4e00-\u9fa5A-Za-z0-9]{1,8})?/
  );
  let countNum: number | null = null;
  let countLabel = '';
  let subjectLabel = '';

  if (qtyMatch) {
    countNum = Number(qtyMatch[1]);
    const unit = qtyMatch[2] || '';
    let rawSubject = (qtyMatch[3] || '').trim();
    if (rawSubject.startsWith('的') || rawSubject.startsWith('之')) {
      rawSubject = '';
    }
    // Strip trailing verbs if matched too greedily
    rawSubject = rawSubject.replace(
      /(完成|進行|通過|做|來|參加|試玩|導覽|訓練|收案|訪談).*$/,
      ''
    );
    subjectLabel = rawSubject || (unit === '人' ? '來賓' : '');
    countLabel =
      unit === '人' && !rawSubject
        ? `${countNum} 人`
        : `${countNum} ${unit}${rawSubject}`.replace(/\s+/g, ' ').trim();
  }

  const outputMatch = cleaned.match(
    /(回饋摘要|試玩報告|改善建議|分析報告|口頭演練|通過紀錄|操作手冊|SOP|流程表單|操作步驟|簡報|網頁|網站|頁面|原型|名單|紀錄)/i
  );

  const eventTopicMatch = cleaned.match(
    /(?:的|之)?([\u4e00-\u9fa5A-Za-z0-9]{0,8}(?:茶會|派對|發表會|見面會|分享會|講座|沙龍|展覽|市集|開幕|聚餐|餐會|尾牙|春酒|交流會|體驗會))/
  );
  const rawEventTopic = (eventTopicMatch?.[1] || '').replace(
    /^(?:[人位名場次組個之的與和跟及]+)/,
    ''
  );
  const hasEventKeyword =
    /(茶會|派對|發表會|見面會|分享會|講座|沙龍|展覽|市集|開幕|聚餐|餐會|尾牙|春酒|交流會|體驗會|辦一場|籌辦|活動)/i.test(
      cleaned
    );
  const isTraining = /(訓練|志工|導覽|培訓|教學|上課|工作坊)/i.test(cleaned);
  const isPlaytest = /(試玩|桌遊|遊戲|測試者|玩家|playtest)/i.test(cleaned);
  const isInterview = /(訪談|访谈|受訪|人因|易用性|使用者研究)/i.test(cleaned);
  const isExplicitPresentation = /(簡報|投影片|分組報告|課堂|pitch)/i.test(cleaned);
  const isEventGathering = hasEventKeyword && !isTraining && !isPlaytest && !isExplicitPresentation;
  const isPresentation =
    isExplicitPresentation ||
    (/(上台|彩排|發表)/.test(cleaned) && !isEventGathering && !isTraining);

  return {
    countLabel,
    countNum,
    subjectLabel,
    outputArtifact: outputMatch?.[1] || '',
    eventTopic: rawEventTopic || (isEventGathering ? '實體活動' : ''),
    isPlaytest,
    isTraining,
    isOralCheck: /(口頭|演練|考核|通過|驗收演練|試講)/i.test(cleaned),
    isInterview,
    isEventGathering,
    isPresentation,
    isWebsiteOrApp: /(網頁|網站|上線|頁面|功能|開發|串接|系統|App|MVP)/i.test(cleaned),
    isSopOrProcurement: /(核銷|採購|合約|法務|SOP|流程|表單|簽核|報帳)/i.test(cleaned),
    hasExplicitVenueNeed: /(場地|會議室|教室|現場|線下|場次|茶會|活動|講座|展覽)/.test(cleaned),
  };
}

/**
 * Ensures every task's dueDate does not exceed its assigned milestone's date (and collects any resolved warnings).
 */
export function enforceMilestoneDateConsistency(
  milestones: GeneratedMilestoneDraft[],
  tasks: GeneratedTaskDraft[]
): string[] {
  const warnings: string[] = [];
  const msMap = new Map(milestones.map((m) => [m.key, m]));

  for (const tk of tasks) {
    const ms = msMap.get(tk.milestoneKey);
    if (!ms || !ms.date || !tk.dueDate) continue;
    if (tk.dueDate > ms.date) {
      warnings.push(
        `已自動將「${tk.title}」截止日從 ${formatMD(tk.dueDate)} 調整至所屬里程碑「${ms.name}」的目標日 ${formatMD(ms.date)}，避免準備工作晚於驗收日。`
      );
      tk.dueDate = ms.date;
      if (tk.startDate && tk.startDate > tk.dueDate) {
        tk.startDate = tk.dueDate;
      }
    }
  }
  return warnings;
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

    if (!parsedPurpose && line.length >= 6 && !line.startsWith('>')) {
      parsedPurpose = line.slice(0, 220);
    }
    if (!parsedDeliverable && /(?:交付|產出|上線|成果|目標)[:：]/.test(line)) {
      parsedDeliverable = line.replace(/^.*?[:：]\s*/, '').slice(0, 160);
    }
  }

  if (tasks.length === 0) return null;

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
      if (tasks[idx - 1].dueDate < tk.startDate) {
        tk.predecessorKeys.push(tasks[idx - 1].key);
      }
    }
  });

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

  const dateWarnings = enforceMilestoneDateConsistency(milestones, tasks);

  const missingQuestions: string[] = [];
  const unassignedCount = tasks.filter((t) => t.assigneeNames.length === 0).length;
  if (unassignedCount > 0) {
    missingQuestions.push(`有 ${unassignedCount} 項任務尚未指定負責人，可先挑第一件事交辦給夥伴。`);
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
    missingQuestions,
    dateWarnings,
  };
}

/**
 * Generates a reverse-planned WBS draft from deliverable, deadline, project type, and stakeholder roles.
 * Extracts concrete quantities, participants, verification artifacts, and missing conditions directly
 * from the user's goal even when running without an external LLM key.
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
  const rawDeliverable = (input.deliverable || '').trim();
  const rawProjectName = (input.projectName || '').trim();
  const semanticSource = `${rawProjectName} ${rawDeliverable}`.trim();
  const sem = extractGoalSemantics(semanticSource);

  const deliverable =
    rawDeliverable ||
    (projectType === 'pilot'
      ? '完成試跑驗收與標準操作流程定案'
      : projectType === 'launch'
        ? '完成產品上線與使用追蹤'
        : projectType === 'event'
          ? '順利完成活動／教育訓練與會後紀錄'
          : '完成跨部門流程與核銷機制建置');

  const projectName =
    rawProjectName ||
    deliverable.slice(0, 28) ||
    '新專案計畫';

  const hasExplicitDeadline = Boolean(
    input.deadline && /^\d{4}-\d{2}-\d{2}$/.test(input.deadline)
  );
  const targetDeadline =
    hasExplicitDeadline && input.deadline! >= addDays(today, 3)
      ? input.deadline!
      : addDays(today, 21);

  const stakeholders = input.stakeholders ?? [];
  const doers = stakeholders.filter((s) => s.roleType === 'doer').map((s) => s.name);
  const partners = stakeholders.filter((s) => s.roleType === 'partner').map((s) => s.name);
  const approvers = stakeholders.filter((s) => s.roleType === 'approver').map((s) => s.name);

  const primaryDoer = doers[0] ? [doers[0]] : [];
  const secondaryDoer = doers[1] ? [doers[1]] : primaryDoer;
  const partnerNames = partners.length > 0 ? [partners[0]] : primaryDoer;
  const approverNames = approvers.length > 0 ? [approvers[0]] : [];

  const totalDays = Math.max(7, diffDays(today, targetDeadline));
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

  const partnerLabel = partners[0] || '外部／配合窗口';
  const targetPeople = sem.countLabel || (sem.subjectLabel ? sem.subjectLabel : '參與對象');
  const artifactLabel = sem.outputArtifact || '結果與回饋摘要';

  let bp: TemplateBlueprint;

  // Scenario-aware deterministic templates so distinct user goals produce truly distinct, traceable tasks
  if (sem.isPlaytest) {
    const playerTarget = sem.countLabel || '目標試玩玩家';
    const feedbackDoc = sem.outputArtifact || '試玩回饋摘要';
    bp = {
      phases: [
        { key: 'ph-1', name: '階段一：邀約人選與試玩準備', goal: `確認 ${playerTarget} 與測試版本就緒` },
        { key: 'ph-2', name: '階段二：執行試玩場次', goal: '完成實測並記錄真實卡點' },
        { key: 'ph-3', name: '階段三：彙整摘要與交付', goal: `交出可決策的${feedbackDoc}` },
      ],
      milestones: [
        {
          key: 'ms-1',
          phaseKey: 'ph-1',
          name: `${playerTarget}確認出席與場次就緒`,
          frac: 0.35,
          criteria: `${sem.countNum ? `${sem.countNum} 位玩家都已回覆可出席時段` : '完成名單確認'}，試玩道具／版本可順利啟動`,
        },
        {
          key: 'ms-2',
          phaseKey: 'ph-2',
          name: `完成${playerTarget}實測並回收紀錄`,
          frac: 0.78,
          criteria: `所有場次完成觀察紀錄，無遺漏關鍵問題`,
        },
        {
          key: 'ms-3',
          phaseKey: 'ph-3',
          name: `正式交付：${feedbackDoc}`,
          frac: 1.0,
          criteria: `產出含問題排序與下一步建議的${feedbackDoc}`,
        },
      ],
      tasks: [
        {
          key: 't1',
          milestoneKey: 'ms-1',
          title: `找齊 ${playerTarget} 並確認場次時間`,
          startFrac: 0,
          endFrac: 0.28,
          role: 'doer1',
          preds: [],
          subtasks: [
            sem.countNum ? `列出 ${sem.countNum} 位目標玩家候選名單` : '擬定受邀玩家名單',
            sem.countNum ? `確認 ${sem.countNum} 人都已回覆可出席的時間` : '寄出試玩場次時間確認',
          ],
        },
        {
          key: 't2',
          milestoneKey: 'ms-1',
          title: `確認試玩版本、規則說明與觀察記錄表`,
          startFrac: 0.08,
          endFrac: 0.35,
          role: 'partner',
          preds: [],
          subtasks: [
            '準備試玩版遊戲或操作流程',
            '備妥 3–5 個試玩後一定要問的問題清單',
          ],
        },
        {
          key: 't3',
          milestoneKey: 'ms-2',
          title: `帶完 ${playerTarget} 試玩並現場記錄卡點`,
          startFrac: 0.36,
          endFrac: 0.72,
          role: 'doer2',
          preds: ['t1', 't2'],
          subtasks: [
            '開場說明規則並記錄玩家第一次卡住的地方',
            '場次結束立即請玩家口頭／表單填寫最喜歡與最困惑處',
          ],
        },
        {
          key: 't4',
          milestoneKey: 'ms-2',
          title: `補齊未填答紀錄與場次確認（對齊 ${partnerLabel}）`,
          startFrac: 0.64,
          endFrac: 0.78,
          role: 'partner',
          preds: ['t3'],
          subtasks: ['確認每位玩家回饋皆已留存', '整理現場截圖或錄音重點'],
        },
        {
          key: 't5',
          milestoneKey: 'ms-3',
          title: `整理「${feedbackDoc}」並標出優先修正項`,
          startFrac: 0.79,
          endFrac: 1.0,
          role: 'approver',
          preds: ['t4'],
          subtasks: [
            '濃縮 3 個最常出現的試玩問題',
            `把${feedbackDoc}交給驗收窗口確認下一步修正方向`,
          ],
        },
      ],
    };
  } else if (sem.isTraining || sem.isOralCheck) {
    const traineeTarget = sem.countLabel || '受訓夥伴／志工';
    const checkMethod = sem.isOralCheck ? '口頭演練' : '實作演練';
    bp = {
      phases: [
        { key: 'ph-1', name: '階段一：名單排班與教材對齊', goal: `確定 ${traineeTarget} 時段與考核標準` },
        { key: 'ph-2', name: '階段二：導覽帶練與重點示範', goal: '完成實務說明與現場示範' },
        { key: 'ph-3', name: `階段三：逐一${checkMethod}驗收`, goal: `確認每人皆留下通過紀錄` },
      ],
      milestones: [
        {
          key: 'ms-1',
          phaseKey: 'ph-1',
          name: `${traineeTarget}排班與評核標準定案`,
          frac: 0.34,
          criteria: `${sem.countNum ? `${sem.countNum} 位成員皆確認訓練時段` : '完成排班'}，並定義清楚什麼叫「通過${checkMethod}」`,
        },
        {
          key: 'ms-2',
          phaseKey: 'ph-2',
          name: '完成集中教學與重點走讀',
          frac: 0.68,
          criteria: '受訓人員熟悉流程與常見提問應對方式',
        },
        {
          key: 'ms-3',
          phaseKey: 'ph-3',
          name: `全員通過${checkMethod}並完成紀錄`,
          frac: 1.0,
          criteria: `${sem.countNum ? `${sem.countNum} 人皆有一筆通過紀錄` : '全員通過驗收'}`,
        },
      ],
      tasks: [
        {
          key: 't1',
          milestoneKey: 'ms-1',
          title: `盤點 ${traineeTarget} 名單並敲定訓練與演練時段`,
          startFrac: 0,
          endFrac: 0.25,
          role: 'doer1',
          preds: [],
          subtasks: [
            sem.countNum ? `通知全部 ${sem.countNum} 位夥伴並回收可出席時間` : '通知受訓人員並確認時間',
            '與現場／場地窗口對齊演練空間',
          ],
        },
        {
          key: 't2',
          milestoneKey: 'ms-1',
          title: `整理訓練重點摘要與${checkMethod}評分檢查表`,
          startFrac: 0.08,
          endFrac: 0.34,
          role: 'approver',
          preds: [],
          subtasks: [
            '條列 3–5 個必講重點與常見錯誤',
            `定義什麼情況算「通過${checkMethod}」（避免主觀爭議）`,
          ],
        },
        {
          key: 't3',
          milestoneKey: 'ms-2',
          title: `進行訓練講解與標準示範`,
          startFrac: 0.35,
          endFrac: 0.68,
          role: 'doer2',
          preds: ['t1', 't2'],
          subtasks: ['完成一輪完整示範', '讓學員先問完常見疑問'],
        },
        {
          key: 't4',
          milestoneKey: 'ms-3',
          title: `逐一檢核 ${traineeTarget} 的${checkMethod}`,
          startFrac: 0.69,
          endFrac: 0.92,
          role: 'approver',
          preds: ['t3'],
          subtasks: [
            sem.countNum ? `確認 ${sem.countNum} 人每人都有一筆通過紀錄` : '登記每位受訓者的通過狀態',
            '未通過者現場指出需補強段落並安排補考',
          ],
        },
        {
          key: 't5',
          milestoneKey: 'ms-3',
          title: '整理最終通過名單與補訓追蹤（若有）',
          startFrac: 0.9,
          endFrac: 1.0,
          role: 'approver',
          preds: ['t4'],
          subtasks: ['歸檔通過名單給配合窗口／排班負責人'],
        },
      ],
    };
  } else if (sem.isInterview) {
    const interviewee = sem.countLabel || '目標受訪者';
    const receiver = /設計師/.test(semanticSource) ? '設計師' : '專案團隊';
    bp = {
      phases: [
        { key: 'ph-1', name: '階段一：訪綱設計與受訪邀約', goal: `確定想觀察的步驟與 ${interviewee} 時段` },
        { key: 'ph-2', name: '階段二：執行訪談與現場觀察', goal: '每場留下可追溯的卡點紀錄與原話' },
        { key: 'ph-3', name: '階段三：整理難點清單並交付', goal: `交給${receiver}能直接修改的具體問題` },
      ],
      milestones: [
        {
          key: 'ms-1',
          phaseKey: 'ph-1',
          name: `${interviewee}與訪綱就緒`,
          frac: 0.32,
          criteria: `${interviewee}皆已確定時段與訪談方式，並寫好要實測的操作步驟`,
        },
        {
          key: 'ms-2',
          phaseKey: 'ph-2',
          name: '完成所有場次訪談與觀察紀錄',
          frac: 0.76,
          criteria: '每場都有獨立觀察紀錄，清楚指出受訪者在哪個步驟停下來',
        },
        {
          key: 'ms-3',
          phaseKey: 'ph-3',
          name: `交付核心操作難點清單給${receiver}`,
          frac: 1.0,
          criteria: `列出最常卡住的操作步驟並附上觀察證據交給${receiver}`,
        },
      ],
      tasks: [
        {
          key: 't1',
          milestoneKey: 'ms-1',
          title: `擬定要觀察的操作步驟與訪談提綱`,
          startFrac: 0,
          endFrac: 0.22,
          role: 'approver',
          preds: [],
          subtasks: ['列出 3–5 個一定要測的核心操作流程', '避免只問「好不好用」，改問實際任務怎麼做'],
        },
        {
          key: 't2',
          milestoneKey: 'ms-1',
          title: `邀約 ${interviewee} 並敲定每場訪談時段`,
          startFrac: 0.08,
          endFrac: 0.32,
          role: 'doer1',
          preds: [],
          subtasks: ['整理受訪候選名單與聯絡窗口', '發出時段確認與會議連結／地點'],
        },
        {
          key: 't3',
          milestoneKey: 'ms-2',
          title: `先試跑 1 場並完成全部 ${interviewee} 訪談`,
          startFrac: 0.34,
          endFrac: 0.76,
          role: 'doer2',
          preds: ['t1', 't2'],
          subtasks: ['先用訪談提綱試走 1 場微調順序', '每場即時記下受訪者停頓的畫面與原話'],
        },
        {
          key: 't4',
          milestoneKey: 'ms-3',
          title: `彙整重複卡點並交付操作難點清單給${receiver}`,
          startFrac: 0.78,
          endFrac: 1.0,
          role: 'approver',
          preds: ['t3'],
          subtasks: ['依操作步驟歸納最常卡住的前 3 個問題', `附上具體觀察範例與截圖交給${receiver}`],
        },
      ],
    };
  } else if (sem.isEventGathering) {
    const guestTarget = sem.countLabel || '受邀來賓';
    const topic = sem.eventTopic || '本次活動';
    const isTeaOrRefreshment = /(茶會|茶點|餐會|聚餐|派對|尾牙|春酒)/.test(semanticSource);
    const cateringTaskTitle = isTeaOrRefreshment
      ? `預訂茶點、飲品與現場佈置物料（對齊 ${partnerLabel}）`
      : `備齊活動物料、展示品與現場設備（對齊 ${partnerLabel}）`;
    bp = {
      phases: [
        { key: 'ph-1', name: '階段一：場地與名單定案', goal: `敲定 ${guestTarget} 名單、日期與場地空間` },
        { key: 'ph-2', name: '階段二：茶點物資與流程準備', goal: '預訂餐點物料並確認當天動線與分工' },
        { key: 'ph-3', name: `階段三：現場執行與會後紀錄`, goal: `順利辦完「${topic}」並保留現場回饋` },
      ],
      milestones: [
        {
          key: 'ms-1',
          phaseKey: 'ph-1',
          name: `${guestTarget}與場地空間敲定`,
          frac: 0.34,
          criteria: `場地已付訂確認，${sem.countNum ? `掌握 ${sem.countNum} 人預估出席名單` : '完成邀請名單確認'}`,
        },
        {
          key: 'ms-2',
          phaseKey: 'ph-2',
          name: '物資、餐點與當天流程就緒',
          frac: 0.78,
          criteria: '餐點／展示品已下訂，現場接待、拍照與控場分工確定',
        },
        {
          key: 'ms-3',
          phaseKey: 'ph-3',
          name: `順利完成「${topic}」與會後整理`,
          frac: 1.0,
          criteria: '活動順利結束，現場照片、簽到與來賓回饋皆已留存',
        },
      ],
      tasks: [
        {
          key: 't1',
          milestoneKey: 'ms-1',
          title: `確認日期預算，並預訂可容納 ${guestTarget} 的場地`,
          startFrac: 0,
          endFrac: 0.28,
          role: 'doer1',
          preds: [],
          subtasks: [
            `比較 2–3 間可容納 ${guestTarget} 的場地與設備（投影、音響）`,
            '確認場租預算並完成訂金保留',
          ],
        },
        {
          key: 't2',
          milestoneKey: 'ms-1',
          title: `整理邀請名單並發出報名確認（追蹤 ${guestTarget} 回覆）`,
          startFrac: 0.08,
          endFrac: 0.34,
          role: 'doer2',
          preds: [],
          subtasks: [
            '列出名單並發出時間地點通知（含報名表單）',
            '統計實際出席人數與飲食禁忌／需求',
          ],
        },
        {
          key: 't3',
          milestoneKey: 'ms-2',
          title: cateringTaskTitle,
          startFrac: 0.35,
          endFrac: 0.65,
          role: 'partner',
          preds: ['t1', 't2'],
          subtasks: [
            '依最終確認人數抓份量並確認送達／進場時間',
            '準備簽到表、名牌、展示樣品或伴手禮',
          ],
        },
        {
          key: 't4',
          milestoneKey: 'ms-2',
          title: '排定當天流程表與現場接待、拍照、控場分工',
          startFrac: 0.45,
          endFrac: 0.78,
          role: 'approver',
          preds: ['t2'],
          subtasks: [
            '寫出分鐘級 Rundown（報到、開場、互動體驗、交流）',
            '行前發送最後提醒給每位來賓與工作人員',
          ],
        },
        {
          key: 't5',
          milestoneKey: 'ms-3',
          title: `活動執行「${topic}」並整理現場照片與來賓回饋`,
          startFrac: 0.82,
          endFrac: 1.0,
          role: 'approver',
          preds: ['t3', 't4'],
          subtasks: [
            '提早進場完成設備與茶點擺設總確認',
            '會後整理活動照片、簽到紀錄與來賓意見',
          ],
        },
      ],
    };
  } else if (sem.isPresentation) {
    const durationMatch = semanticSource.match(/(\d+)\s*分鐘/);
    const duration = durationMatch ? `${durationMatch[1]} 分鐘` : '';
    bp = {
      phases: [
        { key: 'ph-1', name: '階段一：主軸大綱與時間分配', goal: duration ? `把 ${duration} 明確分給每位講者` : '確認每位講者段落與時間' },
        { key: 'ph-2', name: '階段二：分頭製作與合併簡報', goal: '對齊版面風格並整合為同一份檔案' },
        { key: 'ph-3', name: '階段三：計時彩排與正式發表', goal: '確保每人順利上台且不超時' },
      ],
      milestones: [
        {
          key: 'ms-1',
          phaseKey: 'ph-1',
          name: '簡報架構與每人段落定案',
          frac: 0.28,
          criteria: duration ? `每段都有明確講者、負責頁數與 ${duration} 內的時間上限` : '每段都有明確講者、負責頁數與時間上限',
        },
        {
          key: 'ms-2',
          phaseKey: 'ph-2',
          name: '完整投影片定稿可進行彩排',
          frac: 0.68,
          criteria: '所有人的投影片已合成一份完整可播放檔案',
        },
        {
          key: 'ms-3',
          phaseKey: 'ph-3',
          name: '完成全員計時彩排與正式上台報告',
          frac: 1.0,
          criteria: duration ? `全員一起計時彩排通過，簡報於 ${duration} 內順利報告完畢` : '全員一起計時彩排通過並順利報告完畢',
        },
      ],
      tasks: [
        {
          key: 't1',
          milestoneKey: 'ms-1',
          title: duration ? `確認簡報核心重點與 ${duration} 分段時間表` : '確認簡報核心重點與分段時間表',
          startFrac: 0,
          endFrac: 0.28,
          role: 'approver',
          preds: [],
          subtasks: ['選出觀眾一定要記住的 3 個核心結論', '確認每位組員負責的段落與秒數'],
        },
        {
          key: 't2',
          milestoneKey: 'ms-2',
          title: '各自完成負責頁數的投影片草稿',
          startFrac: 0.3,
          endFrac: 0.56,
          role: 'doer1',
          preds: ['t1'],
          subtasks: ['套用共同母片模板，每頁只放一個重點', '寫下上台時要講的關鍵逐字重點'],
        },
        {
          key: 't3',
          milestoneKey: 'ms-2',
          title: '合併全組投影片並統一開場與結尾轉場',
          startFrac: 0.56,
          endFrac: 0.68,
          role: 'doer2',
          preds: ['t2'],
          subtasks: ['對齊字體與圖表大小', '確認檔案在現場設備能正常播放'],
        },
        {
          key: 't4',
          milestoneKey: 'ms-3',
          title: `全員計時彩排 1 次並修剪超時段落`,
          startFrac: 0.7,
          endFrac: 0.9,
          role: 'partner',
          preds: ['t3'],
          subtasks: [duration ? `實際拿碼錶計時確認壓在 ${duration} 內` : '實際拿碼錶計時確認不超時', '微調交棒話術與簡報頁數'],
        },
        {
          key: 't5',
          milestoneKey: 'ms-3',
          title: '定稿最終簡報檔並完成正式上台報告',
          startFrac: 0.9,
          endFrac: 1.0,
          role: 'approver',
          preds: ['t4'],
          subtasks: ['備份 PDF 與簡報檔至隨身碟／雲端', '全員完成正式發表'],
        },
      ],
    };
  } else {
    const blueprints: Record<ProjectTemplateType, TemplateBlueprint> = {
      pilot: {
        phases: [
          { key: 'ph-1', name: '階段一：前置對齊與準備', goal: '對齊範圍、SOP 與配合窗口' },
          { key: 'ph-2', name: '階段二：小規模試跑（Pilot）', goal: '實際演練並蒐集卡點與回饋' },
          { key: 'ph-3', name: '階段三：修正定案與正式交付', goal: `完成驗收並交出「${deliverable.slice(0, 18)}」` },
        ],
        milestones: [
          { key: 'ms-1', phaseKey: 'ph-1', name: '前置作業與窗口就緒', frac: 0.35, criteria: 'SOP 初稿、名單與配合窗口確認完畢' },
          { key: 'ms-2', phaseKey: 'ph-2', name: '完成試跑與問題彙整', frac: 0.75, criteria: '試跑執行完成並產出改善清單' },
          { key: 'ms-3', phaseKey: 'ph-3', name: `正式交付：${deliverable.slice(0, 22)}`, frac: 1.0, criteria: 'PM 驗收所有交付項目無誤' },
        ],
        tasks: [
          { key: 't1', milestoneKey: 'ms-1', title: `定義「${deliverable.slice(0, 18)}」驗收條件`, startFrac: 0, endFrac: 0.18, role: 'approver', preds: [], subtasks: ['列出這次一定做 vs 暫不做的項目', '確認驗收標準'] },
          { key: 't2', milestoneKey: 'ms-1', title: `與${partnerLabel}對齊配合方式與時程`, startFrac: 0.08, endFrac: 0.28, role: 'partner', preds: ['t1'], subtasks: ['確認對方窗口與交件格式', '確認前置需簽核或準備事項'] },
          { key: 't3', milestoneKey: 'ms-1', title: `完成${sem.countLabel ? `${sem.countLabel}的` : ''}操作手冊／準備清單`, startFrac: 0.18, endFrac: 0.35, role: 'doer1', preds: ['t1'], subtasks: ['建立實際執行步驟', '讓執行者先走讀一次'] },
          { key: 't4', milestoneKey: 'ms-2', title: `執行${sem.countLabel ? `${sem.countLabel}` : ''}試跑並紀錄卡點`, startFrac: 0.38, endFrac: 0.62, role: 'doer2', preds: ['t2', 't3'], subtasks: ['實測完整流程', '記錄卡關原因與耗時'] },
          { key: 't5', milestoneKey: 'ms-2', title: '彙整回饋並完成必要修正', startFrac: 0.62, endFrac: 0.75, role: 'doer1', preds: ['t4'], subtasks: ['修正高優先錯誤', '更新操作說明'] },
          { key: 't6', milestoneKey: 'ms-3', title: `最終確認與正式交付（${deliverable.slice(0, 16)}）`, startFrac: 0.78, endFrac: 1.0, role: 'approver', preds: ['t5'], subtasks: ['確認所有配合窗口已完成交接', '留存最終版本連結'] },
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
          { key: 't1', milestoneKey: 'ms-1', title: `盤點「${deliverable.slice(0, 18)}」核心功能與驗收條件`, startFrac: 0, endFrac: 0.15, role: 'approver', preds: [], subtasks: ['確認 MVP 必備功能', '確認上線目標日期'] },
          { key: 't2', milestoneKey: 'ms-1', title: '完成畫面原型／文案與流程定稿', startFrac: 0.12, endFrac: 0.3, role: 'doer1', preds: ['t1'], subtasks: ['整理畫面草稿', '與相關人員確認文案'] },
          { key: 't3', milestoneKey: 'ms-2', title: '核心功能建置與資料串接', startFrac: 0.31, endFrac: 0.65, role: 'doer2', preds: ['t2'], subtasks: ['完成主要頁面／API', '自測邊界條件'] },
          { key: 't4', milestoneKey: 'ms-2', title: `與${partnerLabel}確認權限、帳號或外部設定`, startFrac: 0.45, endFrac: 0.72, role: 'partner', preds: ['t2'], subtasks: ['申請必要帳號或金鑰', '確認外部合規細節'] },
          { key: 't5', milestoneKey: 'ms-3', title: '內部驗收測試與 Bug 修補', startFrac: 0.73, endFrac: 0.9, role: 'doer1', preds: ['t3', 't4'], subtasks: ['跑一次完整使用流程', '修復阻礙型問題'] },
          { key: 't6', milestoneKey: 'ms-3', title: '正式部署上線與通知相關人', startFrac: 0.9, endFrac: 1.0, role: 'approver', preds: ['t5'], subtasks: ['確認正式環境運作正常', '發送完成通知'] },
        ],
      },
      event: {
        phases: [
          { key: 'ph-1', name: '階段一：對象邀約與流程定案', goal: `敲定 ${targetPeople}、時間與場地` },
          { key: 'ph-2', name: '階段二：行前準備與對齊確認', goal: '備齊教材／物料並完成最後確認' },
          { key: 'ph-3', name: `階段三：執行與交付「${artifactLabel}」`, goal: '完成活動並整理回饋紀錄' },
        ],
        milestones: [
          { key: 'ms-1', phaseKey: 'ph-1', name: `${targetPeople}與議程時間確認`, frac: 0.32, criteria: '參與名單與場次時間確定' },
          { key: 'ms-2', phaseKey: 'ph-2', name: '行前物資與流程測試就緒', frac: 0.78, criteria: '所有物資、場地與行前通知發送完畢' },
          { key: 'ms-3', phaseKey: 'ph-3', name: `完成交付：${deliverable.slice(0, 22)}`, frac: 1.0, criteria: `完成現場執行並產出「${artifactLabel}」` },
        ],
        tasks: [
          { key: 't1', milestoneKey: 'ms-1', title: `確認 ${targetPeople} 名單、時段與達成條件`, startFrac: 0, endFrac: 0.18, role: 'approver', preds: [], subtasks: ['敲定日期與時段', `確認需要產出的${artifactLabel}`] },
          { key: 't2', milestoneKey: 'ms-1', title: `聯繫${partnerLabel}確認場地／設備或配合時間`, startFrac: 0.14, endFrac: 0.32, role: 'partner', preds: ['t1'], subtasks: ['發出行事曆邀請', '確認所需設備清單'] },
          { key: 't3', milestoneKey: 'ms-2', title: `準備「${deliverable.slice(0, 16)}」所需引導資料或表單`, startFrac: 0.33, endFrac: 0.62, role: 'doer1', preds: ['t1'], subtasks: ['完成初稿', '內部走讀順稿'] },
          { key: 't4', milestoneKey: 'ms-2', title: '發出提醒與場地／教材最後確認', startFrac: 0.63, endFrac: 0.78, role: 'doer2', preds: ['t2', 't3'], subtasks: ['發出會前通知給參與對象', '測試投影／現場設備環境'] },
          { key: 't5', milestoneKey: 'ms-3', title: `執行「${deliverable.slice(0, 14)}」並彙整${artifactLabel}`, startFrac: 0.80, endFrac: 1.0, role: 'approver', preds: ['t4'], subtasks: ['現場紀錄問題與待辦', `產出並分享${artifactLabel}`] },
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
          { key: 't1', milestoneKey: 'ms-1', title: `盤點「${deliverable.slice(0, 16)}」現有痛點與必要欄位`, startFrac: 0, endFrac: 0.18, role: 'doer1', preds: [], subtasks: ['整理目前卡住的步驟', '列出需留存的紀錄項目'] },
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
          { key: 't1', milestoneKey: 'ms-1', title: `確認「${deliverable.slice(0, 18)}」交付清單與驗收標準`, startFrac: 0, endFrac: 0.18, role: 'approver', preds: [], subtasks: ['確認需要誰配合', '設定里程碑檢核點'] },
          { key: 't2', milestoneKey: 'ms-1', title: `與${partnerLabel}確認配合介面與時程`, startFrac: 0.14, endFrac: 0.3, role: 'partner', preds: ['t1'], subtasks: ['對齊交付格式與時間'] },
          { key: 't3', milestoneKey: 'ms-2', title: `執行「${deliverable.slice(0, 16)}」主要產出與核心作業`, startFrac: 0.32, endFrac: 0.72, role: 'doer1', preds: ['t2'], subtasks: ['完成初版產出', '定期回報進度'] },
          { key: 't4', milestoneKey: 'ms-3', title: `成果檢核與正式交付（${artifactLabel}）`, startFrac: 0.74, endFrac: 1.0, role: 'approver', preds: ['t3'], subtasks: ['依驗收標準逐項確認', '整理交付紀錄'] },
        ],
      },
    };
    bp = blueprints[projectType];
  }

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

  const inferTaskFormat = (titleText: string): DeliverableFormat => {
    if (/(連結|網址|試玩版|測試帳號|系統|網站|網頁|部署|上線|表單|原型)/.test(titleText)) {
      return '連結';
    }
    if (/(報告|摘要|簡報|名單|手冊|投影片|截圖|檔案|清單|PDF)/.test(titleText)) {
      return '檔案';
    }
    return '文字';
  };

  const tasks: GeneratedTaskDraft[] = bp.tasks.map((t) => {
    const startDate = atFraction(t.startFrac);
    const rawDue = atFraction(t.endFrac);
    const dueDate = rawDue < startDate ? startDate : rawDue;
    const msCriteria = milestones.find((m) => m.key === t.milestoneKey)?.criteria || '';
    const inferredCriteria =
      t.subtasks.length > 0
        ? `完成「${t.subtasks.join('、')}」，並可供驗收窗口直接確認。`
        : msCriteria || `完成「${t.title}」並附上可核對結果。`;
    return {
      key: t.key,
      milestoneKey: t.milestoneKey,
      title: t.title,
      startDate,
      dueDate,
      assigneeNames: pickAssignees(t.role),
      predecessorKeys: t.preds,
      subtasks: t.subtasks,
      format: inferTaskFormat(t.title),
      criteria: inferredCriteria,
    };
  });

  // Strict invariant: no task due date may exceed its milestone date
  const dateWarnings = enforceMilestoneDateConsistency(milestones, tasks);

  // Reflection prompts for first-time PMs: surface what might be missing!
  const missingQuestions: string[] = [];
  if (sem.outputArtifact) {
    missingQuestions.push(`這份「${sem.outputArtifact}」最後要交給誰看？對方有沒有固定格式要求？`);
  }
  if (!hasExplicitDeadline) {
    missingQuestions.push(`還沒指定正式截止日，系統目前先暫抓 3 週（${formatMD(targetDeadline)}）排程。`);
  }
  if (doers.length === 0) {
    missingQuestions.push('還沒指定第一件事要交給哪位夥伴，下一步可先挑一個人開始分工。');
  }
  if (partners.length === 0 && (sem.hasExplicitVenueNeed || sem.isPlaytest || sem.isTraining || sem.isSopOrProcurement)) {
    missingQuestions.push('這個目標通常會牽涉場地、設備或外部確認，建議先確認誰是「配合窗口」。');
  }

  const notes: string[] = [
    `已從「${deliverable}」（目標 ${targetDeadline}）反向倒推出 ${bp.phases.length} 個階段、${milestones.length} 個里程碑與 ${tasks.length} 項建議任務。`,
  ];
  if (sem.countLabel) {
    notes.push(`已保留關鍵目標「${sem.countLabel}」並轉為可檢核的任務與完成條件。`);
  }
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
    missingQuestions,
    dateWarnings,
  };
}
