-- ============================================================
-- 7-Eleven HR — ตั้งเวลาแจ้งวาระวินัยเข้ากลุ่ม ผจก. (LINE)
--                                                        ★ 7 ธ.ค. 69
--
--  ★ เรื่องความปลอดภัย — อ่านก่อน
--    ฟังก์ชันนี้คืนข้อมูลบุคคล (ชื่อ สาขา เรื่องวินัย วันที่ URL รูป) และส่งข้อความเข้า LINE
--    URL ของฟังก์ชันไม่ใช่ความลับ เพราะรหัสโปรเจกต์อยู่ใน shared/config.js บนรีโปสาธารณะ
--    จึง "ห้ามดีพลอยด้วย --no-verify-jwt" ไม่งั้นใครก็ยิงได้ ทั้งดึงข้อมูลและสแปมกลุ่ม
--
--  ต้องทำก่อน
--    1) ดีพลอยฟังก์ชัน (ไม่ใส่ --no-verify-jwt):
--         supabase functions deploy disc-notify
--       (ใช้ LINE_CHANNEL_TOKEN ตัวเดิมที่ตั้งไว้แล้ว)
--    2) แนะนำให้ตั้ง secret อีกชั้น เพราะ anon key เป็นค่าสาธารณะ JWT จึงเป็นแค่ด่านแรก:
--         supabase secrets set CRON_SECRET='<สุ่มมาอย่างน้อย 24 ตัวอักษร>'
--       ตั้งแล้วฟังก์ชันจะบังคับให้ทุกการเรียกแนบ header x-cron-secret ให้ตรง
--    3) เปิด extension: Dashboard > Database > Extensions > pg_cron และ pg_net
--    4) ตั้งกลุ่ม ผจก. (ถ้ายังไม่ได้ตั้ง):
--         insert into public.app_settings(key,value) values ('mgr_group_id','<group id>')
--         on conflict (key) do update set value = excluded.value;
--       ไม่ตั้ง → ฟังก์ชันหาจาก line_groups ที่ label มีคำว่า "ผจก" ให้เอง
--       หาไม่เจอ → ตอบกลับว่าหากลุ่มไม่ได้ ไม่ส่งผิดกลุ่ม
--
--  พฤติกรรม
--    · ส่งวันละครั้ง 08:47 เวลาไทย — ก่อนกะเช้าเริ่มลงงาน
--      (เลี่ยงนาทีตรงชั่วโมง เพราะงานตั้งเวลาส่วนใหญ่กองกันที่นาที 0 แล้วถูกหน่วง)
--    · ไม่มีวาระค้าง = ไม่ส่งเลย ไม่รบกวนกลุ่ม
--    · กันส่งซ้ำวันเดียวกันด้วย app_settings key='disc_notify_last'
--    · ยังไม่ตั้ง disc_count_from = กติกาใหม่ยังไม่เปิด → ฟังก์ชันไม่ส่งอะไร
--    · ส่งได้แต่กลุ่ม ผจก. ที่ตั้งไว้ — ไม่รับกลุ่มปลายทางจากผู้เรียก
--
--  รันบน Supabase: SQL Editor → แทนค่าใน << >> → วางทั้งไฟล์ → Run
-- ============================================================

-- ============================================================
-- ขั้นที่ 0 — ทดสอบก่อน (ไม่ส่งเข้ากลุ่ม LINE · อ่านข้อมูลเท่านั้น)
--   รันในหน้า SQL Editor ได้เลย ไม่ต้องใช้ curl
--   แทน <<ANON_KEY>> ด้วยค่า anonKey ใน shared/config.js
--   ถ้าตั้ง CRON_SECRET ไว้ ให้เพิ่ม 'x-cron-secret','<<CRON_SECRET>>' ต่อท้าย jsonb_build_object
-- ============================================================
-- 0.1 ยิงแบบ dry
-- select net.http_post(
--   url     := 'https://vppvctftfgchweonxycb.supabase.co/functions/v1/disc-notify',
--   headers := jsonb_build_object('Content-Type','application/json',
--                'Authorization','Bearer <<ANON_KEY>>'),
--   body    := '{"dry":true}'::jsonb
-- ) as request_id;

