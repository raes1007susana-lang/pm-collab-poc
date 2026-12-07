-- =============================================================================
-- 輕量化跨專業專案協作工具｜內部試用版（派工與進度回報）Migration 002
-- Migration: 002_internal_trial_assignment.sql
--
-- 本檔為冪等腳本（可安全重複執行），包含兩部分：
-- 1. 任務派工與進度欄位（欄位級版本號分離，確保 PM 改期限與組員改進度完全不覆蓋）：
--    - tasks.assignee_member_id + assignee_version（複合外鍵強制負責人隸屬同專案）
--    - tasks.progress_status ('todo' | 'in_progress' | 'blocked' | 'done') + progress_status_version
--    - tasks.progress_note + progress_note_version
--    - 擴充 poc_patch_task_field 支援 5 個獨立欄位的原子比對更新與衝突回報
-- 2. 統一草稿儲存與發布鎖定順序：
--    - poc_save_plan_draft 與 poc_publish_plan_draft 均先鎖 tasks 再鎖 plan_drafts，
--      消除並發 AB-BA 死鎖風險。
-- 3. 維持 RLS 與最小權限（僅授權 service_role，全面 SECURITY INVOKER）。
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. 擴充 public.tasks：負責人與進度回報欄位（皆具獨立版本號）
-- -----------------------------------------------------------------------------
ALTER TABLE public.tasks
  ADD COLUMN IF NOT EXISTS assignee_member_id uuid NULL,
  ADD COLUMN IF NOT EXISTS assignee_version integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS progress_status text NOT NULL DEFAULT 'todo',
  ADD COLUMN IF NOT EXISTS progress_status_version integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS progress_note text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS progress_note_version integer NOT NULL DEFAULT 1;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'tasks_assignee_version_check'
  ) THEN
    ALTER TABLE public.tasks
      ADD CONSTRAINT tasks_assignee_version_check CHECK (assignee_version >= 1);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'tasks_progress_status_check'
  ) THEN
    ALTER TABLE public.tasks
      ADD CONSTRAINT tasks_progress_status_check
      CHECK (progress_status IN ('todo', 'in_progress', 'blocked', 'done'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'tasks_progress_status_version_check'
  ) THEN
    ALTER TABLE public.tasks
      ADD CONSTRAINT tasks_progress_status_version_check CHECK (progress_status_version >= 1);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'tasks_progress_note_check'
  ) THEN
    ALTER TABLE public.tasks
      ADD CONSTRAINT tasks_progress_note_check CHECK (char_length(progress_note) <= 500);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'tasks_progress_note_version_check'
  ) THEN
    ALTER TABLE public.tasks
      ADD CONSTRAINT tasks_progress_note_version_check CHECK (progress_note_version >= 1);
  END IF;

  -- 複合外鍵（PG 預設 MATCH SIMPLE）：未指派（NULL）放行；有指派時強制負責人隸屬同一專案
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'tasks_assignee_member_project_fk'
  ) THEN
    ALTER TABLE public.tasks
      ADD CONSTRAINT tasks_assignee_member_project_fk
      FOREIGN KEY (assignee_member_id, project_id)
      REFERENCES public.members(id, project_id)
      ON DELETE RESTRICT;
  END IF;
END;
$$;

CREATE INDEX IF NOT EXISTS idx_tasks_project_assignee
  ON public.tasks (project_id, assignee_member_id);

-- -----------------------------------------------------------------------------
-- 2. 升級 poc_patch_task_field：支援 5 個獨立欄位的原子比對更新（先移除舊 6 參數簽名避免多載衝突）
-- -----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.poc_patch_task_field(uuid, uuid, text, integer, text, date);

