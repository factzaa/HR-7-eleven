-- ============================================================
--  ตรวจว่าอะไรกิน Disk IO — อ่านอย่างเดียว ไม่แก้อะไรทั้งสิ้น
--  11 ธ.ค. 2569
--
--  ใช้ตอนไหน: Supabase ขึ้นเตือน "Your project is about to deplete its Disk IO Budget"
--  รันทีละบล็อกก็ได้ หรือกด Run ทั้งไฟล์แล้วเลื่อนดูผลทีละชุด
--  ★ ไฟล์นี้ไม่มีคำสั่งเขียน/ลบ/แก้แม้แต่บรรทัดเดียว
-- ============================================================

-- ---------- [1] ตารางไหนใหญ่สุด ----------
--  ตารางใหญ่ = อ่านทีนึงกินดิสก์เยอะ ถ้ามีอันไหนโตผิดปกติจะเห็นตรงนี้
select t.relname as ตาราง,
       pg_size_pretty(pg_total_relation_size(t.relid)) as ขนาดรวม,
       pg_size_pretty(pg_relation_size(t.relid))       as ขนาดข้อมูล,
       pg_size_pretty(pg_indexes_size(t.relid))        as ขนาดดัชนี,
       t.n_live_tup as จำนวนแถว
from pg_stat_user_tables t
where t.schemaname = 'public'
order by pg_total_relation_size(t.relid) desc
limit 20;

-- ---------- [2] ★ ตารางไหนถูก "ไล่อ่านทั้งตาราง" บ่อย ----------
--  seq_scan สูง + แถวเยอะ = ตัวการกิน IO ตัวจริง (ขาดดัชนี หรือ query ไม่ใช้ดัชนี)
--  อ่านยังไง: ดูคอลัมน์ "แถวที่อ่านแบบไล่ทั้งตาราง" ตัวไหนเป็นหลักล้าน = ต้องแก้
select relname as ตาราง,
       seq_scan  as ไล่อ่านทั้งตารางกี่ครั้ง,
       seq_tup_read as แถวที่อ่านแบบไล่ทั้งตาราง,
       idx_scan  as ใช้ดัชนีกี่ครั้ง,
       n_live_tup as จำนวนแถว,
       case when seq_scan = 0 then null
            else (seq_tup_read / seq_scan) end as เฉลี่ยแถวต่อครั้ง
from pg_stat_user_tables
where schemaname = 'public'
order by seq_tup_read desc
limit 20;

-- ---------- [3] ดัชนีที่สร้างไว้แล้วไม่มีใครใช้ ----------
--  กินพื้นที่ + ทำให้ทุกครั้งที่ insert/update ต้องเขียนดิสก์เพิ่มฟรี ๆ
select relname as ตาราง, indexrelname as ดัชนี,
       idx_scan as ถูกใช้กี่ครั้ง,
       pg_size_pretty(pg_relation_size(indexrelid)) as ขนาด
from pg_stat_user_indexes
where schemaname = 'public' and idx_scan < 50
order by pg_relation_size(indexrelid) desc
limit 20;

-- ---------- [4] คำสั่งที่อ่านดิสก์มากที่สุด ----------
--  shared_blks_read = บล็อกที่ "ต้องไปอ่านจากดิสก์จริง" (ไม่ได้อยู่ในแคช) = ตัวที่กิน IO Budget
--  ถ้าขึ้น error ว่าไม่มี pg_stat_statements ให้ข้ามบล็อกนี้ไป
select left(query, 150) as คำสั่ง,
       calls as เรียกกี่ครั้ง,
       shared_blks_read as บล็อกที่อ่านจากดิสก์,
       pg_size_pretty(shared_blks_read * 8192::bigint) as ปริมาณอ่านจากดิสก์,
       round(total_exec_time::numeric / 1000, 1) as เวลารวมวินาที,
       round(mean_exec_time::numeric, 1) as เฉลี่ยมิลลิวินาที
from pg_stat_statements
order by shared_blks_read desc
limit 20;

-- ---------- [5] คำสั่งที่ใช้เวลารวมมากที่สุด ----------
select left(query, 150) as คำสั่ง,
       calls as เรียกกี่ครั้ง,
       round(total_exec_time::numeric / 1000, 1) as เวลารวมวินาที,
       round(mean_exec_time::numeric, 1) as เฉลี่ยมิลลิวินาที,
       rows as แถวที่คืนรวม
from pg_stat_statements
order by total_exec_time desc
limit 20;

-- ---------- [6] งานตามเวลา (cron) ที่ตั้งไว้ ----------
--  งานที่วิ่งถี่เกินจำเป็นก็กิน IO ตลอดวันโดยไม่มีใครสังเกต
--  ★ ไม่ดึงคอลัมน์ command เพราะอาจมีคีย์ลับอยู่ในนั้น
select jobid, schedule, jobname, active
from cron.job
order by jobid;

-- ---------- [7] งาน cron ที่รันล่าสุด 20 รอบ ----------
select jobid, status, start_time, end_time,
       round(extract(epoch from (end_time - start_time))::numeric, 1) as ใช้เวลาวินาที
from cron.job_run_details
order by start_time desc
limit 20;
