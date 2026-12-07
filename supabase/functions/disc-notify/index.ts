// ============================================================
// Supabase Edge Function: disc-notify
// แจ้ง "วาระวินัยที่ค้างดำเนินการ" เข้ากลุ่ม ผจก. (LINE) วันละครั้ง
//
//  ทำไมต้องมี
//    ข้อมูลจริง: ใบบันทึกวินัย 71 ใบ สำนักงานทำเอง 65 ใบ ผู้จัดการทุกสาขารวมกัน 6 ใบ
//    สามเดือนหลังสุด ผจก. ทำ 1 ใบจาก 37 ใบ — ระบบขึ้นให้เห็นในหน้า HR อยู่แล้ว
//    แต่ไม่มีใครเปิดดู การเตือนจึงต้องวิ่งไปหา ไม่ใช่รอให้มาเปิด
//
//  โหมดการเรียก
//    { }              → คิดแล้วส่งเข้ากลุ่ม ผจก. (ส่งวันละครั้ง · กันส่งซ้ำด้วย app_settings)
//    { dry:true }     → คิดแล้วคืนผลเป็น JSON ไม่ส่งเข้า LINE (ใช้ดูก่อนเปิดใช้จริง)
//    { force:true }   → ส่งแม้วันนี้ส่งไปแล้ว
//    { test:true }    → ส่งข้อความทดสอบสั้น ๆ เข้ากลุ่ม ผจก.
//
//  ★ ด่านความปลอดภัย — อ่านให้ครบก่อนดีพลอย
//    ฟังก์ชันนี้ "คืนข้อมูลบุคคล" (ชื่อ สาขา เรื่องวินัย วันที่ URL รูป) และ "ส่งข้อความเข้า LINE"
//    ทั้งสองอย่างต้องไม่เปิดให้ใครยิงก็ได้ และ URL ของฟังก์ชันไม่ใช่ความลับ
//    เพราะรหัสโปรเจกต์อยู่ใน shared/config.js บนรีโปสาธารณะ
//
//    จึงต้องดีพลอย "โดยไม่ใส่ --no-verify-jwt" (ให้ Supabase ตรวจ JWT ให้)
//        supabase functions deploy disc-notify
//    แล้ว cron ต้องแนบ Authorization: Bearer <anon key> (ดู disc_notify_cron.sql)
//
//    ถ้าตั้ง secret ชื่อ CRON_SECRET ไว้ด้วย ฟังก์ชันจะบังคับให้ทุกการเรียกส่ง
//    header x-cron-secret ให้ตรง — เป็นด่านที่สองซึ่งแข็งกว่า JWT เพราะ anon key เป็นค่าสาธารณะ
//    ไม่ตั้ง = ไม่บังคับ (ใช้ JWT ของ Supabase เป็นด่านเดียว)
//
//    ★ ไม่มีโหมดระบุกลุ่มปลายทางเอง — ส่งได้แต่กลุ่ม ผจก. ที่ตั้งไว้ใน app_settings เท่านั้น
//      (เดิมมี { to } ไว้ทดสอบ แต่กลายเป็นช่องให้คนนอกส่งการ์ดวินัยเข้ากลุ่มอื่น)
//
//  กลุ่ม ผจก.: app_settings key='mgr_group_id' · ไม่มี → line_groups.label LIKE '%ผจก%' (ไม่ ignored)
//  เกณฑ์ทั้งหมดอ่านจาก app_settings ชุดเดียวกับหน้า HR (disc_count_from, disc_late_count,
//  disc_late_window_days, disc_absent_count, disc_absent_run_severe, disc_case_due_days)
//  ถ้ายังไม่ตั้ง disc_count_from = ยังไม่เปิดกติกาใหม่ → ไม่ส่งอะไรเลย
//
//  Deploy: supabase functions deploy disc-notify        ← ห้ามใส่ --no-verify-jwt
//  Secret: LINE_CHANNEL_TOKEN (มีอยู่แล้ว) · optional APP_URL · optional CRON_SECRET
// ============================================================
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY  = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const LINE_TOKEN   = Deno.env.get("LINE_CHANNEL_TOKEN") ?? "";
const CRON_SECRET  = Deno.env.get("CRON_SECRET") ?? "";
const APP_URL      = (Deno.env.get("APP_URL") ?? "https://factzaa.github.io/HR-7-eleven").replace(/\/+$/, "");
const BOARD_URL    = APP_URL + "/hr/?disc=1";
const sb = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } });

