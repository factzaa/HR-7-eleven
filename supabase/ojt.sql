-- ============================================================
--  สอนงานพนักงานใหม่ (OJT 30 วัน)                           ★ 3 ธ.ค. 69
--
--  มาจากเอกสาร 2 ใบที่ใช้อยู่จริง
--    · แผนการสอนงาน 30 วัน ระดับพนักงาน  (สอนอะไรวันไหน)
--    · หัวข้อการสอนงาน(OJT)และฝึกปฏิบัติ  (30 ข้อ 6 หมวด ระดับ 1–3 เต็ม 90)
--
--  ⚠ เนื้อหาของทั้งสองใบเป็นลิขสิทธิ์ CP ALL / ปัญญธารา
--    ไฟล์นี้จึงสร้าง "โครงตารางเปล่า" เท่านั้น ไม่มีข้อความหัวข้อแม้แต่บรรทัดเดียว
--    ตัวเนื้อหาอยู่ในไฟล์ seed แยก (เก็บใน _local-ห้ามอัป-github\) หรือกรอกผ่าน
--    เมนู "สอนงานพนักงานใหม่ → ตั้งค่าหลักสูตร" ในแอป
--    — กติกาเดียวกับ supabase/course_manual.sql
--
--  สิ่งที่ระบบทำต่างจากกระดาษ
--    · "วันที่ 12" นับจากวันที่สอนจริง ไม่ใช่วันปฏิทิน — ระบบอ่านจากตาราง attendance
--    · แยก 4 ตัวเลขให้เห็นคนละเรื่อง: วันปฏิทิน · วันเข้ากะ · วันที่สอนจริง · วันที่เข้ากะแต่ไม่ได้สอน
--    · วันที่ร้านยุ่งจนสอนไม่ได้ บันทึกเหตุผลไว้ได้ ไม่นับเป็นค้างงาน (ojt_skip_days)
--    · ข้อที่ได้ระดับ 1 ค้างคิว "ต้องสอนซ้ำ" และเก็บประวัติทุกรอบ (ojt_mark_log)
--    · ผู้ช่วย/หัวหน้าผลัดติ๊กได้ แต่ต้องให้ ผจก.ยืนยัน (confirmed_by)
--
--  รันทีเดียวจบใน Supabase → SQL Editor · รันซ้ำได้ ไม่ลบข้อมูล
--  ยังไม่รัน เมนูอื่นในระบบทำงานปกติทุกอย่าง
-- ============================================================

-- ---------- [1] หัวข้อสมรรถนะ (30 ข้อ 6 หมวด) ----------
--  version = รุ่นของหลักสูตร เผื่อ CP ALL ออกฉบับใหม่แล้วยังอยากดูของเก่าย้อนหลังได้
create table if not exists public.ojt_skills (
  id          bigint generated always as identity primary key,
  version     text    not null default '2026',
  seq         int     not null,                 -- ลำดับข้อในฟอร์ม 1..30
  group_seq   int     not null default 1,       -- ลำดับหมวด
  group_name  text    not null default '',      -- ชื่อหมวด
  title       text    not null,                 -- ข้อความหัวข้อ
  hint        text,                             -- คำอธิบายเพิ่ม (ถ้ามี)
  need_photo  boolean not null default false,   -- ข้อที่ควรแนบรูปประกอบ
  active      boolean not null default true,
  created_at  timestamptz not null default now()
);
create unique index if not exists uq_ojt_skills on public.ojt_skills (version, seq);
create index if not exists idx_ojt_skills_ver on public.ojt_skills (version) where active;

