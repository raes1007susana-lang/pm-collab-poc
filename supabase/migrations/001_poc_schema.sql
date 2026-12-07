-- =============================================================================
-- 輕量化跨專業專案協作工具｜Technical POC Database Schema（修訂版 v3）
-- Migration: 001_poc_schema.sql
--
-- 核心設計與安全防線：
-- 1. 7 張最小 POC 資料表，全面使用 UUID 穩定主鍵，不使用名稱作為識別鍵。
-- 2. 專案 Owner 與外鍵完整性：
--    - projects.owner_user_id 直接參照 auth.users(id)（ON DELETE RESTRICT），
--      階段 B 使用 Supabase Auth 虛構測試 PM 帳號、階段 C 改為 Google OAuth 真實 UID，
--      無需事後修改 schema。
--    - 透過複合外鍵強制 members(role='pm')、invitations.created_by_user_id、
--      plan_drafts.updated_by_user_id 皆必須與該專案的 projects.owner_user_id 一致。
--    - PM 專用 RPC（撤銷邀請、儲存草稿、發布草稿）於函式內顯式檢查 owner_user_id。
-- 3. 複合外鍵強制專案與角色隔離：
--    - invitations 透過 (member_id, project_id, member_role='member') 強制同專案且
--      不可指向 PM 角色。
--    - member_sessions 透過 (invitation_id, member_id, project_id) 強制三者完全一致，
--      觸發器確保 session 到期時間 <= 邀請到期時間，且撤銷／過期邀請不可建 session。
--    - subtasks / plan_drafts 透過 (task_id, project_id) 強制隸屬同專案父任務。
-- 4. 僅存 64 字元小寫 hex SHA-256 雜湊（CHECK 正則驗證），防止誤存明文 token。
-- 5. 最小權限收斂：
--    - 全部資料表啟用 RLS，撤銷 PUBLIC / anon / authenticated 的一切權限。
--    - service_role 僅授予 SELECT / INSERT / UPDATE（不授予 DELETE / TRUNCATE /
--      REFERENCES / TRIGGER），降低高權限金鑰誤刪資料風險。
--    - 所有 RPC 與觸發函式皆採 SECURITY INVOKER，僅授權 service_role 執行。
-- 6. 原子操作與版本比對（P06–P12）：
--    - 任務欄位級版本號（title_version / due_date_version）支援不同欄位並行與同欄位衝突。
--    - 草稿具備自身 draft_version 與基線 base_due_date_version 雙重版本比對。
--    - 新增子任務以 client_request_id 保證重試冪等不重複建立。
-- =============================================================================

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- -----------------------------------------------------------------------------
-- 1. projects：測試專案（主測試專案 + 隔離測試專案皆存於此）
--    owner_user_id 外鍵參照 auth.users(id)，強制對應真實的 Supabase Auth UID。
-- -----------------------------------------------------------------------------
CREATE TABLE public.projects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (char_length(trim(name)) BETWEEN 1 AND 120),
  owner_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT projects_id_owner_unique UNIQUE (id, owner_user_id)
);

CREATE INDEX idx_projects_owner_user_id ON public.projects (owner_user_id);

-- -----------------------------------------------------------------------------
-- 2. members：專案成員（PM 與一般成員；一般成員不要求 Google UID）
--    - members_pm_owner_fk（PG 預設 MATCH SIMPLE）：當 user_id 不為 NULL（即 role='pm'）
--      時，強制 (project_id, user_id) 必須完全符合 projects(id, owner_user_id)。
-- -----------------------------------------------------------------------------
CREATE TABLE public.members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  display_name text NOT NULL CHECK (char_length(trim(display_name)) BETWEEN 1 AND 80),
  role text NOT NULL CHECK (role IN ('pm', 'member')),
  user_id uuid NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT members_id_project_unique UNIQUE (id, project_id),
  CONSTRAINT members_id_project_role_unique UNIQUE (id, project_id, role),
  CONSTRAINT members_role_user_id_check CHECK (
    (role = 'pm' AND user_id IS NOT NULL)
    OR (role = 'member' AND user_id IS NULL)
  ),
  CONSTRAINT members_pm_owner_fk
    FOREIGN KEY (project_id, user_id)
    REFERENCES public.projects(id, owner_user_id)
    ON DELETE CASCADE
);

CREATE UNIQUE INDEX idx_members_unique_pm_per_project
  ON public.members (project_id, user_id)
  WHERE user_id IS NOT NULL;

