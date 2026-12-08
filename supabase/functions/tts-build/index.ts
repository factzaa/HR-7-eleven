// ============================================================
// 7-Eleven HR — tts-build
// ให้ Gemini อ่านสคริปต์เสียงปฐมนิเทศออกมาเป็นไฟล์เสียง
//
//   action = 'voices'  คืนรายชื่อเสียงที่แนะนำ (ไม่เรียก Gemini ไม่เสียเงิน)
//   action = 'sample'  อ่านข้อความสั้น ๆ คืน base64 ให้ฟังทดลอง (ไม่เก็บไฟล์)
//   action = 'parts'   บอกว่าตอนนี้ต้องซอยเป็นกี่ท่อน (ไม่เรียก Gemini ไม่เสียเงิน)
//   action = 'part'    สร้างเสียงเฉพาะท่อนที่ระบุ เก็บไว้ที่ parts/
//   action = 'join'    เอาทุกท่อนมาต่อเป็นไฟล์เดียว เก็บลง Storage + บันทึกลงตาราง
//
//   ★ ทำไมต้องซอยเป็นท่อน
//     หนึ่งคำขอมีเพดานเวลา ตอนที่ยาวเกินราวสามนาทีครึ่งจะสร้างไม่สำเร็จ
//     จึงซอยตามย่อหน้าแล้วสร้างทีละท่อน เสียงต่อกันตรงจุดที่เว้นวรรคอยู่แล้ว
//
//   ยืนยันตัวตนด้วยรหัสสำนักงานผ่าน rpc hr_check_password เหมือน hr-assistant
//   ไม่มีการเก็บรหัสไว้ในฟังก์ชันนี้
//
//   ★ ต้องมี secret: GEMINI_API_KEY (มีอยู่แล้ว) · SUPABASE_URL · SUPABASE_SERVICE_ROLE_KEY
//   ★ ตั้งค่าเพิ่มได้: GEMINI_TTS_MODEL (ค่าเริ่มต้น gemini-3.8-flash-tts)
//                      TTS_PART_CHARS  (ค่าเริ่มต้น 1100 ตัวอักษรต่อท่อน)
// ============================================================
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const SB_URL = Deno.env.get("SUPABASE_URL")!;
const SB_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const GKEY = Deno.env.get("GEMINI_API_KEY") || "";
const MODEL = Deno.env.get("GEMINI_TTS_MODEL") || "gemini-3.8-flash-tts";
const PART_CHARS = Math.max(400, parseInt(Deno.env.get("TTS_PART_CHARS") || "1100", 10));
const BUCKET = "training-audio";
const RATE = 24000;                       // 24 kHz 16-bit mono = 48,000 ไบต์ต่อวินาที
const GAP_MS = 350;                       // เงียบคั่นระหว่างท่อน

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

/** ซอยสคริปต์เป็นท่อนตามย่อหน้า ไม่ตัดกลางประโยค */
function splitParts(script: string, maxChars = PART_CHARS): string[] {
  const paras = String(script).split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  const out: string[] = [];
  let cur = "";
  const push = () => { if (cur.trim()) out.push(cur.trim()); cur = ""; };
  for (const p of paras) {
    if (p.length > maxChars) {
      // ย่อหน้าเดียวยาวเกิน ให้ซอยตามช่องว่างคำ
      push();
      const words = p.split(" ");
      let buf = "";
      for (const w of words) {
        if ((buf + " " + w).trim().length > maxChars) { out.push(buf.trim()); buf = w; }
        else buf = (buf ? buf + " " : "") + w;
      }
      if (buf.trim()) out.push(buf.trim());
      continue;
    }
    if ((cur + "\n\n" + p).trim().length > maxChars) push();
    cur = cur ? cur + "\n\n" + p : p;
  }
  push();
  return out.length ? out : [String(script).trim()];
}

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