-- ---------- [2] แผนการสอน 30 วัน ----------
create table if not exists public.ojt_plan_days (
  id          bigint generated always as identity primary key,
  version     text    not null default '2026',
  day_no      int     not null,                 -- 1..30
  is_rest     boolean not null default false,   -- วันหยุดตามตาราง (7/14/21/28)
  is_review   boolean not null default false,   -- วันประเมิน/ให้กำลังใจ (13/20)
  title       text,                             -- หัวเรื่องของวัน
  topics      text[]  not null default '{}',    -- หัวข้อย่อยของวันนั้น
  skill_seqs  int[]   not null default '{}',    -- โยงกับสมรรถนะข้อไหน (ใส่เท่าที่โยงได้)
  note        text,
  created_at  timestamptz not null default now()
);
create unique index if not exists uq_ojt_plan on public.ojt_plan_days (version, day_no);

-- ---------- [3] ใบสอนงาน 1 คน = 1 ใบ ----------
create table if not exists public.ojt_enrollments (
  id            bigint generated always as identity primary key,
  emp_id        text not null,
  emp_name      text,
  branch_id     text,
  start_date    date not null,                  -- วันเริ่มงาน (คัดลอกไว้ เผื่อมีการแก้ทีหลัง)
  version       text not null default '2026',
  period_days   int  not null default 30,
  due_date      date not null,                  -- start_date + period_days
  extend_to     date,                           -- ขยายเวลาถึงวันไหน (ถ้ามี)

  trainer_emp   text,                           -- ผู้สอนหลัก
  trainer_name  text,

  -- All Learning (หลักสูตรมาตรฐานพนักงานร้าน) — ระบบเช็คเองไม่ได้ จึงให้กดบันทึก
  al_assigned_on date,
  al_done_on     date,

  status        text not null default 'open',   -- open | certified | extended | cancelled
  -- สรุป ณ ตอนรับรอง (เก็บเป็นภาพนิ่ง เพราะตัวเลขสดเปลี่ยนได้)
  total_score   int,
  passed_skills int,
  skills_count  int,
  certified_at  timestamptz,
  certified_by  text,
  assessor_name text,                           -- Assessor ที่ประกันความสามารถวันที่ 30

  good_points    text,                          -- สิ่งที่พนักงานทำได้ดี
  improve_points text,                          -- สิ่งที่ต้องปรับปรุงพัฒนาเพิ่มเติม
  sign_trainer  text,                           -- ลายเซ็นผู้สอนบนจอ
  sign_emp      text,                           -- ลายเซ็นพนักงานใหม่
  signed_at     timestamptz,

  created_at    timestamptz not null default now(),
  created_by    text,
  unique (emp_id)                               -- คนหนึ่งมีใบสอนงานใบเดียว
);
create index if not exists idx_ojt_en_branch on public.ojt_enrollments (branch_id);
create index if not exists idx_ojt_en_status on public.ojt_enrollments (status);
create index if not exists idx_ojt_en_due    on public.ojt_enrollments (due_date);

-- ---------- [4] ผลประเมินรายข้อ (ค่าล่าสุด) ----------
create table if not exists public.ojt_marks (
  id            bigint generated always as identity primary key,
  enroll_id     bigint not null references public.ojt_enrollments(id) on delete cascade,
  skill_id      bigint not null references public.ojt_skills(id),
  level         smallint not null,              -- 1 ปรับปรุง · 2 ตามมาตรฐาน · 3 คล่องแคล่ว
  taught_on     date not null,                  -- วันที่สอน (ประทับจากเวลาจริง)
  taught_at     timestamptz not null default now(),
  taught_by     text,
  taught_by_name text,
  shift         text,                           -- ผลัดที่สอน
  note          text,
  photos        text[] not null default '{}',
  attempt       int not null default 1,         -- ประเมินเป็นครั้งที่เท่าไร
  confirmed_by  text,                           -- ผจก.ยืนยัน (ถ้าคนติ๊กไม่ใช่ ผจก.)
  confirmed_at  timestamptz,
  ack_at        timestamptz,                    -- พนักงานใหม่กดรับทราบ
  updated_at    timestamptz not null default now(),
  unique (enroll_id, skill_id)
);
create index if not exists idx_ojt_mk_en  on public.ojt_marks (enroll_id);
create index if not exists idx_ojt_mk_day on public.ojt_marks (enroll_id, taught_on);