CREATE INDEX idx_members_project_id ON public.members (project_id);

-- -----------------------------------------------------------------------------
-- 3. invitations：成員專屬邀請（Fragment #token 之 SHA-256 雜湊，不存明文）
--    - 預設自簽發起 7 天有效，有效期間內可重複開啟建立瀏覽器工作階段。
--    - member_role 鎖定為 'member'，外鍵保證不可對 PM 角色簽發邀請，亦不可跨專案。
--    - invitations_owner_fk 強制僅能由該專案的 owner_user_id 簽發邀請。
--    - 一旦到期或 revoked_at 有值，既有 session 與後續驗證一併失效。
-- -----------------------------------------------------------------------------
CREATE TABLE public.invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  member_id uuid NOT NULL,
  member_role text NOT NULL DEFAULT 'member' CHECK (member_role = 'member'),
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '7 days'),
  revoked_at timestamptz NULL,
  created_by_user_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT invitations_member_project_role_fk
    FOREIGN KEY (member_id, project_id, member_role)
    REFERENCES public.members(id, project_id, role)
    ON DELETE CASCADE,
  CONSTRAINT invitations_owner_fk
    FOREIGN KEY (project_id, created_by_user_id)
    REFERENCES public.projects(id, owner_user_id)
    ON DELETE CASCADE,
  CONSTRAINT invitations_id_member_project_unique
    UNIQUE (id, member_id, project_id),
  CONSTRAINT invitations_expires_after_created
    CHECK (expires_at > created_at)
);

CREATE INDEX idx_invitations_project_member
  ON public.invitations (project_id, member_id);

-- -----------------------------------------------------------------------------
-- 4. member_sessions：伺服端成員工作階段（對應 HttpOnly Cookie 的 SHA-256 雜湊）
--    複合外鍵強制 (invitation_id, member_id, project_id) 與邀請完全一致。
-- -----------------------------------------------------------------------------
CREATE TABLE public.member_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_token_hash text NOT NULL UNIQUE CHECK (session_token_hash ~ '^[0-9a-f]{64}$'),
  invitation_id uuid NOT NULL,
  member_id uuid NOT NULL,
  project_id uuid NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz NULL,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT member_sessions_invitation_fk
    FOREIGN KEY (invitation_id, member_id, project_id)
    REFERENCES public.invitations(id, member_id, project_id)
    ON DELETE CASCADE,
  CONSTRAINT member_sessions_expires_after_created
    CHECK (expires_at > created_at)
);

CREATE INDEX idx_member_sessions_invitation_id
  ON public.member_sessions (invitation_id);

CREATE INDEX idx_member_sessions_project_member
  ON public.member_sessions (project_id, member_id);

-- -----------------------------------------------------------------------------
-- 5. tasks：測試任務（欄位級版本號支援不同欄位並行保存與同欄位衝突偵測）
-- -----------------------------------------------------------------------------
CREATE TABLE public.tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  title text NOT NULL CHECK (char_length(trim(title)) BETWEEN 1 AND 200),
  title_version integer NOT NULL DEFAULT 1 CHECK (title_version >= 1),
  due_date date NULL,
  due_date_version integer NOT NULL DEFAULT 1 CHECK (due_date_version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT tasks_id_project_unique UNIQUE (id, project_id)
);

CREATE INDEX idx_tasks_project_id ON public.tasks (project_id);

-- -----------------------------------------------------------------------------
-- 6. subtasks：測試子任務
--    - 複合外鍵 (task_id, project_id) 嚴格驗證子任務隸屬同專案父任務。
--    - (task_id, client_request_id) 部分唯一索引確保重試不重複建立（P09）。
-- -----------------------------------------------------------------------------
CREATE TABLE public.subtasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id uuid NOT NULL,
  project_id uuid NOT NULL,
  title text NOT NULL CHECK (char_length(trim(title)) BETWEEN 1 AND 200),
  title_version integer NOT NULL DEFAULT 1 CHECK (title_version >= 1),
  completed boolean NOT NULL DEFAULT false,
  completed_version integer NOT NULL DEFAULT 1 CHECK (completed_version >= 1),
  client_request_id uuid NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT subtasks_task_project_fk
    FOREIGN KEY (task_id, project_id)
    REFERENCES public.tasks(id, project_id)
    ON DELETE CASCADE
);

