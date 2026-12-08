// ============================================================
// 7-Eleven HR — tts-build
// ให้ Gemini อ่านสคริปต์เสียงปฐมนิเทศออกมาเป็นไฟล์เสียง
//
//   action = 'voices'  คืนรายชื่อเสียงที่แนะนำ (ไม่เรียก Gemini ไม่เสียเงิน)
//   action = 'sample'  อ่านข้อความสั้น ๆ คืน base64 ให้ฟังทดลอง (ไม่เก็บไฟล์)
//   action = 'track'   อ่านสคริปต์ 1 ตอน แล้วอัปขึ้น Storage + บันทึกลงตาราง
//
//   ยืนยันตัวตนด้วยรหัสสำนักงานผ่าน rpc hr_check_password เหมือน hr-assistant
//   ไม่มีการเก็บรหัสไว้ในฟังก์ชันนี้
//
//   ★ ต้องมี secret: GEMINI_API_KEY (มีอยู่แล้ว) · SUPABASE_URL · SUPABASE_SERVICE_ROLE_KEY
//   ★ ตั้งค่าเพิ่มได้: GEMINI_TTS_MODEL (ค่าเริ่มต้น gemini-3.8-flash-tts)
// ============================================================
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const SB_URL = Deno.env.get("SUPABASE_URL")!;
const SB_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const GKEY = Deno.env.get("GEMINI_API_KEY") || "";
const MODEL = Deno.env.get("GEMINI_TTS_MODEL") || "gemini-3.8-flash-tts";
const BUCKET = "training-audio";

const sb = createClient(SB_URL, SB_KEY, { auth: { persistSession: false } });

// ★ ต้องมี authorization ด้วย ไม่งั้นเบราว์เซอร์ preflight ไม่ผ่าน
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (o: unknown, s = 200) =>
  new Response(JSON.stringify(o), { status: s, headers: { ...CORS, "content-type": "application/json" } });

// เสียงที่เหมาะกับการบรรยายคู่มือ — เลือกจากรายการเสียงสำเร็จรูปของ Gemini
const VOICES = [
  { name: "Charon",        th: "ชารอน",      note: "น้ำเสียงให้ข้อมูล เป็นกลาง เหมาะกับคู่มือ" },
  { name: "Schedar",       th: "เชดาร์",     note: "เรียบ สม่ำเสมอ ฟังนาน ๆ ไม่ล้า" },
  { name: "Sulafat",       th: "ซูลาฟัต",    note: "อบอุ่น เหมาะกับตอนต้อนรับ" },
  { name: "Vindemiatrix",  th: "วินเดมิอาทริกซ์", note: "นุ่ม สุภาพ" },
  { name: "Rasalgethi",    th: "ราซาลเกตี",  note: "ให้ข้อมูล น้ำหนักแน่น เหมาะกับตอนกติกา" },
  { name: "Achird",        th: "อาเคิร์ด",   note: "เป็นมิตร เหมือนพี่สอนน้อง" },
  { name: "Kore",          th: "โคเร",       note: "หนักแน่น เหมาะกับตอนจรรยาบรรณ" },
  { name: "Iapetus",       th: "ไอแอพิทัส",  note: "ชัดถ้อยชัดคำ" },
];

const STYLE_DEF =
  "อ่านเป็นภาษาไทยด้วยน้ำเสียงสุภาพ เป็นมิตร และช้ากว่าปกติเล็กน้อย " +
  "เหมือนรุ่นพี่ที่ร้านกำลังปฐมนิเทศพนักงานใหม่ในวันแรก " +
  "เว้นจังหวะทุกครั้งที่ขึ้นย่อหน้าใหม่ ออกเสียงตัวเลขและตัวย่อให้ชัด ไม่ต้องใส่อารมณ์โฆษณา";

/** หาไบต์เสียงจาก JSON ที่ Gemini ตอบกลับ — รองรับหลายรูปแบบ เผื่อ API เปลี่ยนรูป */
function findAudio(o: unknown): { b64: string; mime: string } | null {
  let best: { b64: string; mime: string } | null = null;
  const walk = (n: unknown) => {
    if (!n || typeof n !== "object") return;
    if (Array.isArray(n)) { n.forEach(walk); return; }
    const r = n as Record<string, unknown>;
    const mime = String(r.mime_type || r.mimeType || "");
    const d = r.data;
    if (typeof d === "string" && d.length > 256 && (!best || d.length > best.b64.length)) {
      if (!mime || /audio|wav|l16|pcm/i.test(mime)) best = { b64: d, mime: mime || "audio/wav" };
    }
    // รูปแบบเดิมของ generateContent: parts[].inlineData.data
    for (const k of Object.keys(r)) walk(r[k]);
  };
  walk(o);
  return best;
}

/** ใส่หัวไฟล์ WAV ให้ PCM ดิบ (ใช้เฉพาะกรณีโมเดลคืน audio/l16 แบบไม่มีหัวไฟล์) */
function wavHeader(pcm: Uint8Array, rate = 24000): Uint8Array {
  const out = new Uint8Array(44 + pcm.length);
  const dv = new DataView(out.buffer);
  const s = (off: number, t: string) => { for (let i = 0; i < t.length; i++) out[off + i] = t.charCodeAt(i); };
  s(0, "RIFF"); dv.setUint32(4, 36 + pcm.length, true); s(8, "WAVEfmt ");
  dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
  dv.setUint32(24, rate, true); dv.setUint32(28, rate * 2, true);
  dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
  s(36, "data"); dv.setUint32(40, pcm.length, true);
  out.set(pcm, 44);
  return out;
}

