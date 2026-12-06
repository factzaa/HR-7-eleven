-- ============================================================
-- 7-Eleven HR — เคลียร์ของค้างด้านวินัย ก่อนเปิดระบบวินัยกึ่งอัตโนมัติ
--                                                        ★ 6 ธ.ค. 69
--
--  ทำไมต้องมี
--    ก่อนเปิดกลไกใหม่ (เปิดวาระวินัยอัตโนมัติ + ยื่นลาป่วยย้อนหลัง) ต้องเคลียร์
--    ของค้างก่อน ไม่งั้นวันเปิดใช้จะมีวาระย้อนหลังโผล่พร้อมกันจำนวนมาก
--    และตัวเลขทุกอย่างหลังจากนั้นจะอ่านไม่ได้
--
--  ของค้างที่พบ (6 ธ.ค. 69)
--    · ใบบันทึกวินัยที่ไม่มี doc_at         40 ใบ  → 31 ใบเป็นของพนักงานที่ลาออกแล้ว
--    · พนักงานที่พ้นสภาพแต่ไม่มี end_date   ทำให้เวรที่ค้างในตารางถูกนับเป็น "ขาดงาน" ตลอด
--    · ยังไม่มีคีย์ disc_window_months      โค้ดจึงใช้ค่าเริ่มต้น 6 เดือน
--
--  มติที่ตั้งไว้ (6 ธ.ค. 69)
--    · วันเริ่มนับกติกาใหม่        7 ธ.ค. 69
--    · มาสาย                      3 ครั้งใน 30 วัน → เปิดวาระ
--    · ขาดงานโดยไม่ยื่นลา         1 วัน → เปิดวาระทันที (3 วันติด = เคสร้ายแรงแยก)
--    · ยื่นลาป่วยย้อนหลัง         ภายใน 3 วัน คืนคะแนนที่หักไป
--    · หน้าต่างนับการทำผิดซ้ำ      12 เดือน (เดิมใช้ค่าเริ่มต้น 6)
--
--  ปลอดภัยกับระบบที่กำลังใช้งาน
--    · สำรองทั้งตารางไว้ก่อนในบล็อก [1] — ย้อนกลับได้ทุกบล็อก
--    · ไม่ลบแถวใด ไม่แตะคะแนน ไม่แตะเงินเดือน ไม่แตะตารางเวร
--    · เพิ่มคอลัมน์ใหม่ 1 คอลัมน์ (closed_reason) ซึ่งโค้ดเดิมไม่รู้จักและไม่กระทบ
--    · ทุกบล็อกมีตัวกรอง performed_at < '2026-12-07' กันไปโดนของใหม่
--    · รันซ้ำได้ทั้งไฟล์ (ทุก update มีเงื่อนไข doc_at is null)
--
--  รันบน Supabase: SQL Editor → วางทั้งไฟล์ → Run
-- ============================================================

-- ---------- [1] สำรองก่อนแก้ ----------
create table if not exists public.disc_actions_bak_20261206 as
  select *, now() as backed_up_at from public.disc_actions;

create table if not exists public.employees_enddate_bak_20261206 as
  select emp_id, active, start_date, end_date, now() as backed_up_at from public.employees;

-- ---------- [2] คอลัมน์บันทึกเหตุที่ปิดเอกสาร ----------
--   ของเดิมมีแต่ doc_at/doc_by ซึ่งบอกไม่ได้ว่าปิดเพราะดำเนินการจริง
--   หรือปิดเพราะเคลียร์ย้อนหลัง — หน้าวินัยที่จะออกแบบใหม่ต้องแยกสองอย่างนี้ให้ออก
alter table public.disc_actions add column if not exists closed_reason text;

-- ---------- [3] ปิดเอกสารของพนักงานที่ลาออกแล้ว (31 ใบ) ----------
--   ไม่มีใครต้องเรียกคุย ไม่กระทบใคร — ปิดรวบเพื่อให้บอร์ดวินัยเลิกค้าง
update public.disc_actions a
   set doc_at        = now(),
       doc_by        = 'backfill-20261206',
       closed_reason = 'ปิดจากการเคลียร์ย้อนหลัง 6 ธ.ค. 69 — พนักงานพ้นสภาพแล้ว ไม่มีการเรียกคุยเพิ่ม'
 where a.doc_at is null
   and a.performed_at < '2026-12-07'
   and exists (select 1 from public.employees e
                where e.emp_id = a.emp_id and e.active is not true);