CREATE OR REPLACE FUNCTION public.poc_patch_task_field(
  p_project_id uuid,
  p_task_id uuid,
  p_field text,
  p_expected_version integer,
  p_new_title text DEFAULT NULL,
  p_new_due_date date DEFAULT NULL,
  p_new_assignee_member_id uuid DEFAULT NULL,
  p_new_progress_status text DEFAULT NULL,
  p_new_progress_note text DEFAULT NULL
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
      AND title_version = p_expected_version
    RETURNING * INTO v_task;

  ELSIF p_field = 'due_date' THEN
    UPDATE public.tasks
    SET due_date = p_new_due_date,
        due_date_version = due_date_version + 1
    WHERE id = p_task_id
      AND project_id = p_project_id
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
      AND progress_note_version = p_expected_version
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
    AND project_id = p_project_id;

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

-- -----------------------------------------------------------------------------
-- 3. 統一草稿儲存與發布鎖定順序：tasks (FOR UPDATE) -> plan_drafts (FOR UPDATE)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.poc_save_plan_draft(
  p_project_id uuid,
  p_task_id uuid,
  p_pm_user_id uuid,
  p_draft_due_date date,
  p_draft_note text DEFAULT '',
  p_base_due_date_version integer DEFAULT NULL,
  p_draft_id uuid DEFAULT NULL,
  p_expected_draft_version integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_is_owner boolean;
  v_task public.tasks%ROWTYPE;
  v_draft public.plan_drafts%ROWTYPE;
  v_base_ver integer;
BEGIN
  IF p_pm_user_id IS NULL THEN
    RETURN jsonb_build_object('status', 'forbidden');
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.projects
    WHERE id = p_project_id AND owner_user_id = p_pm_user_id
  ) INTO v_is_owner;

  IF NOT v_is_owner THEN
    RETURN jsonb_build_object('status', 'forbidden');
  END IF;

  IF char_length(COALESCE(p_draft_note, '')) > 500 THEN
    RAISE EXCEPTION 'draft_note must be <= 500 characters' USING ERRCODE = '22023';
  END IF;

  -- Lock Order Step 1: Lock tasks FIRST
  SELECT * INTO v_task
  FROM public.tasks
  WHERE id = p_task_id
    AND project_id = p_project_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'task_not_found');
  END IF;

  IF p_draft_id IS NULL THEN
    -- Lock Order Step 2: Lock active plan_drafts SECOND
    SELECT * INTO v_draft
    FROM public.plan_drafts
    WHERE task_id = p_task_id
      AND project_id = p_project_id
      AND status = 'draft'
    FOR UPDATE;

    IF FOUND THEN
      RETURN jsonb_build_object(
        'status', 'draft_conflict',
        'reason', 'active_draft_exists',
        'draft', to_jsonb(v_draft)
      );
    END IF;

    v_base_ver := COALESCE(p_base_due_date_version, v_task.due_date_version);

    IF v_base_ver <> v_task.due_date_version THEN
      RETURN jsonb_build_object(
        'status', 'task_conflict',
        'expected_due_date_version', v_base_ver,
        'current_task', to_jsonb(v_task)
      );
    END IF;

    INSERT INTO public.plan_drafts (
      project_id,
      task_id,
      draft_due_date,
      draft_note,
      base_due_date_version,
      status,
      updated_by_user_id
    )
    VALUES (
      p_project_id,
      p_task_id,
      p_draft_due_date,
      COALESCE(p_draft_note, ''),
      v_base_ver,
      'draft',
      p_pm_user_id
    )
    RETURNING * INTO v_draft;

    RETURN jsonb_build_object(
      'status', 'saved',
      'draft', to_jsonb(v_draft)
    );
  END IF;

  IF p_expected_draft_version IS NULL OR p_expected_draft_version < 1 THEN
    RAISE EXCEPTION 'p_expected_draft_version must be >= 1 when updating a draft'
      USING ERRCODE = '22023';
  END IF;

  -- Lock Order Step 2: Lock target plan_drafts SECOND
  SELECT * INTO v_draft
  FROM public.plan_drafts
  WHERE id = p_draft_id
    AND project_id = p_project_id
    AND task_id = p_task_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'draft_not_found');
  END IF;

  IF v_draft.status = 'published' THEN
    RETURN jsonb_build_object(
      'status', 'already_published',
      'draft', to_jsonb(v_draft)
    );
  END IF;

  IF v_draft.draft_version <> p_expected_draft_version THEN
    RETURN jsonb_build_object(
      'status', 'draft_conflict',
      'expected_draft_version', p_expected_draft_version,
      'draft', to_jsonb(v_draft)
    );
  END IF;

  IF p_base_due_date_version IS NOT NULL AND p_base_due_date_version <> v_task.due_date_version THEN
    RETURN jsonb_build_object(
      'status', 'task_conflict',
      'expected_due_date_version', p_base_due_date_version,
      'draft', to_jsonb(v_draft),
      'current_task', to_jsonb(v_task)
    );
  END IF;

  UPDATE public.plan_drafts
  SET draft_due_date = p_draft_due_date,
      draft_note = COALESCE(p_draft_note, ''),
      base_due_date_version = COALESCE(p_base_due_date_version, v_draft.base_due_date_version),
      draft_version = draft_version + 1,
      updated_by_user_id = p_pm_user_id
  WHERE id = v_draft.id
  RETURNING * INTO v_draft;

  RETURN jsonb_build_object(
    'status', 'saved',
    'draft', to_jsonb(v_draft)
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.poc_publish_plan_draft(
  p_project_id uuid,
  p_draft_id uuid,
  p_pm_user_id uuid,
  p_expected_draft_version integer,
  p_expected_due_date_version integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_is_owner boolean;
  v_task_id uuid;
  v_task public.tasks%ROWTYPE;
  v_draft public.plan_drafts%ROWTYPE;
  v_target_base_version integer;
  v_now timestamptz := now();
BEGIN
  IF p_pm_user_id IS NULL THEN
    RETURN jsonb_build_object('status', 'forbidden');
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.projects
    WHERE id = p_project_id AND owner_user_id = p_pm_user_id
  ) INTO v_is_owner;

  IF NOT v_is_owner THEN
    RETURN jsonb_build_object('status', 'forbidden');
  END IF;

  IF p_expected_draft_version IS NULL OR p_expected_draft_version < 1 THEN
    RAISE EXCEPTION 'p_expected_draft_version must be >= 1' USING ERRCODE = '22023';
  END IF;

  -- Non-locking lookup of task_id so we lock tasks BEFORE plan_drafts
  SELECT task_id INTO v_task_id
  FROM public.plan_drafts
  WHERE id = p_draft_id
    AND project_id = p_project_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'draft_not_found');
  END IF;

  -- Lock Order Step 1: Lock tasks FIRST
  SELECT * INTO v_task
  FROM public.tasks
  WHERE id = v_task_id
    AND project_id = p_project_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'task_not_found');
  END IF;

  -- Lock Order Step 2: Lock plan_drafts SECOND (re-read fresh state under lock)
  SELECT * INTO v_draft
  FROM public.plan_drafts
  WHERE id = p_draft_id
    AND project_id = p_project_id
    AND task_id = v_task_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'draft_not_found');
  END IF;

  IF v_draft.status = 'published' THEN
    RETURN jsonb_build_object(
      'status', 'already_published',
      'draft', to_jsonb(v_draft)
    );
  END IF;

  IF v_draft.draft_version <> p_expected_draft_version THEN
    RETURN jsonb_build_object(
      'status', 'draft_conflict',
      'expected_draft_version', p_expected_draft_version,
      'draft', to_jsonb(v_draft)
    );
  END IF;

  v_target_base_version := COALESCE(p_expected_due_date_version, v_draft.base_due_date_version);

  IF v_task.due_date_version <> v_target_base_version THEN
    RETURN jsonb_build_object(
      'status', 'task_conflict',
      'expected_due_date_version', v_target_base_version,
      'draft', to_jsonb(v_draft),
      'current_task', to_jsonb(v_task)
    );
  END IF;

  UPDATE public.tasks
  SET due_date = v_draft.draft_due_date,
      due_date_version = due_date_version + 1
  WHERE id = v_task.id
    AND project_id = p_project_id
  RETURNING * INTO v_task;

  UPDATE public.plan_drafts
  SET status = 'published',
      draft_version = draft_version + 1,
      base_due_date_version = v_target_base_version,
      updated_by_user_id = p_pm_user_id,
      published_at = v_now
  WHERE id = v_draft.id
  RETURNING * INTO v_draft;

  RETURN jsonb_build_object(
    'status', 'published',
    'draft', to_jsonb(v_draft),
    'task', to_jsonb(v_task)
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 4. 收斂函式權限（僅授權 service_role）
-- -----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.poc_patch_task_field(uuid, uuid, text, integer, text, date, uuid, text, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.poc_save_plan_draft(uuid, uuid, uuid, date, text, integer, uuid, integer) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.poc_publish_plan_draft(uuid, uuid, uuid, integer, integer) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.poc_patch_task_field(uuid, uuid, text, integer, text, date, uuid, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.poc_save_plan_draft(uuid, uuid, uuid, date, text, integer, uuid, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.poc_publish_plan_draft(uuid, uuid, uuid, integer, integer) TO service_role;

COMMIT;
