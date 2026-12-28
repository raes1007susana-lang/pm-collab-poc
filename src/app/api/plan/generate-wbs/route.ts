import { NextRequest, NextResponse } from 'next/server';
import { getAuthenticatedPmUser } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import {
  enforceMilestoneDateConsistency,
  generateReverseWbsDraft,
  type GeneratedWbsDraft,
  type GenerateWbsInput,
  type ProjectTemplateType,
  type ReverseStakeholderInput,
} from '@/lib/wbs-generator';
import { todayIso } from '@/lib/dates';

export const dynamic = 'force-dynamic';

async function tryAiGenerateWbs(
  input: GenerateWbsInput
): Promise<GeneratedWbsDraft | null> {
  const geminiKey = process.env.GEMINI_API_KEY?.trim();
  const openaiKey = process.env.OPENAI_API_KEY?.trim();
  if (!geminiKey && !openaiKey) return null;

  const today = input.today || todayIso();
  const systemPrompt = [
    '你是一位專門輔導入門 Junior PM 的資深專案教練。',
    '請根據使用者提供的最終交付成果、目標日期、專案類型、相關人員（誰做事/誰配合/誰驗收）以及 Markdown 筆記，以「反向拆解」產出務實、白話、可直接執行的 WBS 草案。',
    '務必保留輸入目標中的具體數量、對象、交付物與檢核條件（例如 5 位玩家、8 位志工、口頭演練通過紀錄），不可產出空泛樣板名稱，且每個任務的截止日不可晚於所屬里程碑日期。',
    `今天日期是 ${today}。所有日期必須是 YYYY-MM-DD 格式，且邏輯合理。`,
    '只回傳純 JSON，不要任何 markdown 圍欄或額外說明文字，結構必須符合：',
    '{ "projectName": string, "purpose": string, "deliverable": string, "scopeIn": string, "scopeOut": string, "projectType": "pilot"|"launch"|"event"|"ops"|"custom", "phases": [{"key": string, "name": string, "goal": string}], "milestones": [{"key": string, "phaseKey": string, "name": string, "date": "YYYY-MM-DD", "criteria": string}], "tasks": [{"key": string, "milestoneKey": string, "title": string, "startDate": "YYYY-MM-DD", "dueDate": "YYYY-MM-DD", "assigneeNames": string[], "predecessorKeys": string[], "subtasks": string[]}], "notes": string[], "missingQuestions": string[] }',
  ].join('\n');

  const userPrompt = JSON.stringify({
    projectName: input.projectName || '',
    deliverable: input.deliverable || '',
    deadline: input.deadline || null,
    projectType: input.projectType || 'pilot',
    stakeholders: input.stakeholders || [],
    markdownContent: (input.markdownContent || '').slice(0, 6000),
  });

  try {
    let rawText = '';
    if (geminiKey) {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(geminiKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: `${systemPrompt}\n\n輸入：\n${userPrompt}` }] }],
            generationConfig: { responseMimeType: 'application/json', temperature: 0.3 },
          }),
          signal: AbortSignal.timeout(15000),
        }
      );
      if (!res.ok) return null;
      const json = (await res.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      rawText = json.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
    } else if (openaiKey) {
      const res = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${openaiKey}`,
        },
        body: JSON.stringify({
          model: 'gpt-4o-mini',
          temperature: 0.3,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
          ],
        }),
        signal: AbortSignal.timeout(15000),
      });
      if (!res.ok) return null;
      const json = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      rawText = json.choices?.[0]?.message?.content ?? '';
    }

    if (!rawText) return null;
    const cleaned = rawText.replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
    const parsed = JSON.parse(cleaned) as Partial<GeneratedWbsDraft>;
    if (
      !Array.isArray(parsed.milestones) ||
      parsed.milestones.length === 0 ||
      !Array.isArray(parsed.tasks) ||
      parsed.tasks.length === 0
    ) {
      return null;
    }

    const dateWarnings = enforceMilestoneDateConsistency(parsed.milestones, parsed.tasks);

    return {
      projectName: parsed.projectName || input.projectName || 'AI 拆解專案',
      purpose: parsed.purpose || '',
      deliverable: parsed.deliverable || input.deliverable || '',
      scopeIn: parsed.scopeIn || '',
      scopeOut: parsed.scopeOut || '',
      projectType: (parsed.projectType as ProjectTemplateType) || 'custom',
      phases: Array.isArray(parsed.phases) ? parsed.phases : [],
      milestones: parsed.milestones,
      tasks: parsed.tasks,
      notes: Array.isArray(parsed.notes) ? parsed.notes : ['已由 AI 依反向拆解產出 WBS 草案，可自由編修。'],
      missingQuestions: Array.isArray(parsed.missingQuestions) ? parsed.missingQuestions : [],
      dateWarnings,
    };
  } catch {
    return null;
  }
}

export async function POST(request: NextRequest) {
  if (!verifySameOrigin(request)) {
    return NextResponse.json({ error: 'Invalid origin' }, { status: 403 });
  }

  const pm = await getAuthenticatedPmUser();
  if (!pm) {
    return NextResponse.json(
      { error: '請先以 PM 帳號登入後再使用自動拆解功能。' },
      { status: 401, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const stakeholders: ReverseStakeholderInput[] = Array.isArray(body.stakeholders)
    ? body.stakeholders
        .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === 'object'))
        .map((s) => ({
          name: typeof s.name === 'string' ? s.name.trim().slice(0, 60) : '',
          roleType: (
            s.roleType === 'partner' || s.roleType === 'approver' ? s.roleType : 'doer'
          ) as 'doer' | 'partner' | 'approver',
          specialty: typeof s.specialty === 'string' ? s.specialty.trim().slice(0, 40) : '',
        }))
        .filter((s) => s.name.length > 0)
    : [];

  const input: GenerateWbsInput = {
    projectName: typeof body.projectName === 'string' ? body.projectName.trim() : '',
    deliverable: typeof body.deliverable === 'string' ? body.deliverable.trim() : '',
    deadline:
      typeof body.deadline === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.deadline.trim())
        ? body.deadline.trim()
        : null,
    projectType:
      typeof body.projectType === 'string'
        ? (body.projectType.trim() as ProjectTemplateType)
        : 'pilot',
    stakeholders,
    markdownContent:
      typeof body.markdownContent === 'string' ? body.markdownContent : '',
    today: todayIso(),
  };

  if (!input.projectName && !input.deliverable && !input.markdownContent?.trim()) {
    return NextResponse.json(
      { error: '請至少填寫「最終交付成果」或貼入「Markdown 專案內容」。' },
      { status: 400 }
    );
  }

  const aiDraft = await tryAiGenerateWbs(input);
  if (aiDraft) {
    return NextResponse.json(
      { ok: true, mode: 'ai', draft: aiDraft },
      { status: 200, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const fallbackDraft = generateReverseWbsDraft(input);
  const mode = input.markdownContent?.trim() ? 'markdown' : 'template';

  return NextResponse.json(
    { ok: true, mode, draft: fallbackDraft },
    { status: 200, headers: { 'Cache-Control': 'no-store' } }
  );
}