-- ---------- [4] ปิดเอกสารที่พนักงานรับทราบแล้ว ตั้งแต่ ต.ค. 69 (7 ใบ) ----------
--   เป็นใบที่ดำเนินการจริงและพนักงานกดรับทราบแล้ว ขาดแต่ขั้นบันทึกปิดเอกสาร
--   ★ ขั้นวินัยของคนกลุ่มนี้ "ยังนับต่อ" ตามเดิม — ปิดเฉพาะเอกสาร
update public.disc_actions a
   set doc_at        = now(),
       doc_by        = 'backfill-20261206',
       closed_reason = 'ปิดจากการเคลียร์ย้อนหลัง 6 ธ.ค. 69 — ดำเนินการและพนักงานรับทราบแล้ว ขั้นวินัยนับต่อ'
 where a.doc_at is null
   and a.ack_at is not null
   and a.performed_at >= '2026-10-01'
   and a.performed_at <  '2026-12-07'
   and exists (select 1 from public.employees e
                where e.emp_id = a.emp_id and e.active = true);

-- ---------- [5] ปิดใบ "คุยปรับพฤติกรรม" ที่ค้างมาตั้งแต่ ก.ย. 69 (1 ใบ) ----------
--   action_type = 'coaching' ไม่อยู่ใน _DISC_STEP ของโค้ด จึงไม่เคยนับเป็นขั้นวินัยอยู่แล้ว
--   การปิดใบนี้จึงไม่เปลี่ยนสถานะวินัยของพนักงานเลย เป็นการปิดเอกสารล้วน ๆ
update public.disc_actions a
   set doc_at        = now(),
       doc_by        = 'backfill-20261206',
       closed_reason = 'ปิดจากการเคลียร์ย้อนหลัง 6 ธ.ค. 69 — คุยปรับพฤติกรรม ไม่นับเป็นขั้นวินัย'
 where a.doc_at is null
   and a.action_type = 'coaching'
   and a.performed_at < '2026-10-01'
   and exists (select 1 from public.employees e
                where e.emp_id = a.emp_id and e.active = true);

-- ---------- [6] ปิดใบลายลักษณ์อักษรที่ค้างมาตั้งแต่ ส.ค. 69 + เริ่มนับขั้นใหม่ (1 ใบ) ----------
--   มติ: ปิด แต่เก็บประวัติไว้ และให้เริ่มนับขั้นวินัยใหม่
--
--   ★ ข้อจำกัดที่ต้องรู้
--     โค้ดชุดปัจจุบันตัดแถวออกจากการนับขั้นวินัยด้วยเงื่อนไข status <> 'cancelled'
--     เท่านั้น จึงต้องใช้ค่านี้เพื่อให้ "เริ่มนับใหม่" มีผลทันที
--     ผลข้างเคียง: หน้าไทม์ไลน์วินัยเวอร์ชันปัจจุบันจะแสดงใบนี้ว่า "ยกเลิก"
--     ซึ่งไม่ตรงกับความจริง — แถวยังอยู่ครบในฐานข้อมูลและใน closed_reason
--     เมื่อออกแบบหน้าวินัยใหม่ ให้อ่าน closed_reason แล้วแสดงว่า
--     "ปิดแล้ว · เริ่มนับใหม่" แทนคำว่า "ยกเลิก"
update public.disc_actions a
   set doc_at        = now(),
       doc_by        = 'backfill-20261206',
       status        = 'cancelled',
       closed_reason = 'ปิดจากการเคลียร์ย้อนหลัง 6 ธ.ค. 69 — เก็บประวัติไว้ แต่เริ่มนับขั้นวินัยใหม่ตั้งแต่ 7 ธ.ค. 69'
 where a.doc_at is null
   and a.action_type = 'written'
   and a.performed_at < '2026-10-01'
   and exists (select 1 from public.employees e
                where e.emp_id = a.emp_id and e.active = true);

-- ---------- [7] ใส่วันพ้นสภาพให้พนักงานที่ลาออกแล้วแต่ยังไม่มี end_date ----------
--   เวรที่ค้างในตารางหลังวันลาออกถูกนับเป็น "ขาดงาน" ตลอด ทำให้รายงานเพี้ยน
--   ใช้วันลงเวลาล่าสุดของแต่ละคนเป็นวันพ้นสภาพ ซึ่งเป็นวันที่มาทำงานจริงวันสุดท้าย
update public.employees e
   set end_date = s.last_day
  from (select emp_id, max(work_date) as last_day
          from public.attendance group by emp_id) s
 where s.emp_id = e.emp_id
   and e.active is not true
   and e.end_date is null;