// ★ ต้องมี authorization ด้วย ไม่งั้นเบราว์เซอร์ preflight ไม่ผ่าน (ยิงทดสอบจากหน้าเว็บไม่ได้)
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info, x-cron-secret", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });

const ADHOC_NOTE = "เพิ่มเข้ากะเฉพาะกิจ";
const TH_M = ["ม.ค.","ก.พ.","มี.ค.","เม.ย.","พ.ค.","มิ.ย.","ก.ค.","ส.ค.","ก.ย.","ต.ค.","พ.ย.","ธ.ค."];
const bkkToday = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
const dayAdd = (d: string, n: number) => { const x = new Date(d + "T00:00:00Z"); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const diffD = (a: string, b: string) => Math.round((+new Date(b + "T00:00:00Z") - +new Date(a + "T00:00:00Z")) / 86400000);
const thDate = (s: string) => { const p = String(s || "").slice(0, 10).split("-"); return p.length === 3 ? (Number(p[2]) + " " + (TH_M[Number(p[1]) - 1] || p[1])) : String(s || ""); };

async function pushLine(to: string, messages: unknown[]): Promise<boolean> {
  if (!LINE_TOKEN || !to) return false;
  try {
    const res = await fetch("https://api.line.me/v2/bot/message/push", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": "Bearer " + LINE_TOKEN },
      body: JSON.stringify({ to, messages }),
    });
    if (!res.ok) { console.warn("LINE push failed", res.status, await res.text().catch(() => "")); return false; }
    return true;
  } catch (e) { console.warn("LINE push error", e); return false; }
}
async function mgrGroupId(): Promise<string | null> {
  try {
    const { data: st } = await sb.from("app_settings").select("value").eq("key", "mgr_group_id").maybeSingle();
    if (st?.value) return String(st.value);
  } catch { /* ignore */ }
  try {
    const { data } = await sb.from("line_groups").select("group_id,label,ignored,last_message_at").ilike("label", "%ผจก%").order("last_message_at", { ascending: false });
    const hit = (data || []).find((g: any) => !g.ignored);
    return hit ? hit.group_id : null;
  } catch { return null; }
}
async function paged(build: (from: number, to: number) => any): Promise<any[]> {
  const SZ = 1000, out: any[] = [];
  for (let f = 0; f < 60000; f += SZ) {
    const { data, error } = await build(f, f + SZ - 1);
    if (error) throw error;
    const rows = data || []; out.push(...rows);
    if (rows.length < SZ) break;
  }
  return out;
}
async function settings(): Promise<Record<string, string>> {
  const { data } = await sb.from("app_settings").select("key,value");
  const o: Record<string, string> = {};
  (data || []).forEach((r: any) => { o[r.key] = String(r.value ?? ""); });
  return o;
}
const numOf = (s: Record<string, string>, k: string, d: number) => { const n = Number(s[k]); return Number.isFinite(n) && n > 0 ? n : d; };

