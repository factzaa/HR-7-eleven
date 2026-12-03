-- ============================================================
-- 7-Eleven HR — QA สินค้า: เพิ่ม "สาขา" ให้โฟลเดอร์ + แยกใบที่สาขาปนกัน
--                                                        ★ 3 ธ.ค. 69 (รอบที่ 2)
--
--  ทำไมต้องมี
--    qa_folders เดิมไม่มีคอลัมน์สาขา โฟลเดอร์หนึ่งใบจึงเป็นของกลางทุกสาขา
--    พนักงานสาขาหนึ่งบันทึกของลงใบของอีกสาขาได้ และเปิดใบแล้วเห็นของกันและกัน
--    (v332 กันการ "มองเห็น" ไปแล้วที่ชั้นแอป ไฟล์นี้แก้ที่ต้นเหตุคือตัวข้อมูล)
--
--  ไฟล์นี้ทำอะไร
--    [0] สำรองตาราง QA ทั้งสามไว้ก่อน (รันซ้ำไม่ทับของเก่า)
--    [1] เพิ่มคอลัมน์ branch_id ให้ qa_folders
--    [2] เติมสาขาให้ใบที่สินค้าข้างในอยู่สาขาเดียว
--    [3] ใบที่ยังไม่มีสินค้า เติมจากสาขาของผู้รับผิดชอบ
--    [4] ใบที่สาขาปนกัน แยกออกเป็นคนละใบต่อสาขา ย้ายสินค้าตามไปด้วย
--    [5] ตรวจผลหลังรัน
--
--  ปลอดภัยกับคนที่กำลังใช้งานอยู่
--    · ไม่ลบข้อมูลใด ๆ · ไม่แตะสถานะสินค้า · ไม่แตะรูป
--    · สินค้าที่ย้ายใบ ยังเป็นแถวเดิม id เดิม ประวัติครบ
--    · รันซ้ำได้ ไม่สร้างใบซ้ำ (เช็ก branch_id ก่อนทุกขั้น)
--
--  รันบน Supabase: SQL Editor → วางทั้งไฟล์ → Run
-- ============================================================

-- ---------- [0] สำรองก่อน ----------
create table if not exists public.qa_folders_bak_2569_12_03           as select * from public.qa_folders;
create table if not exists public.qa_items_bak_2569_12_03             as select * from public.qa_items;
create table if not exists public.qa_folder_assignees_bak_2569_12_03  as select * from public.qa_folder_assignees;

-- ---------- [1] เพิ่มคอลัมน์สาขา ----------
alter table public.qa_folders add column if not exists branch_id text;
create index if not exists idx_qa_folders_branch on public.qa_folders (branch_id);

-- ---------- [2] ใบที่สินค้าอยู่สาขาเดียว → เติมสาขานั้น ----------
update public.qa_folders f
   set branch_id = s.br
  from (
    select folder_id, min(branch_id) as br
      from public.qa_items
     where branch_id is not null and branch_id <> ''
     group by folder_id
    having count(distinct branch_id) = 1
  ) s
 where f.id = s.folder_id
   and coalesce(f.branch_id,'') = '';

-- ---------- [3] ใบที่ยังไม่มีสินค้า → เติมจากสาขาของผู้รับผิดชอบ ----------
update public.qa_folders f
   set branch_id = s.br
  from (
    select folder_id, min(branch_id) as br
      from public.qa_folder_assignees
     where branch_id is not null and branch_id <> ''
     group by folder_id
    having count(distinct branch_id) = 1
  ) s
 where f.id = s.folder_id
   and coalesce(f.branch_id,'') = '';

-- ---------- [4] ใบที่สาขาปนกัน → แยกเป็นคนละใบต่อสาขา ----------
--   สาขาที่ "อยู่ต่อในใบเดิม" = สาขาที่มีผู้รับผิดชอบมากที่สุด
--   ถ้าไม่มีผู้รับผิดชอบเลย ใช้สาขาที่มีสินค้ามากที่สุดแทน
--   สาขาที่เหลือ แยกออกเป็นใบใหม่ ชื่อเดิม + วงเล็บชื่อสาขา แล้วย้ายสินค้าตามไป
do $$
declare
  f        record;
  b        record;
  keep_br  text;
  new_id   bigint;
  br_name  text;
  n_moved  int;
