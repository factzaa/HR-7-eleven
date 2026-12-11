-- ============================================================
--  OJT — เพิ่มผลประเมินระดับ 4 "สอนแล้ว · ยังวัดผลไม่ได้"
--  11 ธ.ค. 2569
--
--  ปัญหาที่แก้
--    ของจริงหน้าร้าน: ผู้สอนสอนหัวข้อหนึ่งไปแล้ว แต่ในกะนั้น "งานนั้นยังไม่เกิด"
--    เช่น สอนวิธีรับของแล้วรถไม่เข้า · สอนวิธีปิดร้านแต่ยังไม่ได้อยู่ผลัดดึก
--    ผู้สอนจึงยังตัดสินไม่ได้ว่าพนักงานทำได้ระดับไหน
--    เดิมมีแค่ 2 ทาง ซึ่งผิดทั้งคู่
--      (ก) ให้ 2 ไปก่อน  → ตัวเลขโกหก และไปโป๊ะตอนพนักงานทำงานจริงไม่ได้
--      (ข) ปล่อยว่าง      → ดูเหมือน "ยังไม่สอน" ทั้งที่สอนแล้ว ผู้สอนเสียเครดิต
--
--  กติกาของระดับ 4 (ตามที่ตกลงไว้)
--    • ไม่คิดคะแนน — ตัดออกจากทั้งคะแนนที่ได้และคะแนนเต็ม
--      (ไม่ใช่ 0 คะแนน เพราะยังไม่ได้ลงมือไม่ใช่ความผิดพนักงาน)
--    • รับรองจบ OJT ไม่ได้ จนกลับมาประเมินเป็น 1 / 2 / 3
--    • ขึ้นคิว "รอวัดผลจริง" แยกจากคิว "ต้องสอนซ้ำ" (ระดับ 1)
--
--  ไฟล์นี้ทำอะไร
--    [1] แก้ trigger guard ของ ojt_marks ให้รับค่า 4 ได้ (เดิมบังคับ 1/2/3)
--    [2] อัปเดตคอมเมนต์คอลัมน์ให้ตรงกับความจริง
--    [3] SELECT ตรวจผลหลังรัน (อ่านเท่านั้น)
--
--  ไม่แก้ข้อมูลเดิมแม้แถวเดียว — ของเก่าที่เป็น 1/2/3 ยังเหมือนเดิมทั้งหมด
--  ย้อนกลับได้: รัน block [1] เวอร์ชันเดิม (not in (1,2,3)) ทับได้ทันที
--  ถ้ายังไม่รันไฟล์นี้ ปุ่มใหม่บนหน้าเว็บจะกดไม่ได้ (ฐานข้อมูลจะปฏิเสธ) — ระบบเดิมไม่พัง
-- ============================================================

-- ---------- [1] guard: รับระดับ 4 ----------
create or replace function public.ojt_mark_guard()
returns trigger language plpgsql as $$
begin
  -- 1 ปรับปรุง · 2 ตามมาตรฐาน · 3 คล่องแคล่ว · 4 สอนแล้วแต่ยังวัดผลไม่ได้ (ไม่คิดคะแนน)
  if new.level not in (1,2,3,4) then
    raise exception 'ผลประเมินต้องเป็น 1 / 2 / 3 หรือ 4 (สอนแล้ว · ยังวัดผลไม่ได้) เท่านั้น (ได้รับ %)', new.level;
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

-- ---------- [2] คอมเมนต์คอลัมน์ ----------
comment on column public.ojt_marks.level is
  '1 ปรับปรุง · 2 ตามมาตรฐาน · 3 คล่องแคล่ว · 4 สอนแล้วแต่ยังวัดผลไม่ได้ (ไม่คิดคะแนน · รับรองจบไม่ได้)';
comment on column public.ojt_mark_log.level is
  '1 ปรับปรุง · 2 ตามมาตรฐาน · 3 คล่องแคล่ว · 4 สอนแล้วแต่ยังวัดผลไม่ได้';

-- ---------- [3] ตรวจผล (อ่านเท่านั้น) ----------
-- 3.1 guard ใหม่ติดตั้งแล้วจริง
select tgname, tgenabled
from pg_trigger
where tgrelid = 'public.ojt_marks'::regclass and not tgisinternal;

-- 3.2 ตอนนี้มีผลประเมินระดับไหนอยู่กี่ข้อ (ก่อนรัน ต้องไม่มีระดับ 4 เลย)
select level, count(*) as rows
from public.ojt_marks
group by level
order by level;

-- 3.3 ใบที่ยังไม่รับรอง + จำนวนข้อที่รอวัดผลจริง (หลังเริ่มใช้งานจะเริ่มมีตัวเลข)
select e.branch_id, e.emp_id, e.emp_name,
       count(*) filter (where m.level between 1 and 3) as measured,
       count(*) filter (where m.level = 4)            as pending_measure,
       count(*) filter (where m.level = 1)            as need_reteach
from public.ojt_enrollments e
left join public.ojt_marks m on m.enroll_id = e.id
where e.status <> 'certified'
group by e.branch_id, e.emp_id, e.emp_name
order by e.branch_id, e.emp_id;