-- ---------- [5] ประวัติการประเมินทุกครั้ง (รอบสอนซ้ำ) ----------
--  บนกระดาษ ข้อที่ได้ 1 ตายอยู่ตรงนั้น ตารางนี้เก็บไว้ว่าสอนซ้ำกี่ครั้งถึงผ่าน
create table if not exists public.ojt_mark_log (
  id            bigint generated always as identity primary key,
  enroll_id     bigint not null references public.ojt_enrollments(id) on delete cascade,
  skill_id      bigint not null,
  level         smallint not null,
  taught_on     date not null,
  taught_by     text,
  taught_by_name text,
  shift         text,
  note          text,
  attempt       int not null default 1,
  created_at    timestamptz not null default now()
);
create index if not exists idx_ojt_log_en on public.ojt_mark_log (enroll_id, skill_id);

-- ---------- [6] วันที่เข้ากะแต่ไม่ได้สอน ----------
--  ★ ของจริงหน้าร้าน: บางวันลูกค้าแน่นทั้งผลัดจนสอนไม่ได้เลย
--    ถ้าระบบนับเป็น "ค้างงาน" ผู้สอนจะเลิกเชื่อการเตือน จึงให้บันทึกเหตุผลไว้ได้
--    และเก็บสถิติว่าการสอนงานติดขัดเพราะอะไรบ่อยที่สุด
create table if not exists public.ojt_skip_days (
  id          bigint generated always as identity primary key,
  enroll_id   bigint not null references public.ojt_enrollments(id) on delete cascade,
  work_date   date not null,
  reason      text not null,                    -- ร้านยุ่ง / ของเข้าเยอะ / ผู้สอนคนละผลัด / ...
  detail      text,
  by_emp      text,
  by_name     text,
  created_at  timestamptz not null default now(),
  unique (enroll_id, work_date)
);
create index if not exists idx_ojt_skip_en on public.ojt_skip_days (enroll_id);

-- ============================================================
-- [7] กันค่าที่เป็นไปไม่ได้ — บังคับที่ฐานข้อมูล ไม่ปล่อยให้หน้าเว็บคุมอย่างเดียว
--     (หน้าเว็บเรียก API ตรงได้ และเปิดสองจอพร้อมกันก็ไม่เห็นกัน)
-- ============================================================
create or replace function public.ojt_mark_guard()
returns trigger language plpgsql as $$
begin
  if new.level not in (1,2,3) then
    raise exception 'ระดับความสามารถต้องเป็น 1 / 2 / 3 เท่านั้น (ได้รับ %)', new.level;
  end if;
  if new.taught_on > (current_date + 1) then
    raise exception 'วันที่สอนงานล่วงหน้าไม่ได้ (%)', new.taught_on;
  end if;
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists trg_ojt_mark_guard on public.ojt_marks;
create trigger trg_ojt_mark_guard before insert or update on public.ojt_marks
  for each row execute function public.ojt_mark_guard();

create or replace function public.ojt_enroll_guard()
returns trigger language plpgsql as $$
begin
  if new.status not in ('open','certified','extended','cancelled') then
    raise exception 'สถานะใบสอนงานไม่ถูกต้อง (%)', new.status;
  end if;
  if new.extend_to is not null and new.extend_to <= new.due_date then
    raise exception 'วันครบกำหนดใหม่ (%) ต้องหลังวันครบกำหนดเดิม (%)', new.extend_to, new.due_date;
  end if;
  -- รับรองแล้วต้องมีคนรับรองและเวลาเสมอ — ใบที่ไม่มีคนเซ็นใช้อ้างอิงไม่ได้
  if new.status = 'certified' then
    if coalesce(btrim(new.certified_by),'') = '' then
      raise exception 'ต้องระบุผู้รับรองการจบสอนงาน';
    end if;
    if new.certified_at is null then new.certified_at := now(); end if;
  end if;
  return new;