CREATE UNIQUE INDEX subtasks_idempotency_unique
  ON public.subtasks (task_id, client_request_id)
  WHERE client_request_id IS NOT NULL;

CREATE INDEX idx_subtasks_project_task
  ON public.subtasks (project_id, task_id, created_at);

-- -----------------------------------------------------------------------------
-- 7. plan_drafts：PM 簡化規劃草稿
--    - 與正式 tasks 分離，未經 PM 確認發布前不影響正式資料。
--    - 具備雙重版本號：draft_version（草稿自身版本）與 base_due_date_version（任務基線）。
--    - plan_drafts_owner_fk 強制僅能由該專案的 owner_user_id 寫入／發布草稿。
-- -----------------------------------------------------------------------------
CREATE TABLE public.plan_drafts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL,
  task_id uuid NOT NULL,
  draft_due_date date NULL,
  draft_note text NOT NULL DEFAULT '' CHECK (char_length(draft_note) <= 500),
  draft_version integer NOT NULL DEFAULT 1 CHECK (draft_version >= 1),
  base_due_date_version integer NOT NULL CHECK (base_due_date_version >= 1),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published')),
  updated_by_user_id uuid NOT NULL,
  published_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT plan_drafts_task_project_fk
    FOREIGN KEY (task_id, project_id)
    REFERENCES public.tasks(id, project_id)
    ON DELETE CASCADE,
  CONSTRAINT plan_drafts_owner_fk
    FOREIGN KEY (project_id, updated_by_user_id)
    REFERENCES public.projects(id, owner_user_id)
    ON DELETE CASCADE,
  CONSTRAINT plan_drafts_published_timestamp_check CHECK (
    (status = 'draft' AND published_at IS NULL)
    OR (status = 'published' AND published_at IS NOT NULL)
  )
);

CREATE UNIQUE INDEX idx_plan_drafts_one_active_per_task
  ON public.plan_drafts (task_id)
  WHERE status = 'draft';

CREATE INDEX idx_plan_drafts_project_task
  ON public.plan_drafts (project_id, task_id);

-- =============================================================================
-- 觸發函式：自動維護 updated_at 與強制 session 到期不超過邀請期限
-- =============================================================================

CREATE OR REPLACE FUNCTION public.poc_set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_projects_updated_at
  BEFORE UPDATE ON public.projects
  FOR EACH ROW EXECUTE FUNCTION public.poc_set_updated_at();

CREATE TRIGGER trg_tasks_updated_at
  BEFORE UPDATE ON public.tasks
  FOR EACH ROW EXECUTE FUNCTION public.poc_set_updated_at();

CREATE TRIGGER trg_subtasks_updated_at
  BEFORE UPDATE ON public.subtasks
  FOR EACH ROW EXECUTE FUNCTION public.poc_set_updated_at();

CREATE TRIGGER trg_plan_drafts_updated_at
  BEFORE UPDATE ON public.plan_drafts
  FOR EACH ROW EXECUTE FUNCTION public.poc_set_updated_at();

CREATE OR REPLACE FUNCTION public.poc_enforce_session_expiry()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_inv_expires_at timestamptz;
  v_inv_revoked_at timestamptz;
BEGIN
  SELECT expires_at, revoked_at
  INTO v_inv_expires_at, v_inv_revoked_at
  FROM public.invitations
  WHERE id = NEW.invitation_id
    AND member_id = NEW.member_id
    AND project_id = NEW.project_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Matching invitation not found' USING ERRCODE = '23503';
  END IF;

  IF NEW.expires_at > v_inv_expires_at THEN
    RAISE EXCEPTION 'Session expires_at cannot exceed invitation expires_at'
      USING ERRCODE = '22023';
  END IF;

  IF TG_OP = 'INSERT' AND (v_inv_revoked_at IS NOT NULL OR v_inv_expires_at <= now()) THEN
    RAISE EXCEPTION 'Cannot create session for revoked or expired invitation'
      USING ERRCODE = '22023';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_member_sessions_enforce_expiry
  BEFORE INSERT OR UPDATE OF expires_at, invitation_id, member_id, project_id
  ON public.member_sessions
  FOR EACH ROW EXECUTE FUNCTION public.poc_enforce_session_expiry();

-- =============================================================================
-- 原子操作函式（RPC）：全面採 SECURITY INVOKER，僅授權 service_role 呼叫
-- =============================================================================

