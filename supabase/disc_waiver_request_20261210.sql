-- ============================================================
-- 7-Eleven HR — คำขออนุโลมวินัย: ผู้จัดการขอได้ สำนักงานอนุมัติ
--                                                        ★ 10 ธ.ค. 69
--
--   ของเดิม: ตาราง discipline_waivers = "อนุโลมแล้ว" ทันทีที่มีแถว (สำนักงานกดเองเท่านั้น)
--   ของใหม่: เพิ่มคอลัมน์ status — ผู้จัดการสร้างแถวสถานะ 'pending' ได้
--            สำนักงานกดอนุมัติ → 'approved' จึงจะมีผลกับการ์ดวินัย
--            ไม่อนุมัติ → 'declined' พร้อมเหตุผล เก็บไว้เป็นประวัติ ไม่ลบทิ้ง
--
--   ★ ปลอดภัยกับของเดิม: 4 แถวที่มีอยู่ถูกตั้งเป็น 'approved' ทั้งหมด
--     พฤติกรรมของระบบจึงเหมือนเดิมทุกประการจนกว่าจะมีคนกดขอใหม่
--
--   รันบน Supabase: SQL Editor > วาง > Run (รันซ้ำได้)
-- ============================================================

-- [1] สำรองก่อน
create table if not exists public.discipline_waivers_bak_20261210 as
  select *, now() as backed_up_at from public.discipline_waivers;

-- [2] คอลัมน์ใหม่
alter table public.discipline_waivers add column if not exists status         text;
alter table public.discipline_waivers add column if not exists requested_by   text;
alter table public.discipline_waivers add column if not exists requested_at   timestamptz;
alter table public.discipline_waivers add column if not exists decided_by     text;
alter table public.discipline_waivers add column if not exists decided_at     timestamptz;
alter table public.discipline_waivers add column if not exists decline_reason text;

-- [3] ของเดิมทั้งหมด = อนุมัติแล้ว (สำนักงานเป็นคนกดเองอยู่แล้ว)
update public.discipline_waivers
   set status      = coalesce(status, 'approved'),
       decided_by  = coalesce(decided_by, waived_by, 'สำนักงาน (HR)'),
       decided_at  = coalesce(decided_at, created_at)
 where status is null;

alter table public.discipline_waivers alter column status set default 'approved';
alter table public.discipline_waivers alter column status set not null;

-- [4] กันค่าหลุด
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'discipline_waivers_status_chk') then
    alter table public.discipline_waivers
      add constraint discipline_waivers_status_chk
      check (status in ('pending', 'approved', 'declined'));
  end if;
end $$;

create index if not exists idx_disc_waivers_status on public.discipline_waivers (status);

-- [5] สิทธิ์เหมือนเดิม (ระบบตรวจสิทธิ์ที่ชั้นแอป)
alter table public.discipline_waivers enable row level security;
drop policy if exists discipline_waivers_all on public.discipline_waivers;
create policy discipline_waivers_all on public.discipline_waivers
  for all to anon, authenticated using (true) with check (true);

-- [6] ดูผล
select status, count(*) as จำนวน
  from public.discipline_waivers group by status order by status;

select emp_id, cycle_start, status, reason, requested_by, decided_by
  from public.discipline_waivers order by created_at desc limit 20;
