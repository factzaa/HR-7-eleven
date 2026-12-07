-- ============================================================
-- 7-Eleven HR — เปลี่ยนชื่อช่วงคะแนนวินัย ไม่ให้ซ้ำกับชื่อขั้นใบเตือน
--                                                        ★ 7 ธ.ค. 69
--
--  ทำไมต้องแก้
--    ชื่อช่วงคะแนน (score_bands.label) เดิมใช้คำเดียวกับ "ขั้นวินัย" คือ
--    ตักเตือนด้วยวาจา · ตักเตือนเป็นลายลักษณ์อักษร · ใบเตือนระดับ 1 · ใบเตือนระดับ 2
--    แต่ตั้งแต่ 7 ธ.ค. 69 สองอย่างนี้แยกขาดจากกันแล้ว
--      · คะแนน  → ใช้ตัดสิน "เบี้ยวินัย / โบนัส / สิทธิ์เบิกล่วงหน้า" เท่านั้น
--      · ขั้นวินัย → มาจากกติกาใหม่ (สาย 3 ครั้ง/30 วัน · ขาด 1 วัน) ผ่าน ผจก./HR เท่านั้น
--    ปล่อยชื่อซ้ำไว้ = พนักงานเปิดดูคะแนนตัวเองเห็น "ใบเตือนระดับ 2"
--    ขณะที่หน้าวินัยบอก "ปกติ" → เข้าใจผิดทั้งสองทาง
--
--  ไม่แตะอะไรบ้าง (ตั้งใจ — กันกระทบระบบที่เดินอยู่)
--    min_score / max_score / bonus_amount / advance_factor / color / sort / warn_level
--    และ action_type — ตัวเลขเงินและสิทธิ์ทุกอย่างเท่าเดิมเป๊ะ เปลี่ยนแต่ "คำที่แสดง"
--
--  รันบน Supabase: SQL Editor → วางทั้งไฟล์ → Run
-- ============================================================

-- [1] สำรองก่อน (ย้อนกลับได้)
create table if not exists public.score_bands_bak_20261207 as
  select * from public.score_bands;

-- [2] เปลี่ยนชื่อ — ผูกกับช่วงคะแนน ไม่ผูกกับ id เผื่อ id ไม่ตรง
update public.score_bands set label = 'ดีเยี่ยม · ได้โบนัสวินัย'
 where min_score = 90  and label = 'ได้โบนัสวินัย';

update public.score_bands set label = 'ปกติ'
 where min_score = 71  and label <> 'ปกติ';

update public.score_bands set label = 'เฝ้าระวัง'
 where min_score = 61  and label = 'ตักเตือนด้วยวาจา';

update public.score_bands set label = 'ต้องปรับปรุง'
 where min_score = 51  and label = 'ตักเตือนเป็นลายลักษณ์อักษร';

update public.score_bands
   set label = 'ต้องปรับปรุงเร่งด่วน', warn_name = 'ต้องปรับปรุงเร่งด่วน'
 where min_score = 26  and label = 'ใบเตือนระดับ 1';

update public.score_bands
   set label = 'วิกฤต', warn_name = 'วิกฤต'
 where min_score = 0   and label = 'ใบเตือนระดับ 2 / พิจารณาตามขั้นตอน';

-- [3] ตรวจผล — ควรไม่เหลือคำว่า "ใบเตือน" หรือ "ตักเตือน" ในชื่อช่วงคะแนนแล้ว
select sort, min_score, max_score, label, warn_name, bonus_amount, advance_factor
  from public.score_bands
 order by sort;

select count(*) as ชื่อที่ยังซ้ำ
  from public.score_bands
 where label ilike '%ใบเตือน%' or label ilike '%ตักเตือน%';

-- ============================================================
-- ย้อนกลับ (ถ้าต้องการ)
-- ============================================================
-- update public.score_bands b
--    set label = k.label, warn_name = k.warn_name
--   from public.score_bands_bak_20261207 k
--  where k.id = b.id;