-- 0.2 รอ 3-5 วินาที แล้วรันบล็อกนี้เพื่ออ่านผล
-- select status_code,
--        (content::jsonb ->> 'count')   as วาระ,
--        (content::jsonb ->> 'overdue') as เกินกำหนด,
--        (content::jsonb ->> 'to')      as กลุ่ม,
--        (content::jsonb ->> 'error')   as ปัญหา,
--        (content::jsonb ->  'cases')   as รายชื่อ
--   from net._http_response
--  order by id desc limit 1;
--
--   อ่านค่าอย่างไร
--     status_code 200 + วาระ = ตัวเลข  → ใช้ได้ ไปขั้นที่ 1 ต่อ
--     ปัญหา = unauthorized            → CRON_SECRET ไม่ตรง (หรือยังไม่ได้ใส่ header)
--     ปัญหา = no manager group        → ยังไม่ได้ตั้ง mgr_group_id (ดูข้อ 4 ด้านบน)
--     skipped = not_started           → ยังไม่ได้ตั้ง disc_count_from
--     วาระ = 0                        → ไม่มีวาระค้าง ของจริงจะไม่ส่งเลย

-- ลบตัวตั้งเวลาเดิมถ้ามี (ไม่ error ถ้าไม่มี)
select cron.unschedule(jobid) from cron.job where jobname in ('disc-notify-daily');

-- ★ ก่อนรัน: แทน <<ANON_KEY>> (คัดลอกจาก shared/config.js ค่า anonKey)
--   และ <<CRON_SECRET>> (ค่าเดียวกับที่ตั้งใน secrets · ถ้าไม่ได้ตั้ง ให้ลบบรรทัดนั้นทิ้ง)
--   ค่าจริงจะไปอยู่ในตาราง cron.job ในฐานข้อมูล ไม่ได้ขึ้น GitHub
--   ไฟล์นี้เก็บแต่ตัวแทน จึงอัปขึ้นรีโปได้ปลอดภัย
select cron.schedule(
  'disc-notify-daily',
  '47 1 * * *',                           -- 01:47 UTC = 08:47 เวลาไทย
  $$
  select net.http_post(
    url     := 'https://vppvctftfgchweonxycb.supabase.co/functions/v1/disc-notify',
    headers := jsonb_build_object(
                 'Content-Type',  'application/json',
                 'Authorization', 'Bearer <<ANON_KEY>>',
                 'x-cron-secret', '<<CRON_SECRET>>'
               ),
    body    := '{}'::jsonb
  );
  $$
);

-- ---------- ตรวจผล ----------
select jobid, jobname, schedule, active from cron.job where jobname = 'disc-notify-daily';

-- วันที่ส่งล่าสุด (ฟังก์ชันเขียนเองหลังส่งสำเร็จ) + กลุ่มที่ตั้งไว้
select key, value from public.app_settings where key in ('disc_notify_last','mgr_group_id');

-- ============================================================
-- ทดสอบก่อนเปิดใช้จริง (ไม่ส่งเข้ากลุ่ม — คืนผลเป็น JSON)
-- ============================================================
-- curl -X POST https://vppvctftfgchweonxycb.supabase.co/functions/v1/disc-notify \
--      -H 'Content-Type: application/json' \
--      -H 'Authorization: Bearer <anon key>' \
--      -H 'x-cron-secret: <CRON_SECRET>' \
--      -d '{"dry":true}'

-- ============================================================
-- คำสั่งที่ใช้บ่อย
-- ============================================================
-- ยกเลิกการแจ้งเตือน:    select cron.unschedule('disc-notify-daily');
-- เปลี่ยนเวลาเป็น 09:17:  ลบแล้วตั้งใหม่ด้วย '17 2 * * *'
-- สั่งส่งเดี๋ยวนี้ (ข้ามด่านกันส่งซ้ำ) — ใส่หัวข้อชุดเดียวกับใน cron ด้านบน:
--   select net.http_post(
--     url     := 'https://vppvctftfgchweonxycb.supabase.co/functions/v1/disc-notify',
--     headers := jsonb_build_object('Content-Type','application/json',
--                  'Authorization','Bearer <<ANON_KEY>>','x-cron-secret','<<CRON_SECRET>>'),
--     body    := '{"force":true}'::jsonb);
