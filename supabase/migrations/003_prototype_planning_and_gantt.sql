-- =============================================================================
-- 輕量化跨專業專案協作工具｜整合原型版（專案定義、獨立 Deadline、排程起訖日與甘特圖）
-- Migration: 003_prototype_planning_and_gantt.sql
--
-- 本檔為冪等腳本（可安全重複執行），完整相容既有專案、成員、邀請與任務資料：
-- 1. public.projects 新增獨立專案定義、獨立專案 Deadline（可 NULL＝無固定期限）、
--    本週目標與階段／里程碑結構（plan_json）。
-- 2. public.members 新增 specialty（專業角色，選填），保留原 role ('pm'/'member') 權限約束。
-- 3. public.tasks 新增 start_date（排程開始日）、milestone_id（歸屬里程碑）、
--    blocker（卡關說明）與 archived_at（軟刪除，維持 service_role 零 DELETE 權限）。
--    每個欄位各自維護版本號，且修改任務日期絕對不會影響 projects.deadline。
-- 4. 擴充 poc_patch_task_field 支援 start_date / due_date / milestone_id / blocker /
--    title / assignee_member_id / progress_status / progress_note。
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. 擴充 public.projects（既有專案預設 planned = true，直接進主頁）
-- -----------------------------------------------------------------------------
ALTER TABLE public.projects
  ADD COLUMN IF NOT EXISTS purpose text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS scope_in text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS scope_out text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS deliverable text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS deadline date NULL,
  ADD COLUMN IF NOT EXISTS deadline_label text NOT NULL DEFAULT 'Deadline',
  ADD COLUMN IF NOT EXISTS weekly_goal text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS weekly_note text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS planned boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS plan_json jsonb NOT NULL DEFAULT '{"phases":[],"milestones":[]}'::jsonb;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'projects_deadline_label_check'
  ) THEN
    ALTER TABLE public.projects
      ADD CONSTRAINT projects_deadline_label_check
      CHECK (char_length(deadline_label) <= 40);
  END IF;
END;
$$;

-- -----------------------------------------------------------------------------
-- 2. 擴充 public.members：專業角色說明（如 工程、設計、臨床）
-- -----------------------------------------------------------------------------
ALTER TABLE public.members
  ADD COLUMN IF NOT EXISTS specialty text NOT NULL DEFAULT '';

-- -----------------------------------------------------------------------------
-- 3. 擴充 public.tasks：排程開始日、歸屬里程碑、卡關說明與軟封存
-- -----------------------------------------------------------------------------
ALTER TABLE public.tasks
  ADD COLUMN IF NOT EXISTS milestone_id text NULL,
  ADD COLUMN IF NOT EXISTS start_date date NULL,
  ADD COLUMN IF NOT EXISTS start_date_version integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS blocker text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS blocker_version integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS archived_at timestamptz NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'tasks_start_date_version_check'
  ) THEN
    ALTER TABLE public.tasks
      ADD CONSTRAINT tasks_start_date_version_check CHECK (start_date_version >= 1);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'tasks_blocker_check'
  ) THEN
    ALTER TABLE public.tasks
      ADD CONSTRAINT tasks_blocker_check CHECK (char_length(blocker) <= 500);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'tasks_blocker_version_check'
  ) THEN
    ALTER TABLE public.tasks
      ADD CONSTRAINT tasks_blocker_version_check CHECK (blocker_version >= 1);
  END IF;
END;
$$;

CREATE INDEX IF NOT EXISTS idx_tasks_project_active
  ON public.tasks (project_id, created_at)
  WHERE archived_at IS NULL;

-- -----------------------------------------------------------------------------
-- 4. 升級 poc_patch_task_field：支援完整 8 個獨立欄位（絕不觸碰 projects.deadline）
-- -----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.poc_patch_task_field(uuid, uuid, text, integer, text, date, uuid, text, text);