-- 1. 原子建立專案與對應的 PM 成員列（owner_user_id 由外鍵驗證存在於 auth.users）
CREATE OR REPLACE FUNCTION public.poc_create_project_with_owner(
  p_name text,
  p_owner_user_id uuid,
  p_owner_display_name text DEFAULT 'PM'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_project public.projects%ROWTYPE;
  v_pm_member public.members%ROWTYPE;
BEGIN
  IF p_name IS NULL OR char_length(trim(p_name)) NOT BETWEEN 1 AND 120 THEN
    RAISE EXCEPTION 'Project name must be 1..120 characters' USING ERRCODE = '22023';
  END IF;

  IF p_owner_user_id IS NULL THEN
    RAISE EXCEPTION 'owner_user_id is required' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.projects (name, owner_user_id)
  VALUES (trim(p_name), p_owner_user_id)
  RETURNING * INTO v_project;

  INSERT INTO public.members (project_id, display_name, role, user_id)
  VALUES (
    v_project.id,
    COALESCE(NULLIF(trim(p_owner_display_name), ''), 'PM'),
    'pm',
    p_owner_user_id
  )
  RETURNING * INTO v_pm_member;

  RETURN jsonb_build_object(
    'status', 'created',
    'project', to_jsonb(v_project),
    'pm_member', to_jsonb(v_pm_member)
  );
END;
$$;

-- 2. 成員邀請 Fragment #token 驗證並換發伺服端 session（P05）
CREATE OR REPLACE FUNCTION public.poc_exchange_invitation(
  p_token_hash text,
  p_session_token_hash text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_inv public.invitations%ROWTYPE;
  v_member public.members%ROWTYPE;
  v_session public.member_sessions%ROWTYPE;
BEGIN
  IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN jsonb_build_object('status', 'invalid_or_expired');
  END IF;

  IF p_session_token_hash IS NULL OR p_session_token_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Invalid session_token_hash format' USING ERRCODE = '22023';
  END IF;

  SELECT i.* INTO v_inv
  FROM public.invitations i
  WHERE i.token_hash = p_token_hash
    AND i.revoked_at IS NULL
    AND i.expires_at > now();

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'invalid_or_expired');
  END IF;

  SELECT m.* INTO v_member
  FROM public.members m
  WHERE m.id = v_inv.member_id
    AND m.project_id = v_inv.project_id
    AND m.role = 'member';

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'invalid_or_expired');
  END IF;

  INSERT INTO public.member_sessions (
    session_token_hash,
    invitation_id,
    member_id,
    project_id,
    expires_at
  )
  VALUES (
    p_session_token_hash,
    v_inv.id,
    v_inv.member_id,
    v_inv.project_id,
    v_inv.expires_at
  )
  RETURNING * INTO v_session;

  RETURN jsonb_build_object(
    'status', 'ok',
    'session_id', v_session.id,
    'invitation_id', v_inv.id,
    'project_id', v_inv.project_id,
    'member_id', v_member.id,
    'display_name', v_member.display_name,
    'role', v_member.role,
    'expires_at', v_session.expires_at
  );
END;
$$;

-- 3. 每次成員 API 讀寫／輪詢皆呼叫：同步驗證 session 與對應 invitation 均有效（P11）
CREATE OR REPLACE FUNCTION public.poc_validate_member_session(
  p_session_token_hash text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_rec record;
BEGIN
  IF p_session_token_hash IS NULL OR p_session_token_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN jsonb_build_object('status', 'unauthorized');
  END IF;

  SELECT
    s.id AS session_id,
    s.invitation_id,
    s.project_id,
    s.member_id,
    s.last_seen_at,
    LEAST(s.expires_at, i.expires_at) AS effective_expires_at,
    m.display_name,
    m.role
  INTO v_rec
  FROM public.member_sessions s
  INNER JOIN public.invitations i
    ON i.id = s.invitation_id
   AND i.member_id = s.member_id
   AND i.project_id = s.project_id
  INNER JOIN public.members m
    ON m.id = s.member_id
   AND m.project_id = s.project_id
  WHERE s.session_token_hash = p_session_token_hash
    AND s.revoked_at IS NULL
    AND s.expires_at > now()
    AND i.revoked_at IS NULL
    AND i.expires_at > now()
    AND m.role = 'member';

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'unauthorized');
  END IF;

  IF v_rec.last_seen_at < now() - interval '30 seconds' THEN
    UPDATE public.member_sessions
    SET last_seen_at = now()
    WHERE id = v_rec.session_id;
  END IF;

  RETURN jsonb_build_object(
    'status', 'ok',
    'session_id', v_rec.session_id,
    'invitation_id', v_rec.invitation_id,
    'project_id', v_rec.project_id,
    'member_id', v_rec.member_id,
    'display_name', v_rec.display_name,
    'role', v_rec.role,
    'expires_at', v_rec.effective_expires_at
  );
