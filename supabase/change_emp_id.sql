-- ============================================================
-- 7-Eleven HR — ฟังก์ชันเปลี่ยน "รหัสพนักงาน" อย่างปลอดภัย  (ฉบับที่ 2)
-- ------------------------------------------------------------
-- ทำไมต้องเขียนใหม่ (2 ม.ค. 70):
--   ฉบับเดิมไล่ชื่อตารางไว้ตายตัว 12 ตาราง (ตอนเขียนมีแค่นั้นจริง ๆ)
--   วันนี้ระบบมีตารางที่อ้างรหัสพนักงานเกิน 80 ตาราง — เงินเดือน เบิกล่วงหน้า
--   พ้นสภาพ เลิกจ้าง OJT ข้อสอบ QA QSSI ไรเดอร์ เชลฟ์ ประกาศ ฯลฯ
--   ผลคือถ้าเปลี่ยนรหัสด้วยฉบับเดิม ข้อมูลในตารางที่ไม่ได้ไล่ไว้จะค้างรหัสเก่า
--   กลายเป็นข้อมูลลอย หาเจ้าของไม่เจอ — ร้ายกว่าเปลี่ยนไม่ได้เสียอีก
--
--   และอาการที่เจอหน้างาน "canceling statement due to statement timeout"
--   มาจากเพดานเวลาของ Supabase (ปกติ 8 วินาที) ซึ่งสั้นเกินไปสำหรับงานที่
--   ต้องไล่อัปเดตหลายสิบตารางในทรานแซกชันเดียว
--
-- ฉบับนี้แก้ทั้งสองเรื่อง:
--   1. ค้นหาคอลัมน์ที่ลงท้ายด้วย emp_id ในทุกตารางจริงของ schema public เอง
--      (ครอบคลุม emp_id, from_emp_id, to_emp_id, reviewer_emp_id ฯลฯ)
--      → เพิ่มตารางใหม่ในอนาคตก็ไม่ต้องกลับมาแก้ไฟล์นี้อีก
--   2. ขยายเพดานเวลาเฉพาะฟังก์ชันนี้เป็น 5 นาที
--   3. คืนรายชื่อตาราง + จำนวนแถวที่ย้าย เอาไว้ตรวจว่าครบจริง
--
-- ยังเป็นทรานแซกชันเดียวเหมือนเดิม — พลาดตรงไหนย้อนกลับทั้งหมด ไม่มีครึ่ง ๆ กลาง ๆ
-- รันบน Supabase: SQL Editor > วาง > Run
-- ============================================================

create or replace function public.change_emp_id(p_old text, p_new text)
returns json
language plpgsql
security definer
set search_path = public
set statement_timeout = '300s'      -- ★ กัน "statement timeout" ตอนไล่หลายสิบตาราง
as $$
declare
  r          record;
  v_cols     text;
  v_sql      text;
  v_n        bigint;
  v_total    bigint := 0;
  v_moved    jsonb  := '[]'::jsonb;
  v_cur      text   := '';   -- ตารางที่กำลังย้าย ไว้บอกจุดที่พังในข้อความ error
