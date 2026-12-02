-- ============================================================
-- 7-Eleven HR — แก้ "ข้อความไลน์" ในฐานข้อมูล แล้วแยกยอดขายใหม่
-- (กรณีพนักงานคีย์รายงานยอดขายในกลุ่มไลน์ผิด เช่น วันที่ / ยอดขาย / ลูกค้า)
-- รันบน Supabase: SQL Editor > วาง > Run (รันซ้ำได้ ไม่กระทบข้อมูลเดิม)
-- ============================================================

alter table public.line_messages
  add column if not exists text_orig text,           -- ข้อความเดิมก่อนแก้ครั้งแรก (กดคืนค่าได้)
  add column if not exists edited_at  timestamptz,   -- แก้ล่าสุดเมื่อไร (ว่าง = ยังไม่เคยแก้)
  add column if not exists edited_by  text,          -- ใครแก้
  add column if not exists edit_note  text;          -- เหตุผลที่แก้

-- ใช้ตอนค้นว่ามีข้อความไหนถูกแก้ไว้บ้าง
create index if not exists idx_line_messages_edited
  on public.line_messages (edited_at) where edited_at is not null;

select 'line_msg_edit.sql done' as result;