-- ---------- [8] ค่าตั้งของระบบวินัย ----------
--   disc_window_months ยังไม่มีในตาราง โค้ดจึงใช้ค่าเริ่มต้น 6 — ตั้งเป็น 12 ตามมติ
--   คีย์ที่เหลือเป็นค่าของกลไกใหม่ โค้ดชุดปัจจุบันยังไม่อ่าน จึงไม่กระทบอะไรตอนนี้
insert into public.app_settings (key, value) values
  ('disc_window_months',      '12'),           -- หน้าต่างนับการทำผิดซ้ำ (เดือน)
  ('disc_count_from',         '2026-12-07'),   -- วันเริ่มนับกติกาใหม่ · ก่อนวันนี้ไม่เปิดวาระย้อนหลัง
  ('disc_late_count',         '3'),            -- มาสายกี่ครั้ง → เปิดวาระ
  ('disc_late_window_days',   '30'),           -- นับย้อนหลังกี่วัน
  ('disc_absent_count',       '1'),            -- ขาดงานไม่ยื่นลากี่วัน → เปิดวาระ
  ('disc_absent_run_severe',  '3'),            -- ขาดติดกันกี่วัน → เคสร้ายแรงแยก
  ('disc_sick_backfile_days', '3'),            -- ยื่นลาป่วยย้อนหลังได้กี่วัน → คืนคะแนน
  ('disc_case_due_days',      '7')             -- วาระค้างกี่วัน → เด้งขึ้นสำนักงาน
on conflict (key) do nothing;

-- ★ ถ้าเคยมีคีย์ disc_window_months ค่าอื่นอยู่แล้ว บรรทัดนี้บังคับเป็น 12 ตามมติ
update public.app_settings set value = '12'
 where key = 'disc_window_months' and value <> '12';

-- ---------- [9] ตรวจผลหลังรัน ----------
select 'disc_cleanup_20261206 done' as result,
  (select count(*) from public.disc_actions where doc_at is null)                    as ยังไม่ปิด,
  (select count(*) from public.disc_actions where closed_reason is not null)         as ปิดย้อนหลัง,
  (select count(*) from public.disc_actions where status = 'cancelled')              as ไม่นับขั้น,
  (select count(*) from public.employees where active is not true and end_date is null) as ไม่มีวันพ้นสภาพ,
  (select value from public.app_settings where key = 'disc_window_months')           as หน้าต่างเดือน,
  (select value from public.app_settings where key = 'disc_count_from')              as วันเริ่มนับ;

-- ใบที่ยังไม่ปิด (ควรเหลือ 0 แถว ถ้าไม่มีใบใหม่หลัง 7 ธ.ค.)
select id, emp_id, action_type, level_name, performed_at::date as วันที่บันทึก, status
  from public.disc_actions
 where doc_at is null
 order by performed_at;

-- ★ ต้องตัดสินด้วยมือ: คนที่พ้นสภาพแล้วแต่วันพ้นสภาพเป็นวันในอนาคต
--   SQL เดาแทนไม่ได้ ต้องแก้ตามความจริงในหน้าข้อมูลพนักงาน
select emp_id, active, start_date, end_date
  from public.employees
 where active is not true
   and end_date is not null
   and end_date > current_date;

-- ★ ต้องตรวจด้วยตา: ใบบันทึกของคนเดียวกันในวันเดียวกันมากกว่าหนึ่งใบ
--   (พบ 1 คู่เมื่อ 24 พ.ย. — ตรวจว่าเป็นการบันทึกซ้ำซ้อนหรือเจตนาออกสองเรื่อง)
select emp_id, performed_at::date as วันที่, count(*) as จำนวนใบ,
       string_agg(action_type || '/' || coalesce(level_name,''), ' + ' order by created_at) as รายการ
  from public.disc_actions
 where status <> 'cancelled'
 group by emp_id, performed_at::date
having count(*) > 1
 order by 2 desc;

-- ============================================================
-- วิธีถอนกลับ
-- ============================================================
-- -- คืนทุกคอลัมน์ของ disc_actions จากตารางสำรอง
-- update public.disc_actions a
--    set doc_at = b.doc_at, doc_by = b.doc_by, status = b.status, closed_reason = null
--   from public.disc_actions_bak_20261206 b
--  where b.id = a.id;
--
-- -- คืนวันพ้นสภาพพนักงาน
-- update public.employees e set end_date = b.end_date
--   from public.employees_enddate_bak_20261206 b where b.emp_id = e.emp_id;
--
-- -- คืนหน้าต่างวินัยเป็นค่าเดิม (ลบคีย์ = โค้ดกลับไปใช้ค่าเริ่มต้น 6 เดือน)
-- delete from public.app_settings where key in
--   ('disc_window_months','disc_count_from','disc_late_count','disc_late_window_days',
--    'disc_absent_count','disc_absent_run_severe','disc_sick_backfile_days','disc_case_due_days');
--
-- -- ลบคอลัมน์ที่เพิ่ม (ทำเมื่อมั่นใจแล้วเท่านั้น)
-- -- alter table public.disc_actions drop column if exists closed_reason;
--
-- -- ลบตารางสำรองเมื่อมั่นใจแล้ว
-- -- drop table if exists public.disc_actions_bak_20261206;
-- -- drop table if exists public.employees_enddate_bak_20261206;
