-- ============================================================
-- ปลดล็อก "ต้องรอส่งผลัดก่อนจึงสแกนออกงาน" ให้กะย่อยที่เลิกก่อนผลัดหลัก
-- 11 ธ.ค. 2569
-- ------------------------------------------------------------
-- ปัญหา: shifts.checkout_lock เป็น "จริง" โดยปริยาย และ gate นับการส่งผลัด
--        ตาม main_shift ของกะนั้น  ถ้ากะย่อย "เลิกก่อน" ผลัดหลักจะส่งผลัด
--        พนักงานกะย่อยจะกดออกงานไม่ได้เลย ไม่ว่าจะพยายามกี่ครั้ง
--
-- ของจริงที่เจอ (12 ต.ค. – 10 ธ.ค. 69):
--   M10 10:00–20:00 (ผลัดหลัก A เลิก 22:30) → ระบบปิดกะให้ 26 จาก 33 กะ = 79%
--       ทุกใบลงเวลาออก 20:00 พอดี และ OT ถูกตัดเป็น 0 ทุกใบ ทั้ง 3 สาขา
--   D2  12:30–22:30 (ผลัดหลัก A เลิก 22:30) → ระบบปิดกะให้ 6 จาก 18 กะ = 33%
--   N17 17:00–22:30 (ผลัดหลัก A เลิก 22:30) → ชนเวลากันพอดี เสี่ยงแบบเดียวกัน
--
-- เทียบกับกะที่ปลดล็อกไว้แล้ว: D = 4% · MNG = 13%
-- ส่วนกะย่อยที่ "เลิกหลัง" ผลัดหลักส่งผลัด (M8, M9, M16, D1) ไม่ต้องแก้
-- เพราะล็อกยังทำงานตามเจตนาเดิม (หัวหน้าผลัดส่งผลัดก่อนคนในผลัดกลับ)
--
-- ผลัดหลัก M / A / N ยังล็อกไว้เหมือนเดิม — ไม่แตะ
-- ============================================================

-- [1] สำรองค่าเดิมไว้ก่อน (ย้อนกลับได้)
CREATE TABLE IF NOT EXISTS shifts_bak_20261211 AS
  SELECT shift_id, name, start_time, end_time, main_shift, checkout_lock, now() AS backed_up_at
  FROM shifts;

-- [2] ดูค่าปัจจุบันก่อนแก้
SELECT s.shift_id, s.name, s.start_time, s.end_time,
       s.main_shift, m.end_time AS main_end_time, s.checkout_lock
FROM shifts s
LEFT JOIN shifts m ON m.shift_id = s.main_shift
ORDER BY s.start_time;

-- [3] ปลดล็อกเฉพาะ 3 กะที่เลิกก่อน/พร้อมผลัดหลัก
UPDATE shifts
   SET checkout_lock = false
 WHERE shift_id IN ('M10', 'D2', 'N17')
   AND checkout_lock IS DISTINCT FROM false;

-- [4] ตรวจผลหลังแก้ — ควรได้ checkout_lock = false ครบ 3 แถว
SELECT shift_id, name, start_time, end_time, main_shift, checkout_lock
FROM shifts
WHERE shift_id IN ('M10', 'D2', 'N17', 'D', 'MNG')
ORDER BY start_time;

-- [5] กะที่ยังล็อกอยู่ (ไว้ตรวจว่าไม่ได้แก้เกิน)
SELECT shift_id, name, start_time, end_time, main_shift
FROM shifts
WHERE checkout_lock IS DISTINCT FROM false
ORDER BY start_time;

-- ------------------------------------------------------------
-- ย้อนกลับ (ถ้าต้องการ):
--   UPDATE shifts s SET checkout_lock = b.checkout_lock
--     FROM shifts_bak_20261211 b
--    WHERE b.shift_id = s.shift_id
--      AND s.shift_id IN ('M10','D2','N17');
-- ------------------------------------------------------------
