-- ============================================================
-- 7-Eleven HR — ตำแหน่งพนักงาน: เลือกจากรายการ + ติ๊กสิทธิ์รายตำแหน่ง
--                                                        ★ 5 ธ.ค. 69
--
--  ทำไมต้องมี
--    ของเดิมช่อง "ตำแหน่ง" ในหน้าข้อมูลพนักงานเป็นช่องพิมพ์เปล่า
--      · พิมพ์ไม่ตรงกันเองได้ง่าย (ผู้ช่วยผู้จัดการร้าน / ผู้ช่วยฝึกหัด / ผู้ช่วย)
--      · ระบบจึงต้องเดาด้วยการจับคำ เช่น มองหาคำว่า "ผู้ช่วยผู้จัดการ"
--        ตำแหน่งที่สะกดไม่เข้าเงื่อนไขจะไม่ได้สิทธิ์อะไรเลย
--        (ของจริง: 10775 ตั้งเป็น "ผู้ช่วยฝึกหัด" ทั้ง 3 คน จึงไม่มีใครรับงาน ผจก. แทนได้)
--    ไฟล์นี้ทำให้ตำแหน่งเป็น "รายการที่กำหนดไว้" และผูกสิทธิ์ไว้กับตำแหน่งตรง ๆ
--    จะเพิ่มตำแหน่งใหม่เองเมื่อไหร่ก็ได้จากหน้า HR แล้วติ๊กว่าตำแหน่งนั้นทำอะไรได้
--
--  สิทธิ์ 4 ข้อที่ติ๊กได้ต่อตำแหน่ง
--    mgr_task     วันที่ ผจก. ไม่เข้าเวร → รับงานที่ติ๊ก "ผจก. รับผิดชอบ" ไปทำแทนได้
--    review_task  ตรวจ / ผ่าน / ตีกลับงานของผลัดก่อนได้
--    teach_ojt    ติ๊กผลสอนงานพนักงานใหม่ได้ (ผลขึ้นว่า "รอ ผจก. ยืนยัน")
--    confirm_ojt  ยืนยันผลสอนงานได้ (ของเดิมเป็นสิทธิ์ของ ผจก. เท่านั้น)
--
--  "รักษาการผู้จัดการ" ตั้งไว้ให้เท่า ผจก. เรื่องงาน แต่ is_manager ยังเป็น false
--    จึงไม่กระทบการนับวันทำงาน เงินเดือน เบี้ยขยัน คะแนนวินัย หรือด่านสแกนออกงาน
--    และไม่ได้ PIN เข้าหน้า ผจก. (สิทธิ์นั้นยังผูกกับ is_manager เหมือนเดิม)
--
--  ปลอดภัยกับคนที่กำลังใช้งานอยู่
--    · สร้างตารางใหม่ 1 ตาราง ไม่ลบ ไม่ย้ายข้อมูลเดิม
--    · บล็อก [3] เปลี่ยนชื่อตำแหน่งเดิมให้ตรงกับรายการใหม่ — สำรองไว้ก่อนในบล็อก [2]
--    · รันซ้ำได้ทั้งไฟล์ (on conflict do nothing — สิทธิ์ที่คุณแก้เองในหน้า HR ไม่ถูกทับ)
--    · แอปเวอร์ชันเก่าที่ยังไม่รู้จักตารางนี้ ทำงานได้เหมือนเดิมทุกอย่าง
--      (โค้ดใหม่ถ้าอ่านตารางนี้ไม่ได้ จะถอยไปใช้การจับคำแบบเดิมอัตโนมัติ)
--
--  รันบน Supabase: SQL Editor → วางทั้งไฟล์ → Run
-- ============================================================

-- ---------- [1] ตารางตำแหน่งพนักงาน ----------
create table if not exists public.emp_positions (
  name         text primary key,
  sort         int     not null default 100,
  active       boolean not null default true,
  mgr_task     boolean not null default false,
  review_task  boolean not null default false,
  teach_ojt    boolean not null default false,
  confirm_ojt  boolean not null default false,
  note         text,
  updated_at   timestamptz default now(),
  updated_by   text
);

alter table public.emp_positions enable row level security;

do $$
begin
  if not exists (select 1 from pg_policies
                  where schemaname='public' and tablename='emp_positions' and policyname='emp_positions_all') then
    create policy emp_positions_all on public.emp_positions for all using (true) with check (true);
  end if;
end $$;