END;
$$;

-- 4. 撤銷邀請並同步撤銷其下所有既有工作階段（P11；顯式驗證專案 owner）
CREATE OR REPLACE FUNCTION public.poc_revoke_invitation(
  p_project_id uuid,
  p_invitation_id uuid,
  p_pm_user_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now timestamptz := now();
  v_is_owner boolean;
  v_inv public.invitations%ROWTYPE;
  v_revoked_sessions integer := 0;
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

  UPDATE public.invitations
  SET revoked_at = COALESCE(revoked_at, v_now)
  WHERE id = p_invitation_id
    AND project_id = p_project_id
  RETURNING * INTO v_inv;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'not_found');
  END IF;

  UPDATE public.member_sessions
  SET revoked_at = COALESCE(revoked_at, v_now)
  WHERE invitation_id = p_invitation_id
    AND project_id = p_project_id
    AND revoked_at IS NULL;

  GET DIAGNOSTICS v_revoked_sessions = ROW_COUNT;

  RETURN jsonb_build_object(
    'status', 'revoked',
    'invitation_id', v_inv.id,
    'revoked_at', v_inv.revoked_at,
    'revoked_sessions', v_revoked_sessions
  );
END;
$$;

-- 5. 任務欄位級原子條件更新（P07 不同欄位並行不覆蓋；P08 同欄位衝突回傳最新值）
CREATE OR REPLACE FUNCTION public.poc_patch_task_field(
  p_project_id uuid,
  p_task_id uuid,
  p_field text,
  p_expected_version integer,
  p_new_title text DEFAULT NULL,
  p_new_due_date date DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_task public.tasks%ROWTYPE;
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

-- 6. 子任務勾選狀態原子條件更新（P06、P07）
CREATE OR REPLACE FUNCTION public.poc_patch_subtask_completed(
  p_project_id uuid,
  p_subtask_id uuid,
  p_expected_version integer,
  p_completed boolean
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_subtask public.subtasks%ROWTYPE;
BEGIN
  IF p_expected_version IS NULL OR p_expected_version < 1 THEN
    RAISE EXCEPTION 'expected_version must be >= 1' USING ERRCODE = '22023';
  END IF;

  IF p_completed IS NULL THEN
    RAISE EXCEPTION 'completed must not be null' USING ERRCODE = '22023';
  END IF;

  UPDATE public.subtasks
  SET completed = p_completed,
      completed_version = completed_version + 1
  WHERE id = p_subtask_id
    AND project_id = p_project_id
    AND completed_version = p_expected_version
  RETURNING * INTO v_subtask;

  IF FOUND THEN
    RETURN jsonb_build_object(
      'status', 'updated',
      'subtask', to_jsonb(v_subtask)
    );
  END IF;

  SELECT * INTO v_subtask
  FROM public.subtasks
  WHERE id = p_subtask_id
    AND project_id = p_project_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'not_found');
  END IF;

  RETURN jsonb_build_object(
    'status', 'conflict',
    'field', 'completed',
    'expected_version', p_expected_version,
    'current_subtask', to_jsonb(v_subtask)
  );
END;
$$;

-- 7. 冪等新增子任務（P09：網路中斷或回應遺失重試時不重複建立）
CREATE OR REPLACE FUNCTION public.poc_create_subtask_idempotent(
  p_project_id uuid,
  p_task_id uuid,
  p_title text,
  p_client_request_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_subtask public.subtasks%ROWTYPE;
  v_task_exists boolean;
BEGIN
  IF p_title IS NULL OR char_length(trim(p_title)) NOT BETWEEN 1 AND 200 THEN
    RAISE EXCEPTION 'Subtask title must be 1..200 characters' USING ERRCODE = '22023';
  END IF;

  IF p_client_request_id IS NULL THEN
    RAISE EXCEPTION 'client_request_id is required' USING ERRCODE = '22023';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.tasks
    WHERE id = p_task_id AND project_id = p_project_id
  ) INTO v_task_exists;

  IF NOT v_task_exists THEN
    RETURN jsonb_build_object('status', 'not_found');
  END IF;

  INSERT INTO public.subtasks (task_id, project_id, title, client_request_id)
  VALUES (p_task_id, p_project_id, trim(p_title), p_client_request_id)
  ON CONFLICT (task_id, client_request_id) WHERE client_request_id IS NOT NULL
  DO NOTHING
  RETURNING * INTO v_subtask;

  IF FOUND THEN
    RETURN jsonb_build_object(
      'status', 'created',
      'idempotent_replay', false,
      'subtask', to_jsonb(v_subtask)
    );
  END IF;

  SELECT * INTO v_subtask
  FROM public.subtasks
  WHERE task_id = p_task_id
    AND project_id = p_project_id
    AND client_request_id = p_client_request_id;

  RETURN jsonb_build_object(
    'status', 'created',
    'idempotent_replay', true,
    'subtask', to_jsonb(v_subtask)
  );
END;
$$;

-- 8. PM 儲存／更新規劃草稿（顯式驗證專案 owner + 草稿版本 draft_version 比對）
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

  SELECT * INTO v_task
  FROM public.tasks
  WHERE id = p_task_id
    AND project_id = p_project_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'task_not_found');
  END IF;

  IF p_draft_id IS NULL THEN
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