/** ใส่หัวไฟล์ WAV ให้ PCM ดิบ */
function wavHeader(pcm: Uint8Array, rate = RATE): Uint8Array {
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

/** ดึงเฉพาะเนื้อ PCM ออกจากไฟล์ WAV (หาก้อน data เอง ไม่เดาว่าหัวไฟล์ยาว 44 ไบต์เสมอ) */
function pcmOf(wav: Uint8Array): Uint8Array {
  const dv = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  const tag = (o: number) => String.fromCharCode(wav[o], wav[o + 1], wav[o + 2], wav[o + 3]);
  if (tag(0) !== "RIFF") return wav;                 // ไม่ใช่ WAV ถือว่าเป็น PCM ดิบอยู่แล้ว
  let off = 12;
  while (off + 8 <= wav.length) {
    const id = tag(off);
    const size = dv.getUint32(off + 4, true);
    if (id === "data") return wav.subarray(off + 8, Math.min(wav.length, off + 8 + size));
    off += 8 + size + (size % 2);
  }
  return wav.subarray(44);
}

const b64ToBytes = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
const bytesToB64 = (u: Uint8Array) => {
  let s = "";
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
};
const partPath = (no: number, i: number) =>
  `parts/track-${String(no).padStart(2, "0")}-${String(i).padStart(2, "0")}.wav`;
const trackPath = (no: number) => `track-${String(no).padStart(2, "0")}.wav`;

async function speak(text: string, voice: string, style: string) {
  const body = {
    model: MODEL,
    input: [{
      type: "user_input",
      content: [{ type: "text", text, annotations: [{ type: "speech_metadata", style }] }],
    }],
    response_format: { type: "audio", mime_type: "audio/wav", sample_rate: RATE },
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
  if (!(bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46)) {
    bytes = wavHeader(bytes, RATE);
  }
  return bytes;
}

async function rowOf(no: number) {
  const { data, error } = await sb
    .from("training_audio").select("*").eq("track_no", no).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error(`ยังไม่มีตอนที่ ${no} ในตาราง training_audio`);
  return data;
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

    const voice = String(body.voice || "Charon");
    const style = String(body.style || STYLE_DEF);
    const no = parseInt(String(body.track_no || "0"), 10);

    // ── บอกจำนวนท่อน ไม่เรียก Gemini
    if (action === "parts") {
      if (!no) return json({ ok: false, error: "ไม่ได้ระบุ track_no" }, 400);
      const row = await rowOf(no);
      const parts = splitParts(String(row.script || ""));
      return json({
        ok: true, track_no: no, parts: parts.length,
        sizes: parts.map((p) => p.length), part_chars: PART_CHARS,
      });
    }

    if (!GKEY) return json({ ok: false, error: "ยังไม่ได้ตั้งค่า GEMINI_API_KEY" }, 500);

    // ── ทดลองเสียงสั้น ๆ ไม่เก็บไฟล์
    if (action === "sample") {
      const text = String(body.text || "").trim() ||
        "สวัสดีครับ ยินดีต้อนรับสู่ทีมงานร้านเซเว่น อีเลฟเว่น ของเรา\n\n" +
        "เสียงที่คุณกำลังฟังอยู่นี้ คือการปฐมนิเทศก่อนเริ่มงานวันแรก\n\n" +
        "ก่อนรับผลัด ต้องร่วมตรวจนับเงินสดในเครื่องขาย พร้อมกับผู้ช่วยผู้จัดการร้านทุกครั้ง " +
        "การทำชิฟต์ เซอร์เวย์ ก็เช่นกัน ห้ามนับคนเดียว";
      if (text.length > PART_CHARS * 2) {
        return json({ ok: false, error: `ข้อความทดลองยาวเกิน ${PART_CHARS * 2} ตัวอักษร` }, 400);
      }
      const bytes = await speak(text, voice, style);
      return json({ ok: true, voice, model: MODEL, bytes: bytes.length, mime: "audio/wav", audio: bytesToB64(bytes) });
    }

    // ── สร้างเสียงเฉพาะท่อนที่ระบุ
    if (action === "part") {
      if (!no) return json({ ok: false, error: "ไม่ได้ระบุ track_no" }, 400);
      const idx = parseInt(String(body.part || "0"), 10);
      const row = await rowOf(no);
      const parts = splitParts(String(row.script || ""));
      if (!(idx >= 1 && idx <= parts.length)) {
        return json({ ok: false, error: `ท่อนที่ ${idx} ไม่มีอยู่ (มีทั้งหมด ${parts.length} ท่อน)` }, 400);
      }
      const bytes = await speak(parts[idx - 1], voice, style);
      const up = await sb.storage.from(BUCKET)
        .upload(partPath(no, idx), bytes, { contentType: "audio/wav", upsert: true });
      if (up.error) return json({ ok: false, error: `อัปท่อนไม่สำเร็จ: ${up.error.message}` }, 500);
      return json({
        ok: true, track_no: no, part: idx, parts: parts.length,
        bytes: bytes.length, duration_sec: Math.round(pcmOf(bytes).length / (RATE * 2)),
      });
    }

    // ── ต่อทุกท่อนเป็นไฟล์เดียว
    if (action === "join") {
      if (!no) return json({ ok: false, error: "ไม่ได้ระบุ track_no" }, 400);
      const row = await rowOf(no);
      const parts = splitParts(String(row.script || ""));
      const gap = new Uint8Array(Math.round(RATE * 2 * GAP_MS / 1000));

      const chunks: Uint8Array[] = [];
      let total = 0;
      for (let i = 1; i <= parts.length; i++) {
        const dl = await sb.storage.from(BUCKET).download(partPath(no, i));
        if (dl.error || !dl.data) {
          return json({ ok: false, error: `ยังไม่มีท่อนที่ ${i} ให้สร้างท่อนนั้นก่อน` }, 400);
        }
        const pcm = pcmOf(new Uint8Array(await dl.data.arrayBuffer()));
        if (i > 1) { chunks.push(gap); total += gap.length; }
        chunks.push(pcm); total += pcm.length;
      }

      const pcmAll = new Uint8Array(total);
      let off = 0;
      for (const c of chunks) { pcmAll.set(c, off); off += c.length; }
      const wav = wavHeader(pcmAll, RATE);

      const up = await sb.storage.from(BUCKET)
        .upload(trackPath(no), wav, { contentType: "audio/wav", upsert: true });
      if (up.error) return json({ ok: false, error: `อัปไฟล์ไม่สำเร็จ: ${up.error.message}` }, 500);

      const secs = Math.round(pcmAll.length / (RATE * 2));
      await sb.from("training_audio").update({
        file_path: trackPath(no), bytes: wav.length, duration_sec: secs,
        voice, model: MODEL, built_at: new Date().toISOString(),
      }).eq("track_no", no);

      // เก็บกวาดไฟล์ท่อนทิ้ง ไม่ให้กินที่
      const paths = [];
      for (let i = 1; i <= parts.length; i++) paths.push(partPath(no, i));
      await sb.storage.from(BUCKET).remove(paths);

      return json({
        ok: true, track_no: no, path: trackPath(no), parts: parts.length,
        bytes: wav.length, duration_sec: secs, voice, model: MODEL,
      });
    }

    // ── ของเดิม: สร้างทั้งตอนในคำขอเดียว (ใช้ได้เฉพาะตอนสั้น)
    if (action === "track") {
      if (!no) return json({ ok: false, error: "ไม่ได้ระบุ track_no" }, 400);
      const row = await rowOf(no);
      const text = String(body.text || row.script || "").trim();
      if (!text) return json({ ok: false, error: `ตอนที่ ${no} ยังไม่มีสคริปต์` }, 400);
      const bytes = await speak(text, voice, style);
      const up = await sb.storage.from(BUCKET)
        .upload(trackPath(no), bytes, { contentType: "audio/wav", upsert: true });
      if (up.error) return json({ ok: false, error: `อัปไฟล์ไม่สำเร็จ: ${up.error.message}` }, 500);
      const secs = Math.round(pcmOf(bytes).length / (RATE * 2));
      await sb.from("training_audio").update({
        file_path: trackPath(no), bytes: bytes.length, duration_sec: secs,
        voice, model: MODEL, built_at: new Date().toISOString(),
      }).eq("track_no", no);
      return json({ ok: true, track_no: no, path: trackPath(no), bytes: bytes.length, duration_sec: secs, voice, model: MODEL });
    }

    return json({ ok: false, error: `ไม่รู้จัก action: ${action}` }, 400);
  } catch (e) {
    return json({ ok: false, error: String((e as Error)?.message || e) }, 500);
  }
});
