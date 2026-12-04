-- ============================================================
-- 7-Eleven HR — "ทำแทน": ให้เจ้าของร้าน/สำนักงาน ส่งงานในกะแทนคนที่ไม่อยู่ได้
--                                                        ★ 4 ธ.ค. 69
--
--  ทำไมต้องมี
--    งานที่ติ๊ก "ผจก. รับผิดชอบ" ระบบจะมอบให้ ผจก. ของสาขาอัตโนมัติ
--    แต่มอบได้เฉพาะวันที่ ผจก. อยู่ในตารางเวร — วันที่ ผจก. หยุด งานจะไม่ถูกสร้างเลย
--    กลายเป็น "ยังไม่ได้มอบ" ซึ่งระบบนับเป็นงานค้าง → หัวหน้าผลัดกดส่งผลัดไม่ได้
--    (ตรวจของจริง 4 ธ.ค. 69: สาขา 08747 ผจก. ไม่อยู่ในตารางเวร งาน ผจก. 8 ใบจึงไม่มีใครถือ)
--
--    ของเดิมหน้า HR มอบหมาย/ตรวจ/ผ่าน/ตีกลับได้ แต่ "ส่งงาน" แทนไม่ได้
--    ไฟล์นี้เปิดทางให้ส่งแทนได้ โดยยังบันทึกไว้ชัดว่าใครลงมือจริง
--
--  ไฟล์นี้ทำอะไร
--    เพิ่ม 4 คอลัมน์ให้ public.task_assignments เท่านั้น — ไม่แตะข้อมูลเดิมแม้แถวเดียว
--      proxy_by       รหัสคนที่ลงมือทำแทน
--      proxy_by_name  ชื่อคนที่ลงมือทำแทน (เช่น "เจ้าของร้าน")
--      proxy_role     'owner' = เจ้าของร้าน · 'hr' = สำนักงาน
--      proxy_at       เวลาที่ส่งแทน
--    ช่อง emp_id / emp_name ยังเป็น "ผู้รับผิดชอบงาน" เหมือนเดิม (เช่น ผจก.)
--    รายงานจึงอ่านได้ว่า "งานของโอ๋เอ๋ · ส่งแทนโดยเจ้าของร้าน" ไม่ใช่สวมสิทธิ์กันเอง
--
--  ปลอดภัยกับคนที่กำลังใช้งานอยู่
--    · เพิ่มคอลัมน์เปล่า ไม่ลบ ไม่ย้าย ไม่แก้ค่าเดิม
--    · รันซ้ำได้ (add column if not exists)
--    · แอปเวอร์ชันเก่าที่ยังไม่รู้จักคอลัมน์นี้ ทำงานได้เหมือนเดิมทุกอย่าง
--
--  รันบน Supabase: SQL Editor → วางทั้งไฟล์ → Run
-- ============================================================

alter table public.task_assignments add column if not exists proxy_by      text;
alter table public.task_assignments add column if not exists proxy_by_name text;
alter table public.task_assignments add column if not exists proxy_role    text;
alter table public.task_assignments add column if not exists proxy_at      timestamptz;

-- ดูย้อนหลังได้เร็วว่ามีงานที่ถูกส่งแทนวันไหนบ้าง
create index if not exists idx_task_proxy on public.task_assignments (work_date, proxy_role)
  where proxy_role is not null;

-- ---------- ตรวจผลหลังรัน ----------
select 'task_proxy.sql done' as result,
  (select count(*) from information_schema.columns
    where table_schema='public' and table_name='task_assignments'
      and column_name in ('proxy_by','proxy_by_name','proxy_role','proxy_at')) as คอลัมน์ที่เพิ่มแล้ว,
  (select count(*) from public.task_assignments where proxy_role is not null) as งานที่ส่งแทนไปแล้ว;

-- ============================================================
-- วิธีถอนกลับ (ถ้าต้องการ — ข้อมูลงานเดิมไม่หาย)
-- ============================================================
-- drop index if exists public.idx_task_proxy;
-- alter table public.task_assignments drop column if exists proxy_at;
-- alter table public.task_assignments drop column if exists proxy_role;
-- alter table public.task_assignments drop column if exists proxy_by_name;
-- alter table public.task_assignments drop column if exists proxy_by;
