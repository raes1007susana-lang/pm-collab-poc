# 輕量化跨專業專案協作工具｜Technical POC

本專案僅用於技術驗證（Technical POC，對照 `TECHNICAL_POC.md` 12 項驗收清單 P01–P12），測試資料一律為虛構資料，不含任何真實臨床、病人或敏感商業資料。

## 技術架構
- **前端與伺服端 API**：Next.js（App Router）+ React + TypeScript
- **資料庫與 PM 認證**：Supabase PostgreSQL（Free）+ Supabase Auth（Google OAuth，階段 C 啟用）
- **部署**：Vercel（Hobby 個人非商業用途）
- **版本控管**：GitHub 個人私有 repository

## 本機啟動步驟

1. 安裝相依套件（Windows PowerShell 請使用 `npm.cmd`）：
   ```powershell
   npm.cmd install
   ```
2. 複製環境變數範例並填入實際值（`.env.local` 已列入 `.gitignore`，絕不可提交至 Git）：
   ```powershell
   Copy-Item .env.example .env.local
   ```
3. 啟動本機開發伺服器：
   ```powershell
   npm.cmd run dev
   ```
4. 開啟 `http://localhost:3000`，並檢查 `http://localhost:3000/api/health`。

## 資料庫 Migration
- 初始 Schema：[`supabase/migrations/001_poc_schema.sql`](./supabase/migrations/001_poc_schema.sql)
- 內部試用版（派工、負責人、進度狀態與回報、統一草稿鎖定順序）：[`supabase/migrations/002_internal_trial_assignment.sql`](./supabase/migrations/002_internal_trial_assignment.sql)
- 整合原型版（獨立專案 Deadline、階段／里程碑、任務排程起訖日、甘特圖與軟封存）：[`supabase/migrations/003_prototype_planning_and_gantt.sql`](./supabase/migrations/003_prototype_planning_and_gantt.sql)
- 套用前請先確認目標為專用的 Supabase 免費測試專案，於 Supabase Dashboard 的 **SQL Editor** 依序執行。
- 所有資料表皆啟用 RLS 且撤銷 `anon`／`authenticated` 直接存取權限；`service_role` 僅授予 `SELECT / INSERT / UPDATE`。

## 管理者需手動設定事項
- **階段 B**：建立 GitHub 個人私有 repo、Supabase 免費測試專案、套用 `001_poc_schema.sql`、於 Vercel Hobby 匯入 repo 並設定環境變數。
- **階段 C**：設定 Google Cloud OAuth 憑證與 Supabase Google Provider，並移除階段 B 專用的 `POC_STAGE_B_TEST_SECRET`。

## 部署與回復方式
- 推送至 GitHub 私有 repo 主分支即自動觸發 Vercel 部署。
- 若需回復至前一版本，可於 Vercel Dashboard → **Deployments** 選取先前正常的部署並點選 **Instant Rollback**，或於 Git 執行 `git revert` 後推送。
