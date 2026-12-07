-- =============================================================================
-- 輕量化跨專業專案協作工具｜Technical POC Migration 002
-- Migration: 002_unify_draft_lock_order.sql
--
-- 變更目的：
-- 統一 poc_save_plan_draft 與 poc_publish_plan_draft 的資料列鎖定順序，
-- 兩支函式皆嚴格遵守：
--   1. 先鎖定 public.tasks（FOR UPDATE）
--   2. 再鎖定 public.plan_drafts（FOR UPDATE）
-- 消除草稿儲存與草稿發布並發執行時的 AB-BA 死鎖（deadlock）風險。
-- 同時維持 SECURITY INVOKER 與最小權限（僅授權 service_role 執行）。
-- =============================================================================

BEGIN;

-- 1. poc_save_plan_draft：鎖定順序 = tasks (FOR UPDATE) -> plan_drafts (FOR UPDATE)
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

  -- Lock Order Step 1: Lock tasks row FIRST
  SELECT * INTO v_task
  FROM public.tasks
  WHERE id = p_task_id
    AND project_id = p_project_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'task_not_found');
  END IF;

  IF p_draft_id IS NULL THEN
    -- Lock Order Step 2: Lock active plan_drafts row SECOND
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

  -- Lock Order Step 2: Lock target plan_drafts row SECOND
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

-- 2. poc_publish_plan_draft：統一鎖定順序 = tasks (FOR UPDATE) -> plan_drafts (FOR UPDATE)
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

  -- Non-locking lookup of task_id so we can lock tasks BEFORE plan_drafts
  SELECT task_id INTO v_task_id
  FROM public.plan_drafts
  WHERE id = p_draft_id
    AND project_id = p_project_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'draft_not_found');
  END IF;

  -- Lock Order Step 1: Lock tasks row FIRST (matches poc_save_plan_draft)
  SELECT * INTO v_task
  FROM public.tasks
  WHERE id = v_task_id
    AND project_id = p_project_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'task_not_found');
  END IF;

  -- Lock Order Step 2: Lock plan_drafts row SECOND (re-read fresh state under lock)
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

  -- Only update planning field (due_date); NEVER overwrite title or subtasks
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

REVOKE ALL ON FUNCTION public.poc_save_plan_draft(uuid, uuid, uuid, date, text, integer, uuid, integer) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.poc_publish_plan_draft(uuid, uuid, uuid, integer, integer) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.poc_save_plan_draft(uuid, uuid, uuid, date, text, integer, uuid, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.poc_publish_plan_draft(uuid, uuid, uuid, integer, integer) TO service_role;

COMMIT;
