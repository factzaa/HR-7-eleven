-- ============================================================
--  OJT — หลักสูตรสอนงานแยกตามตำแหน่ง
--  11 ธ.ค. 2569
--
--  ปัญหาที่แก้
--    ตอนนี้มีหลักสูตรชุดเดียว (30 ข้อของพนักงานร้าน) ใช้กับทุกคน
--    คนที่เข้ามาเป็น "ผู้ช่วยผู้จัดการ" หรือเลื่อนขึ้นไปเป็นผู้ช่วย
--    จึงไม่มีอะไรให้สอนและวัดผลตามหน้าที่จริงของเขา
--
--  ไฟล์นี้ทำอะไร
--    [1] ตาราง ojt_courses — ทะเบียนหลักสูตร (ชุดไหน ชื่ออะไร กี่วัน เกณฑ์ผ่านเท่าไร ใช้กับตำแหน่งไหน)
--    [2] คลาย unique (emp_id) เป็น unique (emp_id, version)
--        → คนหนึ่งมีใบสอนงานได้หลายใบ ใบละหลักสูตร
--        → เลื่อนขั้นเป็นผู้ช่วย = เปิดใบชุดผู้ช่วยเพิ่ม ใบพนักงานเก่ายังอยู่เป็นประวัติ
--    [3] ใส่ทะเบียนตั้งต้น 2 ชุด: พนักงานร้าน (ของเดิม) + ผู้ช่วยผู้จัดการ (ชุดใหม่ ยังไม่มีหัวข้อ)
--    [4] SELECT ตรวจผล (อ่านอย่างเดียว)
--
--  ข้อมูลเดิมไม่ถูกแก้แม้แถวเดียว
--    ใบสอนงาน 5 ใบที่เปิดไว้ทั้งหมดเป็น version '2026' อยู่แล้ว
--    unique ใหม่ (emp_id, version) จึงผ่านทันทีโดยไม่ต้องย้ายข้อมูล
--  รันซ้ำได้ · ยังไม่รันก็ไม่พัง (หน้าเว็บจะยังเห็นหลักสูตรชุดเดียวเหมือนเดิม)
-- ============================================================

-- ---------- [1] ทะเบียนหลักสูตร ----------
create table if not exists public.ojt_courses (
  version       text primary key,              -- รหัสชุด เช่น '2026' · '2026-asst'
  name          text not null,                 -- ชื่อที่คนอ่าน เช่น 'พนักงานร้าน'
  period_days   int  not null default 30,      -- ระยะเวลาสอนงานของชุดนี้
  pass_score    int  not null default 0,       -- คะแนนรวมขั้นต่ำที่ถือว่าผ่าน (0 = ไม่กำหนด)
  for_positions text[] not null default '{}',  -- ตำแหน่งที่ใช้ชุดนี้ (ตรงกับ employees.position)
  requires_version text,                       -- ★ ต้องเรียน "ชุดไหน" จบและรับรองแล้วก่อน ถึงเปิดชุดนี้ได้
  is_default    boolean not null default false,-- ชุดที่ใช้เมื่อหาตำแหน่งไม่เจอ
  sort          int  not null default 10,
  active        boolean not null default true,
  note          text,
  created_at    timestamptz not null default now()
);
comment on table public.ojt_courses is
  'ทะเบียนหลักสูตรสอนงาน — version ตรงกับ ojt_skills.version / ojt_plan_days.version / ojt_enrollments.version';

alter table public.ojt_courses enable row level security;
drop policy if exists ojt_courses_all on public.ojt_courses;
create policy ojt_courses_all on public.ojt_courses
  for all to anon, authenticated using (true) with check (true);

-- ---------- [2] คนหนึ่งมีใบสอนงานได้หลายใบ ใบละหลักสูตร ----------
--  ของเดิมชื่อ ojt_enrollments_emp_id_key (มาจาก unique (emp_id) ตอน create table)
--  เผื่อไว้ทั้งสองชื่อ เพราะบางฐานอาจตั้งชื่อต่างกัน
alter table public.ojt_enrollments drop constraint if exists ojt_enrollments_emp_id_key;
drop index  if exists public.ojt_enrollments_emp_id_key;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.ojt_enrollments'::regclass and conname = 'uq_ojt_en_emp_version'
  ) then
    alter table public.ojt_enrollments
      add constraint uq_ojt_en_emp_version unique (emp_id, version);
  end if;
end $$;

create index if not exists idx_ojt_en_emp on public.ojt_enrollments (emp_id);