-- ---------- [2] สำรองตำแหน่งเดิมก่อนเปลี่ยนชื่อ ----------
--   ตารางนี้เก็บไว้เฉย ๆ ไม่มีใครอ่าน ใช้ย้อนกลับได้ถ้าเปลี่ยนใจ
create table if not exists public.employees_position_bak_20261205 as
  select emp_id, position, now() as backed_up_at from public.employees;

-- ---------- [3] ตำแหน่งตั้งต้น + สิทธิ์ ----------
insert into public.emp_positions (name, sort, mgr_task, review_task, teach_ojt, confirm_ojt, note) values
  ('ผู้จัดการ',            1, true,  true,  true,  true,  'ผู้จัดการร้าน — สิทธิ์เต็ม'),
  ('รักษาการผู้จัดการ',    2, true,  true,  true,  true,  'ทำแทน ผจก. ได้ทุกเรื่องของงาน · ไม่กระทบเงินเดือน/นับวัน'),
  ('ผู้ช่วยผู้จัดการ',      3, true,  true,  true,  false, 'รับงาน ผจก. แทนวันที่ ผจก. หยุด · สอนงานได้ แต่ยืนยันผลไม่ได้'),
  ('ผู้ช่วยฝึกหัด',        4, false, false, true,  false, 'ยังไม่รับงาน ผจก. — ถ้าเป็นหัวหน้าผลัดของวันนั้นจะได้รับเอง'),
  ('หัวหน้าผลัด',          5, true,  true,  true,  false, 'คุมหน้าร้านในผลัด — รับงาน ผจก. แทนได้'),
  ('พนักงานร้าน',          9, false, false, false, false, 'ตำแหน่งทั่วไป'),
  ('เจ้าของร้าน',          0, true,  true,  true,  true,  'เจ้าของ/สำนักงาน')
on conflict (name) do nothing;

-- ---------- [4] เปลี่ยนชื่อตำแหน่งเดิมให้ตรงกับรายการใหม่ ----------
--   มีผลแค่ชื่อที่แสดง สิทธิ์เดิมของทุกคนไม่เปลี่ยน (is_manager ไม่ถูกแตะ)
update public.employees set position = 'ผู้จัดการ'       where position = 'ผู้จัดการร้าน';
update public.employees set position = 'ผู้ช่วยผู้จัดการ' where position = 'ผู้ช่วยผู้จัดการร้าน';
update public.employees set position = 'ผู้จัดการ'       where position = 'ผู้จัดการสาขา';

-- ตำแหน่งอื่นที่เคยพิมพ์ไว้เองแต่ยังไม่มีในรายการ → ใส่เพิ่มให้ ไม่ต้องมานั่งพิมพ์ใหม่
insert into public.emp_positions (name, sort, note)
  select distinct trim(e.position), 50, 'เพิ่มอัตโนมัติจากข้อมูลที่เคยกรอกไว้'
    from public.employees e
   where coalesce(trim(e.position),'') <> ''
     and not exists (select 1 from public.emp_positions p where p.name = trim(e.position))
on conflict (name) do nothing;

-- ---------- [5] ตรวจผลหลังรัน ----------
select 'emp_positions.sql done' as result,
  (select count(*) from public.emp_positions) as ตำแหน่งในระบบ,
  (select count(*) from public.employees where coalesce(trim(position),'') <> '') as พนักงานที่มีตำแหน่ง,
  (select count(*) from public.employees where position in ('ผู้จัดการร้าน','ผู้ช่วยผู้จัดการร้าน')) as ชื่อเก่าที่เหลือ;

select name, sort, active, mgr_task, review_task, teach_ojt, confirm_ojt, note
  from public.emp_positions order by sort, name;

select coalesce(nullif(trim(position),''),'(ยังไม่ตั้ง)') as ตำแหน่ง,
       count(*) as จำนวนคน,
       string_agg(coalesce(nickname,name), ', ' order by emp_id) as ใครบ้าง
  from public.employees
 where active = true
 group by 1 order by 2 desc;

-- ============================================================
-- วิธีถอนกลับ
-- ============================================================
-- -- คืนชื่อตำแหน่งเดิมทุกคนจากตารางสำรอง
-- update public.employees e set position = b.position
--   from public.employees_position_bak_20261205 b where b.emp_id = e.emp_id;
--
-- -- ลบตารางตำแหน่ง (แอปจะถอยไปใช้การจับคำแบบเดิมอัตโนมัติ)
-- drop table if exists public.emp_positions;
--
-- -- ลบตารางสำรองเมื่อมั่นใจแล้ว
-- drop table if exists public.employees_position_bak_20261205;