const b64ToBytes = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
const bytesToB64 = (u: Uint8Array) => {
  let s = "";
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
};

async function speak(text: string, voice: string, style: string) {
  const body = {
    model: MODEL,
    input: [{
      type: "user_input",
      content: [{ type: "text", text, annotations: [{ type: "speech_metadata", style }] }],
    }],
    response_format: { type: "audio", mime_type: "audio/wav", sample_rate: 24000 },
    generation_config: { speech_config: [{ voice }] },
  };
  const r = await fetch("https://generativelanguage.googleapis.com/v1beta/interactions", {
    method: "POST",
    headers: { "content-type": "application/json", "x-goog-api-key": GKEY },
    body: JSON.stringify(body),
  });
  const txt = await r.text();
  if (!r.ok) throw new Error(`gemini ${r.status}: ${txt.slice(0, 400)}`);
  let j: unknown;
  try { j = JSON.parse(txt); } catch { throw new Error("อ่านคำตอบจาก Gemini ไม่ได้"); }
  const got = findAudio(j);
  if (!got) throw new Error(`ไม่พบข้อมูลเสียงในคำตอบ: ${txt.slice(0, 300)}`);
  let bytes = b64ToBytes(got.b64);
  // ถ้าได้ PCM ดิบ (ไม่ขึ้นต้นด้วย RIFF) ให้ใส่หัวไฟล์ WAV เอง
  if (!(bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46)) {
    bytes = wavHeader(bytes, 24000);
  }
  return bytes;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  try {
    const body = await req.json().catch(() => ({}));
    const action = String(body.action || "sample");

    if (action === "voices") return json({ ok: true, model: MODEL, voices: VOICES });

    // ── ยืนยันตัวตนด้วยรหัสสำนักงาน
    const { data: ok, error: aerr } = await sb.rpc("hr_check_password", {
      p_password: String(body.password || ""),
    });
    if (aerr) return json({ ok: false, error: `ตรวจรหัสไม่ได้: ${aerr.message}` }, 500);
    if (!ok) return json({ ok: false, error: "รหัสไม่ถูกต้อง" }, 401);
    if (!GKEY) return json({ ok: false, error: "ยังไม่ได้ตั้งค่า GEMINI_API_KEY" }, 500);

    const voice = String(body.voice || "Charon");
    const style = String(body.style || STYLE_DEF);

    // ── ทดลองเสียงสั้น ๆ ไม่เก็บไฟล์
    if (action === "sample") {
      const text = String(body.text || "").trim() ||
        "สวัสดีครับ ยินดีต้อนรับสู่ทีมงานร้านเซเว่น อีเลฟเว่น ของเรา\n\n" +
        "เสียงที่คุณกำลังฟังอยู่นี้ คือการปฐมนิเทศก่อนเริ่มงานวันแรก\n\n" +
        "ก่อนรับผลัด ต้องร่วมตรวจนับเงินสดในเครื่องขาย พร้อมกับผู้ช่วยผู้จัดการร้านทุกครั้ง " +
        "การทำชิฟต์ เซอร์เวย์ ก็เช่นกัน ห้ามนับคนเดียว";
      if (text.length > 6000) return json({ ok: false, error: "ข้อความทดลองยาวเกินไป" }, 400);
      const bytes = await speak(text, voice, style);
      return json({ ok: true, voice, model: MODEL, bytes: bytes.length, mime: "audio/wav", audio: bytesToB64(bytes) });
    }

    // ── สร้างไฟล์ของตอนใดตอนหนึ่ง แล้วเก็บลง Storage
    if (action === "track") {
      const no = parseInt(String(body.track_no || "0"), 10);
      if (!no) return json({ ok: false, error: "ไม่ได้ระบุ track_no" }, 400);

      const { data: row, error: rerr } = await sb
        .from("training_audio").select("*").eq("track_no", no).maybeSingle();
      if (rerr) return json({ ok: false, error: rerr.message }, 500);
      if (!row) return json({ ok: false, error: `ยังไม่มีตอนที่ ${no} ในตาราง training_audio` }, 404);

      const text = String(body.text || row.script || "").trim();
      if (!text) return json({ ok: false, error: `ตอนที่ ${no} ยังไม่มีสคริปต์` }, 400);

      const bytes = await speak(text, voice, style);
      const path = `track-${String(no).padStart(2, "0")}.wav`;
      const up = await sb.storage.from(BUCKET)
        .upload(path, bytes, { contentType: "audio/wav", upsert: true });
      if (up.error) return json({ ok: false, error: `อัปไฟล์ไม่สำเร็จ: ${up.error.message}` }, 500);

      // WAV 24kHz 16-bit mono = 48,000 ไบต์ต่อวินาที
      const secs = Math.round((bytes.length - 44) / 48000);
      await sb.from("training_audio").update({
        file_path: path, bytes: bytes.length, duration_sec: secs,
        voice, model: MODEL, built_at: new Date().toISOString(),
      }).eq("track_no", no);

      return json({ ok: true, track_no: no, path, bytes: bytes.length, duration_sec: secs, voice, model: MODEL });
    }

    return json({ ok: false, error: `ไม่รู้จัก action: ${action}` }, 400);
  } catch (e) {
    return json({ ok: false, error: String((e as Error)?.message || e) }, 500);
  }
});