-- ---------- [3] ทะเบียนตั้งต้น ----------
--  ชุดพนักงานร้าน = ของเดิมทั้งหมด (version '2026') · ดึงค่า วัน/เกณฑ์ผ่าน จาก app_settings ที่ตั้งไว้แล้ว
insert into public.ojt_courses (version, name, period_days, pass_score, for_positions, requires_version, is_default, sort, note)
values (
  coalesce((select value from public.app_settings where key = 'ojt_version'), '2026'),
  'พนักงานร้าน',
  coalesce((select value::int from public.app_settings where key = 'ojt_days'), 30),
  coalesce((select value::int from public.app_settings where key = 'ojt_pass_score'), 0),
  array['พนักงานร้าน','พนักงานทัวไป','พนักงานทั่วไป','พนักงาน Part-time','พนักงานส่งเดลิเวอรี','แม่บ้าน'],
  null,                                        -- ชุดพื้นฐาน ไม่มีเงื่อนไขก่อนหน้า
  true, 10,
  'ชุดเดิมที่ใช้อยู่ — หัวข้อ 30 ข้อ และแผน 30 วัน อยู่ครบแล้ว ไม่ต้องทำอะไรเพิ่ม'
)
on conflict (version) do nothing;

--  ชุดผู้ช่วยผู้จัดการ = ชุดใหม่ ยังไม่มีหัวข้อ (ไปใส่ที่หน้า "ตั้งค่าหลักสูตร" ในแอป)
--  ★ ต้องผ่านชุดพนักงานร้านและรับรองจบแล้วเท่านั้น ถึงเปิดใบชุดนี้ได้
--    เหตุผล: ผู้ช่วยคือคนที่ต้องคุมงานหน้าร้านให้คนอื่น ถ้าตัวเองยังไม่ผ่านพื้นฐานก็คุมไม่ได้จริง
insert into public.ojt_courses (version, name, period_days, pass_score, for_positions, requires_version, is_default, sort, note)
values (
  '2026-asst', 'ผู้ช่วยผู้จัดการ', 60, 0,
  array['ผู้ช่วยผู้จัดการ','ผู้ช่วยฝึกหัด','หัวหน้าผลัด'],
  coalesce((select value from public.app_settings where key = 'ojt_version'), '2026'),
  false, 20,
  'ชุดใหม่ — ยังไม่มีหัวข้อสมรรถนะ ให้ไปเพิ่มที่หน้าตั้งค่าหลักสูตรในแอป · ต้องผ่านชุดพนักงานร้านก่อน'
)
on conflict (version) do nothing;

-- ---------- [4] ตรวจผล (อ่านอย่างเดียว) ----------
-- 4.1 ทะเบียนหลักสูตร + จำนวนหัวข้อ/แผน/ใบที่เปิดไว้ของแต่ละชุด
select c.version, c.name, c.period_days as จำนวนวัน, c.pass_score as เกณฑ์ผ่าน,
       c.for_positions as ใช้กับตำแหน่ง, c.is_default as ชุดตั้งต้น,
       c.requires_version as ต้องผ่านชุดนี้ก่อน,
       (select count(*) from public.ojt_skills    s where s.version = c.version and s.active) as หัวข้อ,
       (select count(*) from public.ojt_plan_days d where d.version = c.version)              as แผนรายวัน,
       (select count(*) from public.ojt_enrollments e where e.version = c.version)            as ใบสอนงาน
from public.ojt_courses c
order by c.sort, c.version;

-- 4.2 ยืนยันว่าคนหนึ่งเปิดได้หลายใบแล้ว (ต้องเห็น uq_ojt_en_emp_version และไม่เห็นตัวที่ unique แค่ emp_id)
select conname as ชื่อกฎ, pg_get_constraintdef(oid) as นิยาม
from pg_constraint
where conrelid = 'public.ojt_enrollments'::regclass and contype = 'u';

-- 4.3 ตำแหน่งที่มีอยู่จริงในทะเบียนพนักงาน เทียบกับที่ผูกไว้ในหลักสูตร
--     ตำแหน่งที่ขึ้นว่า "ยังไม่ผูกชุดไหน" จะตกไปใช้ชุดตั้งต้น
select coalesce(nullif(e.position, ''), '(ไม่ระบุตำแหน่ง)') as ตำแหน่ง,
       count(*) as จำนวนคน,
       coalesce((select c.name from public.ojt_courses c
                 where e.position = any(c.for_positions) and c.active
                 order by c.sort limit 1), '→ ใช้ชุดตั้งต้น') as หลักสูตรที่จะได้
from public.employees e
where e.active = true
group by 1, 3
order by count(*) desc;

-- 4.4 ใครพร้อมเปิดใบ "ผู้ช่วยผู้จัดการ" ได้แล้วบ้าง (= รับรองจบชุดพนักงานร้านแล้ว)
--     ตอนนี้ยังไม่มีใครรับรองจบ ผลจึงควรว่าง — เป็นเรื่องปกติ
select e.emp_id, e.name, e.position, en.certified_at as รับรองพื้นฐานเมื่อ
from public.employees e
join public.ojt_enrollments en
  on en.emp_id = e.emp_id
 and en.version = coalesce((select value from public.app_settings where key = 'ojt_version'), '2026')
 and en.status = 'certified'
where e.active = true
order by en.certified_at desc;