// ---------- คิดวาระที่ค้าง (กฎเดียวกับหน้า HR) ----------
async function buildCases() {
  const st = await settings();
  const countFrom = (st["disc_count_from"] || "").slice(0, 10);
  const lateCnt = numOf(st, "disc_late_count", 0);
  if (!countFrom || lateCnt <= 0) return { on: false, cases: [] as any[], today: bkkToday() };

  const today = bkkToday();
  const winDays = numOf(st, "disc_late_window_days", 30);
  const absCnt = numOf(st, "disc_absent_count", 1);
  const runSevere = numOf(st, "disc_absent_run_severe", 3);
  const dueDays = numOf(st, "disc_case_due_days", 7);
  let from = dayAdd(today, -(winDays - 1));
  if (countFrom > from) from = countFrom;

  const [emps, pos, att, sch, lv, acts, waivers, branches] = await Promise.all([
    sb.from("employees").select("emp_id,name,nickname,branch_id,active,start_date,end_date,position,photo_url").eq("active", true).then(r => r.data || []),
    sb.from("emp_positions").select("name,off_roster").then(r => r.data || []).catch(() => []),
    paged((a, b) => sb.from("attendance").select("emp_id,work_date,check_in,late_min").gte("work_date", from).lte("work_date", today).range(a, b)),
    paged((a, b) => sb.from("schedules").select("emp_id,work_date,shift_id,note").gte("work_date", from).lte("work_date", today).range(a, b)),
    sb.from("leaves").select("emp_id,start_date,end_date,status").neq("status", "rejected").lte("start_date", today).gte("end_date", from).then(r => r.data || []),
    sb.from("disc_actions").select("emp_id,action_type,status,performed_at").neq("status", "cancelled").gte("performed_at", dayAdd(today, -400)).then(r => r.data || []),
    sb.from("discipline_waivers").select("emp_id,cycle_start").gte("cycle_start", dayAdd(today, -45)).then(r => r.data || []).catch(() => []),
    sb.from("branches").select("branch_id,name").then(r => r.data || []).catch(() => []),
  ]);

  const offPos = new Set((pos as any[]).filter(p => p.off_roster).map(p => p.name));
  const brName: Record<string, string> = {};
  (branches as any[]).forEach(b => { brName[String(b.branch_id)] = b.name || String(b.branch_id); });
  const waived = new Set((waivers as any[]).map(w => String(w.emp_id)));

  const workedK = new Set<string>(), lvK = new Set<string>();
  (att as any[]).forEach(a => { if (a.check_in) workedK.add(a.emp_id + "|" + a.work_date); });
  (lv as any[]).forEach(l => {
    let d = l.start_date, z = l.end_date || l.start_date;
    for (let i = 0; i < 200 && d <= z; i++) { lvK.add(l.emp_id + "|" + d); d = dayAdd(d, 1); }
  });
  const lateBy: Record<string, string[]> = {}, absBy: Record<string, string[]> = {};
  (att as any[]).forEach(a => { if (a.check_in && a.late_min > 0) (lateBy[a.emp_id] ||= []).push(a.work_date); });
  (sch as any[]).forEach(s => {
    if (!s.shift_id || !(s.work_date < today)) return;
    if (String(s.note || "") === ADHOC_NOTE) return;
    const k = s.emp_id + "|" + s.work_date;
    if (workedK.has(k) || lvK.has(k)) return;
    (absBy[s.emp_id] ||= []).push(s.work_date);
  });
  Object.values(lateBy).forEach(v => v.sort());
  Object.values(absBy).forEach(v => v.sort());
  const maxRun = (ds: string[]) => {
    if (!ds.length) return { n: 0, at: "" };
    let best = 1, cur = 1, bestAt = ds[0];
    for (let i = 1; i < ds.length; i++) {
      if (diffD(ds[i - 1], ds[i]) === 1) { cur++; if (cur > best) { best = cur; bestAt = ds[i - cur + 1]; } } else cur = 1;
    }
    return { n: best, at: bestAt };
  };
  // ขั้นวินัยที่เคยทำแล้ว (ไว้บอกว่าขั้นถัดไปคืออะไร) + ใบล่าสุดของแต่ละคน
  const stepsBy: Record<string, Set<string>> = {}, lastActBy: Record<string, string> = {};
  (acts as any[]).forEach(a => {
    (stepsBy[a.emp_id] ||= new Set()).add(a.action_type);
    if (!lastActBy[a.emp_id] || String(a.performed_at) > lastActBy[a.emp_id]) lastActBy[a.emp_id] = String(a.performed_at);
  });
  const ACT_LABEL: Record<string, string> = { verbal: "ตักเตือนด้วยวาจา", written: "ตักเตือนลายลักษณ์อักษร", warning: "ออกใบเตือน" };

  const cases: any[] = [];
  for (const e of emps as any[]) {
    if (offPos.has(String(e.position || ""))) continue;
    if (waived.has(String(e.emp_id))) continue;
    const rl = (lateBy[e.emp_id] || []).filter(d => (!e.start_date || d >= String(e.start_date).slice(0, 10)) && (!e.end_date || d <= String(e.end_date).slice(0, 10)));
    const ra = (absBy[e.emp_id] || []).filter(d => (!e.start_date || d >= String(e.start_date).slice(0, 10)) && (!e.end_date || d <= String(e.end_date).slice(0, 10)));
    const hitLate = rl.length >= lateCnt, hitAbs = ra.length >= absCnt;
    if (!hitLate && !hitAbs) continue;
    const since = [hitLate ? rl[lateCnt - 1] : "", hitAbs ? ra[absCnt - 1] : ""].filter(Boolean).sort()[0];
    if (!since) continue;
    // ★ ถ้ามีใบบันทึกวินัยหลังวันที่เข้าเงื่อนไขแล้ว = จัดการเรื่องนี้ไปแล้ว ไม่ต้องเตือนซ้ำ
    if (lastActBy[e.emp_id] && String(lastActBy[e.emp_id]).slice(0, 10) >= since) continue;
    const done = stepsBy[e.emp_id] || new Set();
    const next = !done.has("verbal") ? "verbal" : (!done.has("written") ? "written" : "warning");
    const run = maxRun(ra);
    const age = diffD(since, today);
    cases.push({
      emp_id: e.emp_id, name: e.nickname || e.name, branch_id: String(e.branch_id || ""),
      photo_url: e.photo_url || null,
      branch_name: brName[String(e.branch_id || "")] || String(e.branch_id || ""),
      late: rl.length, absent: ra.length, since, age,
      overdue: age >= dueDays, due_in: dueDays - age,
      severe: run.n >= runSevere, run: run.n, run_from: run.at,
      next_step: ACT_LABEL[next] || next,
      why: [hitLate ? ("สาย " + rl.length + " ครั้ง") : "", hitAbs ? ("ขาดไม่ยื่นลา " + ra.length + " วัน") : ""].filter(Boolean).join(" · "),
    });
  }
  cases.sort((a, b) => (Number(b.severe) - Number(a.severe)) || (Number(b.overdue) - Number(a.overdue)) || (b.age - a.age));
  return { on: true, cases, today, dueDays, winDays };
}