-- 9. PM 規劃草稿原子確認發布（規則 3 & P12）
--    - 顯式驗證專案 owner_user_id
--    - 雙重版本比對：draft_version（防發布舊版草稿）+ due_date_version（防覆蓋最新期限）
--    - 僅更新 tasks.due_date，絕不覆蓋成員對 title 或 subtasks 的日常更新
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
  v_draft public.plan_drafts%ROWTYPE;
  v_task public.tasks%ROWTYPE;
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

  SELECT * INTO v_draft
  FROM public.plan_drafts
  WHERE id = p_draft_id
    AND project_id = p_project_id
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

  SELECT * INTO v_task
  FROM public.tasks
  WHERE id = v_draft.task_id
    AND project_id = p_project_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'task_not_found');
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

-- =============================================================================
-- 安全與最小權限鎖定：
-- 1. RLS 全面啟用且不設任何 anon / authenticated 放行策略
-- 2. 撤銷 PUBLIC / anon / authenticated / service_role 原有全部權限
-- 3. service_role 僅授予最小必要資料表 DML（SELECT, INSERT, UPDATE），
--    不授予 DELETE、TRUNCATE、REFERENCES、TRIGGER
-- =============================================================================
ALTER TABLE public.projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.member_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.subtasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.plan_drafts ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE
  public.projects,
  public.members,
  public.invitations,
  public.member_sessions,
  public.tasks,
  public.subtasks,
  public.plan_drafts
FROM PUBLIC, anon, authenticated, service_role;

GRANT SELECT, INSERT, UPDATE ON TABLE
  public.projects,
  public.members,
  public.invitations,
  public.member_sessions,
  public.tasks,
  public.subtasks,
  public.plan_drafts
TO service_role;

REVOKE ALL ON FUNCTION public.poc_set_updated_at() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.poc_enforce_session_expiry() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.poc_create_project_with_owner(text, uuid, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.poc_exchange_invitation(text, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.poc_validate_member_session(text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.poc_revoke_invitation(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.poc_patch_task_field(uuid, uuid, text, integer, text, date) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.poc_patch_subtask_completed(uuid, uuid, integer, boolean) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.poc_create_subtask_idempotent(uuid, uuid, text, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.poc_save_plan_draft(uuid, uuid, uuid, date, text, integer, uuid, integer) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.poc_publish_plan_draft(uuid, uuid, uuid, integer, integer) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.poc_set_updated_at() TO service_role;
GRANT EXECUTE ON FUNCTION public.poc_enforce_session_expiry() TO service_role;
GRANT EXECUTE ON FUNCTION public.poc_create_project_with_owner(text, uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.poc_exchange_invitation(text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.poc_validate_member_session(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.poc_revoke_invitation(uuid, uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.poc_patch_task_field(uuid, uuid, text, integer, text, date) TO service_role;
GRANT EXECUTE ON FUNCTION public.poc_patch_subtask_completed(uuid, uuid, integer, boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.poc_create_subtask_idempotent(uuid, uuid, text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.poc_save_plan_draft(uuid, uuid, uuid, date, text, integer, uuid, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.poc_publish_plan_draft(uuid, uuid, uuid, integer, integer) TO service_role;

COMMIT;
