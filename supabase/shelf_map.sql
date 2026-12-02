-- ============================================================
-- 7-Eleven HR — ผังเชลฟ์รับผิดชอบ (Shelf Map)
-- วาดผังร้านของแต่ละสาขาเอง แล้วแตะบนผังเพื่อมอบหมายเชลฟ์รายเดือน
-- โมเดล: เก็บ "ตำแหน่งบนผัง" ไว้กับเชลฟ์เดิม (ไม่สร้างตารางเชลฟ์ซ้ำ)
--        + ตารางใหม่เก็บขนาดผังและจุดอ้างอิงที่ไม่ใช่เชลฟ์ (เคาน์เตอร์/ประตู/ตู้แช่ …)
-- ต้องรัน supabase/shelf_care.sql มาก่อน (ตาราง shelves)
-- รันบน Supabase: SQL Editor > วาง > Run (รันซ้ำได้ ไม่กระทบข้อมูลเดิม)
-- ============================================================

-- ---------- 1) ตำแหน่งของเชลฟ์บนผัง ----------
-- map_x / map_y = มุมซ้ายบน นับเป็น "ช่อง" เริ่มจาก 0 · ว่าง = ยังไม่ได้วางบนผัง
-- map_w / map_h = ขนาดเป็นจำนวนช่อง
alter table public.shelves
  add column if not exists map_x smallint,
  add column if not exists map_y smallint,
  add column if not exists map_w smallint not null default 4,
  add column if not exists map_h smallint not null default 1;

create index if not exists idx_shelves_map
  on public.shelves (branch_id) where map_x is not null;

-- ---------- 2) ผังร้านต่อสาขา ----------
-- fixtures = จุดอ้างอิงที่ไม่ใช่เชลฟ์ [{"id":1,"label":"เคาน์เตอร์","x":0,"y":0,"w":4,"h":2}]
--   เก็บแยกจาก shelves โดยตั้งใจ เพราะไม่ควรโผล่ในรายการมอบหมาย
--   ไม่ควรมีเช็กลิสต์ และไม่ควรปนในรายงานการตรวจ
create table if not exists public.branch_maps (
  branch_id  text primary key references public.branches(branch_id) on delete cascade,
  grid_cols  smallint not null default 24,
  grid_rows  smallint not null default 16,
  fixtures   jsonb    not null default '[]'::jsonb,
  updated_at timestamptz not null default now(),
  updated_by text
);

-- ---------- RLS (เปิดกว้าง ตาม trust-client model เดิมของระบบ) ----------
-- การตรวจสิทธิ์ "ผจก. แก้ได้เฉพาะสาขาตัวเอง" อยู่ในชั้น API (hr_shelf_map_save)
alter table public.branch_maps enable row level security;
do $$
begin
  if not exists (select 1 from pg_policies where tablename = 'branch_maps' and policyname = 'branch_maps_all') then
    create policy branch_maps_all on public.branch_maps for all using (true) with check (true);
  end if;
end $$;

select 'shelf_map.sql done' as result;