begin
  for f in
    select i.folder_id as id
      from public.qa_items i
     where i.branch_id is not null and i.branch_id <> ''
     group by i.folder_id
    having count(distinct i.branch_id) > 1
  loop
    -- สาขาที่อยู่ต่อในใบเดิม
    select a.branch_id into keep_br
      from public.qa_folder_assignees a
     where a.folder_id = f.id and a.branch_id is not null and a.branch_id <> ''
     group by a.branch_id
     order by count(*) desc, a.branch_id
     limit 1;

    if keep_br is null then
      select i.branch_id into keep_br
        from public.qa_items i
       where i.folder_id = f.id and i.branch_id is not null and i.branch_id <> ''
       group by i.branch_id
       order by count(*) desc, i.branch_id
       limit 1;
    end if;

    update public.qa_folders set branch_id = keep_br where id = f.id;

    -- สาขาอื่น ๆ แยกใบ
    for b in
      select distinct i.branch_id as br
        from public.qa_items i
       where i.folder_id = f.id
         and i.branch_id is not null and i.branch_id <> ''
         and i.branch_id <> keep_br
    loop
      select name into br_name from public.branches where branch_id = b.br;
      br_name := coalesce(nullif(btrim(br_name),''), b.br);

      insert into public.qa_folders (title, target_month, note, created_by, active, branch_id)
      select left(o.title || ' (' || br_name || ')', 200), o.target_month, o.note,
             coalesce(o.created_by,'ระบบ'), true, b.br
        from public.qa_folders o
       where o.id = f.id
      returning id into new_id;

      update public.qa_items set folder_id = new_id
       where folder_id = f.id and branch_id = b.br;
      get diagnostics n_moved = row_count;

      -- ผู้รับผิดชอบใบใหม่ = คนที่เคยบันทึกสินค้าในใบนั้นจริง
      insert into public.qa_folder_assignees (folder_id, emp_id, branch_id)
      select distinct new_id, i.emp_id, b.br
        from public.qa_items i
       where i.folder_id = new_id and i.emp_id is not null and i.emp_id <> ''
      on conflict (folder_id, emp_id) do nothing;

      -- ผู้รับผิดชอบเดิมที่เป็นคนสาขานี้ ย้ายตามใบไปด้วย
      update public.qa_folder_assignees
         set folder_id = new_id
       where folder_id = f.id and branch_id = b.br
         and not exists (
           select 1 from public.qa_folder_assignees x
            where x.folder_id = new_id and x.emp_id = public.qa_folder_assignees.emp_id);

      raise notice 'แยกใบ % → ใบใหม่ % สาขา % (ย้ายสินค้า % รายการ)', f.id, new_id, b.br, n_moved;
    end loop;
  end loop;
end $$;

-- ---------- [5] ตรวจผลหลังรัน ----------
select 'qa_branch.sql done' as result,
  (select count(*) from public.qa_folders where active)                                as โฟลเดอร์ทั้งหมด,
  (select count(*) from public.qa_folders where active and coalesce(branch_id,'')<>'') as ใบที่มีสาขาแล้ว,
  (select count(*) from public.qa_folders where active and coalesce(branch_id,'')='')  as ใบที่ยังไม่มีสาขา,
  (select count(*) from public.qa_items)                                               as สินค้าทั้งหมด,
  (select count(*) from (
      select i.folder_id from public.qa_items i
       where i.branch_id is not null and i.branch_id <> ''
       group by i.folder_id having count(distinct i.branch_id) > 1) x)                 as ใบที่ยังปนกัน;

-- ใบที่ยังไม่มีสาขา (ถ้ามี = ใบเปล่าที่ไม่มีทั้งสินค้าและผู้รับผิดชอบ — ตั้งสาขาเองได้ในหน้า HR)
select id, title, target_month, created_by, created_at
  from public.qa_folders
 where active and coalesce(branch_id,'') = ''
 order by created_at desc;
