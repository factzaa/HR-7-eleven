-- ============================================================
-- 7-Eleven HR — เคลียร์ของค้างด้านวินัย ส่วนที่ 2
--                                     ★ 6 ธ.ค. 69 · รันหลังไฟล์แรก
--
--  ทำไมต้องมีไฟล์นี้
--    บล็อก [7] ของไฟล์แรกใส่วันพ้นสภาพจาก "วันลงเวลาล่าสุด" ซึ่งใช้ไม่ได้กับคนที่
--    ไม่เคยลงเวลาเลยแม้วันเดียว — เหลือค้างอยู่ 7 คน
--
--  เคสที่เหลือ (ตรวจจากฐานข้อมูลจริงหลังรันไฟล์แรก)
--    · 2 คน  ถูกจัดเวรไว้ 6 เวรต่อคน แต่ไม่เคยลงเวลาเลย = ไม่เคยมาทำงานจริง
--             → 12 เวรนี้ถูกนับเป็น "ขาดงาน" ตลอดไป ทั้งที่ไม่มีคนอยู่
--    · 5 คน  ไม่เคยลงเวลาและไม่เคยถูกจัดเวร → ไม่กระทบรายงาน แค่ข้อมูลไม่เรียบร้อย
--
--  แก้สองชั้น
--    [2] ใส่วันพ้นสภาพ = วันเริ่มงาน ให้คนที่ไม่เคยลงเวลาเลย
--    [3] ล้าง shift_id ของเวรที่ค้างอยู่ของคนกลุ่มนี้ — ไม่ลบแถว แค่ทำให้ไม่ถูกนับ
--        (สูตรนับขาดงานข้ามแถวที่ shift_id ว่าง — เหมือนวันหยุด)
--
--  ปลอดภัย
--    · ไม่ลบแถวใดเลย · สำรองเวรที่แก้ไว้ในตารางใหม่ · ถอนกลับได้
--    · แตะเฉพาะพนักงานที่ active ไม่เป็น true และไม่มีประวัติลงเวลาแม้แถวเดียว
--    · ไม่แตะคะแนน ไม่แตะเงินเดือน ไม่แตะพนักงานที่ยังทำงานอยู่
--
--  รันบน Supabase: SQL Editor → วางทั้งไฟล์ → Run
-- ============================================================

-- ---------- [1] สำรองเวรที่จะแก้ ----------
create table if not exists public.schedules_bak_20261206 as
  select s.*, now() as backed_up_at
    from public.schedules s
   where s.shift_id is not null
     and exists (select 1 from public.employees e
                  where e.emp_id = s.emp_id and e.active is not true)
     and not exists (select 1 from public.attendance a where a.emp_id = s.emp_id);

-- ---------- [2] วันพ้นสภาพของคนที่ไม่เคยลงเวลาเลย ----------
--   ไม่มีวันลงเวลาให้อ้าง จึงใช้วันเริ่มงานเป็นวันพ้นสภาพ = "รับเข้าแต่ไม่ได้เริ่มงาน"
update public.employees e
   set end_date = e.start_date
 where e.active is not true
   and e.end_date is null
   and e.start_date is not null
   and not exists (select 1 from public.attendance a where a.emp_id = e.emp_id);

-- ---------- [3] ล้างเวรค้างของคนที่ไม่เคยมาทำงานจริง ----------
--   เก็บแถวไว้ทั้งหมด เปลี่ยนแค่ shift_id เป็นว่าง และเขียนเหตุไว้ใน note
update public.schedules s
   set shift_id = null,
       note      = trim(coalesce(s.note,'') || ' [เคลียร์ 6 ธ.ค. 69: พนักงานไม่เคยลงเวลาเลย เวรนี้จึงไม่นับเป็นขาดงาน]')
 where s.shift_id is not null
   and exists (select 1 from public.employees e
                where e.emp_id = s.emp_id and e.active is not true)
   and not exists (select 1 from public.attendance a where a.emp_id = s.emp_id);

-- ---------- [4] ตรวจผลหลังรัน ----------
select 'disc_cleanup part 2 done' as result,
  (select count(*) from public.employees
    where active is not true and end_date is null)                      as ไม่มีวันพ้นสภาพ,
  (select count(*) from public.schedules s
    where s.shift_id is not null
      and exists (select 1 from public.employees e where e.emp_id = s.emp_id and e.active is not true)
      and not exists (select 1 from public.attendance a where a.emp_id = s.emp_id)) as เวรค้างที่เหลือ,
  (select count(*) from public.schedules_bak_20261206)                  as เวรที่สำรองไว้;

-- คนที่พ้นสภาพแล้วแต่ยังไม่มีวันพ้นสภาพ (ควรเหลือเฉพาะคนที่ไม่มีวันเริ่มงานด้วย)
select emp_id, active, start_date, end_date
  from public.employees
 where active is not true and end_date is null;

-- ★ ยังต้องแก้ด้วยมือ: พ้นสภาพแล้วแต่วันพ้นสภาพเป็นวันในอนาคต
select emp_id, active, start_date, end_date
  from public.employees
 where active is not true and end_date > current_date;

-- ============================================================
-- วิธีถอนกลับ
-- ============================================================
-- -- คืนเวรที่ถูกล้าง
-- update public.schedules s
--    set shift_id = b.shift_id, note = b.note
--   from public.schedules_bak_20261206 b where b.id = s.id;
--
-- -- คืนวันพ้นสภาพ (ตารางสำรองจากไฟล์แรก)
-- update public.employees e set end_date = b.end_date
--   from public.employees_enddate_bak_20261206 b where b.emp_id = e.emp_id;
--
-- -- ลบตารางสำรองเมื่อมั่นใจแล้ว
-- -- drop table if exists public.schedules_bak_20261206;