// ---------- รูปพนักงาน ----------
//  ★ LINE ไปดึงรูปจาก URL เองโดยไม่มี token · ถ้ารูปใดโหลดไม่ได้หรือไม่ใช่ JPEG/PNG
//    การ์ดจะพังทั้งใบ ไม่ใช่แค่รูปนั้นหาย — จึงต้อง HEAD เช็กทุกใบก่อนใส่ลงการ์ด
//    (วิธีเดียวกับ mgr-task-notify) ใครที่รูปใช้ไม่ได้ → วงกลมอักษรย่อแทน การ์ดยังอ่านได้ครบ
async function usableOne(u: any): Promise<string | null> {
  if (typeof u !== "string" || !/^https:\/\//i.test(u)) return null;
  try {
    let res = await fetch(u, { method: "HEAD" });
    if (res.status === 405 || res.status === 501) res = await fetch(u, { method: "GET" });
    const type = res.headers.get("content-type") || "";
    return res.ok && /^image\/(jpeg|jpg|png)/i.test(type) ? u : null;
  } catch { return null; }
}
async function attachPhotos(cases: any[]) {
  const checked = await Promise.all(cases.map(c => usableOne(c.photo_url)));
  cases.forEach((c, i) => { c.photo_ok = checked[i]; });
}
const initial = (s: string) => {
  const t = String(s || "").trim();
  if (!t) return "?";
  // ชื่อไทยเอาสองอักขระแรกที่ไม่ใช่สระ/วรรณยุกต์ลอย เพื่อให้อ่านออก
  const keep = [...t].filter(ch => !/[\u0E31\u0E33-\u0E3A\u0E47-\u0E4E]/.test(ch));
  return keep.slice(0, 2).join("") || t.slice(0, 1);
};
const AV_BG = ["#CBD5E1", "#DDD6CE", "#D4DBE4", "#D9E2DC", "#E2DAD6", "#D6DCE6"];
function avatar(c: any, idx: number) {
  const ring = c.severe ? "#7F1D1D" : (c.overdue ? "#B91C1C" : null);
  const base: any = {
    type: "box", layout: "vertical", width: "44px", height: "44px",
    cornerRadius: "22px", flex: 0, backgroundColor: AV_BG[idx % AV_BG.length],
    justifyContent: "center", alignItems: "center", contents: [],
  };
  if (ring) { base.borderWidth = "3px"; base.borderColor = ring; }
  if (c.photo_ok) {
    base.contents = [{ type: "image", url: c.photo_ok, size: "full", aspectMode: "cover", aspectRatio: "1:1" }];
    base.paddingAll = "0px";
  } else {
    base.contents = [{ type: "text", text: initial(c.name), size: "sm", weight: "bold", color: "#4B5563", align: "center" }];
  }
  return base;
}

// ---------- การ์ด Flex ----------
const PER_BRANCH = 4;   // ★ แสดงสาขาละไม่เกิน 4 คน · ที่เหลือขึ้นเป็น "และอีก N คน" (กันการ์ดยาวเกินขนาดที่ LINE รับ)
function buildFlex(r: any) {
  const cs: any[] = r.cases;
  const over = cs.filter(c => c.overdue), svr = cs.filter(c => c.severe);
  const byBranch: Record<string, any[]> = {};
  cs.forEach(c => { (byBranch[c.branch_name] ||= []).push(c); });
  let avIdx = 0;
  const row = (c: any) => ({
    type: "box", layout: "horizontal", margin: "md", spacing: "md",
    contents: [
      avatar(c, avIdx++),
      { type: "box", layout: "vertical", flex: 1, contents: [
        { type: "box", layout: "baseline", contents: [
          { type: "text", text: (c.severe ? "⛔ " : (c.overdue ? "🔴 " : "🟡 ")) + c.name, size: "sm", weight: "bold", color: c.severe ? "#7F1D1D" : (c.overdue ? "#B91C1C" : "#1F2937"), flex: 5 },
          { type: "text", text: c.overdue ? ("เกิน " + c.age + " วัน") : ("เหลือ " + Math.max(0, c.due_in) + " วัน"), size: "xs", align: "end", color: c.overdue ? "#B91C1C" : "#A16207", flex: 3 },
        ] },
        { type: "text", text: c.why + (c.severe ? (" · ขาดติดกัน " + c.run + " วันตั้งแต่ " + thDate(c.run_from)) : ""), size: "xxs", color: "#6B7280", wrap: true },
        { type: "text", text: "ขั้นที่ควรได้: " + c.next_step, size: "xxs", color: "#047857", wrap: true },
      ] },
    ],
  });
  const branchBlocks: any[] = [];
  Object.keys(byBranch).forEach(b => {
    branchBlocks.push({ type: "separator", margin: "lg" });
    branchBlocks.push({ type: "text", text: b + " · " + byBranch[b].length + " เรื่อง", size: "xs", weight: "bold", color: "#374151", margin: "lg" });
    byBranch[b].slice(0, PER_BRANCH).forEach(c => branchBlocks.push(row(c)));
    if (byBranch[b].length > PER_BRANCH) branchBlocks.push({ type: "text", text: "และอีก " + (byBranch[b].length - PER_BRANCH) + " คน — เปิดบอร์ดวินัยเพื่อดูทั้งหมด", size: "xxs", color: "#9CA3AF", margin: "sm", wrap: true });
  });
  return {
    type: "flex",
    altText: "วาระวินัยค้างดำเนินการ " + cs.length + " เรื่อง" + (over.length ? (" · เกินกำหนด " + over.length) : ""),
    contents: {
      type: "bubble", size: "mega",
      header: { type: "box", layout: "vertical", backgroundColor: over.length ? "#B91C1C" : "#C2410C", paddingAll: "14px", contents: [
        { type: "text", text: "วาระวินัยค้างดำเนินการ", color: "#FFFFFF", weight: "bold", size: "md" },
        { type: "text", text: thDate(r.today) + " · ทั้งหมด " + cs.length + " เรื่อง", color: "#FFE4E6", size: "xs", margin: "xs" },
      ] },
      body: { type: "box", layout: "vertical", paddingAll: "14px", contents: [
        { type: "box", layout: "horizontal", contents: [
          { type: "box", layout: "vertical", contents: [
            { type: "text", text: String(over.length), size: "xxl", weight: "bold", color: "#B91C1C", align: "center" },
            { type: "text", text: "เกินกำหนด " + r.dueDays + " วัน", size: "xxs", color: "#6B7280", align: "center", wrap: true } ] },
          { type: "box", layout: "vertical", contents: [
            { type: "text", text: String(cs.length - over.length), size: "xxl", weight: "bold", color: "#A16207", align: "center" },
            { type: "text", text: "ยังอยู่ในกำหนด", size: "xxs", color: "#6B7280", align: "center", wrap: true } ] },
          { type: "box", layout: "vertical", contents: [
            { type: "text", text: String(svr.length), size: "xxl", weight: "bold", color: "#7F1D1D", align: "center" },
            { type: "text", text: "ขาดติดกันถึงเกณฑ์", size: "xxs", color: "#6B7280", align: "center", wrap: true } ] },
        ] },
        ...branchBlocks,
        { type: "separator", margin: "lg" },
        { type: "text", text: "กดปุ่มด้านล่างเพื่อเปิดบอร์ดวินัย ระบบร่างเอกสารและบทพูดไว้ให้แล้ว เหลือตรวจแล้วกดบันทึก", size: "xxs", color: "#6B7280", wrap: true, margin: "lg" },
        { type: "text", text: "วาระที่ค้างเกิน " + r.dueDays + " วัน สำนักงานจะดำเนินการแทน", size: "xxs", color: "#B91C1C", wrap: true, margin: "sm" },
      ] },
      footer: { type: "box", layout: "vertical", paddingAll: "12px", contents: [
        { type: "button", style: "primary", color: "#B91C1C", height: "sm",
          action: { type: "uri", label: "เปิดบอร์ดวินัย", uri: BOARD_URL } },
      ] },
    },
  };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  let p: any = {};
  try { p = await req.json(); } catch { p = {}; }

  // ★ ด่านที่สอง: ถ้าตั้ง CRON_SECRET ไว้ ทุกการเรียกต้องแนบให้ตรง
  //   เทียบแบบ constant-time ไม่ได้ใน Deno แบบง่าย ๆ แต่ค่านี้ยาวพอและไม่มี oracle ให้ไล่เดา
  if (CRON_SECRET) {
    const got = req.headers.get("x-cron-secret") || String(p.secret || "");
    if (got !== CRON_SECRET) return json({ ok: false, error: "unauthorized" }, 401);
  }

  // ★ ส่งได้แต่กลุ่ม ผจก. ที่ตั้งไว้เท่านั้น — ไม่รับกลุ่มปลายทางจากผู้เรียก
  const to = await mgrGroupId();

  if (p.test) {
    if (!to) return json({ ok: false, error: "ไม่พบกลุ่ม ผจก. — ตั้ง app_settings.mgr_group_id ก่อน" }, 400);
    const sent = await pushLine(to, [{ type: "text", text: "ทดสอบการแจ้งเตือนวาระวินัย — ถ้าเห็นข้อความนี้ แปลว่าตั้งค่ากลุ่มถูกแล้ว" }]);
    return json({ ok: sent, mode: "test", to });
  }

  let r: any;
  try { r = await buildCases(); }
  catch (e) { console.error("buildCases", e); return json({ ok: false, error: String(e) }, 500); }

  if (!r.on) return json({ ok: true, skipped: "ยังไม่ได้ตั้ง disc_count_from — กติกาใหม่ยังไม่เปิดใช้" });
  if (!r.cases.length) return json({ ok: true, sent: false, reason: "ไม่มีวาระค้าง", today: r.today });

  // ตรวจรูปพนักงานก่อนสร้างการ์ด (เฉพาะคนที่จะโผล่บนการ์ดจริง)
  try { await attachPhotos(r.cases); } catch (e) { console.warn("photo check", e); }
  const flex = buildFlex(r);
  if (p.dry) return json({ ok: true, dry: true, to, count: r.cases.length, overdue: r.cases.filter((c: any) => c.overdue).length, cases: r.cases, flex });

  // กันส่งซ้ำวันเดียวกัน
  if (!p.force) {
    try {
      const { data } = await sb.from("app_settings").select("value").eq("key", "disc_notify_last").maybeSingle();
      if (data?.value && String(data.value).slice(0, 10) === r.today) return json({ ok: true, sent: false, reason: "วันนี้ส่งไปแล้ว" });
    } catch { /* ไม่มีคีย์ก็ส่ง */ }
  }
  if (!to) return json({ ok: false, error: "ไม่พบกลุ่ม ผจก. — ตั้ง app_settings.mgr_group_id ก่อน" }, 400);

  const sent = await pushLine(to, [flex]);
  if (sent) {
    try { await sb.from("app_settings").upsert({ key: "disc_notify_last", value: r.today }, { onConflict: "key" }); } catch { /* ignore */ }
  }
  return json({ ok: sent, sent, to, count: r.cases.length, overdue: r.cases.filter((c: any) => c.overdue).length, today: r.today });
});
