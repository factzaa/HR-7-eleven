-- ============================================================
-- 7-Eleven HR — ส่งออกคู่มือหลักสูตรในระบบ เพื่อนำไปเรียบเรียงเป็นเล่ม
--                                                        ★ 8 ธ.ค. 69
--
--  ทำไมต้องส่งออกเอง
--    ตาราง course_lessons / course_steps ถูก RLS ปิดไว้ ไม่เปิดให้ anon key อ่าน
--    (ถูกแล้ว เพราะเป็นเนื้อหาหลักสูตรที่มีลิขสิทธิ์ ต้องผ่านรหัสสำนักงานเท่านั้น)
--    ไฟล์นี้จึงให้คุณรันเองใน SQL Editor แล้ว Export ผลเป็นไฟล์
--
--  วิธีใช้
--    1) รันบล็อก [1] ก่อน — ดูว่ามีกี่หลักสูตร กี่บท กี่ขั้นตอน
--    2) รันบล็อก [2] — ได้สารบัญ ใช้ตรวจว่าจะเอาหลักสูตรไหนไปทำเล่ม
--    3) รันบล็อก [3] — ได้เนื้อหาเต็มทุกขั้นตอน
--       กดปุ่ม Export ที่มุมขวาบนของตารางผลลัพธ์ → เลือก CSV หรือ JSON
--       แล้วแนบไฟล์นั้นกลับมาในแชท
--
--  ★ เนื้อหาหลักสูตรเป็นลิขสิทธิ์ CP ALL / ปัญญธารา — ใช้สอนภายในร้านเท่านั้น
--    ไฟล์ที่ส่งออกห้ามเผยแพร่ออกนอกทีม และห้ามอัปขึ้น GitHub
-- ============================================================

-- [1] มีอะไรอยู่ในระบบบ้าง
select l.course_code,
       max(l.course_name)                 as หลักสูตร,
       count(distinct l.id)               as จำนวนบท,
       count(s.id)                        as จำนวนขั้นตอน,
       count(distinct l.section)          as จำนวนส่วน
  from public.course_lessons l
  left join public.course_steps s on s.lesson_id = l.id
 where l.active is true
 group by l.course_code
 order by l.course_code;

-- [2] สารบัญ — บทไหนอยู่ส่วนไหน มีกี่ขั้นตอน
select l.course_code, l.course_name, l.section, l.lesson_no, l.title,
       count(s.id) as ขั้นตอน, l.reviewed
  from public.course_lessons l
  left join public.course_steps s on s.lesson_id = l.id
 where l.active is true
 group by l.id, l.course_code, l.course_name, l.section, l.lesson_no, l.title, l.reviewed
 order by l.course_code, l.lesson_no;

-- [3] เนื้อหาเต็ม — ใช้ไฟล์นี้ไปเรียบเรียงเป็นเล่ม
--     ถ้าอยากได้เฉพาะหลักสูตรล่าสุด ให้เอาคอมเมนต์บรรทัด and l.course_code = 'STAFF26' ออก
select l.course_code,
       l.course_name,
       l.section,
       l.lesson_no,
       l.title          as ชื่อบท,
       l.summary        as บทนี้สอนอะไร,
       l.when_to_use    as ใช้เมื่อไหร่,
       l.cautions       as ข้อควรระวัง,
       s.step_no        as ขั้นที่,
       s.heading        as หัวข้อขั้นตอน,
       s.instruction    as ทำอะไร,
       s.screen         as หน้าจอ,
       s.note           as หมายเหตุ
  from public.course_lessons l
  left join public.course_steps s on s.lesson_id = l.id
 where l.active is true
--   and l.course_code = 'STAFF26'
 order by l.course_code, l.lesson_no, s.step_no;

-- ============================================================
-- ถ้าผลลัพธ์ใหญ่เกินกว่าจะ Export ทีเดียว ให้แบ่งเป็นช่วงด้วยบรรทัดนี้
--   and l.lesson_no >= '1' and l.lesson_no < '3'
-- แล้วค่อย ๆ ส่งออกทีละช่วง
-- ============================================================
