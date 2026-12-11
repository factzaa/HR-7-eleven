-- ============================================================
--  OJT — เส้นเชื่อม "หัวข้อสอนงาน ↔ บทคู่มือ"
--  11 ธ.ค. 2569
--
--  ทำไมต้องมี
--    คู่มือ 93 บทพร้อมภาพขั้นตอนอยู่ในระบบแล้ว (course_lessons / course_steps)
--    หัวข้อสอนงาน 30 ข้ออยู่ในระบบแล้ว (ojt_skills)
--    แต่ไม่มีอะไรบอกว่า "ข้อที่ 4 จัดเรียงตาม FIFO" ต้องเปิดคู่มือบทไหน
--    ผู้สอนจึงต้องจำเอง แล้วสลับไปเปิดเมนูคู่มือคนละหน้า
--    ตารางนี้คือเส้นเชื่อมนั้น เพื่อให้หน้าสอนงานกางเนื้อหาขึ้นมาสอนได้เลย
--
--  เก็บอะไร
--    แค่ตัวเลข skill_id ↔ lesson_id (ผูกได้หลายบทต่อหนึ่งข้อ และบทเดียวใช้ซ้ำหลายข้อได้)
--    lesson_no / lesson_title เก็บไว้เป็นสำเนาสำหรับ "โชว์ชื่อบท" เท่านั้น
--    จะได้วาดรายการได้ทันทีโดยไม่ต้องยิงไปอ่านคู่มือทุกครั้ง
--    ★ เนื้อหาคู่มือไม่ได้ถูกคัดลอกมาเก็บที่นี่ — ยังอยู่ที่เดิมทั้งหมด
--
--  ไม่ตั้ง foreign key ไป course_lessons โดยตั้งใจ
--    เพราะคู่มือถูกนำเข้าใหม่/แทนที่เป็นรอบ ๆ ได้ (ปุ่ม "แทนที่ของเดิม" ในหน้านำเข้า)
--    ถ้าผูก FK ไว้ การนำเข้ารอบใหม่จะพังหรือลบเส้นเชื่อมทิ้งทั้งชุด
--    แทนที่จะพัง ให้หน้าเว็บขึ้นว่า "บทนี้หาไม่เจอแล้ว — ผูกใหม่" ซึ่งแก้ได้ใน 10 วินาที
--
--  ไฟล์นี้ไม่แก้ข้อมูลเดิมแม้แถวเดียว · รันซ้ำได้ · ยังไม่รันก็ไม่พัง
--  (หน้าเว็บจะแค่ยังไม่มีปุ่ม "เปิดคู่มือ" ให้กด)
-- ============================================================

-- ---------- [1] ตาราง ----------
create table if not exists public.ojt_skill_lessons (
  id           bigint generated always as identity primary key,
  skill_id     bigint not null references public.ojt_skills(id) on delete cascade,
  lesson_id    bigint not null,              -- course_lessons.id (ไม่ผูก FK — ดูหัวไฟล์)
  lesson_no    text,                         -- สำเนาไว้โชว์ เช่น '2.7'
  lesson_title text,                         -- สำเนาไว้โชว์
  sort         int  not null default 1,      -- ลำดับที่จะกางให้ดูตอนสอน
  by_name      text,                         -- ใครเป็นคนผูก
  created_at   timestamptz not null default now(),
  unique (skill_id, lesson_id)
);
create index if not exists idx_ojt_sl_skill  on public.ojt_skill_lessons (skill_id, sort);
create index if not exists idx_ojt_sl_lesson on public.ojt_skill_lessons (lesson_id);

comment on table public.ojt_skill_lessons is
  'เส้นเชื่อมหัวข้อสอนงาน (ojt_skills) ↔ บทคู่มือ (course_lessons) — เก็บแค่ id กับชื่อบทไว้โชว์';

-- ---------- [2] RLS ----------
--  เปิดกว้างเหมือนตาราง ojt_* อื่น ๆ · การกั้นสิทธิ์จริง (แก้ได้เฉพาะสำนักงาน)
--  บังคับที่ชั้น API ใน shared/hr-api.js เหมือนเดิมทั้งระบบ
alter table public.ojt_skill_lessons enable row level security;
drop policy if exists ojt_skill_lessons_all on public.ojt_skill_lessons;
create policy ojt_skill_lessons_all on public.ojt_skill_lessons
  for all to anon, authenticated using (true) with check (true);

-- ---------- [3] ตรวจหลังรัน (อ่านเท่านั้น) ----------
-- 3.1 ตารางเกิดแล้ว
select table_name, (select count(*) from public.ojt_skill_lessons) as rows
from information_schema.tables
where table_schema = 'public' and table_name = 'ojt_skill_lessons';

-- 3.2 หัวข้อสอนงานข้อไหนยังไม่ได้ผูกคู่มือ (หลังผูกเสร็จ ควรเหลือน้อยที่สุด)
select s.seq, s.group_name, s.title,
       count(l.id) as lessons
from public.ojt_skills s
left join public.ojt_skill_lessons l on l.skill_id = s.id
where s.active = true
group by s.id, s.seq, s.group_name, s.title
order by count(l.id) asc, s.seq;
