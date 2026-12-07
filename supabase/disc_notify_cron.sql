-- ============================================================
-- 7-Eleven HR — ตั้งเวลาแจ้งวาระวินัยเข้ากลุ่ม ผจก. (LINE)
--                                                        ★ 7 ธ.ค. 69
--
--  ต้องทำก่อน
--    1) ดีพลอยฟังก์ชันขึ้น Supabase:
--         supabase functions deploy disc-notify --no-verify-jwt
--       (ใช้ LINE_CHANNEL_TOKEN ตัวเดิมที่ตั้งไว้แล้ว ไม่ต้องเพิ่ม secret ใหม่)
--    2) เปิด extension: Dashboard > Database > Extensions > pg_cron และ pg_net
--    3) ตั้งกลุ่ม ผจก. (ถ้ายังไม่ได้ตั้ง):
--         insert into public.app_settings(key,value) values ('mgr_group_id','<group id>')
--         on conflict (key) do update set value = excluded.value;
--       ถ้าไม่ตั้ง ฟังก์ชันจะหาจาก line_groups ที่ label มีคำว่า "ผจก" ให้เอง
--
--  พฤติกรรม
--    · ส่งวันละครั้ง 08:47 เวลาไทย — ก่อนกะเช้าเริ่มลงงาน
--      (เลี่ยงนาทีตรงชั่วโมง เพราะงานตั้งเวลาส่วนใหญ่กองกันที่นาที 0 แล้วถูกหน่วง)
--    · ไม่มีวาระค้าง = ไม่ส่งเลย ไม่รบกวนกลุ่ม
--    · กันส่งซ้ำวันเดียวกันด้วย app_settings key='disc_notify_last'
--    · ยังไม่ตั้ง disc_count_from = กติกาใหม่ยังไม่เปิด → ฟังก์ชันไม่ส่งอะไร
--
--  ทดสอบก่อนเปิดใช้จริง (ไม่ส่งเข้ากลุ่ม)
--    curl -X POST https://vppvctftfgchweonxycb.supabase.co/functions/v1/disc-notify \
--         -H 'Content-Type: application/json' -d '{"dry":true}'
--
--  รันบน Supabase: SQL Editor → วางทั้งไฟล์ → Run
-- ============================================================

-- ลบตัวตั้งเวลาเดิมถ้ามี (ไม่ error ถ้าไม่มี)
select cron.unschedule(jobid) from cron.job where jobname in ('disc-notify-daily');

select cron.schedule(
  'disc-notify-daily',
  '47 1 * * *',                           -- 01:47 UTC = 08:47 เวลาไทย
  $$
  select net.http_post(
    url     := 'https://vppvctftfgchweonxycb.supabase.co/functions/v1/disc-notify',
    headers := jsonb_build_object('Content-Type','application/json'),
    body    := '{}'::jsonb
  );
  $$
);

-- ---------- ตรวจผล ----------
select jobid, jobname, schedule, active from cron.job where jobname = 'disc-notify-daily';

-- วันที่ส่งล่าสุด (ฟังก์ชันเขียนเองหลังส่งสำเร็จ)
select key, value from public.app_settings where key in ('disc_notify_last','mgr_group_id');

-- ============================================================
-- คำสั่งที่ใช้บ่อย
-- ============================================================
-- ยกเลิกการแจ้งเตือน:   select cron.unschedule('disc-notify-daily');
-- เปลี่ยนเวลาเป็น 09:17 น.: ลบแล้วตั้งใหม่ด้วย '17 2 * * *'
-- สั่งส่งเดี๋ยวนี้ (ข้ามด่านกันส่งซ้ำ):
--   select net.http_post(
--     url     := 'https://vppvctftfgchweonxycb.supabase.co/functions/v1/disc-notify',
--     headers := jsonb_build_object('Content-Type','application/json'),
--     body    := '{"force":true}'::jsonb);