CREATE OR REPLACE FUNCTION public.poc_patch_task_field(
  p_project_id uuid,
  p_task_id uuid,
  p_field text,
  p_expected_version integer,
  p_new_title text DEFAULT NULL,
  p_new_start_date date DEFAULT NULL,
  p_new_due_date date DEFAULT NULL,
  p_new_assignee_member_id uuid DEFAULT NULL,
  p_new_progress_status text DEFAULT NULL,
  p_new_progress_note text DEFAULT NULL,
  p_new_blocker text DEFAULT NULL,
  p_new_milestone_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_task public.tasks%ROWTYPE;
  v_member_exists boolean;
BEGIN
  IF p_expected_version IS NULL OR p_expected_version < 1 THEN
    RAISE EXCEPTION 'expected_version must be >= 1' USING ERRCODE = '22023';
  END IF;

  IF p_field = 'title' THEN
    IF p_new_title IS NULL OR char_length(trim(p_new_title)) NOT BETWEEN 1 AND 200 THEN
      RAISE EXCEPTION 'Task title must be 1..200 characters' USING ERRCODE = '22023';
    END IF;

    UPDATE public.tasks
    SET title = trim(p_new_title),
        title_version = title_version + 1
    WHERE id = p_task_id
      AND project_id = p_project_id
      AND archived_at IS NULL
      AND title_version = p_expected_version
    RETURNING * INTO v_task;

  ELSIF p_field = 'start_date' THEN
    UPDATE public.tasks
    SET start_date = p_new_start_date,
        start_date_version = start_date_version + 1
    WHERE id = p_task_id
      AND project_id = p_project_id
      AND archived_at IS NULL
      AND start_date_version = p_expected_version
    RETURNING * INTO v_task;

  ELSIF p_field = 'due_date' THEN
    UPDATE public.tasks
    SET due_date = p_new_due_date,
        due_date_version = due_date_version + 1
    WHERE id = p_task_id
      AND project_id = p_project_id
      AND archived_at IS NULL
      AND due_date_version = p_expected_version
    RETURNING * INTO v_task;

  ELSIF p_field = 'assignee_member_id' THEN
    IF p_new_assignee_member_id IS NOT NULL THEN
      SELECT EXISTS (
        SELECT 1 FROM public.members
        WHERE id = p_new_assignee_member_id AND project_id = p_project_id
      ) INTO v_member_exists;

      IF NOT v_member_exists THEN
        RETURN jsonb_build_object('status', 'invalid_assignee');
      END IF;
    END IF;

    UPDATE public.tasks
    SET assignee_member_id = p_new_assignee_member_id,
        assignee_version = assignee_version + 1
    WHERE id = p_task_id
      AND project_id = p_project_id
      AND archived_at IS NULL
      AND assignee_version = p_expected_version
    RETURNING * INTO v_task;

  ELSIF p_field = 'progress_status' THEN
    IF p_new_progress_status IS NULL
       OR p_new_progress_status NOT IN ('todo', 'in_progress', 'blocked', 'done') THEN
      RAISE EXCEPTION 'Invalid progress_status' USING ERRCODE = '22023';
    END IF;

    UPDATE public.tasks
    SET progress_status = p_new_progress_status,
        progress_status_version = progress_status_version + 1
    WHERE id = p_task_id
      AND project_id = p_project_id
      AND archived_at IS NULL
      AND progress_status_version = p_expected_version
    RETURNING * INTO v_task;

  ELSIF p_field = 'progress_note' THEN
    IF char_length(COALESCE(p_new_progress_note, '')) > 500 THEN
      RAISE EXCEPTION 'progress_note must be <= 500 characters' USING ERRCODE = '22023';
    END IF;

    UPDATE public.tasks
    SET progress_note = COALESCE(p_new_progress_note, ''),
        progress_note_version = progress_note_version + 1
    WHERE id = p_task_id
      AND project_id = p_project_id
      AND archived_at IS NULL
      AND progress_note_version = p_expected_version
    RETURNING * INTO v_task;

  ELSIF p_field = 'blocker' THEN
    IF char_length(COALESCE(p_new_blocker, '')) > 500 THEN
      RAISE EXCEPTION 'blocker must be <= 500 characters' USING ERRCODE = '22023';
    END IF;

    UPDATE public.tasks
    SET blocker = COALESCE(p_new_blocker, ''),
        blocker_version = blocker_version + 1
    WHERE id = p_task_id
      AND project_id = p_project_id
      AND archived_at IS NULL
      AND blocker_version = p_expected_version
    RETURNING * INTO v_task;

  ELSIF p_field = 'milestone_id' THEN
    UPDATE public.tasks
    SET milestone_id = NULLIF(trim(COALESCE(p_new_milestone_id, '')), '')
    WHERE id = p_task_id
      AND project_id = p_project_id
      AND archived_at IS NULL
    RETURNING * INTO v_task;

  ELSE
    RAISE EXCEPTION 'Unsupported field: %', p_field USING ERRCODE = '22023';
  END IF;

  IF FOUND THEN
    RETURN jsonb_build_object(
      'status', 'updated',
      'task', to_jsonb(v_task)
    );
  END IF;

  SELECT * INTO v_task
  FROM public.tasks
  WHERE id = p_task_id
    AND project_id = p_project_id
    AND archived_at IS NULL;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'not_found');
  END IF;

  RETURN jsonb_build_object(
    'status', 'conflict',
    'field', p_field,
    'expected_version', p_expected_version,
    'current_task', to_jsonb(v_task)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.poc_patch_task_field(uuid, uuid, text, integer, text, date, date, uuid, text, text, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.poc_patch_task_field(uuid, uuid, text, integer, text, date, date, uuid, text, text, text, text) TO service_role;

COMMIT;
