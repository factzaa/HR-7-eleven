-- ============================================================
-- 7-Eleven HR — จำกัดช่วงยื่นลาย้อนหลัง
--                                                        ★ 6 ธ.ค. 69
--
--  ที่มา
--    ตาราง leave_types มีสวิตช์ allow_backdate อยู่แล้ว และ "ลาป่วย" ตั้งไว้ว่า
--    ย้อนหลังได้ (allow_backdate = true) และต้องแนบเอกสาร (require_doc = true)
--    แต่ไม่มีเพดานว่าย้อนหลังได้ไกลแค่ไหน — ตอนนี้ย้อนได้ไม่จำกัด
--    ทำให้วันขาดงานเมื่อสามเดือนก่อนก็ยังยื่นลบทิ้งได้
--
--  มติ 6 ธ.ค. 69
--    ยื่นลาป่วยย้อนหลังได้ภายใน 3 วัน เพื่อกู้คะแนนที่ถูกหักไป
--    พ้นกำหนดแล้วปิดเป็น "ขาดงานโดยไม่แจ้ง" และเข้าบันไดวินัยสายการขาดงาน
--
--  ไฟล์นี้ทำอะไร
--    [1] เพิ่มคอลัมน์ backdate_days ให้ leave_types
--    [2] ตั้ง 3 วันให้ "ลาป่วย" · ประเภทอื่นที่ย้อนหลังไม่ได้อยู่แล้วไม่ต้องตั้ง
--
--  ปลอดภัย
--    · เพิ่มคอลัมน์เดียว ค่าว่าง = ไม่จำกัด (พฤติกรรมเดิมทุกอย่าง)
--    · โค้ดเวอร์ชันปัจจุบันยังไม่อ่านคอลัมน์นี้ จึงไม่มีผลจนกว่าจะอัปโค้ดใหม่
--    · รันซ้ำได้ · ถอนกลับได้
--
--  รันบน Supabase: SQL Editor → วางทั้งไฟล์ → Run
-- ============================================================

-- ---------- [1] คอลัมน์เพดานการย้อนหลัง ----------
--   null = ย้อนหลังได้ไม่จำกัด (เท่าพฤติกรรมเดิม) · 0 = ย้อนหลังไม่ได้เลย
alter table public.leave_types add column if not exists backdate_days int;

comment on column public.leave_types.backdate_days is
  'ยื่นย้อนหลังได้ไม่เกินกี่วันนับจากวันที่ลา · null = ไม่จำกัด · มีผลเฉพาะเมื่อ allow_backdate = true';

-- ---------- [2] ตั้งค่าตามมติ ----------
update public.leave_types
   set backdate_days = 3
 where type = 'ลาป่วย'
   and backdate_days is null;

-- ---------- [3] ตรวจผลหลังรัน ----------
select type, advance_days, quota_per_year, allow_backdate, backdate_days, require_doc, active
  from public.leave_types
 order by sort, type;

-- ใบลาป่วยที่ยื่นย้อนหลังเกิน 3 วันในอดีต (ดูไว้เป็นข้อมูล ไม่ได้แก้อะไร)
select leave_id, emp_id, start_date, created_at::date as วันที่ยื่น,
       (created_at::date - start_date) as ย้อนหลังกี่วัน, status,
       case when doc_url is null then 'ไม่มีเอกสาร' else 'มีเอกสาร' end as เอกสาร
  from public.leaves
 where type = 'ลาป่วย'
   and (created_at::date - start_date) > 3
 order by start_date desc;

-- ============================================================
-- วิธีถอนกลับ
-- ============================================================
-- update public.leave_types set backdate_days = null where type = 'ลาป่วย';
-- -- alter table public.leave_types drop column if exists backdate_days;
