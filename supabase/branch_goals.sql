-- ============================================================
--  เป้าหมาย / ผลการดำเนินงาน รายเดือน รายสาขา
--  ★ 29 พ.ย. 69
--
--  ใช้คู่กับเมนู "เป้าหมายรายเดือน" ในแอป HR
--  - ผจก. ลงเป้าต้นเดือน  ระบบเติมช่อง "เกิดจริง" ให้เท่าที่มีข้อมูล
--  - รอบเดือน = เดือนปฏิทิน (period = 'YYYY-MM')
--
--  รันไฟล์นี้ซ้ำกี่รอบก็ได้ ไม่ทับข้อมูลที่กรอกไว้
--  ยังไม่รัน เมนูอื่นในระบบก็ทำงานปกติทุกอย่าง
-- ============================================================

-- ---------- [1] ตารางเป้าหมาย/ผล รายเดือน ----------
create table if not exists public.branch_goals (
  branch_id       text not null,
  period          text not null,              -- 'YYYY-MM' เดือนปฏิทิน

  -- ยอดขาย (ยิ่งมากยิ่งดี) · เกิดจริงระบบรวมให้จาก sales_daily
  g_sale_product  numeric, a_sale_product numeric,
  g_sale_card     numeric, a_sale_card    numeric,
  g_sale_total    numeric, a_sale_total   numeric,

  -- กำไร (ยิ่งมากยิ่งดี) · กรอกเอง
  g_profit_baht   numeric, a_profit_baht numeric,
  g_profit_pct    numeric, a_profit_pct  numeric,

  -- AUDIT (ยิ่งน้อยยิ่งดี) · กรอกเอง
  g_audit_baht    numeric, a_audit_baht numeric,
  g_audit_pct     numeric, a_audit_pct  numeric,

  -- ตัดจ่าย (ยิ่งน้อยยิ่งดี) · เกิดจริงระบบรวมให้จาก stock_writeoff_items
  g_wo_baht       numeric, a_wo_baht numeric,
  g_wo_pct        numeric, a_wo_pct  numeric,

  -- QSSI (ยิ่งมากยิ่งดี) · กรอกเอง
  g_qssi_total    numeric, a_qssi_total numeric,
  g_qssi_s        numeric, a_qssi_s   numeric,
  g_qssi_a        numeric, a_qssi_a   numeric,
  g_qssi_v        numeric, a_qssi_v   numeric,
  g_qssi_e        numeric, a_qssi_e   numeric,
  g_qssi_q        numeric, a_qssi_q   numeric,
  g_qssi_c        numeric, a_qssi_c   numeric,
  g_qssi_qms      numeric, a_qssi_qms numeric,

  -- สินค้าขาด (ยิ่งน้อยยิ่งดี) · กรอกเอง
  g_out_top       numeric, a_out_top numeric,
  g_out_gen       numeric, a_out_gen numeric,

  -- 7ส / SAFETY (ยิ่งมากยิ่งดี) · กรอกเอง
  g_7s            numeric, a_7s     numeric,
  g_safety        numeric, a_safety numeric,

  note            text not null default '',
  -- ช่องที่คนแก้ทับแล้ว ระบบจะไม่เขียนค่าที่คำนวณได้ทับอีก (กติกาเดียวกับการแก้ยอดขายรายผลัด)
  overridden      jsonb not null default '{}'::jsonb,

  goal_filled_at  timestamptz,                -- ลงเป้าครั้งแรกเมื่อไร (ใช้ตัดสินว่ายังต้องเด้งป็อปอัพไหม)
  goal_filled_by  text not null default '',
  updated_at      timestamptz default now(),
  updated_by      text not null default '',
  primary key (branch_id, period)
);
create index if not exists branch_goals_period_idx on public.branch_goals(period);

-- ---------- [2] ค่าตั้งต้น (ชุดเดียวใช้ทุกสาขา) ----------
--  เก็บเป็น jsonb เพื่อไม่ต้องแก้โครงตารางเวลามีช่องใหม่
--  ค่าจริงตั้งในแอป (เมนูเป้าหมายรายเดือน → ปุ่ม "ค่าตั้งต้น") ไม่เก็บตัวเลขไว้ในไฟล์นี้
create table if not exists public.branch_goal_defaults (
  id          int primary key default 1,
  data        jsonb not null default '{}'::jsonb,
  updated_at  timestamptz default now(),
  updated_by  text not null default '',
  constraint branch_goal_defaults_one check (id = 1)
);
insert into public.branch_goal_defaults (id, data) values (1, '{}'::jsonb)
on conflict (id) do nothing;

-- ---------- [3] สิทธิ์ ----------
alter table public.branch_goals         enable row level security;
alter table public.branch_goal_defaults enable row level security;
drop policy if exists branch_goals_all         on public.branch_goals;
drop policy if exists branch_goal_defaults_all on public.branch_goal_defaults;
create policy branch_goals_all         on public.branch_goals         for all to anon, authenticated using (true) with check (true);
create policy branch_goal_defaults_all on public.branch_goal_defaults for all to anon, authenticated using (true) with check (true);
-- หมายเหตุ: การกั้นสิทธิ์จริง (ผจก. แก้ได้เฉพาะสาขาตัวเอง · ค่าตั้งต้นเป็นของสำนักงาน)
--           บังคับที่ชั้น API ใน shared/hr-api.js เหมือนเมนูอื่นในระบบ

-- ---------- [4] ตรวจผล ----------
select 'branch_goals' as ตาราง, count(*) as แถว from public.branch_goals
union all
select 'branch_goal_defaults', count(*) from public.branch_goal_defaults;
