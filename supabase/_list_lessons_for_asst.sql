-- ============================================================
--  ดึงสารบัญคู่มือทั้งหมด เพื่อเอาไปร่างหลักสูตร "ผู้ช่วยผู้จัดการ"
--  อ่านอย่างเดียว ไม่แก้อะไรทั้งสิ้น
--
--  วิธีใช้
--    1) รันไฟล์นี้ใน Supabase SQL Editor
--    2) กด Export → Copy  หรือเลือกทั้งตารางแล้วคัดลอก
--    3) วางกลับมาในแชท
--  แล้วผมจะร่างให้ครบ: หัวข้อสมรรถนะ · แผนรายวัน · ผูกบทคู่มือ ส่งกลับเป็น SQL ชุดเดียว
--
--  ⚠ ผลลัพธ์เป็นเนื้อหาลิขสิทธิ์ CP ALL / ปัญญธารา — ใช้ภายในร้านเท่านั้น
--    ไฟล์ผลลัพธ์และ SQL ที่ผมร่างให้ จะไม่ขึ้น GitHub ทั้งคู่
-- ============================================================

select l.lesson_no                                   as บท,
       l.section                                     as หมวด,
       l.title                                       as ชื่อบท,
       coalesce(l.step_count, 0)                     as ขั้นตอน,
       case when exists (
         select 1 from public.ojt_skill_lessons sl
         join public.ojt_skills s on s.id = sl.skill_id and s.version = '2026'
         where sl.lesson_id = l.id
       ) then 'ใช้แล้ว (พนักงานร้าน)' else '' end    as สถานะ
from public.course_lessons l
order by string_to_array(regexp_replace(l.lesson_no, '[^0-9.]', '', 'g'), '.')::int[] nulls last,
         l.lesson_no;