end $$;
drop trigger if exists trg_ojt_enroll_guard on public.ojt_enrollments;
create trigger trg_ojt_enroll_guard before insert or update on public.ojt_enrollments
  for each row execute function public.ojt_enroll_guard();

-- ============================================================
-- [8] สิทธิ์ — แพตเทิร์นเดียวกับตารางอื่นในระบบ
--     การกั้นสิทธิ์จริง (ผจก.เห็นเฉพาะสาขาตัวเอง · ผู้ช่วยรับรองไม่ได้)
--     บังคับที่ชั้น API ใน shared/hr-api.js
-- ============================================================
alter table public.ojt_skills      enable row level security;
alter table public.ojt_plan_days   enable row level security;
alter table public.ojt_enrollments enable row level security;
alter table public.ojt_marks       enable row level security;
alter table public.ojt_mark_log    enable row level security;
alter table public.ojt_skip_days   enable row level security;

drop policy if exists ojt_skills_all      on public.ojt_skills;
drop policy if exists ojt_plan_all        on public.ojt_plan_days;
drop policy if exists ojt_enrollments_all on public.ojt_enrollments;
drop policy if exists ojt_marks_all       on public.ojt_marks;
drop policy if exists ojt_mark_log_all    on public.ojt_mark_log;
drop policy if exists ojt_skip_all        on public.ojt_skip_days;

create policy ojt_skills_all      on public.ojt_skills      for all to anon, authenticated using (true) with check (true);
create policy ojt_plan_all        on public.ojt_plan_days   for all to anon, authenticated using (true) with check (true);
create policy ojt_enrollments_all on public.ojt_enrollments for all to anon, authenticated using (true) with check (true);
create policy ojt_marks_all       on public.ojt_marks       for all to anon, authenticated using (true) with check (true);
create policy ojt_mark_log_all    on public.ojt_mark_log    for all to anon, authenticated using (true) with check (true);
create policy ojt_skip_all        on public.ojt_skip_days   for all to anon, authenticated using (true) with check (true);

-- ============================================================
-- [9] ค่าตั้งต้น — แก้ได้ภายหลังโดยไม่ต้องแก้โค้ด
-- ============================================================
insert into public.app_settings (key, value) values ('ojt_version', '2026')  on conflict (key) do nothing;
insert into public.app_settings (key, value) values ('ojt_days', '30')       on conflict (key) do nothing;
-- เกณฑ์คะแนนรวมขั้นต่ำที่ถือว่าผ่าน (เต็ม = จำนวนข้อ × 3)
insert into public.app_settings (key, value) values ('ojt_pass_score', '60') on conflict (key) do nothing;
-- เปิดใบสอนงานให้พนักงานที่เริ่มงานไม่เกินกี่วัน (ใช้คัดรายชื่อในหน้า "ยังไม่เปิดใบ")
insert into public.app_settings (key, value) values ('ojt_new_within', '45') on conflict (key) do nothing;

-- ============================================================
-- [10] ตรวจหลังรัน
-- ============================================================
select 'ojt.sql done' as result,
       (select count(*) from public.ojt_skills)      as หัวข้อสมรรถนะ,
       (select count(*) from public.ojt_plan_days)   as แผนรายวัน,
       (select count(*) from public.ojt_enrollments) as ใบสอนงาน,
       (select value from public.app_settings where key='ojt_pass_score') as เกณฑ์คะแนน,
       (select count(*) from public.employees
         where active is not false and start_date is not null
           and start_date > current_date - 45)       as พนักงานใหม่ที่เข้าข่าย;

-- หมายเหตุ: ถ้า "หัวข้อสมรรถนะ" กับ "แผนรายวัน" ยังเป็น 0
--   ให้รันไฟล์ seed เนื้อหา (อยู่ใน _local-ห้ามอัป-github\ ไม่ขึ้น GitHub)
--   หรือกรอกเองที่เมนู สอนงานพนักงานใหม่ → ตั้งค่าหลักสูตร