begin
  p_new := trim(coalesce(p_new, ''));
  p_old := trim(coalesce(p_old, ''));

  if p_new = '' then return json_build_object('ok', false, 'error', 'กรุณากรอกรหัสใหม่'); end if;
  if p_old = p_new then return json_build_object('ok', false, 'error', 'รหัสเดิมกับรหัสใหม่เหมือนกัน'); end if;
  if not exists (select 1 from public.employees where emp_id = p_old) then
    return json_build_object('ok', false, 'error', 'ไม่พบรหัสพนักงานเดิม'); end if;
  if exists (select 1 from public.employees where emp_id = p_new) then
    return json_build_object('ok', false, 'error', 'รหัส ' || p_new || ' มีพนักงานใช้อยู่แล้ว'); end if;

  -- ------------------------------------------------------------
  -- 1) สร้างแถวพนักงานใหม่ โดยคัดลอก "ทุกคอลัมน์ที่มีอยู่จริง" ณ ตอนรัน
  --    (ฉบับเดิมไล่ชื่อคอลัมน์ไว้ตายตัว พอเพิ่มคอลัมน์ใหม่ค่าจะหายเงียบ ๆ)
  --    ข้ามคอลัมน์ที่ฐานข้อมูลสร้างเอง (generated / identity) เพราะเขียนทับไม่ได้
  -- ------------------------------------------------------------
  select string_agg(
           case when c.column_name = 'emp_id' then quote_literal(p_new)
                when c.column_name = 'updated_at' then 'now()'
                else quote_ident(c.column_name) end,
           ', ' order by c.ordinal_position)
    into v_cols
  from information_schema.columns c
  where c.table_schema = 'public' and c.table_name = 'employees'
    and coalesce(c.is_generated,'NEVER') = 'NEVER'
    and c.identity_generation is null;

  execute format('insert into public.employees select %s from public.employees where emp_id = %L',
                 v_cols, p_old);

  -- ------------------------------------------------------------
  -- 2) ย้ายข้อมูลอ้างอิง "ทุกตารางจริงใน public ที่มีคอลัมน์ลงท้าย emp_id"
  --    เรียงชื่อตารางเพื่อให้ผลลัพธ์อ่านง่ายและลำดับคงที่ทุกครั้ง
  -- ------------------------------------------------------------
  for r in
    select c.table_name, c.column_name
    from information_schema.columns c
    join information_schema.tables t
      on t.table_schema = c.table_schema and t.table_name = c.table_name
    where c.table_schema = 'public'
      and t.table_type = 'BASE TABLE'              -- ข้าม view / materialized view
      and c.table_name <> 'employees'              -- จัดการแยกในข้อ 1 และ 3
      and (c.column_name = 'emp_id' or c.column_name like '%\_emp\_id')
      and c.data_type in ('text','character varying','character')
      and coalesce(c.is_generated,'NEVER') = 'NEVER'
    order by c.table_name, c.column_name
  loop
    -- ★ ห้ามดัก exception ตรงนี้เด็ดขาด
    --   PL/pgSQL ถือว่าบล็อก BEGIN...EXCEPTION เป็นทรานแซกชันย่อย ถ้าดักแล้ว return
    --   ตรงนี้ ฟังก์ชันจะจบแบบ "สำเร็จ" ทั้งที่ย้ายไปได้แค่บางตาราง → ข้อมูลครึ่ง ๆ กลาง ๆ
    --   (ทดสอบแล้วเกิดจริง: activity_log ย้ายไป 5,000 แถว แต่ตอบว่า ok:false)
    --   จึงปล่อยให้ error เด้งไปถึงตัวดักชั้นนอกสุด ซึ่งย้อนกลับทั้งก้อนให้เอง
    v_cur := r.table_name || '.' || r.column_name;
    v_sql := format('update public.%I set %I = %L where %I = %L',
                    r.table_name, r.column_name, p_new, r.column_name, p_old);
    execute v_sql;
    get diagnostics v_n = row_count;
    if v_n > 0 then
      v_total := v_total + v_n;
      v_moved := v_moved || jsonb_build_object('table', r.table_name, 'column', r.column_name, 'rows', v_n);
    end if;
  end loop;

  -- ------------------------------------------------------------
  -- 3) ลบแถวพนักงานเดิม (ถึงตรงนี้ไม่มีตารางไหนอ้างถึงแล้ว)
  -- ------------------------------------------------------------
  delete from public.employees where emp_id = p_old;

  return json_build_object('ok', true, 'old_id', p_old, 'new_id', p_new,
                           'tables', jsonb_array_length(v_moved), 'rows', v_total, 'moved', v_moved);
exception when others then
  -- ★ ตัวดักชั้นนอกสุด: ครอบทั้งฟังก์ชัน จึงย้อนกลับทุกอย่างที่ทำไปแล้วให้อัตโนมัติ
  --   ไม่มีทางเหลือข้อมูลครึ่ง ๆ กลาง ๆ
  return json_build_object('ok', false,
    'error', case when v_cur <> '' then 'ย้ายข้อมูลตาราง ' || v_cur || ' ไม่สำเร็จ: ' || SQLERRM
                  else SQLERRM end,
    'rolled_back', true);
end
$$;

-- ============================================================
-- ตรวจก่อนใช้จริง (ไม่บังคับ แต่แนะนำ)
-- ------------------------------------------------------------
-- ดูว่าฟังก์ชันจะไล่ตารางไหนบ้าง — ควรได้หลายสิบตาราง ไม่ใช่ 12
--
-- select c.table_name, c.column_name
-- from information_schema.columns c
-- join information_schema.tables t
--   on t.table_schema = c.table_schema and t.table_name = c.table_name
-- where c.table_schema = 'public' and t.table_type = 'BASE TABLE'
--   and c.table_name <> 'employees'
--   and (c.column_name = 'emp_id' or c.column_name like '%\_emp\_id')
--   and c.data_type in ('text','character varying','character')
-- order by 1,2;
--
-- ดูว่ารหัสเดิมมีข้อมูลค้างอยู่ตารางไหนบ้าง (รันหลังเปลี่ยนเพื่อยืนยันว่าเหลือ 0)
-- เปลี่ยน '0874767' เป็นรหัสที่ต้องการตรวจ
--
-- do $chk$
-- declare r record; n bigint; begin
--   for r in select c.table_name, c.column_name from information_schema.columns c
--     join information_schema.tables t on t.table_schema=c.table_schema and t.table_name=c.table_name
--     where c.table_schema='public' and t.table_type='BASE TABLE'
--       and (c.column_name='emp_id' or c.column_name like '%\_emp\_id')
--       and c.data_type in ('text','character varying','character')
--     order by 1,2
--   loop
--     execute format('select count(*) from public.%I where %I = %L', r.table_name, r.column_name, '0874767') into n;
--     if n > 0 then raise notice '% . % = % แถว', r.table_name, r.column_name, n; end if;
--   end loop;
-- end $chk$;
-- ============================================================
