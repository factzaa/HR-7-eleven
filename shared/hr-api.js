// ============================================================
// 7-Eleven HR — ชั้น backend ของหน้า HR (แทน Google Apps Script)
// ใช้ผ่าน window.HRAPI.dispatch(payload) -> คืน response รูปแบบเดิม { ok, ... }
// ต้องโหลดหลัง shared/supabase.js (ใช้ window.HR.sb)
// ============================================================
(function () {
  // ★ 23 พ.ย. 69 — ตาราง payroll_items / payroll_profiles ถูกล็อกด้วย RLS แล้ว
  //   (ดู supabase/payroll_lock.sql) คำขอต้องแนบ header x-payroll-pass ไม่งั้นได้ 0 แถวและเขียนไม่ได้
  //   ระหว่างทำ action เงินเดือนที่ผ่านประตูรหัสแล้ว sb() จะคืน client ที่แนบ header ให้เอง
  //   จึงไม่ต้องแก้จุดที่เรียก sb() ทีละจุด · รหัสอยู่ในตัวแปรของหน้าเท่านั้น ไม่ลง localStorage
  let _payCtx = null, _payCtxFor = null, _payCtxSb = null;
  function _payrollClient(pass) {
    const s = String(pass || '');
    if (!s) return null;
    if (_payCtxFor !== s) {
      try {
        const c = window.SUPABASE_CONFIG;
        _payCtxSb = window.supabase.createClient(c.url, c.anonKey, { global: { headers: { 'x-payroll-pass': s } } });
        _payCtxFor = s;
      } catch (e) { console.warn('[HRAPI] สร้าง client เงินเดือนไม่สำเร็จ', e); return null; }
    }
    return _payCtxSb;
  }
  const sb = () => _payCtx || window.HR.sb;

  // ---------- helpers ----------
  const iso = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  const bkkToday = () => window.HR.bangkokDate();
  function addDays(dateStr, n) { const d = new Date(dateStr + 'T00:00:00'); d.setDate(d.getDate() + n); return iso(d); }
  function fmtTime(ts) { if (!ts) return ''; try { return new Date(ts).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit', hour12: false }); } catch (e) { return ''; } }
  function daysBetween(a, b) { if (!a) return 0; const s = new Date(a + 'T00:00:00'), e = new Date((b || a) + 'T00:00:00'); return Math.round((e - s) / 86400000) + 1; }

  // รอบประเมิน 21–20 (ตรงกับ defaultCycle เดิม)
  // which = 'current'|'previous' หรือจำนวนรอบย้อนหลัง (0=ปัจจุบัน, 1=ก่อนหน้า, 2=สองรอบก่อน ...)
  function cycleRange(which) {
    const t = new Date(bkkToday() + 'T00:00:00');
    const day = t.getDate();
    let endRef = (day <= 20) ? new Date(t.getFullYear(), t.getMonth(), 20)
                             : new Date(t.getFullYear(), t.getMonth() + 1, 20);
    const back = (typeof which === 'number') ? which : (which === 'previous' ? 1 : 0);
    if (back) endRef = new Date(endRef.getFullYear(), endRef.getMonth() - back, 20);
    const end = new Date(endRef.getFullYear(), endRef.getMonth(), 20);
    const start = new Date(endRef.getFullYear(), endRef.getMonth() - 1, 21);
    return { start: iso(start), end: iso(end), startStr: iso(start), endStr: iso(end) };
  }
  // แปลงคีย์เวิร์ดรอบ → จำนวนรอบย้อนหลัง
  function cycleBack(which) {
    if (which === 'previous') return 1;
    if (which === 'prev2') return 2;
    if (which === 'prev3') return 3;
    if (typeof which === 'number') return which;
    if (typeof which === 'string' && /^-?\d+$/.test(which)) return parseInt(which, 10);   // "0"=ปัจจุบัน "1"=ก่อน "2"=ย้อน2รอบ ...
    return 0;
  }
  // เดือน "สิ้นรอบ 21–20" (YYYY-MM) ที่วันที่หนึ่ง ๆ สังกัด — ใช้เป็นรอบจ่าย (จ่าย 1 ของเดือนถัดไป)
  //   วันที่ 1–20 = รอบสิ้นเดือนนี้ · วันที่ 21–31 = รอบสิ้นเดือนถัดไป
  function cycleMonthOf(dateStr) {
    const t = new Date((dateStr || bkkToday()) + 'T00:00:00');
    const end = (t.getDate() <= 20) ? new Date(t.getFullYear(), t.getMonth(), 20)
                                     : new Date(t.getFullYear(), t.getMonth() + 1, 20);
    return end.getFullYear() + '-' + String(end.getMonth() + 1).padStart(2, '0');
  }

  // นับวันที่ "ต้องมาทำงาน" ในช่วง (ตัดวันหยุดประจำสัปดาห์ + วันหยุดบริษัท)
  const DOW = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };
  function weeklyOffSet(s) {
    const set = new Set();
    String(s || '').split(',').map(x => x.trim().toLowerCase().slice(0, 3)).forEach(x => { if (x in DOW) set.add(DOW[x]); });
    return set;
  }
  function workingDays(start, end, weeklyOff, holidaySet) {
    const off = weeklyOffSet(weeklyOff);
    let n = 0; const d = new Date(start + 'T00:00:00'), e = new Date(end + 'T00:00:00');
    for (; d <= e; d.setDate(d.getDate() + 1)) {
      if (off.has(d.getDay())) continue;
      if (holidaySet.has(iso(d))) continue;
      n++;
    }
    return n;
  }

  // ============================================================
  // ตรรกะระดับวินัย — อ่านเกณฑ์จากตาราง discipline_rules (ปรับได้จากหน้า HR)
  // ============================================================
  // เกณฑ์เริ่มต้น (ใช้เมื่อยังไม่มีตาราง/ตารางว่าง)
  const DEFAULT_DISC_RULES = [
    { level: 1, level_name: 'ตักเตือนด้วยวาจา',        level_color: '#ca8a04', late_min: 3,  absent_min: null, enabled: true },
    { level: 2, level_name: 'ตักเตือนลายลักษณ์อักษร', level_color: '#d97706', late_min: 5,  absent_min: 1,    enabled: true },
    { level: 3, level_name: 'ใบเตือนระดับ 1',          level_color: '#ea580c', late_min: 7,  absent_min: 2,    enabled: true },
    { level: 4, level_name: 'ใบเตือนระดับ 2',          level_color: '#b91c1c', late_min: 10, absent_min: 3,    enabled: true },
  ];

  // ============================================================
  // ★ 20 ก.ย. 69 — เวร "เฉพาะกิจ" ที่ไม่มีคนมาลงเวลา ต้องไม่นับเป็นขาดงาน
  // ------------------------------------------------------------
  // ปุ่ม "เพิ่มคนเข้ากะ (เฉพาะกิจ)" ในแอปรับส่งผลัด (shared/supabase.js → addShiftMember)
  // มีไว้ให้หัวหน้าผลัดเพิ่ม "คนที่มาทำงานจริงแต่ยังไม่มีเวรในระบบ" เข้ามาเพื่อมอบงานได้
  // แต่มันไปสร้างแถว schedules จริง ระบบจึงอ่านว่า "วันนี้ต้องมาทำงาน" ใครไม่มา = ขาดงาน
  //
  // เคสจริง 19/09/2569 สาขา 06573:
  //   ผจก. กดเพิ่มพนักงาน 15 คนเข้ากะ M รวดเดียวตอน 09:21–09:22 (activity_log ยืนยัน)
  //   → 7 คนที่ไม่ได้มาทำงานวันนั้นขึ้น "ขาดงาน 1 วัน" ทันที
  //   → เอ็ม (0657383) เพิ่งออกกะดึกเวลา 09:00 โดนเพิ่มเข้ากะเช้า (06:30) ตอน 09:21
  //     คะแนน 100 − 30 = 70 → ตกช่วง 61–70 = "ตักเตือนด้วยวาจา" ทั้งที่ไม่เคยขาดงาน
  //   → เป็นที่มาของ "พนักงานมีกะ 2 กะในวันเดียว" ทั้งที่ไม่มีใครจัดเวรให้ (11 จาก 16 เคสในระบบ)
  //
  // กติกา: แถวเฉพาะกิจที่ "ไม่มีการลงเวลาในวันนั้น" = ไม่ใช่เวรที่ HR/ผจก. จัด
  //        → ไม่นับทั้ง "วันที่ควรมาทำงาน" และ "ขาดงาน"
  //        ถ้ามาลงเวลาจริง = เป็นวันทำงานปกติ นับตามเดิมทุกอย่าง
  // เวรที่ HR/ผจก. จัดจากหน้าตารางงาน (note ว่าง) ไม่กระทบ — ขาดก็ยังนับขาดเหมือนเดิม
  // ============================================================
  const ADHOC_SCHED_NOTE = 'เพิ่มเข้ากะเฉพาะกิจ';
  // คีย์ "emp|date" ของวันที่มีการลงเวลาจริง
  function workedKeySet(attRows) {
    const s = new Set();
    (attRows || []).forEach(a => { if (a.check_in) s.add(String(a.emp_id) + '|' + a.work_date); });
    return s;
  }
  // กรองแถวเวรเฉพาะกิจที่ไม่มีคนมาลงเวลาออก (ใช้กับผลลัพธ์ select ที่มีคอลัมน์ note)
  function dropPhantomAdhoc(schRows, workedKeys) {
    return (schRows || []).filter(s => !(s && s.note === ADHOC_SCHED_NOTE
      && !workedKeys.has(String(s.emp_id) + '|' + s.work_date)));
  }

  // ============================================================
  // ★ 21 ก.ย. 69 — "วันทำงาน" กติกาเดียวทุกหน้า
  // ------------------------------------------------------------
  // เดิมมี 4 สูตร (หน้าวินัย · หน้าคะแนน · เงินเดือนเจ้าของ · เงินเดือน HR) ได้ตัวเลขไม่เท่ากัน
  // เคสจริงรอบ 21/08–20/09: ข้าวตัง หน้าคะแนน 26.0 แต่หน้าเงินเดือน 25.5 — คร่อมเกณฑ์ 26 วันพอดี
  //   (25/08 จัดกะ A กะเดียว HR ปรับแถวลงเวลาเป็นครึ่งวัน → หน้าคะแนนเอาตารางเวร 1 วันมาทับ)
  // กติกา (ยึดเงินเดือน HR ซึ่งเป็นตัวจ่ายเงินจริง):
  //   วันทำงานของแต่ละวัน = ผลรวม day_value ของแถวที่สแกนเข้า
  //   เติมเป็นค่าตามตารางเวร "เฉพาะวันควบกะ" เมื่อครบทุกข้อ
  //     จัดเวร ≥ 2 กะ · ตาราง > ที่สแกน · ไม่ใช่ ผจก. · ชั่วโมงจริง ≥ 75% ของเวรที่จัด (ถ้ารู้ชั่วโมง)
  //   ต้องกรองเวรเฉพาะกิจที่ไม่มีคนมา (dropPhantomAdhoc) ก่อนส่งเข้ามา
  // ============================================================
  const DUAL_MIN_RATIO = 0.75;
  function _hmToMin(t) { const m = String(t || '').match(/(\d{1,2}):(\d{2})/); return m ? (+m[1] * 60 + +m[2]) : null; }
  function shiftHoursMap(shRows) {
    const o = {};
    (shRows || []).forEach(x => { const a = _hmToMin(x.start_time), b = _hmToMin(x.end_time); if (a != null && b != null) o[x.shift_id] = ((b <= a ? b + 1440 : b) - a) / 60; });
    return o;
  }
  // วันทำงานของพนักงาน 1 คน → { total, byDate }
  //   att   : แถวลงเวลาของคนนั้น (check_in, shift_id, day_value · มี check_out จะเช็กชั่วโมงได้)
  //   schOk : แถวตารางเวรของคนนั้น ที่กรองเฉพาะกิจแล้ว
  // ★ 22 ต.ค. 69 — คอลัมน์ "กะที่สอง" ในตารางลงเวลา (ควบกะแบบเว้นช่วง)
  //   ตรวจครั้งเดียว ถ้ายังไม่ได้รัน attendance_dual_setup.sql ให้ใช้ชุดคอลัมน์เดิม ระบบจะไม่พัง
  let _leg2Ok = null;
  //   _LEG = สตริงต่อท้าย select · ว่างไว้ก่อนจนกว่าจะรู้ว่าฐานข้อมูลมีคอลัมน์กะที่สองจริง
  let _LEG = '', _LEGPH = '';   // _LEGPH = คอลัมน์รูปถ่ายของกะที่สอง (ใช้เฉพาะหน้าบอร์ด)
  async function hasLeg2() {
    if (_leg2Ok !== null) return _leg2Ok;
    try {
      const r = await sb().from('attendance').select('check_in2').limit(1);
      _leg2Ok = !r.error;
      if (r.error) console.warn('[ลงเวลา] ยังไม่มีคอลัมน์กะที่สอง — ต้องรัน attendance_dual_setup.sql ก่อน');
    } catch (e) { _leg2Ok = false; }
    _LEG = _leg2Ok ? ',check_in2,check_out2,shift_id2,branch_id2,late_min2,ot_hours2,status2' : '';
    _LEGPH = _leg2Ok ? ',photo_url2,checkout_photo_url2,face_match2,gps_accuracy2' : '';
    return _leg2Ok;
  }
  // ต่อท้าย select ของตารางลงเวลาเมื่อฐานข้อมูลพร้อม
  async function legCols(extra) {
    return (await hasLeg2()) ? (',check_in2,check_out2,shift_id2' + (extra || '')) : '';
  }

  function workDaysFor(att, schOk, dvOf, hrMap, isMgr) {
    const attDV = {}, actHr = {};
    (att || []).forEach(a => {
      if (!a.check_in) return;
      // ★ 22 ต.ค. 69 — ควบกะแบบเว้นช่วง: กะที่สองอยู่ในแถวเดียวกัน (check_in2/shift_id2)
      //   day_value ที่ HR ตั้งเองถือเป็นค่ารวมของทั้งวัน (ตั้งแล้วไม่บวกกะสองซ้ำ)
      const dv = (a.day_value != null)
        ? Number(a.day_value)
        : (dvOf(a.shift_id) + (a.check_in2 ? dvOf(a.shift_id2) : 0));
      attDV[a.work_date] = (attDV[a.work_date] || 0) + dv;
      let h = 0;
      if (a.check_out) { const x = (new Date(a.check_out).getTime() - new Date(a.check_in).getTime()) / 3600000; if (x > 0 && x < 26) h += x; }
      if (a.check_in2 && a.check_out2) { const x = (new Date(a.check_out2).getTime() - new Date(a.check_in2).getTime()) / 3600000; if (x > 0 && x < 26) h += x; }
      if (h > 0) actHr[a.work_date] = Math.max(actHr[a.work_date] || 0, h);
    });
    const sDV = {}, sCnt = {}, sHr = {};
    (schOk || []).forEach(s => {
      if (!s.shift_id) return;
      const d = s.work_date;
      sDV[d] = (sDV[d] || 0) + dvOf(s.shift_id);
      (sCnt[d] = sCnt[d] || new Set()).add(s.shift_id);
      sHr[d] = (sHr[d] || 0) + ((hrMap && hrMap[s.shift_id]) || 0);
    });
    const byDate = {}; let total = 0;
    Object.keys(attDV).forEach(d => {
      const at = attDV[d], sd = sDV[d] || 0, cnt = sCnt[d] ? sCnt[d].size : 0;
      let v = at;
      if (!isMgr && cnt >= 2 && sd > at) {
        const ah = actHr[d], nh = sHr[d] || 0;
        if (!(ah != null && nh > 0 && ah < nh * DUAL_MIN_RATIO)) v = sd;
      }
      if (!v) v = 1;   // ★ วันที่มี check-in = อย่างน้อย 1 วัน (กะ day_value=0) — ตรงกับเงินเดือน HR (y || 1)
      byDate[d] = v; total += v;
    });
    return { total: Math.round(total * 10) / 10, byDate, attByDate: attDV };
  }
  function groupByEmp(rows) { const g = {}; (rows || []).forEach(r => { (g[r.emp_id] || (g[r.emp_id] = [])).push(r); }); return g; }

  async function loadDisciplineRules() {
    try {
      const r = await sb().from('discipline_rules').select('*').order('level');
      if (r.error || !r.data || !r.data.length) return DEFAULT_DISC_RULES;
      return r.data;
    } catch (e) { return DEFAULT_DISC_RULES; }
  }

  // หา "ระดับสูงสุด" ที่เข้าเกณฑ์ (สาย OR ขาด ตามค่าที่ตั้ง) — rules = อาเรย์เกณฑ์
  function disciplineLevel(lateCount, absent, rules) {
    const rs = (rules && rules.length ? rules : DEFAULT_DISC_RULES)
      .filter(r => r.enabled !== false)
      .slice().sort((a, b) => b.level - a.level);   // รุนแรงสุดก่อน
    for (const r of rs) {
      const hitLate   = (r.late_min   != null) && lateCount >= r.late_min;
      const hitAbsent = (r.absent_min != null) && absent    >= r.absent_min;
      if (hitLate || hitAbsent) {
        return { level: r.level, level_name: r.level_name, level_color: r.level_color };
      }
    }
    return { level: 0, level_name: 'ปกติ', level_color: '#16a34a' };
  }

  // อ่านเกณฑ์ใบเตือน (ถ้ายังไม่มีตาราง/ว่าง คืนค่าเริ่มต้น)
  async function hrDiscRulesGet() {
    const rules = await loadDisciplineRules();
    return { ok: true, rules };
  }

  // บันทึกเกณฑ์ใบเตือน — data = อาเรย์ [{level,level_name,level_color,late_min,absent_min,enabled}]
  async function hrDiscRulesSave(data) {
    if (!Array.isArray(data) || !data.length) return { ok: false, error: 'ไม่มีข้อมูลเกณฑ์' };
    const rows = data.map(r => ({
      level: Number(r.level),
      level_name: r.level_name,
      level_color: r.level_color,
      late_min:   (r.late_min   === '' || r.late_min   == null) ? null : Number(r.late_min),
      absent_min: (r.absent_min === '' || r.absent_min == null) ? null : Number(r.absent_min),
      enabled: r.enabled !== false,
    }));
    const r = await sb().from('discipline_rules').upsert(rows, { onConflict: 'level' });
    if (r.error) throw r.error;
    await logAct('แก้ไขเกณฑ์ใบเตือน', null, 'อัปเดตเกณฑ์วินัย ' + rows.length + ' ระดับ');
    return { ok: true };
  }

  // ============================================================
  // Dispatcher
  // ============================================================
  // บันทึกกิจกรรมลง activity_log (ไม่ให้ error กระทบงานหลัก)
  async function logAct(action, emp_id, detail, actor) {
    try { await sb().from('activity_log').insert({ action, emp_id: emp_id || null, detail: detail || null, actor: actor || 'HR' }); } catch (e) { console.warn('logAct', e); }
  }

  // ★★ ประตูรหัสหน้าเงินเดือน (เพิ่ม 26 ส.ค. 2569)
  //  ขอบเขตที่กันได้จริง: กันการเรียก action เงินเดือนโดยไม่ผ่านหน้าปลดล็อก
  //  ขอบเขตที่กัน "ไม่" ได้: ไฟล์นี้รันในเบราว์เซอร์ ผู้ที่เปิด DevTools ยังเรียกเองได้
  //  การป้องกันจริงต้องย้ายการอ่าน/เขียนตารางเงินเดือนไปหลัง Edge Function
  //  แล้วปิดสิทธิ์ anon ที่ตาราง (ดู _patched/SQL-ล็อกตารางเงินเดือน.sql)
  let _payPassOk = null;
  async function _payrollGate(pass) {
    const s = String(pass || '');
    if (!s) return false;
    if (_payPassOk !== null && _payPassOk === s) return true;
    try {
      const { data } = await sb().rpc('payroll_check_password', { p_password: s });
      if (data === true) { _payPassOk = s; return true; }
    } catch (_e) { return false; }
    return false;
  }
  const _PAYROLL_OPEN = { hr_payroll_unlock: 1, hr_payroll_pass_set: 1 };

  async function dispatch(p) {
    try {
      // รู้ให้ได้ก่อนทุกครั้งว่าตารางลงเวลามีคอลัมน์กะที่สองหรือยัง (ตรวจจริงครั้งเดียว)
      await hasLeg2();
      if (p && typeof p.action === 'string' && p.action.indexOf('hr_payroll_') === 0 && !_PAYROLL_OPEN[p.action]) {
        if (!(await _payrollGate(p.pay_pass))) return { ok: false, error: 'ต้องปลดล็อกหน้าเงินเดือนก่อน' };
        _payCtx = _payrollClient(p.pay_pass);   // ผ่านประตูแล้ว → ต่อจากนี้ sb() แนบ header ให้ RLS
      }
      switch (p.action) {
        case 'hr_login':          return await hrLogin(p.password);
        case 'mgr_login':         return await mgrLogin(p.emp_id, p.pin);
        case 'hr_list':           return await hrList();
        case 'hr_dashboard':      return await hrDashboard(p.branch, p.date);
        case 'hr_board':          return await hrBoard(p.date);
        case 'hr_save':           return await hrSave(p.data);
        case 'hr_toggle':         return await hrToggle(p.emp_id);
        case 'hr_emp_transfer':   return await hrEmpTransfer(p.data);
        case 'hr_emp_delete':     return await hrEmpDelete(p.emp_id);
        case 'hr_change_emp_id':  return await hrChangeEmpId(p.old_id, p.new_id);
        case 'hr_mgr_change_emp_id': return await hrMgrChangeEmpId(p.old_id, p.new_id, p.auth);
        case 'hr_report':         return await hrReport(p.filter);
        case 'hr_discipline':     return await hrDiscipline(p.cycle, p.range);
        case 'hr_disc_waive':     return await hrDiscWaive(p);
        case 'hr_settings_get':   return await hrSettingsGet();
        case 'hr_settings_save':  return await hrSettingsSave(p.key, p.value);
        case 'hr_mgrset_get':     return await hrMgrTaskSettingsGet();
        case 'hr_mgrset_save':    return await hrMgrTaskSettingsSave(p.data);
        case 'hr_mgrbranch_save': return await hrMgrBranchCfgSave(p.data);
        case 'hr_staffnotify_get':  return await hrStaffNotifyGet();
        case 'hr_staffnotify_save': return await hrStaffNotifySave(p.data);
        case 'hr_knowledge_add':    return await hrKnowledgeAdd(p.data);
        case 'hr_knowledge_list':   return await hrKnowledgeList(p);
        case 'hr_exam_list':        return await hrExamList(p);
        case 'hr_exam_get':         return await hrExamGet(p.id);
        case 'hr_exam_save':        return await hrExamSave(p.data);
        case 'hr_exam_set_status':  return await hrExamSetStatus(p.id, p.status);
        case 'hr_exam_delete':      return await hrExamDelete(p.id);
        case 'hr_exam_results':     return await hrExamResults(p.id);
        case 'hr_exam_wrong_spots': return await hrExamWrongSpots(p.id);
        case 'hr_exam_disc_nodo':   return await hrExamDiscNoDo(p.id, p.by);
        case 'hr_exam_disc_apply':  return await hrExamDiscApply(p.id, p.by);
        case 'hr_qssi_items':       return await hrQssiItems(p);
        case 'hr_qssi_submit':      return await hrQssiSubmit(p);
        case 'hr_qssi_undo':        return await hrQssiUndo(p);
        case 'hr_qssi_audit_save':  return await hrQssiAuditSave(p);
        case 'hr_qssi_audit_get':   return await hrQssiAuditGet(p);
        case 'hr_qssi_audit_list':  return await hrQssiAuditList(p);
        case 'hr_qssi_month':       return await hrQssiMonth(p);
        case 'hr_qssi_dash':        return await hrQssiDash(p);
        case 'hr_qssi_note_save':   return await hrQssiNoteSave(p);
        case 'hr_qssi_assign_save': return await hrQssiAssignSave(p);
        case 'hr_qssi_comment':     return await hrQssiComment(p);
        case 'hr_exam_bank_meta':   return await hrExamBankMeta();
        case 'hr_exam_bank_pick':   return await hrExamBankPick(p);
        case 'hr_exam_retest':      return await hrExamRetest(p);
        case 'hr_mgr_dashboard':  return await hrMgrDashboard();
        case 'hr_mgrrec_list':    return await hrMgrRecurringList();
        case 'hr_mgrrec_save':    return await hrMgrRecurringSave(p.data);
        case 'hr_mgrrec_delete':  return await hrMgrRecurringDelete(p.id);
        case 'hr_mgrrec_testclear': return await hrMgrRecTestClear();
        case 'hr_warnings_list':  return await hrWarningsList();
        case 'hr_warning_stats':  return await hrWarningStats(p.data, p);
        case 'hr_warning_issue':  return await hrWarningIssue(p.data);
        case 'hr_warning_get':    return await hrWarningGet(p.warning_id);
        case 'hr_warning_update': return await hrWarningUpdate(p.data);
        case 'hr_warning_delete': return await hrWarningDelete(p.warning_id);
        case 'hr_warning_void':   return await hrWarningVoid(p.data);
        case 'hr_leaves_list':    return await hrLeavesList();
        case 'hr_leaves_save':    return await hrLeavesSave(p.data);
        case 'hr_leaves_delete':  return await hrLeavesDelete(p.leave_id);
        case 'hr_holidays_list':  return await hrHolidaysList();
        case 'hr_holidays_save':  return await hrHolidaysSave(p.data);
        case 'hr_holidays_delete':return await hrHolidaysDelete(p.date);
        case 'hr_branch_list':    return await hrBranchList();
        case 'hr_branch_save':    return await hrBranchSave(p.data);
        case 'hr_branch_delete':  return await hrBranchDelete(p.branch_id);
        case 'hr_att_list':       return await hrAttList(p);
        case 'hr_att_save':       return await hrAttSave(p.data);
        case 'hr_sched_week':     return await hrSchedWeek(p.start, p.end, p);
        case 'hr_sched_helper_del': return await hrSchedHelperDel(p.id, p);
        case 'hr_sched_log':      return await hrSchedLog(p.start, p.end, p);
        case 'hr_sched_save':     return await hrSchedSave(p.data, p);
        case 'hr_sched_delete':   return await hrSchedDelete(p.emp_id, p.work_date, p.shift_id, p);
        case 'hr_sched_fill_week':return await hrSchedFillWeek(p.data, p);
        case 'hr_sched_copy':     return await hrSchedCopy(p.from_start, p.to_start, p.branch_id, p);
        case 'hr_sched_chg_count': return await hrSchedChgCount(p);
        case 'hr_coverage':       return await hrCoverage(p.filter);
        case 'hr_shift_list':     return await hrShiftList();
        case 'hr_shift_save':     return await hrShiftSave(p.data);
        case 'hr_shift_delete':   return await hrShiftDelete(p.shift_id);
        case 'hr_wh_list':        return await hrWhList();
        case 'hr_wh_save':        return await hrWhSave(p.data);
        case 'hr_wh_delete':      return await hrWhDelete(p.id);
        case 'hr_goods_list':     return await hrGoodsList(p.filter);
        case 'hr_goods_audit':    return await hrGoodsAudit(p.filter);
        case 'hr_crate_counts':      return await hrCrateCounts(p);
        case 'hr_goods_opening_list': return await hrGoodsOpeningList();
        case 'hr_goods_opening_save': return await hrGoodsOpeningSave(p.data);
        case 'hr_goods_recalc':   return await hrGoodsRecalc(p.filter);
        case 'hr_leave_status':   return await hrLeaveStatus(p.leave_id, p.status, p.note);
        case 'hr_leave_propose':  return await hrLeaveProposeConditional(p.leave_id, p.message);
        case 'hr_leavetype_list': return await hrLeaveTypeList();
        case 'hr_leavetype_save': return await hrLeaveTypeSave(p.data);
        case 'hr_rule_status':    return await hrRuleStatus();
        case 'hr_disc_rules_get': return await hrDiscRulesGet();
        case 'hr_disc_rules_save':return await hrDiscRulesSave(p.data);
        case 'hr_disc_action_add':return await hrDiscActionAdd(p.data);
        case 'hr_disc_doc_complete': return await hrDiscDocComplete(p.data);
        case 'hr_disc_sign':      return await hrDiscSign(p.data, p);
        case 'hr_disc_timeline':  return await hrDiscTimeline(p.emp_id);
        case 'hr_disc_pending':   return await hrDiscPending(p.cycle, p.branch);
        case 'hr_score_get':         return await hrScoreGet(p.cycle, p.range);
        case 'hr_score_config_get':  return await hrScoreConfigGet();
        case 'hr_score_config_save': return await hrScoreConfigSave(p.data);
        case 'hr_score_rules_save':  return await hrScoreRulesSave(p.data);
        case 'hr_score_rule_delete': return await hrScoreRuleDelete(p.rule_key);
        case 'hr_score_bands_save':  return await hrScoreBandsSave(p.data);
        case 'hr_score_event_add':   return await hrScoreEventAdd(p.data);
        case 'hr_score_bonus_add':   return await hrScoreBonusAdd(p.data);
        case 'hr_score_event_list':  return await hrScoreEventList(p.emp_id, p.cycle);
        case 'hr_score_event_delete':return await hrScoreEventDelete(p.id);
        case 'hr_score_issue_warnings': return await hrScoreIssueWarnings(p.cycle);
        // ---- พิจารณาเลิกจ้าง (เสนอเท่านั้น ระบบไม่เลิกจ้างเอง) ----
        // auth = { mgr_emp, mgr_pin } (ผจก.) หรือไม่มี = สำนักงาน (HR)
        case 'hr_line_feed':         return await hrLineFeed(p);
        case 'hr_line_groups':       return await hrLineGroups();
        case 'hr_line_group_label':  return await hrLineGroupLabel(p);
        case 'hr_line_group_ignore': return await hrLineGroupIgnore(p);
        case 'hr_line_import':       return await hrLineImport(p);
        case 'hr_line_setcat':       return await hrLineSetCat(p);
        case 'hr_line_msg_preview':  return await hrLineMsgPreview(p.data, p);
        case 'hr_line_msg_apply':    return await hrLineMsgApply(p.data, p);
        case 'hr_sales_list':        return await hrSalesList(p);
        case 'hr_sales_shift':       return await hrSalesShift(p);
        case 'hr_sales_update':      return await hrSalesUpdate(p);
        case 'hr_sales_people':      return await hrSalesPeople(p);
        case 'hr_sales_crew':        return await hrSalesCrew(p);
        case 'hr_sales_quality':     return await hrSalesQuality(p);
        case 'hr_audit_list':        return await hrAuditList(p);
        case 'hr_line_backfill':     return await hrLineBackfill(p);
        case 'hr_term_rules_get':    return await hrTermRulesGet();
        case 'hr_term_rules_save':   return await hrTermRulesSave(p.data, p);
        case 'hr_term_rule_delete':  return await hrTermRuleDelete(p.key, p);
        case 'hr_term_candidates':   return await hrTermCandidates(p.cycle, p);
        case 'hr_term_case_open':    return await hrTermCaseOpen(p.data, p);
        case 'hr_term_case_list':    return await hrTermCaseList(p.status, p);
        case 'hr_term_case_get':     return await hrTermCaseGet(p.id, p);
        case 'hr_term_case_step':    return await hrTermCaseStep(p.data, p);
        case 'hr_term_case_risk':    return await hrTermCaseRisk(p.data, p);
        // ---- เบิกเงินล่วงหน้า ----
        case 'hr_advance_config_get': return await hrAdvanceConfigGet();
        case 'hr_advance_config_save':return await hrAdvanceConfigSave(p.data);
        case 'hr_advance_cap_set':    return await hrAdvanceCapSet(p.data);
        case 'hr_advance_list':       return await hrAdvanceList(p);
        case 'hr_advance_review':     return await hrAdvanceReview(p.data, p);
        case 'hr_advance_pay':        return await hrAdvancePay(p.data, p);
        case 'hr_advance_payroll':    return await hrAdvancePayroll(p.month, p);
        case 'hr_advance_deduct':     return await hrAdvanceDeduct(p.data, p);
        case 'hr_advance_defer':      return await hrAdvanceDefer(p.data, p);
        case 'hr_advance_create':     return await hrAdvanceCreate(p.data, p);
        case 'hr_advance_cycle':      return await hrAdvanceSetCycle(p.data, p);
        case 'hr_advance_installment': return await hrAdvanceInstallment(p.data, p);
        case 'hr_advance_timeline':   return await hrAdvanceTimeline(p.id);
        case 'hr_advance_window_open':   return await hrAdvanceWindowOpen(p.data, p);
        case 'hr_advance_window_list':   return await hrAdvanceWindowList(p);
        case 'hr_advance_window_revoke': return await hrAdvanceWindowRevoke(p.data, p);
        // ---- เงินเดือน (Payroll · เห็นเฉพาะ HR + ล็อกรหัสอีกชั้น) ----
        case 'hr_payroll_unlock':      return await hrPayrollUnlock(p.pass);
        case 'hr_payroll_pass_set':    return await hrPayrollPassSet(p.data);
        case 'hr_payroll_config_get':  return await hrPayrollConfigGet();
        case 'hr_payroll_config_save': return await hrPayrollConfigSave(p.data);
        case 'hr_payroll_profiles':    return await hrPayrollProfileList();
        case 'hr_payroll_profile_save':return await hrPayrollProfileSave(p.data);
        case 'hr_payroll_run':         return await hrPayrollRun(p);
        case 'hr_payroll_item_save':   return await hrPayrollItemSave(p.data);
        case 'hr_payroll_finalize':    return await hrPayrollFinalize(p);
        case 'hr_payroll_reopen':      return await hrPayrollReopen(p);
        case 'hr_payroll_summary':     return await hrPayrollSummary(p);
        case 'hr_backfill_preview':    return await hrBackfillPreview(p.data || p);
        case 'hr_backfill_apply':      return await hrBackfillApply(p.data || p);
        // ---- ประเมินผลงานผู้จัดการสาขา (เห็นเฉพาะ HR) ----
        case 'hr_mgr_eval':            return await hrMgrEval(p);
        case 'hr_mgr_eval_config_get': return await hrMgrEvalConfigGet();
        case 'hr_mgr_eval_config_save':return await hrMgrEvalConfigSave(p.data);
        case 'hr_mgr_eval_biz_get':    return await hrMgrEvalBusinessGet(p);
        case 'hr_mgr_eval_biz_save':   return await hrMgrEvalBusinessSave(p.data);
        case 'hr_mgr_eval_snapshot':   return await hrMgrEvalSnapshot(p);
        case 'hr_mgr_eval_trend':      return await hrMgrEvalTrend(p.emp_id);
        case 'hr_handover_list':     return await hrHandoverList();
        case 'hr_task_defs_get':     return await hrTaskDefsGet();
        case 'hr_task_def_save':     return await hrTaskDefSave(p.data);
        case 'hr_task_def_delete':   return await hrTaskDefDelete(p.id);
        case 'hr_taskset_get':       return await hrTaskSetGet(p);
        case 'hr_taskset_save':      return await hrTaskSetSave(p);
        case 'hr_taskset_branch':    return await hrTaskSetBranch(p);
        case 'hr_taskset_date':      return await hrTaskSetDate(p);
        case 'hr_taskset_v2flag':    return await hrTaskSetV2Flag(p);
        case 'hr_taskset_create':    return await hrTaskSetCreate(p);
        case 'hr_taskset_delete':    return await hrTaskSetDelete(p);
        case 'hr_taskset_bulk':      return await hrTaskSetBulk(p);
        case 'hr_closed_tasks':      return await hrClosedTasks(p);
        case 'hr_closed_ack':        return await hrClosedAck(p);
        case 'hr_shift_submits':     return await hrShiftSubmits(p);
        case 'hr_shift_daylog':      return await hrShiftDayLog(p);
        case 'hr_task_proxy_submit': return await hrTaskProxySubmit(p);
        case 'hr_checkout_override': return await hrCheckoutOverride(p);
        case 'hr_checkout_override_list': return await hrCheckoutOverrideList(p);
        case 'hr_checkout_override_report': return await hrCheckoutOverrideReport(p.data, p);
        case 'hr_taskdef_sample_add': return await hrTaskDefSampleAdd(p);
        case 'hr_taskdef_sample_del': return await hrTaskDefSampleDel(p);
        case 'hr_task_assign':       return await hrTaskAssign(p.data);
        case 'hr_task_list':         return await hrTaskList(p.date);
        case 'hr_task_review':       return await hrTaskReview(p.id, p.status, p.note, p.markup);
        case 'hr_mgr_intask_list':   return await hrMgrIntaskList(p.branch, p.date);
        case 'hr_mgr_intask_review': return await hrMgrIntaskReview(p.id, p.decision, p.note, p.markup, p.reviewer);
        case 'hr_task_flow':         return await hrTaskFlow(p.id);
        case 'hr_mgr_intask_fixing': return await hrMgrIntaskFixing(p.branch);
        case 'hr_chat_branches':     return await hrChatBranches();
        case 'hr_chat_list':         return await hrChatList(p.branch);
        case 'hr_chat_send':         return await hrChatSend(p.data);
        case 'hr_chat_read':         return await hrChatRead(p.branch, p.side);
        case 'hr_peer_branches':     return await hrPeerBranches(p.branch);
        case 'hr_peer_list':         return await hrPeerList(p.room_key);
        case 'hr_peer_send':         return await hrPeerSend(p.data);
        case 'hr_peer_read':         return await hrPeerRead(p.room_key, p.branch);
        case 'hr_poster_upload':     return await hrPosterUpload(p.data_url);
        case 'hr_task_delete':       return await hrTaskDelete(p.id);
        case 'hr_task_log':          return await hrTaskLog(p.filter);
        // ★ 14 พ.ย. 69 — งานรายคนต่อวัน + คะแนน/คอมเมนต์จากส่วนกลาง
        case 'hr_day_tasks':         return await hrDayTasks(p);
        case 'hr_task_grade':        return await hrTaskGrade(p);
        case 'hr_day_review_save':   return await hrDayReviewSave(p);
        case 'hr_day_review_delete': return await hrDayReviewDelete(p);
        case 'hr_shift_notes':       return await hrShiftNotes(p);
        case 'hr_hq_settings_get':   return await hrHqSettingsGet(p);
        case 'hr_hq_settings_save':  return await hrHqSettingsSave(p);
        case 'hr_open_tasks':        return await hrOpenTasks();
        case 'hr_task_close_group':  return await hrTaskCloseGroup(p.data);
        // ★ 8 พ.ย. 69 — ส่ง p (ที่มี mgr_emp/mgr_pin) ต่อไปด้วย เพื่อบังคับสโคปสาขาให้ ผจก. ที่ฝั่งนี้
        case 'hr_emp_summary':       return await hrEmpSummary(p.data, p);
        case 'hr_emp_cards':         return await hrEmpCards(p.data, p);
        // ★ 8 พ.ย. 69 — พนักงานดีเด่นประจำเดือน (ยืนยัน/ยกเลิก = HR เท่านั้น)
        case 'hr_star_award':        return await hrStarAward(p.data, p);
        case 'hr_star_revoke':       return await hrStarRevoke(p.data, p);
        case 'hr_star_history':      return await hrStarHistory(p.data);
        // ★ 10 พ.ย. 69 — ประเมินผลทดลองงาน (ผจก.ให้คะแนน · HR ตัดสิน)
        case 'hr_probation_list':    return await hrProbationList(p.data, p);
        case 'hr_probation_get':     return await hrProbationGet(p.data, p);
        case 'hr_probation_mgr':     return await hrProbationMgr(p.data, p);
        case 'hr_probation_decide':  return await hrProbationDecide(p.data, p);
        case 'hr_probation_notify':  return await hrProbationNotify(p.data, p);
        case 'hr_emp_thumbs':        return await hrEmpThumbs(p.data);
        case 'hr_analytics':         return await hrAnalytics(p.data);
        case 'hr_special_create':    return await hrSpecialCreate(p.data);
        case 'hr_special_list':      return await hrSpecialList(p.branch);
        case 'hr_special_review':    return await hrSpecialReview(p.assignee_id, p.status, p.note, p.markup);
        case 'hr_special_delete':    return await hrSpecialDelete(p.id);
        case 'hr_qa_folder_create':  return await hrQaFolderCreate(p.data);
        case 'hr_qa_folder_list':    return await hrQaFolderList();
        case 'hr_qa_folder_delete':  return await hrQaFolderDelete(p.id);
        case 'hr_qa_folder_update':  return await hrQaFolderUpdate(p.data);
        case 'hr_qa_items':          return await hrQaItems(p.folder_id, p.status);
        case 'hr_qa_all_items':      return await hrQaAllItems(p);
        case 'hr_qa_item_delete':    return await hrQaItemDelete(p.id);
        case 'hr_qa_item_update':    return await hrQaItemUpdate(p.id, p.data);
        case 'hr_applicants_list':   return await hrApplicantsList(p.branch, p);
        case 'hr_applicant_get':     return await hrApplicantGet(p.id, p);
        case 'hr_applicant_stage':   return await hrApplicantStage(p.id, p.status, p);
        case 'hr_applicant_interview': return await hrApplicantInterview(p.id, p.interview_at, p.note, p);
        case 'hr_applicant_reject':  return await hrApplicantReject(p.id, p.reason, p);
        case 'hr_applicant_hire':    return await hrApplicantHire(p.id, p.branch_id, p.emp_id, { start_date: p.start_date, default_shift: p.default_shift, link_existing: p.link_existing }, p);
        case 'hr_applicant_delete':  return await hrApplicantDelete(p.id, p);
        case 'hr_applicants_trash':  return await hrApplicantsTrash(p);
        case 'hr_applicant_restore': return await hrApplicantRestore(p.id, p);
        case 'hr_applicant_purge':   return await hrApplicantPurge(p.id, p);
        case 'hr_positions_list':    return await hrPositionsList();
        case 'hr_iv_bank':           return await hrIvBank(p.data, p);
        case 'hr_iv_open':           return await hrIvOpen(p.data, p);
        case 'hr_iv_save':           return await hrIvSave(p.data, p);
        case 'hr_iv_submit':         return await hrIvSubmit(p.data, p);
        case 'hr_iv_redraw':         return await hrIvRedraw(p.data, p);
        case 'hr_iv_sms_mark':       return await hrIvSmsMark(p.data, p);
        case 'hr_iv_question_save':  return await hrIvQuestionSave(p.data, p);
        case 'hr_iv_section_save':   return await hrIvSectionSave(p.data, p);
        // ★ 3 ธ.ค. 69 — สอนงานพนักงานใหม่ (OJT 30 วัน)
        case 'hr_ojt_board':         return await hrOjtBoard(p.data || p, p);
        case 'hr_ojt_get':           return await hrOjtGet(p.data || p, p);
        case 'hr_ojt_mark':          return await hrOjtMark(p.data || p, p);
        case 'hr_ojt_confirm':       return await hrOjtConfirm(p.data || p, p);
        case 'hr_ojt_skip':          return await hrOjtSkip(p.data || p, p);
        case 'hr_ojt_skip_undo':     return await hrOjtSkipUndo(p.data || p, p);
        case 'hr_ojt_certify':       return await hrOjtCertify(p.data || p, p);
        case 'hr_ojt_update':        return await hrOjtUpdate(p.data || p, p);
        case 'hr_ojt_course_get':    return await hrOjtCourseGet(p.data || p, p);
        case 'hr_ojt_course_save':   return await hrOjtCourseSave(p.data || p, p);
        case 'hr_goals_get':         return await hrGoalsGet(p.data, p);
        case 'hr_goals_save':        return await hrGoalsSave(p.data, p);
        case 'hr_goals_due':         return await hrGoalsDue(p.data, p);
        case 'hr_goals_status':      return await hrGoalsStatus(p.data, p);
        case 'hr_goals_defaults_save': return await hrGoalsDefaultsSave(p.data, p);
        case 'hr_position_save':     return await hrPositionSave(p.data);
        case 'hr_position_delete':   return await hrPositionDelete(p.id);
        case 'rider_vehicles_list':  return await hrRiderVehiclesList(p.branch, p.emp_id);
        case 'rider_vehicle_save':   return await hrRiderVehicleSave(p.data);
        case 'rider_vehicle_delete': return await hrRiderVehicleDelete(p.id);
        case 'rider_items_list':     return await hrRiderItemsList(p);
        case 'rider_item_save':      return await hrRiderItemSave(p.data, p);
        case 'rider_cfg_get':        return await hrRiderCfgGet();
        case 'rider_cfg_save':       return await hrRiderCfgSave(p.data, p);
        case 'rider_claim_eligibility': return await hrRiderClaimEligibility(p);
        case 'rider_claim_create':   return await hrRiderClaimCreate(p.data);
        case 'rider_claims_list':    return await hrRiderClaimsList(p);
        case 'rider_claim_review':   return await hrRiderClaimReview(p.data, p);
        case 'rider_claim_pay':      return await hrRiderClaimPay(p.data, p);
        case 'rider_odo_log':        return await hrRiderOdoLog(p.data);
        case 'rider_odo_list':       return await hrRiderOdoList(p.vehicle_id, p.limit);
        case 'rider_odo_today':      return await hrRiderOdoToday(p.vehicle_id);
        case 'rider_odo_edit':       return await hrRiderOdoEdit(p.data, p);
        case 'rider_odo_add':        return await hrRiderOdoAdd(p.data, p);
        case 'rider_fuel_list':      return await hrFuelList(p);
        case 'rider_fuel_review':    return await hrFuelReview(p.data, p);
        case 'rider_fuel_create':    return await hrFuelCreate(p.data, p);
        case 'rider_fuel_cycle':     return await hrFuelSetCycle(p.data, p);
        case 'rider_fuel_cfg_get':   return await hrFuelCfgGet();
        case 'rider_fuel_cfg_save':  return await hrFuelCfgSave(p.data, p);
        case 'rider_pending':        return await hrRiderPending(p);
        case 'advance_pending':      return await hrAdvancePending(p);
        case 'rider_stats':          return await hrRiderStats(p);
        case 'rider_daily_distance': return await hrRiderDailyDistance(p);
        case 'hr_mtask_create':      return await hrMtaskCreate(p.data);
        case 'hr_mtask_by_batch':    return await hrMtaskByBatch(p);
        case 'hr_mtask_list':        return await hrMtaskList(p.branch);
        case 'hr_nav_badges':        return await hrNavBadges(p);
        case 'hr_mtask_get':         return await hrMtaskGet(p.id);
        case 'hr_mtask_stage':       return await hrMtaskStage(p.id, p.status, p.role, p.sender_name);
        case 'hr_mtask_reject':      return await hrMtaskReject(p.data);
        case 'hr_mtask_feed_add':    return await hrMtaskFeedAdd(p.data);
        case 'hr_mtask_feed_list':   return await hrMtaskFeedList(p.task_id);
        case 'hr_mtask_assign':      return await hrMtaskAssign(p.id, p.emp_id, p.emp_name);
        case 'hr_mtask_update':      return await hrMtaskUpdate(p.id, p.data);
        case 'hr_mtask_delete':      return await hrMtaskDelete(p.id);
        case 'hr_mdaily_defs_list':  return await hrMdailyDefsList();
        case 'hr_mdaily_defs_save':  return await hrMdailyDefsSave(p.data);
        case 'hr_mdaily_defs_delete':return await hrMdailyDefsDelete(p.id);
        case 'hr_mdaily_today':      return await hrMdailyToday(p.branch, p.date);
        case 'hr_mdaily_submit':     return await hrMdailySubmit(p.data);
        case 'hr_mdaily_review':     return await hrMdailyReview(p.log_id, p.status, p.note, p.markup);
        case 'hr_mdaily_board':      return await hrMdailyBoard(p.date, p.branch);
        case 'hr_mdaily_report':     return await hrMdailyReport(p.month, p.branch);
        case 'hr_mgr_review_stats':  return await hrMgrReviewStats(p.month, p.branch);
        // ★ 21 ต.ค. 69 — วิเคราะห์ Audit สินค้า + สินค้าตัดจ่าย (เฟส 1)
        case 'hr_stock_uploads':     return await hrStockUploads(p.branch, p.kind);
        case 'hr_stock_save':        return await hrStockSave(p);
        case 'hr_stock_upload_del':  return await hrStockUploadDel(p.id, p);
        case 'hr_stock_summary':     return await hrStockSummary(p.branch, p.from, p.to);
        case 'hr_stock_chronic':     return await hrStockChronic(p.branch, p.from, p.to, p.min_months);
        case 'hr_stock_wo_top':      return await hrStockWoTop(p.branch, p.from, p.to, p.section);
        case 'hr_stock_cmp':         return await hrStockBranchCompare(p);
        case 'hr_late_pattern':      return await hrLatePattern(p);
        case 'hr_task_speed':        return await hrTaskSpeed(p);
        case 'hr_stock_swap':        return await hrStockSwap(p.branch, p.from, p.to, p.pair_kind);
        case 'hr_stock_pma_items':   return await hrStockPmaItems(p.branch, p.from, p.to, p.pma, p.limit, p.risk);
        case 'hr_stock_month_diff':  return await hrStockMonthDiff(p.branch, p.a, p.b);
        // ★ 22 ต.ค. 69 — เฟส 2: บทวิเคราะห์ของนิดา + งานเฝ้าระวัง
        case 'hr_stock_insight_get':  return await hrStockInsightGet(p.branch, p.period);
        case 'hr_stock_insight_save': return await hrStockInsightSave(p);
        case 'hr_stock_watch_list':   return await hrStockWatchList(p.branch, p.status);
        case 'hr_stock_watch_add':    return await hrStockWatchAdd(p);
        case 'hr_stock_watch_close':  return await hrStockWatchClose(p.id, p);
        case 'hr_stock_gp':           return await hrStockGp(p.branch, p.from, p.to);
        case 'hr_branch_profile':    return await hrBranchProfileGet(p.branch);
        case 'hr_branch_profile_save': return await hrBranchProfileSave(p.data, p);
        case 'hr_shirt_config_get':  return await hrShirtConfigGet(p);
        case 'hr_shirt_config_save': return await hrShirtConfigSave(p.data, p);
        case 'hr_shirt_list':        return await hrShirtList(p);
        case 'hr_shirt_deliver':     return await hrShirtDeliver(p.data, p);
        case 'hr_shirt_reject':      return await hrShirtReject(p.data, p);
        case 'hr_shelf_list':        return await hrShelfList(p.branch);
        case 'hr_shelf_save':        return await hrShelfSave(p.data);
        case 'hr_shelf_delete':      return await hrShelfDelete(p.id);
        case 'hr_shelf_assign':      return await hrShelfAssign(p.data);
        case 'hr_shelf_assignments': return await hrShelfAssignments(p.month, p.branch);
        case 'hr_shelf_assign_delete': return await hrShelfAssignDelete(p.id);
        case 'hr_shelf_checks':      return await hrShelfChecks(p.shelf_id, p.month);
        case 'hr_shelf_pending':     return await hrShelfPending(p);
        case 'hr_shelf_check_review':return await hrShelfCheckReview(p.id, p.status, p.note, p.markup);
        case 'hr_shelf_map_get':     return await hrShelfMapGet(p.data, p);
        case 'hr_shelf_map_save':    return await hrShelfMapSave(p.data, p);
        case 'hr_shelf_assign_bulk': return await hrShelfAssignBulk(p.data, p);
        case 'hr_checkout_corr_list':   return await hrCheckoutCorrList();
        case 'hr_checkout_corr_review': return await hrCheckoutCorrReview(p.id, p.status, p.note, p);
        case 'hr_dual_list':           return await hrDualList(p);
        case 'hr_dual_decide':         return await hrDualDecide(p);
        case 'hr_mark_duty':            return await hrMarkDuty(p.data);
        case 'hr_duty_list':            return await hrDutyList(p.branch);
        case 'hr_duty_delete':          return await hrDutyDelete(p.emp_id, p.work_date);
        case 'hr_activity':       return await hrActivity();
        case 'hr_notifications':  return await hrNotifications(p.branch, p.date);
        case 'hr_notify_history': return await hrNotifyHistory();
        case 'hr_announce_save':  return await hrAnnounceSave(p.data);
        case 'hr_announce_delete':return await hrAnnounceDelete(p.id);
        case 'hr_announce_get':   return await hrAnnounceGet(p.id);
        case 'hr_announce_list':  return await hrAnnounceList();
        case 'hr_announce_status':return await hrAnnounceStatus(p.id);
        case 'hr_announce_toggle':return await hrAnnounceToggle(p.data);
        case 'hr_submission_list':    return await hrSubmissionList();
        case 'hr_submission_approve': return await hrSubmissionApprove(p.id);
        case 'hr_submission_reject':  return await hrSubmissionReject(p.id);
        default: return { ok: false, error: 'unknown action: ' + p.action };
      }
    } catch (e) {
      console.error('[HRAPI]', p.action, e);
      return { ok: false, error: e.message || String(e) };
    } finally {
      _payCtx = null;   // ออกจาก action เงินเดือนแล้ว กลับไปใช้ client ปกติทันที
    }
  }

  // ---------- LOGIN ----------
  async function hrLogin(password) {
    const { data, error } = await sb().rpc('hr_check_password', { p_password: password });
    if (error) throw error;
    return { ok: data === true, error: data === true ? null : 'รหัสผ่านไม่ถูกต้อง' };
  }

  // ---------- LOGIN ผจก.สาขา (รหัสพนักงาน + PIN) ----------
  async function mgrLogin(empId, pin) {
    empId = String(empId || '').trim();
    pin = String(pin || '').trim();
    if (!empId || !pin) return { ok: false, error: 'กรอกรหัสพนักงานและ PIN' };
    const { data, error } = await sb().rpc('mgr_login', { p_emp_id: empId, p_pin: pin });
    if (error) throw error;
    const row = Array.isArray(data) ? data[0] : data;
    if (!row || !row.branch_id) return { ok: false, error: 'รหัสพนักงานหรือ PIN ไม่ถูกต้อง' };
    await logAct('ผจก.เข้าระบบ', empId, 'สาขา ' + row.branch_id);
    return { ok: true, emp_id: empId, branch_id: row.branch_id, name: row.name || '', nickname: row.nickname || '' };
  }

  // ---------- LIST (พนักงาน + meta) ----------
  async function hrList() {
    const [emp, br, sh] = await Promise.all([
      sb().from('employees').select('*').order('emp_id'),
      sb().from('branches').select('*').order('branch_id'),
      sb().from('shifts').select('*').order('start_time'),
    ]);
    if (emp.error) throw emp.error;
    const rows = (emp.data || []).map(e => {
      const { manager_pin, ...rest } = e;              // ไม่ส่ง PIN ออกไปฝั่ง client
      return { ...rest, has_pin: !!manager_pin, is_manager: !!e.is_manager, face_descriptor: e.face_descriptor ? 'registered' : '' };
    });
    return { ok: true, headers: [], rows, branches: br.data || [], shifts: sh.data || [] };
  }

  // ---------- DASHBOARD ----------
  // ---------- ค่าตั้งระบบ (app_settings) ----------
  let _settings = null;
  async function loadAppSettings() {
    if (_settings) return _settings;
    try { const { data } = await sb().from('app_settings').select('key,value'); _settings = {}; (data || []).forEach(r => { _settings[r.key] = r.value; }); }
    catch (e) { _settings = {}; }
    return _settings;
  }
  async function getSettingNum(key, def) {
    const s = await loadAppSettings(); const v = s[key];
    return (v === undefined || v === null || v === '' || isNaN(Number(v))) ? def : Number(v);
  }
  async function getSettingBool(key) { const s = await loadAppSettings(); return String(s[key] || '') === '1'; }
  // ปรับ OT ตามเงื่อนไข: ถ้าตั้ง "ปัดชั่วโมงเต็มต่อวัน" → ปัดลงเป็นจำนวนเต็ม (เศษนาทีไม่นับ) · ใช้ต่อรายการลงเวลา (ต่อวัน) ก่อนนำไปรวม
  function otAdj(h, whole) { h = Number(h) || 0; return whole ? Math.floor(h + 1e-9) : h; }
  function _isOvernight(st, en) { if (!st || !en) return false; return String(en).slice(0, 5) <= String(st).slice(0, 5); }
  function hmToMin(hm) { const p = String(hm || '').split(':'); return (parseInt(p[0]) || 0) * 60 + (parseInt(p[1]) || 0); }
  // "ลืมกดออก" แล้วหรือยัง — รองรับกะข้ามคืน (deadline ของกะดึกตกในวันถัดไป)
  // workDate=วันที่ของแถวลงเวลา · st/en=เวลาเข้า/ออกของกะ · grace=ผ่อนผัน · today=วันนี้ · nowMin=นาทีปัจจุบัน
  function coOverdue(workDate, st, en, grace, today, nowMin) {
    if (!en) return false;                                  // ไม่รู้เวลาเลิกกะ
    const overnight = st && en <= st;                       // กะข้ามคืน
    const deadlineDate = overnight ? addDays(workDate, 1) : workDate;
    if (deadlineDate < today) return true;                  // เลยวันเลิกกะมาแล้ว = ลืมแน่
    if (deadlineDate === today) { const thr = hmToMin(en) + grace; return thr < 1440 && nowMin >= thr; }
    return false;                                           // ยังไม่ถึงเวลาเลิกกะ
  }
  async function hrSettingsGet() { return { ok: true, settings: await loadAppSettings() }; }
  // ===== ตั้งค่างาน ผจก. (กลุ่มไลน์ + แจ้งเตือน/ทวง) =====
  async function hrMgrTaskSettingsGet() {
    const [s, { data: gs }, { data: brs }, cfgR] = await Promise.all([
      loadAppSettings(),
      sb().from('line_groups').select('group_id,label,ignored,last_message_at').order('last_message_at', { ascending: false }),
      sb().from('branches').select('branch_id,name,line_group_id').order('branch_id'),
      sb().from('mgr_branch_config').select('*'),
    ]);
    const grpBranch = {}; (brs || []).forEach(b => { if (b.line_group_id) grpBranch[b.line_group_id] = b.name; });
    const groups = (gs || []).filter(g => !g.ignored).map(g => ({ group_id: g.group_id, label: g.label || '', branch_name: grpBranch[g.group_id] || '' }));
    const cfg = {}; (cfgR && cfgR.data || []).forEach(c => { cfg[c.branch_id] = c; });
    const branches = (brs || []).map(b => {
      const c = cfg[b.branch_id] || {};
      return { branch_id: b.branch_id, name: b.name,
        review_notify_on: c.review_notify_on !== false,
        review_before_shift: Number(c.review_before_shift || 0),
        review_after_shift: (c.review_after_shift != null ? Number(c.review_after_shift) : 30),
        review_min_count: Number(c.review_min_count || 0),
        review_min_hours: Number(c.review_min_hours || 0),
        daily_cutoff: c.daily_cutoff || '' };
    });
    return { ok: true, groups, branches, settings: {
      mgr_group_id: s.mgr_group_id || '',
      mgr_notify_on: s.mgr_notify_on !== '0',                 // ดีฟอลต์เปิด
      mgr_remind_times: s.mgr_remind_times || '08:00',
      mgr_soon_days: Number(s.mgr_soon_days || 1),
    } };
  }
  // ===== งานประจำ (recurring) =====
  async function hrMgrRecurringList() {
    const { data, error } = await sb().from('mgr_task_recurring').select('*').order('id', { ascending: false });
    if (error) return { ok: false, error: error.message };
    return { ok: true, rows: data || [] };
  }
  async function hrMgrRecurringSave(d) {
    d = d || {};
    if (!String(d.title || '').trim()) return { ok: false, error: 'กรอกหัวข้องาน' };
    const row = {
      title: String(d.title).trim(), detail: (d.detail || '').trim() || null,
      all_branches: d.all_branches === true,
      branch_ids: (d.all_branches === true) ? null : (Array.isArray(d.branch_ids) ? d.branch_ids.map(String) : []),
      freq: ['daily', 'weekly', 'monthly'].includes(d.freq) ? d.freq : 'daily',
      weekdays: d.freq === 'weekly' ? (Array.isArray(d.weekdays) ? d.weekdays.map(Number) : []) : null,
      monthday: d.freq === 'monthly' ? Math.min(Math.max(Number(d.monthday) || 1, 1), 31) : null,
      due_offset: Math.max(0, Number(d.due_offset) || 0),
      priority: d.priority === 'urgent' ? 'urgent' : 'normal',
      require_photo: d.require_photo === true,
      penalty_mode: (d.penalty_mode || '').trim() || null,
      penalty_points: (d.penalty_points && Number(d.penalty_points) > 0) ? Math.round(Number(d.penalty_points)) : null,
      penalty_note: (d.penalty_note || '').trim() || null,
      task_type: d.task_type || 'general',
      source_link: (d.source_link || '').trim() || null,
      active: d.active !== false,
    };
    if (d.id) { const { error } = await sb().from('mgr_task_recurring').update(row).eq('id', d.id); if (error) return { ok: false, error: error.message }; }
    else { const { error } = await sb().from('mgr_task_recurring').insert(row); if (error) return { ok: false, error: error.message }; }
    return { ok: true };
  }
  async function hrMgrRecurringDelete(id) {
    if (!id) return { ok: false, error: 'ไม่ระบุ' };
    const { error } = await sb().from('mgr_task_recurring').delete().eq('id', id);
    if (error) return { ok: false, error: error.message };
    return { ok: true };
  }
  // ลบงานที่สร้างจากปุ่ม "ทดสอบ" ทั้งหมด (source='recurring-test')
  async function hrMgrRecTestClear() {
    const { data: rows } = await sb().from('mgr_tasks').select('id').eq('source', 'recurring-test');
    const ids = (rows || []).map(r => r.id);
    if (ids.length) { try { await sb().from('mgr_task_feed').delete().in('task_id', ids); } catch (_e) {} }
    const { error } = await sb().from('mgr_tasks').delete().eq('source', 'recurring-test');
    if (error) return { ok: false, error: error.message };
    return { ok: true, deleted: ids.length };
  }
  async function hrMgrDashboard() {
    const today = bkkToday();
    const prev = addDays(today, -1);
    const [brR, mtR, taR, dfR, dlR, tdR, shR] = await Promise.all([
      sb().from('branches').select('branch_id,name').order('branch_id'),
      sb().from('mgr_tasks').select('branch_id,status,due_date,done_at').limit(5000),
      sb().from('task_assignments').select('branch_id,task_def_id,shift_id,needs_mgr,status,mgr_checked_at,fix_done_at,work_date').eq('status', 'submitted').is('mgr_checked_at', null).in('work_date', [today, prev]).limit(5000),
      sb().from('mgr_daily_defs').select('id').eq('active', true),
      sb().from('mgr_daily_logs').select('branch_id,def_id,status').eq('work_date', today),
      sb().from('task_defs').select('id,mgr_review,mgr_owner'),
      sb().from('shifts').select('shift_id,mgr_review,start_time,end_time'),
    ]);
    const defMgr = {}; (tdR.data || []).forEach(d => { defMgr[d.id] = !!d.mgr_review; });
    const defOwn = {}; (tdR.data || []).forEach(d => { defOwn[d.id] = !!d.mgr_owner; });
    const shOff = {}, overnight = {};
    (shR.data || []).forEach(s => { shOff[s.shift_id] = (s.mgr_review === false); overnight[s.shift_id] = !!(s.start_time && s.end_time && String(s.end_time) <= String(s.start_time)); });
    const dailyTotal = (dfR.data || []).length;
    const dailyDone = {}; (dlR.data || []).forEach(l => { if (l.status === 'submitted' || l.status === 'approved') dailyDone[l.branch_id] = (dailyDone[l.branch_id] || 0) + 1; });
    // งานรอ ผจก.ตรวจ ต่อสาขา
    const review = {};
    (taR.data || []).forEach(t => {
      const isResubmit = !!t.fix_done_at;
      if (!isResubmit && String(t.work_date) !== today && !overnight[t.shift_id]) return;
      const needs = t.needs_mgr === true || (!!defMgr[t.task_def_id] && (defOwn[t.task_def_id] || !shOff[t.shift_id]));
      if (!needs || !t.branch_id) return;
      review[t.branch_id] = (review[t.branch_id] || 0) + 1;
    });
    // งานมอบหมาย ต่อสาขา
    const agg = {};
    const A = b => (agg[b] = agg[b] || { todo: 0, doing: 0, review: 0, overdue: 0, done_today: 0 });
    (mtR.data || []).forEach(t => {
      if (!t.branch_id) return; const a = A(t.branch_id);
      if (t.status === 'done') { if (t.done_at && String(t.done_at).slice(0, 10) === today) a.done_today++; return; }
      if (t.status === 'todo') a.todo++; else if (t.status === 'doing') a.doing++; else if (t.status === 'review') a.review++;
      if (t.due_date && String(t.due_date) < today) a.overdue++;
    });
    const rows = (brR.data || []).map(b => {
      const a = agg[b.branch_id] || { todo: 0, doing: 0, review: 0, overdue: 0, done_today: 0 };
      return { branch_id: b.branch_id, name: b.name,
        mtask_open: a.todo + a.doing + a.review, todo: a.todo, doing: a.doing, mreview: a.review,
        overdue: a.overdue, done_today: a.done_today,
        review_pending: review[b.branch_id] || 0,
        daily_done: dailyDone[b.branch_id] || 0, daily_total: dailyTotal };
    });
    return { ok: true, today, rows };
  }
  async function hrMgrBranchCfgSave(d) {
    d = d || {};
    if (!d.branch_id) return { ok: false, error: 'ไม่ระบุสาขา' };
    const row = {
      branch_id: String(d.branch_id),
      review_notify_on: d.review_notify_on !== false,
      review_before_shift: Math.max(0, Number(d.review_before_shift) || 0),
      review_after_shift: Math.max(0, Number(d.review_after_shift) || 0),
      review_min_count: Math.max(0, Number(d.review_min_count) || 0),
      review_min_hours: Math.max(0, Number(d.review_min_hours) || 0),
      daily_cutoff: (d.daily_cutoff || '').trim() || null,
      updated_at: new Date().toISOString(),
    };
    const { error } = await sb().from('mgr_branch_config').upsert(row, { onConflict: 'branch_id' });
    if (error) return { ok: false, error: error.message };
    return { ok: true };
  }
  // ===== ตั้งค่าแจ้งเตือนกลุ่มพนักงานสาขา (staff-notify) =====
  async function hrStaffNotifyGet() {
    const [brR, cfgR] = await Promise.all([
      sb().from('branches').select('branch_id,name,line_group_id').order('name'),
      sb().from('staff_notify_cfg').select('*'),
    ]);
    const cfgBy = {}; (cfgR.data || []).forEach(c => { cfgBy[c.branch_id] = c; });
    const rows = (brR.data || []).map(b => {
      const c = cfgBy[b.branch_id] || {};
      return {
        branch_id: b.branch_id, name: b.name || b.branch_id,
        has_group: !!b.line_group_id,
        enabled: c.enabled !== false,               // ดีฟอลต์เปิด
        shelf_min: c.shelf_min != null ? c.shelf_min : 3,
        qa_due_days: c.qa_due_days != null ? c.qa_due_days : 2,
        expiry_days: c.expiry_days || '30,14,7,3',
      };
    });
    return { ok: true, rows };
  }
  async function hrStaffNotifySave(d) {
    d = d || {};
    if (!d.branch_id) return { ok: false, error: 'ไม่ระบุสาขา' };
    // ทำความสะอาด expiry_days: ตัวเลขบวก คั่น comma เรียงมาก→น้อย ไม่ซ้ำ
    let exp = String(d.expiry_days || '30,14,7,3').split(/[, ]+/).map(x => parseInt(x, 10)).filter(n => n > 0 && n <= 365);
    exp = [...new Set(exp)].sort((a, b) => b - a);
    if (!exp.length) exp = [30, 14, 7, 3];
    const row = {
      branch_id: String(d.branch_id),
      enabled: d.enabled !== false,
      shelf_min: Math.min(21, Math.max(0, parseInt(d.shelf_min, 10) || 3)),
      qa_due_days: Math.min(30, Math.max(0, parseInt(d.qa_due_days, 10) || 2)),
      expiry_days: exp.join(','),
      updated_at: new Date().toISOString(),
    };
    const { error } = await sb().from('staff_notify_cfg').upsert(row, { onConflict: 'branch_id' });
    if (error) return { ok: false, error: error.message };
    return { ok: true, saved: row };
  }
  // ===== นำเข้าคู่มือ/เอกสาร → คลังความรู้นิดา (nida_knowledge) =====
  async function hrKnowledgeAdd(d) {
    d = d || {};
    const title = String(d.title || '').trim();
    const content = String(d.content || '').trim();
    if (!title || !content) return { ok: false, error: 'ต้องมีชื่อเรื่องและเนื้อหา' };
    const row = {
      category: (d.category || 'training'),          // training = นิดาค้นเจอด้วย knowledge_search แต่ไม่แนบทุก prompt
      title: title.slice(0, 200),
      content: content.slice(0, 20000),
      tags: (d.tags || 'คู่มือ,นำเข้าเอกสาร'),
      source: (d.source || 'นำเข้าเอกสาร'),
      created_by: 'นำเข้าเอกสาร (HR)',
    };
    const { error } = await sb().from('nida_knowledge').insert(row);
    if (error) return { ok: false, error: error.message };
    await logAct('นำเข้าความรู้นิดา', null, row.title);
    return { ok: true };
  }
  async function hrKnowledgeList(p) {
    p = p || {};
    let q = sb().from('nida_knowledge').select('id,category,title,source,tags,active,created_at').order('created_at', { ascending: false }).limit(300);
    if (p.source) q = q.ilike('source', '%' + p.source + '%');
    const { data, error } = await q;
    if (error) return { ok: false, error: error.message };
    return { ok: true, rows: data || [] };
  }
  // ===== ระบบข้อสอบ (HR) =====
  async function hrExamList(p) {
    p = p || {};
    const { data: exams, error } = await sb().from('exams').select('*').order('created_at', { ascending: false }).limit(300);
    if (error) return { ok: false, error: error.message };
    const ids = (exams || []).map(e => e.id);
    const qcount = {}, acount = {}, passcount = {};
    if (ids.length) {
      const [{ data: qs }, { data: ats }] = await Promise.all([
        sb().from('exam_questions').select('exam_id').in('exam_id', ids),
        sb().from('exam_attempts').select('exam_id,emp_id,passed').in('exam_id', ids),
      ]);
      (qs || []).forEach(q => { qcount[q.exam_id] = (qcount[q.exam_id] || 0) + 1; });
      const seenEmp = {};
      (ats || []).forEach(a => { const k = a.exam_id + '|' + a.emp_id; if (!seenEmp[k]) { seenEmp[k] = true; acount[a.exam_id] = (acount[a.exam_id] || 0) + 1; } if (a.passed) passcount[a.exam_id] = (passcount[a.exam_id] || 0) + 1; });
    }
    const rows = (exams || []).map(e => ({ ...e, question_count: qcount[e.id] || 0, taker_count: acount[e.id] || 0, pass_count: passcount[e.id] || 0 }));
    return { ok: true, rows };
  }
  async function hrExamGet(id) {
    if (!id) return { ok: false, error: 'ไม่ระบุชุดข้อสอบ' };
    const [{ data: ex }, { data: qs }, { data: asg }] = await Promise.all([
      sb().from('exams').select('*').eq('id', id).maybeSingle(),
      sb().from('exam_questions').select('*').eq('exam_id', id).order('seq'),
      sb().from('exam_assignees').select('emp_id').eq('exam_id', id),
    ]);
    if (!ex) return { ok: false, error: 'ไม่พบชุดข้อสอบ' };
    return { ok: true, exam: ex, questions: qs || [], assignees: (asg || []).map(a => a.emp_id) };
  }
  // ★ 26 ก.ย. 69 — ลอก "ก./ข./ค./ง." (หรือ 1./a)) ที่ติดมาหน้าตัวเลือกออก
  //   ที่มาของปัญหา: ผู้ออกข้อสอบ (คน/นิดา/คลังข้อสอบ) พิมพ์ตัวอักษรนำไว้ในเนื้อตัวเลือกเอง
  //   แต่หน้าทำข้อสอบ "สุ่มลำดับตัวเลือก" กันลอกกัน → ตัวอักษรที่ฝังมาเลยสลับมั่ว
  //     (เห็นเป็น "ค. … / ก. … / ง. … / ข. …")
  //   กติกาใหม่: เนื้อตัวเลือกต้องไม่มีหมายเลข/ตัวอักษรนำ — หน้าจอเป็นคนใส่ 1. 2. 3. 4. ตามลำดับที่แสดงจริง
  function _stripChoiceLabel(v) {
    let t = String(v == null ? '' : v).trim();
    // ก. ข. ค. ง. จ. ฉ. / 1. 2. / a) b) — รับทั้งจุด วงเล็บ และขีด
    t = t.replace(/^\s*(?:[ก-ฉ]|[1-9][0-9]?|[a-zA-Z])\s*[.)\-:]\s+/, '');
    return t.trim();
  }
  async function hrExamSave(d) {
    d = d || {};
    if (!d.title || !String(d.title).trim()) return { ok: false, error: 'ต้องมีชื่อชุดข้อสอบ' };
    const qs = Array.isArray(d.questions) ? d.questions.filter(q => q && String(q.question || '').trim() && Array.isArray(q.choices) && q.choices.length >= 2) : [];
    if (!qs.length) return { ok: false, error: 'ต้องมีคำถามอย่างน้อย 1 ข้อ (ตัวเลือก ≥ 2)' };
    const row = {
      title: String(d.title).trim(), description: (d.description || '').trim() || null, tags: (d.tags || '').trim() || null, source: (d.source || '').trim() || null,
      pass_percent: Math.min(100, Math.max(1, parseInt(d.pass_percent, 10) || 80)),
      time_limit_min: (d.time_limit_min != null && d.time_limit_min !== '') ? Math.max(0, parseInt(d.time_limit_min, 10)) || null : null,
      max_attempts: Math.min(20, Math.max(1, parseInt(d.max_attempts, 10) || 3)),
      shuffle: d.shuffle !== false,
      show_result: ['full', 'score_until_pass', 'score_only'].includes(d.show_result) ? d.show_result : 'full',
      scope: ['all', 'branch', 'emp'].includes(d.scope) ? d.scope : 'all',
      branch_ids: (d.scope === 'branch' && Array.isArray(d.branch_ids)) ? d.branch_ids : null,
      deadline: (d.deadline || '').trim() || null,
      // ★ 23 ก.ย. 69 — ผลสอบมีผลกับคะแนนวินัย (ตั้งค่าแยกรายชุดข้อสอบ)
      disc_enabled: d.disc_enabled === true,
      disc_threshold: (d.disc_threshold != null && d.disc_threshold !== '') ? Math.min(100, Math.max(1, parseInt(d.disc_threshold, 10) || 0)) || null : null,
      disc_points: Math.max(0, Math.min(100, parseInt(d.disc_points, 10) || 0)),
      disc_bonus_points: Math.max(0, Math.min(100, parseInt(d.disc_bonus_points, 10) || 0)),
      disc_bonus_min: (d.disc_bonus_min != null && d.disc_bonus_min !== '') ? Math.min(100, Math.max(1, parseInt(d.disc_bonus_min, 10) || 0)) || null : null,
      disc_basis: ['first', 'best', 'last'].includes(d.disc_basis) ? d.disc_basis : 'first',
      disc_nodo_points: Math.max(0, Math.min(100, parseInt(d.disc_nodo_points, 10) || 0)),
      updated_at: new Date().toISOString(),
    };
    let examId = d.id;
    // ★ ถ้ายังไม่ได้รันสคริปต์เพิ่มคอลัมน์ (disc_*) ให้ตัดคอลัมน์ที่ยังไม่มีออกแล้วบันทึกต่อ — บันทึกข้อสอบไม่พัง
    const dropMissing = (err) => {
      const m = String((err && err.message) || '').match(/'([a-z0-9_]+)' column|column "([a-z0-9_]+)"/i);
      const col = m ? (m[1] || m[2]) : null;
      if (col && Object.prototype.hasOwnProperty.call(row, col) && /^disc_/.test(col)) { delete row[col]; return col; }
      return null;
    };
    for (let tryN = 0; tryN < 8; tryN++) {
      if (examId) {
        const { error } = await sb().from('exams').update(row).eq('id', examId);
        if (!error) break;
        if (!dropMissing(error)) return { ok: false, error: error.message };
      } else {
        row.status = 'draft'; row.created_by = 'HR';
        const { data: ins, error } = await sb().from('exams').insert(row).select('id').single();
        if (!error) { examId = ins.id; break; }
        if (!dropMissing(error)) return { ok: false, error: error.message };
      }
    }
    if (!examId) return { ok: false, error: 'บันทึกชุดข้อสอบไม่สำเร็จ' };
    // ★ 23 ก.ย. 69 — บันทึกคำถามแบบ "คงรหัสข้อเดิมไว้" (เทียบจากข้อความคำถาม)
    //   เดิม: ลบทิ้งทั้งชุดแล้วใส่ใหม่ → รหัสข้อเปลี่ยนทุกครั้งที่กดบันทึก
    //   ผลเสีย: คำตอบที่พนักงานทำไว้ชี้ไปที่รหัสข้อเก่าที่ถูกลบแล้ว → หน้า "จุดตอบผิดบ่อย" หาข้อไม่เจอ ขึ้นว่าง
    const qrows = qs.map((q, i) => ({ exam_id: examId, seq: i, question: String(q.question).trim(), choices: q.choices.map(c => _stripChoiceLabel(c)), answer: Math.max(0, Math.min(q.choices.length - 1, parseInt(q.answer, 10) || 0)), explain: (q.explain || '').trim() || null, knowledge_ref: (q.knowledge_ref || '').trim() || null }));
    const { data: oldQs } = await sb().from('exam_questions').select('id,question').eq('exam_id', examId);
    const oldByText = {}; (oldQs || []).forEach(q => { const k = String(q.question || '').trim(); if (!(k in oldByText)) oldByText[k] = q.id; });
    const keptIds = new Set(); const toInsert = [];
    for (const r of qrows) {
      const oldId = oldByText[r.question];
      if (oldId != null && !keptIds.has(oldId)) {
        keptIds.add(oldId);
        const { error: uErr } = await sb().from('exam_questions').update({ seq: r.seq, choices: r.choices, answer: r.answer, explain: r.explain, knowledge_ref: r.knowledge_ref }).eq('id', oldId);
        if (uErr) return { ok: false, error: uErr.message };
      } else toInsert.push(r);
    }
    const goneIds = (oldQs || []).map(q => q.id).filter(qid => !keptIds.has(qid));
    if (goneIds.length) await sb().from('exam_questions').delete().in('id', goneIds);
    if (toInsert.length) { const { error: qErr } = await sb().from('exam_questions').insert(toInsert); if (qErr) return { ok: false, error: qErr.message }; }
    // มอบหมายรายคน
    if (row.scope === 'emp' && Array.isArray(d.emp_ids)) {
      await sb().from('exam_assignees').delete().eq('exam_id', examId);
      if (d.emp_ids.length) await sb().from('exam_assignees').insert(d.emp_ids.map(e => ({ exam_id: examId, emp_id: String(e) })));
    }
    await logAct('บันทึกชุดข้อสอบ', null, row.title + ' · ' + qrows.length + ' ข้อ');
    return { ok: true, id: examId, questions: qrows.length };
  }
  async function hrExamSetStatus(id, status) {
    if (!id || !['draft', 'published', 'closed'].includes(status)) return { ok: false, error: 'ค่าไม่ถูกต้อง' };
    const { error } = await sb().from('exams').update({ status, updated_at: new Date().toISOString() }).eq('id', id);
    if (error) return { ok: false, error: error.message };
    return { ok: true };
  }
  async function hrExamDelete(id) {
    if (!id) return { ok: false, error: 'ไม่ระบุ' };
    const { error } = await sb().from('exams').delete().eq('id', id);   // cascade ลบคำถาม/ผล
    if (error) return { ok: false, error: error.message };
    return { ok: true };
  }
  async function hrExamResults(id) {
    if (!id) return { ok: false, error: 'ไม่ระบุ' };
    const [{ data: ex }, { data: ats }, { data: emps }, { data: brs }] = await Promise.all([
      sb().from('exams').select('*').eq('id', id).maybeSingle(),
      sb().from('exam_attempts').select('*').eq('exam_id', id).order('submitted_at', { ascending: false }),
      sb().from('employees').select('emp_id,name,nickname,branch_id,active'),
      sb().from('branches').select('branch_id,name'),
    ]);
    if (!ex) return { ok: false, error: 'ไม่พบชุดข้อสอบ' };
    const brN = {}; (brs || []).forEach(b => brN[b.branch_id] = b.name);
    const empBy = {}; (emps || []).forEach(e => empBy[e.emp_id] = e);
    // สรุปรายคน (ครั้งล่าสุด + ดีสุด)
    const byEmp = {};
    (ats || []).forEach(a => { const m = byEmp[a.emp_id] = byEmp[a.emp_id] || { emp_id: a.emp_id, attempts: 0, best: 0, passed: false, last_at: null, tries: [] }; m.attempts++; if (a.percent > m.best) m.best = a.percent; if (a.passed) m.passed = true; if (!m.last_at || a.submitted_at > m.last_at) { m.last_at = a.submitted_at; m.last_percent = a.percent; }
      // ★ 23 ก.ย. 69 — เก็บรายละเอียดทุกครั้งที่สอบ เพื่อให้ HR กดดูคะแนนแต่ละครั้งได้
      m.tries.push({ attempt_no: a.attempt_no, percent: a.percent, score: a.score, total: a.total, passed: a.passed, submitted_at: a.submitted_at, duration_sec: a.duration_sec });
    });
    Object.values(byEmp).forEach(m => m.tries.sort((x, y) => (Number(x.attempt_no || 0) - Number(y.attempt_no || 0))));
    const takers = Object.values(byEmp).map(m => { const e = empBy[m.emp_id] || {}; return { ...m, name: e.nickname || e.name || m.emp_id, branch: brN[e.branch_id] || e.branch_id || '—', branch_id: e.branch_id || '' }; }).sort((x, y) => (y.best - x.best));
    // ใครยังไม่ทำ (ตาม scope)
    let pool = (emps || []).filter(e => e.active !== false);
    if (ex.scope === 'branch' && Array.isArray(ex.branch_ids)) pool = pool.filter(e => ex.branch_ids.includes(e.branch_id));
    if (ex.scope === 'emp') { const { data: asg } = await sb().from('exam_assignees').select('emp_id').eq('exam_id', id); const set = new Set((asg || []).map(a => a.emp_id)); pool = pool.filter(e => set.has(e.emp_id)); }
    const done = new Set(Object.keys(byEmp));
    const not_done = pool.filter(e => !done.has(e.emp_id)).map(e => ({ emp_id: e.emp_id, name: e.nickname || e.name || e.emp_id, branch: brN[e.branch_id] || e.branch_id || '—' }));
    const passCount = takers.filter(t => t.passed).length;
    // ★ 23 ก.ย. 69 — ผูกสถานะ "หักคะแนนวินัยจากผลสอบ" เข้ากับรายชื่อ (ref = exam:<id>:<emp> / examnodo:<id>:<emp>)
    try {
      const { data: evs } = await sb().from('score_events').select('id,emp_id,points,ref,event_date').like('ref', 'exam%:' + id + ':%');
      const evBy = {}; (evs || []).forEach(v => { evBy[String(v.ref)] = v; });
      takers.forEach(t => {
        const v = evBy['exam:' + id + ':' + t.emp_id]; if (v) t.disc_event = { id: v.id, points: v.points, date: v.event_date };
        const b = evBy['exampass:' + id + ':' + t.emp_id]; if (b) t.bonus_event = { id: b.id, points: b.points, date: b.event_date };
      });
      not_done.forEach(e => { const v = evBy['examnodo:' + id + ':' + e.emp_id]; if (v) { e.disc_event = { id: v.id, points: v.points, date: v.event_date }; } });
    } catch (e) { /* ยังไม่ได้เพิ่มคอลัมน์ ref — ข้ามไป */ }
    return { ok: true, exam: ex, takers, not_done, summary: { takers: takers.length, passed: passCount, target: pool.length, pass_rate: takers.length ? Math.round(passCount / takers.length * 100) : 0 } };
  }
  // ★ 23 ก.ย. 69 — คำนวณคะแนนวินัยย้อนหลังจาก "ผลสอบที่มีอยู่แล้ว"
  //   ใช้กับคนที่สอบไปก่อนเปิดใช้กติกา หรือเมื่อ HR แก้เกณฑ์แล้วอยากให้ตรงกันทั้งชุด
  //   ลงวันที่ตาม "วันที่สอบจริง" ของครั้งที่ใช้ตัดสิน · รันซ้ำได้ (ยึดตามเกณฑ์ปัจจุบันเสมอ)
  async function hrExamDiscApply(id, by) {
    if (!id) return { ok: false, error: 'ไม่ระบุชุดข้อสอบ' };
    const { data: ex } = await sb().from('exams').select('*').eq('id', id).maybeSingle();
    if (!ex) return { ok: false, error: 'ไม่พบชุดข้อสอบ' };
    if (ex.disc_enabled !== true) return { ok: false, error: 'ชุดนี้ยังไม่ได้เปิด "ให้ผลสอบมีผลกับคะแนนวินัย"' };
    const pts = Math.abs(parseInt(ex.disc_points, 10) || 0);
    const bonus = Math.abs(parseInt(ex.disc_bonus_points, 10) || 0);
    if (!pts && !bonus) return { ok: false, error: 'ชุดนี้ยังไม่ได้ตั้งคะแนนหักหรือคะแนนบวก' };
    const thr = (ex.disc_threshold != null && ex.disc_threshold !== '') ? Number(ex.disc_threshold) : Number(ex.pass_percent || 80);
    const bthr = (ex.disc_bonus_min != null && ex.disc_bonus_min !== '') ? Number(ex.disc_bonus_min) : Number(ex.pass_percent || 80);
    const basis = ['first', 'best', 'last'].includes(ex.disc_basis) ? ex.disc_basis : 'first';
    const [{ data: ats }, { data: emps }, { data: evs }] = await Promise.all([
      sb().from('exam_attempts').select('emp_id,attempt_no,percent,submitted_at').eq('exam_id', id),
      sb().from('employees').select('emp_id,name,nickname'),
      sb().from('score_events').select('id,ref').like('ref', 'exam%:' + id + ':%'),
    ]);
    const empBy = {}; (emps || []).forEach(e => empBy[e.emp_id] = e);
    const evBy = {}; (evs || []).forEach(v => evBy[String(v.ref)] = v);
    const byEmp = {};
    (ats || []).forEach(a => { (byEmp[a.emp_id] || (byEmp[a.emp_id] = [])).push(a); });
    const title = String(ex.title || 'แบบทดสอบ').slice(0, 60);
    let added = 0, bonusAdded = 0, removed = 0, kept = 0;
    for (const empId of Object.keys(byEmp)) {
      const list = byEmp[empId].slice().sort((x, y) => Number(x.attempt_no || 0) - Number(y.attempt_no || 0));
      let pick, useLabel;
      if (basis === 'best') { pick = list.slice().sort((x, y) => (Number(y.percent) || 0) - (Number(x.percent) || 0))[0]; useLabel = 'คะแนนดีที่สุด'; }
      else if (basis === 'last') { pick = list[list.length - 1]; useLabel = 'คะแนนครั้งล่าสุด'; }
      else { pick = list[0]; useLabel = 'คะแนนครั้งแรก'; }
      const usePct = Number(pick.percent) || 0;
      const when = String(pick.submitted_at || '').slice(0, 10) || bkkToday();
      const emp = empBy[empId] || { emp_id: empId };
      // --- หักคะแนน ---
      if (pts) {
        const ref = 'exam:' + id + ':' + empId, has = evBy[ref];
        if (usePct < thr && !has) {
          await examScoreEvent({ emp, ref, rule_key: 'exam_fail', points: -pts, event_date: when, by,
            label: 'สอบไม่ผ่านเกณฑ์: ' + title, note: useLabel + ' ' + usePct + '% (เกณฑ์ ' + thr + '%)' });
          added++;
        } else if (usePct >= thr && has) { await examScoreEventDel(has.id); removed++; }
        else if (has) kept++;
      }
      // --- บวกคะแนน ---
      if (bonus) {
        const bref = 'exampass:' + id + ':' + empId, bhas = evBy[bref];
        if (usePct >= bthr && !bhas) {
          await examScoreEvent({ emp, ref: bref, rule_key: 'exam_pass', points: bonus, event_date: when, by,
            label: 'สอบผ่านเกณฑ์: ' + title, note: useLabel + ' ' + usePct + '% (เกณฑ์บวกคะแนน ' + bthr + '%)' });
          bonusAdded++;
        } else if (usePct < bthr && bhas) { await examScoreEventDel(bhas.id); removed++; }
        else if (bhas) kept++;
      }
    }
    await logAct('คำนวณคะแนนวินัยจากผลสอบ', null, title + ' · หัก ' + added + ' · บวก ' + bonusAdded + ' · ยกเลิก ' + removed);
    return { ok: true, added, bonus_added: bonusAdded, removed, kept, takers: Object.keys(byEmp).length };
  }
  async function examScoreEvent({ emp, ref, rule_key, label, note, points, event_date, by }) {
    const { data: ins } = await sb().from('score_events')
      .insert({ emp_id: emp.emp_id, event_date: event_date || bkkToday(), rule_key, label, points, note, ref, created_by: by || 'สำนักงาน (HR)' })
      .select('id').maybeSingle();
    try {
      await sb().from('emp_notifications').insert({
        emp_id: emp.emp_id, kind: points > 0 ? 'score_add' : 'score_deduct',
        title: points > 0 ? ('🎉 ได้รับคะแนนเพิ่ม ' + points + ' คะแนน') : ('คะแนนวินัยถูกหัก ' + Math.abs(points) + ' คะแนน'),
        body: 'เหตุผล: ' + label + '\n' + note + '\nดูคะแนนรวมล่าสุดในหน้า "สถานะของฉัน"',
        ref: ins ? ('score:' + ins.id) : 'score', created_by: by || 'สำนักงาน (HR)',
      });
    } catch (_e) { /* ข้าม */ }
    return ins;
  }
  async function examScoreEventDel(evId) {
    await sb().from('score_events').delete().eq('id', evId);
    try { await sb().from('emp_notifications').delete().eq('ref', 'score:' + evId); } catch (_e) { }
  }
  // ★ 23 ก.ย. 69 — หักคะแนนวินัย "คนที่ไม่ทำข้อสอบเลย" (HR กดยืนยันเอง · ปกติทำหลังหมดเขต)
  //   หักซ้ำไม่ได้ — ผูก ref = 'examnodo:<examId>:<empId>' กันไว้
  async function hrExamDiscNoDo(id, by) {
    if (!id) return { ok: false, error: 'ไม่ระบุชุดข้อสอบ' };
    const r = await hrExamResults(id);
    if (!r.ok) return r;
    const ex = r.exam || {};
    const pts = Math.abs(parseInt(ex.disc_nodo_points, 10) || 0);
    if (!pts) return { ok: false, error: 'ชุดนี้ยังไม่ได้ตั้งคะแนนหักสำหรับคนที่ไม่ทำข้อสอบ' };
    const targets = (r.not_done || []).filter(e => !e.disc_event);
    if (!targets.length) return { ok: true, done: 0, msg: 'ไม่มีใครต้องหักเพิ่ม (หักครบแล้ว หรือทุกคนทำข้อสอบแล้ว)' };
    const today = bkkToday();
    const label = 'ไม่ทำแบบทดสอบตามกำหนด: ' + String(ex.title || 'แบบทดสอบ').slice(0, 60);
    const note = 'หมดเขต ' + (ex.deadline || today) + ' · ไม่มีการส่งคำตอบ';
    let done = 0;
    for (const e of targets) {
      const ref = 'examnodo:' + id + ':' + e.emp_id;
      const { data: ins, error } = await sb().from('score_events')
        .insert({ emp_id: e.emp_id, event_date: today, rule_key: 'exam_nodo', label, points: -pts, note, ref })
        .select('id').maybeSingle();
      if (error) continue;
      done++;
      try {
        await sb().from('emp_notifications').insert({
          emp_id: e.emp_id, kind: 'score_deduct',
          title: 'คะแนนวินัยถูกหัก ' + pts + ' คะแนน',
          body: 'เหตุผล: ' + label + '\n' + note + '\nดูคะแนนรวมล่าสุดในหน้า "สถานะของฉัน"',
          ref: ins ? ('score:' + ins.id) : 'score', created_by: by || 'สำนักงาน (HR)',
        });
      } catch (_e) { /* ข้าม */ }
    }
    try { await sb().from('exams').update({ disc_nodo_done_at: new Date().toISOString() }).eq('id', id); } catch (_e) { }
    await logAct('หักคะแนนวินัย (ไม่ทำแบบทดสอบ)', null, ex.title + ' · ' + done + ' คน · คนละ ' + pts + ' คะแนน');
    return { ok: true, done, points: pts };
  }
  // จุดที่พนักงานตอบผิดบ่อย — รวม %ผิดรายข้อ (นับจาก "ครั้งแรก" ของแต่ละคน = สะท้อนความเข้าใจตั้งต้น)
  async function hrExamWrongSpots(id) {
    if (!id) return { ok: false, error: 'ไม่ระบุ' };
    const [{ data: ex }, { data: qs }, { data: ats }] = await Promise.all([
      sb().from('exams').select('id,title').eq('id', id).maybeSingle(),
      sb().from('exam_questions').select('id,seq,question,answer,choices,knowledge_ref').eq('exam_id', id).order('seq'),
      sb().from('exam_attempts').select('emp_id,attempt_no,answers').eq('exam_id', id),
    ]);
    if (!ex) return { ok: false, error: 'ไม่พบชุดข้อสอบ' };
    // ครั้งแรกของแต่ละคน
    const firstBy = {};
    (ats || []).forEach(a => { const cur = firstBy[a.emp_id]; if (!cur || a.attempt_no < cur.attempt_no) firstBy[a.emp_id] = a; });
    const first = Object.values(firstBy);
    const takers = first.length;
    const stat = {}; (qs || []).forEach(q => stat[q.id] = { wrong: 0, ans: 0 });
    // ★ 23 ก.ย. 69 — รองรับคำตอบเก่าที่ "รหัสข้อ" ไม่ตรง (เกิดจากการบันทึกข้อสอบทับก่อนแก้บั๊ก)
    //   ถ้าหารหัสไม่เจอเลย และจำนวนข้อเท่ากัน → เทียบตามลำดับข้อแทน (คำตอบเก็บเรียงตาม seq อยู่แล้ว)
    let matchedAny = false;
    first.forEach(a => { (a.answers || []).forEach(d => { if (stat[d.q_id]) matchedAny = true; }); });
    first.forEach(a => {
      const arr = a.answers || [];
      const byPos = !matchedAny && arr.length === (qs || []).length;
      arr.forEach((d, i) => {
        const s = byPos ? stat[(qs[i] || {}).id] : stat[d.q_id];
        if (!s) return;
        s.ans++; if (!d.correct) s.wrong++;
      });
    });
    const qMap = {}; (qs || []).forEach(q => qMap[q.id] = q);
    const spots = (qs || []).map(q => { const s = stat[q.id] || { wrong: 0, ans: 0 }; const denom = s.ans || takers; const pct = denom ? Math.round(s.wrong / denom * 100) : 0; const ch = Array.isArray(q.choices) ? q.choices : []; return { q_id: q.id, seq: q.seq, question: q.question, wrong: s.wrong, answered: denom, wrong_pct: pct, correct_text: ch[q.answer] || '', knowledge_ref: q.knowledge_ref || '' }; })
      .sort((a, b) => b.wrong_pct - a.wrong_pct);
    return { ok: true, exam: ex, takers, spots };
  }
  // ============================================================
  // QSSI · เช็คลิสต์ส่งงาน + บันทึกผลตรวจ + สรุป/แดชบอร์ด
  // ★ 9 ก.ย. 2569 — หน้า "เตรียมรับตรวจ" เดิมบอกแต่ว่า "ควรทำอะไร" แต่ไม่มีที่ให้กดส่งงาน
  //   รอบนี้ทำเป็นเช็คลิสต์จริง: ติ๊ก + แนบรูป (หรือพิมพ์รายงานถ้าถ่ายรูปไม่ได้) + บันทึกว่าใครทำ
  // ============================================================
  const QSSI_CATS = ['S', 'A', 'V', 'E', 'Q', 'C', 'QMS', 'Process'];
  const QSSI_CAT_NAME = { S: 'Service — บริการ', A: 'Assortment — สินค้า', V: 'Value — สื่อ/ป้าย/ราคา', E: 'Environment — สะดวก/ปลอดภัย', Q: 'Quality — คุณภาพสินค้า', C: 'Cleanliness — ความสะอาด', QMS: 'QMS — เอกสาร/การจัดการ', Process: 'Process — ความรู้พนักงาน' };
  function qssiCycle(x) { const d = x ? String(x) : bkkToday(); return d.slice(0, 7); }

  // รายการเช็คลิสต์ + สถานะของรอบนี้ + "เคยพลาดข้อไหน" จากใบตรวจจริง
  async function hrQssiItems(p) {
    p = p || {};
    const branch = String(p.branch_id || '');
    if (!branch) return { ok: false, error: 'ยังไม่ได้เลือกสาขา' };
    const cycle = qssiCycle(p.cycle);
    const [itR, lgR, fdR, emR, asR] = await Promise.all([
      sb().from('qssi_check_items').select('*').eq('active', true).order('sort'),
      sb().from('qssi_check_logs').select('*').eq('branch_id', branch).eq('cycle', cycle).order('created_at', { ascending: false }),
      sb().from('qssi_findings').select('cat,item_no,question,finding,score,max_score,inspect_date').eq('branch_id', branch).order('inspect_date', { ascending: false }).limit(120),
      sb().from('employees').select('emp_id,name,nickname').eq('branch_id', branch).eq('active', true).order('emp_id'),
      sb().from('qssi_assignments').select('*').eq('branch_id', branch).eq('cycle', cycle),
    ]);
    if (itR.error) return { ok: false, error: itR.error.message + ' (ยังไม่ได้รัน supabase/qssi_check.sql?)' };
    const logs = lgR.data || [];
    const byItem = {};
    logs.forEach(l => { if (!byItem[l.item_id]) byItem[l.item_id] = l; });
    // ข้อบกพร่องจริงจากใบตรวจ จัดกลุ่มตามหมวด เพื่อโชว์ว่า "หมวดนี้เคยโดนหักอะไร"
    const lostByCat = {};
    (fdR.data || []).forEach(f => {
      const lost = (Number(f.max_score) || 0) - (Number(f.score) || 0);
      if (lost <= 0) return;
      (lostByCat[f.cat] = lostByCat[f.cat] || []).push({ ข้อ: f.item_no, เรื่อง: f.question, ที่พบ: f.finding, เสีย: +lost.toFixed(2), รอบ: f.inspect_date });
    });
    Object.keys(lostByCat).forEach(k => { lostByCat[k].sort((a, b) => b.เสีย - a.เสีย); lostByCat[k] = lostByCat[k].slice(0, 4); });

    const asgBy = {};
    (asR.data || []).forEach(a => { (asgBy[a.item_id] = asgBy[a.item_id] || []).push(a); });
    const items = (itR.data || []).map(it => ({ ...it, log: byItem[it.id] || null, assigns: asgBy[it.id] || [] }));
    const groups = QSSI_CATS.map(c => {
      const list = items.filter(x => x.cat === c);
      // ★ 10 ก.ย. 2569 — status 'draft' = เก็บรูปไว้แต่ยังไม่กดส่ง ต้องไม่นับว่าเสร็จ
      return { cat: c, name: QSSI_CAT_NAME[c] || c, total: list.length, done: list.filter(x => qssiDone(x.log)).length, lost: lostByCat[c] || [], items: list };
    }).filter(g => g.total);
    return {
      ok: true, cycle, branch_id: branch, groups,
      total: items.length, done: items.filter(x => x.log).length,
      employees: (emR.data || []).map(e => ({ emp_id: e.emp_id, name: e.nickname || e.name })),
      assigned: (asR.data || []).length,
    };
  }

  // ผจก. มอบหมายหัวข้อให้พนักงาน — ส่งมาทั้งชุดของรอบเดือนนั้น แล้วเขียนทับ
  const qssiDone = l => !!l && String(l.status || 'done') === 'done';
  // ★ 10 ก.ย. 2569 — ผจก./HR คอมเมนต์งาน QSSI ที่พนักงานส่งมา + วงจุดที่ต้องแก้บนรูป
  //   need_fix = true → พนักงานเห็นกล่องแดง "ขอให้แก้งาน" ในหน้า qssi/
  //   พอพนักงานเพิ่มรูปตอบกลับ ระบบจะปลด need_fix ให้เอง (ดู addQssiPhotos ใน shared/supabase.js)
  async function hrQssiComment(p) {
    p = p || {};
    const id = Number(p.log_id || 0);
    if (!id) return { ok: false, error: 'ไม่ระบุงาน' };
    const note = String(p.note || '').trim();
    const mk = Array.isArray(p.markup) ? p.markup : [];
    if (!note && !mk.length) return { ok: false, error: 'พิมพ์คอมเมนต์ หรือวงจุดที่ต้องแก้อย่างน้อยอย่างใดอย่างหนึ่ง' };
    const urls = [];
    for (const m of mk) {
      if (typeof m === 'string' && m.startsWith('data:')) {
        try { urls.push(await window.HR.uploadPhoto('employee-docs', 'qssi/mgr' + id + '_' + Date.now() + '_' + urls.length + '.jpg', m)); } catch (e) { console.warn('qssi markup', e); }
      } else if (typeof m === 'string' && m) urls.push(m);
    }
    const upd = {
      mgr_note: note || null,
      mgr_by: (p.by || 'ผู้จัดการ'),
      mgr_at: new Date().toISOString(),
      need_fix: p.need_fix === true,
    };
    if (urls.length) upd.mgr_photos = urls;
    const { error } = await sb().from('qssi_check_logs').update(upd).eq('id', id);
    if (error) return { ok: false, error: error.message };
    await logAct(p.need_fix === true ? 'ขอให้แก้งาน QSSI' : 'คอมเมนต์งาน QSSI', null, 'log ' + id + (note ? (' · ' + note) : '') + (urls.length ? (' · วงจุด ' + urls.length + ' รูป') : ''));
    return { ok: true, photos: urls.length };
  }
  async function hrQssiAssignSave(p) {
    const d = (p && p.data) || {};
    const branch = String(d.branch_id || '');
    const cycle = qssiCycle(d.cycle);
    if (!branch) return { ok: false, error: 'ไม่ระบุสาขา' };
    const rows = (Array.isArray(d.rows) ? d.rows : []).filter(r => r && r.item_id && r.emp_id);
    await sb().from('qssi_assignments').delete().eq('branch_id', branch).eq('cycle', cycle);
    if (rows.length) {
      const { error } = await sb().from('qssi_assignments').insert(rows.map(r => ({
        branch_id: branch, cycle, item_id: Number(r.item_id),
        emp_id: String(r.emp_id), emp_name: (r.emp_name || '').trim() || null,
        due_date: (r.due_date || '').trim() || null, created_by: d.created_by || 'ผจก.',
      })));
      if (error) return { ok: false, error: error.message };
    }
    await logAct('มอบหมายงานเตรียมตรวจ QSSI', null, branch + ' · รอบ ' + cycle + ' · ' + rows.length + ' รายการ');
    return { ok: true, count: rows.length };
  }

  // ส่งงาน 1 ข้อ — รูปเป็น data URL จะอัปขึ้น Storage ให้เอง
  async function hrQssiSubmit(p) {
    p = p || {};
    const d = p.data || {};
    if (!d.branch_id || !d.item_id) return { ok: false, error: 'ข้อมูลไม่ครบ' };
    const { data: it } = await sb().from('qssi_check_items').select('*').eq('id', Number(d.item_id)).maybeSingle();
    if (!it) return { ok: false, error: 'ไม่พบรายการนี้' };
    const photos = [];
    for (const ph of (Array.isArray(d.photos) ? d.photos : [])) {
      if (!ph) continue;
      if (typeof ph === 'string' && /^https?:/i.test(ph)) { photos.push(ph); continue; }
      try { photos.push(await window.HR.uploadPhoto('employee-docs', 'qssi/' + d.branch_id + '_' + d.item_id + '_' + Date.now() + '_' + photos.length + '.jpg', ph)); } catch (e) { /* รูปพังไม่ให้ล้มทั้งงาน */ }
    }
    const note = String(d.note || '').trim();
    if (it.need_photo && !photos.length && !note) return { ok: false, error: 'ข้อนี้ต้องแนบรูป — ถ้าถ่ายรูปไม่ได้จริง ๆ ให้พิมพ์รายงานสิ่งที่ทำแทน' };
    if (!it.need_photo && !note && !photos.length) return { ok: false, error: 'พิมพ์รายงานสั้น ๆ ว่าทำอะไรไปบ้าง' };
    const row = {
      branch_id: String(d.branch_id), cycle: qssiCycle(d.cycle), item_id: Number(d.item_id),
      emp_id: d.emp_id ? String(d.emp_id) : null, emp_name: (d.emp_name || '').trim() || null,
      photos: photos.length ? photos : null, note: note || null,
      status: d.status === 'issue' ? 'issue' : 'done',
    };
    const { error } = await sb().from('qssi_check_logs').insert(row);
    if (error) return { ok: false, error: error.message };
    await logAct('ส่งงานเตรียมตรวจ QSSI', null, it.title + ' · ' + (row.emp_name || '-'));
    return { ok: true, photos: photos.length };
  }

  async function hrQssiUndo(p) {
    if (!p || !p.id) return { ok: false, error: 'ไม่ระบุ' };
    const { error } = await sb().from('qssi_check_logs').delete().eq('id', Number(p.id));
    if (error) return { ok: false, error: error.message };
    return { ok: true };
  }

  // ผจก. คีย์ผลตรวจเอง — เก็บทั้งคะแนนรายหมวด ข้อบกพร่องรายข้อ และสินค้าขาด
  async function hrQssiAuditSave(p) {
    const d = (p && p.data) || {};
    if (!d.branch_id || !d.inspect_date) return { ok: false, error: 'ต้องมีสาขาและวันที่ตรวจ' };
    const N = (v) => (v === '' || v == null || isNaN(Number(v))) ? null : Number(v);
    const key = 'qssi_' + d.branch_id + '_' + String(d.inspect_date).replace(/-/g, '');
    // ★★ 27 ก.ย. 69 — ดูก่อนว่าใบนี้มีอยู่แล้วหรือยัง — เพื่อแยก "บันทึกใหม่" กับ "แก้ไขของเก่า"
    //   ในร่องรอยการใช้งาน ค่า QSSI กระทบเงินเดือน จึงต้องรู้ว่าใครแก้ตัวเลขเมื่อไหร่
    const { data: _before } = await sb().from('audit_reports')
      .select('report_key,score,result,inspector,round').eq('report_key', key).maybeSingle();
    const who = String((p && p.actor) || '').trim() || 'สำนักงาน (HR)';
    const row = {
      report_key: key, branch_id: String(d.branch_id), branch_code: String(d.branch_id),
      round: N(d.round) || 1, inspector: (d.inspector || '').trim() || null, inspect_date: d.inspect_date,
      score: N(d.score), max_score: N(d.max_score) || 1000,
      s: N(d.s), a: N(d.a), v: N(d.v), e: N(d.e), q: N(d.q), c: N(d.c), qms: N(d.qms),
      result: N(d.result), process: N(d.process), stockout: N(d.stockout), qssi_adjust: N(d.qssi_adjust),
      source: who, extra: d.extra || null,
    };
    const { error } = await sb().from('audit_reports').upsert(row, { onConflict: 'report_key' });
    if (error) return { ok: false, error: error.message };

    const finds = Array.isArray(d.findings) ? d.findings.filter(f => f && (f.cat || '').trim()) : [];
    await sb().from('qssi_findings').delete().eq('branch_id', row.branch_id).eq('inspect_date', row.inspect_date);
    if (finds.length) {
      const fr = finds.map(f => ({
        branch_id: row.branch_id, inspect_date: row.inspect_date, round: row.round,
        cat: String(f.cat).trim(), item_no: (f.item_no || '').trim() || null,
        question: (f.question || '').trim() || null, finding: (f.finding || '').trim() || null,
        reason: (f.reason || '').trim() || null, evidence: (f.evidence || '').trim() || null,
        score: N(f.score), max_score: N(f.max_score),
        car_code: (f.car_code || '').trim() || null, car_before: (f.car_before || '').trim() || null, car_after: (f.car_after || '').trim() || null,
      }));
      const { error: fe } = await sb().from('qssi_findings').insert(fr);
      if (fe) return { ok: false, error: 'บันทึกข้อบกพร่องไม่สำเร็จ: ' + fe.message };
    }
    const stk = Array.isArray(d.stockouts) ? d.stockouts.filter(x => x && (x.product || x.sku)) : [];
    await sb().from('qssi_stockout').delete().eq('branch_id', row.branch_id).eq('inspect_date', row.inspect_date);
    if (stk.length) {
      await sb().from('qssi_stockout').insert(stk.map(x => ({
        branch_id: row.branch_id, inspect_date: row.inspect_date,
        sku: (x.sku || '').trim() || null, product: (x.product || '').trim() || null,
        top_rank: N(x.top_rank), cause: (x.cause || '').trim() || null, bucket: (x.bucket || '').trim() || null,
      })));
    }
    const _chg = [];
    if (_before) {
      if (Number(_before.score) !== Number(row.score)) _chg.push('คะแนนรวม ' + (_before.score == null ? '-' : _before.score) + '→' + (row.score == null ? '-' : row.score));
      if (Number(_before.result) !== Number(row.result)) _chg.push('Result ' + (_before.result == null ? '-' : _before.result) + '→' + (row.result == null ? '-' : row.result));
      if ((_before.inspector || '') !== (row.inspector || '')) _chg.push('ผู้ตรวจ');
      if (Number(_before.round) !== Number(row.round)) _chg.push('ครั้งที่ ' + _before.round + '→' + row.round);
    }
    await logAct(_before ? 'แก้ไขผลตรวจ QSSI' : 'บันทึกผลตรวจ QSSI', null,
      row.branch_id + ' · ' + row.inspect_date + ' · ข้อบกพร่อง ' + finds.length + ' ข้อ'
      + (_chg.length ? (' · แก้: ' + _chg.join(', ')) : ''), who);
    return { ok: true, findings: finds.length, stockouts: stk.length, edited: !!_before };
  }

  // ★★ 27 ก.ย. 69 — อ่านใบตรวจที่บันทึกไว้กลับมาเพื่อแก้
  //   เดิมมีแต่ "เขียนเข้า" กับ "สรุปรายเดือน" — ไม่มีทางดึงใบเดิมกลับขึ้นมาใส่ฟอร์ม
  //   คนคียจึงต้องพิมพ์ใหม่ทั้งใบ (คะแนน 13 ช่อง + ข้อบกพร่องทุกข้อ) แค่จะแก้เลขเดียว
  async function hrQssiAuditList(p) {
    p = p || {};
    let q = sb().from('audit_reports')
      .select('report_key,branch_id,inspect_date,round,inspector,score,max_score,result,source')
      .order('inspect_date', { ascending: false }).limit(60);
    if (p.branch_id) q = q.eq('branch_id', String(p.branch_id));
    const { data, error } = await q;
    if (error) return { ok: false, error: error.message };
    return { ok: true, rows: data || [] };
  }

  async function hrQssiAuditGet(p) {
    p = p || {};
    const br = String((p && p.branch_id) || ''), dt = String((p && p.inspect_date) || '');
    if (!br || !dt) return { ok: false, error: 'ต้องระบุสาขาและวันที่ตรวจ' };
    const [auR, fdR, stR] = await Promise.all([
      sb().from('audit_reports').select('*').eq('branch_id', br).eq('inspect_date', dt).maybeSingle(),
      sb().from('qssi_findings').select('*').eq('branch_id', br).eq('inspect_date', dt).order('id', { ascending: true }),
      sb().from('qssi_stockout').select('*').eq('branch_id', br).eq('inspect_date', dt).order('id', { ascending: true }),
    ]);
    if (auR.error) return { ok: false, error: auR.error.message };
    if (!auR.data) return { ok: true, found: false };
    return { ok: true, found: true, audit: auR.data, findings: fdR.data || [], stockouts: stR.data || [] };
  }

  // สรุปรายเดือน — กดเข้าไปดูรายละเอียดได้
  async function hrQssiMonth(p) {
    p = p || {};
    const branch = String(p.branch_id || '');
    const [auR, fdR, stR, lgR, itR, noR] = await Promise.all([
      branch ? sb().from('audit_reports').select('*').eq('branch_id', branch).order('inspect_date', { ascending: false }).limit(60)
             : sb().from('audit_reports').select('*').order('inspect_date', { ascending: false }).limit(120),
      branch ? sb().from('qssi_findings').select('*').eq('branch_id', branch).limit(600) : sb().from('qssi_findings').select('*').limit(900),
      branch ? sb().from('qssi_stockout').select('*').eq('branch_id', branch).limit(400) : sb().from('qssi_stockout').select('*').limit(600),
      branch ? sb().from('qssi_check_logs').select('cycle,item_id,emp_name,status').eq('branch_id', branch).limit(2000) : sb().from('qssi_check_logs').select('cycle,item_id,emp_name,status,branch_id').limit(3000),
      sb().from('qssi_check_items').select('id,cat,title').eq('active', true),
      branch ? sb().from('qssi_notes').select('*').eq('branch_id', branch).order('cycle', { ascending: false }).limit(24) : sb().from('qssi_notes').select('*').order('cycle', { ascending: false }).limit(40),
    ]);
    const itBy = {}; (itR.data || []).forEach(x => itBy[x.id] = x);
    const months = {};
    const M = (k) => (months[k] = months[k] || { cycle: k, audits: [], findings: [], stockouts: [], checks: 0, checkers: {}, notes: [] });
    (auR.data || []).forEach(r => M(String(r.inspect_date).slice(0, 7)).audits.push(r));
    (fdR.data || []).forEach(f => M(String(f.inspect_date).slice(0, 7)).findings.push(f));
    (stR.data || []).forEach(x => M(String(x.inspect_date).slice(0, 7)).stockouts.push(x));
    (lgR.data || []).forEach(l => { const m = M(l.cycle); m.checks++; if (l.emp_name) m.checkers[l.emp_name] = (m.checkers[l.emp_name] || 0) + 1; });
    (noR.data || []).forEach(n => M(n.cycle).notes.push(n));
    const rows = Object.values(months).sort((a, b) => b.cycle.localeCompare(a.cycle)).map(m => {
      const au = m.audits[0] || null;
      const lost = m.findings.reduce((t, f) => t + Math.max(0, (Number(f.max_score) || 0) - (Number(f.score) || 0)), 0);
      const byCat = {};
      m.findings.forEach(f => { const l = Math.max(0, (Number(f.max_score) || 0) - (Number(f.score) || 0)); byCat[f.cat] = (byCat[f.cat] || 0) + l; });
      return {
        cycle: m.cycle,
        result: au ? au.result : null, process: au ? au.process : null, score: au ? au.score : null,
        inspect_date: au ? au.inspect_date : null, inspector: au ? au.inspector : null,
        cats: au ? { S: au.s, A: au.a, V: au.v, E: au.e, Q: au.q, C: au.c, QMS: au.qms } : null,
        findings: m.findings.map(f => ({ ...f, lost: +Math.max(0, (Number(f.max_score) || 0) - (Number(f.score) || 0)).toFixed(2) })).sort((a, b) => b.lost - a.lost),
        lost: +lost.toFixed(2), lost_by_cat: byCat,
        stockouts: m.stockouts,
        checks: m.checks,
        checkers: Object.entries(m.checkers).sort((a, b) => b[1] - a[1]).map(([n, c]) => n + ' (' + c + ')'),
        notes: m.notes,
      };
    });
    return { ok: true, branch_id: branch || null, months: rows, item_names: itBy };
  }

  // แดชบอร์ด — เทียบเดือนและเทียบสาขา
  async function hrQssiDash() {
    const [auR, fdR, brR] = await Promise.all([
      sb().from('audit_reports').select('*').order('inspect_date', { ascending: true }).limit(300),
      sb().from('qssi_findings').select('branch_id,inspect_date,cat,item_no,question,score,max_score').limit(1200),
      sb().from('branches').select('branch_id,name'),
    ]);
    const brN = {}; (brR.data || []).forEach(b => brN[b.branch_id] = b.name);
    const cycles = [...new Set((auR.data || []).map(r => String(r.inspect_date).slice(0, 7)))].sort();
    const branches = [...new Set((auR.data || []).map(r => r.branch_id))].sort();
    const cell = {};
    (auR.data || []).forEach(r => { cell[r.branch_id + '|' + String(r.inspect_date).slice(0, 7)] = r; });
    const grid = branches.map(b => ({
      branch_id: b, name: brN[b] || b,
      months: cycles.map(c => { const r = cell[b + '|' + c]; return r ? { cycle: c, result: Number(r.result), process: Number(r.process), score: Number(r.score), cats: { S: r.s, A: r.a, V: r.v, E: r.e, Q: r.q, C: r.c, QMS: r.qms } } : { cycle: c, result: null }; }),
    }));
    // ข้อที่โดนซ้ำมากสุด (ทุกสาขา)
    const rep = {};
    (fdR.data || []).forEach(f => {
      const lost = Math.max(0, (Number(f.max_score) || 0) - (Number(f.score) || 0));
      if (lost <= 0) return;
      const k = f.cat + '|' + (f.item_no || '');
      const o2 = rep[k] = rep[k] || { cat: f.cat, item_no: f.item_no, question: f.question, times: 0, lost: 0, branches: {} };
      o2.times++; o2.lost += lost; o2.branches[brN[f.branch_id] || f.branch_id] = true;
    });
    const repeats = Object.values(rep).map(x => ({ ...x, lost: +x.lost.toFixed(2), branches: Object.keys(x.branches) }))
      .sort((a, b) => (b.times - a.times) || (b.lost - a.lost)).slice(0, 12);
    // เฉลี่ยรายหมวดทุกสาขา
    const catAvg = {};
    ['s', 'a', 'v', 'e', 'q', 'c', 'qms'].forEach(k => {
      const vals = (auR.data || []).map(r => Number(r[k])).filter(v => !isNaN(v));
      catAvg[k.toUpperCase()] = vals.length ? +(vals.reduce((x, y) => x + y, 0) / vals.length).toFixed(1) : null;
    });
    return { ok: true, cycles, grid, repeats, cat_avg: catAvg };
  }

  async function hrQssiNoteSave(p) {
    const d = (p && p.data) || {};
    if (!d.branch_id || !d.cycle || !String(d.body || '').trim()) return { ok: false, error: 'ข้อมูลไม่ครบ' };
    const { error } = await sb().from('qssi_notes').insert({ branch_id: String(d.branch_id), cycle: String(d.cycle), body: String(d.body).trim(), created_by: d.created_by || 'นิดา (AI)' });
    if (error) return { ok: false, error: error.message };
    return { ok: true };
  }

  // ============================================================
  // คลังข้อสอบคู่มือ (course_quiz) → ชุดแบบทดสอบ (exams)
  // ★ 9 ก.ย. 2569 — เดิมสร้างชุดสอบต้องพิมพ์คำถามเองทีละข้อ ทั้งที่มีคลังข้อสอบ
  //   ที่ตรวจย้อนกับคู่มือแล้ว 753 ข้อนอนอยู่ · เชื่อมสองระบบเข้าหากันซะ
  //   ⚠ ชนิด 'order' (เรียงลำดับ) ใช้ไม่ได้ เพราะเฉลยเป็น "2,0,3,1" แต่ exam_questions
  //     เก็บเฉลยเป็นเลขช้อยส์ตัวเดียว จึงกรองออกทุกที่
  // ============================================================
  const BANK_KIND_TH = { rule: 'กฎ/เกณฑ์ที่ต้องรู้', situation: 'เจอสถานการณ์นี้ทำยังไง', term: 'ศัพท์/นิยาม', why: 'ทำไมต้องทำแบบนั้น', safety: 'ข้อห้าม/ความปลอดภัย' };

  function bankShuffle(a) {
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); const t = a[i]; a[i] = a[j]; a[j] = t; }
    return a;
  }
  function bankRef(r) { return String(r.course_code || '') + '|' + String(r.lesson_no || ''); }
  // แปลงข้อจากคลัง → รูปแบบคำถามของชุดแบบทดสอบ
  function bankToQ(r) {
    const ch = Array.isArray(r.options) ? r.options.map(x => String(x)) : [];
    const an = parseInt(r.answer, 10);
    if (ch.length < 2 || !(an >= 0 && an < ch.length)) return null;
    return { question: String(r.question || '').trim(), choices: ch.map(c => _stripChoiceLabel(c)), answer: an, explain: (r.explain || '').trim() || null, knowledge_ref: bankRef(r) };
  }

  // รายการหลักสูตร/ส่วน/บท พร้อมจำนวนข้อที่ใช้ได้ — เอาไปทำตัวเลือกในหน้าจอ
  async function hrExamBankMeta() {
    // ⚠ course_lessons เปิด RLS ไว้และยังไม่มี policy ฝั่ง anon → อ่านจากเบราว์เซอร์ตรง ๆ ไม่ได้
    //   ชื่อบท/ชื่อหลักสูตรจึงให้หน้าจอไปขอผ่าน edge (mode:'course_admin') แล้วเติมเองทีหลัง
    const { data: qz, error } = await sb().from('course_quiz').select('course_code,section,lesson_no,kind').eq('active', true).neq('kind', 'order').limit(5000);
    if (error) return { ok: false, error: error.message };
    const cname = {}, ltitle = {};
    const byC = {}, kinds = {};
    (qz || []).forEach(r => {
      kinds[r.kind] = (kinds[r.kind] || 0) + 1;
      const c = byC[r.course_code] = byC[r.course_code] || { code: r.course_code, name: cname[r.course_code] || r.course_code, total: 0, secs: {} };
      c.total++;
      const sk = r.section || '(ไม่ระบุส่วน)';
      const sec = c.secs[sk] = c.secs[sk] || { name: sk, total: 0, les: {} };
      sec.total++;
      const le = sec.les[r.lesson_no] = sec.les[r.lesson_no] || { no: r.lesson_no, title: ltitle[r.course_code + '|' + r.lesson_no] || '', total: 0 };
      le.total++;
    });
    const courses = Object.values(byC).map(c => ({
      code: c.code, name: c.name, total: c.total, latest: c.code === 'STAFF26',
      sections: Object.values(c.secs).sort((a, b) => String(a.name).localeCompare(String(b.name), 'th'))
        .map(x => ({ name: x.name, total: x.total, lessons: Object.values(x.les).sort((a, b) => String(a.no).localeCompare(String(b.no), 'th', { numeric: true })) })),
    })).sort((a, b) => (b.latest ? 1 : 0) - (a.latest ? 1 : 0));
    return { ok: true, courses, kinds, kind_labels: BANK_KIND_TH, total: (qz || []).length };
  }

  // สุ่มดึงข้อสอบตามตัวกรอง
  async function hrExamBankPick(p) {
    p = p || {};
    const want = Math.min(80, Math.max(1, parseInt(p.count, 10) || 10));
    let q = sb().from('course_quiz').select('course_code,section,lesson_no,kind,question,options,answer,explain').eq('active', true).neq('kind', 'order').limit(3000);
    if (p.course_code) q = q.eq('course_code', String(p.course_code));
    if (Array.isArray(p.sections) && p.sections.length) q = q.in('section', p.sections);
    if (Array.isArray(p.lesson_nos) && p.lesson_nos.length) q = q.in('lesson_no', p.lesson_nos);
    if (Array.isArray(p.kinds) && p.kinds.length) q = q.in('kind', p.kinds);
    const { data, error } = await q;
    if (error) return { ok: false, error: error.message };
    const skip = new Set((Array.isArray(p.exclude) ? p.exclude : []).map(x => String(x).trim()));
    let rows = (data || []).filter(r => !skip.has(String(r.question || '').trim()));
    const pool = rows.length;
    // เกลี่ยให้ครบทุกบทก่อน แล้วค่อยเติมที่เหลือ — กันดึงมากระจุกอยู่บทเดียว
    const byL = {};
    bankShuffle(rows).forEach(r => { (byL[r.lesson_no] = byL[r.lesson_no] || []).push(r); });
    const lanes = Object.values(byL), out = [];
    for (let i = 0; out.length < want; i++) {
      let added = false;
      for (const lane of lanes) { if (lane[i]) { out.push(lane[i]); added = true; if (out.length >= want) break; } }
      if (!added) break;
    }
    const qs = out.map(bankToQ).filter(Boolean);
    return { ok: true, questions: qs, pool, taken: qs.length, lessons: Object.keys(byL).length };
  }

  // ออก "ชุดสอบซ่อม" จากจุดที่พนักงานตอบผิดบ่อย
  async function hrExamRetest(p) {
    p = p || {};
    const id = p.id;
    if (!id) return { ok: false, error: 'ไม่ระบุชุดข้อสอบ' };
    const thr = Math.min(90, Math.max(10, parseInt(p.threshold, 10) || 30));
    const [{ data: ex }, { data: qs }, { data: ats }] = await Promise.all([
      sb().from('exams').select('*').eq('id', id).maybeSingle(),
      sb().from('exam_questions').select('id,question,answer,knowledge_ref').eq('exam_id', id),
      sb().from('exam_attempts').select('emp_id,attempt_no,answers,passed,percent').eq('exam_id', id),
    ]);
    if (!ex) return { ok: false, error: 'ไม่พบชุดข้อสอบ' };
    if (!(ats || []).length) return { ok: false, error: 'ยังไม่มีคนทำชุดนี้ ยังออกชุดสอบซ่อมไม่ได้' };
    // ครั้งแรกของแต่ละคน = ความเข้าใจตั้งต้น
    const firstBy = {}, bestBy = {};
    (ats || []).forEach(a => {
      const c = firstBy[a.emp_id]; if (!c || a.attempt_no < c.attempt_no) firstBy[a.emp_id] = a;
      const b = bestBy[a.emp_id]; if (!b || (a.percent || 0) > (b.percent || 0)) bestBy[a.emp_id] = a;
    });
    const stat = {}; (qs || []).forEach(q => stat[q.id] = { wrong: 0, ans: 0, ref: q.knowledge_ref || '', question: q.question });
    Object.values(firstBy).forEach(a => { (a.answers || []).forEach(d => { const st = stat[d.q_id]; if (!st) return; st.ans++; if (!d.correct) st.wrong++; }); });
    // บทที่ตอบผิดเกินเกณฑ์
    const weak = {}, weakQ = [];
    Object.values(stat).forEach(st => {
      const pct = st.ans ? Math.round(st.wrong / st.ans * 100) : 0;
      if (pct < thr) return;
      weakQ.push(st.question);
      const ref = String(st.ref || '');
      if (ref.indexOf('|') < 0) return;
      const [code, no] = ref.split('|');
      (weak[code] = weak[code] || new Set()).add(no);
    });
    if (!weakQ.length) return { ok: false, error: 'ไม่มีข้อไหนตอบผิดถึง ' + thr + '% — ยังไม่ต้องออกชุดสอบซ่อม' };
    if (!Object.keys(weak).length) return { ok: false, error: 'ข้อที่ตอบผิดบ่อยไม่ได้มาจากคลังข้อสอบคู่มือ จึงหาข้อใหม่ให้อัตโนมัติไม่ได้ · ให้ใช้ปุ่ม "ดึงจากคลังข้อสอบคู่มือ" เลือกบทเองแทน' };
    // ห้ามซ้ำข้อเดิมทั้งชุด
    const exclude = (qs || []).map(q => String(q.question || '').trim());
    let picked = [];
    for (const code of Object.keys(weak)) {
      const r = await hrExamBankPick({ course_code: code, lesson_nos: [...weak[code]], count: Math.max(4, Math.ceil(20 / Object.keys(weak).length)), exclude });
      if (r && r.ok) picked = picked.concat(r.questions);
    }
    if (!picked.length) return { ok: false, error: 'คลังข้อสอบของบทเหล่านี้ถูกใช้ไปหมดแล้ว ไม่มีข้อใหม่ให้ดึง' };
    picked = bankShuffle(picked).slice(0, 25);
    // ใครต้องสอบซ่อม = ทำแล้วยังไม่ผ่าน
    const failed = Object.values(bestBy).filter(a => !a.passed).map(a => a.emp_id);
    const lessonText = Object.keys(weak).map(c => c + ' บท ' + [...weak[c]].join(', ')).join(' · ');
    const save = await hrExamSave({
      title: 'สอบซ่อม: ' + ex.title,
      description: 'ออกจากจุดที่ตอบผิดตั้งแต่ ' + thr + '% ขึ้นไป (' + lessonText + ') · ข้อใหม่ทั้งหมด ไม่ซ้ำชุดเดิม',
      pass_percent: ex.pass_percent, max_attempts: ex.max_attempts, time_limit_min: ex.time_limit_min,
      shuffle: true, show_result: 'full',
      scope: failed.length ? 'emp' : 'all', emp_ids: failed,
      questions: picked,
    });
    if (!save.ok) return save;
    return { ok: true, id: save.id, questions: save.questions, emp_count: failed.length, lessons: lessonText, threshold: thr };
  }

  async function hrMgrTaskSettingsSave(d) {
    d = d || {};
    const rows = [
      { key: 'mgr_group_id', value: String(d.mgr_group_id || '') },
      { key: 'mgr_notify_on', value: d.mgr_notify_on === false ? '0' : '1' },
      { key: 'mgr_remind_times', value: String(d.mgr_remind_times || '08:00') },
      { key: 'mgr_soon_days', value: String(Math.min(Math.max(Number(d.mgr_soon_days) || 1, 1), 7)) },
    ];
    const { error } = await sb().from('app_settings').upsert(rows, { onConflict: 'key' });
    if (error) return { ok: false, error: error.message };
    _settings = null;
    return { ok: true };
  }
  async function hrSettingsSave(key, value) {
    if (!key) return { ok: false, error: 'ไม่มี key' };
    const { error } = await sb().from('app_settings').upsert({ key: String(key), value: String(value) }, { onConflict: 'key' });
    if (error) throw error;
    _settings = null;
    return { ok: true };
  }

  async function hrDashboard(branch, date) {
    const today = bkkToday();
    const d = date || today;                 // วันที่ของ "ภาพรวมรายวัน" (ค่าเริ่มต้น = วันนี้)
    const otWhole = await getSettingBool('ot_whole_day');
    const cyc = cycleRange('current');
    let qEmp = sb().from('employees').select('emp_id,name,photo_url,active,branch_id,end_date,start_date').eq('active', true).or('end_date.is.null,end_date.gte.' + d).or('start_date.is.null,start_date.lte.' + d);
    let qToday = sb().from('attendance').select('emp_id,shift_id,branch_id,check_in,check_out,late_min,status,extend_until').eq('work_date', d);
    // ★ 17 พ.ย. 69 — ลงเวลา 30 วัน / ทั้งรอบ เกิน 1000 แถวแล้ว ต้องอ่านทีละหน้า
    const qD30 = () => { let x = sb().from('attendance').select('work_date,late_min,ot_hours,branch_id').gte('work_date', addDays(today, -29)).lte('work_date', today).order('id');
      if (branch) x = x.eq('branch_id', branch); return x; };
    const qCyc = () => { let x = sb().from('attendance').select('emp_id,late_min,branch_id').gte('work_date', cyc.start).lte('work_date', cyc.end).order('id');
      if (branch) x = x.eq('branch_id', branch); return x; };
    let qSch = sb().from('schedules').select('emp_id,shift_id,branch_id').eq('work_date', d);
    if (branch) { qEmp = qEmp.eq('branch_id', branch); qToday = qToday.eq('branch_id', branch); qSch = qSch.eq('branch_id', branch); }
    const [empsR, shR, brR, todayR, d30R, cycR, schR, upLvR] = await Promise.all([
      qEmp,
      sb().from('shifts').select('shift_id,name,start_time,end_time'),
      sb().from('branches').select('branch_id,name'),
      qToday, fetchPaged(qD30).then(d => ({ data: d })), fetchPaged(qCyc).then(d => ({ data: d })), qSch,
      sb().from('leaves').select('emp_id,type,start_date,end_date,status').eq('status', 'approved').gte('end_date', today).lte('start_date', addDays(today, 14)),  // ลาที่จะถึงใน 14 วัน
    ]);
    if (empsR.error) throw empsR.error;
    const emps = (empsR.data || []).filter(e => !(e.end_date && String(e.end_date) < d)), todayA = todayR.data || [];   // ตัดคนที่สิ้นสุดการทำงานแล้วออกจากภาพรวม/นับกะ
    const empSet = new Set(emps.map(e => e.emp_id));
    const empName = {}, empPhoto = {}, brName = {};
    emps.forEach(e => { empName[e.emp_id] = e.name; empPhoto[e.emp_id] = e.photo_url; });
    (brR.data || []).forEach(b => { brName[b.branch_id] = b.name; });
    // "ลืมกดออก" = เลยเวลาเลิกกะแล้วยังไม่เช็กเอาต์ (ไม่นับคนที่ยังทำงานอยู่)
    const nowHM = new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(11, 16);
    const shEnd = {}, shStart = {}, shNm = {};
    (shR.data || []).forEach(s => { shStart[s.shift_id] = String(s.start_time || '').slice(0, 5); shEnd[s.shift_id] = String(s.end_time || '').slice(0, 5); shNm[s.shift_id] = s.name; });
    const mkRow = a => ({ emp_id: a.emp_id, emp_name: empName[a.emp_id] || a.emp_id, shift: shNm[a.shift_id] || a.shift_id || '', branch: brName[a.branch_id] || '', check_in: fmtTime(a.check_in), check_out: a.check_out ? fmtTime(a.check_out) : '', late_min: a.late_min || 0, end_time: shEnd[a.shift_id] || '' });
    const coGrace = await getSettingNum('checkout_grace_min', 15);   // ผ่อนผันก่อนเตือนลืมกดออก
    const nowMin = hmToMin(nowHM);
    // ยึด "กะปัจจุบันจากตารางเวร" (รองรับ HR เปลี่ยนกะหลังเช็กอิน + ควบกะ) — ไม่ใช้กะที่ค้างในแถวลงเวลา
    let qSchOv = sb().from('schedules').select('emp_id,shift_id,work_date').gte('work_date', addDays(d, -1)).lte('work_date', d);
    if (branch) qSchOv = qSchOv.eq('branch_id', branch);
    const schOv = (await qSchOv).data || [];
    const schByED = {};
    schOv.forEach(s => { if (s.shift_id) (schByED[s.emp_id + '|' + s.work_date] = schByED[s.emp_id + '|' + s.work_date] || []).push(s.shift_id); });
    // เวลาเลิก "กะสุดท้ายของวัน" (ตามตารางเวร; ถ้าไม่มีเวรใช้กะที่เช็กอิน) — คืน {en, endDate}
    const effEnd = (empId, wd, snapShift) => {
      const sids = (schByED[empId + '|' + wd] && schByED[empId + '|' + wd].length) ? schByED[empId + '|' + wd] : [snapShift];
      let best = null, bestMs = -Infinity;
      for (const sid of sids) {
        const en = shEnd[sid]; if (!en) continue;
        const st = shStart[sid]; const overnight = !!st && en <= st;
        const endDate = overnight ? addDays(wd, 1) : wd;
        const ms = new Date(endDate + 'T' + en + ':00+07:00').getTime();
        if (ms > bestMs) { bestMs = ms; best = { en, endDate }; }
      }
      return best;
    };
    const isOverdue = (empId, wd, snapShift) => {
      const e = effEnd(empId, wd, snapShift); if (!e) return false;
      if (e.endDate < today) return true;
      if (e.endDate === today) { const thr = hmToMin(e.en) + coGrace; return thr < 1440 && nowMin >= thr; }
      return false;
    };
    // รวมกะข้ามคืน: ดึงแถวที่ยังเปิดค้างจากเมื่อวานมาด้วย (กะดึกเลิกเช้าวันถัดไป)
    let qYestOpen = sb().from('attendance').select('emp_id,shift_id,branch_id,check_in,check_out,late_min,extend_until').eq('work_date', addDays(d, -1)).not('check_in', 'is', null).is('check_out', null);
    if (branch) qYestOpen = qYestOpen.eq('branch_id', branch);
    const yestOpen = (await qYestOpen).data || [];
    const openRows = todayA.filter(a => a.check_in && !a.check_out).map(a => ({ ...a, work_date: d }))
      .concat(yestOpen.map(a => ({ ...a, work_date: addDays(d, -1) })));
    const stillOpenList = openRows.filter(a => {
      if (a.extend_until && new Date(a.extend_until).getTime() > Date.now()) return false;   // ประกาศควบกะต่อ → ยังไม่ถือว่าลืม
      return isOverdue(a.emp_id, a.work_date, a.shift_id);
    }).map(a => { const e = effEnd(a.emp_id, a.work_date, a.shift_id); const r = mkRow(a); if (e) r.end_time = e.en; return r; });
    const lateList = todayA.filter(a => a.late_min > 0).map(mkRow);
    const checkedInList = todayA.filter(a => a.check_in).map(mkRow);

    const cards = {
      total_emp: emps.length,
      checked_in: checkedInList.length,
      late_today: lateList.length,
      still_open: stillOpenList.length,
      cycle_start: cyc.start, cycle_end: cyc.end,
    };
    const lists = { checked_in: checkedInList, late: lateList, still_open: stillOpenList };

    // กะวันนี้ — total นับจากตารางเวรวันนี้ (ไม่ใช่กะประจำแล้ว)
    const shifts = {};
    (shR.data || []).forEach(s => { shifts[s.shift_id] = { total: 0, checkedIn: 0, late: 0 }; });
    (schR.data || []).forEach(s => { if (s.shift_id && shifts[s.shift_id] && empSet.has(s.emp_id)) shifts[s.shift_id].total++; });   // นับเฉพาะพนักงาน active
    todayA.forEach(a => { if (a.shift_id && shifts[a.shift_id]) { if (a.check_in) shifts[a.shift_id].checkedIn++; if (a.late_min > 0) shifts[a.shift_id].late++; } });

    // trend 30 วัน
    const tmap = {};
    (d30R.data || []).forEach(a => { const m = tmap[a.work_date] || (tmap[a.work_date] = { late: 0, ot: 0 }); if (a.late_min > 0) m.late++; m.ot += otAdj(a.ot_hours, otWhole); });
    const trend = [];
    for (let i = 29; i >= 0; i--) { const d = addDays(today, -i); const m = tmap[d] || { late: 0, ot: 0 }; trend.push({ date: d.slice(5), late: m.late, ot: Math.round(m.ot * 10) / 10 }); }

    // top 5 คนสายในรอบ
    const lmap = {};
    (cycR.data || []).forEach(a => { if (a.late_min > 0) { const m = lmap[a.emp_id] || (lmap[a.emp_id] = { emp_id: a.emp_id, late_count: 0, late_total: 0 }); m.late_count++; m.late_total += a.late_min; } });
    const top_late = Object.values(lmap).sort((a, b) => b.late_total - a.late_total).slice(0, 5)
      .map(m => ({ ...m, emp_name: empName[m.emp_id] || m.emp_id, photo_url: empPhoto[m.emp_id] || '' }));

    // สาขาวันนี้
    const bmap = {};
    todayA.forEach(a => { if (!a.branch_id) return; const m = bmap[a.branch_id] || (bmap[a.branch_id] = { count: 0, late: 0 }); m.count++; if (a.late_min > 0) m.late++; });
    const branches = Object.keys(bmap).map(b => ({ name: brName[b] || b, count: bmap[b].count, late: bmap[b].late }));

    // การลาที่อนุมัติแล้วและจะถึงใน 14 วันข้างหน้า
    const upcoming_leaves = (upLvR.data || []).filter(l => !branch || empSet.has(l.emp_id)).map(l => {
      const e = l.end_date || l.start_date;
      return { emp_name: empName[l.emp_id] || l.emp_id, type: l.type || 'ลา', start_date: l.start_date, end_date: e,
        days: Math.round((new Date(e) - new Date(l.start_date)) / 86400000) + 1 };
    }).sort((a, b) => a.start_date < b.start_date ? -1 : 1);

    // ★ เคสพิจารณาเลิกจ้าง — ที่ยังไม่ปิด (งานค้างของ HR) + ที่เพิ่งมีมติ
    let term_cases = [], term_recent = [];
    try {
      let tq = sb().from('termination_cases')
        .select('id,case_no,emp_id,emp_name,branch_id,branch_name,status,decision,opened_at,closed_at,opened_by')
        .order('opened_at', { ascending: false }).limit(30);
      if (branch) tq = tq.eq('branch_id', branch);
      const { data: tcs } = await tq;
      const DEC = { terminate_proposed: 'เห็นควรเสนอเลิกจ้าง', not_terminate: 'ไม่เห็นควรเลิกจ้าง', probation: 'ให้โอกาส / คุมประพฤติ', transfer: 'ย้ายสาขา/หน้าที่', training: 'อบรมแก้ไข' };
      const ST = { proposed: 'รอ HR ตรวจสอบ', hr_review: 'HR กำลังตรวจสอบ', decision: 'รอผู้มีอำนาจให้ความเห็น', closed: 'ปิดเคสแล้ว', cancelled: 'ยกเลิก' };
      const rows = (tcs || []).map(c => ({
        id: c.id, case_no: c.case_no, emp_id: c.emp_id, emp_name: c.emp_name,
        branch_name: c.branch_name || brName[c.branch_id] || c.branch_id || '',
        status: c.status, status_label: ST[c.status] || c.status,
        decision: c.decision || null, decision_label: c.decision ? (DEC[c.decision] || c.decision) : '',
        opened_at: c.opened_at, closed_at: c.closed_at, opened_by: c.opened_by,
      }));
      term_cases = rows.filter(c => c.status !== 'closed' && c.status !== 'cancelled');
      term_recent = rows.filter(c => c.status === 'closed').slice(0, 5);          // มติล่าสุด
    } catch (_e) { /* ยังไม่ได้รัน termination.sql ก็ข้าม */ }
    cards.term_open = term_cases.length;
    cards.term_wait_hr = term_cases.filter(c => c.status === 'proposed' || c.status === 'hr_review').length;

    return { ok: true, cards, lists, shifts, trend, top_late, branches, upcoming_leaves, term_cases, term_recent };
  }

  // ---------- BOARD: บอร์ดวันนี้ (สาขา × กะ × คน + สถานะ) ----------
  async function hrBoard(date) {
    const d = date || bkkToday();
    const [schR, empsR, shR, brR, attR, lvR] = await Promise.all([
      sb().from('schedules').select('emp_id,shift_id,branch_id,is_cover,note').eq('work_date', d),
      sb().from('employees').select('emp_id,name,nickname,branch_id,photo_url,active,end_date'),
      sb().from('shifts').select('shift_id,name,code,start_time').order('start_time'),
      sb().from('branches').select('branch_id,name').order('branch_id'),
      sb().from('attendance').select('emp_id,check_in,check_out,late_min,status,branch_id,shift_id,face_match,gps_accuracy,photo_url,checkout_photo_url' + _LEG + _LEGPH).eq('work_date', d),
      sb().from('leaves').select('emp_id,type,start_date,end_date,status').eq('status', 'approved').lte('start_date', d).gte('end_date', d),
    ]);
    if (schR.error) throw schR.error;
    const empById = {}, brName = {}, shById = {};
    (empsR.data || []).forEach(e => { empById[e.emp_id] = e; });
    (brR.data || []).forEach(b => { brName[b.branch_id] = b.name; });
    (shR.data || []).forEach(s => { shById[s.shift_id] = s; });
    const attBy = {}; (attR.data || []).forEach(a => { attBy[a.emp_id] = a; });
    const onLeave = {}; (lvR.data || []).forEach(l => { onLeave[l.emp_id] = l.type || 'ลา'; });

    // สถานะของแต่ละคน
    function statusOf(empId, shId) {
      if (onLeave[empId]) return { status: 'leave', leave_type: onLeave[empId] };
      const a = attBy[empId];
      // ★ 22 ต.ค. 69 — ควบกะแบบเว้นช่วง: แถวเดียวเก็บสองกะ
      //   บอร์ดต้องโชว์เวลาของ "กะที่กำลังดู" ไม่ใช่เวลากะแรกทั้งสองกะ
      if (a && a.check_in2 && shId && a.shift_id2 === shId) {
        return { status: a.late_min2 > 0 ? 'late' : 'present', auto_closed: a.status2 === 'AUTO_CLOSED',
          check_in: fmtTime(a.check_in2), check_out: a.check_out2 ? fmtTime(a.check_out2) : '',
          late_min: a.late_min2 || 0, att_branch: a.branch_id2 || a.branch_id,
          face_match: a.face_match2, gps_accuracy: a.gps_accuracy2,
          att_photo_in: a.photo_url2 || '', att_photo_out: a.checkout_photo_url2 || '', leg2: true };
      }
      // ★ auto_closed = พนักงานลืมกดออกงาน ระบบปิดกะให้เองที่เวลาเลิกกะ และตัด OT เป็น 0
      //   เดิมหน้าเว็บไม่เคยอ่านคอลัมน์นี้เลย แถวเลยหน้าตาเหมือนคนกดออกเองทุกประการ
      if (a && a.check_in) return { status: a.late_min > 0 ? 'late' : 'present', auto_closed: a.status === 'AUTO_CLOSED', check_in: fmtTime(a.check_in), check_out: a.check_out ? fmtTime(a.check_out) : '', late_min: a.late_min || 0, att_branch: a.branch_id, face_match: a.face_match, gps_accuracy: a.gps_accuracy, att_photo_in: a.photo_url || '', att_photo_out: a.checkout_photo_url || '' };
      return { status: 'absent' };
    }

    // โครง: branch -> shift -> people[]
    const board = {};
    function ensure(brId, shId) {
      board[brId] = board[brId] || {};
      board[brId][shId] = board[brId][shId] || [];
      return board[brId][shId];
    }
    const scheduledEmp = new Set();
    (schR.data || []).forEach(s => {
      if (!s.shift_id) return;
      const emp = empById[s.emp_id] || { emp_id: s.emp_id, name: s.emp_id };
      // พนักงานที่ "สิ้นสุดการทำงานแล้ว" หรือปิดใช้งาน = ไม่โชว์ในบอร์ด (แม้เคยจัดเวรไว้ก่อนหน้า)
      if (emp.active === false || (emp.end_date && String(emp.end_date) < d)) return;
      scheduledEmp.add(s.emp_id);
      const brId = s.branch_id || emp.branch_id || '—';
      const home = emp.branch_id || null;
      const st = statusOf(s.emp_id, s.shift_id);
      ensure(brId, s.shift_id).push({
        emp_id: s.emp_id, name: emp.nickname || emp.name, full_name: emp.name, nickname: emp.nickname || '', photo_url: emp.photo_url || '',
        is_cover: !!(s.is_cover || (home && brId !== home)),
        cover_from: (home && brId !== home) ? (brName[home] || home) : '',
        note: s.note || '', ...st,
      });
    });
    // คนที่เช็กอินแต่ไม่มีในตารางเวร (นอกตาราง)
    (attR.data || []).forEach(a => {
      if (scheduledEmp.has(a.emp_id) || !a.check_in) return;
      const emp = empById[a.emp_id] || { emp_id: a.emp_id, name: a.emp_id };
      const brId = a.branch_id || emp.branch_id || '—';
      ensure(brId, a.shift_id || '_none').push({
        emp_id: a.emp_id, name: emp.nickname || emp.name, full_name: emp.name, nickname: emp.nickname || '', photo_url: emp.photo_url || '',
        is_cover: false, cover_from: '', off_schedule: true,
        status: a.late_min > 0 ? 'late' : 'present', check_in: fmtTime(a.check_in), check_out: a.check_out ? fmtTime(a.check_out) : '', late_min: a.late_min || 0,
        att_photo_in: a.photo_url || '', att_photo_out: a.checkout_photo_url || '',
      });
    });

    // จัดรูปแบบผลลัพธ์ + สรุปนับ
    const sum = { scheduled: 0, present: 0, late: 0, absent: 0, leave: 0 };
    const branches = Object.keys(board).map(brId => {
      const shiftIds = Object.keys(board[brId]).sort((x, y) => {
        const sx = shById[x] ? shById[x].start_time : 'zzz', sy = shById[y] ? shById[y].start_time : 'zzz';
        return sx < sy ? -1 : 1;
      });
      const shifts = shiftIds.map(shId => {
        const people = board[brId][shId].sort((p, q) => (p.name || '').localeCompare(q.name || '', 'th'));
        const c = { present: 0, late: 0, absent: 0, leave: 0 };
        people.forEach(p => {
          if (p.off_schedule) return;            // คนนอกตารางไม่นับในสรุป
          if (c[p.status] !== undefined) c[p.status]++;
          if (sum[p.status] !== undefined) sum[p.status]++;
          sum.scheduled++;
        });
        const sh = shById[shId];
        return {
          shift_id: shId, shift_name: sh ? sh.name : (shId === '_none' ? 'นอกตาราง' : shId),
          code: sh ? (sh.code || '') : '', start_time: sh ? (sh.start_time || '') : '',
          counts: c, people,
        };
      });
      return { branch_id: brId, name: brName[brId] || brId, shifts };
    }).sort((a, b) => (a.name || '').localeCompare(b.name || '', 'th'));

    return { ok: true, date: d, summary: sum, branches };
  }

  // ---------- SAVE EMPLOYEE ----------
  async function hrSave(d) {
    const row = {
      emp_id: d.emp_id, name: d.name, nickname: d.nickname || null,
      start_date: d.start_date || null,
      end_date: d.end_date || null,
      branch_id: d.branch_id || null, weekly_off: d.weekly_off || null,
      phone: d.phone || null, line_user_id: d.line_user_id || null, address: d.address || null,
      email: d.email || null,
      emergency_name: d.emergency_name || null, emergency_phone: d.emergency_phone || null,
      bank_name: d.bank_name || null, bank_account: d.bank_account || null, id_card: d.id_card || null,
      // ★ แก้ 15 ก.ย. 69 — เดิม !!d.active แปลงค่าที่ "ไม่ได้ส่งมา" เป็น false เงียบ ๆ
      //   payload ที่ไม่ครบจึงปิดใช้งานพนักงาน ล้าง PIN ผจก. และลบเวรล่วงหน้าทิ้งทั้งหมด
      active: ('active' in d) ? !!d.active : true,
      is_manager: ('is_manager' in d) ? !!d.is_manager : false,
      is_rider: !!d.is_rider,
    };
    // ★ 24 ก.ย. 69 — ตำแหน่ง (ผู้ช่วยผู้จัดการ/หัวหน้าผลัด/พาร์ทไทม์) · แตะเฉพาะตอนส่งมาจริง กันของเดิมหาย
    if ('position' in d) row.position = (String(d.position||'').trim() || null);
    // PIN ผจก.: ยกเลิกสิทธิ์ = ล้าง PIN · ตั้ง ผจก.+กรอก PIN ใหม่ = อัปเดต · ตั้ง ผจก.แต่เว้น PIN = คง PIN เดิม
    if (('is_manager' in d) && !d.is_manager) row.manager_pin = null;   // ★ แตะ PIN เฉพาะตอนที่ส่ง is_manager มาจริง
    else if (d.manager_pin != null && String(d.manager_pin).trim() !== '') row.manager_pin = String(d.manager_pin).trim();
    if (d._photo_base64) {
      // ★★ 29 ก.ย. 69 — แก้ "เปลี่ยนรูปพนักงานแล้วระบบยังขึ้นรูปเก่า"
      //   เหตุ: รูปทุกคนเก็บที่ชื่อไฟล์เดิมเสมอ (employee-photos/<รหัส>.jpg) อัปทับของเก่า
      //         ไฟล์ใน storage เปลี่ยนจริง แต่ URL เหมือนเดิมเป๊ะ และ Supabase ส่ง Cache-Control: max-age=3600
      //         เบราว์เซอร์/CDN/service worker จึงคืนรูปเก่าในแคชต่ออีกนาน คนใช้เห็นเป็น "ระบบไม่ยอมเปลี่ยน"
      //   แก้: ต่อ ?v=<เวลาอัป> ท้าย URL — อัปใหม่ทีไร URL ก็เปลี่ยน แคชทุกชั้นจึงต้องโหลดใหม่
      const _pu = await window.HR.uploadPhoto('employee-photos', d.emp_id + '.jpg', d._photo_base64);
      row.photo_url = _pu + (_pu.indexOf('?') >= 0 ? '&' : '?') + 'v=' + Date.now();
      // ★ 24 ก.ย. 69 — อัปรูปย่อ 320px ไว้ด้วย (thumb/<รหัส>.jpg)
      //   หน้าบัตรพนักงานโหลดรูปย่อแทนรูปเต็ม → เปิดหน้าเร็วขึ้นหลายเท่า (รูปเต็มจากมือถือใบละ 2–5 MB)
      try { await window.HR.uploadPhoto('employee-photos', 'thumb/' + d.emp_id + '.jpg', await _shrinkDataUrl(d._photo_base64, 320)); } catch (_e) { /* ย่อไม่ได้ก็ใช้รูปเต็มไปก่อน */ }
    }
    else if (d.photo_url === '') row.photo_url = null;

    const { data: existing } = await sb().from('employees').select('emp_id').eq('emp_id', d.emp_id).maybeSingle();
    const action = existing ? 'updated' : 'created';
    const { error } = await sb().from('employees').upsert(row, { onConflict: 'emp_id' });
    if (error) throw error;
    // ★ 25 ก.ย. 69 — เพิ่มพนักงานใหม่เองที่หน้าพนักงาน (ไม่ผ่านใบสมัคร) ก็ตั้งใบเบิกเสื้อให้เหมือนกัน
    if (action === 'created' && row.active !== false) {
      await _shirtAutoForNewHire(row.emp_id, row.nickname || row.name, row.branch_id, '');
    }
    // ★ กำหนดวันสิ้นสุดงาน (หรือปิดใช้งาน) → ลบตารางเวร "หลังวันสิ้นสุด" ที่จัดล่วงหน้าไว้
    //   กันเคสลาออกแล้วยังขึ้น "ขาด" + หักคะแนน/มีผลใบเตือน เพราะมีเวรค้างล่วงหน้า
    try {
      const cutoff = row.end_date || (row.active === false ? bkkToday() : null);
      if (cutoff) await sb().from('schedules').delete().eq('emp_id', row.emp_id).gt('work_date', cutoff);
    } catch (_e) { /* ลบเวรไม่สำเร็จก็ไม่ให้พังการบันทึก */ }
    return { ok: true, action };
  }

  // ★ ย่อรูป (data URL หรือ URL) ให้ด้านกว้างสุดไม่เกิน max แล้วคืนเป็น JPEG data URL
  function _shrinkDataUrl(src, max) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        try {
          const sc = Math.min(1, max / Math.max(img.naturalWidth || max, img.naturalHeight || max));
          const w = Math.max(1, Math.round((img.naturalWidth || max) * sc));
          const h = Math.max(1, Math.round((img.naturalHeight || max) * sc));
          const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
          cv.getContext('2d').drawImage(img, 0, 0, w, h);
          resolve(cv.toDataURL('image/jpeg', 0.82));
        } catch (e) { reject(e); }
      };
      img.onerror = () => reject(new Error('โหลดรูปไม่ได้'));
      img.src = src;
    });
  }

  // ★ สร้างรูปย่อย้อนหลังให้พนักงานที่ยังไม่มี (ใช้ครั้งเดียวหลังอัปเดตระบบ)
  async function hrEmpThumbs(d) {
    d = d || {};
    const { data: emps, error } = await sb().from('employees').select('emp_id,photo_url').eq('active', true);
    if (error) throw error;
    let have = new Set();
    try {
      const { data: files } = await sb().storage.from('employee-photos').list('thumb', { limit: 1000 });
      (files || []).forEach(f => have.add(String(f.name || '').replace(/\.jpg$/i, '')));
    } catch (_e) { /* อ่านรายการไม่ได้ก็ทำใหม่ทั้งหมด */ }
    const todo = (emps || []).filter(e => e.photo_url && (d.force === true || !have.has(String(e.emp_id))));
    let ok = 0, fail = 0;
    for (const e of todo) {
      try {
        const thumb = await _shrinkDataUrl(e.photo_url, 320);
        await window.HR.uploadPhoto('employee-photos', 'thumb/' + e.emp_id + '.jpg', thumb);
        ok++;
      } catch (_e) { fail++; }
    }
    return { ok: true, total: (emps || []).length, made: ok, failed: fail, skipped: (emps || []).length - todo.length };
  }

  // ---------- ย้าย/เปลี่ยนรหัสพนักงาน (ย้ายสาขา) — retarget ทุกตารางในทีเดียว ----------
  async function hrEmpTransfer(d) {
    d = d || {};
    const oldId = String(d.old_id || '').trim();
    const newId = String(d.new_id || '').trim();
    const branch = String(d.branch_id || '').trim();
    if (!oldId) return { ok: false, error: 'ระบุรหัสเดิม' };
    // ★ 21 ก.ย. 69 — รองรับ "ย้ายสาขาอย่างเดียว คงรหัสเดิม"
    //   เดิมบังคับต้องมีรหัสใหม่เสมอ และตีกลับทันทีถ้ารหัสเก่า = ใหม่
    //   → พนักงานรหัส 0000xxx (ไม่ได้อิงเลขสาขา) จึงย้ายสาขาไม่ได้เลย ต้องตั้งรหัสใหม่ทิ้ง ๆ ขว้าง ๆ
    const sameId = (!newId || newId === oldId);
    if (sameId && !branch) return { ok: false, error: 'ย้ายสาขาอย่างเดียวต้องเลือกสาขาใหม่' };
    if (!sameId) {
      if (!/^[a-zA-Z0-9_-]+$/.test(newId)) return { ok: false, error: 'รหัสใหม่ต้องเป็นตัวอักษร/ตัวเลขเท่านั้น' };
      const { data: dup } = await sb().from('employees').select('emp_id').eq('emp_id', newId).maybeSingle();
      if (dup) return { ok: false, error: 'รหัสใหม่ ' + newId + ' มีพนักงานอื่นใช้อยู่แล้ว' };
    }
    const { data, error } = await sb().rpc('transfer_emp', { p_old: oldId, p_new: sameId ? oldId : newId, p_branch: branch || null });
    // ★ 7 พ.ย. 69 — ข้อความ error เดิมเดาว่า "ยังไม่ได้ติดตั้ง transfer_emp.sql" กับทุกเคสที่ไม่ใช่ FK
    //   ของจริงที่เจอคือ timeout: หน้าเว็บยิงในฐานะ role anon ซึ่งตั้ง statement_timeout ไว้ 3 วินาที
    //   แต่ฟังก์ชันต้องไล่ 54 ตาราง (เดิมมีไม่กี่ตาราง) หลายตารางไม่มีดัชนี emp_id จึงต้องอ่านทั้งตาราง
    //   → แก้ด้วย supabase/fix-transfer-emp-timeout-2569-11-07.sql (ใส่ดัชนี + เขียนฟังก์ชันใหม่ให้เร็ว)
    //   ตอน timeout ทรานแซกชันย้อนกลับทั้งหมด ข้อมูลไม่ค้างครึ่ง ๆ กลาง ๆ จึงกดซ้ำได้ปลอดภัย
    if (error) {
      const m = String(error.message || error);
      const code = String(error.code || '');
      let why;
      if (code === '57014' || /statement timeout|canceling statement/i.test(m)) {
        why = 'ย้ายไม่สำเร็จ — ฐานข้อมูลใช้เวลาเกิน 3 วินาทีเลยถูกตัด (ข้อมูลไม่เสีย ย้อนกลับหมดแล้ว) '
            + '· ต้องรัน supabase/fix-transfer-emp-timeout-2569-11-07.sql ก่อน';
      } else if (code === 'PGRST202' || /could not find the function|does not exist/i.test(m)) {
        why = 'ย้ายไม่สำเร็จ — ยังไม่ได้ติดตั้งฟังก์ชัน transfer_emp ในฐานข้อมูล';
      } else if (/foreign key/i.test(m)) {
        why = 'ย้ายไม่สำเร็จ — ยังไม่ได้รัน supabase/fix-transfer-emp-2569-09-21.sql (ตารางลูกยังไม่ได้ตั้ง ON UPDATE CASCADE)';
      } else {
        why = 'ย้ายไม่สำเร็จ';
      }
      return { ok: false, error: why + ' · ' + m };
    }
    if (typeof data === 'string' && data.indexOf('ERROR') === 0) return { ok: false, error: data.replace(/^ERROR:\s*/, '') };
    const finalId = sameId ? oldId : newId;
    await logAct(sameId
      ? ('ย้ายสาขาพนักงาน ' + oldId + ' → สาขา ' + branch + ' (คงรหัสเดิม)')
      : ('ย้ายรหัสพนักงาน ' + oldId + ' → ' + newId + (branch ? (' · สาขา ' + branch) : '')), finalId, String(data || ''));
    return { ok: true, message: String(data || 'ย้ายเรียบร้อย'), emp_id: finalId, same_id: sameId };
  }

  // ---------- TOGGLE ACTIVE ----------
  async function hrToggle(empId) {
    const { data: cur, error: e1 } = await sb().from('employees').select('active').eq('emp_id', empId).maybeSingle();
    if (e1) throw e1;
    const next = !(cur && cur.active);
    const { error } = await sb().from('employees').update({ active: next }).eq('emp_id', empId);
    if (error) throw error;
    return { ok: true, active: next };
  }

  // ---------- DELETE EMPLOYEE (ลบพนักงาน + ข้อมูลที่ผูกอยู่) ----------
  async function hrEmpDelete(empId) {
    if (!empId) return { ok: false, error: 'ไม่ระบุรหัสพนักงาน' };
    // ลบข้อมูลที่อ้างถึงก่อน (กัน foreign key)
    await sb().from('attendance').delete().eq('emp_id', empId);
    await sb().from('leaves').delete().eq('emp_id', empId);
    await sb().from('warnings').delete().eq('emp_id', empId);
    await sb().from('schedules').delete().eq('emp_id', empId);
    await sb().from('rule_acks').delete().eq('emp_id', empId);
    await sb().from('profile_submissions').delete().eq('emp_id', empId);
    // ลบข้อมูลผูกเพิ่มเติม กันข้อมูลค้าง (ไม่เช็ก error รายตาราง เผื่อบางดีพลอยยังไม่มีตารางนั้น)
    await sb().from('task_assignments').delete().eq('emp_id', empId);
    await sb().from('special_task_assignees').delete().eq('emp_id', empId);
    await sb().from('qa_folder_assignees').delete().eq('emp_id', empId);
    await sb().from('shift_leads').delete().eq('emp_id', empId);
    await sb().from('checkout_corrections').delete().eq('emp_id', empId);
    await sb().from('score_events').delete().eq('emp_id', empId);
    const { error } = await sb().from('employees').delete().eq('emp_id', empId);
    if (error) throw error;
    await logAct('ลบพนักงาน', empId, 'รหัส ' + empId + ' และข้อมูลที่ผูกอยู่');
    return { ok: true };
  }

  // เปลี่ยนรหัสพนักงาน (ย้ายข้อมูลทุกตารางผ่านฟังก์ชัน change_emp_id แบบ atomic)
  async function hrChangeEmpId(oldId, newId) {
    if (!oldId || !newId) return { ok: false, error: 'ต้องระบุรหัสเดิมและรหัสใหม่' };
    const { data, error } = await sb().rpc('change_emp_id', { p_old: String(oldId).trim(), p_new: String(newId).trim() });
    if (error) return { ok: false, error: error.message || 'เปลี่ยนรหัสไม่สำเร็จ (รัน change_emp_id.sql แล้วหรือยัง?)' };
    if (data && data.ok) await logAct('เปลี่ยนรหัสพนักงาน ' + oldId + ' → ' + newId, newId);
    return data || { ok: false, error: 'ไม่มีผลลัพธ์' };
  }

  // ★ 17 ก.ย. 69 — ผจก. เปลี่ยน "รหัสพนักงาน" ของคนในสาขาตัวเองได้เอง
  //   ที่มา: พนักงานใหม่ถูกลงทะเบียนด้วยรหัสชั่วคราว (เช่น 00000xx) ก่อนรหัสจริงจะออก
  //          พอรหัสจริงออกต้องรอสำนักงานเปลี่ยนให้ทุกครั้ง ทำให้ค้างเป็นวัน ๆ
  //   กติกา — ตรวจที่ API ทุกข้อ ไม่เชื่อหน้าเว็บ (ซ่อนปุ่มอย่างเดียวไม่ใช่การป้องกัน):
  //     1) ต้องเป็น ผจก. ที่ PIN ถูกต้อง (ตรวจผ่าน rpc mgr_login เหมือนเมนูจัดตาราง)
  //     2) พนักงานคนนั้นต้องประจำสาขาของ ผจก.
  //     3) รหัสใหม่ต้องเป็นตัวเลข 7 หลัก และขึ้นต้นด้วยเลขสาขาตัวเอง — กันเปลี่ยนไปเป็นรหัสสาขาอื่น
  //        (= ย้ายสาขาแบบเลี่ยงระบบ) การย้ายสาขาจริงยังเป็นของสำนักงานเท่านั้น
  //     4) รหัสใหม่ต้องยังไม่มีใครใช้
  //   หมายเหตุตรง ๆ: ไฟล์นี้รันในเบราว์เซอร์ คนที่เปิด DevTools เป็นยังเรียก action ตรงได้
  //   ด่านนี้กัน "การใช้งานผิดพลาดผ่านหน้าจอ" ได้จริง แต่ไม่ใช่การป้องกันระดับเซิร์ฟเวอร์
  async function hrMgrChangeEmpId(oldId, newId, auth) {
    const actor = await _scActor(auth);
    if (actor.role === 'invalid') return { ok: false, error: 'PIN ไม่ถูกต้อง' };
    const o = String(oldId || '').trim(), n = String(newId || '').trim();
    if (!o || !n) return { ok: false, error: 'ต้องระบุรหัสเดิมและรหัสใหม่' };
    if (o === n) return { ok: false, error: 'รหัสใหม่ซ้ำกับรหัสเดิม' };
    if (actor.role === 'mgr') {
      const bad = await _scAssertOwnEmp(actor, o);
      if (bad) return { ok: false, error: 'พนักงานคนนี้ไม่ได้ประจำสาขาคุณ — เปลี่ยนรหัสให้ไม่ได้' };
      if (!/^\d{7}$/.test(n)) return { ok: false, error: 'รหัสใหม่ต้องเป็นตัวเลข 7 หลัก' };
      if (n.slice(0, String(actor.branch_id).length) !== String(actor.branch_id))
        return { ok: false, error: 'รหัสใหม่ต้องขึ้นต้นด้วยเลขสาขา ' + actor.branch_id + ' — ถ้าต้องย้ายสาขา ให้แจ้งสำนักงาน' };
    }
    const { data: dup } = await sb().from('employees').select('emp_id,name').eq('emp_id', n).maybeSingle();
    if (dup) return { ok: false, error: 'รหัส ' + n + ' มีคนใช้อยู่แล้ว (' + (dup.name || '') + ')' };
    const { data, error } = await sb().rpc('change_emp_id', { p_old: o, p_new: n });
    if (error) return { ok: false, error: error.message || 'เปลี่ยนรหัสไม่สำเร็จ (รัน change_emp_id.sql แล้วหรือยัง?)' };
    if (data && data.ok) await logAct('เปลี่ยนรหัสพนักงาน ' + o + ' → ' + n, n, 'โดย ' + actor.name, actor.name);
    return data || { ok: false, error: 'ไม่มีผลลัพธ์' };
  }

  // ---------- REPORT ----------
  async function hrReport(f) {
    // ★ 17 พ.ย. 69 — ทุก query ที่ดึง "ทั้งรอบ/ทั้งร้าน" ต้องอ่านทีละหน้า (fetchPaged)
    //   PostgREST คืนสูงสุด 1000 แถวต่อครั้ง · ลงเวลา 1 รอบ (55 คน × 28 วัน) เกิน 1000 แล้ว
    //   แถวที่เกินถูกตัดทิ้งเงียบ ๆ → วันที่มาทำงานจริงหาย → ขึ้น "ขาดงาน" ปลอม (ดูเคส 22/10/2569)
    const q = () => { let x = sb().from('attendance')
      .select('*, employees(name,photo_url,branch_id), shifts(name,day_value), branches(name)')
      .gte('work_date', f.start).lte('work_date', f.end)
      .order('work_date', { ascending: false }).order('id');
      if (f.emp_id) x = x.eq('emp_id', f.emp_id);
      if (f.branch_id) x = x.eq('branch_id', f.branch_id);
      if (f.shift_id) x = x.eq('shift_id', f.shift_id);
      return x; };
    const today = bkkToday();
    // ตารางเวร + ใบลา ในช่วง (ใช้คำนวณ "ขาดงาน" และ "ลา" สำหรับ payroll)
    const sq = () => { let x = sb().from('schedules').select('emp_id,work_date,shift_id,note').gte('work_date', f.start).lte('work_date', f.end).order('id');   // ★ ดึง note มาด้วย ไว้กรองเวรเฉพาะกิจ
      if (f.emp_id) x = x.eq('emp_id', f.emp_id);
      if (f.shift_id) x = x.eq('shift_id', f.shift_id);   // ★ กรองกะด้วย ไม่งั้นขาด/ลา จะนับมาจากกะอื่น
      return x; };
    let lq = sb().from('leaves').select('emp_id,start_date,end_date,status').eq('status', 'approved').lte('start_date', f.end).gte('end_date', f.start);
    if (f.emp_id) lq = lq.eq('emp_id', f.emp_id);
    // วันที่มาทำงานจริง (ไม่อิงฟิลเตอร์สาขา/กะ) ใช้คำนวณขาดงานให้ถูก แม้ไปทำแทนสาขาอื่น
    const wq = () => { let x = sb().from('attendance').select('emp_id,work_date,check_in').not('check_in', 'is', null).gte('work_date', f.start).lte('work_date', f.end).order('id');
      if (f.emp_id) x = x.eq('emp_id', f.emp_id);
      return x; };
    const [{ data, error }, brR, schR, lvR, empR, wR, shR2, hdR] = await Promise.all([
      fetchPaged(q).then(d => ({ data: d })),
      sb().from('branches').select('branch_id,name'),
      fetchPaged(sq).then(d => ({ data: d })), lq,
      sb().from('employees').select('emp_id,name,nickname,photo_url,branch_id,is_manager,weekly_off,start_date,end_date'),
      fetchPaged(wq).then(d => ({ data: d })),
      sb().from('shifts').select('shift_id,day_value,name,start_time,end_time'),
      sb().from('holidays').select('date,name').eq('active', true).gte('date', f.start).lte('date', f.end),   // วันหยุดบริษัทในช่วง
    ]);
    if (error) throw error;
    const holiName = {}; (hdR.data || []).forEach(h => { holiName[h.date] = h.name || 'วันหยุดบริษัท'; });
    const brName = {};
    (brR.data || []).forEach(b => { brName[b.branch_id] = b.name; });
    const empById = {};
    (empR.data || []).forEach(e => { empById[e.emp_id] = e; });

    let rows = (data || []).map(r => {
      const home = (r.employees && r.employees.branch_id) || null;
      const is_cover = !!(r.branch_id && home && r.branch_id !== home && r.check_in);
      return {
        work_date: r.work_date, emp_id: r.emp_id,
        emp_name: (r.employees && r.employees.name) || r.emp_id,
        emp_photo: (r.employees && r.employees.photo_url) || '',
        shift_name: (r.shifts && r.shifts.name) || r.shift_id || '',
        branch_id: r.branch_id || '',
        branch_name: (r.branches && r.branches.name) || r.branch_id || '',
        home_branch: brName[home] || home || '',
        is_cover,
        shift_id: r.shift_id || '',
        // ค่าวันของแถวนี้: ถ้ามีการปรับรายวัน (เช่น ลาฉุกเฉินครึ่งวัน) ให้ใช้ค่านั้นก่อน · ไม่มี → ใช้ค่าจากกะ
        day_value: (r.day_value != null) ? Number(r.day_value) : ((r.shifts && r.shifts.day_value != null) ? Number(r.shifts.day_value) : 1),
        day_note: r.day_note || '',
        // ทำงานตรงกับวันหยุดบริษัท (ไว้ไฮไลต์กรอบแดงในรายงาน)
        is_holiday: !!holiName[r.work_date],
        holiday_name: holiName[r.work_date] || '',
        unscheduled: !!r.unscheduled,           // ★ เข้างานนอกตาราง (ให้ HR ตรวจสอบ)
        early_out_min: r.early_out_min != null ? Number(r.early_out_min) : null,
        check_in: fmtTime(r.check_in), check_out: fmtTime(r.check_out),
        late_min: r.late_min || 0, ot_hours: r.ot_hours || 0,
        // ★ กะที่สองของวันเดียวกัน (ควบกะแบบเว้นช่วง) — ว่างถ้าทำกะเดียว
        check_in2: r.check_in2 ? fmtTime(r.check_in2) : '', check_out2: r.check_out2 ? fmtTime(r.check_out2) : '',
        late_min2: r.late_min2 || 0, ot_hours2: r.ot_hours2 || 0,
        checkout_branch: r.checkout_branch_id ? (brName[r.checkout_branch_id] || r.checkout_branch_id) : '',
        checkout_note: r.checkout_note || '',
        cross_out: !!(r.checkout_branch_id && r.branch_id && r.checkout_branch_id !== r.branch_id),
        photo_url: r.photo_url || '', checkout_photo_url: r.checkout_photo_url || '', gps_lat: r.gps_lat, gps_lng: r.gps_lng, status: r.status,
      };
    });
    // ★ วันควบกะ = มี ≥2 กะในวันเดียวกัน (จากตารางเวร หรือแถวลงเวลาจริง) — ติดป้ายให้เห็นชัดในรายงาน
    const _shName = {}, _shDV = {}; (shR2.data || []).forEach(s => { _shName[s.shift_id] = s.name || s.shift_id; _shDV[s.shift_id] = s.day_value != null ? Number(s.day_value) : 1; });
    const _dualSh = {};   // 'emp|date' → Set(shift_id) (จากตาราง + ลงเวลา)
    const _schDVsum = {}, _attDVsum = {};   // ผลรวม day_value ต่อ emp|date ของ "ตารางเวร" กับ "ลงเวลา"
    const _addSh = (emp, date, sid) => { if (!sid) return; const k = emp + '|' + date; (_dualSh[k] = _dualSh[k] || new Set()).add(sid); };
    (schR.data || []).forEach(s => { if (s.shift_id) { _addSh(s.emp_id, s.work_date, s.shift_id); const k = s.emp_id + '|' + s.work_date; _schDVsum[k] = (_schDVsum[k] || 0) + (_shDV[s.shift_id] != null ? _shDV[s.shift_id] : 1); } });
    (data || []).forEach(r => {
      const k = r.emp_id + '|' + r.work_date;
      const _dv = sid => (_shDV[sid] != null ? _shDV[sid] : 1);
      if (r.check_in && r.shift_id) {
        _addSh(r.emp_id, r.work_date, r.shift_id);
        // day_value ที่ HR กรอกเอง = ค่าของ "ทั้งวัน" ครอบทุกกะ ไม่ต้องบวกกะสองซ้ำ
        _attDVsum[k] = (_attDVsum[k] || 0) + ((r.day_value != null) ? Number(r.day_value) : (_dv(r.shift_id) + (r.check_in2 ? _dv(r.shift_id2) : 0)));
      }
      if (r.check_in2 && r.shift_id2) _addSh(r.emp_id, r.work_date, r.shift_id2);   // ★ กะที่สองในแถวเดียวกัน
    });
    const _dualSet = new Set(), _dualNames = {};
    Object.keys(_dualSh).forEach(k => { if (_dualSh[k].size >= 2) { _dualSet.add(k); _dualNames[k] = [...(_dualSh[k])].map(id => _shName[id] || id).join('/'); } });
    rows.forEach(r => { const k = r.emp_id + '|' + r.work_date; r.dual_shift = _dualSet.has(k); r.dual_label = _dualNames[k] || ''; });
    const earlyGrace = await getSettingNum('early_out_grace_min', 10);
    // ติดธง "ออกก่อนเวลา" (เกินเวลาผ่อนผัน) ให้แต่ละแถว — ใช้ทั้งกรองและแสดงผล
    rows.forEach(r => { r.early_out_flag = (r.early_out_min != null && r.early_out_min > earlyGrace); });
    // ติดธง "ทำงานในวันหยุดประจำสัปดาห์ของตัวเอง" (weekly_off เช่น Sun หรือ Sat,Sun)
    const _WD = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
    rows.forEach(r => {
      const e = empById[r.emp_id] || {}; const off = String(e.weekly_off || '').toLowerCase().trim();
      if (!off) { r.is_weekoff = false; return; }
      const dow = _WD[new Date(r.work_date + 'T00:00:00Z').getUTCDay()];
      r.is_weekoff = off.split(',').map(s => s.trim().slice(0, 3)).filter(Boolean).includes(dow);
    });

    if (f.only_late) rows = rows.filter(r => r.late_min > 0);
    if (f.only_ot) rows = rows.filter(r => r.ot_hours > 0);
    if (f.only_cover) rows = rows.filter(r => r.is_cover);
    if (f.only_early) rows = rows.filter(r => r.early_out_flag);          // เฉพาะที่ออกก่อนเวลา
    if (f.only_holiday) rows = rows.filter(r => r.is_holiday);            // เฉพาะที่มาทำงานวันหยุดบริษัท
    if (f.only_weekoff) rows = rows.filter(r => r.is_weekoff);            // เฉพาะที่ทำงานในวันหยุดประจำสัปดาห์
    // แผนที่ day_value ต่อกะ (ใช้ถ่วงน้ำหนักวันจัดเวร/ขาด)
    const shDVmap = {}; (shR2.data || []).forEach(s => { shDVmap[s.shift_id] = s.day_value != null ? Number(s.day_value) : 1; });
    const dvOf = sid => (shDVmap[sid] != null ? shDVmap[sid] : 1);
    const otWhole = await getSettingBool('ot_whole_day');

    const map = {};
    function ensureM(empId) {
      if (map[empId]) return map[empId];
      const e = empById[empId] || {};
      return (map[empId] = {
        emp_id: empId, emp_name: e.name || empId, nickname: e.nickname || '', photo_url: e.photo_url || '',
        days: 0, days_home: 0, days_cover: 0, late_count: 0, late_total: 0,
        ot: 0, ot_days: 0, absent: 0, leave_days: 0, scheduled: 0, cover_by: {},
        early_out_days: 0, early_out_min: 0,
      });
    }
    // นับจากแถวลงเวลา (ตามฟิลเตอร์ที่เลือก) — ถ่วงน้ำหนักวันด้วย day_value ของกะ (ครึ่งวัน=0.5)
    rows.forEach(r => {
      const m = ensureM(r.emp_id);
      if (r.check_in) {
        // ★ 22 ต.ค. 69 — ควบกะแบบเว้นช่วง: ใช้ผลรวม day_value ที่คิดกะที่สองแล้ว
        //   (ต้องตรงกับ attByDate ของ workDaysFor ไม่งั้นส่วนเติมเครดิตด้านล่างจะหักกันหายไป)
        const dv = _attDVsum[r.emp_id + '|' + r.work_date] || r.day_value || 1;
        m.days += dv;
        if (r.is_cover) { m.days_cover += dv; m.cover_by[r.branch_name] = (m.cover_by[r.branch_name] || 0) + 1; }
        else m.days_home += dv;
        if (r.early_out_min != null && r.early_out_min > earlyGrace) { m.early_out_days++; m.early_out_min += r.early_out_min; }
      }
      if (r.late_min > 0) { m.late_count++; m.late_total += r.late_min; }
      if (Number(r.ot_hours) > 0 || Number(r.ot_hours2) > 0) {
        m.ot += otAdj(r.ot_hours, otWhole) + otAdj(r.ot_hours2, otWhole);
        m.ot_days++;
      }
      if (Number(r.late_min2) > 0) { m.late_count++; m.late_total += r.late_min2; }   // ★ สายในกะที่สอง
    });
    // ★ เครดิตควบกะที่ "สแกนไม่ครบ": วันควบ (จัดเวร ≥2 กะ) + มาทำงานจริง แต่ลงเวลาน้อยกว่าตาราง → เติมให้ครบตามควบ (เช่น สแกนครั้งเดียว = 1 → เติมเป็น 2)
    // ★ 21 ก.ย. 69 — ใช้กติกาเดียวกับเงินเดือน (workDaysFor): ตัดเวรเฉพาะกิจที่ไม่มีคนมา + ต้องจัด ≥2 กะ + ชั่วโมงจริง ≥75%
    //   เดิมใช้ตารางเวรดิบ (รวมเวรเฉพาะกิจ) และไม่เช็กชั่วโมง → รายงานลงเวลาได้วันมากกว่าเงินเดือน
    {
      const _schOkA = groupByEmp(dropPhantomAdhoc(schR.data, workedKeySet(data)));
      const _attA = groupByEmp((data || []).filter(r => r.check_in));
      const _hrMapA = shiftHoursMap(shR2.data);
      Object.keys(_attA).forEach(emp => {
        const m = map[emp]; if (!m) return;
        const w = workDaysFor(_attA[emp], _schOkA[emp], dvOf, _hrMapA, !!(empById[emp] || {}).is_manager);
        Object.keys(w.byDate).forEach(d => { const extra = w.byDate[d] - (w.attByDate[d] || 0); if (extra > 0) { m.days += extra; m.days_home += extra; } });
      });
    }
    // วันที่มาทำงานจริง (ไม่อิงฟิลเตอร์สาขา/กะ) ใช้คำนวณขาดงาน
    const workedByEmp = {};
    (wR.data || []).forEach(r => { (workedByEmp[r.emp_id] || (workedByEmp[r.emp_id] = new Set())).add(r.work_date); });
    const lvByEmp = {};
    (lvR.data || []).forEach(l => { (lvByEmp[l.emp_id] || (lvByEmp[l.emp_id] = [])).push(l); });
    const onLeave = (emp, d) => (lvByEmp[emp] || []).some(l => d >= l.start_date && d <= (l.end_date || l.start_date));
    const inBranch = emp => !f.branch_id || (empById[emp] || {}).branch_id === f.branch_id;
    // ตารางเวร -> วันที่จัดเวร + ขาดงาน (วันที่จัดเวร ผ่านไปแล้ว ไม่มา ไม่ลา)
    const schByEmp = {};
    // ★ 20 ก.ย. 69 — ตัดเวร "เพิ่มเข้ากะเฉพาะกิจ" ที่ไม่มีคนมาลงเวลาออกก่อน (ดูคำอธิบายหัวไฟล์)
    dropPhantomAdhoc(schR.data, workedKeySet(wR.data))
      .forEach(s => { if (s.shift_id) { (schByEmp[s.emp_id] || (schByEmp[s.emp_id] = {}))[s.work_date] = s.shift_id; } });
    Object.keys(schByEmp).forEach(emp => {
      if (!inBranch(emp)) return;
      const m = ensureM(emp);
      // ★ 17 ก.ย. 69 — ไม่นับเวรที่อยู่ "นอกช่วงการเป็นพนักงาน" (ก่อนวันเริ่มงาน / หลังวันสิ้นสุด)
      //   เคสจริง: ไอติม เริ่มงาน 07/09 แต่มีเวรค้างของ 06/09 อยู่ 1 แถว → ขึ้นขาดงาน 1 วัน
      //   ทั้งที่วันนั้นยังไม่ได้เป็นพนักงาน · ของเดิมกันเฉพาะฝั่ง end_date ฝั่งต้นไม่ได้กัน
      const _e = empById[emp] || {};
      const inEmploy = d => (!_e.start_date || d >= _e.start_date) && (!_e.end_date || d <= _e.end_date);
      const dates = Object.keys(schByEmp[emp]).filter(inEmploy);
      const worked = workedByEmp[emp] || new Set();
      let sc = 0, ab = 0;
      dates.forEach(d => { const dv = dvOf(schByEmp[emp][d]); sc += dv; if (d < today && !worked.has(d) && !onLeave(emp, d)) ab += dv; });
      m.scheduled = Math.round(sc * 10) / 10;
      m.absent = Math.round(ab * 10) / 10;
    });
    // ลา (วัน) ในช่วง
    Object.keys(lvByEmp).forEach(emp => {
      if (f.emp_id && emp !== f.emp_id) return;
      if (!inBranch(emp)) return;
      // ★ ถ้ากรอง "กะ" ไว้ ห้ามดึงคนที่ไม่เกี่ยวกับกะนี้กลับเข้ามาในสรุป
      if (f.shift_id && !map[emp] && !schByEmp[emp]) return;
      const m = ensureM(emp);
      let ld = 0;
      if (f.shift_id) {
        // นับเฉพาะวันลาที่ตรงกับวันที่ถูกจัด "กะนี้" ไว้
        const myDates = Object.keys(schByEmp[emp] || {});
        myDates.forEach(d => { if (onLeave(emp, d)) ld += dvOf(schByEmp[emp][d]); });
        ld = Math.round(ld * 10) / 10;
      } else {
        lvByEmp[emp].forEach(l => {
          const s = l.start_date < f.start ? f.start : l.start_date;
          const e = (l.end_date || l.start_date) > f.end ? f.end : (l.end_date || l.start_date);
          if (s <= e) ld += daysBetween(s, e);
        });
      }
      m.leave_days = ld;
    });
    // ★ หยุด (วัน) = วันในช่วง − วันทำงาน − ลา − ขาด (นับเป็นวันปฏิทิน · ตัดช่วงก่อนเริ่มงาน/หลังสิ้นสุด)
    Object.keys(map).forEach(emp => {
      const e = empById[emp] || {};
      let d0 = f.start, d1 = f.end;
      if (e.start_date && e.start_date > d0) d0 = e.start_date;
      if (e.end_date && e.end_date < d1) d1 = e.end_date;
      if (d1 < d0) { map[emp].off_days = 0; return; }
      const worked = workedByEmp[emp] || new Set();
      const sch = schByEmp[emp] || {};
      let off = 0;
      for (let d = d0; d <= d1; d = addDays(d, 1)) {
        if (worked.has(d)) continue;                 // ทำงาน
        if (onLeave(emp, d)) continue;               // ลา
        if (sch[d] && d < today) continue;           // ขาด (จัดเวรแต่ไม่มา)
        off++;                                       // เหลือ = หยุด/พัก
      }
      map[emp].off_days = off;
    });
    // ถ้าติ๊กตัวกรอง (เฉพาะที่สาย / มี OT / วันไปแทน) → สรุปต่อคนต้องเหลือเฉพาะคนที่เข้าเงื่อนไขจริง
    // (เดิมลูปตารางเวร/ใบลา ดึงทุกคนกลับเข้ามา ทำให้เหมือนตัวกรองไม่ทำงาน)
    const onlyMode = !!(f.only_late || f.only_ot || f.only_cover || f.only_early || f.only_holiday || f.only_weekoff);
    const keepSet = new Set(rows.map(r => r.emp_id));
    let summary = Object.values(map).map(m => ({
      ...m, ot: Math.round(m.ot * 100) / 100,
      days: Math.round(m.days * 10) / 10, days_home: Math.round(m.days_home * 10) / 10, days_cover: Math.round(m.days_cover * 10) / 10,
      early_out_hours: Math.round((m.early_out_min / 60) * 10) / 10,
      cover_detail: Object.keys(m.cover_by).map(k => k + ' ' + m.cover_by[k] + ' วัน').join(' · '),
    }));
    if (onlyMode) summary = summary.filter(m => keepSet.has(m.emp_id));
    return { ok: true, rows, summary };
  }

  // ---------- DISCIPLINE ----------
  async function hrDiscipline(which, range) {
    // รองรับ: รอบ (current/previous/prev2/prev3) หรือ ช่วงวันที่กำหนดเอง {start,end}
    const cyc = (range && range.start && range.end)
      ? { start: range.start, end: range.end, startStr: range.start, endStr: range.end }
      : cycleRange(cycleBack(which));
    const today = bkkToday();
    const endEff = cyc.end < today ? cyc.end : today;
    const discRules = await loadDisciplineRules();
    // ★ อนุโลมรายคนของรอบนี้ (คีย์ = cycle_start)
    let waiverBy = {};
    try { const { data: wv } = await sb().from('discipline_waivers').select('emp_id,reason,waived_by').eq('cycle_start', cyc.start); (wv || []).forEach(w => { waiverBy[w.emp_id] = { reason: w.reason || '', by: w.waived_by || '' }; }); } catch (_e) { /* ยังไม่ได้รัน discipline_waivers.sql */ }
    const [empsR, attR, holR, lvR, schR, shDVR] = await Promise.all([
      sb().from('employees').select('emp_id,name,nickname,photo_url,weekly_off,start_date,end_date,branch_id,is_manager').eq('active', true).or('end_date.is.null,end_date.gte.' + today),   // ★ ตัดคนที่สิ้นสุดการทำงานแล้ว (end_date < วันนี้) ออกจากบอร์ดวินัย
      fetchPaged(() => sb().from('attendance').select('emp_id,work_date,check_in,check_out,late_min,ot_hours,shift_id,early_out_min,day_value' + _LEG).gte('work_date', cyc.start).lte('work_date', endEff).order('id')).then(d => ({ data: d })),
      sb().from('holidays').select('date').eq('active', true).gte('date', cyc.start).lte('date', cyc.end),
      sb().from('leaves').select('emp_id,start_date,end_date,status').eq('status', 'approved').lte('start_date', cyc.end).gte('end_date', cyc.start),
      fetchPaged(() => sb().from('schedules').select('emp_id,work_date,shift_id,note').gte('work_date', cyc.start).lte('work_date', endEff).order('id')).then(d => ({ data: d })),   // ★ note ไว้กรองเวรเฉพาะกิจ
      sb().from('shifts').select('shift_id,day_value,start_time,end_time'),
    ]);
    if (empsR.error) throw empsR.error;
    const holidaySet = new Set((holR.data || []).map(h => h.date));
    const att = attR.data || [], leaves = lvR.data || [];
    const dvMap = {}; (shDVR.data || []).forEach(s => { dvMap[s.shift_id] = s.day_value != null ? Number(s.day_value) : 1; });
    const dvOf = sid => (dvMap[sid] != null ? dvMap[sid] : 1);
    const earlyGrace = await getSettingNum('early_out_grace_min', 10);
    const earlyWarnDays = await getSettingNum('early_out_warn_days', 3);
    const otWhole = await getSettingBool('ot_whole_day');
    // ตารางเวรต่อพนักงาน (map วันที่ → กะ ไว้ถ่วงน้ำหนักครึ่งวัน)
    const schByEmp = {};
    // ★ 20 ก.ย. 69 — ตัดเวร "เพิ่มเข้ากะเฉพาะกิจ" ที่ไม่มีคนมาลงเวลาออกก่อน (ดูคำอธิบายหัวไฟล์)
    const _schOkD = dropPhantomAdhoc(schR.data, workedKeySet(att));
    _schOkD.forEach(s => { if (s.shift_id) { (schByEmp[s.emp_id] || (schByEmp[s.emp_id] = {}))[s.work_date] = s.shift_id; } });
    const _schOkByEmpD = groupByEmp(_schOkD), _hrMapD = shiftHoursMap(shDVR.data);

    const employees = (empsR.data || []).map(e => {
      const myAtt = att.filter(a => a.emp_id === e.emp_id);
      const workedSet = new Set(myAtt.filter(a => a.check_in).map(a => a.work_date));
      // ★ 21 ก.ย. 69 — นับสายเฉพาะแถวที่สแกนเข้าจริง (ให้ตรงกับหน้าคะแนน/เงินเดือน)
      const late = myAtt.filter(a => a.check_in && a.late_min > 0);
      const late2 = myAtt.filter(a => a.check_in2 && a.late_min2 > 0);   // ★ 22 ต.ค. 69 — สายในกะที่สอง
      const late_count = late.length + late2.length;
      const late_total = late.reduce((s, a) => s + (a.late_min || 0), 0) + late2.reduce((s, a) => s + (a.late_min2 || 0), 0);
      const ot_hours = Math.round(myAtt.reduce((s, a) => s + otAdj(a.ot_hours, otWhole) + otAdj(a.ot_hours2, otWhole), 0) * 10) / 10;
      const myLeaves = leaves.filter(l => l.emp_id === e.emp_id);
      const onLeave = (dateStr) => myLeaves.some(l => dateStr >= l.start_date && dateStr <= (l.end_date || l.start_date));

      // ถ่วงน้ำหนักวันด้วย day_value (ครึ่งวัน=0.5) — มีผลกับ "วันทำงาน/ขาด/วินัย"
      // ลำดับ: ค่าที่ปรับรายวันในแถวลงเวลา (เช่น ลาฉุกเฉินครึ่งวัน) → ค่าจากกะ → 1
      const attDV = {}; myAtt.forEach(a => { if (a.check_in) attDV[a.work_date] = (attDV[a.work_date] || 0) + (a.day_value != null ? Number(a.day_value) : (dvOf(a.shift_id) + (a.check_in2 ? dvOf(a.shift_id2) : 0))); });   // ควบกะ: บวกทุกกะในวัน (รวมกะที่สอง)
      // ★ 21 ก.ย. 69 — วันทำงานกติกาเดียวกับเงินเดือน (รวมเครดิตควบกะ) · เดิมหน้าวินัยไม่ให้เครดิตควบเลย น้อยกว่าหน้าอื่น 1 วัน
      const days_worked = workDaysFor(myAtt, _schOkByEmpD[e.emp_id], dvOf, _hrMapD, !!e.is_manager).total;
      // ออกก่อนเวลา (เกินผ่อนผัน) — เก็บจำนวนครั้ง + รวมนาที
      const earlyRows = myAtt.filter(a => a.early_out_min != null && a.early_out_min > earlyGrace);
      const early_out_count = earlyRows.length;
      const early_out_min = earlyRows.reduce((s, a) => s + (a.early_out_min || 0), 0);
      // นับเฉพาะ "วันที่มีการจัดเวรที่ผ่านไปแล้ว (ก่อนวันนี้)" · ขาด = จัดเวรแต่ไม่มา+ไม่ลา (ถ่วง day_value)
      const basis = 'roster';
      const mySchedMap = schByEmp[e.emp_id] || {};
      // ★ ไม่นับ "ขาด/วันควรทำ" หลังวันสิ้นสุดการทำงาน (end_date) — พนักงานลาออกแล้วไม่ควรโดนขาด/หักคะแนน แม้มีเวรจัดล่วงหน้าค้างอยู่
      // ★ 17 ก.ย. 69 — กันฝั่งต้นด้วย: ไม่นับเวรที่อยู่ "ก่อนวันเริ่มงาน" (start_date)
      //   เคสจริง: ไอติม เริ่มงาน 07/09 แต่มีเวรค้างของ 06/09 → ขึ้นขาดงาน 1 วันทั้งที่ยังไม่ได้เป็นพนักงาน
      const pastSched = Object.keys(mySchedMap).filter(d => d < today
        && (!e.start_date || d >= e.start_date)
        && (!e.end_date || d <= e.end_date));
      const days_should = Math.round(pastSched.reduce((s, d) => s + dvOf(mySchedMap[d]), 0) * 10) / 10;
      let absent = 0;
      pastSched.forEach(d => { if (!workedSet.has(d) && !onLeave(d)) absent += dvOf(mySchedMap[d]); });
      absent = Math.round(absent * 10) / 10;
      const lv = disciplineLevel(late_count, absent, discRules);   // เกณฑ์นับครั้ง (เก็บไว้อ้างอิง)
      return {
        emp_id: e.emp_id, emp_name: e.name, nickname: e.nickname || '', photo_url: e.photo_url || '', branch_id: e.branch_id || '',
        late_count, late_total, ot_hours, absent,
        late_dates: late.map(a => a.work_date), absent_dates: pastSched.filter(d => !workedSet.has(d) && !onLeave(d)),
        early_out_count, early_out_hours: Math.round((early_out_min / 60) * 10) / 10,
        early_out_warn: early_out_count >= earlyWarnDays,
        days_should, days_worked, basis,
        rule_level: lv.level, rule_level_name: lv.level_name,       // ← เกณฑ์เก่า (นับครั้ง) ไว้เทียบเฉย ๆ
      };
    });

    // ★ ระดับวินัย "ตัดสินจากคะแนน" เพียงตัวเดียว (เลิกใช้ 2 เกณฑ์ซ้อนกันจนตัวเลขขัดกัน)
    const sc = await hrScoreGet(which, range);
    const scMap = {}; (sc.employees || []).forEach(s => { scMap[s.emp_id] = s; });

    // การดำเนินการที่ทำไปแล้ว "ในรอบนี้" (ไว้เช็กว่ารอบนี้ทำขั้นถัดไปหรือยัง) + "ช่วงสะสม (window)" (ไว้คิดบันไดสะสม)
    // ★ วินัยสะสมแบบ rolling window: นับใบเตือน/ขั้นวินัยย้อนหลัง N เดือน (ทำดีต่อเนื่องเกิน window = เคลียร์)
    const winMonths = await getSettingNum('disc_window_months', 6);
    // ★ เพดานขั้นวินัย — ความรุนแรงของรอบนี้จำกัดขั้นสูงสุดที่ระบบจะเสนอ
    //   เดิม breach เป็นแค่ธง ใช่/ไม่ใช่ ไม่ได้ดูว่าตกแบนด์ไหน คนที่เคยโดนวาจาแล้วพอสายเล็ก ๆ จนตกแบนด์ "วาจา"
    //   ระบบจะดันไป "ลายลักษณ์อักษร" ทันที — ความผิดเบากว่าแต่ขั้นหนักกว่า
    //   ทางแก้: เพดาน = ขั้นของแบนด์รอบนี้ · แต่ "ทำผิดซ้ำ" ยกเพดานได้ (ทำขั้นเดิมครบ N ครั้งใน window → เลื่อนขึ้น 1 ขั้น)
    // ★ 21 ก.ย. 69 — เกณฑ์ตักเตือนแยกออกจากคะแนนวินัยแล้ว
    //   เดิม: ใช้แบนด์คะแนน (100 − 5/ครั้งที่สาย) → สาย 6 ครั้งครั้งละ 2 นาที ก็โดนตักเตือน
    //   ข้อมูลจริงรอบ 21/08–20/09: เกณฑ์เดิมตีธง 21 จาก 36 คน (58%) — ไม่ใช่ระบบวินัย แต่เป็นเสียงรบกวน
    //   และกลับหัวกลับหาง: เฟิร์น สาย 21 ครั้ง รวม 163 นาที → ใบเตือนระดับ 2
    //                          ข้าวตัง สาย 6 ครั้ง รวม 315 นาที → แค่ตักเตือนวาจา
    //   ใหม่: นับ "นาทีสายรวมต่อเดือน" — สายนานแค่ไหนนับเท่านั้น ไม่ลงโทษการสายนิดหน่อยบ่อยครั้ง
    //   คะแนนวินัยยังคิดเหมือนเดิมทุกอย่าง แต่ใช้ตัดสิน "เบี้ยวินัย/โบนัส" อย่างเดียว ไม่เกี่ยวกับขั้นตักเตือน
    const lateMinTotal = await getSettingNum('disc_late_min_total', 260);   // นาทีสายรวมต่อรอบ → ตักเตือนด้วยวาจา
    const absentMinD  = await getSettingNum('disc_absent_min', 1);          // ขาดกี่วัน → ตักเตือนด้วยวาจา
    const capOn = (await getSettingNum('disc_cap_enabled', 1)) !== 0;
    const capN  = Math.max(1, await getSettingNum('disc_cap_repeat_n', 2));
    const _wStart = new Date(bkkToday() + 'T00:00:00'); _wStart.setMonth(_wStart.getMonth() - (winMonths > 0 ? winMonths : 6));
    const winStart = _wStart.toISOString().slice(0, 10);
    const [{ data: actsRaw }, { data: wAll }, { data: winActsRaw }] = await Promise.all([
      sb().from('disc_actions').select('*').eq('cycle_start', cyc.start),
      sb().from('warnings').select('warning_id,status'),
      sb().from('disc_actions').select('id,emp_id,action_type,status,performed_at,warning_id,need_ack,ack_at,doc_at').gte('performed_at', winStart),
    ]);
    const liveWarn = new Set((wAll || []).filter(w => w.status !== 'cancelled').map(w => String(w.warning_id)));
    const _live = a => a.status !== 'cancelled' && (!a.warning_id || liveWarn.has(String(a.warning_id)));
    const acts = (actsRaw || []).filter(_live);
    const actMap = {}; (acts || []).forEach(a => { (actMap[a.emp_id] || (actMap[a.emp_id] = [])).push(a); });
    // สะสมภายใน window (ต่อคน)
    const winMap = {}; (winActsRaw || []).filter(_live).forEach(a => { (winMap[a.emp_id] || (winMap[a.emp_id] = [])).push(a); });

    // ★ เคสพิจารณาเลิกจ้าง — คนที่ผ่านมติแล้ว ไม่ต้องเร่งให้ออกใบเตือนซ้ำ แค่เปลี่ยนสถานะให้เห็น
    const TERM_DEC_LABEL = {
      terminate_proposed: 'เห็นควรเสนอเลิกจ้าง', not_terminate: 'ไม่เห็นควรเลิกจ้าง',
      probation: 'ให้โอกาส / คุมประพฤติ', transfer: 'ย้ายสาขา/หน้าที่', training: 'อบรมแก้ไข',
    };
    const termMap = {};
    try {
      const { data: tcs } = await sb().from('termination_cases')
        .select('id,case_no,emp_id,status,decision,opened_at,closed_at')
        .neq('status', 'cancelled').order('opened_at', { ascending: false });
      (tcs || []).forEach(c => { if (!termMap[c.emp_id]) termMap[c.emp_id] = c; });   // เคสล่าสุดของแต่ละคน
    } catch (_e) { /* ยังไม่ได้รัน termination.sql ก็ข้าม */ }

    const ACT_LABEL = { verbal: 'ตักเตือนด้วยวาจา', written: 'ตักเตือนลายลักษณ์อักษร', warning: 'ออกใบเตือน', coaching: 'คุยปรับพฤติกรรม', note: 'บันทึกเพิ่มเติม' };
    const out = employees.map(e => {
      const s = scMap[e.emp_id] || {};
      const tc = termMap[e.emp_id] || null;
      const mine = (actMap[e.emp_id] || []).sort((a, b) => String(b.performed_at).localeCompare(String(a.performed_at)));
      // ★ บันไดวินัย "สะสม" (rolling window · ไม่รีเซ็ตรายรอบ):
      //   แบนด์คะแนนรอบนี้ = ตัวจับว่า "รอบนี้ทำผิดถึงเกณฑ์" (breach) · ประวัติสะสมใน window = ขั้นที่เคยทำ
      //   ขั้นต่อไป = ขั้นเหนือจากที่เคยทำ (วาจา→ลายลักษณ์→ใบเตือน 1→2→3) · เตือนเฉพาะรอบที่ breach เท่านั้น
      // ★ ค่า 0 = ปิดเกณฑ์นั้น (หน้าตั้งค่าบอกไว้แบบนี้) — ไม่งั้น 0 >= 0 จะตีธงทุกคน
      const _hitLate = lateMinTotal > 0 && (e.late_total || 0) >= lateMinTotal;
      const _hitAbsent = absentMinD > 0 && (e.absent || 0) >= absentMinD;
      const breach = _hitLate || _hitAbsent;                           // คะแนนรอบนี้ตกถึงเกณฑ์ต้องดำเนินการ (แบนด์ใดก็ตามที่มี action)
      const winMine = winMap[e.emp_id] || [];
      const verbalDone = winMine.some(a => a.action_type === 'verbal');
      const writtenDone = winMine.some(a => a.action_type === 'written');
      const warningCount = winMine.filter(a => a.action_type === 'warning').length;
      const nearTermination = warningCount >= 3;                // ครบ 3 ใบสะสม → พิจารณาเลิกจ้าง
      // ขั้นถัดไปในบันไดสะสม
      let cumNext = !verbalDone ? 'verbal' : (!writtenDone ? 'written' : 'warning');
      // ★ เพดานตามความรุนแรงของรอบนี้ + ยกเพดานเมื่อทำผิดซ้ำ
      const _STEPS = ['verbal', 'written', 'warning'];
      const _rawNext = cumNext;
      let capIdx = -1, capRaised = 0;
      // ★ เกณฑ์ใหม่มีขั้นเดียวคือ "วาจา" — ขั้นสูงกว่ามาจาก "ทำผิดซ้ำ" เท่านั้น (ยกเพดานข้างล่าง)
      if (capOn && breach) {
        capIdx = _STEPS.indexOf('verbal');
        if (capIdx >= 0) {
          const _cnt = t => winMine.filter(a => a.action_type === t).length;
          while (capIdx < _STEPS.length - 1 && _cnt(_STEPS[capIdx]) >= capN) { capIdx++; capRaised++; }
        }
      }
      if (capIdx >= 0) { const _ni = _STEPS.indexOf(cumNext); if (_ni > capIdx) cumNext = _STEPS[capIdx]; }
      const capNote = (capIdx < 0) ? ''
        : (capRaised > 0
            ? ('ยกเพดานขึ้น ' + capRaised + ' ขั้น — ทำขั้นเดิมครบ ' + capN + ' ครั้งใน ' + winMonths + ' เดือน')
            : (_STEPS.indexOf(_rawNext) > capIdx
                ? ('จำกัดไว้ที่ ' + ACT_LABEL[_STEPS[capIdx]] + ' ตามความรุนแรงของรอบนี้ (บันไดสะสมชี้ไปที่ ' + ACT_LABEL[_rawNext] + ')')
                : ''));
      // ★ Rule A: เลื่อนขั้นได้เมื่อ "เอกสารตักเตือนก่อนหน้าสมบูรณ์ (HR ปิด+แนบเอกสารเซ็น) และมีสาย/ขาดวันใหม่หลังวันปิดเอกสาร"
      const ladderActs = winMine.filter(a => a.action_type === 'verbal' || a.action_type === 'written' || a.action_type === 'warning')
        .sort((a, b) => String(b.performed_at).localeCompare(String(a.performed_at)));
      const lastLadder = ladderActs[0] || null;
      const _infrDates = [...(e.late_dates || []), ...(e.absent_dates || [])];
      let observing = false, obsState = null, obsSince = null;
      if (lastLadder) {
        const _docAt = lastLadder.doc_at || null;
        if (!_docAt) { observing = true; obsState = 'await_doc'; }                       // ยังไม่ปิดเอกสาร → รอ HR
        else { obsSince = String(_docAt).slice(0, 10); if (!_infrDates.some(d => d > obsSince)) { observing = true; obsState = 'watching'; } }  // ปิดแล้ว ยังไม่ผิดใหม่ → สังเกต
      }
      const _waiver = waiverBy[e.emp_id] || null;   // ★ อนุโลมรอบนี้ → ไม่เร่งดำเนินการ
      const need = (_waiver ? null : ((breach && !nearTermination && !observing) ? cumNext : null));
      const ladder = [
        { type: 'verbal', label: ACT_LABEL.verbal, done: verbalDone },
        { type: 'written', label: ACT_LABEL.written, done: writtenDone },
        { type: 'warning', label: 'ใบเตือน ' + warningCount + '/3', done: nearTermination, count: warningCount },
      ];
      const doneOfNeed = need ? mine.find(a => a.action_type === need) : null;   // รอบนี้ทำขั้นนั้นหรือยัง
      const lastAct = mine[0] || null;
      const pendingAck = mine.filter(a => a.need_ack && !a.ack_at).length;
      return {
        ...e,
        score: s.score != null ? s.score : null,
        start_score: s.start != null ? s.start : null,
        total_deduct: s.total_deduct != null ? s.total_deduct : null,
        // ★ 21 ก.ย. 69 — แถบใหญ่บนการ์ด = "สถานะวินัย" ไม่ใช่แบนด์คะแนนอีกต่อไป
        //   คะแนนย้ายไปอยู่ช่อง bonus_band_* — ใช้ตัดสินเบี้ยวินัย/โบนัสเท่านั้น
        band_label: _waiver ? 'ปกติ · อนุโลมรอบนี้' : (breach ? 'เข้าเกณฑ์ตักเตือน' : 'ปกติ'),
        band_color: _waiver ? '#16a34a' : (breach ? '#d97706' : '#16a34a'),
        // แถบคะแนนเดิม — ตอนนี้แปลว่า "ได้เบี้ยวินัยหรือไม่" เท่านั้น
        bonus_band_label: s.band_label || '',
        bonus_band_color: s.band_color || '#475569',
        // เหตุที่เข้าเกณฑ์ — บอกให้ชัดว่าติดเพราะอะไร ไม่ต้องเดา
        breach_late: _hitLate, breach_absent: _hitAbsent,
        breach_why: [ _hitLate ? ('สายรวม ' + (e.late_total||0) + ' นาที (เกณฑ์ ' + lateMinTotal + ')') : '',
                      _hitAbsent ? ('ขาดงาน ' + (e.absent||0) + ' วัน (เกณฑ์ ' + absentMinD + ')') : '' ].filter(Boolean).join(' · '),
        rule_late_min_total: lateMinTotal, rule_absent_min: absentMinD,
        bonus: s.bonus || 0,
        // ★ ระดับมาจากบันไดสะสมล้วน ๆ — ไม่อ่านจากแบนด์คะแนนอีกแล้ว
        level: _waiver ? 0 : (need === 'verbal' ? 1 : (need === 'written' ? 2 : (need === 'warning' ? 3 : 0))),
        level_name: _waiver ? 'ปกติ · อนุโลมรอบนี้'
                  : (need ? (need === 'warning' ? ('ออกใบเตือน (ใบที่ ' + (warningCount + 1) + ')') : ACT_LABEL[need])
                          : (breach ? 'เข้าเกณฑ์ตักเตือน' : 'ปกติ')),
        level_color: _waiver ? '#16a34a' : (breach ? '#d97706' : '#16a34a'),
        action_needed: need,
        action_needed_label: need ? (need === 'warning' ? ('ออกใบเตือน (ใบที่ ' + (warningCount + 1) + ')') : ACT_LABEL[need]) : '',
        breach_this_cycle: breach,                              // รอบนี้คะแนนตกถึงเกณฑ์ทำผิดหรือไม่
        warning_total: warningCount,                            // ใบเตือนสะสมใน window
        near_termination: nearTermination,                      // ครบ 3 ใบ → พิจารณาเลิกจ้าง
        verbal_done: verbalDone, written_done: writtenDone,
        window_months: winMonths,
        cap_enabled: capOn, cap_repeat_n: capN,                  // เพดานขั้นวินัย (เปิดอยู่ไหม · ทำซ้ำกี่ครั้งถึงยกเพดาน)
        band_cap: capIdx >= 0 ? _STEPS[capIdx] : null,           // เพดานหลังยกแล้ว
        cap_raised: capRaised,                                   // ยกไปกี่ขั้น
        cap_note: capNote,                                       // คำอธิบายให้ HR อ่าน
        ladder,                                                 // บันไดสะสม (วาจา/ลายลักษณ์/ใบเตือน x/3)
        ladder_done: ladder.filter(x => x.done).length,
        ladder_total: ladder.length,
        action_done: !!doneOfNeed,
        action_done_at: doneOfNeed ? doneOfNeed.performed_at : null,
        action_done_by: doneOfNeed ? doneOfNeed.performed_by : null,
        // สถานะ: ปิดเคสแล้ว / มีเคสเปิด / ครบ 3 ใบรอเปิดเคส / รอบนี้ต้องทำขั้นถัดไป / ทำแล้ว / ไม่ต้องทำ
        action_status: (tc && tc.status === 'closed') ? 'case_closed'
          : (tc ? 'case_open' : (nearTermination ? 'need_termination' : ((lastLadder && !lastLadder.doc_at) ? 'await_doc' : ((observing && breach) ? 'observing' : (!need ? 'none' : (doneOfNeed ? 'done' : 'pending')))))),
        observing: observing, obs_state: obsState, obs_since: obsSince,
        last_action_type: lastLadder ? lastLadder.action_type : null,
        last_action_doc_at: lastLadder ? (lastLadder.doc_at || null) : null,
        // ★ 21 ก.ย. 69 — ไว้ทำปุ่ม "เปิดเอกสาร + ให้เซ็น" บนการ์ดโดยตรง (เดิมซ่อนอยู่ในไทม์ไลน์ หาไม่เจอ)
        last_action_id: lastLadder ? lastLadder.id : null,
        last_action_need_ack: lastLadder ? !!lastLadder.need_ack : false,
        last_action_ack_at: lastLadder ? (lastLadder.ack_at || null) : null,
        term_case: tc ? {
          id: tc.id, case_no: tc.case_no, status: tc.status,
          decision: tc.decision || null,
          decision_label: tc.decision ? (TERM_DEC_LABEL[tc.decision] || tc.decision) : '',
          closed_at: tc.closed_at || null,
        } : null,
        last_action: lastAct ? { type: lastAct.action_type, label: ACT_LABEL[lastAct.action_type] || lastAct.action_type, at: lastAct.performed_at, by: lastAct.performed_by, ack_at: lastAct.ack_at } : null,
        actions_count: mine.length,
        pending_ack: pendingAck,
        // ★ ไทม์ไลน์การดำเนินการ "ในรอบนี้" (เรียงเก่า→ใหม่) — ใช้ดูว่าคนนี้โดนอะไรมาแล้วบ้าง ควรทำอะไรต่อ
        timeline: mine.slice().reverse().map(a => ({
          type: a.action_type,
          label: ACT_LABEL[a.action_type] || a.action_type,
          at: a.performed_at,
          by: a.performed_by,
          reason: a.reason || '',
          warning_id: a.warning_id || null,
          need_ack: !!a.need_ack,
          ack_at: a.ack_at || null,
        })),
        waived: !!_waiver,                                      // ★ อนุโลมรอบนี้
        waive_reason: _waiver ? _waiver.reason : '',
        waive_by: _waiver ? _waiver.by : '',
        // ★ 21 ก.ย. 69 — อนุโลมแล้วต้องหลุดสถานะจริง ไม่ใช่แค่ติดป้ายเพิ่ม
        //   เดิม: waived ทำแค่ need = null (ไม่เร่งให้ดำเนินการ)
        //   แต่ band_label/band_color ยังเป็นแถบสีส้ม "ตักเตือนด้วยวาจา" เหมือนเดิม
        //   การ์ดจึงขึ้น [ตักเตือนด้วยวาจา] คู่กับ [อนุโลมรอบนี้] พร้อมกัน — ขัดกันเอง อ่านแล้วสับสน
        //   ใหม่: สถานะที่แสดงเป็น "ปกติ" · เก็บแถบเดิมไว้ใน band_*_raw ให้ HR ยังตรวจย้อนหลังได้
        //   คะแนนไม่แก้ — อนุโลมคือ "ไม่เอาผิด" ไม่ใช่ "ลบประวัติ"
        band_label_raw: s.band_label || '',
        band_color_raw: s.band_color || '',
        level_name_raw: s.warn_name || (s.band_label || ''),
      };
    }).sort((a, b) => (a.score == null ? 999 : a.score) - (b.score == null ? 999 : b.score));

    return { ok: true, employees: out, cycle: cyc, start_score: sc.start_score, bands: sc.bands || [] };
  }
  // ★ อนุโลม/ยกเลิกอนุโลม วินัยรายคน (เฉพาะรอบ) — waived=true ตั้ง, false ยกเลิก
  async function hrDiscWaive(p) {
    p = p || {};
    if (!p.emp_id) return { ok: false, error: 'ไม่ระบุพนักงาน' };
    const cyc = (p.range && p.range.start && p.range.end) ? { start: p.range.start } : cycleRange(cycleBack(p.cycle));
    if (p.waived === false) {
      const { error } = await sb().from('discipline_waivers').delete().eq('emp_id', String(p.emp_id)).eq('cycle_start', cyc.start);
      if (error) return { ok: false, error: error.message };
      await logAct('ยกเลิกอนุโลมวินัย', p.emp_id, 'รอบ ' + cyc.start);
      return { ok: true, waived: false };
    }
    if (!p.reason || !String(p.reason).trim()) return { ok: false, error: 'ต้องระบุเหตุผลการอนุโลม' };
    const { error } = await sb().from('discipline_waivers').upsert({ emp_id: String(p.emp_id), cycle_start: cyc.start, reason: String(p.reason).trim(), waived_by: p.by || 'สำนักงาน (HR)' }, { onConflict: 'emp_id,cycle_start' });
    if (error) return { ok: false, error: error.message + ' (ถ้าเพิ่งเปิดใช้ ต้องรัน discipline_waivers.sql)' };
    await logAct('อนุโลมวินัย', p.emp_id, 'รอบ ' + cyc.start + ' · ' + String(p.reason).trim());
    return { ok: true, waived: true };
  }

  // ---------- เคสวินัย: บันทึกการดำเนินการ (ตักเตือนวาจา / ลายลักษณ์อักษร / คุยปรับพฤติกรรม) ----------
  // ผู้จัดการสาขา หรือ สำนักงาน ใช้ร่วมกันได้ · สาเหตุเป็นช่องบังคับ
  async function hrDiscActionAdd(d) {
    d = d || {};
    if (!d.emp_id) return { ok: false, error: 'ไม่ระบุพนักงาน' };
    if (!d.reason || !String(d.reason).trim()) return { ok: false, error: 'ต้องระบุสาเหตุ' };
    // ★ 13 พ.ย. 69 — เพิ่มชนิด 'probation' = แจ้งผลประเมินทดลองงานให้พนักงานกดรับทราบ
    //   ไม่อยู่ใน STEP_RANK จึงไม่ติดบันไดวินัย (วาจา → ลายลักษณ์ → ใบเตือน)
    //   เพราะเป็นการ "แจ้งให้ทราบ" ไม่ใช่การลงโทษทางวินัย
    const type = ['verbal', 'written', 'warning', 'coaching', 'note', 'probation'].includes(d.action_type) ? d.action_type : 'verbal';
    const ACT_LABEL = { verbal: 'ตักเตือนด้วยวาจา', written: 'ตักเตือนลายลักษณ์อักษร', warning: 'ออกใบเตือน', coaching: 'คุยปรับพฤติกรรม', note: 'บันทึกเพิ่มเติม', probation: 'แจ้งผลการประเมินทดลองงาน' };

    const { data: emp } = await sb().from('employees').select('emp_id,name,branch_id').eq('emp_id', String(d.emp_id)).maybeSingle();
    if (!emp) return { ok: false, error: 'ไม่พบพนักงานรหัสนี้' };

    // ★ บังคับ "บันไดวินัย" ตามลำดับ + มีหลักฐานทุกขั้น (verbal → written → warning)
    //   coaching/note = บันทึกทั่วไป ไม่บังคับลำดับ
    const STEP_RANK = { verbal: 1, written: 2, warning: 3 };
    // ★ 21 ก.ย. 69 — เลิกบังคับแนบรูปหลักฐานตอนบันทึก
    //   หลักฐานตามขั้นตอนใหม่ = ① บันทึก → ② พนักงานกดรับทราบในแอป → ③ HR ให้เซ็นบนจอในเอกสารที่ระบบสร้าง (hrDiscSign)
    //   ลายเซ็นในขั้น ③ คือหลักฐานรับทราบ — บังคับรูปตอนบันทึกทำให้ต้องพิมพ์กระดาษมาเซ็นก่อน ขัดกับขั้นตอนที่ออกแบบ
    //   รูปประกอบ (ถ้ามี) ยังแนบได้เหมือนเดิม
    if (STEP_RANK[type]) {
      if (STEP_RANK[type] > 1) {
        // ★ เช็กขั้นก่อนหน้าจาก "ช่วงสะสม (window)" ไม่ใช่รายรอบ — วาจา/ลายลักษณ์จากเดือนก่อนนับต่อได้
        const _wm = await getSettingNum('disc_window_months', 6);
        const _ws = new Date(bkkToday() + 'T00:00:00'); _ws.setMonth(_ws.getMonth() - (_wm > 0 ? _wm : 6));
        const { data: prior } = await sb().from('disc_actions').select('action_type,status').eq('emp_id', emp.emp_id).neq('status', 'cancelled').gte('performed_at', _ws.toISOString().slice(0, 10));
        const done = new Set((prior || []).map(a => a.action_type));
        const missing = [];
        if (!done.has('verbal')) missing.push(ACT_LABEL['verbal']);
        if (type === 'warning' && !done.has('written')) missing.push(ACT_LABEL['written']);
        if (missing.length) return { ok: false, error: 'ต้องทำขั้นก่อนหน้าให้ครบก่อน (บังคับตามลำดับ + มีหลักฐานทุกขั้น): ยังขาด ' + missing.join(' → ') };
      }
    }

    const photos = (Array.isArray(d.photos) && d.photos.length) ? await _uploadMany('disc', d.photos) : null;
    const needAck = d.need_ack === false ? false : true;
    const row = {
      emp_id: emp.emp_id, emp_name: emp.name, branch_id: emp.branch_id || null,
      action_type: type, level: d.level != null ? Number(d.level) : null, level_name: d.level_name || ACT_LABEL[type],
      score: d.score != null ? Number(d.score) : null, band_label: d.band_label || null,
      cycle_start: d.cycle_start || null, cycle_end: d.cycle_end || null,
      late_count: d.late_count != null ? Number(d.late_count) : null,
      late_total: d.late_total != null ? Number(d.late_total) : null,
      absent_count: d.absent_count != null ? Number(d.absent_count) : null,
      reason: String(d.reason).trim(),
      detail: d.detail || null,
      warning_id: d.warning_id || null,
      performed_by: d.performed_by || 'สำนักงาน (HR)',
      performed_role: d.performed_role === 'mgr' ? 'mgr' : 'hr',
      need_ack: needAck,
      status: needAck ? 'pending_ack' : 'acknowledged',
      ack_at: needAck ? null : new Date().toISOString(),
      photos,
    };
    const { data: ins, error } = await sb().from('disc_actions').insert(row).select('id').single();
    if (error) throw error;

    // แจ้งพนักงาน (กล่องแจ้งเตือน) — ตัวประตูรับทราบในหน้ารับส่งผลัดจะดึงจาก disc_actions โดยตรงอีกที
    if (needAck) {
      try {
        await sb().from('emp_notifications').insert({
          emp_id: emp.emp_id, kind: 'info',
          title: ACT_LABEL[type],
          body: String(d.reason).trim().slice(0, 300),
          ref: 'disc:' + (ins ? ins.id : ''), created_by: row.performed_by,
        });
      } catch (_e) { /* ตารางแจ้งเตือนยังไม่มีก็ข้าม */ }
    }
    await logAct(ACT_LABEL[type], emp.emp_id, String(d.reason).trim().slice(0, 120));
    return { ok: true, id: ins ? ins.id : null };
  }

  // ไทม์ไลน์เคสวินัยรายบุคคล (การดำเนินการ + ใบเตือน รวมกัน เรียงตามเวลา)
  async function hrDiscDocComplete(d) {
    if (!d || d.id == null) return { ok: false, error: 'ไม่ระบุรายการ' };
    if (!d.doc_image) return { ok: false, error: 'ต้องแนบรูปเอกสารที่เซ็นแล้วก่อน (บังคับ)' };
    const urls = await _uploadMany('disc', [d.doc_image]);
    const doc_url = urls && urls[0];
    if (!doc_url) return { ok: false, error: 'อัปโหลดเอกสารไม่สำเร็จ' };
    const { error } = await sb().from('disc_actions').update({ doc_url, doc_at: new Date().toISOString(), doc_by: d.by || 'สำนักงาน (HR)' }).eq('id', d.id);
    if (error) return { ok: false, error: error.message };
    return { ok: true, doc_url };
  }

  // ★ 21 ก.ย. 69 — เซ็นรับทราบบนจอ (HR เป็นคนเปิดหน้าให้พนักงานเซ็นตรงหน้า)
  //   แทนขั้นตอนเดิมที่ต้องพิมพ์เอกสาร → ให้เซ็นกระดาษ → ถ่ายรูป → อัปโหลด
  //   ผลลัพธ์เหมือนกันทุกอย่าง: ได้ doc_url + doc_at → hrDiscipline Rule A ปลดล็อกบันไดวินัยให้เดินต่อ
  //
  //   หมายเหตุสำคัญ: ฟังก์ชันนี้อยู่ฝั่ง HR เท่านั้น (เรียกผ่าน dispatch + รหัสผ่าน HR)
  //   ฝั่งพนักงาน (แอปรับส่งผลัด) ไม่มีหน้าจอเซ็น — พนักงานยังกดรับทราบแบบเดิม
  //
  //   ack_at จะถูกเซ็ตให้ด้วยถ้ายังว่าง เพราะการเซ็นต่อหน้า HR = รับทราบแล้วจริง
  //   ไม่ต้องให้พนักงานไปกดรับทราบซ้ำในแอปอีก
  async function hrDiscSign(d, auth) {
    d = d || {};
    // ★ 21 ก.ย. 69 — ผจก.สาขาให้พนักงานเซ็นได้ (อยู่หน้างานกับพนักงาน) แต่เฉพาะพนักงานสาขาตัวเอง
    //   ชื่อผู้ดำเนินการมาจากการล็อกอินจริง ไม่เชื่อค่าที่หน้าจอส่งมา
    const me = await _scActor(auth);
    if (me.role === 'invalid') return { ok: false, error: 'สิทธิ์ ผจก. ไม่ถูกต้อง — ล็อกอินใหม่' };
    if (d.id == null) return { ok: false, error: 'ไม่ระบุรายการ' };
    if (!d.signature) return { ok: false, error: 'ยังไม่ได้เซ็นชื่อ' };
    const typedName = String(d.typed_name || '').trim().slice(0, 120);
    if (!typedName) return { ok: false, error: 'ต้องพิมพ์ชื่อ-นามสกุลกำกับใต้ลายเซ็น' };
    const agree = (d.agree === false) ? false : true;
    const disagreeReason = String(d.disagree_reason || '').trim().slice(0, 500);
    if (!agree && !disagreeReason) return { ok: false, error: 'กรณีไม่เห็นด้วย ต้องระบุเหตุผล' };

    const { data: row } = await sb().from('disc_actions')
      .select('id,emp_id,emp_name,action_type,level_name,need_ack,ack_at,status').eq('id', d.id).maybeSingle();
    if (!row) return { ok: false, error: 'ไม่พบรายการนี้' };
    if (row.status === 'cancelled') return { ok: false, error: 'รายการนี้ถูกยกเลิกไปแล้ว' };
    if (me.role === 'mgr') {
      const { data: em } = await sb().from('employees').select('branch_id').eq('emp_id', row.emp_id).maybeSingle();
      if (!em || String(em.branch_id || '') !== String(me.branch_id)) return { ok: false, error: 'ให้เซ็นได้เฉพาะพนักงานสาขาตัวเอง' };
    }
    // ★ 21 ก.ย. 69 — บังคับลำดับขั้น: ② พนักงานกดรับทราบในแอป ต้องเสร็จก่อน ③ HR พูดคุย+ให้เซ็น
    //   กันข้ามขั้น (เช่นเปิดหน้านี้ตรง ๆ จาก console) ไม่ใช่แค่ซ่อนปุ่มที่หน้าจอ
    if (row.need_ack && !row.ack_at) {
      return { ok: false, error: 'ยังข้ามขั้นไม่ได้ — พนักงานต้องกดรับทราบในแอปรับส่งผลัดก่อน (ขั้นที่ 2)' };
    }

    const urls = await _uploadMany('disc-sign', [d.signature]);
    const sigUrl = urls && urls[0];
    if (!sigUrl) return { ok: false, error: 'อัปโหลดลายเซ็นไม่สำเร็จ' };

    const now = new Date().toISOString();
    const upd = {
      ack_signature: sigUrl,
      ack_typed_name: typedName,
      ack_agree: agree,
      ack_disagree_reason: agree ? null : disagreeReason,
      doc_url: sigUrl,
      doc_at: now,
      doc_by: me.name + ' · เซ็นบนจอ',
    };
    // ยังไม่เคยกดรับทราบในแอป → ถือว่าการเซ็นต่อหน้า HR คือการรับทราบ
    if (!row.ack_at) {
      upd.ack_at = now;
      upd.status = 'acknowledged';
      upd.ack_device = 'เซ็นบนจอที่หน้าวินัย (' + me.name + ')';
      if (d.note) upd.ack_note = String(d.note).slice(0, 500);
    }
    const { error } = await sb().from('disc_actions').update(upd).eq('id', d.id);
    if (error) {
      return { ok: false, error: /ack_signature|ack_agree|ack_typed_name|ack_disagree/.test(String(error.message || ''))
        ? 'ยังไม่ได้รัน supabase/disc-signature-2569-09-21.sql (ไม่มีคอลัมน์ลายเซ็น)'
        : error.message };
    }
    await logAct((agree ? 'เซ็นรับทราบ' : 'เซ็นรับทราบแต่ไม่เห็นด้วย') + ' · ' + (row.level_name || row.action_type),
      row.emp_id, typedName + (agree ? '' : ' · เหตุผล: ' + disagreeReason));
    return { ok: true, signature: sigUrl, agree, acked: !row.ack_at };
  }
  async function hrDiscTimeline(empId) {
    if (!empId) return { ok: false, error: 'ไม่ระบุพนักงาน' };
    const [{ data: emp }, { data: acts }, { data: wrs }] = await Promise.all([
      sb().from('employees').select('emp_id,name,nickname,branch_id,photo_url').eq('emp_id', String(empId)).maybeSingle(),
      sb().from('disc_actions').select('*').eq('emp_id', String(empId)).order('performed_at', { ascending: false }),
      sb().from('warnings').select('*').eq('emp_id', String(empId)).order('issue_date', { ascending: false }),
    ]);
    const ACT_LABEL = { verbal: 'ตักเตือนด้วยวาจา', written: 'ตักเตือนลายลักษณ์อักษร', warning: 'ออกใบเตือน', coaching: 'คุยปรับพฤติกรรม', note: 'บันทึกเพิ่มเติม' };
    // ★ ใบเตือนที่ถูกลบ/ยกเลิก → แถวการดำเนินการที่ผูกกับใบนั้นต้องไม่โผล่ในไทม์ไลน์
    const liveWarn = new Set((wrs || []).filter(w => w.status !== 'cancelled').map(w => String(w.warning_id)));
    const actsLive = (acts || [])
      .filter(a => a.status !== 'cancelled')
      .filter(a => !a.warning_id || liveWarn.has(String(a.warning_id)));
    const linked = new Set(actsLive.map(a => a.warning_id).filter(Boolean));
    const items = actsLive.map(a => ({
      kind: 'action', id: a.id, type: a.action_type, label: ACT_LABEL[a.action_type] || a.action_type,
      at: a.performed_at, by: a.performed_by, role: a.performed_role,
      reason: a.reason, detail: a.detail, score: a.score, band: a.band_label,
      late_count: a.late_count, late_total: a.late_total, absent_count: a.absent_count,
      warning_id: a.warning_id, need_ack: a.need_ack, ack_at: a.ack_at, ack_note: a.ack_note,
      status: a.status, photos: a.photos || [],
      doc_url: a.doc_url || null, doc_at: a.doc_at || null, doc_by: a.doc_by || null,
      // ★ 21 ก.ย. 69 — ลายเซ็นที่เซ็นบนจอ · ใช้ || null เผื่อดีพลอยที่ยังไม่ได้รัน SQL เพิ่มคอลัมน์
      ack_signature: a.ack_signature || null, ack_typed_name: a.ack_typed_name || null,
      ack_agree: (a.ack_agree === undefined ? null : a.ack_agree), ack_disagree_reason: a.ack_disagree_reason || null,
    }));
    // ใบเตือนเก่าที่ยังไม่มีแถวใน disc_actions (ออกก่อนมีระบบนี้)
    (wrs || []).forEach(w => {
      if (w.status === 'cancelled') return;              // ★ ใบที่ยกเลิกแล้ว ไม่แสดง
      if (linked.has(w.warning_id)) return;
      items.push({
        kind: 'warning', id: w.warning_id, type: 'warning', label: w.level_name || 'ใบเตือน',
        at: w.created_at || (w.issue_date + 'T00:00:00Z'), by: w.issued_by, role: 'hr',
        reason: w.reason, score: w.score, band: w.band_label,
        late_count: w.late_count, late_total: w.late_total, absent_count: w.absent_count,
        warning_id: w.warning_id, need_ack: true, ack_at: w.acknowledged_at, status: w.status || 'issued', photos: [],
      });
    });
    items.sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
    const counts = { verbal: 0, written: 0, warning: 0, coaching: 0, note: 0 };
    items.forEach(i => { if (counts[i.type] != null) counts[i.type]++; });
    return { ok: true, emp: emp || { emp_id: empId }, items, counts, pending_ack: items.filter(i => i.need_ack && !i.ack_at).length };
  }

  // รายการ "ค้างดำเนินการ" + "ค้างรับทราบ" (กรองสาขาได้ — ผจก. เห็นเฉพาะสาขาตัวเอง)
  async function hrDiscPending(which, branch) {
    const r = await hrDiscipline(which || 'current', null);
    if (!r.ok) return r;
    let list = r.employees;
    if (branch) list = list.filter(e => String(e.branch_id) === String(branch));
    return {
      ok: true, cycle: r.cycle,
      todo: list.filter(e => e.action_status === 'pending' || e.action_status === 'need_termination' || e.action_status === 'await_doc'),
      waiting_ack: list.filter(e => e.pending_ack > 0),
    };
  }

  // ---------- WARNINGS ----------
  async function hrWarningsList() {
    const { data, error } = await sb().from('warnings').select('*, employees(name)').order('issue_date', { ascending: false });
    if (error) throw error;
    const rows = (data || []).map(w => ({ ...w, emp_name: (w.employees && w.employees.name) || w.emp_id }));
    return { ok: true, rows };
  }

  // เลขที่ใบเตือนถัดไป — ยึดจาก "เลขสูงสุดที่เคยออก" ไม่ใช่ count(*)
  // (เดิมใช้ count(*)+1 → ถ้าเคยลบใบเตือนทิ้ง เลขจะซ้ำแล้ว insert ชน PK แบบเงียบ ๆ)
  async function _nextWarningId() {
    const year = new Date().getFullYear();
    const pre = 'W-' + year + '-';
    const { data } = await sb().from('warnings').select('warning_id').like('warning_id', pre + '%').order('warning_id', { ascending: false }).limit(1);
    let n = 0;
    if (data && data.length) { const m = String(data[0].warning_id).match(/(\d+)$/); if (m) n = parseInt(m[1], 10) || 0; }
    return pre + String(n + 1).padStart(4, '0');
  }

  // ============================================================
  // ★ 24 พ.ย. 69 — สถิติ "สะสมย้อนหลัง" สำหรับใบเตือน
  //   ปัญหาจริงที่เจอกับใบ W-2026-0013: ส่วนที่ 1 ของเอกสารดึงสถิติ "เฉพาะรอบปัจจุบัน"
  //   ออกใบวันที่ 24 พ.ย. ซึ่งรอบใหม่ (21 พ.ย.–20 ธ.ค.) เพิ่งเริ่มได้ 4 วัน → สาย 0 ครั้ง 0 นาที
  //   แต่เนื้อหาในส่วนที่ 2 เขียนว่า "มาสายรวม 60 นาที ขาดงาน 2 ครั้ง ออกก่อนเวลา 70 นาที"
  //   เอกสารจึงขัดกันเอง และอ่านแล้วเหมือนพนักงานไม่ได้ทำอะไรผิด — เป็นจุดอ่อนทางกฎหมาย
  //   สาเหตุ: ระบบตัดสินว่าควรออกใบเตือนจาก "ประวัติสะสม N เดือน" (disc_window_months)
  //           แต่เอกสารกลับโชว์แค่รอบเดียว ซึ่งเป็นคนละช่วงกัน
  //   ทางแก้: คืนสถิติของทั้งช่วงสะสม ให้เอกสารโชว์คู่กับรอบปัจจุบัน
  //   ใช้ hrEmpSummary ตัวเดิมคิดให้ ตัวเลขจะได้ตรงกับหน้าสรุปรายบุคคลเป๊ะ ๆ ไม่มีสูตรที่สอง
  //   ช่วงเวลายึดจาก "วันที่ออกเอกสาร" ย้อนหลัง N เดือน — เปิดเอกสารเดิมซ้ำเมื่อไรก็ได้ช่วงเดิม
  // ============================================================
  async function hrWarningStats(p, auth) {
    p = p || {};
    if (!p.emp_id) return { ok: false, error: 'ไม่ระบุพนักงาน' };
    const months = await getSettingNum('disc_window_months', 6);
    const m = (months > 0 ? months : 6);
    const end = String(p.to || bkkToday()).slice(0, 10);
    let start = p.from ? String(p.from).slice(0, 10) : '';
    if (!start) {
      const d0 = new Date(end + 'T00:00:00');
      d0.setMonth(d0.getMonth() - m);
      start = d0.toISOString().slice(0, 10);
    }
    let r;
    try { r = await hrEmpSummary({ emp_id: p.emp_id, start, end }, auth); }
    catch (e) { return { ok: false, error: String(e.message || e) }; }
    if (!r || !r.ok) return { ok: false, error: (r && r.error) || 'ดึงสถิติย้อนหลังไม่สำเร็จ' };
    const a = r.attendance || {};
    // นับขั้นวินัยที่เคยทำในช่วงเดียวกัน ไว้ประกอบเอกสารด้วย
    const hist = (r.disc_history || []).filter(h => String(h.at || '').slice(0, 10) >= start);
    // ออกก่อนเวลา: รวมเป็น "นาที" ตรง ๆ จากรายวัน ไม่แปลงกลับจากชั่วโมงที่ปัดแล้ว
    //   (1.1667 ชม. ปัดเป็น 1.2 → คูณ 60 ได้ 72 นาที ทั้งที่ของจริง 70 — เอกสารทางวินัยพลาดแบบนี้ไม่ได้)
    const eoMin = ((r.details || {}).early_out || []).reduce((s, x) => s + (Number(x.min) || 0), 0);
    return {
      ok: true, months: m, start, end,
      late_count: a.late_count || 0, late_total: a.late_total || 0,
      absent: a.absent || 0, leave_days: a.leave_days || 0,
      early_out_count: a.early_out_count || 0, early_out_min: eoMin, early_out_hours: a.early_out_hours || 0,
      days_should: a.days_should || 0, days_worked: a.days_worked || 0,
      disc_count: hist.length,
      warn_count: hist.filter(h => h.type === 'warning').length,
    };
  }

  async function hrWarningIssue(d) {
    d = d || {};
    if (!d.emp_id) return { ok: false, error: 'ไม่ระบุพนักงาน' };
    if (!d.reason || !String(d.reason).trim()) return { ok: false, error: 'ต้องระบุสาเหตุ' };
    // ★ บังคับบันไดวินัย: ออกใบเตือนได้ต่อเมื่อ "ตักเตือนวาจา + ลายลักษณ์อักษร" ทำครบ+มีหลักฐานแล้ว
    // ★ 21 ก.ย. 69 — เลิกบังคับแนบรูป: หลักฐานรับทราบ = ลายเซ็นบนจอในขั้น ③ (เหมือนการตักเตือน) · รูปประกอบยังแนบได้
    // ★ เช็กขั้นก่อนหน้าจาก "ช่วงสะสม (window)" ไม่ใช่รายรอบ
    const _wmW = await getSettingNum('disc_window_months', 6);
    const _wsW = new Date(bkkToday() + 'T00:00:00'); _wsW.setMonth(_wsW.getMonth() - (_wmW > 0 ? _wmW : 6));
    const _winStartW = _wsW.toISOString().slice(0, 10);
    {
      const { data: prior } = await sb().from('disc_actions').select('action_type,status').eq('emp_id', String(d.emp_id)).neq('status', 'cancelled').gte('performed_at', _winStartW);
      const done = new Set((prior || []).map(a => a.action_type));
      const missing = [];
      if (!done.has('verbal')) missing.push('ตักเตือนด้วยวาจา');
      if (!done.has('written')) missing.push('ตักเตือนลายลักษณ์อักษร');
      if (missing.length) return { ok: false, error: 'ออกใบเตือนไม่ได้ — ยังขาดขั้นก่อนหน้า: ' + missing.join(' → ') + ' (ต้องทำ + มีหลักฐานให้ครบก่อน)' };
    }
    const warning_id = await _nextWarningId();
    const row = {
      warning_id, emp_id: d.emp_id, issue_date: bkkToday(),
      level: parseInt(d.level) || null, level_name: d.level_name,
      cycle_start: d.cycle_start, cycle_end: d.cycle_end,
      late_count: d.late_count, late_total: d.late_total, absent_count: d.absent_count,
      score: d.score != null ? Number(d.score) : null, band_label: d.band_label || null,
      follow_up_date: d.follow_up_date || null,
      status: 'issued', notified_at: new Date().toISOString(), source: d.source || 'manual',
      reason: d.reason, issued_by: d.issued_by || 'สำนักงาน (HR)',
    };
    const { error } = await sb().from('warnings').insert(row);
    if (error) throw error;

    // ผูกเข้าไทม์ไลน์เคสวินัย + แจ้งพนักงานให้กดรับทราบ
    try {
      await hrDiscActionAdd({
        emp_id: d.emp_id, action_type: 'warning',
        level: parseInt(d.level) || null, level_name: d.level_name,
        score: d.score, band_label: d.band_label,
        cycle_start: d.cycle_start, cycle_end: d.cycle_end,
        late_count: d.late_count, late_total: d.late_total, absent_count: d.absent_count,
        reason: d.reason || (d.level_name || 'ออกใบเตือน'),
        detail: 'เลขที่ใบเตือน ' + warning_id,
        warning_id, performed_by: d.issued_by || 'สำนักงาน (HR)', performed_role: 'hr',
        photos: d.photos,   // แนบหลักฐานเดียวกับใบเตือนเข้าไทม์ไลน์วินัย
      });
    } catch (_e) { /* ไม่ให้ไทม์ไลน์พังการออกใบเตือน */ }

    await logAct('ออกใบเตือน ' + warning_id, d.emp_id, (d.level_name || '') + ' · สาย ' + (d.late_count || 0) + ' ครั้ง · ขาด ' + (d.absent_count || 0) + ' วัน');

    // ★ ครบ 3 ใบเตือนสะสมใน window → เปิดเคสพิจารณาเลิกจ้างอัตโนมัติ (ให้ HR ตัดสิน · ไม่เลิกจ้างเอง)
    let term_opened = null;
    try {
      const { data: wact } = await sb().from('disc_actions').select('id').eq('emp_id', d.emp_id).eq('action_type', 'warning').neq('status', 'cancelled').gte('performed_at', _winStartW);
      const warnCnt = (wact || []).length;   // รวมใบล่าสุดที่เพิ่งออก
      if (warnCnt >= 3) {
        const { data: openTc } = await sb().from('termination_cases').select('id,case_no').eq('emp_id', d.emp_id).not('status', 'in', '(cancelled,closed)').maybeSingle();
        if (!openTc) {
          const yrBE = new Date().getFullYear() + 543, pre = 'TC-' + yrBE + '-';
          const { data: lastTc } = await sb().from('termination_cases').select('case_no').like('case_no', pre + '%').order('case_no', { ascending: false }).limit(1);
          let n = 0; if (lastTc && lastTc.length) { const m = String(lastTc[0].case_no).match(/(\d+)$/); if (m) n = parseInt(m[1], 10) || 0; }
          const case_no = pre + String(n + 1).padStart(4, '0');
          const { data: emp2 } = await sb().from('employees').select('name,nickname,photo_url,branch_id').eq('emp_id', d.emp_id).maybeSingle();
          const { data: ins2 } = await sb().from('termination_cases').insert({
            case_no, emp_id: d.emp_id, emp_name: emp2 ? emp2.name : null, nickname: emp2 ? emp2.nickname : null, photo_url: emp2 ? emp2.photo_url : null, branch_id: emp2 ? emp2.branch_id : null,
            status: 'proposed',
            reasons: [{ key: 'warn_count', name: 'ใบเตือนสะสมครบเกณฑ์', severity: 'high', detail: 'ครบใบเตือนสะสม ' + warnCnt + ' ใบ ภายใน ' + _wmW + ' เดือน' }],
            evidence: { warning_count: warnCnt, window_months: _wmW, latest_warning: warning_id },
            detail: 'เปิดอัตโนมัติ: ครบใบเตือนสะสม ' + warnCnt + ' ใบ (ภายใน ' + _wmW + ' เดือน) — เข้าเกณฑ์พิจารณาเลิกจ้างตามระเบียบ',
            opened_by: d.issued_by || 'ระบบ (อัตโนมัติ)', opened_role: 'hr',
          }).select('id,case_no').maybeSingle();
          term_opened = ins2 ? ins2.case_no : case_no;
          await logAct('เปิดเคสพิจารณาเลิกจ้าง (อัตโนมัติ) ' + term_opened, d.emp_id, 'ครบใบเตือนสะสม ' + warnCnt + ' ใบ');
        }
      }
    } catch (_e) { /* ยังไม่ได้ติดตั้ง termination_cases ก็ข้าม (จะได้ไม่พังการออกใบเตือน) */ }

    return { ok: true, warning_id, term_opened };
  }

  async function hrWarningUpdate(d) {
    if (!d.warning_id) return { ok: false, error: 'ไม่ระบุเลขที่ใบเตือน' };
    const upd = {};
    if (d.reason !== undefined) upd.reason = d.reason;
    if (d.level !== undefined && d.level !== '') { upd.level = parseInt(d.level) || null; upd.level_name = d.level_name || null; }
    const { error } = await sb().from('warnings').update(upd).eq('warning_id', d.warning_id);
    if (error) throw error;
    await logAct('แก้ไขใบเตือน ' + d.warning_id, d.emp_id || null, 'แก้ไขรายละเอียดใบเตือน');
    return { ok: true };
  }
  async function hrWarningDelete(wid) {
    const { data: w } = await sb().from('warnings').select('emp_id').eq('warning_id', wid).maybeSingle();
    // ★ ลบแถวการดำเนินการที่ผูกกับใบนี้ด้วย ไม่งั้นไทม์ไลน์วินัยจะอ้างใบเตือนที่ไม่มีอยู่แล้ว
    try { await sb().from('disc_actions').delete().eq('warning_id', wid); } catch (_e) { /* ข้าม */ }
    const { error } = await sb().from('warnings').delete().eq('warning_id', wid);
    if (error) throw error;
    await logAct('ลบใบเตือน ' + wid, w ? w.emp_id : null, 'ลบใบเตือนออกจากระบบถาวร');
    return { ok: true };
  }
  // ★ ยกเลิกใบเตือน (แนะนำให้ใช้แทนการลบ) — ใบยังอยู่ในระบบเป็นหลักฐาน แต่ไม่มีผลบังคับ
  async function hrWarningVoid(d) {
    d = d || {};
    const wid = String(d.warning_id || '').trim();
    if (!wid) return { ok: false, error: 'ไม่ระบุเลขที่ใบเตือน' };
    if (!d.reason || !String(d.reason).trim()) return { ok: false, error: 'ต้องระบุเหตุผลที่ยกเลิก' };
    const reason = String(d.reason).trim().slice(0, 500);
    const { data: w } = await sb().from('warnings').select('warning_id,emp_id,status').eq('warning_id', wid).maybeSingle();
    if (!w) return { ok: false, error: 'ไม่พบใบเตือนนี้' };
    if (w.status === 'cancelled') return { ok: false, error: 'ใบเตือนนี้ถูกยกเลิกไปแล้ว' };
    const { error } = await sb().from('warnings').update({
      status: 'cancelled', cancel_reason: reason,
      cancelled_at: new Date().toISOString(), cancelled_by: d.by || 'สำนักงาน (HR)',
    }).eq('warning_id', wid);
    if (error) throw error;
    try { await sb().from('disc_actions').update({ status: 'cancelled' }).eq('warning_id', wid); } catch (_e) { /* ข้าม */ }
    try {
      await sb().from('emp_notifications').insert({
        emp_id: w.emp_id, kind: 'info',
        title: 'ยกเลิกใบเตือน ' + wid,
        body: 'บริษัทได้ยกเลิกใบเตือนฉบับนี้แล้ว · เหตุผล: ' + reason,
        ref: 'warning:' + wid, created_by: d.by || 'สำนักงาน (HR)',
      });
    } catch (_e) { /* ข้าม */ }
    await logAct('ยกเลิกใบเตือน ' + wid, w.emp_id, reason.slice(0, 120));
    return { ok: true };
  }

  async function hrWarningGet(wid) {
    const { data, error } = await sb().from('warnings')
      .select('*, employees(name,nickname,default_shift,branch_id,start_date,photo_url)')
      .eq('warning_id', wid).maybeSingle();
    if (error) throw error;
    if (!data) return { ok: false, error: 'ไม่พบใบเตือน' };
    const e = data.employees || {};
    const warning = {
      ...data, emp_name: e.name || data.emp_id, nickname: e.nickname || '',
      default_shift: e.default_shift || '', branch_id: e.branch_id || '', start_date: e.start_date || '',
      photo_url: e.photo_url || '',
    };
    return { ok: true, warning };
  }

  // ---------- LEAVES ----------
  async function hrLeavesList() {
    const { data, error } = await sb().from('leaves').select('*, employees(name)').order('start_date', { ascending: false });
    if (error) throw error;
    const rows = (data || []).map(l => ({
      ...l, emp_name: (l.employees && l.employees.name) || l.emp_id,
      days: daysBetween(l.start_date, l.end_date || l.start_date),
    }));
    return { ok: true, rows };
  }
  async function hrLeavesSave(d) {
    const row = { emp_id: d.emp_id, start_date: d.start_date, end_date: d.end_date || d.start_date, type: d.type || null, reason: d.reason || null, status: d.status || 'approved' };
    const { error } = await sb().from('leaves').insert(row);
    if (error) throw error;
    await logAct('HR บันทึกใบลา', d.emp_id, (d.type || 'ลา') + ' ' + row.start_date + (row.end_date !== row.start_date ? (' ถึง ' + row.end_date) : '') + ' · สถานะ ' + row.status);
    return { ok: true };
  }
  async function hrLeavesDelete(leaveId) {
    const { error } = await sb().from('leaves').delete().eq('leave_id', leaveId);
    if (error) throw error;
    return { ok: true };
  }

  // ---------- HOLIDAYS ----------
  async function hrHolidaysList() {
    const { data, error } = await sb().from('holidays').select('*').order('date');
    if (error) throw error;
    return { ok: true, rows: data || [] };
  }
  async function hrHolidaysSave(d) {
    const { error } = await sb().from('holidays').upsert({ date: d.date, name: d.name, type: d.type || null, active: d.active !== false }, { onConflict: 'date' });
    if (error) throw error;
    return { ok: true };
  }
  async function hrHolidaysDelete(date) {
    const { error } = await sb().from('holidays').delete().eq('date', date);
    if (error) throw error;
    return { ok: true };
  }

  // ---------- BRANCHES (จัดการสาขา) ----------
  async function hrBranchList() {
    const { data, error } = await sb().from('branches').select('*').order('branch_id');
    if (error) throw error;
    // นับพนักงานประจำแต่ละสาขา
    const { data: emps } = await sb().from('employees').select('branch_id').eq('active', true);
    const cnt = {};
    (emps || []).forEach(e => { if (e.branch_id) cnt[e.branch_id] = (cnt[e.branch_id] || 0) + 1; });
    const rows = (data || []).map(b => ({ ...b, emp_count: cnt[b.branch_id] || 0 }));
    return { ok: true, rows };
  }
  async function hrBranchSave(d) {
    if (!d.branch_id || !d.name) return { ok: false, error: 'ต้องมีรหัสสาขาและชื่อ' };
    const lat = parseFloat(d.lat), lng = parseFloat(d.lng), radius = parseInt(d.radius_m);
    if (!isFinite(lat) || !isFinite(lng)) return { ok: false, error: 'พิกัด lat/lng ไม่ถูกต้อง' };
    const row = {
      branch_id: String(d.branch_id).trim(), name: d.name.trim(),
      lat, lng, radius_m: isFinite(radius) && radius > 0 ? radius : 80,
    };
    if (d.line_group_id !== undefined) row.line_group_id = (d.line_group_id || '').trim() || null;   // กลุ่ม LINE ต่อสาขา (รับสินค้า)
    const { data: existing } = await sb().from('branches').select('branch_id').eq('branch_id', row.branch_id).maybeSingle();
    const action = existing ? 'updated' : 'created';
    const { error } = await sb().from('branches').upsert(row, { onConflict: 'branch_id' });
    if (error) throw error;
    return { ok: true, action };
  }
  async function hrBranchDelete(branchId) {
    // กันลบสาขาที่ยังมีพนักงานประจำอยู่
    const { count: empCount } = await sb().from('employees').select('emp_id', { count: 'exact', head: true }).eq('branch_id', branchId);
    if (empCount && empCount > 0) return { ok: false, error: 'ลบไม่ได้: ยังมีพนักงานประจำ ' + empCount + ' คนที่สาขานี้ (ย้ายสาขาพนักงานก่อน)' };
    const { count: attCount } = await sb().from('attendance').select('id', { count: 'exact', head: true }).eq('branch_id', branchId);
    if (attCount && attCount > 0) return { ok: false, error: 'ลบไม่ได้: มีประวัติการลงเวลา ' + attCount + ' รายการที่สาขานี้' };
    // ลบเวรในตารางเวรที่อ้างถึงสาขานี้ก่อน (เป็นเพียงแผน ไม่ใช่หลักฐาน) กัน foreign key
    await sb().from('schedules').delete().eq('branch_id', branchId);
    const { error } = await sb().from('branches').delete().eq('branch_id', branchId);
    if (error) throw error;
    return { ok: true };
  }

  // ---------- SCHEDULES (ตารางเวรรายสัปดาห์) ----------
  // ===== สรุปลงเวลา (แก้ไขได้) =====
  //   โหมดรายวัน: branch + date → ทุกคนที่จัดเวร/ลงเวลาในวันนั้น · โหมดช่วงวัน: emp_id + start + end
  async function hrAttList(p) {
    p = p || {};
    const shR = await sb().from('shifts').select('shift_id,name');
    const shName = {}; (shR.data || []).forEach(s => shName[s.shift_id] = s.name || s.shift_id);
    const hm = (ts) => { if (!ts) return ''; const d = new Date(ts); const b = new Date(d.getTime() + 7 * 3600 * 1000); return String(b.getUTCHours()).padStart(2, '0') + ':' + String(b.getUTCMinutes()).padStart(2, '0'); };
    const mkRow = (a, meta) => ({
      emp_id: a ? a.emp_id : meta.emp_id, emp_name: meta.name, work_date: a ? a.work_date : meta.work_date,
      shift_id: (a && a.shift_id) || meta.shift_id || '', shift_name: shName[(a && a.shift_id) || meta.shift_id] || '',
      check_in: a ? hm(a.check_in) : '', check_out: a ? hm(a.check_out) : '',
      late_min: a ? (a.late_min || 0) : 0, ot_hours: a ? Number(a.ot_hours || 0) : 0,
      day_value: a && a.day_value != null ? Number(a.day_value) : null,
      // ★ 22 ต.ค. 69 — กะที่สองของวันเดียวกัน (ควบกะแบบเว้นช่วง) ให้ HR แก้ไขได้ด้วย
      shift_id2: (a && a.shift_id2) || '', shift_name2: (a && shName[a.shift_id2]) || '',
      check_in2: a ? hm(a.check_in2) : '', check_out2: a ? hm(a.check_out2) : '',
      late_min2: a ? (a.late_min2 || 0) : 0, ot_hours2: a ? Number(a.ot_hours2 || 0) : 0,
      status: a && a.check_in ? 'present' : 'none',   // มา / ยังไม่ลง
      has_att: !!a,
    });
    if (p.emp_id) {
      const start = p.start, end = p.end || p.start;
      const { data: att } = await sb().from('attendance').select('*').eq('emp_id', p.emp_id).gte('work_date', start).lte('work_date', end).order('work_date');
      const emp = (await sb().from('employees').select('name,nickname').eq('emp_id', p.emp_id).maybeSingle()).data;
      const nm = emp ? (emp.nickname || emp.name) : p.emp_id;
      const rows = (att || []).map(a => mkRow(a, { name: nm }));
      return { ok: true, mode: 'range', rows };
    }
    // โหมดรายวัน
    const date = p.date || bkkToday(); const branch = p.branch || '';
    const [empsR, schR, attR] = await Promise.all([
      sb().from('employees').select('emp_id,name,nickname,branch_id,default_shift').eq('active', true),
      sb().from('schedules').select('emp_id,shift_id,branch_id').eq('work_date', date),
      sb().from('attendance').select('*').eq('work_date', date),
    ]);
    const empBy = {}; (empsR.data || []).forEach(e => empBy[e.emp_id] = e);
    const attBy = {}; (attR.data || []).forEach(a => attBy[a.emp_id] = a);
    const seen = new Set(); const rows = [];
    // จากตารางเวรของวันนั้น (กรองสาขา)
    (schR.data || []).forEach(s => {
      if (branch && String(s.branch_id) !== String(branch)) return;
      const e = empBy[s.emp_id]; if (!e) return; if (seen.has(s.emp_id)) return; seen.add(s.emp_id);
      rows.push(mkRow(attBy[s.emp_id] || null, { emp_id: s.emp_id, name: e.nickname || e.name, work_date: date, shift_id: s.shift_id }));
    });
    // คนที่ลงเวลาแต่ไม่มีในตารางเวร (มาแทน/ลืมจัด)
    (attR.data || []).forEach(a => {
      if (seen.has(a.emp_id)) return; const e = empBy[a.emp_id]; if (!e) return;
      if (branch && String(a.branch_id || e.branch_id) !== String(branch)) return;
      seen.add(a.emp_id); rows.push(mkRow(a, { emp_id: a.emp_id, name: e.nickname || e.name, work_date: date }));
    });
    rows.sort((x, y) => String(x.shift_id).localeCompare(String(y.shift_id)) || String(x.emp_name).localeCompare(String(y.emp_name)));
    return { ok: true, mode: 'daily', date, rows };
  }
  async function hrAttSave(d) {
    d = d || {};
    if (!d.emp_id || !d.work_date) return { ok: false, error: 'ไม่ระบุพนักงาน/วันที่' };
    const toTs = (hhmm, addDay) => {
      if (!(hhmm && /^\d{1,2}:\d{2}$/.test(hhmm))) return null;
      let day = d.work_date;
      if (addDay) { const t = new Date(day + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + 1); day = t.toISOString().slice(0, 10); }
      return day + 'T' + hhmm.padStart(5, '0') + ':00+07:00';
    };
    // เวลาออกน้อยกว่าเวลาเข้า = ออกข้ามวัน (กะดึก) ให้นับเป็นวันถัดไป ไม่งั้นชั่วโมงจะติดลบ
    const mins = (hhmm) => { const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm || ''); return m ? (Number(m[1]) * 60 + Number(m[2])) : null; };
    const crossDay = (inT, outT) => { const a = mins(inT), b = mins(outT); return (a != null && b != null && b <= a); };
    const upd = {};
    if ('check_in' in d)  upd.check_in  = toTs(d.check_in);
    if ('check_out' in d) upd.check_out = toTs(d.check_out, crossDay(d.check_in, d.check_out));
    if ('late_min' in d)  upd.late_min  = Math.max(0, parseInt(d.late_min, 10) || 0);
    if ('ot_hours' in d)  upd.ot_hours  = Math.max(0, Math.round((Number(d.ot_hours) || 0) * 100) / 100);
    if ('day_value' in d) upd.day_value = (d.day_value == null || d.day_value === '') ? null : Number(d.day_value);
    // ★ 22 ต.ค. 69 — กะที่สองของวันเดียวกัน (ควบกะแบบเว้นช่วง)
    //   เข้า2 ว่าง = ลบกะที่สองทิ้งทั้งชุด เพื่อให้ HR ยกเลิกได้
    if ('check_in2' in d || 'shift_id2' in d) {
      const has2 = !!(d.check_in2 && /^\d{1,2}:\d{2}$/.test(d.check_in2));
      if (!has2) {
        Object.assign(upd, { check_in2: null, check_out2: null, shift_id2: null, late_min2: 0, ot_hours2: 0, status2: null });
      } else {
        upd.shift_id2 = d.shift_id2 || null;
        // กะที่สองเริ่มหลังกะแรก ถ้าเวลาเข้า2 น้อยกว่าเข้า1 แปลว่าเข้าหลังเที่ยงคืน = วันถัดไป
        const in2Cross = crossDay(d.check_in, d.check_in2);
        upd.check_in2  = toTs(d.check_in2, in2Cross);
        upd.check_out2 = d.check_out2
          ? toTs(d.check_out2, in2Cross || crossDay(d.check_in2, d.check_out2))
          : null;
        upd.late_min2  = Math.max(0, parseInt(d.late_min2, 10) || 0);
        upd.ot_hours2  = Math.max(0, Math.round((Number(d.ot_hours2) || 0) * 100) / 100);
        upd.status2    = upd.check_out2 ? 'CLOSED' : 'OPEN';
      }
    }
    if (d.status === 'absent') {
      Object.assign(upd, { check_in: null, check_out: null, late_min: 0, ot_hours: 0,
        check_in2: null, check_out2: null, shift_id2: null, late_min2: 0, ot_hours2: 0, status2: null });
    }
    if (upd.late_min == null) upd.late_min = 0;   // NOT NULL
    if (upd.check_in) upd.status = 'CLOSED';
    // ฐานข้อมูลยังไม่มีคอลัมน์กะที่สอง → ตัดออกก่อน ไม่ให้ทั้งคำสั่งพัง
    if (!(await hasLeg2())) {
      ['check_in2', 'check_out2', 'shift_id2', 'late_min2', 'ot_hours2', 'status2'].forEach(k => { delete upd[k]; });
    }
    const { data: exist } = await sb().from('attendance').select('emp_id,branch_id,shift_id').eq('emp_id', d.emp_id).eq('work_date', d.work_date).maybeSingle();
    if (exist) {
      const { error } = await sb().from('attendance').update(upd).eq('emp_id', d.emp_id).eq('work_date', d.work_date);
      if (error) return { ok: false, error: error.message };
    } else {
      if (d.status === 'absent') { await logAct('บันทึกลงเวลา (ขาด)', d.emp_id, d.work_date); return { ok: true }; }   // ไม่ต้องสร้างแถวถ้าตั้งขาดและยังไม่มีแถว
      // ★ 10 ก.ย. 2569 — ตารางเวรวันเดียวกันอาจมีหลายแถว · .maybeSingle() จะคืน null ทั้งก้อน
      const _scRows = (await sb().from('schedules').select('shift_id,branch_id').eq('emp_id', d.emp_id).eq('work_date', d.work_date)).data || [];
      const sc = _scRows.length ? (_scRows.filter(r => r.shift_id === d.shift_id)[0] || _scRows[0]) : null;
      const emp = (await sb().from('employees').select('branch_id,default_shift').eq('emp_id', d.emp_id).maybeSingle()).data;
      const row = Object.assign({ emp_id: d.emp_id, work_date: d.work_date,
        shift_id: d.shift_id || (sc && sc.shift_id) || (emp && emp.default_shift) || null,
        branch_id: (sc && sc.branch_id) || (emp && emp.branch_id) || null,
        late_min: 0, ot_hours: 0 }, upd);
      const { error } = await sb().from('attendance').insert(row);
      if (error) return { ok: false, error: error.message };
    }
    await logAct('แก้ไขลงเวลา', d.emp_id, d.work_date + (d.check_in ? (' เข้า ' + d.check_in) : '') + (d.check_out ? (' ออก ' + d.check_out) : ''));
    return { ok: true };
  }
  // ---------- สิทธิ์จัดตารางเวร (★ 16 ก.ย. 69) ----------
  //   HR   : จัดได้ทุกสาขา ทุกสัปดาห์ รวมจัดไปแทนสาขาอื่น
  //   ผจก. : เฉพาะพนักงานประจำสาขาตัวเอง · ห้ามจัดข้ามสาขา · ตั้งแต่สัปดาห์ปัจจุบันเป็นต้นไป
  async function _scActor(auth) {
    auth = auth || {};
    if (!auth.mgr_emp) return { role: 'hr', branch_id: null, emp_id: null, name: 'สำนักงาน (HR)' };
    const { data } = await sb().rpc('mgr_login', { p_emp_id: String(auth.mgr_emp), p_pin: String(auth.mgr_pin || '') });
    const row = Array.isArray(data) ? data[0] : data;
    if (!row || !row.branch_id) return { role: 'invalid', branch_id: null, emp_id: null, name: '' };
    return { role: 'mgr', branch_id: String(row.branch_id), emp_id: String(auth.mgr_emp),
             name: 'ผจก. ' + (row.nickname || row.name || auth.mgr_emp) };
  }
  // วันจันทร์ของสัปดาห์ปัจจุบัน (เวลาไทย)
  function _scThisMonday() {
    const now = new Date(Date.now() + 7 * 3600 * 1000);
    const t = now.toISOString().slice(0, 10);
    const dow = new Date(t + 'T00:00:00').getDay();        // 0=อาทิตย์
    return addDays(t, dow === 0 ? -6 : (1 - dow));
  }
  // พนักงานคนนี้อยู่สาขาของ ผจก. หรือเปล่า
  async function _scAssertOwnEmp(actor, empId) {
    const { data } = await sb().from('employees').select('branch_id,name,nickname').eq('emp_id', empId).maybeSingle();
    if (!data) return 'ไม่พบพนักงานนี้';
    if (String(data.branch_id || '') !== actor.branch_id) return 'พนักงานคนนี้ไม่ได้ประจำสาขาคุณ — จัดตารางให้ไม่ได้';
    return null;
  }
  // เวรที่สำนักงานจัดให้ "ไปช่วยสาขาอื่น" — ผจก. แตะไม่ได้ กันลบแผนของสำนักงานทิ้ง
  async function _scHasCover(empId, workDate, shiftId) {
    let q = sb().from('schedules').select('shift_id,is_cover,branch_id').eq('emp_id', empId).eq('work_date', workDate);
    if (shiftId) q = q.eq('shift_id', shiftId);
    const { data } = await q;
    return (data || []).some(r => r.is_cover);
  }
  // ★ 17 ก.ย. 69 — ยิงการ์ด "ตารางเวรถูกแก้ไข" เข้ากลุ่ม ผจก. ทันทีที่ ผจก. แก้
  //   ยิงแบบไม่รอผล — แจ้งเตือนล้มเหลวต้องไม่ทำให้การบันทึกกะล้มตามไปด้วย
  //   ยิงเฉพาะตอน actor เป็น ผจก. เท่านั้น สำนักงานแก้เองไม่ต้องแจ้ง (เป็นคนดูอยู่แล้ว)
  // ★ 21 ก.ย. 69 — เปลี่ยนจาก "ยิง LINE ทันทีทุกครั้งที่กดบันทึก 1 ช่อง" เป็น "เขียนลงคิว"
  //   ของเดิม: บันทึก 1 ช่อง = 1 ข้อความ LINE · ไม่รวบ ไม่กันซ้ำ
  //   สถิติจริง 60 วัน — การแก้ตารางเวรเฉลี่ยต่อวัน: อาทิตย์ 145 · เสาร์ 74 · พฤหัส 35 · ที่เหลือ 4-18
  //   20/09/69 (อาทิตย์) วันเดียว 303 ครั้ง → ~158 ข้อความ LINE เปลืองโควตามาก
  //   ใหม่: เขียนลง sched_change_queue → cron ทุก 15 นาทีรวบส่งใบเดียวต่อสาขา
  //         (เร็วกว่าเดิมด้วย เพราะไม่ต้องรอ network ตอนกดบันทึก)
  //   ต้องรัน supabase/sched-digest-2569-09-21.sql ก่อน ไม่งั้นเขียนคิวไม่ได้ (แต่ไม่กระทบการบันทึกเวร)
  function _schedNotify(actor, branchId, items, reason) {
    try {
      if (!actor || actor.role !== 'mgr') return;
      const list = (items || []).filter(x => x && x.emp_id && x.work_date);
      if (!list.length) return;
      const bid = branchId || actor.branch_id || '';
      const who = actor.name || 'ผจก.';
      const rsn = String(reason || '').trim() || null;
      const rows = list.map(x => ({
        branch_id: bid, actor: who, emp_id: String(x.emp_id), work_date: x.work_date,
        from_shift: (x.from == null || x.from === '') ? null : String(x.from),
        to_shift: (x.to == null || x.to === '') ? null : String(x.to),
        removed: (x.to == null),           // to = null คือถูกปลดออกจากเวร (ต่างจาก '' ที่แปลว่าวันหยุด)
        reason: rsn,
      }));
      // fire-and-forget — ห้ามให้การเขียนคิวพังการบันทึกตารางเวร
      sb().from('sched_change_queue').insert(rows).then(null, () => {}).catch(() => {});
    } catch (e) { /* ไม่ให้กระทบงานหลัก */ }
  }
  // กะเดิมของคน+วันนั้น (ไว้ทำช่อง "จาก →") · ควบกะคืนเป็น "M+A"
  async function _schedCurrent(empId, workDate) {
    try {
      const { data } = await sb().from('schedules').select('shift_id').eq('emp_id', empId).eq('work_date', workDate);
      const ids = (data || []).map(r => r.shift_id).filter(Boolean);
      return ids.length ? ids.join('+') : '';
    } catch (e) { return ''; }
  }
  // ตรวจชุดเดียว: สิทธิ์ + สาขา + ช่วงเวลา
  async function _scGate(auth, { empId, workDate, branchId } = {}) {
    const actor = await _scActor(auth);
    if (actor.role === 'invalid') return { err: 'PIN ไม่ถูกต้อง' };
    if (actor.role === 'hr') return { actor };
    if (workDate && String(workDate) < _scThisMonday())
      return { err: 'แก้ตารางย้อนหลังไม่ได้ — แก้ได้ตั้งแต่สัปดาห์ปัจจุบันเป็นต้นไป (ถ้าต้องแก้จริง แจ้งสำนักงาน)' };
    if (branchId && String(branchId) !== actor.branch_id)
      return { err: 'จัดกะข้ามสาขาไม่ได้ — การไปทำแทนสาขาอื่นต้องแจ้งสำนักงาน' };
    if (empId) { const e = await _scAssertOwnEmp(actor, empId); if (e) return { err: e }; }
    return { actor };
  }

  async function hrSchedWeek(start, end, auth) {
    const actor = await _scActor(auth);
    if (actor.role === 'invalid') return { ok: false, error: 'PIN ไม่ถูกต้อง' };
    const [empsR, schR, brR, shR, hlpR] = await Promise.all([
      sb().from('employees').select('emp_id,name,nickname,default_shift,branch_id,phone,end_date,start_date').eq('active', true).or('end_date.is.null,end_date.gte.' + start).or('start_date.is.null,start_date.lte.' + end).order('emp_id'),
      fetchPaged(() => sb().from('schedules').select('*').gte('work_date', start).lte('work_date', end).order('id')).then(d => ({ data: d })),
      sb().from('branches').select('branch_id,name').order('branch_id'),
      sb().from('shifts').select('shift_id,name').order('start_time'),
      // ★ 24 ก.ย. 69 — คนที่หัวหน้าผลัดกดเพิ่มเข้ามาช่วยงาน (คนละตารางกับเวร ไม่นับเป็นวันทำงาน)
      sb().from('shift_helpers').select('id,emp_id,work_date,shift_id,branch_id,added_by').gte('work_date', start).lte('work_date', end),
    ]);
    if (empsR.error) throw empsR.error;
    if (schR.error) throw schR.error;
    // index ตารางเวร: key = emp_id|work_date → array ของกะ (รองรับควบกะหลายกะ/วัน)
    const cells = {};
    (schR.data || []).forEach(s => { const k = s.emp_id + '|' + s.work_date; (cells[k] = cells[k] || []).push(s); });
    const helpers = {};
    (((hlpR && hlpR.error) ? [] : ((hlpR && hlpR.data) || []))).forEach(h => {
      const k = h.emp_id + '|' + h.work_date; (helpers[k] = helpers[k] || []).push(h);
    });
    // ★ ผจก. เห็นเฉพาะพนักงานประจำสาขาตัวเอง (กรองที่ server ไม่ใช่แค่ที่หน้าเว็บ)
    let emps = empsR.data || [];
    if (actor.role === 'mgr') emps = emps.filter(e => String(e.branch_id || '') === actor.branch_id);
    return {
      ok: true,
      actor_role: actor.role,
      actor_branch: actor.branch_id,
      week_min: _scThisMonday(),
      employees: emps,
      schedules: cells,
      helpers,
      branches: brR.data || [],
      shifts: shR.data || [],
    };
  }
  // ★ 24 ก.ย. 69 — เอา "คนมาช่วยงาน" ออก (ไม่ใช่การลบเวร — แถวนี้ไม่เคยนับเป็นวันทำงานอยู่แล้ว)
  async function hrSchedHelperDel(id, auth) {
    const actor = await _scActor(auth);
    if (actor.role === 'invalid') return { ok: false, error: 'PIN ไม่ถูกต้อง' };
    if (!id) return { ok: false, error: 'ไม่ระบุรายการ' };
    const { data: row } = await sb().from('shift_helpers').select('emp_id,work_date,shift_id').eq('id', id).maybeSingle();
    const { error } = await sb().from('shift_helpers').delete().eq('id', id);
    if (error) throw error;
    if (row) await logAct('เอาคนมาช่วยออก', row.emp_id, row.work_date + ' · กะ ' + (row.shift_id || '-'), actor.name || 'HR');
    return { ok: true };
  }

  // ============================================================
  // ★ 24 ก.ย. 69 — บันทึกการเปลี่ยนแปลงตารางเวร (ให้ HR ตรวจย้อนหลังได้ว่าใครทำอะไรตอนไหน)
  //   ดึงจาก activity_log เฉพาะการกระทำที่เกี่ยวกับตารางเวร แล้วกรองด้วย "วันทำงาน" ที่อยู่ใน detail
  //   → เปิดสัปดาห์ไหน เห็นเฉพาะการเปลี่ยนแปลงของสัปดาห์นั้น ไม่ว่าจะกดเมื่อไรก็ตาม
  // ============================================================
  const SCHED_LOG_ACTIONS = [
    'บันทึกกะ', 'เปลี่ยนกะ', 'ลบกะ', 'จัดกะทั้งสัปดาห์', 'คัดลอกตารางเวร (วางทับ)',
    'เพิ่มคนเข้ากะ (เฉพาะกิจ)', 'เพิ่มคนข้ามสาขาเข้ากะ', 'เอาคนมาช่วยออก',
    'ปรับกะแถวลงเวลาให้ตรงตารางเวร',
  ];
  async function hrSchedLog(start, end, auth) {
    const actor = await _scActor(auth);
    if (actor.role === 'invalid') return { ok: false, error: 'PIN ไม่ถูกต้อง' };
    if (!start) return { ok: false, error: 'ไม่ระบุช่วงวันที่' };
    const days = [];
    for (let d = new Date(start + 'T00:00:00Z'); days.length < 60; d.setUTCDate(d.getUTCDate() + 1)) {
      const x = d.toISOString().slice(0, 10);
      days.push(x);
      if (x >= (end || start)) break;
    }
    const [lgR, empR] = await Promise.all([
      sb().from('activity_log').select('id,at,actor,action,emp_id,detail')
        .in('action', SCHED_LOG_ACTIONS).order('at', { ascending: false }).limit(900),
      sb().from('employees').select('emp_id,name,nickname,branch_id'),
    ]);
    if (lgR.error) throw lgR.error;
    const nm = {}, brOf = {};
    (empR.data || []).forEach(e => { nm[e.emp_id] = e.nickname || e.name; brOf[e.emp_id] = e.branch_id || ''; });
    let rows = (lgR.data || []).filter(r => {
      const d = String(r.detail || '');
      return days.some(x => d.indexOf(x) >= 0);
    });
    // ผจก. เห็นเฉพาะคนในสาขาตัวเอง
    if (actor.role === 'mgr') rows = rows.filter(r => !r.emp_id || brOf[r.emp_id] === actor.branch_id);
    return {
      ok: true,
      rows: rows.slice(0, 300).map(r => ({
        id: r.id, at: r.at, actor: r.actor || '—', action: r.action,
        emp_id: r.emp_id || '', emp_name: r.emp_id ? (nm[r.emp_id] || r.emp_id) : '',
        detail: r.detail || '',
      })),
    };
  }
  async function hrSchedSave(d, auth) {
    if (!d.emp_id || !d.work_date) return { ok: false, error: 'ต้องระบุพนักงานและวันที่' };
    const g = await _scGate(auth, { empId: d.emp_id, workDate: d.work_date, branchId: d.branch_id });
    if (g.err) return { ok: false, error: g.err };
    if (g.actor.role === 'mgr') {
      if (await _scHasCover(d.emp_id, d.work_date, d.shift_id)) return { ok: false, error: '\u0e40\u0e27\u0e23\u0e19\u0e35\u0e49\u0e2a\u0e33\u0e19\u0e31\u0e01\u0e07\u0e32\u0e19\u0e08\u0e31\u0e14\u0e43\u0e2b\u0e49\u0e44\u0e1b\u0e0a\u0e48\u0e27\u0e22\u0e2a\u0e32\u0e02\u0e32\u0e2d\u0e37\u0e48\u0e19 \u2014 \u0e41\u0e01\u0e49\u0e44\u0e14\u0e49\u0e40\u0e09\u0e1e\u0e32\u0e30\u0e2a\u0e33\u0e19\u0e31\u0e01\u0e07\u0e32\u0e19' };
      d = Object.assign({}, d, { branch_id: null, actor: g.actor.name });
    }
    // หาสาขาประจำ เพื่อ auto-set is_cover เมื่อสาขาในตาราง ≠ สาขาประจำ
    const { data: emp } = await sb().from('employees').select('branch_id').eq('emp_id', d.emp_id).maybeSingle();
    const home = emp ? emp.branch_id : null;
    const branch_id = d.branch_id || home || null;
    const is_cover = !!(branch_id && home && branch_id !== home);
    const row = {
      emp_id: d.emp_id, work_date: d.work_date,
      shift_id: d.shift_id || null, branch_id,
      is_cover, note: d.note || null,
    };
    // ★ 10 ก.ย. 2569 — กันจัดกะซ้อนโดยไม่ตั้งใจ
    //   "ควบกะ" จริงต้องเป็นคนละช่วงเวลา (เช่น เช้า + ดึก) · ถ้าเวลาทับกันแปลว่าจัดผิด
    //   เคสจริง: เอิร์ท 10 ก.ย. ได้ทั้ง A (12:30-22:30) และ M10 (10:00-20:00) → ทับกัน 7.5 ชม.
    //   ปล่อยผ่านไม่ได้เพราะทำให้จ่ายวันทำงานซ้ำ และตอน v171 ทำให้ระบบมองว่า "ไม่มีกะ"
    if (d.shift_id && !d.force) {
      const ovl = await _schedOverlap(d.emp_id, d.work_date, d.shift_id);
      if (ovl) return { ok: false, code: 'OVERLAP', error: ovl };
    }
    // ★ 17 ก.ย. 69 — อ่านกะเดิมไว้ก่อนเขียนทับ เพื่อทำช่อง "จาก → เป็น" ทั้งใน log และการ์ดแจ้งเตือน
    //   ของเดิม log เก็บแค่ค่าใหม่ ตรวจย้อนไม่ได้ว่าเปลี่ยนมาจากอะไร
    //   d.was = กะเดิมก่อนถูกลบทิ้งในขั้นตอน "เปลี่ยนกะ" (ลบ+ลงใหม่) ฝั่งหน้าเว็บส่งมาให้ ไม่งั้นอ่านได้เป็นค่าว่าง
    const _prev = (await _schedCurrent(d.emp_id, d.work_date)) || String(d.was || '');
    const { error } = await sb().from('schedules').upsert(row, { onConflict: 'emp_id,work_date,shift_id' });
    if (error) throw error;
    // log ทุกการบันทึกกะ เพื่อให้ตามรอยได้ว่าใคร/เมื่อไร เพิ่ม-เปลี่ยนกะ (กันเคส "กะเพิ่มเอง")
    // ★ แยก "ลงเวรครั้งแรก" (บันทึกกะ) ออกจาก "เปลี่ยนแปลง" (เปลี่ยนกะ) — ใช้นับเกณฑ์ป๊อปอัปเหตุผล
    const _isChange = !!_prev;
    const _rsn = String(d.reason || '').trim();
    await logAct(_isChange ? 'เปลี่ยนกะ' : 'บันทึกกะ', d.emp_id,
      d.work_date + ' · ' + (_prev || 'หยุด') + ' → ' + (d.shift_id || 'หยุด')
      + (is_cover ? (' · ไปแทนสาขา ' + branch_id) : '') + (d.note ? (' · ' + d.note) : '')
      + (_rsn ? (' · เหตุผล: ' + _rsn) : ''), d.actor || 'HR');
    _schedNotify(g.actor, branch_id, [{ emp_id: d.emp_id, work_date: d.work_date, from: _prev, to: d.shift_id || '' }], _rsn);
    // ---- ซิงค์กะให้ "แถวลงเวลา" ตามตารางเวรที่เพิ่งจัด ----
    // แก้ปัญหา: HR เปลี่ยนกะหลังพนักงานเช็กอินแล้ว → attendance.shift_id ยังค้างกะเดิม
    // ทำให้รายงาน(กรองกะ)/แจ้งเตือน "เลยเวลาเลิกกะ" เพี้ยน
    // เงื่อนไข: มีแถวลงเวลาที่เช็กอินแล้วในวันนั้น และกะที่ค้าง "ไม่ตรงกับตารางเวรปัจจุบัน" (กันแตะเคสควบกะที่กะเดิมยังอยู่)
    try {
      if (d.shift_id) {
        const { data: att } = await sb().from('attendance')
          .select('shift_id,check_in').eq('emp_id', d.emp_id).eq('work_date', d.work_date).maybeSingle();
        if (att && att.check_in) {
          const { data: daySched } = await sb().from('schedules').select('shift_id').eq('emp_id', d.emp_id).eq('work_date', d.work_date);
          const schSet = new Set((daySched || []).map(s => s.shift_id).filter(Boolean));
          if (!schSet.has(att.shift_id)) {   // กะที่ค้างในแถวลงเวลาไม่อยู่ในตารางเวรแล้ว → ปรับตามกะที่จัดใหม่
            await sb().from('attendance').update({ shift_id: d.shift_id }).eq('emp_id', d.emp_id).eq('work_date', d.work_date);
            await logAct('ปรับกะแถวลงเวลาให้ตรงตารางเวร', d.emp_id, d.work_date + ' · ' + (att.shift_id || '—') + ' → ' + d.shift_id);
          }
        }
      }
    } catch (e) { console.warn('sync attendance shift', e); }
    return { ok: true, is_cover };
  }
  // คืนข้อความเตือนถ้ากะใหม่ "เวลาทับ" กับกะเดิมของคนนี้ในวันเดียวกัน · ไม่ทับ = null (ควบกะได้ตามปกติ)
  async function _schedOverlap(empId, workDate, newShift) {
    try {
      const cur = (await sb().from('schedules').select('shift_id')
        .eq('emp_id', empId).eq('work_date', workDate)).data || [];
      const others = cur.map(r => r.shift_id).filter(x => x && x !== newShift);
      if (!others.length) return null;
      const shs = (await sb().from('shifts').select('shift_id,name,start_time,end_time')
        .in('shift_id', others.concat([newShift]))).data || [];
      const by = {}; shs.forEach(x => { by[x.shift_id] = x; });
      const m = hm => { const q = String(hm || '').split(':'); return (parseInt(q[0]) || 0) * 60 + (parseInt(q[1]) || 0); };
      // กะข้ามคืน (end <= start) → บวก 24 ชม. ให้ปลายทาง
      const span = sh => { if (!sh || !sh.start_time) return null; const a = m(sh.start_time), b0 = m(sh.end_time); return [a, b0 <= a ? b0 + 1440 : b0]; };
      const nw = span(by[newShift]); if (!nw) return null;
      for (const o of others) {
        const os = span(by[o]); if (!os) continue;
        // ทั้งสองกะเริ่มใน work_date เดียวกัน · กะข้ามคืนถูกยืดเลย 24:00 ไปแล้วใน span()
        // จึงเทียบตรง ๆ พอ (ห้ามเลื่อน ±24 ชม. ไม่งั้น เช้า+ดึก ซึ่งเป็นควบกะที่ถูกต้อง จะโดนเตือนผิด)
        const hit = Math.min(nw[1], os[1]) - Math.max(nw[0], os[0]);
        if (hit > 0) {
          const nm = x => (by[x] && by[x].name) ? (by[x].name + ' (' + String(by[x].start_time).slice(0, 5) + '-' + String(by[x].end_time).slice(0, 5) + ')') : x;
          return 'วันนี้เขามีกะ ' + nm(o) + ' อยู่แล้ว · กะใหม่ ' + nm(newShift) + ' เวลาทับกัน ' + (Math.round(hit / 6) / 10) + ' ชม. — ควบกะต้องเป็นคนละช่วงเวลา ถ้าจะเปลี่ยนกะให้ลบกะเดิมก่อน';
        }
      }
      return null;
    } catch (e) { return null; }
  }
  async function hrSchedDelete(empId, workDate, shiftId, auth) {
    const g = await _scGate(auth, { empId, workDate });
    if (g.err) return { ok: false, error: g.err };
    if (g.actor.role === 'mgr' && await _scHasCover(empId, workDate, shiftId))
      return { ok: false, error: '\u0e40\u0e27\u0e23\u0e19\u0e35\u0e49\u0e2a\u0e33\u0e19\u0e31\u0e01\u0e07\u0e32\u0e19\u0e08\u0e31\u0e14\u0e43\u0e2b\u0e49\u0e44\u0e1b\u0e0a\u0e48\u0e27\u0e22\u0e2a\u0e32\u0e02\u0e32\u0e2d\u0e37\u0e48\u0e19 \u2014 \u0e41\u0e01\u0e49\u0e44\u0e14\u0e49\u0e40\u0e09\u0e1e\u0e32\u0e30\u0e2a\u0e33\u0e19\u0e31\u0e01\u0e07\u0e32\u0e19' };
    // ★ 17 ก.ย. 69 — เดิม "ลบกะ" ไม่ถูกบันทึก log เลย การปลดคนออกจากเวรจึงตรวจย้อนไม่ได้
    //   ซึ่งเป็นเคสที่ควรตรวจมากที่สุด · อ่านกะเดิมไว้ก่อนลบ แล้ว log + แจ้งเตือน
    const _prev = await _schedCurrent(empId, workDate);
    let q = sb().from('schedules').delete().eq('emp_id', empId).eq('work_date', workDate);
    if (shiftId) q = q.eq('shift_id', shiftId);   // ลบเฉพาะกะที่ระบุ (ควบกะ) · ไม่ระบุ = ลบทุกกะของวันนั้น
    const { error } = await q;
    if (error) throw error;
    const _left = await _schedCurrent(empId, workDate);
    const _rsn = String((auth && auth.reason) || '').trim();
    await logAct('ลบกะ', empId, workDate + ' · ' + (_prev || 'หยุด') + ' → ' + (_left || 'ถูกปลดออก')
      + (_rsn ? (' · เหตุผล: ' + _rsn) : ''), (g.actor && g.actor.name) || 'HR');
    // silent = ขั้นตอนลบของ "เปลี่ยนกะ" (ลบ+ลงใหม่) — ให้ยิงการ์ดครั้งเดียวตอนลงกะใหม่ ไม่ยิงซ้ำ 2 ใบ
    if (!(auth && auth.silent)) {
      _schedNotify(g.actor, (g.actor && g.actor.branch_id) || null,
        [{ emp_id: empId, work_date: workDate, from: _prev, to: _left ? _left : null }], _rsn);
    }
    return { ok: true };
  }
  // จัด 1 วัน → เติมกะเดียวกันทั้งสัปดาห์ (เฉพาะวันที่ยังว่าง) แล้วแก้ทีหลังได้
  async function hrSchedFillWeek(d, auth) {
    if (!d || !d.emp_id || !d.start || !d.shift_id) return { ok: false, error: 'ข้อมูลไม่ครบ' };
    const g = await _scGate(auth, { empId: d.emp_id, workDate: d.start });
    if (g.err) return { ok: false, error: g.err };
    const isMgr = (g.actor.role === 'mgr');
    if (isMgr) d = Object.assign({}, d, { actor: g.actor.name });
    const { data: emp } = await sb().from('employees').select('branch_id').eq('emp_id', d.emp_id).maybeSingle();
    const home = emp ? emp.branch_id : null;
    // ★ แก้ 15 ก.ย. 69 — เดิมไม่เช็กเวลาทับเลย (ต่างจาก hrSchedSave ที่เช็ก)
    //   ทำให้ "เติมทั้งสัปดาห์" ทับวันที่มีกะอยู่แล้วกลายเป็นควบกะทับเวลาโดยไม่ตั้งใจ
    //   แล้วระบบเงินเดือนไปเครดิตเป็น 2 วัน ทั้งที่พนักงานทำงานกะเดียว
    const rows = [], skipped = [];
    for (let i = 0; i < 7; i++) {
      const wd = addDays(d.start, i);
      const ovl = await _schedOverlap(d.emp_id, wd, d.shift_id);
      if (ovl) { skipped.push({ work_date: wd, reason: ovl }); continue; }
      // ★ ผจก. เติมทั้งสัปดาห์ — ข้ามวันที่สำนักงานจัดให้ไปช่วยสาขาอื่นไว้
      if (isMgr && await _scHasCover(d.emp_id, wd, null)) { skipped.push({ work_date: wd, reason: 'ไปช่วยสาขาอื่น (สำนักงานจัด)' }); continue; }
      rows.push({ emp_id: d.emp_id, work_date: wd, shift_id: d.shift_id, branch_id: home, is_cover: false, note: null });
    }
    if (rows.length) {
      const { error } = await sb().from('schedules').upsert(rows, { onConflict: 'emp_id,work_date,shift_id' });
      if (error) throw error;
    }
    await logAct('จัดกะทั้งสัปดาห์', d.emp_id, 'สัปดาห์ ' + d.start + ' · กะ ' + d.shift_id
      + ' · ลง ' + rows.length + ' วัน' + (skipped.length ? (' · ข้ามเพราะเวลาทับ ' + skipped.length + ' วัน') : ''), d.actor || 'HR');
    // คำสั่งเหมา = หลายวันในครั้งเดียว → ส่งเป็นใบเดียว แต่ละวันเป็น 1 แถวในการ์ด
    _schedNotify(g.actor, home, rows.map(r => ({ emp_id: r.emp_id, work_date: r.work_date, from: '', to: r.shift_id })));
    return { ok: true, count: rows.length, skipped };
  }
  // คัดลอกตารางทั้งสัปดาห์ (7 วันจาก from_start) ไปยังสัปดาห์ใหม่ (to_start)
  // "วางทับ" จริง: ล้างกะของสัปดาห์ปลายทางก่อน แล้วค่อยคัดลอกมาใส่
  // (เดิม upsert เฉยๆ ไม่ล้างก่อน → ถ้าปลายทางมีกะคนละกะอยู่แล้ว จะกลายเป็น "ควบกะ" ซ้อนโดยไม่ตั้งใจ)
  async function hrSchedCopy(fromStart, toStart, branchId, auth) {
    const g = await _scGate(auth, { workDate: toStart });
    if (g.err) return { ok: false, error: g.err };
    // ★ ผจก. บังคับขอบเขตเป็นสาขาตัวเองเสมอ — กันกดปุ่มเดียวแล้วล้างตารางสาขาอื่น
    if (g.actor.role === 'mgr') branchId = g.actor.branch_id;
    // ★ แก้ 15 ก.ย. 69 — เดิมไม่กรองสาขา ทำให้กด "คัดลอกสัปดาห์" ตอนกรองสาขาเดียว
    //   ไปลบตารางเวรของ "ทั้ง 3 สาขา" ในสัปดาห์ปลายทาง กู้คืนไม่ได้
    const fromEnd = addDays(fromStart, 6);
    const selQ = () => { let x = sb().from('schedules').select('*').gte('work_date', fromStart).lte('work_date', fromEnd).order('id');
      if (branchId) x = x.eq('branch_id', branchId);
      return x; };
    const data = await fetchPaged(selQ);
    const error = null;
    const offset = daysBetween(fromStart, toStart) - 1; // จำนวนวันเลื่อน
    const rows = (data || []).map(s => ({
      emp_id: s.emp_id, work_date: addDays(s.work_date, offset),
      shift_id: s.shift_id, branch_id: s.branch_id, is_cover: s.is_cover, note: s.note,
    }));
    // ★ ล้างสัปดาห์ปลายทางก่อน (ตามความหมาย "วางทับ") — ตัดสาเหตุกะซ้อนเพิ่มเอง
    const toEnd = addDays(toStart, 6);
    let delQ = sb().from('schedules').delete().gte('work_date', toStart).lte('work_date', toEnd);
    if (branchId) delQ = delQ.eq('branch_id', branchId);   // ★ ลบเฉพาะสาขาที่เลือก
    const { data: cleared, error: eDel } = await delQ.select('emp_id');
    if (eDel) throw eDel;
    const clearedCount = (cleared || []).length;
    if (!rows.length) {
      await logAct('คัดลอกตารางเวร (วางทับ)', null, 'สัปดาห์ ' + toStart + ' · ล้างเดิม ' + clearedCount + ' เวร · ต้นทางว่าง คัดลอก 0');
      return { ok: true, copied: 0, cleared: clearedCount };
    }
    const { error: e2 } = await sb().from('schedules').upsert(rows, { onConflict: 'emp_id,work_date,shift_id' });
    if (e2) throw e2;
    await logAct('คัดลอกตารางเวร (วางทับ)', null, 'จาก ' + fromStart + ' → ' + toStart + ' · ล้างเดิม ' + clearedCount + ' เวร · คัดลอก ' + rows.length + ' เวร', (g.actor && g.actor.name) || 'HR');
    _schedNotify(g.actor, branchId, rows.map(r => ({ emp_id: r.emp_id, work_date: r.work_date, from: '', to: r.shift_id })));
    return { ok: true, copied: rows.length, cleared: clearedCount };
  }

  // ★ 17 ก.ย. 69 — นับ "การเปลี่ยนแปลงตารางเวร" ของ ผจก. คนนี้ในสัปดาห์ปัจจุบัน
  //   ใช้ตัดสินว่าต้องให้กรอกเหตุผลไหม (เกณฑ์: มากกว่า 1 ครั้ง/สัปดาห์ → ครั้งที่ 2 เป็นต้นไปต้องกรอก)
  //   นับเฉพาะ 'เปลี่ยนกะ' กับ 'ลบกะ' — ไม่นับ 'บันทึกกะ' ซึ่งคือการลงเวรครั้งแรกในช่องว่าง
  async function hrSchedChgCount(auth) {
    const actor = await _scActor(auth);
    if (actor.role !== 'mgr') return { ok: true, count: 0, actor: actor.name };
    try {
      const { data } = await sb().from('activity_log').select('id')
        .in('action', ['เปลี่ยนกะ', 'ลบกะ'])
        .eq('actor', actor.name)
        .gte('at', _scThisMonday() + 'T00:00:00+07:00');
      return { ok: true, count: (data || []).length, actor: actor.name };
    } catch (e) { return { ok: true, count: 0, actor: actor.name }; }
  }

  // ---------- COVERAGE (รายงานการไปทำแทนสาขา) ----------
  // ใช้ attendance จริง: สาขาที่เช็กอิน ≠ สาขาประจำ = ไปแทน
  async function hrCoverage(f) {
    f = f || {};
    const start = f.start, end = f.end;
    const [attR, empsR, brR, schR] = await Promise.all([
      fetchPaged(() => sb().from('attendance').select('emp_id,work_date,shift_id,branch_id,check_in,late_min').gte('work_date', start).lte('work_date', end).not('check_in', 'is', null).order('id')).then(d => ({ data: d })),
      sb().from('employees').select('emp_id,name,branch_id'),
      sb().from('branches').select('branch_id,name'),
      fetchPaged(() => sb().from('schedules').select('emp_id,work_date,note,branch_id').gte('work_date', start).lte('work_date', end).order('id')).then(d => ({ data: d })),
    ]);
    if (attR.error) throw attR.error;
    const home = {}, empName = {}, brName = {};
    (empsR.data || []).forEach(e => { home[e.emp_id] = e.branch_id; empName[e.emp_id] = e.name; });
    (brR.data || []).forEach(b => { brName[b.branch_id] = b.name; });
    const schNote = {};
    (schR.data || []).forEach(s => { schNote[s.emp_id + '|' + s.work_date] = s.note; });

    const rows = (attR.data || [])
      .filter(a => a.branch_id && home[a.emp_id] && a.branch_id !== home[a.emp_id])
      .map(a => ({
        work_date: a.work_date, emp_id: a.emp_id, emp_name: empName[a.emp_id] || a.emp_id,
        from_branch: brName[home[a.emp_id]] || home[a.emp_id] || '—',
        to_branch: brName[a.branch_id] || a.branch_id,
        shift_id: a.shift_id || '', late_min: a.late_min || 0,
        note: schNote[a.emp_id + '|' + a.work_date] || '',
        check_in: fmtTime(a.check_in),
      }))
      .sort((x, y) => (y.work_date < x.work_date ? -1 : 1));
    return { ok: true, rows };
  }

  // ---------- SHIFTS (ตั้งค่ากะ + โค้ดย่อ) ----------
  async function hrShiftList() {
    const { data, error } = await sb().from('shifts').select('*').order('start_time');
    if (error) throw error;
    // นับการใช้งานแต่ละกะ
    const { data: emps } = await sb().from('employees').select('default_shift').eq('active', true);
    const cnt = {};
    (emps || []).forEach(e => { if (e.default_shift) cnt[e.default_shift] = (cnt[e.default_shift] || 0) + 1; });
    return { ok: true, rows: (data || []).map(s => ({ ...s, emp_count: cnt[s.shift_id] || 0 })) };
  }
  async function hrShiftSave(d) {
    if (!d.shift_id || !d.name) return { ok: false, error: 'ต้องมีรหัสกะและชื่อ' };
    const row = {
      shift_id: String(d.shift_id).trim(), name: d.name.trim(),
      code: (d.code || '').trim() || null,
      start_time: d.start_time || '00:00', end_time: d.end_time || '00:00',
      grace_min: parseInt(d.grace_min) >= 0 ? parseInt(d.grace_min) : 5,
      main_shift: (d.main_shift === undefined) ? undefined : (d.main_shift || null),  // ผลัดหลักที่สังกัด (ว่าง=พิเศษ)
      no_ot: (d.no_ot === undefined) ? undefined : !!d.no_ot,   // กะนี้ไม่คิด OT (เช่น กะ ผจก.)
      day_value: (d.day_value === undefined) ? undefined : (Number(d.day_value) === 0.5 ? 0.5 : 1.0),  // 0.5 = กะครึ่งวัน
      mgr_review: (d.mgr_review === undefined) ? undefined : !!d.mgr_review,   // กะนี้อยู่ในเวลา ผจก. → ให้ ผจก.ตรวจงานในกะได้
      night_allowance: (d.night_allowance === undefined) ? undefined : !!d.night_allowance,   // กะนี้จ่ายค่ากะดึก (ติ๊กเฉพาะกะดึกจริง)
      report_shift: (d.report_shift === undefined) ? undefined : !!d.report_shift,   // ★ ส่งแจ้งเตือน/รายงานผลัดนี้เข้ากลุ่มไลน์ (ติ๊กเฉพาะผลัดหลัก เช้า/บ่าย/ดึก)
      checkout_lock: (d.checkout_lock === undefined) ? undefined : !!d.checkout_lock,   // ★ กะนี้ต้องรอหัวหน้าผลัดส่งผลัดก่อนจึงสแกนออกงานได้
    };
    if (row.checkout_lock === undefined) delete row.checkout_lock;
    if (row.no_ot === undefined) delete row.no_ot;
    if (row.main_shift === undefined) delete row.main_shift;
    if (row.day_value === undefined) delete row.day_value;
    if (row.mgr_review === undefined) delete row.mgr_review;
    if (row.night_allowance === undefined) delete row.night_allowance;
    if (row.report_shift === undefined) delete row.report_shift;
    const { error } = await sb().from('shifts').upsert(row, { onConflict: 'shift_id' });
    if (error) throw error;
    return { ok: true };
  }
  async function hrShiftDelete(shiftId) {
    const { count: e1 } = await sb().from('employees').select('emp_id', { count: 'exact', head: true }).eq('default_shift', shiftId);
    if (e1 && e1 > 0) return { ok: false, error: 'ลบไม่ได้: มีพนักงานใช้กะนี้เป็นกะประจำ ' + e1 + ' คน' };
    const { count: a1 } = await sb().from('attendance').select('id', { count: 'exact', head: true }).eq('shift_id', shiftId);
    if (a1 && a1 > 0) return { ok: false, error: 'ลบไม่ได้: มีประวัติการลงเวลากะนี้ ' + a1 + ' รายการ' };
    await sb().from('schedules').delete().eq('shift_id', shiftId);
    const { error } = await sb().from('shifts').delete().eq('shift_id', shiftId);
    if (error) throw error;
    return { ok: true };
  }

  // ---------- คลัง (Warehouses) — ใช้ร่วมทุกสาขา ----------
  async function hrWhList() {
    const { data, error } = await sb().from('warehouses').select('*').order('sort').order('id');
    if (error) throw error;
    return { ok: true, rows: data || [] };
  }
  async function hrWhSave(d) {
    d = d || {};
    if (!d.name || !String(d.name).trim()) return { ok: false, error: 'กรอกชื่อคลัง' };
    const row = { code: (d.code || '').trim() || null, name: String(d.name).trim(), active: d.active !== false, sort: Number(d.sort) || 0 };
    if (d.id) { const { error } = await sb().from('warehouses').update(row).eq('id', d.id); if (error) throw error; }
    else { const { error } = await sb().from('warehouses').insert(row); if (error) throw error; }
    await logAct('บันทึกคลัง', null, row.name);
    return { ok: true };
  }
  async function hrWhDelete(id) {
    if (!id) return { ok: false, error: 'ไม่ระบุคลัง' };
    const { count } = await sb().from('goods_receipts').select('id', { count: 'exact', head: true }).eq('warehouse_id', id);
    if (count && count > 0) return { ok: false, error: 'ลบไม่ได้: มีประวัติรับสินค้าคลังนี้ ' + count + ' รายการ (ปิดใช้งานแทนได้)' };
    const { error } = await sb().from('warehouses').delete().eq('id', id);
    if (error) throw error;
    return { ok: true };
  }
  // ---------- รับสินค้า: รายการ + ค้นหาเลขรัน ----------
  async function hrGoodsList(f) {
    f = f || {};
    let q = sb().from('goods_receipts').select('*').order('submitted_at', { ascending: false }).limit(500);
    if (f.branch_id) q = q.eq('branch_id', f.branch_id);
    if (f.warehouse_id) q = q.eq('warehouse_id', f.warehouse_id);
    if (f.ref_no) q = q.eq('ref_no', String(f.ref_no).trim());
    if (f.start) q = q.gte('work_date', f.start);
    if (f.end) q = q.lte('work_date', f.end);
    const [gr, brR] = await Promise.all([q, sb().from('branches').select('branch_id,name')]);
    if (gr.error) throw gr.error;
    const brName = {}; (brR.data || []).forEach(b => { brName[b.branch_id] = b.name; });
    const rows = (gr.data || []).map(r => ({ ...r, branch_name: brName[r.branch_id] || r.branch_id || '—' }));
    return { ok: true, rows };
  }
  // ออดิทลัง: รวมต่อสาขา×คลัง — คงค้าง (สะสมถึงวันสิ้นสุด) + กิจกรรมในช่วง + ส่วนต่าง
  async function hrGoodsAudit(f) {
    f = f || {};
    let q = sb().from('goods_receipts').select('branch_id,warehouse_id,warehouse_name,warehouse_code,crates_in,crates_return,diff,work_date').limit(5000);
    if (f.branch_id) q = q.eq('branch_id', f.branch_id);
    if (f.warehouse_id) q = q.eq('warehouse_id', f.warehouse_id);
    if (f.end) q = q.lte('work_date', f.end);   // คงค้างนับสะสมถึงวันสิ้นสุด
    const [gr, brR] = await Promise.all([q, sb().from('branches').select('branch_id,name')]);
    if (gr.error) throw gr.error;
    const brName = {}; (brR.data || []).forEach(b => { brName[b.branch_id] = b.name; });
    const groups = {};
    (gr.data || []).forEach(r => {
      const key = (r.branch_id || '') + '|' + r.warehouse_id;
      const g = groups[key] || (groups[key] = { branch_id: r.branch_id, branch_name: brName[r.branch_id] || r.branch_id || '—', warehouse_id: r.warehouse_id, warehouse_name: r.warehouse_name || ('คลัง #' + r.warehouse_id), warehouse_code: r.warehouse_code || '', outstanding: 0, range_in: 0, range_return: 0, range_docs: 0, range_diff_docs: 0, range_diff_sum: 0 });
      g.outstanding += (r.crates_in || 0) - (r.crates_return || 0);   // สะสมถึงวันสิ้นสุด
      const inRange = (!f.start || r.work_date >= f.start) && (!f.end || r.work_date <= f.end);
      if (inRange) { g.range_in += r.crates_in || 0; g.range_return += r.crates_return || 0; g.range_docs++; if ((r.diff || 0) !== 0) g.range_diff_docs++; g.range_diff_sum += (r.diff || 0); }
    });
    // บวกยอดคงค้างตั้งต้น (opening) — รวมกรณีคลังที่มี opening แต่ยังไม่มีใบรับสินค้า
    let opQ = sb().from('goods_opening').select('branch_id,warehouse_id,opening');
    if (f.branch_id) opQ = opQ.eq('branch_id', f.branch_id);
    if (f.warehouse_id) opQ = opQ.eq('warehouse_id', f.warehouse_id);
    const [opR, whR] = await Promise.all([opQ, sb().from('warehouses').select('id,name,code')]);
    const whMap = {}; (whR.data || []).forEach(w => { whMap[w.id] = w; });
    (opR.data || []).forEach(o => {
      const key = (o.branch_id || '') + '|' + o.warehouse_id;
      let g = groups[key];
      if (!g) { const w = whMap[o.warehouse_id] || {}; g = groups[key] = { branch_id: o.branch_id, branch_name: brName[o.branch_id] || o.branch_id || '—', warehouse_id: o.warehouse_id, warehouse_name: w.name || ('คลัง #' + o.warehouse_id), warehouse_code: w.code || '', outstanding: 0, range_in: 0, range_return: 0, range_docs: 0, range_diff_docs: 0, range_diff_sum: 0 }; }
      g.outstanding += (o.opening || 0);
      g.opening = (o.opening || 0);
    });

    // ★ 15 พ.ย. 69 — ถ้ามี "ใบนับลัง" ให้ยอดคงค้างเริ่มนับใหม่จากจำนวนที่นับได้จริง
    //   (ต้องตรงกับ _whOutstanding ฝั่งพนักงาน และ recalc_goods_chain ใน SQL)
    try {
      let cQ = sb().from('goods_crate_counts').select('branch_id,warehouse_id,count_date,counted,expected,diff,counted_name,reason');
      if (f.branch_id) cQ = cQ.eq('branch_id', f.branch_id);
      if (f.warehouse_id) cQ = cQ.eq('warehouse_id', f.warehouse_id);
      if (f.end) cQ = cQ.lte('count_date', f.end);
      const counts = await fetchPaged(() => cQ.order('count_date'));
      const lastBy = {};
      counts.forEach(c => {
        const key = (c.branch_id || '') + '|' + c.warehouse_id;
        if (!lastBy[key] || String(c.count_date) > String(lastBy[key].count_date)) lastBy[key] = c;
      });
      const today = bkkToday();
      Object.keys(lastBy).forEach(key => {
        const c = lastBy[key];
        let g = groups[key];
        if (!g) { const w = whMap[c.warehouse_id] || {}; g = groups[key] = { branch_id: c.branch_id, branch_name: brName[c.branch_id] || c.branch_id || '—', warehouse_id: c.warehouse_id, warehouse_name: w.name || ('คลัง #' + c.warehouse_id), warehouse_code: w.code || '', outstanding: 0, range_in: 0, range_return: 0, range_docs: 0, range_diff_docs: 0, range_diff_sum: 0 }; }
        // ยอด = จำนวนที่นับได้ + Σ(ลังเข้า − ลังคืน) ของใบที่ "หลัง" วันที่นับ
        let after = 0;
        (gr.data || []).forEach(r => {
          if (String(r.branch_id || '') !== String(c.branch_id) || String(r.warehouse_id) !== String(c.warehouse_id)) return;
          if (String(r.work_date) <= String(c.count_date)) return;
          after += (r.crates_in || 0) - (r.crates_return || 0);
        });
        g.outstanding = (c.counted || 0) + after;
        g.last_count = { count_date: c.count_date, counted: c.counted, expected: c.expected, diff: c.diff,
                         by: c.counted_name || '', reason: c.reason || '' };
        g.days_since = Math.round((Date.parse(today + 'T00:00:00+07:00') - Date.parse(c.count_date + 'T00:00:00+07:00')) / 86400000);
      });
    } catch (e) { /* ยังไม่ได้สร้างตารางใบนับลัง → ใช้วิธีคิดแบบเดิม */ }

    const rows = Object.values(groups).sort((a, b) => (a.branch_name || '').localeCompare(b.branch_name || '', 'th') || (a.warehouse_name || '').localeCompare(b.warehouse_name || '', 'th'));
    rows.forEach(g => { if (g.days_since == null) g.days_since = null; g.never_counted = !g.last_count; });
    return { ok: true, rows };
  }

  // รายการใบนับลัง (ฝั่งสำนักงาน) — ดูย้อนหลังว่าใครนับ เจอส่วนต่างเท่าไร เพราะอะไร
  async function hrCrateCounts(p) {
    p = p || {};
    const ok = s => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
    const end = ok(p.end) ? p.end : bkkToday();
    const start = ok(p.start) ? p.start : (() => {
      const t = Date.parse(end + 'T00:00:00+07:00') - 89 * 86400000 + 7 * 3600000;
      return new Date(t).toISOString().slice(0, 10);
    })();
    let rows = [];
    try {
      rows = await fetchPaged(() => {
        let q = sb().from('goods_crate_counts').select('*').gte('count_date', start).lte('count_date', end);
        if (p.branch) q = q.eq('branch_id', p.branch);
        if (p.warehouse_id) q = q.eq('warehouse_id', Number(p.warehouse_id));
        return q.order('count_date', { ascending: false }).order('warehouse_id');
      });
    } catch (e) {
      return { ok: false, error: 'ยังไม่ได้สร้างตารางใบนับลัง — รัน supabase/goods_crate_count.sql ก่อน' };
    }
    const [brR, whR] = await Promise.all([
      sb().from('branches').select('branch_id,name'),
      sb().from('warehouses').select('id,code,name'),
    ]);
    const brName = {}; (brR.data || []).forEach(b => { brName[b.branch_id] = b.name; });
    const whMap = {}; (whR.data || []).forEach(w => { whMap[w.id] = w; });
    const out = rows.map(r => Object.assign({}, r, {
      branch_name: brName[r.branch_id] || r.branch_id || '—',
      warehouse_name: (whMap[r.warehouse_id] || {}).name || ('คลัง #' + r.warehouse_id),
      warehouse_code: (whMap[r.warehouse_id] || {}).code || '',
    }));
    const stats = {
      docs: out.length,
      matched: out.filter(r => (r.diff || 0) === 0).length,
      over: out.filter(r => (r.diff || 0) > 0).length,
      short: out.filter(r => (r.diff || 0) < 0).length,
      over_sum: out.filter(r => (r.diff || 0) > 0).reduce((s, r) => s + r.diff, 0),
      short_sum: out.filter(r => (r.diff || 0) < 0).reduce((s, r) => s + Math.abs(r.diff), 0),
    };
    return { ok: true, start, end, rows: out, stats, branches: brR.data || [], warehouses: whR.data || [] };
  }
  // ---------- ยอดคงค้างตั้งต้น (Opening balance) ----------
  async function hrGoodsOpeningList() {
    const [op, brR, whR] = await Promise.all([
      sb().from('goods_opening').select('*'),
      sb().from('branches').select('branch_id,name').order('branch_id'),
      sb().from('warehouses').select('id,code,name').order('sort').order('id'),
    ]);
    const brName = {}; (brR.data || []).forEach(b => { brName[b.branch_id] = b.name; });
    const whMap = {}; (whR.data || []).forEach(w => { whMap[w.id] = w; });
    const rows = (op.data || []).map(o => ({ ...o, branch_name: brName[o.branch_id] || o.branch_id, warehouse_name: (whMap[o.warehouse_id] || {}).name || ('คลัง #' + o.warehouse_id), warehouse_code: (whMap[o.warehouse_id] || {}).code || '' }))
      .sort((a, b) => (a.branch_name || '').localeCompare(b.branch_name || '', 'th') || (a.warehouse_name || '').localeCompare(b.warehouse_name || '', 'th'));
    return { ok: true, rows, branches: brR.data || [], warehouses: whR.data || [] };
  }
  async function hrGoodsOpeningSave(d) {
    d = d || {};
    if (!d.branch_id || !d.warehouse_id) return { ok: false, error: 'เลือกสาขาและคลัง' };
    const row = { branch_id: String(d.branch_id), warehouse_id: Number(d.warehouse_id), opening: Math.max(0, parseInt(d.opening) || 0), updated_at: new Date().toISOString() };
    const { error } = await sb().from('goods_opening').upsert(row, { onConflict: 'branch_id,warehouse_id' });
    if (error) throw error;
    // ★ ยอดตั้งต้นเปลี่ยน = "ควรคืน/ส่วนต่าง" ของทุกใบในคลังนี้เปลี่ยนตาม → คำนวณใหม่ทั้งสาย
    try { await sb().rpc('recalc_goods_chain', { p_branch: row.branch_id, p_wh: row.warehouse_id }); } catch (e) { console.warn('recalc_goods_chain', e); }
    await logAct('แก้ยอดลังตั้งต้น', null, 'สาขา ' + row.branch_id + ' · คลัง #' + row.warehouse_id + ' = ' + row.opening);
    return { ok: true };
  }

  // ปุ่ม "คำนวณใหม่ทั้งระบบ" — ใช้กรณีข้อมูลเก่าเพี้ยน หรือหลังแก้ไขย้อนหลังหลายใบ
  async function hrGoodsRecalc(f) {
    f = f || {};
    let q = sb().from('goods_receipts').select('branch_id,warehouse_id').limit(5000);
    if (f.branch_id) q = q.eq('branch_id', f.branch_id);
    const { data, error } = await q;
    if (error) throw error;
    const chains = {};
    (data || []).forEach(r => { if (r.branch_id && r.warehouse_id != null) chains[r.branch_id + '|' + r.warehouse_id] = [r.branch_id, r.warehouse_id]; });
    let n = 0;
    for (const k of Object.keys(chains)) {
      const [b, w] = chains[k];
      try { await sb().rpc('recalc_goods_chain', { p_branch: String(b), p_wh: Number(w) }); n++; } catch (e) { console.warn('recalc', k, e); }
    }
    await logAct('คำนวณลังคงค้างใหม่', null, 'คำนวณใหม่ ' + n + ' คลัง');
    return { ok: true, chains: n };
  }

  // ---------- LEAVE APPROVAL (อนุมัติ/ปฏิเสธใบลา + เหตุผล) ----------
  async function hrLeaveStatus(leaveId, status, note) {
    if (!['approved', 'rejected', 'pending'].includes(status)) return { ok: false, error: 'สถานะไม่ถูกต้อง' };
    const upd = { status };
    if (note !== undefined) upd.hr_note = note || null;
    const { data: lv } = await sb().from('leaves').select('emp_id,type,start_date,end_date').eq('leave_id', leaveId).maybeSingle();
    const { error } = await sb().from('leaves').update(upd).eq('leave_id', leaveId);
    if (error) throw error;
    if (lv && status !== 'pending') {
      const range = lv.start_date + (lv.end_date && lv.end_date !== lv.start_date ? (' – ' + lv.end_date) : '');
      await logAct(status === 'approved' ? 'อนุมัติใบลา' : 'ปฏิเสธใบลา', lv.emp_id, (lv.type || 'ลา') + ' ' + range + (note ? (' · เหตุผล: ' + note) : ''));
    }
    return { ok: true };
  }

  // ข้อเสนอแนะเพิ่มเติมการลา → สถานะ 'proposed' + ข้อความถึงพนักงาน (HR แก้กะ+อนุมัติเองภายหลัง)
  async function hrLeaveProposeConditional(leaveId, message) {
    if (!leaveId) return { ok: false, error: 'ไม่ระบุใบลา' };
    const msg = String(message || '').trim();
    if (!msg) return { ok: false, error: 'กรุณาพิมพ์ข้อเสนอแนะเพิ่มเติมถึงพนักงาน' };
    const { data: lv } = await sb().from('leaves').select('emp_id,type,start_date,end_date').eq('leave_id', leaveId).maybeSingle();
    if (!lv) return { ok: false, error: 'ไม่พบใบลา' };
    const upd = { status: 'proposed', proposal_msg: msg, proposal_at: new Date().toISOString(), proposal_seen: false, response: null, response_msg: null, response_at: null };
    const { error } = await sb().from('leaves').update(upd).eq('leave_id', leaveId);
    if (error) throw error;
    const range = lv.start_date + (lv.end_date && lv.end_date !== lv.start_date ? (' – ' + lv.end_date) : '');
    await logAct('ส่งข้อเสนอแนะเพิ่มเติม (การลา)', lv.emp_id, (lv.type || 'ลา') + ' ' + range + ' · ' + msg.slice(0, 120));
    return { ok: true };
  }

  // ---------- LEAVE TYPES (เงื่อนไขการลา) ----------
  async function hrLeaveTypeList() {
    const { data, error } = await sb().from('leave_types').select('*').order('sort');
    if (error) throw error;
    return { ok: true, rows: data || [] };
  }
  async function hrLeaveTypeSave(d) {
    if (!d.type) return { ok: false, error: 'ต้องระบุประเภท' };
    const q = d.quota_per_year;
    const row = {
      type: String(d.type).trim(),
      advance_days: parseInt(d.advance_days) >= 0 ? parseInt(d.advance_days) : 0,
      quota_per_year: (q === '' || q == null) ? null : (parseInt(q) >= 0 ? parseInt(q) : null),
      allow_backdate: !!d.allow_backdate,
      require_doc: !!d.require_doc,
      active: d.active !== false,
      sort: parseInt(d.sort) || 0,
    };
    const { error } = await sb().from('leave_types').upsert(row, { onConflict: 'type' });
    if (error) throw error;
    return { ok: true };
  }

  // ---------- NOTIFICATIONS (แจ้งเตือนแอดมิน) ----------
  async function hrNotifications(branch, date) {
    const today = bkkToday();
    const d = date || today;                 // วันที่ของภาพรวมรายวัน (ค่าเริ่มต้น = วันนี้)
    const isPast = d < today;
    const [lvR, todayR, schR, empR, lvApprR, subR, shR] = await Promise.all([
      sb().from('leaves').select('*, employees(name)').eq('status', 'pending').order('created_at', { ascending: false }),
      sb().from('attendance').select('emp_id,check_in,check_out,late_min,status,branch_id,shift_id,extend_until').eq('work_date', d),
      sb().from('schedules').select('emp_id,shift_id,branch_id').eq('work_date', d),
      sb().from('employees').select('emp_id,name,branch_id,end_date').eq('active', true),
      sb().from('leaves').select('emp_id,start_date,end_date').eq('status', 'approved').lte('start_date', d),
      sb().from('profile_submissions').select('id,emp_id,name,submitted_at').eq('status', 'pending').order('submitted_at', { ascending: false }),
      sb().from('shifts').select('shift_id,name,start_time,end_time'),
    ]);
    const empName = {}, empBranch = {}; (empR.data || []).forEach(e => { empName[e.emp_id] = e.name; empBranch[e.emp_id] = e.branch_id; });
    const activeSet = new Set((empR.data || []).filter(e => !(e.end_date && String(e.end_date) < d)).map(e => e.emp_id));   // active และยังไม่สิ้นสุดการทำงาน
    const att = (todayR.data || []).filter(a => !branch || a.branch_id === branch);
    const schRows = (schR.data || []).filter(s => (!branch || s.branch_id === branch) && activeSet.has(s.emp_id));   // ตัดกะของพนักงานที่ปิดใช้งานออก
    const checkedIn = new Set(att.filter(a => a.check_in).map(a => a.emp_id));
    const onleave = new Set((lvApprR.data || []).filter(l => d >= l.start_date && d <= (l.end_date || l.start_date)).map(l => l.emp_id));

    const pending_leaves = (lvR.data || []).filter(l => !branch || empBranch[l.emp_id] === branch).map(l => ({
      leave_id: l.leave_id, emp_id: l.emp_id, emp_name: (l.employees && l.employees.name) || l.emp_id,
      start_date: l.start_date, end_date: l.end_date, type: l.type, reason: l.reason,
      days: daysBetween(l.start_date, l.end_date || l.start_date),
    }));
    // เวลาปัจจุบัน (Asia/Bangkok) + ตารางเวลากะ
    const nowHM = new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(11, 16);
    const shiftStart = {}, shiftEnd = {}, shiftName = {};
    (shR.data || []).forEach(s => { shiftStart[s.shift_id] = String(s.start_time || '').slice(0, 5); shiftEnd[s.shift_id] = String(s.end_time || '').slice(0, 5); shiftName[s.shift_id] = s.name; });
    // เตือน "ยังไม่กดออก" เฉพาะคนที่เลยเวลาเลิกกะ + ผ่อนผันแล้ว (ไม่ใช่ทันทีหลังเช็กอิน)
    const coGrace = await getSettingNum('checkout_grace_min', 15);
    const nowMin = hmToMin(nowHM);
    // ยึด "กะปัจจุบันจากตารางเวร" (รองรับ HR เปลี่ยนกะหลังเช็กอิน + ควบกะ) — ไม่ใช้กะที่ค้างในแถวลงเวลา
    let qSchOv = sb().from('schedules').select('emp_id,shift_id,work_date').gte('work_date', addDays(d, -1)).lte('work_date', d);
    if (branch) qSchOv = qSchOv.eq('branch_id', branch);
    const schByED = {};
    ((await qSchOv).data || []).forEach(s => { if (s.shift_id) (schByED[s.emp_id + '|' + s.work_date] = schByED[s.emp_id + '|' + s.work_date] || []).push(s.shift_id); });
    const effEndN = (empId, wd, snapShift) => {
      const sids = (schByED[empId + '|' + wd] && schByED[empId + '|' + wd].length) ? schByED[empId + '|' + wd] : [snapShift];
      let best = null, bestMs = -Infinity;
      for (const sid of sids) {
        const en = shiftEnd[sid]; if (!en) continue;
        const st = shiftStart[sid]; const overnight = !!st && en <= st;
        const endDate = overnight ? addDays(wd, 1) : wd;
        const ms = new Date(endDate + 'T' + en + ':00+07:00').getTime();
        if (ms > bestMs) { bestMs = ms; best = { en, endDate }; }
      }
      return best;
    };
    const isOverdueN = (empId, wd, snapShift) => {
      const e = effEndN(empId, wd, snapShift); if (!e) return false;
      if (e.endDate < today) return true;
      if (e.endDate === today) { const thr = hmToMin(e.en) + coGrace; return thr < 1440 && nowMin >= thr; }
      return false;
    };
    // รวมกะข้ามคืน: ดึงแถวที่ยังเปิดค้างจากเมื่อวาน (กะดึกเลิกเช้าวันถัดไป)
    let qYestOpen = sb().from('attendance').select('emp_id,shift_id,branch_id,check_in,check_out,extend_until').eq('work_date', addDays(d, -1)).not('check_in', 'is', null).is('check_out', null);
    if (branch) qYestOpen = qYestOpen.eq('branch_id', branch);
    const yestOpen = (await qYestOpen).data || [];
    const ncoRows = att.filter(a => a.check_in && !a.check_out).map(a => ({ ...a, work_date: d }))
      .concat(yestOpen.map(a => ({ ...a, work_date: addDays(d, -1) })));
    const not_checked_out = ncoRows.filter(a => {
      if (a.extend_until && new Date(a.extend_until).getTime() > Date.now()) return false;   // ประกาศควบกะต่อ → ยังไม่ถือว่าลืม
      return isOverdueN(a.emp_id, a.work_date, a.shift_id);
    }).map(a => { const e = effEndN(a.emp_id, a.work_date, a.shift_id); return { emp_id: a.emp_id, emp_name: empName[a.emp_id] || a.emp_id, check_in: fmtTime(a.check_in), shift_name: shiftName[a.shift_id] || '', end_time: (e ? e.en : (shiftEnd[a.shift_id] || '')) }; });
    const late_today = att.filter(a => a.late_min > 0)
      .map(a => ({ emp_id: a.emp_id, emp_name: empName[a.emp_id] || a.emp_id, late_min: a.late_min }));
    // เตือน "ขาด/ยังไม่มา" เฉพาะกะที่ถึงเวลาเข้างานแล้วเท่านั้น (ไม่ใช่ตอนเพิ่งจัดเวร)
    const absent_roster = (schRows).filter(s => {
      if (checkedIn.has(s.emp_id) || onleave.has(s.emp_id)) return false;
      const st = shiftStart[s.shift_id];
      if (!st) return false;            // ไม่มีเวลากะ = ยังไม่เตือน
      return isPast || nowHM >= st;     // วันย้อนหลัง = ถือว่าถึงเวลาแล้วทั้งหมด · วันนี้ = เฉพาะกะที่ถึงเวลาเข้าแล้ว
    }).map(s => ({ emp_id: s.emp_id, emp_name: empName[s.emp_id] || s.emp_id, shift_id: s.shift_id, shift_name: shiftName[s.shift_id] || s.shift_id, start_time: shiftStart[s.shift_id] }));

    const pending_profiles = (subR.data || []).filter(s => !branch || empBranch[s.emp_id] === branch).map(s => ({ id: s.id, emp_id: s.emp_id, name: s.name || s.emp_id }));
    // พนักงานตอบข้อเสนอแนะเพิ่มเติมการลาแล้ว (รอ HR ปรับกะ+อนุมัติ)
    const { data: lrData } = await sb().from('leaves')
      .select('leave_id,emp_id,type,start_date,end_date,response,response_msg,proposal_msg,response_at')
      .eq('status', 'proposed').not('response', 'is', null).order('response_at', { ascending: false });
    const leave_responses = (lrData || []).filter(l => !branch || empBranch[l.emp_id] === branch).map(l => ({
      leave_id: l.leave_id, emp_id: l.emp_id, emp_name: empName[l.emp_id] || l.emp_id, type: l.type,
      start_date: l.start_date, end_date: l.end_date, response: l.response, response_msg: l.response_msg, proposal_msg: l.proposal_msg,
    }));
    // ใบสมัครงานใหม่ (กันตารางยังไม่ถูกสร้าง)
    let new_applicants = [];
    try {
      let aq = sb().from('applicants').select('id,full_name,position,branch_id,created_at').eq('status', 'new');
      if (await apHasTrash()) aq = aq.is('deleted_at', null);
      const { data: appR } = await aq.order('created_at', { ascending: false }).limit(30);
      new_applicants = (appR || []).filter(a => !branch || a.branch_id === branch).map(a => ({ id: a.id, full_name: a.full_name, position: a.position || '', created_at: a.created_at }));
    } catch (e) { /* ตาราง applicants ยังไม่มี */ }
    return {
      ok: true, pending_leaves, not_checked_out, late_today, absent_roster, pending_profiles, leave_responses, new_applicants,
      counts: { pending_leaves: pending_leaves.length, not_checked_out: not_checked_out.length, late_today: late_today.length, absent_roster: absent_roster.length, pending_profiles: pending_profiles.length, leave_responses: leave_responses.length, new_applicants: new_applicants.length },
    };
  }

  // ---------- ประวัติแจ้งเตือน (push ที่ส่งแล้ว + ประกาศที่ HR เขียนเอง) ----------
  async function hrNotifyHistory() {
    const [sentR, annR, empR] = await Promise.all([
      sb().from('notify_sent').select('*').order('sent_at', { ascending: false }).limit(200),
      sb().from('announcements').select('*').order('created_at', { ascending: false }).limit(100),
      sb().from('employees').select('emp_id,name,nickname'),
    ]);
    const nm = {}; (empR.data || []).forEach(e => { nm[e.emp_id] = e.nickname || e.name; });
    const TYPES = {
      nocheckout: { label: 'ลืมกดออก', color: '#0ea5e9' },
      late: { label: 'มาสาย', color: '#ea580c' },
      absent: { label: 'ขาด/ยังไม่มา', color: '#b91c1c' },
      leave: { label: 'ใบลาใหม่', color: '#16a34a' },
      profile: { label: 'ข้อมูลรอตรวจ', color: '#7c3aed' },
      ho: { label: 'ส่ง/รับผลัด', color: '#0891b2' },
    };
    const events = (sentR.data || []).map(s => {
      const parts = String(s.event_key || '').split(':');
      const t = TYPES[parts[0]] || { label: parts[0] || 'แจ้งเตือน', color: '#64748b' };
      // นามคน: รูปแบบ type:emp:date(:shift) → parts[1] เป็น emp_id
      const empId = (['nocheckout', 'late', 'absent'].includes(parts[0])) ? parts[1] : '';
      return {
        kind: 'push', type: parts[0], label: t.label, color: t.color,
        who: empId ? (nm[empId] || empId) : '', at: s.sent_at, key: s.event_key,
      };
    });
    const announces = (annR.data || []).map(a => ({
      kind: 'announce', id: a.id, label: 'ประกาศถึงพนักงาน',
      color: a.level === 'urgent' ? '#dc2626' : (a.level === 'warn' ? '#d97706' : '#2563eb'),
      level: a.level, message: a.message, active: a.active, expire_date: a.expire_date,
      at: a.created_at, created_by: a.created_by,
    }));
    const all = events.concat(announces).sort((x, y) => (y.at || '') < (x.at || '') ? -1 : 1);
    return { ok: true, items: all, announcements: announces };
  }

  async function hrAnnounceSave(d) {
    d = d || {};
    const kind = (d.kind === 'image') ? 'image' : 'text';
    const editId = d.id || null;                       // ★ มี id = แก้ไขประกาศเดิม

    // เขียนลงตาราง: มี id → update · ไม่มี → insert
    const _write = async (row) => {
      if (editId) {
        const { error } = await sb().from('announcements').update(row).eq('id', editId);
        if (error) throw error;
        // แก้เนื้อหาแล้วอยากให้ทุกคนกดรับทราบใหม่ → ล้างประวัติรับทราบของประกาศนี้
        if (d.reset_acks) { try { await sb().from('announcement_acks').delete().eq('ann_id', editId); } catch (_e) { /* ข้าม */ } }
        await logAct('แก้ไขประกาศ #' + editId, null, String(row.title || row.message || '').slice(0, 120));
        return { ok: true, id: editId, updated: true, reset_acks: !!d.reset_acks };
      }
      const { data, error } = await sb().from('announcements').insert(row).select('id').single();
      if (error) throw error;
      return { ok: true, id: data ? data.id : null };
    };

    // ---------- ประกาศแบบรูปภาพ (สไลด์) ----------
    if (kind === 'image') {
      const raw = Array.isArray(d.images) ? d.images.filter(Boolean).slice(0, 8) : [];
      if (!raw.length) return { ok: false, error: 'ต้องแนบรูปอย่างน้อย 1 รูป' };
      const title = String(d.title || '').trim();
      if (!title) return { ok: false, error: 'ต้องมีหัวข้อ (ใช้ในแจ้งเตือน และให้นิดาอ่านได้)' };
      const urls = await _uploadMany('announce', raw);   // data URL → storage · URL เดิมส่งผ่านตรง
      if (!urls.length) return { ok: false, error: 'อัปโหลดรูปไม่สำเร็จ' };
      const row = {
        kind: 'image',
        title,
        message: String(d.message || title).trim(),
        images: urls,
        level: 'info',
        priority: 'normal',                              // รูปภาพไม่บังคับรับทราบ
        branch_ids: (Array.isArray(d.branch_ids) && d.branch_ids.length) ? d.branch_ids.map(String) : null,
        expire_date: d.expire_date || null,
        active: true,
        created_by: 'HR'
      };
      const r = await _write(row);
      return { ...r, images: urls.length };
    }

    // ---------- ประกาศแบบข้อความ ----------
    if (!d.message || !d.message.trim()) return { ok: false, error: 'ต้องมีข้อความ' };

    // กันโพสต์ซ้ำ — ถ้ามีประกาศข้อความเดียวกันแสดงอยู่แล้ว (ยัง active + ไม่หมดอายุ) ไม่ให้ซ้ำ
    if (!d.allow_dup) {
      const todayD = bkkToday();
      const { data: dup } = await sb().from('announcements')
        .select('id,message,expire_date,kind')
        .eq('active', true).eq('kind', 'text').limit(200);
      const same = (dup || []).find(a =>
        String(a.id) !== String(editId || '') &&                    // ★ ตอนแก้ไข ไม่นับใบตัวเอง
        String(a.message || '').trim() === d.message.trim() &&
        (!a.expire_date || String(a.expire_date) >= todayD)
      );
      if (same) return { ok: false, error: 'มีประกาศข้อความนี้แสดงอยู่แล้ว (#' + same.id + ') — ถ้าต้องการประกาศซ้ำจริง ให้ลบ/ปิดใบเดิมก่อน' };
    }

    const prio = ['normal', 'important', 'mandatory'].includes(d.priority) ? d.priority : 'normal';
    const choices = Array.isArray(d.quiz_choices) ? d.quiz_choices.map(c => String(c || '').trim()).filter(Boolean) : [];
    if (prio === 'mandatory') {
      if (!d.quiz_q || !String(d.quiz_q).trim()) return { ok: false, error: 'ระดับ "บังคับ" ต้องมีคำถามยืนยันความเข้าใจ' };
      if (choices.length < 2) return { ok: false, error: 'ต้องมีตัวเลือกอย่างน้อย 2 ข้อ' };
      const ai = Number(d.quiz_answer);
      if (!(ai >= 0 && ai < choices.length)) return { ok: false, error: 'ต้องระบุว่าข้อไหนคือคำตอบที่ถูก' };
    }
    const row = {
      kind: 'text',
      title: (d.title || '').trim() || null,
      message: d.message.trim(),
      level: d.level || 'info',
      priority: prio,
      branch_ids: (Array.isArray(d.branch_ids) && d.branch_ids.length) ? d.branch_ids.map(String) : null,
      quiz_q: prio === 'mandatory' ? String(d.quiz_q).trim() : null,
      quiz_choices: prio === 'mandatory' ? choices : null,
      quiz_answer: prio === 'mandatory' ? Number(d.quiz_answer) : null,
      ack_deadline_h: Number(d.ack_deadline_h) > 0 ? Number(d.ack_deadline_h) : 24,
      expire_date: d.expire_date || null,
      active: true,
      created_by: 'HR'
    };
    return await _write(row);
  }
  // ดึงประกาศ 1 ใบ (ไว้เติมลงฟอร์มตอนกดแก้ไข)
  async function hrAnnounceGet(id) {
    if (!id) return { ok: false, error: 'ไม่ระบุประกาศ' };
    const { data, error } = await sb().from('announcements').select('*').eq('id', id).maybeSingle();
    if (error) throw error;
    if (!data) return { ok: false, error: 'ไม่พบประกาศนี้' };
    const { count } = await sb().from('announcement_acks').select('id', { count: 'exact', head: true }).eq('ann_id', id);
    return {
      ok: true,
      ann: {
        ...data,
        branch_ids: Array.isArray(data.branch_ids) ? data.branch_ids.map(String) : [],
        images: Array.isArray(data.images) ? data.images : [],
        quiz_choices: Array.isArray(data.quiz_choices) ? data.quiz_choices : [],
      },
      ack_count: count || 0,     // มีคนกดรับทราบไปแล้วกี่คน (ไว้เตือนตอนแก้เนื้อหา)
    };
  }
  async function hrAnnounceDelete(id) {
    const { error } = await sb().from('announcements').delete().eq('id', id);
    if (error) throw error;
    return { ok: true };
  }

  // ---------- สถานะการรับทราบประกาศ ----------
  // รายชื่อพนักงานที่ยัง "ทำงานอยู่" (ใช้เป็นตัวหารของ %)
  async function _activeEmployees() {
    const today = bkkToday();
    const { data } = await sb().from('employees').select('emp_id,name,nickname,branch_id,active,end_date').eq('active', true);
    return (data || []).filter(e => !e.end_date || String(e.end_date) >= today);
  }

  // ภาพรวมประกาศทั้งหมด + % รับทราบ
  async function hrAnnounceList() {
    const today = bkkToday();
    const [{ data: anns }, emps, { data: brs }] = await Promise.all([
      sb().from('announcements').select('*').order('created_at', { ascending: false }).limit(60),
      _activeEmployees(),
      sb().from('branches').select('branch_id,name')
    ]);
    const list = anns || [];
    if (!list.length) return { ok: true, rows: [], branches: brs || [] };

    const ids = list.map(a => a.id);
    const { data: acks } = await sb().from('announcement_acks').select('ann_id,emp_id,opened_at,acked_at').in('ann_id', ids);
    const byAnn = {};
    (acks || []).forEach(a => { (byAnn[a.ann_id] = byAnn[a.ann_id] || []).push(a); });

    const rows = list.map(a => {
      const scope = Array.isArray(a.branch_ids) ? a.branch_ids.map(String) : [];
      const targets = scope.length ? emps.filter(e => scope.includes(String(e.branch_id))) : emps;
      const rec = byAnn[a.id] || [];
      const ackedSet = new Set(rec.filter(r => r.acked_at).map(r => String(r.emp_id)));
      const openSet = new Set(rec.filter(r => r.opened_at).map(r => String(r.emp_id)));
      const total = targets.length;
      const acked = targets.filter(e => ackedSet.has(String(e.emp_id))).length;
      const opened = targets.filter(e => openSet.has(String(e.emp_id))).length;
      const expired = a.expire_date && String(a.expire_date) < today;
      return {
        id: a.id, title: a.title, message: a.message, level: a.level,
        kind: a.kind || 'text', images: Array.isArray(a.images) ? a.images : [],
        priority: a.priority || 'normal', branch_ids: scope,
        quiz_q: a.quiz_q, created_at: a.created_at, expire_date: a.expire_date,
        active: a.active !== false && !expired,
        total, acked, opened, unread: total - acked,
        pct: total ? Math.round(acked * 100 / total) : 0
      };
    });
    return { ok: true, rows, branches: brs || [] };
  }

  // เจาะรายประกาศ — ใครอ่าน ใครยังไม่อ่าน แยกตามสาขา
  async function hrAnnounceStatus(id) {
    const { data: a } = await sb().from('announcements').select('*').eq('id', id).maybeSingle();
    if (!a) return { ok: false, error: 'ไม่พบประกาศนี้' };
    const [emps, { data: brs }, { data: acks }] = await Promise.all([
      _activeEmployees(),
      sb().from('branches').select('branch_id,name'),
      sb().from('announcement_acks').select('*').eq('ann_id', id)
    ]);
    const bmap = {}; (brs || []).forEach(b => bmap[String(b.branch_id)] = b.name);
    const scope = Array.isArray(a.branch_ids) ? a.branch_ids.map(String) : [];
    const targets = scope.length ? emps.filter(e => scope.includes(String(e.branch_id))) : emps;
    const amap = {}; (acks || []).forEach(r => amap[String(r.emp_id)] = r);

    const people = targets.map(e => {
      const r = amap[String(e.emp_id)] || {};
      return {
        emp_id: e.emp_id, name: e.nickname || e.name, full_name: e.name,
        branch_id: e.branch_id, branch_name: bmap[String(e.branch_id)] || e.branch_id || '-',
        opened_at: r.opened_at || null, acked_at: r.acked_at || null,
        quiz_ok: (r.quiz_ok === undefined ? null : r.quiz_ok), quiz_tries: r.quiz_tries || 0,
        status: r.acked_at ? 'acked' : (r.opened_at ? 'opened' : 'none')
      };
    }).sort((x, y) => {
      const rank = s => s === 'none' ? 0 : (s === 'opened' ? 1 : 2);   // ค้างอยู่บนสุด
      if (rank(x.status) !== rank(y.status)) return rank(x.status) - rank(y.status);
      return String(x.branch_id).localeCompare(String(y.branch_id));
    });

    const byBranch = {};
    people.forEach(p => {
      const k = String(p.branch_id || '-');
      byBranch[k] = byBranch[k] || { branch_id: k, branch_name: p.branch_name, total: 0, acked: 0, opened: 0, pending: [] };
      byBranch[k].total++;
      if (p.status === 'acked') byBranch[k].acked++;
      else { byBranch[k].pending.push(p.name); if (p.status === 'opened') byBranch[k].opened++; }
    });
    const branches = Object.values(byBranch).map(b => ({ ...b, pct: b.total ? Math.round(b.acked * 100 / b.total) : 0 }))
      .sort((x, y) => x.pct - y.pct);

    const total = people.length, acked = people.filter(p => p.status === 'acked').length;
    return {
      ok: true,
      ann: { id: a.id, title: a.title, message: a.message, kind: a.kind || 'text', images: Array.isArray(a.images) ? a.images : [], priority: a.priority || 'normal', level: a.level, created_at: a.created_at, expire_date: a.expire_date, quiz_q: a.quiz_q },
      summary: { total, acked, unread: total - acked, pct: total ? Math.round(acked * 100 / total) : 0 },
      branches, people
    };
  }

  // ปิด/เปิดประกาศ
  async function hrAnnounceToggle(d) {
    const { error } = await sb().from('announcements').update({ active: !!d.active }).eq('id', d.id);
    if (error) throw error;
    return { ok: true };
  }

  // ---------- PROFILE SUBMISSIONS (ข้อมูลพนักงานกรอกเอง — รอตรวจ) ----------
  async function hrSubmissionList() {
    const { data, error } = await sb().from('profile_submissions')
      .select('*, employees(name)').eq('status', 'pending').order('submitted_at', { ascending: false });
    if (error) throw error;
    return { ok: true, rows: (data || []).map(s => ({ ...s, current_name: (s.employees && s.employees.name) || s.emp_id })) };
  }
  async function hrSubmissionApprove(id) {
    const { data: s, error } = await sb().from('profile_submissions').select('*').eq('id', id).maybeSingle();
    if (error) throw error;
    if (!s) return { ok: false, error: 'ไม่พบรายการ' };
    const upd = {};
    ['name', 'nickname', 'phone', 'email', 'address', 'emergency_name', 'emergency_phone', 'bank_name', 'bank_account', 'id_card', 'photo_url', 'idcard_url', 'bankbook_url', 'house_url', 'edu_url']
      .forEach(k => { if (s[k] != null && s[k] !== '') upd[k] = s[k]; });
    if (Object.keys(upd).length) {
      const { error: e2 } = await sb().from('employees').update(upd).eq('emp_id', s.emp_id);
      if (e2) throw e2;
    }
    const { error: e3 } = await sb().from('profile_submissions').update({ status: 'approved' }).eq('id', id);
    if (e3) throw e3;
    await logAct('อนุมัติข้อมูล/เอกสาร', s.emp_id, 'HR อนุมัติและบันทึกข้อมูลที่พนักงานส่ง');
    return { ok: true };
  }
  async function hrSubmissionReject(id) {
    const { data: s } = await sb().from('profile_submissions').select('emp_id').eq('id', id).maybeSingle();
    const { error } = await sb().from('profile_submissions').update({ status: 'rejected' }).eq('id', id);
    if (error) throw error;
    await logAct('ปฏิเสธข้อมูล/เอกสาร', s ? s.emp_id : null, 'HR ปฏิเสธข้อมูลที่พนักงานส่ง');
    return { ok: true };
  }

  // ---------- RULE ACK STATUS (สถานะรับทราบระเบียบ) ----------
  async function hrRuleStatus() {
    const version = (typeof window !== 'undefined' && window.RULES_VERSION) ? window.RULES_VERSION : '';
    const [empsR, ackR] = await Promise.all([
      sb().from('employees').select('emp_id,name,nickname,branch_id').eq('active', true).order('emp_id'),
      sb().from('rule_acks').select('emp_id,accepted_at').eq('version', version).order('accepted_at', { ascending: false }),
    ]);
    if (empsR.error) throw empsR.error;
    const ack = {};
    (ackR.data || []).forEach(a => { if (!ack[a.emp_id]) ack[a.emp_id] = a.accepted_at; });
    const rows = (empsR.data || []).map(e => ({ emp_id: e.emp_id, name: e.name, nickname: e.nickname, branch_id: e.branch_id, accepted_at: ack[e.emp_id] || null }));
    const accepted = rows.filter(r => r.accepted_at).length;
    return { ok: true, version, rows, counts: { accepted, pending: rows.length - accepted } };
  }

  // ---------- ACTIVITY LOG (บันทึกกิจกรรมพนักงาน) ----------
  async function hrActivity() {
    const [subR, lvR, akR, atR, logR, empR] = await Promise.all([
      sb().from('profile_submissions').select('emp_id,submitted_at, employees(name)').order('submitted_at', { ascending: false }).limit(50),
      sb().from('leaves').select('emp_id,type,start_date,end_date,created_at, employees(name)').order('created_at', { ascending: false }).limit(50),
      sb().from('rule_acks').select('emp_id,version,accepted_at, employees(name)').order('accepted_at', { ascending: false }).limit(50),
      sb().from('attendance').select('emp_id,branch_id,check_in,check_out, employees(name), branches(name)').not('check_in', 'is', null).order('check_in', { ascending: false }).limit(50),
      sb().from('activity_log').select('*').order('at', { ascending: false }).limit(100),
      sb().from('employees').select('emp_id,name'),
    ]);
    const nm = o => (o && o.employees && o.employees.name) || o.emp_id;
    const empMap = {}; (empR.data || []).forEach(e => { empMap[e.emp_id] = e.name; });
    const ev = [];
    // เหตุการณ์ "ที่พนักงานสร้าง" (ตามเวลาที่สร้างจริง)
    (subR.data || []).forEach(s => ev.push({ when: s.submitted_at, type: 'ส่งข้อมูล/เอกสาร', icon: '📄', emp: nm(s), emp_id: s.emp_id, detail: 'พนักงานส่งข้อมูล/เอกสารเข้าระบบ', actor: s.emp_id }));
    (lvR.data || []).forEach(l => ev.push({ when: l.created_at, type: 'ยื่นคำขอลา', icon: '📝', emp: nm(l), emp_id: l.emp_id, detail: (l.type || 'ลา') + ' ' + l.start_date + (l.end_date && l.end_date !== l.start_date ? (' – ' + l.end_date) : ''), actor: l.emp_id }));
    (akR.data || []).forEach(a => ev.push({ when: a.accepted_at, type: 'ยอมรับระเบียบ', icon: '✅', emp: nm(a), emp_id: a.emp_id, detail: 'ยอมรับระเบียบ ฉบับ ' + a.version, actor: a.emp_id }));
    (atR.data || []).forEach(a => ev.push({ when: a.check_in, type: 'ลงเวลา', icon: '⏰', emp: nm(a), emp_id: a.emp_id, detail: 'เข้า ' + fmtTime(a.check_in) + (a.check_out ? (' · ออก ' + fmtTime(a.check_out)) : '') + ' @ ' + ((a.branches && a.branches.name) || a.branch_id || ''), actor: a.emp_id }));
    // เหตุการณ์ "HR ดำเนินการ" (จาก activity_log ตามเวลาที่ทำจริง)
    (logR.data || []).forEach(l => {
      const st = (l.action || '').indexOf('ปฏิเสธ') >= 0 || (l.action || '').indexOf('ลบ') >= 0 ? 'rejected'
        : (l.action || '').indexOf('อนุมัติ') >= 0 ? 'approved' : '';
      ev.push({ when: l.at, type: l.action, icon: '🗂️', emp: (l.emp_id ? (empMap[l.emp_id] || l.emp_id) : '—'), emp_id: l.emp_id || '', detail: (l.detail || '') + (l.actor ? ' · โดย ' + l.actor : ''), status: st, actor: l.actor || 'HR' });
    });
    ev.sort((a, b) => String(b.when || '').localeCompare(String(a.when || '')));
    return { ok: true, rows: ev.slice(0, 150) };
  }

  // ============================================================
  // SCORE SYSTEM — ระบบคะแนนวินัยรายเดือน (รอบ 21–20)
  // ============================================================
  // which: current | previous | prev2 | prev3   · range: {start,end} (กำหนดเอง)
  // ให้รอบตรงกับหน้าวินัยได้ (เดิมรองรับแค่ current/previous → เทียบกันไม่ได้)
  async function hrScoreGet(which, range) {
    const cyc = (range && range.start && range.end)
      ? { start: range.start, end: range.end, startStr: range.start, endStr: range.end }
      : cycleRange(cycleBack(which));
    const today = bkkToday();
    const endEff = cyc.end < today ? cyc.end : today;
    const [cfgR, rulesR, bandsR, empsR, attR, schR, lvR, evR, shR] = await Promise.all([
      sb().from('score_config').select('*').eq('id', 1).maybeSingle(),
      sb().from('score_rules').select('*').order('sort'),
      sb().from('score_bands').select('*').order('sort'),
      // ★ 21 ก.ย. 69 — เอาคนที่ปิดใช้งานแล้วแต่ยังทำงานอยู่ในรอบนี้ด้วย (ลาออกกลางรอบ)
      //   เดิม .eq('active', true) → คนลาออกหายจากคะแนน → หน้าเงินเดือน HR ได้เบี้ยวินัย 0 / สถิติว่าง ทั้งที่รอบนั้นยังต้องจ่าย
      //   (หน้าคะแนน/วินัยซ่อนคนที่ ended อยู่แล้ว ไม่รก)
      sb().from('employees').select('emp_id,name,nickname,photo_url,branch_id,start_date,end_date,is_manager,active').or('end_date.is.null,end_date.gte.' + cyc.start).or('start_date.is.null,start_date.lte.' + cyc.end),
      fetchPaged(() => sb().from('attendance').select('emp_id,work_date,check_in,check_out,late_min,day_value,shift_id' + _LEG).gte('work_date', cyc.start).lte('work_date', endEff).order('id')).then(d => ({ data: d })),
      fetchPaged(() => sb().from('schedules').select('emp_id,work_date,shift_id,note').gte('work_date', cyc.start).lte('work_date', endEff).order('id')).then(d => ({ data: d })),   // ★ note ไว้กรองเวรเฉพาะกิจ
      sb().from('leaves').select('emp_id,start_date,end_date,status').eq('status', 'approved').lte('start_date', cyc.end).gte('end_date', cyc.start),
      sb().from('score_events').select('*').gte('event_date', cyc.start).lte('event_date', cyc.end),
      sb().from('shifts').select('shift_id,day_value,start_time,end_time'),
    ]);
    if (empsR.error) throw empsR.error;
    const start = (cfgR.data && cfgR.data.start_score != null) ? Number(cfgR.data.start_score) : 100;   // ★ != null เหมือนฝั่ง supabase.js
    const rules = rulesR.data || [];
    const bands = (bandsR.data || []).slice().sort((a, b) => b.min_score - a.min_score);
    const ruleByKind = {};
    rules.forEach(r => { if (r.enabled !== false) ruleByKind[r.kind] = r; });
    const att = attR.data || [], leaves = lvR.data || [], events = evR.data || [];
    // ถ่วงน้ำหนักครึ่งวัน (ให้ตรงกับหน้าวินัย — เดิมหน้าคะแนนหักขาดครึ่งวันเต็มจำนวน)
    const dvMap = {}; (shR.data || []).forEach(s => { dvMap[s.shift_id] = s.day_value != null ? Number(s.day_value) : 1; });
    const dvOf = sid => (dvMap[sid] != null ? dvMap[sid] : 1);
    const schByEmp = {};
    // ★ แก้ 15 ก.ย. 69 — แถวตารางเวรที่ shift_id ว่าง = "วันหยุด" ต้องไม่นับเป็นวันที่ควรมาทำงาน
    //   (hrDiscipline กรองถูกอยู่แล้ว แต่ hrScoreGet ไม่กรอง → ขาดงานปลอม ตัดเบี้ยขยัน+โบนัส)
    // ★ 20 ก.ย. 69 — และตัดเวร "เพิ่มเข้ากะเฉพาะกิจ" ที่ไม่มีคนมาลงเวลาออกด้วย (ดูคำอธิบายหัวไฟล์)
    //   ตรงนี้กระทบคะแนน → ระดับวินัย → เบี้ยขยัน/โบนัส โดยตรง
    const _schOkSC = dropPhantomAdhoc(schR.data, workedKeySet(att));
    _schOkSC.forEach(s => { if (s.shift_id) { (schByEmp[s.emp_id] || (schByEmp[s.emp_id] = {}))[s.work_date] = s.shift_id; } });
    const bandFor = (sc) => bands.find(b => sc >= b.min_score && sc <= b.max_score) || null;
    // ★ เกณฑ์วันทำงานขั้นต่ำต่อรอบ — ไม่ถึง = หักคะแนน (ที่นี่) + ตัดเบี้ยวินัย (หน้าเงินเดือน) · 0 = ปิด
    const minWD = await getSettingNum('min_work_days', 0);
    const minWDpen = await getSettingNum('min_work_days_penalty', 0);
    const _hrMapSC = shiftHoursMap(shR.data);            // ★ ชั่วโมงต่อกะ (เช็กควบกะจริง 75%)
    const _schOkByEmpSC = groupByEmp(_schOkSC);         // ★ ตารางเวรที่กรองเฉพาะกิจแล้ว แยกรายคน

    const _workedSC = new Set(att.filter(a => a.check_in).map(a => a.emp_id));
    const employees = (empsR.data || []).filter(e => e.active !== false || e.end_date || _workedSC.has(e.emp_id)).map(e => {
      const myAtt = att.filter(a => a.emp_id === e.emp_id && a.check_in);
      const myLeaves = leaves.filter(l => l.emp_id === e.emp_id);
      const onLeave = d => myLeaves.some(l => d >= l.start_date && d <= (l.end_date || l.start_date));
      const items = [];
      let autoDeduct = 0;
      // มาสาย (แยกช่วง)
      const tiers = [
        { kind: 'auto_late_1_10',   test: m => m >= 1 && m <= 10 },
        { kind: 'auto_late_11_30',  test: m => m >= 11 && m <= 30 },
        { kind: 'auto_late_30plus', test: m => m > 30 },
      ];
      let late_count = 0, late_total = 0;
      // ★ 22 ต.ค. 69 — คิดสายรายกะ ไม่ใช่รายวัน เพราะควบกะอยู่แถวเดียวกันได้ 2 กะ
      const myLate = [];
      myAtt.forEach(a => { myLate.push(a.late_min || 0); if (a.check_in2) myLate.push(a.late_min2 || 0); });
      tiers.forEach(t => {
        const r = ruleByKind[t.kind]; if (!r) return;
        const hits = myLate.filter(m => t.test(m));
        if (hits.length) { const sum = r.points * hits.length; autoDeduct += sum; items.push({ label: r.label, count: hits.length, points: sum, source: 'auto' }); }
      });
      myLate.forEach(m => { if (m > 0) { late_count++; late_total += m; } });

      // ขาดและไม่แจ้ง (จัดเวรไว้ + ผ่านไปแล้ว + ไม่มา + ไม่ลา) — ถ่วง day_value เหมือนหน้าวินัย
      const ra = ruleByKind['auto_absent_no_notify'];
      const mySchedMap = schByEmp[e.emp_id] || {};
      const workedSet = new Set(myAtt.map(a => a.work_date));
      // ★ 17 ก.ย. 69 — ไม่หักคะแนน "ขาดงาน" จากเวรที่อยู่นอกช่วงการเป็นพนักงาน
      //   ตรงนี้กระทบเงิน (เบี้ยขยัน/โบนัส) ต้องกันทั้งก่อนวันเริ่มงานและหลังวันสิ้นสุด
      const absDays = Object.keys(mySchedMap).filter(d => d < today && !workedSet.has(d) && !onLeave(d)
        && (!e.start_date || d >= e.start_date) && (!e.end_date || d <= e.end_date));
      const absWeighted = Math.round(absDays.reduce((s, d) => s + dvOf(mySchedMap[d]), 0) * 10) / 10;
      if (ra && absWeighted > 0) {
        const sum = Math.round(ra.points * absWeighted);
        autoDeduct += sum;
        items.push({ label: ra.label, count: absWeighted, points: sum, source: 'auto' });
      }

      // ★ วันทำงานไม่ถึงเกณฑ์ขั้นต่ำ → หักคะแนน (เครดิตควบตามตารางเวร ให้ตรงกับหน้าเงินเดือน)
      // ★ 21 ก.ย. 69 — ใช้กติกาเดียวกับเงินเดือน HR (workDaysFor) · เดิม "ตาราง > สแกน" ก็เติมให้ทันทีโดยไม่เช็ก ≥2 กะ
      //   จึงไปทับครึ่งวันที่ HR ปรับไว้ (ข้าวตัง 25/08 → หน้าคะแนน 26.0 แต่เงินเดือน 25.5)
      const days_worked = workDaysFor(myAtt, _schOkByEmpSC[e.emp_id], dvOf, _hrMapSC, !!e.is_manager).total;
      const below_min = minWD > 0 && days_worked < minWD;
      if (below_min && minWDpen > 0) { const pts = -Math.abs(minWDpen); autoDeduct += pts; items.push({ label: 'วันทำงานไม่ถึงเกณฑ์ (' + days_worked + '/' + minWD + ' วัน)', count: 1, points: pts, source: 'auto' }); }

      // เหตุการณ์ที่ HR เพิ่มเอง
      const myEv = events.filter(ev => ev.emp_id === e.emp_id);
      let manualDeduct = 0;
      myEv.forEach(ev => { manualDeduct += ev.points; items.push({ label: ev.label || '(เหตุการณ์)', count: 1, points: ev.points, source: 'manual', date: ev.event_date, note: ev.note, id: ev.id }); });

      // ★ แก้ 15 ก.ย. 69 — เดิม clamp แค่ขอบล่าง คะแนนเกิน 100 จะหาแบนด์ไม่เจอ
    //   ทำให้คนที่ถูก "บวกคะแนนความดี" เสียโบนัสวินัยทั้งก้อน
    let score = Math.min(start, start + autoDeduct + manualDeduct);
      if (score < 0) score = 0;
      const band = bandFor(score);
      return {
        emp_id: e.emp_id, emp_name: e.name, nickname: e.nickname || '', photo_url: e.photo_url || '', branch_id: e.branch_id || '',
        start, score, auto_deduct: autoDeduct, manual_deduct: manualDeduct, total_deduct: autoDeduct + manualDeduct,
        items,
        late_count, late_total, absent_count: absWeighted,     // สแนปช็อตตัวเลขหลักฐาน (ใช้ตอนออกใบเตือน)
        days_worked, min_work_days: minWD, below_min,           // วันทำงาน + เกณฑ์ขั้นต่ำ + ไม่ถึงเกณฑ์
        ended: !!(e.end_date && String(e.end_date) < today),    // สิ้นสุดการทำงานแล้ว (ไว้ซ่อนจากหน้าคะแนน/วินัย)
        band_label: band ? band.label : '', band_color: band ? band.color : '#475569',
        bonus: band && band.bonus_amount ? band.bonus_amount : 0,
        warn_level: band ? band.warn_level : null, warn_name: band ? band.warn_name : null,
        action_type: band ? (band.action_type || null) : null,   // verbal | written | warning | null
      };
    }).sort((a, b) => a.score - b.score);

    // ★ ผนวกสถานะ "เคสพิจารณาเลิกจ้าง" ให้หน้าคะแนนเห็นด้วย (คนที่ผ่านมติแล้วจะไม่ถูกเร่งออกใบเตือนซ้ำ)
    try {
      const { data: tcs } = await sb().from('termination_cases')
        .select('id,case_no,emp_id,status,decision,closed_at,opened_at')
        .neq('status', 'cancelled').order('opened_at', { ascending: false });
      const DEC = { terminate_proposed: 'เห็นควรเสนอเลิกจ้าง', not_terminate: 'ไม่เห็นควรเลิกจ้าง', probation: 'ให้โอกาส / คุมประพฤติ', transfer: 'ย้ายสาขา/หน้าที่', training: 'อบรมแก้ไข' };
      const tmap = {}; (tcs || []).forEach(c => { if (!tmap[c.emp_id]) tmap[c.emp_id] = c; });
      employees.forEach(e => {
        const c = tmap[e.emp_id];
        e.term_case = c ? {
          id: c.id, case_no: c.case_no, status: c.status,
          closed: c.status === 'closed',
          decision: c.decision || null,
          decision_label: c.decision ? (DEC[c.decision] || c.decision) : '',
        } : null;
      });
    } catch (_e) { /* ยังไม่ได้รัน termination.sql ก็ข้าม */ }

    return { ok: true, cycle: cyc, start_score: start, bands: bandsR.data || [], employees };
  }

  async function hrScoreConfigGet() {
    const [cfgR, rulesR, bandsR] = await Promise.all([
      sb().from('score_config').select('*').eq('id', 1).maybeSingle(),
      sb().from('score_rules').select('*').order('sort'),
      sb().from('score_bands').select('*').order('sort'),
    ]);
    return { ok: true, start_score: (cfgR.data && cfgR.data.start_score) || 100, rules: rulesR.data || [], bands: bandsR.data || [] };
  }
  async function hrScoreConfigSave(d) {
    const s = parseInt(d.start_score);
    const { error } = await sb().from('score_config').upsert({ id: 1, start_score: (isFinite(s) && s > 0) ? s : 100 }, { onConflict: 'id' });
    if (error) throw error;
    await logAct('แก้ไขคะแนนเริ่มต้น', null, 'คะแนนเริ่มเดือน = ' + (isFinite(s) ? s : 100));
    return { ok: true };
  }
  async function hrScoreRulesSave(data) {
    if (!Array.isArray(data) || !data.length) return { ok: false, error: 'ไม่มีข้อมูลกฎ' };
    const rows = data.map(r => ({
      rule_key: r.rule_key, label: r.label, kind: r.kind,
      points: Number(r.points) || 0,
      range_min: (r.range_min === '' || r.range_min == null) ? null : Number(r.range_min),
      enabled: r.enabled !== false, sort: Number(r.sort) || 0,
    }));
    const { error } = await sb().from('score_rules').upsert(rows, { onConflict: 'rule_key' });
    if (error) throw error;
    await logAct('แก้ไขกฎคะแนนวินัย', null, 'อัปเดต ' + rows.length + ' กฎ');
    return { ok: true };
  }
  async function hrScoreRuleDelete(rule_key) {
    if (!rule_key) return { ok: false, error: 'ไม่ระบุกฎ' };
    const { data: r } = await sb().from('score_rules').select('kind,label').eq('rule_key', rule_key).maybeSingle();
    if (!r) return { ok: false, error: 'ไม่พบกฎนี้' };
    if (r.kind !== 'manual') return { ok: false, error: 'ลบได้เฉพาะกฎ manual (กฎ auto ระบบต้องใช้)' };
    const { error } = await sb().from('score_rules').delete().eq('rule_key', rule_key);
    if (error) throw error;
    await logAct('ลบกฎคะแนนวินัย', null, r.label || rule_key);
    return { ok: true };
  }
  async function hrScoreBandsSave(data) {
    if (!Array.isArray(data) || !data.length) return { ok: false, error: 'ไม่มีข้อมูลแถบ' };
    const rows = data.map(b => ({
      id: b.id, min_score: Number(b.min_score), max_score: Number(b.max_score),
      label: b.label, bonus_amount: (b.bonus_amount === '' || b.bonus_amount == null) ? 0 : Number(b.bonus_amount),
      warn_level: (b.warn_level === '' || b.warn_level == null) ? null : Number(b.warn_level),
      warn_name: b.warn_name || null, color: b.color || '#475569', sort: Number(b.sort) || 0,
      action_type: (b.action_type === '' || b.action_type == null) ? null : String(b.action_type),   // null | verbal | written | warning
    }));
    const { error } = await sb().from('score_bands').upsert(rows, { onConflict: 'id' });
    if (error) throw error;
    await logAct('แก้ไขแถบผลคะแนน', null, 'อัปเดต ' + rows.length + ' แถบ');
    return { ok: true };
  }
  // ---------- บวกคะแนนให้พนักงาน (ผลงานดี) ----------
  // ต่างจาก hrScoreEventAdd ตรงที่ "คะแนนเป็นบวก" และไม่ต้องผูกกับ score_rules
  async function hrScoreBonusAdd(d) {
    d = d || {};
    if (!d.emp_id) return { ok: false, error: 'ไม่ระบุพนักงาน' };
    let points = Math.abs(Number(d.points) || 0);
    if (!points) return { ok: false, error: 'ต้องระบุคะแนนที่จะบวก' };
    const cap = await getSettingNum('score_bonus_max', 20);       // เพดานต่อครั้ง (ตั้งค่าได้)
    if (points > cap) points = cap;
    if (!d.reason || !String(d.reason).trim()) return { ok: false, error: 'ต้องระบุเหตุผลที่บวกคะแนน' };

    const { data: emp } = await sb().from('employees').select('emp_id,name').eq('emp_id', String(d.emp_id)).maybeSingle();
    if (!emp) return { ok: false, error: 'ไม่พบพนักงานรหัสนี้' };

    const label = String(d.label || 'ผลงานดี (บวกคะแนน)').slice(0, 80);
    const { error } = await sb().from('score_events').insert({
      emp_id: emp.emp_id,
      event_date: d.event_date || bkkToday(),
      rule_key: 'bonus_performance',
      label,
      points,                                   // ★ บวก
      note: String(d.reason).trim().slice(0, 500),
      created_by: d.created_by || 'สำนักงาน (HR)',
    });
    if (error) throw error;

    // แจ้งพนักงานให้รู้ (โปร่งใส — คนถูกหักคะแนนก็ได้รับแจ้ง คนได้บวกก็ควรได้รับแจ้ง)
    try {
      await sb().from('emp_notifications').insert({
        emp_id: emp.emp_id, kind: 'score_add',
        title: '🎉 ได้รับคะแนนเพิ่ม ' + points + ' คะแนน',
        body: label + '\n' + String(d.reason).trim().slice(0, 300),
        ref: 'bonus', created_by: d.created_by || 'สำนักงาน (HR)',
      });
    } catch (_e) { /* ข้าม */ }

    await logAct('บวกคะแนนวินัย +' + points, emp.emp_id, label + ' · ' + String(d.reason).trim().slice(0, 120));
    return { ok: true, points };
  }

  async function hrScoreEventAdd(d) {
    if (!d.emp_id || !d.rule_key) return { ok: false, error: 'ต้องระบุพนักงานและเหตุ' };
    const { data: rule } = await sb().from('score_rules').select('*').eq('rule_key', d.rule_key).maybeSingle();
    let points = Number(d.points);
    if (!isFinite(points)) points = rule ? rule.points : 0;
    if (rule) {
      const hi = rule.points, lo = rule.range_min != null ? rule.range_min : rule.points;
      const maxV = Math.max(hi, lo), minV = Math.min(hi, lo);
      if (points > maxV) points = maxV; if (points < minV) points = minV;
    }
    if (points > 0) points = -Math.abs(points);
    const row = {
      emp_id: d.emp_id, event_date: d.event_date || bkkToday(),
      rule_key: d.rule_key, label: rule ? rule.label : (d.label || 'เหตุการณ์'),
      points, note: d.note || null,
    };
    const { data: ins, error } = await sb().from('score_events').insert(row).select('id').maybeSingle();
    if (error) throw error;
    // แจ้งพนักงาน (โปร่งใส) — กล่องแจ้งเตือน emp_notifications · ผูก ref กับ id เพื่อลบได้เมื่อยกเลิก
    try {
      await sb().from('emp_notifications').insert({
        emp_id: d.emp_id, kind: 'score_deduct',
        title: 'คะแนนวินัยถูกหัก ' + Math.abs(points) + ' คะแนน',
        body: 'เหตุผล: ' + (d.note || row.label || '-') + '\nดูคะแนนรวมล่าสุดในหน้า "สถานะของฉัน"',
        ref: ins ? ('score:' + ins.id) : 'score', created_by: 'ผู้จัดการ',
      });
    } catch (e) { console.warn('emp_notify', e); }
    await logAct('ตัดคะแนนวินัย', d.emp_id, row.label + ' (' + points + ')' + (d.note ? (' · ' + d.note) : ''));
    return { ok: true };
  }
  async function hrScoreEventList(empId, which) {
    const cyc = cycleRange(which === 'previous' ? 'previous' : 'current');
    let q = sb().from('score_events').select('*').gte('event_date', cyc.start).lte('event_date', cyc.end).order('event_date', { ascending: false });
    if (empId) q = q.eq('emp_id', empId);
    const { data, error } = await q;
    if (error) throw error;
    return { ok: true, rows: data || [], cycle: cyc };
  }
  async function hrScoreEventDelete(id) {
    const { data: ev } = await sb().from('score_events').select('emp_id,label,points').eq('id', id).maybeSingle();
    const { error } = await sb().from('score_events').delete().eq('id', id);
    if (error) throw error;
    // ★ ลบแจ้งเตือนฝั่งพนักงานที่ผูกกับรายการหักคะแนนนี้ด้วย (ไม่งั้นค้างในหน้าพนักงาน)
    try {
      await sb().from('emp_notifications').delete().eq('ref', 'score:' + id);
      if (ev && ev.points != null) {
        await sb().from('emp_notifications').delete().eq('emp_id', ev.emp_id).eq('kind', 'score_deduct').eq('title', 'คะแนนวินัยถูกหัก ' + Math.abs(ev.points) + ' คะแนน');
      }
    } catch (e) { console.warn('emp_notify del', e); }
    await logAct('ลบรายการตัดคะแนน', ev ? ev.emp_id : null, ev ? (ev.label + ' (' + ev.points + ')') : '');
    return { ok: true };
  }
  async function hrScoreIssueWarnings(which) {
    // ★ ระบบวินัยใหม่ (สะสม/บันได · ต้องมีหลักฐานทุกขั้น) — เลิก "ออกใบเตือนอัตโนมัติจากคะแนน" แล้ว
    //   เพราะจะข้ามขั้นวาจา/ลายลักษณ์ และไม่มีหลักฐานแนบ · ให้ทำทีละขั้นที่หน้าวินัยแทน
    return { ok: false, error: 'ระบบวินัยแบบสะสม/บันไดไม่ออกใบเตือนอัตโนมัติจากคะแนนแล้ว — ต้องดำเนินการทีละขั้น (ตักเตือนวาจา → ลายลักษณ์อักษร → ออกใบเตือน) พร้อมแนบหลักฐานทุกขั้น ที่หน้า "วินัย" · ระบบจะเลื่อนขั้นสะสมให้เอง' };
    // (เก็บโค้ดเดิมไว้ด้านล่างเผื่อย้อน แต่ไม่ทำงานแล้ว)
    const sc = await hrScoreGet(which);
    if (!sc.ok) return sc;
    const cyc = sc.cycle;
    const { data: existing } = await sb().from('warnings').select('emp_id,level,cycle_start').eq('cycle_start', cyc.start);
    const has = new Set((existing || []).map(w => w.emp_id + '|' + w.level));
    const targets = sc.employees.filter(e => e.warn_level != null);
    let issued = 0; const failed = [];
    for (const e of targets) {
      if (has.has(e.emp_id + '|' + e.warn_level)) continue;
      // ★ ใบเตือนต้องพกตัวเลขหลักฐานไปด้วย (เดิมบันทึกเป็น 0 หมด → เอกสารใบเตือนไม่มีหลักฐาน)
      const r = await hrWarningIssue({
        emp_id: e.emp_id,
        level: e.warn_level, level_name: e.warn_name,
        cycle_start: cyc.start, cycle_end: cyc.end,
        late_count: e.late_count, late_total: e.late_total, absent_count: e.absent_count,
        score: e.score, band_label: e.band_label,
        reason: '[ระบบคะแนนวินัย] คะแนน ' + e.score + '/' + e.start + ' → ' + e.band_label
              + ' · สาย ' + (e.late_count || 0) + ' ครั้ง (' + (e.late_total || 0) + ' นาที) · ขาด ' + (e.absent_count || 0) + ' วัน',
        issued_by: 'สำนักงาน (HR) · ระบบคะแนน', source: 'score',
      }).catch(err => ({ ok: false, error: String(err && err.message || err) }));
      if (r && r.ok) { issued++; has.add(e.emp_id + '|' + e.warn_level); }
      else failed.push({ emp_id: e.emp_id, error: (r && r.error) || 'ไม่สำเร็จ' });
    }
    return { ok: true, issued, total: targets.length, failed };
  }

  // ============================================================
  // พิจารณาเลิกจ้าง (Termination Review)
  // ⚠ ระบบนี้ "เสนอเพื่อพิจารณา" เท่านั้น — ไม่เลิกจ้าง ไม่ปิดใช้งานพนักงานเอง
  //   ผลลัพธ์สุดท้าย = มติเสนอ + เอกสาร + หลักฐาน · การสั่งเลิกจ้างจริงต้องทำนอกระบบตามกฎหมายแรงงาน
  // ============================================================
  const TERM_SEV = { critical: 'ร้ายแรง', high: 'สูง', medium: 'ปานกลาง' };
  const TERM_STATUS = {
    proposed: 'เสนอเรื่อง — รอ HR ตรวจสอบ',
    hr_review: 'HR กำลังตรวจสอบ',
    decision: 'รอผู้มีอำนาจให้ความเห็น',
    closed: 'ปิดเคสแล้ว',
    cancelled: 'ยกเลิกเคส',
  };
  const TERM_DECISION = {
    terminate_proposed: 'มติ: เห็นควรเสนอเลิกจ้าง',
    not_terminate: 'มติ: ไม่เห็นควรเลิกจ้าง',
    probation: 'มติ: ให้โอกาส / คุมประพฤติ',
    transfer: 'มติ: ย้ายสาขา / เปลี่ยนหน้าที่',
    training: 'มติ: อบรมแก้ไขพฤติกรรม',
  };

  // ---------- สิทธิ์: ผจก.สาขา ทำได้แค่ "เสนอเปิดเคส" + บันทึกความเห็นเพิ่ม ----------
  //   ตรวจ PIN กับฐานข้อมูลจริง (rpc mgr_login) ไม่เชื่อค่าที่ส่งมาจากหน้าเว็บ
  async function _termActor(auth) {
    auth = auth || {};
    if (!auth.mgr_emp) return { role: 'hr', branch_id: null, name: auth.actor || 'สำนักงาน (HR)' };
    const { data } = await sb().rpc('mgr_login', { p_emp_id: String(auth.mgr_emp), p_pin: String(auth.mgr_pin || '') });
    const row = Array.isArray(data) ? data[0] : data;
    if (!row || !row.branch_id) return { role: 'invalid', branch_id: null, name: '' };
    return {
      role: 'mgr', branch_id: String(row.branch_id),
      emp_id: String(auth.mgr_emp),
      name: (row.nickname || row.name || 'ผจก.') + ' (ผจก.สาขา)',
    };
  }
  const TERM_MGR_CAN = { propose: true, note: true, view: true, review: false, decide: false, cancel: false, reopen: false, edit: false, rules: false, risk: false };

  // เกณฑ์เข้าข่ายพิจารณาเลิกจ้าง "เริ่มต้น" — ใช้เมื่อตาราง termination_rules ยังว่าง (HR ยังไม่เคยตั้งเกณฑ์)
  // ทำให้หน้าพิจารณาเลิกจ้างมีเกณฑ์ทำงานได้ทันที ไม่ต้องรอ HR ไปกดตั้งค่าก่อน
  const DEFAULT_TERM_RULES = [
    { key: 'warn_count_3',    name: 'ใบเตือนสะสมครบ 3 ใบ',                 kind: 'warning_count', params: { count: 3, months: 12 }, severity: 'critical', note: 'ครบใบเตือนสะสมตามระเบียบ → เข้าเกณฑ์พิจารณาเลิกจ้าง', enabled: true,  sort: 10 },
    { key: 'absent_streak_3', name: 'ขาดงานติดต่อกัน 3 วัน (ละทิ้งหน้าที่)', kind: 'absent_streak', params: { days: 3 },            severity: 'critical', note: 'ขาดงานติดต่อกันโดยไม่มีใบลา — ละทิ้งหน้าที่',       enabled: true,  sort: 20 },
    { key: 'absent_total_7',  name: 'ขาดงานรวมในรอบ ≥ 7 วัน',              kind: 'absent_total',  params: { days: 7 },            severity: 'high',     note: null, enabled: true,  sort: 30 },
    { key: 'score_low_15',    name: 'คะแนนวินัยตกเกณฑ์ (≤ 15)',            kind: 'score_band',    params: { max_score: 15 },      severity: 'high',     note: 'เปิดใช้เองได้จากปุ่มเกณฑ์เข้าข่าย', enabled: false, sort: 40 },
    { key: 'late_total_20',   name: 'มาสายรวมในรอบ ≥ 20 ครั้ง',            kind: 'late_total',    params: { count: 20 },          severity: 'medium',   note: 'เปิดใช้เองได้จากปุ่มเกณฑ์เข้าข่าย', enabled: false, sort: 50 },
  ];


  // ===================================================================
  // เบิกซื้อเสื้อพนักงาน (ฝั่ง ผจก./HR)                   ★ 25 ก.ย. 69
  //   pending → ผจก. นำจ่าย (แนบรูป + พนักงานเซ็นรับบนจอ) → หักเงินเดือนรอบที่นำจ่าย
  //   ไม่มีรูปหรือไม่มีลายเซ็น = นำจ่ายไม่ได้ → ไม่มีทางหักเงินโดยไม่มีหลักฐาน
  //   ราคาถูกตรึงตอนนำจ่าย (unit_price) — ขึ้นราคาทีหลังไม่ย้อนกระทบใบเก่า
  // ===================================================================
  const SHIRT_CFG_DEF = {
    id: 1, enabled: true, price_staff: 150, price_delivery: 300,
    sizes: 'S,M,L,XL,2XL,3XL', max_qty_per_order: 3,
    delivery_rider_only: true, auto_new_hire: true, auto_new_hire_qty: 1, allow_cancel: true,
  };
  const SHIRT_NAME = { staff: 'เสื้อพนักงาน', delivery: 'เสื้อ Delivery' };

  async function _shirtCfg() {
    try {
      const { data } = await sb().from('shirt_config').select('*').eq('id', 1).maybeSingle();
      return data || SHIRT_CFG_DEF;
    } catch (_e) { return SHIRT_CFG_DEF; }
  }
  function _shirtPrice(cfg, t) { return Number(t === 'delivery' ? cfg.price_delivery : cfg.price_staff) || 0; }

  async function hrShirtConfigGet(auth) {
    const me = await _termActor(auth);
    if (me.role === 'invalid') return { ok: false, error: 'สิทธิ์ไม่ถูกต้อง' };
    return { ok: true, config: await _shirtCfg(), role: me.role };
  }

  async function hrShirtConfigSave(d, auth) {
    const me = await _termActor(auth);
    if (me.role !== 'hr') return { ok: false, error: 'ตั้งค่าราคาเสื้อเป็นสิทธิ์ของสำนักงาน' };
    d = d || {};
    const num = (v, dflt) => { const n = Number(v); return isFinite(n) && n >= 0 ? n : dflt; };
    const cur = await _shirtCfg();
    const up = {
      id: 1,
      enabled: d.enabled !== false,
      price_staff: num(d.price_staff, cur.price_staff),
      price_delivery: num(d.price_delivery, cur.price_delivery),
      sizes: String(d.sizes || cur.sizes).split(',').map(x => x.trim()).filter(Boolean).join(',') || SHIRT_CFG_DEF.sizes,
      max_qty_per_order: Math.max(1, Math.round(num(d.max_qty_per_order, cur.max_qty_per_order))),
      delivery_rider_only: d.delivery_rider_only !== false,
      auto_new_hire: d.auto_new_hire !== false,
      auto_new_hire_qty: Math.max(1, Math.round(num(d.auto_new_hire_qty, cur.auto_new_hire_qty))),
      allow_cancel: d.allow_cancel !== false,
      updated_at: new Date().toISOString(), updated_by: me.name,
    };
    const { error } = await sb().from('shirt_config').upsert(up, { onConflict: 'id' });
    if (error) return { ok: false, error: /shirt_config/.test(String(error.message || '')) ? 'ยังไม่ได้รัน supabase/shirt_orders.sql' : error.message };
    await logAct('ตั้งค่าเบิกซื้อเสื้อ', null, 'พนักงาน ' + up.price_staff + ' · Delivery ' + up.price_delivery, me.name);
    return { ok: true, config: up };
  }

  // รายการใบเบิก — ผจก. เห็นเฉพาะสาขาตัวเอง · HR เห็นทุกสาขา
  async function hrShirtList(p) {
    p = p || {};
    const me = await _termActor(p);
    if (me.role === 'invalid') return { ok: false, error: 'สิทธิ์ไม่ถูกต้อง' };
    const cfg = await _shirtCfg();
    const branch = me.role === 'mgr' ? me.branch_id : (p.branch || '');
    // ★ "รอนำจ่าย" ไม่จำกัดช่วงวันเด็ดขาด (บทเรียนจากป้ายตรวจเชลฟ์ — ของค้างหลุดจอแล้วไม่มีใครตาม)
    //   ช่วงวันใช้กับประวัติที่ปิดจบแล้วเท่านั้น
    const days = (p.days === 0 || p.days === '0') ? 0 : (Number(p.days) || 90);
    const since = days > 0 ? addDays(bkkToday(), -days) : null;
    let q = sb().from('shirt_orders').select('*').order('created_at', { ascending: false }).limit(500);
    if (since) q = q.or('status.eq.pending,created_at.gte.' + since);
    if (branch) q = q.eq('branch_id', branch);
    const { data, error } = await q;
    if (error) return { ok: false, error: /shirt_orders/.test(String(error.message || '')) ? 'ยังไม่ได้รัน supabase/shirt_orders.sql' : error.message };
    const rows = data || [];
    return {
      ok: true, role: me.role, branch, config: cfg, days,
      sizes: String(cfg.sizes || '').split(',').map(x => x.trim()).filter(Boolean),
      pending: rows.filter(r => r.status === 'pending'),
      history: rows.filter(r => r.status !== 'pending'),
    };
  }

  // นำจ่าย — ผจก. ยืนยันไซส์/จำนวน + รูปหลักฐาน + ลายเซ็นพนักงาน
  async function hrShirtDeliver(d, auth) {
    d = d || {};
    const me = await _termActor(auth);
    if (me.role === 'invalid') return { ok: false, error: 'สิทธิ์ไม่ถูกต้อง' };
    if (!d.id) return { ok: false, error: 'ไม่ระบุใบเบิก' };
    const { data: r } = await sb().from('shirt_orders').select('*').eq('id', d.id).maybeSingle();
    if (!r) return { ok: false, error: 'ไม่พบใบเบิกนี้' };
    if (r.status !== 'pending') return { ok: false, error: 'ใบนี้ถูกดำเนินการไปแล้ว (' + r.status + ')' };
    if (me.role === 'mgr' && String(r.branch_id) !== String(me.branch_id)) return { ok: false, error: 'ใบนี้ไม่ใช่ของสาขาคุณ' };

    const cfg = await _shirtCfg();
    const sizes = String(cfg.sizes || '').split(',').map(x => x.trim()).filter(Boolean);
    const size = String(d.size || r.size || '').trim();
    if (!size) return { ok: false, error: 'กรุณาระบุไซส์ก่อนนำจ่าย' };
    if (sizes.length && !sizes.includes(size)) return { ok: false, error: 'ไซส์ไม่ถูกต้อง' };
    const qty = Math.max(1, Math.round(Number(d.qty != null ? d.qty : r.qty) || 1));

    const photos = (d.photos || []).filter(Boolean);
    if (!photos.length) return { ok: false, error: 'ต้องแนบรูปหลักฐานการนำจ่ายอย่างน้อย 1 รูป' };
    if (!d.signature) return { ok: false, error: 'ให้พนักงานเซ็นรับบนหน้าจอก่อนบันทึก' };
    const signName = String(d.sign_name || '').trim();
    if (signName.length < 2) return { ok: false, error: 'พิมพ์ชื่อ-สกุลผู้รับกำกับใต้ลายเซ็น' };

    const photoUrls = await _uploadMany('shirt/' + r.emp_id, photos);
    if (!photoUrls.length) return { ok: false, error: 'อัปโหลดรูปไม่สำเร็จ ลองใหม่อีกครั้ง' };
    const signUrls = await _uploadMany('shirt-sign/' + r.emp_id, [d.signature]);
    if (!signUrls.length) return { ok: false, error: 'บันทึกลายเซ็นไม่สำเร็จ ลองใหม่อีกครั้ง' };

    const unit = _shirtPrice(cfg, r.item_type);          // ★ ตรึงราคา ณ วันนำจ่าย
    const today = bkkToday();
    const upd = {
      size, qty, unit_price: unit, amount: unit * qty,
      status: 'delivered', delivered_at: new Date().toISOString(), delivered_by: me.name,
      photo_urls: photoUrls, sign_url: signUrls[0], sign_name: signName,
      cycle_month: cycleMonthOf(today),                  // รอบเงินเดือนที่วันนำจ่ายตกอยู่
      note: d.note != null ? String(d.note) : r.note,
    };
    const { error } = await sb().from('shirt_orders').update(upd).eq('id', d.id);
    if (error) return { ok: false, error: error.message };
    await logAct('นำจ่ายเสื้อพนักงาน ' + (r.order_no || ''), r.emp_id,
      SHIRT_NAME[r.item_type] + ' ไซส์ ' + size + ' × ' + qty + ' = ' + (unit * qty) + ' บาท · หักรอบ ' + upd.cycle_month, me.name);
    return { ok: true, amount: upd.amount, cycle_month: upd.cycle_month };
  }

  // ปฏิเสธ / ไม่ต้องซื้อ (เช่น พนักงานใหม่ที่มีเสื้อเดิมอยู่แล้ว) — ไม่หักเงิน
  async function hrShirtReject(d, auth) {
    d = d || {};
    const me = await _termActor(auth);
    if (me.role === 'invalid') return { ok: false, error: 'สิทธิ์ไม่ถูกต้อง' };
    if (!d.id) return { ok: false, error: 'ไม่ระบุใบเบิก' };
    const { data: r } = await sb().from('shirt_orders').select('*').eq('id', d.id).maybeSingle();
    if (!r) return { ok: false, error: 'ไม่พบใบเบิกนี้' };
    if (r.status !== 'pending') return { ok: false, error: 'ใบนี้ถูกดำเนินการไปแล้ว' };
    if (me.role === 'mgr' && String(r.branch_id) !== String(me.branch_id)) return { ok: false, error: 'ใบนี้ไม่ใช่ของสาขาคุณ' };
    const reason = String(d.reason || '').trim() || 'มีเสื้อเดิมอยู่แล้ว ไม่ต้องซื้อ';
    const { error } = await sb().from('shirt_orders').update({
      status: 'rejected', rejected_at: new Date().toISOString(), rejected_by: me.name, reject_reason: reason,
    }).eq('id', d.id);
    if (error) return { ok: false, error: error.message };
    await logAct('ปฏิเสธใบเบิกเสื้อ ' + (r.order_no || ''), r.emp_id, reason, me.name);
    return { ok: true };
  }

  // สร้างใบให้พนักงานใหม่อัตโนมัติ (เรียกตอนรับเข้าทำงาน) — พังแล้วต้องไม่ล้มการรับเข้า
  async function _shirtAutoForNewHire(empId, empName, branchId, branchName) {
    try {
      const cfg = await _shirtCfg();
      if (cfg.enabled === false || cfg.auto_new_hire === false) return;
      const { data: had } = await sb().from('shirt_orders').select('id')
        .eq('emp_id', empId).eq('source', 'auto_new_hire').limit(1);
      if (had && had.length) return;                     // เคยสร้างแล้ว ไม่สร้างซ้ำ
      await sb().from('shirt_orders').insert({
        emp_id: empId, emp_name: empName || empId, branch_id: branchId, branch_name: branchName || '',
        item_type: 'staff', size: null, qty: Math.max(1, Number(cfg.auto_new_hire_qty) || 1),
        unit_price: _shirtPrice(cfg, 'staff'),
        amount: _shirtPrice(cfg, 'staff') * Math.max(1, Number(cfg.auto_new_hire_qty) || 1),
        status: 'pending', source: 'auto_new_hire', created_by: 'ระบบ (รับเข้าทำงาน)',
        note: 'พนักงานใหม่ — ผู้จัดการระบุไซส์ตอนนำจ่าย หรือติ๊กว่ามีเสื้อเดิมแล้วเพื่อไม่ต้องซื้อ',
      });
    } catch (_e) { /* ไม่ให้เรื่องเสื้อไปล้มการรับเข้าทำงาน */ }
  }

  // ---------- LINE กลุ่มสาขา (ฟีดข้อความขาเข้า) ----------
  async function hrLineFeed(p) {
    p = p || {};
    const hours = Math.min(Math.max(Number(p.hours) || 48, 1), 24 * 30);
    const limit = Math.min(Math.max(Number(p.limit) || 120, 1), 400);
    // ★ 1 ธ.ค. 69 — ค้นตามวันที่ได้ (ของเดิมย้อนหลังได้แค่ 24 ชม./2/3/7 วันจากตอนนี้)
    //   ใส่ start (และ end) เป็น YYYY-MM-DD → อ่านเป็นเวลาไทยทั้งวัน 00:00–23:59
    const _d10 = v => String(v || '').slice(0, 10);
    const useRange = /^\d{4}-\d{2}-\d{2}$/.test(_d10(p.start));
    let startD = '', endD = '', sinceIso, untilIso = null;
    if (useRange) {
      startD = _d10(p.start);
      endD = /^\d{4}-\d{2}-\d{2}$/.test(_d10(p.end)) ? _d10(p.end) : startD;
      if (endD < startD) { const t = startD; startD = endD; endD = t; }
      sinceIso = startD + 'T00:00:00+07:00';
      untilIso = endD + 'T23:59:59.999+07:00';
    } else {
      sinceIso = new Date(Date.now() - hours * 3600 * 1000).toISOString();
    }
    let q = sb().from('line_messages')
      .select('id,sent_at,branch_id,group_id,display_name,msg_type,text,media_url,category,msg_class')
      .gte('sent_at', sinceIso).order('sent_at', { ascending: false }).limit(limit);
    if (untilIso) q = q.lte('sent_at', untilIso);
    if (p.branch_id) q = q.eq('branch_id', String(p.branch_id));
    if (p.category) q = q.eq('category', String(p.category));
    const [{ data: msgs, error }, { data: brs }, { data: gls }] = await Promise.all([
      q, sb().from('branches').select('branch_id,name'), sb().from('line_groups').select('group_id,label,ignored'),
    ]);
    if (error) return { ok: false, error: error.message };
    const bn = {}; (brs || []).forEach(b => bn[b.branch_id] = b.name);
    const gl = {}; const ign = new Set(); (gls || []).forEach(g => { if (g.label) gl[g.group_id] = g.label; if (g.ignored) ign.add(g.group_id); });
    const rows = (msgs || []).filter(m => !ign.has(m.group_id)).map(m => ({
      id: m.id, sent_at: m.sent_at, branch_id: m.branch_id || '',
      branch_name: m.branch_id ? (bn[m.branch_id] || m.branch_id) : (gl[m.group_id] || '(ยังไม่ผูกสาขา)'),
      display_name: m.display_name || 'ไม่ทราบชื่อ', msg_type: m.msg_type,
      text: m.text || '', media_url: m.media_url || '',
      category: m.category || '', msg_class: m.msg_class || '',
    }));
    // ★ 1 ธ.ค. 69 — ติดธงว่าข้อความไหนถูกแก้ในระบบไว้แล้ว (ยิงแยก + ห่อ try:
    //   ถ้ายังไม่ได้รัน supabase/line_msg_edit.sql ฟีดต้องยังทำงานได้เหมือนเดิม)
    if (rows.length) {
      try {
        const { data: ed } = await sb().from('line_messages')
          .select('id,edited_at,edited_by').in('id', rows.map(r => r.id)).not('edited_at', 'is', null);
        const em = {}; (ed || []).forEach(e => { em[e.id] = e; });
        rows.forEach(r => { const e = em[r.id]; if (e) { r.edited_at = e.edited_at; r.edited_by = e.edited_by || ''; } });
      } catch (e) { /* ยังไม่ได้รัน SQL — ข้ามไป */ }
    }
    return { ok: true, rows, hours, start: startD, end: endD, limit, capped: (msgs || []).length >= limit };
  }
  async function hrLineGroups() {
    const [{ data: gs }, { data: brs }] = await Promise.all([
      sb().from('line_groups').select('*').order('last_message_at', { ascending: false }),
      sb().from('branches').select('branch_id,name,line_group_id'),
    ]);
    const bn = {}; (brs || []).forEach(b => bn[b.branch_id] = b.name);
    // map group_id -> branch (จากการตั้งค่า LINE Group ID ในหน้าจัดการสาขา)
    const grpBranch = {}; (brs || []).forEach(b => { if (b.line_group_id) grpBranch[b.line_group_id] = b.branch_id; });
    const seen = new Set();
    const rows = (gs || []).map(g => {
      seen.add(g.group_id);
      const bid = grpBranch[g.group_id] || g.branch_id || '';   // ยึดการผูกสาขาจาก branches ก่อน
      return {
        group_id: g.group_id, branch_id: bid,
        branch_name: bid ? (bn[bid] || bid) : '',
        label: g.label || '',
        mapped: !!grpBranch[g.group_id],
        ignored: !!g.ignored,
        last_message_at: g.last_message_at, last_text: g.last_text || '', msg_count: g.msg_count || 0,
      };
    });
    // เติมกลุ่มสาขาที่ตั้ง LINE Group ID ไว้ แต่ยังไม่มีข้อความเข้ามา (จะได้เห็นครบทุกกลุ่ม)
    (brs || []).forEach(b => {
      if (b.line_group_id && !seen.has(b.line_group_id)) {
        rows.push({ group_id: b.line_group_id, branch_id: b.branch_id, branch_name: bn[b.branch_id] || b.branch_id, label: '', mapped: true, last_message_at: null, last_text: '(ยังไม่มีข้อความเข้ามา)', msg_count: 0 });
      }
    });
    return { ok: true, rows };
  }
  // ========== ตัวแยกยอดขาย + ตัวจัดหมวดข้อความไลน์ ==========
  // ★ 22 ก.ย. 2569: รองรับเลขที่พิมพ์ผิดรูปแบบ — "17,851,74" (จุลภาคแทนจุดทศนิยม) → 17851.74 · "21.052" (จุดแทนจุลภาค) → 21052
  const _snum = s => { let t = String(s).replace(/\s/g, '').replace(/%/g, '');
    if (/^\d{1,3}(,\d{3})+,\d{2}$/.test(t)) t = t.replace(/,(\d{2})$/, '.$1');
    else if (/^\d{1,3}(\.\d{3})+$/.test(t)) t = t.replace(/\./g, '');
    t = t.replace(/,/g, ''); const v = parseFloat(t); return isNaN(v) ? null : v; };
  // ยอดรวมต้องใกล้เคียง สินค้า+บัตร — ถ้าห่างเกิน 3 เท่า (เช่นพิมพ์ "1,528705") ใช้ สินค้า+บัตร แทน และเก็บเลขเดิมไว้ใน extra.total_raw
  function _salesSanity(s) { const pc = (+s.sales_product || 0) + (+s.sales_card || 0); const st = s.sales_total;
    if (pc > 0 && st != null && (st > pc * 3 || st < pc / 3)) { s.extra = s.extra || {}; s.extra.total_raw = st; s.sales_total = Math.round(pc * 100) / 100; } }
  function _stripLabel(l) { return String(l).replace(/^[\s\d]+[.．)]\s*/, '').replace(/[\u{1F000}-\u{1FAFF}]/gu, '').replace(/[《》「」\[\]☀-➿️🌅🌆🌇🥇🥈🥉]/gu, '').trim(); }
  function _isShift(l) { const s = _stripLabel(l).replace(/\s/g, ''); if (/สิ้นวัน|สิ้นสุดวัน|ปิดยอด/.test(s)) return 'สิ้นวัน'; if (/ผลัดเช้า/.test(s)) return 'เช้า'; if (/ผลัดบ่าย/.test(s)) return 'บ่าย'; if (/ผลัด(ดึก|กลางคืน)/.test(s)) return 'ดึก'; return null; }
  function _salesAssign(o, label, valPart) {
    const L = label.toLowerCase(); const n = valPart.split('/').map(v => _snum(v.trim()));
    const has = (...k) => k.every(x => label.includes(x)); const hasL = s => L.includes(s);
    if (label.includes('เป้า')) { if (n.length >= 3) { o.target_product = n[0]; o.target_card = n[1]; o.target_total = n[2]; } else o.target_total = n[0]; }
    else if (label.includes('ยอดขาย') || label.includes('ยอดรวม')) {
      if (has('สินค้า', 'ลูกค้า', 'ต่อหัว')) { o.sales_product = n[0]; o.customers = n[1]; o.per_head = n[2]; }
      else if (has('สินค้า', 'บัตร', 'รวม')) { o.sales_product = n[0]; o.sales_card = n[1]; o.sales_total = n[2]; }
      else if (label.includes('บัตร')) o.sales_card = n[0];
      else if (label.includes('รวม')) o.sales_total = n[0];
      else if (label.includes('สินค้า')) o.sales_product = n[0];
      // ★ 2 พ.ย. 69 — "ยอดขาย=" ลอย ๆ ไม่มีคำขยาย เดิมตกทุกเงื่อนไขแล้วไม่ถูกเก็บเลย
      else if (n.length >= 3) { o.sales_product = n[0]; o.sales_card = n[1]; o.sales_total = n[2]; }
      else o.sales_product = n[0];
    }
    // ★ บรรทัด "บัตร=" / "รวม=" ที่ยืนเดี่ยว — เดิมตกไปอยู่ใน extra
    else if (/^บัตร/.test(label)) o.sales_card = n[0];
    else if (/^รวม/.test(label)) o.sales_total = n[0];
    else if (/^ลูกค้า/.test(label)) o.customers = n[0];
    else if (label.includes('ต่อหัว')) o.per_head = n[0];
    else if (hasL('cafe') || label.includes('คาเฟ่')) { o.allcafe_cups = n[0]; o.allcafe_baht = n[1]; }
    else if (hasL('delivery')) { o.delivery_bills = n[0]; o.delivery_baht = n[1]; }
    else if (hasL('tmw') || label.includes('ทรู') || hasL('truewallet')) { o.truewallet_baht = n[0]; o.truewallet_pct = n[1]; }
    else if (hasL('online')) o.extra.online = n;
    else if (label.includes('พาย')) o.extra.pai = n;
    else if (label.includes('ขนมจีบ')) o.extra.khanomjeeb = n;
    else if (label.includes('ซาลาเปา')) o.extra.salapao = n;
    else if (label) o.extra[label.slice(0, 16)] = n;
  }
  function _extractSales(text) {
    const lines = String(text).split('\n'); const shifts = {}; let cur = null, prevLabel = '';
    const ensure = sh => (shifts[sh] = shifts[sh] || { shift: sh, extra: {} });
    for (const raw of lines) {
      const line = raw.trim(); if (!line) continue;
      const sh = _isShift(line); if (sh) { cur = ensure(sh); prevLabel = ''; continue; }
      if (!cur) { if (/=|เป้า|ยอดขาย/.test(line)) cur = ensure('เช้า'); else continue; }
      const eq = line.indexOf('='); let label, valPart;
      if (eq >= 0) { label = line.slice(0, eq).trim(); valPart = line.slice(eq + 1).trim(); if (label === '') label = prevLabel; prevLabel = ''; }
      else { prevLabel = line; continue; }
      if (valPart === '') continue;
      _salesAssign(cur, _stripLabel(label), valPart);
    }
    // เก็บเฉพาะผลัดที่มีตัวเลขยอดขาย/เป้าจริง + ถ้าไม่มี "ยอดรวม" ให้ใช้ยอดขายสินค้าเป็นยอดรวม (เช่นสาขา 8747)
    const rows = Object.values(shifts).filter(s => s.sales_total != null || s.sales_product != null || s.target_total != null);
    rows.forEach(s => { if (s.sales_total == null && s.sales_product != null) s.sales_total = s.sales_product; _salesSanity(s); });
    return rows;
  }
  // ทำแถวยอดขายให้มี "คอลัมน์ครบเท่ากันทุกแถว" (เติม null) — จำเป็นสำหรับ batch upsert ของ PostgREST
  const _SALES_COLS = ['target_product','target_card','target_total','sales_product','sales_card','sales_total','customers','per_head','allcafe_cups','allcafe_baht','delivery_bills','delivery_baht','truewallet_baht','truewallet_pct'];
  const _SALES_CAP = { target_product:5e6, target_card:5e6, target_total:5e6, sales_product:5e6, sales_card:5e6, sales_total:5e6, customers:2e5, per_head:1e5, allcafe_cups:1e5, allcafe_baht:2e6, delivery_bills:1e5, delivery_baht:2e6, truewallet_baht:2e6, truewallet_pct:1000 };
  function _salesRow(s, meta) {
    const row = { branch_id: meta.branch_id, group_id: meta.group_id, sale_date: meta.sale_date, shift: s.shift, reporter: meta.reporter, source: meta.source, raw_text: meta.raw_text, extra: (s.extra && Object.keys(s.extra).length) ? s.extra : null };
    _SALES_COLS.forEach(k => { let v = (s[k] === undefined ? null : s[k]); if (v != null && Math.abs(v) > _SALES_CAP[k]) v = null; row[k] = v; });   // กันเลขเพี้ยน/ตัวเลขต่อกัน
    return row;
  }
  // หา "วันที่ของรายงาน" จากในข้อความ (เช่น วันที่ 01/06/69) — ถ้าไม่มีใช้วันที่ส่ง
  function _salesDate(text, fallbackIso) {
    const m = String(text).match(/วันที่\s*(\d{1,2})[\/.](\d{1,2})[\/.](\d{2,4})/);
    if (m) {
      const d = +m[1], mo = +m[2]; let y = +m[3]; if (y < 100) y += 2500; if (y > 2500) y -= 543;
      if (d >= 1 && d <= 31 && mo >= 1 && mo <= 12 && y >= 2000 && y <= 2100) { const p = n => String(n).padStart(2, '0'); return y + '-' + p(mo) + '-' + p(d); }
    }
    return (fallbackIso || '').slice(0, 10) || null;   // วันที่ในข้อความเพี้ยน → ใช้วันที่ส่ง
  }
  // จัดหมวด (category) + ระดับความสำคัญ (msg_class)
  const _URGENT = ['ปิดร้าน','ปิดสาขา','ของขาด','สินค้าขาด','ของหมด','สต๊อกหมด','ไฟดับ','ไฟไหม้','น้ำท่วม','ตู้เสีย','เครื่องเสีย','ระบบล่ม','ด่วน','ฉุกเฉิน','ทะเลาะ','วิวาท','ขโมย','ของหาย','เงินหาย','เงินขาด','อุบัติเหตุ','บาดเจ็บ','ร้องเรียน','ตำรวจ'];
  function _classify(text, isSales) {
    const t = String(text || ''); const tt = t.trim();
    let category = 'general';
    if (/(เข้าร่วมกลุ่ม|ออกจากกลุ่ม|ยกเลิกการเชิญ|เชิญ.*เข้ากลุ่ม|เปลี่ยน(ชื่อ|รูป)กลุ่ม|ตั้งชื่อกลุ่ม|ลบอัลบั้ม|ยกเลิกข้อความ|unsent)/.test(t)) return { category: 'system', msg_class: 'general' };
    const isAudit = /ครั้งที่\s*[:：]\s*\d|รายละเอียดข้อบกพร่อง|ผลการตรวจ|ตรวจร้าน|qssi|ประเมินร้าน/i.test(t);
    const isAnn = /@all|นัดประชุม|แจ้งพนักงานทุกระดับ|เรียน\s*ผู้บริหาร|ประกาศ|แจ้งให้ทราบทุก|ขอให้ทุกสาขา/i.test(t);
    const isTask = (/สร้างอัลบั้ม/.test(t) && /ส่งงาน|ผลัด/.test(t)) || /ส่งงาน|ล้างห้องน้ำ|เช็ค.?temp|temp\s?card|ตรวจเชลฟ์|จัดเชลฟ์/i.test(t);
    const isHand = /รับผลัด|ส่งผลัด|รับ-?ส่งผลัด|ส่งเวร|รับเวร|ล้าง.*ส่งผลัด/.test(t);
    const isPhoto = /^(\S+\s+)?(รูป|สติกเกอร์)$/.test(tt);
    // ★ 2 พ.ย. 69 — ต้องตรงกับ line-webhook: บางสาขาส่ง "ยอดขาย=" / "สรุปสิ้นวัน" เฉย ๆ
    if (isSales || /แจ้งยอดขาย|ยอดรวม\s*=|ยอดขายสินค้า|ยอดขาย\s*=|สรุปสิ้นวัน/.test(t)) category = 'sales';
    else if (isAudit) category = 'audit';
    else if (isAnn) category = 'announce';
    else if (isTask) category = 'task';
    else if (isHand) category = 'handover';
    else if (_URGENT.some(k => t.includes(k))) category = 'issue';
    else if (isPhoto) category = 'photo';
    let cls = 'general';
    if (/ด่วนที่สุด|ด่วนมาก|ฉุกเฉิน|ปิดร้าน|ไฟไหม้|ทะเลาะ|ของขาด|ของหมด|ระบบล่ม/.test(t)) cls = 'urgent';
    else if (/นโยบาย|policy|ประกาศบริษัท/i.test(t)) cls = 'policy';
    else if (/ระเบียบ|ข้อบังคับ|กฎ|บทลงโทษ|ห้าม/.test(t)) cls = 'rule';
    else if (/ขั้นตอน|วิธีการ|วิธีปฏิบัติ|แนวปฏิบัติ|คู่มือ|how ?to/i.test(t)) cls = 'procedure';
    else if (/ขอความร่วมมือ|ขอความอนุเคราะห์|รบกวนทุก|ช่วยกัน|ขอให้ทุกสาขา/.test(t)) cls = 'cooperation';
    else if (/ติดตาม|ยังไม่|ค้าง|กำหนดส่ง|ภายในวันนี้|ภายในพรุ่งนี้|เตือน/.test(t)) cls = 'follow_up';
    else if (/แจ้งให้ทราบ|ประชาสัมพันธ์|ข่าว|อัปเดต|โปรโมชั่น|แจ้งเปลี่ยน/.test(t)) cls = 'news';
    return { category, msg_class: cls };
  }

  // ---------- ตัวแยกรายงานตรวจร้าน QSSI ----------
  function _qssiDate(t) { const m = String(t).match(/วันที่-เวลา\s*[:：]\s*(\d{1,2})\/(\d{1,2})\/(\d{2,4})/); if (!m) return null; let y = +m[3]; if (y < 100) y += 2500; if (y > 2500) y -= 543; const d = +m[1], mo = +m[2]; if (d < 1 || d > 31 || mo < 1 || mo > 12) return null; const p = n => String(n).padStart(2, '0'); return y + '-' + p(mo) + '-' + p(d); }
  function _extractQssi(t) {
    t = String(t || ''); if (!/ร้าน 7-Eleven รหัส/.test(t) || !/คะแนน/.test(t)) return null;
    const g = re => { const m = t.match(re); return m ? m[1].trim() : null; };
    const nm = v => { if (v == null) return null; const n = parseFloat(String(v).replace(/,/g, '')); return isNaN(n) ? null : n; };
    const code = g(/รหัส\s*[:：]\s*(\d+)/); if (!code) return null;
    const sub = {}; ['S', 'A', 'V', 'E', 'Q', 'C', 'QMS'].forEach(k => { const v = nm(g(new RegExp('(?:^|\\n)\\s*' + k + '\\s*[:：]\\s*([\\d.]+)'))); if (v != null) sub[k] = v; });
    const items = {}; const re = /([+-]?\d+)\s*[:：]\s*%\s*\(([^)]+)\)\s*-\s*([^\n]+)/g; let mm; while ((mm = re.exec(t))) { const nmv = +mm[1]; if (nmv !== 0) items[mm[3].trim().slice(0, 40)] = nmv; }
    return { code, round: nm(g(/ครั้งที่\s*[:：]\s*(\d+)/)), inspector: g(/ตรวจโดย\s*[:：]\s*(.+)/), inspect_date: _qssiDate(t), score: nm(g(/(?:^|\n)\s*คะแนน\s*[:：]\s*(\d+)/)), max_score: nm(g(/คะแนนเต็ม\s*[:：]\s*(\d+)/)), qssi_adjust: nm(g(/Qssi\s*Adjust\s*[:：]\s*([\d.]+)/i)), s: sub.S ?? null, a: sub.A ?? null, v: sub.V ?? null, e: sub.E ?? null, q: sub.Q ?? null, c: sub.C ?? null, qms: sub.QMS ?? null, result: nm(g(/Result\s*[:：]\s*([\d.]+)/)), process: nm(g(/Process\s*[:：]\s*([\d.]+)/)), stockout: nm(g(/สินค้าขาดรวม\s*[:：]\s*(\d+)/)), extra: Object.keys(items).length ? items : null };
  }
  function _auditRow(qr, meta, hashFn) {
    const key = 'qssi_' + hashFn(qr.code + '|' + qr.inspect_date + '|' + (qr.inspector || '') + '|' + (qr.score || ''));
    return { report_key: key, branch_id: meta.branch_id, branch_code: qr.code, group_id: meta.group_id, source: meta.source, raw_text: (meta.raw_text || '').slice(0, 3000),
      round: qr.round, inspector: qr.inspector, inspect_date: qr.inspect_date, score: qr.score, max_score: qr.max_score, qssi_adjust: qr.qssi_adjust,
      s: qr.s, a: qr.a, v: qr.v, e: qr.e, q: qr.q, c: qr.c, qms: qr.qms, result: qr.result, process: qr.process, stockout: qr.stockout, extra: qr.extra };
  }
  async function _branchCodeMap() { const { data } = await sb().from('branches').select('branch_id'); const m = {}; (data || []).forEach(b => { m[String(b.branch_id).replace(/^0+/, '')] = b.branch_id; }); return m; }

  // นำเข้าประวัติแชทจากไฟล์ export ของ LINE (.txt) — rows=[{sent_at,display_name,text}]
  async function hrLineImport(p) {
    const gid = String(p.group_id || ''); if (!gid) return { ok: false, error: 'ไม่ระบุกลุ่ม' };
    const rows = Array.isArray(p.rows) ? p.rows : []; if (!rows.length) return { ok: false, error: 'ไม่มีข้อมูลในไฟล์' };
    const { data: br } = await sb().from('branches').select('branch_id').eq('line_group_id', gid).maybeSingle();
    const bid = br ? br.branch_id : null;
    const hash = s => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0; return h.toString(36); };
    const salesMap = {};   // key branch|date|shift -> row (กันซ้ำในไฟล์เดียว)
    let lastTaskAt = 0;    // เชื่อมภาพส่งงานเข้ากับหมวด "ส่งงาน" (ภาพที่ตามหลังอัลบั้มส่งงานภายใน 3 ชม.)
    const recs = rows.filter(r => r && r.sent_at && (r.text || '').trim()).map(r => {
      const text = String(r.text || '');
      let sales = [];
      if (bid) { try { sales = _extractSales(text); } catch (_e) { sales = []; } }   // แยกยอดขายเฉพาะกลุ่มที่ผูกสาขา
      const cl = _classify(text, sales.length > 0);
      const ts = +new Date(r.sent_at);
      if (cl.category === 'task') lastTaskAt = ts;
      else if (cl.category === 'photo' && lastTaskAt && (ts - lastTaskAt) < 3 * 3600 * 1000) cl.category = 'task';
      if (sales.length && bid) {
        const sdate = _salesDate(text, r.sent_at);
        if (sdate) sales.forEach(s => {
          salesMap[bid + '|' + sdate + '|' + s.shift] = _salesRow(s, { branch_id: bid, group_id: gid, sale_date: sdate, reporter: String(r.display_name || '').slice(0, 120), source: 'import', raw_text: text.slice(0, 2000) });
        });
      }
      return {
        line_msg_id: 'imp_' + gid.slice(-8) + '_' + hash(gid + '|' + r.sent_at + '|' + (r.display_name || '') + '|' + text),
        group_id: gid, branch_id: bid, source_type: 'import',
        display_name: String(r.display_name || '').slice(0, 120), msg_type: 'text',
        text, sent_at: r.sent_at, category: cl.category, msg_class: cl.msg_class,
      };
    });
    let done = 0;
    for (let i = 0; i < recs.length; i += 500) {
      const chunk = recs.slice(i, i + 500);
      const { error } = await sb().from('line_messages').upsert(chunk, { onConflict: 'line_msg_id', ignoreDuplicates: true });
      if (error) return { ok: false, error: error.message, done };
      done += chunk.length;
    }
    // บันทึกยอดขายที่แยกได้ (อัปเดตทับตาม branch/date/shift)
    const salesRows = await _salesKeepEdited(Object.values(salesMap));   // ★ ค่าที่แก้มือชนะไฟล์ไลน์
    let salesSaved = 0;
    for (let i = 0; i < salesRows.length; i += 300) {
      const chunk = salesRows.slice(i, i + 300);
      const { error } = await sb().from('sales_daily').upsert(chunk, { onConflict: 'branch_id,sale_date,shift' });
      if (!error) salesSaved += chunk.length;
    }
    // แยกรายงานตรวจร้าน QSSI (map สาขาจากรหัสในข้อความ — มักอยู่ในกลุ่ม ผจก.)
    const auditMap = {}; const codeMap = await _branchCodeMap();
    rows.forEach(r => { const qr = _extractQssi(r.text || ''); if (!qr || !qr.inspect_date) return; const bid2 = codeMap[String(qr.code).replace(/^0+/, '')] || qr.code;
      const row = _auditRow(qr, { branch_id: bid2, group_id: gid, source: 'import', raw_text: r.text || '' }, hash); auditMap[row.report_key] = row; });
    const auditRows = Object.values(auditMap); let auditSaved = 0;
    for (let i = 0; i < auditRows.length; i += 200) { const chunk = auditRows.slice(i, i + 200); const { error } = await sb().from('audit_reports').upsert(chunk, { onConflict: 'report_key', ignoreDuplicates: true }); if (!error) auditSaved += chunk.length; }
    return { ok: true, imported: recs.length, sales_saved: salesSaved, audit_saved: auditSaved };
  }
  // ============================================================
  // ★ 1 ธ.ค. 69 — แก้ "ข้อความไลน์" ในฐานข้อมูล แล้วแยกยอดขายใหม่
  // ------------------------------------------------------------
  // ปัญหาจริง: พนักงานคีย์รายงานยอดขายในกลุ่มไลน์ผิด (วันที่ / ยอดขาย / ลูกค้า / All Cafe ฯลฯ)
  //   ของเดิม hr_sales_update แก้ได้แค่ 5 ช่องบนแถวยอดขาย และ "ย้ายวันที่ไม่ได้"
  //   ของใหม่: แก้ข้อความทั้งก้อน → ระบบแยกยอดใหม่ให้ ครบทุกช่องที่อยู่ในข้อความ
  // กติกาที่ตกลงไว้ (1 ธ.ค. 69):
  //   · สำนักงานเท่านั้น — ผจก. แก้ไม่ได้ (กันแก้ยอดสาขาตัวเอง)
  //   · เฉพาะข้อความหมวดยอดขาย
  //   · ถ้าแถวนั้นเคยแก้มือไว้ (hr_sales_update) → ไม่ทับเงียบ ๆ ต้องเลือกก่อน
  //   · ถ้าแก้วันที่แล้วมีแถววันเก่าค้าง (= ยอดซ้ำ) → สรุปให้ดูก่อน ต้องกดยืนยัน
  // ย้ำ: เปลี่ยนแค่สำเนาในฐานข้อมูลเรา ข้อความในกลุ่มไลน์จริงไม่เปลี่ยน
  // ความปลอดภัย: เก็บข้อความเดิมไว้ใน text_orig (คืนค่าได้) + จดค่าแถวที่ลบลง activity_log
  //   ต้องรัน supabase/line_msg_edit.sql ก่อน
  // ============================================================
  const LINE_EDIT_MAX = 4000;
  const _lmKey = r => r.branch_id + '|' + r.sale_date + '|' + r.shift;
  // แยกยอดขายจากข้อความหนึ่งก้อน ด้วยตัวแยกชุดเดียวกับที่ webhook/นำเข้าใช้ (ผลลัพธ์ต้องตรงกัน)
  function _lmParse(text, msg) {
    let sales = []; try { sales = _extractSales(text || ''); } catch (_e) { sales = []; }
    const sdate = _salesDate(text || '', msg.sent_at);
    const rows = (!sdate || !msg.branch_id) ? [] : sales.map(s => _salesRow(s, {
      branch_id: String(msg.branch_id), group_id: msg.group_id, sale_date: sdate,
      reporter: String(msg.display_name || '').slice(0, 120), source: 'live',
      raw_text: String(text || '').slice(0, 2000),
    }));
    return { date: sdate, rows };
  }
  // คิดแผนว่าจะกระทบอะไร — ใช้ร่วมกันทั้งตอน "ดูก่อน" และตอน "ลงมือ" เพื่อให้ตรงกันแน่
  async function _lmPlan(p, auth) {
    const g = await _apGate(auth); if (g.err) return { err: g.err };
    if (g.actor.role === 'mgr') return { err: 'แก้ข้อความไลน์ได้เฉพาะสำนักงาน' };
    const id = Number(p.id); if (!id) return { err: 'ไม่ระบุข้อความ' };
    const { data: msg, error: e0 } = await sb().from('line_messages')
      .select('id,sent_at,branch_id,group_id,display_name,msg_type,text,text_orig,category,msg_class,edited_at,edited_by,edit_note')
      .eq('id', id).maybeSingle();
    if (e0) return { err: _lmErr(e0.message) };
    if (!msg) return { err: 'ไม่พบข้อความนี้' };
    if (msg.category !== 'sales') return { err: 'แก้ได้เฉพาะข้อความหมวดยอดขาย — ข้อความนี้อยู่หมวด "' + (msg.category || '—') + '" ถ้าเป็นรายงานยอดขายจริง ให้แก้หมวดเป็นยอดขายก่อน', msg };
    if (!msg.branch_id) return { err: 'ข้อความนี้ยังไม่ผูกสาขา แก้แล้วยอดขายไม่เข้าระบบ — ไปผูกกลุ่มกับสาขาก่อน', msg };
    const oldText = String(msg.text || '');
    if (p.restore && msg.text_orig == null) return { err: 'ข้อความนี้ยังไม่เคยถูกแก้ ไม่มีของเดิมเก็บไว้', msg };
    let newText = p.restore ? String(msg.text_orig) : String(p.text == null ? '' : p.text);
    newText = newText.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    if (!newText.trim()) return { err: 'ข้อความว่าง', msg };
    if (newText.length > LINE_EDIT_MAX) return { err: 'ข้อความยาวเกิน ' + LINE_EDIT_MAX + ' ตัวอักษร', msg };
    if (newText === oldText) return { err: 'ข้อความเหมือนเดิม ไม่มีอะไรเปลี่ยน', msg };
    const was = _lmParse(oldText, msg), now = _lmParse(newText, msg);
    if (!now.date) return { err: 'หาวันที่ในข้อความใหม่ไม่ได้ — ต้องมีบรรทัดแบบ "วันที่ 04/11/69"', msg };
    if (!now.rows.length) return { err: 'แยกยอดขายจากข้อความใหม่ไม่ได้เลย — ตรวจรูปแบบว่ามีชื่อผลัด (เช้า/บ่าย/ดึก/สิ้นวัน) และบรรทัด "ชื่อช่อง = ตัวเลข"', msg };
    // แถวที่ข้อความเดิมเคยสร้าง แต่ข้อความใหม่ไม่มีแล้ว — เช่นแก้วันที่ แถววันเก่าจะค้าง = ยอดซ้ำ
    const newKeys = {}; now.rows.forEach(r => { newKeys[_lmKey(r)] = 1; });
    const orphanKeys = was.rows.map(_lmKey).filter(k => !newKeys[k]);
    // อ่านแถวจริงในฐานข้อมูล ทั้งแถวเป้าหมายและแถวที่จะค้าง
    const allDates = Object.keys(now.rows.concat(was.rows).reduce((a, r) => (a[r.sale_date] = 1, a), {}));
    let cur = [];
    try {
      cur = await fetchPaged(() => sb().from('sales_daily')
        .select('branch_id,sale_date,shift,target_total,sales_total,customers,per_head,raw_text,edited_at,edited_by,edit_note')
        .eq('branch_id', String(msg.branch_id)).in('sale_date', allDates).order('id'));
    } catch (e) { return { err: 'อ่านยอดขายเดิมไม่ได้: ' + (e.message || e), msg }; }
    const curMap = {}; cur.forEach(r => { curMap[_lmKey(r)] = r; });
    const oldSnip = oldText.slice(0, 2000);
    const orphans = orphanKeys.map(k => {
      const r = curMap[k]; if (!r) return null;
      return { key: k, sale_date: r.sale_date, shift: r.shift, sales_total: r.sales_total,
               customers: r.customers, target_total: r.target_total,
               mine: String(r.raw_text || '') === oldSnip,      // แถวนี้เกิดจากข้อความนี้จริงไหม
               edited_at: r.edited_at || null, edited_by: r.edited_by || '' };
    }).filter(Boolean);
    // แถวที่เคยแก้มือไว้ แล้วกำลังจะถูกค่าจากข้อความใหม่ทับ
    const conflicts = now.rows.map(r => {
      const c = curMap[_lmKey(r)]; if (!c || !c.edited_at) return null;
      return { key: _lmKey(r), sale_date: r.sale_date, shift: r.shift,
               edited_at: c.edited_at, edited_by: c.edited_by || '', edit_note: c.edit_note || '',
               manual: { target_total: c.target_total, sales_total: c.sales_total, customers: c.customers },
               from_text: { target_total: r.target_total, sales_total: r.sales_total, customers: r.customers } };
    }).filter(Boolean);
    const changes = now.rows.map(r => {
      const c = curMap[_lmKey(r)] || null;
      return { sale_date: r.sale_date, shift: r.shift, is_new: !c,
               before: c ? { target_total: c.target_total, sales_total: c.sales_total, customers: c.customers, per_head: c.per_head } : null,
               after: { target_total: r.target_total, sales_total: r.sales_total, customers: r.customers, per_head: r.per_head } };
    });
    return { msg, oldText, newText, was, now, orphans, conflicts, changes, actor: g.actor,
             dateMoved: !!(was.date && now.date && was.date !== now.date) };
  }
  const _lmErr = m => (/column .* does not exist|text_orig|edited_at/i.test(String(m)) && /does not exist/i.test(String(m))
    ? 'ยังไม่ได้รัน supabase/line_msg_edit.sql — ' : '') + m;

  // ขั้นที่ 1 — ดูก่อนว่าจะกระทบอะไร (ไม่เขียนอะไรลงฐานข้อมูลเลย)
  async function hrLineMsgPreview(p, auth) {
    const q = await _lmPlan(p || {}, auth);
    // แม้ตรวจไม่ผ่าน ก็บอกหน้าเว็บว่าข้อความนี้เคยถูกแก้ไว้ไหม (ปุ่มคืนค่าเดิมต้องใช้)
    if (q.err) return { ok: false, error: q.err, has_orig: !!(q.msg && q.msg.text_orig != null),
                        edited_at: (q.msg && q.msg.edited_at) || null, edited_by: (q.msg && q.msg.edited_by) || '' };
    return { ok: true, branch_id: q.msg.branch_id, old_date: q.was.date, new_date: q.now.date,
             date_moved: q.dateMoved, changes: q.changes, orphans: q.orphans, conflicts: q.conflicts,
             has_orig: q.msg.text_orig != null, edited_at: q.msg.edited_at || null, edited_by: q.msg.edited_by || '' };
  }
  // ขั้นที่ 2 — ลงมือ (ธงยืนยันต้องส่งมาจากหน้าเว็บ ไม่มีการเดาแทนผู้ใช้)
  async function hrLineMsgApply(p, auth) {
    p = p || {};
    const q = await _lmPlan(p, auth); if (q.err) return { ok: false, error: q.err };
    const who = String(q.actor.name || 'สำนักงาน (HR)').slice(0, 120);
    const note = String(p.note || '').slice(0, 300);
    const removable = q.orphans.filter(o => o.mine);
    if (removable.length && !p.delete_orphans)
      return { ok: false, need: 'orphans', error: 'ยังมีแถวยอดขายของวันเก่าค้างอยู่ ' + removable.length + ' ผลัด — ต้องกดยืนยันก่อน' };
    if (q.conflicts.length && !p.overwrite_manual)
      return { ok: false, need: 'conflicts', error: 'มี ' + q.conflicts.length + ' ผลัดที่เคยแก้มือไว้ — ต้องเลือกก่อนว่าจะทับหรือข้าม' };
    // 1) เขียนข้อความใหม่ลง line_messages — เก็บของเดิมไว้ครั้งแรกครั้งเดียว (แก้ซ้ำยังย้อนถึงต้นฉบับ)
    const cl = _classify(q.newText, q.now.rows.length > 0);
    const mu = { text: q.newText, category: cl.category, msg_class: cl.msg_class };
    if (p.restore) { mu.text_orig = null; mu.edited_at = null; mu.edited_by = null; mu.edit_note = null; }
    else {
      if (q.msg.text_orig == null) mu.text_orig = q.oldText;
      mu.edited_at = new Date().toISOString(); mu.edited_by = who; mu.edit_note = note;
    }
    const { error: e1 } = await sb().from('line_messages').update(mu).eq('id', q.msg.id);
    if (e1) return { ok: false, error: _lmErr(e1.message) };
    // 2) เขียนยอดขายใหม่ — ถ้าเลือก "ข้ามแถวที่แก้มือ" ก็ไม่แตะแถวนั้นเลย
    const skipSet = {}; let skipped = 0;
    if (String(p.overwrite_manual) === 'skip') q.conflicts.forEach(c => { skipSet[c.key] = 1; skipped++; });
    const rows = q.now.rows.filter(r => !skipSet[_lmKey(r)]).map(r => Object.assign({}, r, {
      // ตัวเลขชุดนี้มาจากข้อความแล้ว ไม่ใช่ค่าที่แก้มือ — ล้างธงไว้ ไม่งั้น _salesKeepEdited
      // จะดึงค่าเก่ากลับมาทับตอนนำเข้าแชทไลน์รอบหน้า
      edited_at: null, edited_by: null, edit_note: null, orig: null,
    }));
    let saved = 0, saveErr = null;
    for (let i = 0; i < rows.length; i += 200) {
      const chunk = rows.slice(i, i + 200);
      const { error } = await sb().from('sales_daily').upsert(chunk, { onConflict: 'branch_id,sale_date,shift' });
      if (error) { saveErr = error.message; break; }
      saved += chunk.length;
    }
    // 3) เก็บแถววันเก่าที่ค้าง — ค่าเดิมถูกจดลง activity_log ก่อนลบ (เอากลับได้ด้วยมือ)
    let removed = 0;
    if (removable.length && p.delete_orphans && !saveErr) {
      for (const o of removable) {
        const { error } = await sb().from('sales_daily').delete()
          .eq('branch_id', String(q.msg.branch_id)).eq('sale_date', o.sale_date).eq('shift', o.shift);
        if (!error) removed++;
      }
    }
    const detail = 'ข้อความ #' + q.msg.id + ' สาขา ' + q.msg.branch_id
      + (q.dateMoved ? (' · ย้ายวันที่ ' + q.was.date + ' → ' + q.now.date) : (' · วันที่ ' + q.now.date))
      + ' · เขียนยอด ' + saved + ' ผลัด'
      + (skipped ? (' · ข้ามแถวที่แก้มือ ' + skipped) : (q.conflicts.length ? (' · ทับค่าที่แก้มือ ' + q.conflicts.length) : ''))
      + (removed ? (' · ลบแถวค้าง ' + removed + ' ' + JSON.stringify(removable.map(o => ({ d: o.sale_date, s: o.shift, sale: o.sales_total, cust: o.customers, tgt: o.target_total })))) : '')
      + (note ? (' · เหตุผล: ' + note) : '')
      + (saveErr ? (' · ⚠ เขียนยอดไม่สำเร็จ: ' + saveErr) : '');
    await logAct(p.restore ? 'คืนค่าข้อความไลน์' : 'แก้ข้อความไลน์', null, detail, who);
    if (saveErr) return { ok: false, error: 'แก้ข้อความแล้ว แต่เขียนยอดขายไม่สำเร็จ: ' + saveErr };
    return { ok: true, saved, removed, skipped, old_date: q.was.date, new_date: q.now.date,
             date_moved: q.dateMoved, changes: q.changes, restored: !!p.restore,
             orphans_left: q.orphans.filter(o => !o.mine) };
  }
  // HR แก้หมวดข้อความไลน์เอง (เช่น รูปข่าวสารที่ระบบจับเป็น "ทั่วไป")
  async function hrLineSetCat(p) {
    if (!p.id || !p.category) return { ok: false, error: 'ไม่ครบ' };
    const ok = ['sales', 'task', 'audit', 'announce', 'issue', 'handover', 'general', 'photo', 'system'];
    if (!ok.includes(String(p.category))) return { ok: false, error: 'หมวดไม่ถูกต้อง' };
    const { error } = await sb().from('line_messages').update({ category: String(p.category) }).eq('id', Number(p.id));
    if (error) return { ok: false, error: error.message };
    return { ok: true };
  }
  // ดึงยอดขายมาตรฐาน (แดชบอร์ด/นิดา) — filter branch/start/end/shift
  async function hrSalesList(p) {
    let q = sb().from('sales_daily').select('*').order('sale_date', { ascending: false }).order('shift');
    if (p.branch_id) q = q.eq('branch_id', String(p.branch_id));
    if (p.start) q = q.gte('sale_date', p.start);
    if (p.end) q = q.lte('sale_date', p.end);
    if (p.shift) q = q.eq('shift', String(p.shift));
    q = q.limit(Math.min(Number(p.limit) || 2000, 5000));
    const [{ data, error }, { data: brs }] = await Promise.all([q, sb().from('branches').select('branch_id,name')]);
    if (error) return { ok: false, error: error.message };
    const bn = {}; (brs || []).forEach(b => bn[b.branch_id] = b.name);
    // ★ 3 ธ.ค. 69 — ติดธงความน่าเชื่อถือของเป้าไปกับทุกแถว (อ่านอย่างเดียว ไม่แก้ข้อมูล)
    const aud = await _tgtAuditDB(data || []);
    const rows = (data || []).map(r => {
      const ad = aud.day[_tgtK(r.branch_id, r.sale_date)] || null;
      const isEod = String(r.shift) === TGT_EOD;
      return Object.assign({}, r, { branch_name: bn[r.branch_id] || r.branch_id,
        tgt_ok: ad ? (isEod ? !!ad.day_ok : !!ad.shift_ok) : true,
        tgt_why: ad ? (ad.why || '') : '',
        tgt_level: ad ? ad.level : 'ok' });
    });
    return { ok: true, rows, tgt_month: _tgtMonthList(aud), tgt_goal_missing: !!aud.goal_missing };
  }
  // ★ 17 พ.ย. 69 — ยอดขายแยกรายผลัด (เป้า vs ยอดจริง) + ใครคุมผลัดนั้น
  //   ข้อมูลเดิมใน sales_daily มีรายผลัดอยู่แล้ว (เช้า/บ่าย/ดึก/สิ้นวัน) แต่หน้าเดิมรวบเป็นรายวัน
  //   ที่เพิ่มคือผูกกับ "คนทำงาน": หัวหน้าผลัดจาก shift_leads + จำนวนคนในกะจากตารางเวร
  //   ชื่อผลัดในรายงานไลน์เป็นภาษาไทย ส่วนกะในระบบเป็นรหัส (M/A/N + กะย่อย เช่น M8, N17) → จับคู่ผ่าน main_shift
  // ================= ชั้นสอบทานเป้ายอดขาย =================
  // ★ 3 ธ.ค. 69 — เอาเป้าที่ ผจก. ลงไว้ตั้งแต่วันที่ 1 (branch_goals.g_sale_total)
  //   มาสอบทานเป้าที่พนักงานคีย์มาในไลน์ (sales_daily.target_total)
  //
  //   ทำไมไม่ใช้เป้าเดือนหารจำนวนวันไปเลย: CP ALL ให้เป้าต่างกันทุกวัน (ศุกร์–อาทิตย์สูงกว่า)
  //   หารเฉลี่ยเองจะหยาบกว่าเป้ารายวันที่คีย์ถูก → เป้าในไลน์ยังเป็น "ตัวเลขหลัก"
  //   เป้าที่กรอกเป็น "ตัวตรวจ" ว่าตัวเลขหลักเชื่อได้ไหม
  //
  //   ด่านเดิมเทียบเป้าแต่ละกะกับค่ากลางของเป้าในไลน์เอง — ถ้าคีย์ต่ำทั้งเดือนอย่างเป็นระบบ
  //   จะไม่มีอะไรจับได้ ชั้นนี้จึงเพิ่มการเทียบกับของจริงที่อยู่นอกไลน์
  //
  //   ★ อ่านอย่างเดียว ไม่เขียนทับข้อมูลใน sales_daily เลยแม้แต่ช่องเดียว
  const TGT_SHIFTS = ['เช้า', 'บ่าย', 'ดึก'];
  const TGT_EOD    = 'สิ้นวัน';
  const TGT_M_OK   = 1;      // ผลรวมเป้าทั้งเดือนห่างจากเป้าที่กรอก ≤1% = ตรง
  const TGT_M_WARN = 5;      // ≤5% = เตือน · เกินนั้น = เชื่อไม่ได้
  const TGT_MIN_DAYS = 7;    // มีข้อมูลน้อยกว่านี้ ยังตัดสินเดือนไม่ได้
  const TGT_DAY_TOL  = 0.02; // เป้าสิ้นวัน vs ผลรวมเป้า 3 ผลัด ต่างกันได้ 2%
  const TGT_DAY_LO = 0.45, TGT_DAY_HI = 2.2;  // เป้ารายวันเทียบเป้าเฉลี่ยต่อวัน (เผื่อความเหวี่ยงตามวันในสัปดาห์)

  const _tgtNum = v => (v == null || v === '' || isNaN(Number(v))) ? null : Number(v);
  const _tgtPer = d => String(d || '').slice(0, 7);
  const _tgtK   = (b, d) => String(b == null ? '' : b) + '|' + String(d == null ? '' : d);
  const _tgtB   = n => Math.round(Number(n) || 0).toLocaleString('th-TH');
  const _tgtPct1 = n => Math.round(Number(n) * 10) / 10;

  // '2026-11-25' → '25 พ.ย.' (อ่านง่ายในข้อความเตือน)
  const _TGT_MN = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
  function _tgtD(d) {
    const s = String(d || ''); if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
    return Number(s.slice(8, 10)) + ' ' + (_TGT_MN[Number(s.slice(5, 7)) - 1] || s.slice(5, 7));
  }
  // ทุกวันตั้งแต่ a ถึง b (รวมปลายทั้งสอง) — ใช้หาวันที่ขาดรายงานในช่วงที่เห็น
  function _tgtSpan(a, b) {
    const out = [];
    if (!a || !b) return out;
    const s = new Date(a + 'T00:00:00Z'), e = new Date(b + 'T00:00:00Z');
    if (!(s <= e)) return out;
    for (let t = s.getTime(); t <= e.getTime(); t += 86400000) out.push(new Date(t).toISOString().slice(0, 10));
    return out;
  }

  // จำนวนวันในเดือน 'YYYY-MM'
  function _tgtDays(period) {
    const y = Number(String(period).slice(0, 4)), m = Number(String(period).slice(5, 7));
    if (!y || !m) return 30;
    return new Date(y, m, 0).getDate();
  }

  // เกณฑ์ตัดสินเดือน — ข้อมูลยิ่งน้อยยิ่งต้องใจกว้าง เพราะเป้ารายวันเหวี่ยงตามวันในสัปดาห์
  // (ครบเดือนแล้วใช้เกณฑ์ตรง ๆ · ยังไม่ครบใช้ 3% + 12/√n)
  function _tgtTol(nDays, full) {
    if (full) return TGT_M_WARN;
    return Math.max(TGT_M_WARN, Math.round((3 + 12 / Math.sqrt(Math.max(1, nDays))) * 10) / 10);
  }

  // ---------- ตัวหลัก ----------
  // sales: แถว sales_daily ที่มี branch_id, sale_date, shift, target_total, sales_total
  // today: 'YYYY-MM-DD' ตามเวลาไทย (วันนี้ยังขายไม่จบวัน ไม่เอามาตัดสิน)
  async function _tgtAudit(sales, today, getGoals) {
    const rows = (sales || []).filter(r => r && r.branch_id && r.sale_date);
    const out = { ok: true, goal_missing: false, month: {}, day: {} };
    if (!rows.length) return out;

    // ---- 1) เป้าเดือนที่กรอกไว้ ----
    const brs = [...new Set(rows.map(r => String(r.branch_id)))];
    const pds = [...new Set(rows.map(r => _tgtPer(r.sale_date)))];
    const goal = {};
    try {
      const g = await getGoals(brs, pds);
      (g || []).forEach(x => { goal[_tgtK(x.branch_id, x.period)] = x; });
    } catch (e) { out.goal_missing = true; }   // ยังไม่ได้รัน branch_goals.sql — ตรวจเท่าที่ตรวจได้

    // ---- 2) รวมรายวัน ----
    rows.forEach(r => {
      const k = _tgtK(r.branch_id, r.sale_date);
      const o = out.day[k] || (out.day[k] = { branch_id: String(r.branch_id), sale_date: r.sale_date,
        eod_t: null, eod_s: null, sh_t: 0, sh_s: 0, sh_n: 0, sh_tn: 0 });
      const t = _tgtNum(r.target_total), s = _tgtNum(r.sales_total);
      if (String(r.shift) === TGT_EOD) { if (t != null) o.eod_t = t; if (s != null) o.eod_s = s; return; }
      if (TGT_SHIFTS.indexOf(String(r.shift)) < 0) return;
      o.sh_n++;
      if (t != null && t > 0) { o.sh_t += t; o.sh_tn++; }
      if (s != null) o.sh_s += s;
    });

    // ---- 3) สรุปรายเดือน ----
    //   ★ เทียบกับ "ช่วงวันที่เห็นจริง" (วันแรกถึงวันสุดท้ายที่มีรายงาน) ไม่ใช่จำนวนวันที่มีข้อมูล
    //   ถ้าเฉลี่ยตามจำนวนวันที่มีข้อมูล วันที่ขาดรายงานไปเลยจะถูกยกโทษให้เงียบ ๆ
    //   ซึ่งคือเคสจริงของ 10775 พ.ย. (ขาดวันที่ 25) — ต้องให้มันโผล่ ไม่ใช่กลบ
    const mAgg = {};
    Object.keys(out.day).forEach(k => {
      const d = out.day[k], p = _tgtPer(d.sale_date), mk = _tgtK(d.branch_id, p);
      const m = mAgg[mk] || (mAgg[mk] = { branch_id: d.branch_id, period: p,
        line_eod: 0, days_eod: 0, line_shift: 0, days_shift: 0, days: 0,
        from: null, to: null, have: {} });
      const past = !today || d.sale_date < today;      // วันนี้ยังไม่จบวัน ไม่เอามารวมตัดสิน
      if (!past) return;
      m.days++;
      if (!m.from || d.sale_date < m.from) m.from = d.sale_date;
      if (!m.to || d.sale_date > m.to) m.to = d.sale_date;
      const dayT = (d.eod_t != null && d.eod_t > 0) ? d.eod_t : (d.sh_tn === 3 ? d.sh_t : null);
      if (dayT != null) m.have[d.sale_date] = 1;
      if (d.eod_t != null && d.eod_t > 0) { m.line_eod += d.eod_t; m.days_eod++; }
      if (d.sh_tn === 3) { m.line_shift += d.sh_t; m.days_shift++; }
    });

    Object.keys(mAgg).forEach(mk => {
      const m = mAgg[mk], g = goal[mk] || null;
      const dim = _tgtDays(m.period);
      // วันในช่วงที่เห็น ที่ไม่มีเป้ารายวันเลย = ขาดรายงาน
      const span = _tgtSpan(m.from, m.to);
      const missing = span.filter(d => !m.have[d]);
      // ใช้แถวสิ้นวันเป็นตัวเทียบถ้ามีมากกว่า ไม่มีค่อยใช้ผลรวมรายผลัด (กติกาเดียวกับหน้าเทียบสาขา)
      const useEod = m.days_eod >= m.days_shift;
      const ref = useEod ? 'eod' : 'shift';
      const line = useEod ? m.line_eod : m.line_shift;
      const nDays = useEod ? m.days_eod : m.days_shift;
      const gv = g ? _tgtNum(g.g_sale_total) : null;
      const o = { branch_id: m.branch_id, period: m.period, days_in_month: dim,
        goal: gv, goal_filled_at: g ? (g.goal_filled_at || null) : null,
        line_eod: Math.round(m.line_eod), days_eod: m.days_eod,
        line_shift: Math.round(m.line_shift), days_shift: m.days_shift,
        ref, line: Math.round(line), days: nDays,
        from: m.from, to: m.to, span_days: span.length,
        days_missing: missing.length, missing_days: missing.slice(0, 12),
        day_target: (gv != null && gv > 0) ? (gv / dim) : null,
        expect: null, diff: null, diff_pct: null, tol: null, level: 'nogoal', why: '', verdict: '' };
      // ★ ขาดรายงานเป็นปัญหา "ความครบ" คนละเรื่องกับ "คีย์ถูกไหม" — ต้องบอกแยกกัน
      //   แต่ก็ทำให้ผลรวมเดือนต่ำกว่าเป้าโดยปริยาย ห้ามไปโทษว่าสาขาทำยอดไม่ถึง
      o.miss_why = missing.length
        ? ('ขาดรายงานยอดขาย ' + missing.length + ' วัน (' + missing.slice(0, 5).map(_tgtD).join(', ')
           + (missing.length > 5 ? ' และอีก ' + (missing.length - 5) + ' วัน' : '')
           + ') — ผลรวมเดือนจึงต่ำกว่าเป้าโดยปริยาย ไม่ใช่เพราะสาขาทำยอดไม่ถึง')
        : '';

      if (gv == null || !(gv > 0)) {
        o.level = 'nogoal';
        o.verdict = out.goal_missing ? 'ยังไม่ได้ติดตั้งเมนูเป้าหมายรายเดือน' : 'ยังไม่ได้ลงเป้ายอดขายเดือนนี้ — เทียบไม่ได้';
        o.why = out.goal_missing
          ? 'ยังไม่ได้ติดตั้งเมนูเป้าหมายรายเดือน — สอบทานเป้าในไลน์กับของจริงไม่ได้'
          : ('ยังไม่ได้ลงเป้ายอดขายเดือน ' + m.period + ' ของสาขานี้ — เทียบความถูกต้องของเป้าในไลน์ไม่ได้');
      } else if (!nDays) {
        o.level = 'early'; o.verdict = 'ยังไม่มีเป้ารายวันในไลน์ให้สอบทาน'; o.why = o.verdict;
      } else {
        const full = span.length >= dim - 1;
        // เทียบกับเป้าของ "ช่วงวันที่เห็น" — วันที่ขาดรายงานอยู่ในช่วงนี้ด้วย จะได้ไม่ถูกกลบ
        o.expect = Math.round(gv * span.length / dim);
        o.diff = Math.round(line - o.expect);
        o.diff_pct = _tgtPct1((line - o.expect) / o.expect * 100);
        o.tol = _tgtTol(span.length, full);
        const ad = Math.abs(o.diff_pct);
        const head = 'เป้าในไลน์ ' + _tgtD(m.from) + '–' + _tgtD(m.to) + ' รวม ' + _tgtB(line) + ' บาท';
        const vs = (o.diff < 0 ? 'ต่ำกว่า' : 'สูงกว่า') + 'เป้าที่ลงไว้ช่วงเดียวกัน ' + _tgtB(Math.abs(o.diff))
          + ' บาท (' + (o.diff_pct >= 0 ? '+' : '') + o.diff_pct + '%)';
        // verdict = คำตัดสินล้วน ๆ ไม่ซ้ำตัวเลขที่หน้าเว็บโชว์อยู่แล้ว · why = ประโยคเต็มสำหรับที่ที่ไม่มีตัวเลขให้ดู
        if (span.length < TGT_MIN_DAYS && !full) {
          o.level = 'early';
          o.verdict = 'มีข้อมูลเพียง ' + span.length + ' วัน — ยังตัดสินไม่ได้ว่าเป้าในไลน์ตรงกับเป้าที่ลงไว้หรือไม่';
          o.why = o.verdict;
        } else if (ad <= TGT_M_OK) {
          o.level = 'ok';
          o.verdict = 'เป้าในไลน์ตรงกับเป้าที่ลงไว้ — เชื่อถือได้';
          o.why = head + ' ตรงกับเป้าที่ลงไว้ (ต่าง ' + (o.diff_pct >= 0 ? '+' : '') + o.diff_pct + '%) — เชื่อถือได้';
        } else if (ad <= o.tol) {
          o.level = 'warn';
          o.verdict = 'พอใช้เทียบได้ แต่มีบางวันคีย์คลาดไป';
          o.why = head + ' ' + vs + ' — ' + o.verdict;
        } else {
          o.level = 'bad';
          o.verdict = 'เป้าในไลน์เดือนนี้เชื่อไม่ได้ ไม่เอามาคิด % ทำเป้า';
          o.why = head + ' ' + vs + ' — ' + o.verdict;
        }
        // ขาดรายงานแล้วจะบอกว่า "ตรงเป๊ะ" ไม่ได้ — ต้องเตือนไว้เสมอ
        if (missing.length && o.level === 'ok') { o.level = 'warn'; o.verdict = 'เป้าวันอื่นตรง แต่ยังขาดรายงานบางวัน'; }
        if (missing.length) o.why = (o.why ? o.why + ' · ' : '') + o.miss_why;
      }
      out.month[mk] = o;
    });

    // ---- 4) ตัดสินรายวัน ----
    Object.keys(out.day).forEach(k => {
      const d = out.day[k], p = _tgtPer(d.sale_date), m = out.month[_tgtK(d.branch_id, p)] || {};
      const partial = !!today && d.sale_date >= today;
      const dayT = (d.eod_t != null && d.eod_t > 0) ? d.eod_t : (d.sh_tn === 3 ? d.sh_t : null);
      d.day_target = dayT;
      d.split_diff = null; d.split_ok = null;
      const flags = [];

      // 4.1 เป้ารายผลัดครบ 3 ผลัดไหม (ไม่ต้องมีเป้าเดือนก็ตรวจได้)
      if (d.sh_n > 0 && d.sh_tn < d.sh_n) flags.push({ c: 'tgt_missing_shift',
        w: 'เป้ารายผลัดขาด ' + (d.sh_n - d.sh_tn) + ' จาก ' + d.sh_n + ' ผลัด' });

      // 4.2 เป้าสิ้นวัน ≈ ผลรวมเป้า 3 ผลัด (จับเคสคีย์เป้าตกไปทั้งผลัด)
      if (d.eod_t != null && d.eod_t > 0 && d.sh_tn === 3) {
        d.split_diff = Math.round(d.sh_t - d.eod_t);
        d.split_ok = Math.abs(d.sh_t - d.eod_t) <= d.eod_t * TGT_DAY_TOL;
        if (!d.split_ok) {
          // ★ ถ้ามีเป้าเดือนให้เทียบ บอกได้ว่าสองตัวนี้ "ตัวไหนน่าจะถูก" — แต่ไม่เอาไปคิด % แทนกันเอง
          //   เป็นข้อมูลให้คนกดแก้ ไม่ใช่ให้ระบบเดาเองเงียบ ๆ
          let hint = 'ไม่รู้ว่าผลัดไหนคีย์ผิด';
          if (m.day_target != null && m.day_target > 0) {
            const de = Math.abs(d.eod_t / m.day_target - 1), ds = Math.abs(d.sh_t / m.day_target - 1);
            if (de > ds * 2) { d.split_pick = 'shift'; d.split_suggest = Math.round(d.sh_t);
              hint = 'เทียบเป้าเฉลี่ยต่อวัน (' + _tgtB(m.day_target) + ') แล้ว ผลรวมรายผลัดน่าจะถูก — ช่องเป้าสิ้นวันน่าจะเป็น ' + _tgtB(d.sh_t); }
            else if (ds > de * 2) { d.split_pick = 'eod'; d.split_suggest = Math.round(d.eod_t);
              hint = 'เทียบเป้าเฉลี่ยต่อวัน (' + _tgtB(m.day_target) + ') แล้ว เป้าสิ้นวันน่าจะถูก — เป้ารายผลัดวันนี้คีย์ผิด'; }
          }
          d.split_hint = hint;
          flags.push({ c: 'tgt_split',
            w: 'ผลรวมเป้า 3 ผลัด (' + _tgtB(d.sh_t) + ') ไม่เท่าเป้าสิ้นวัน (' + _tgtB(d.eod_t) + ') ต่าง '
               + (d.split_diff >= 0 ? '+' : '') + _tgtB(d.split_diff) + ' บาท — ' + hint });
        }
      }

      // 4.3 เป้ารายวันห่างจากเป้าเฉลี่ยต่อวันของเดือนที่ลงไว้
      if (dayT != null && m.day_target != null && m.day_target > 0) {
        const ratio = dayT / m.day_target;
        d.day_ratio = _tgtPct1(ratio * 100);
        if (ratio < TGT_DAY_LO || ratio > TGT_DAY_HI) flags.push({ c: 'tgt_off_month',
          w: 'เป้าวันนี้ ' + _tgtB(dayT) + ' เทียบเป้าเฉลี่ยต่อวันจากเป้าที่ลงไว้ (' + _tgtB(m.day_target)
             + ') = ' + d.day_ratio + '% — ห่างเกินที่เป้ารายวันจะเหวี่ยงได้' });
      }

      d.flags = flags;
      d.month_level = m.level || 'nogoal';
      d.partial = partial;
      // เอาเป้ารายวันไปคิด % ได้ไหม
      d.day_ok = !!(dayT != null && dayT > 0) && m.level !== 'bad'
        && !flags.some(f => f.c === 'tgt_off_month');
      // เอาเป้ารายผลัดไปคิด % ได้ไหม (เข้มกว่า — ต้องแบ่งผลัดถูกด้วย)
      d.shift_ok = d.day_ok && d.sh_tn === d.sh_n && d.split_ok !== false;
      d.level = flags.length ? 'bad' : (m.level === 'bad' ? 'bad' : (m.level === 'warn' ? 'warn' : 'ok'));
      d.why = flags.map(f => f.w).join(' · ') || (m.level === 'bad' ? m.why : '');
    });

    return out;
  }

  // ตัวช่วยฝั่งเรียกใช้ — ถามสั้น ๆ ว่าแถวนี้เอาเป้าไปคิด % ได้ไหม
  function _tgtShiftOk(aud, branch, date) {
    const d = aud && aud.day && aud.day[_tgtK(branch, date)];
    return d ? !!d.shift_ok : true;        // ไม่มีข้อมูลตรวจ = ไม่ตัดสิน (ปล่อยด่านเดิมทำงาน)
  }
  function _tgtDayOk(aud, branch, date) {
    const d = aud && aud.day && aud.day[_tgtK(branch, date)];
    return d ? !!d.day_ok : true;
  }
  function _tgtWhy(aud, branch, date) {
    const d = aud && aud.day && aud.day[_tgtK(branch, date)];
    return d ? (d.why || '') : '';
  }
  function _tgtMonth(aud, branch, date) {
    return (aud && aud.month && aud.month[_tgtK(branch, _tgtPer(date))]) || null;
  }

  // ---------- ตัวห่อที่ผูกกับฐานข้อมูล ----------
  // เรียกจากทุกจุดที่ต้องใช้เป้า — โหลดเป้าเดือนเองครั้งเดียว
  async function _tgtGoals(brs, pds) {
    const { data, error } = await sb().from('branch_goals')
      .select('branch_id,period,g_sale_total,goal_filled_at')
      .in('branch_id', brs).in('period', pds);
    if (error) throw error;
    return data || [];
  }
  async function _tgtAuditDB(sales) {
    try { return await _tgtAudit(sales, bkkToday(), _tgtGoals); }
    catch (e) { return { ok: false, goal_missing: true, month: {}, day: {} }; }   // ตรวจไม่ได้ก็ต้องไม่ทำให้หน้าพัง
  }
  // สรุปรายเดือนแบบเบา ๆ สำหรับส่งขึ้นหน้าเว็บ
  function _tgtMonthList(aud) {
    if (!aud || !aud.month) return [];
    return Object.keys(aud.month).sort().map(k => aud.month[k]);
  }

  const SALES_SHIFT_CODE = { 'เช้า': 'M', 'บ่าย': 'A', 'ดึก': 'N' };
  async function hrSalesShift(p) {
    p = p || {};
    const start = p.start, end = p.end;
    if (!start || !end) return { ok: false, error: 'ระบุช่วงวันที่' };
    const br = p.branch_id ? String(p.branch_id) : '';
    // ★ คอลัมน์ edited_* มีเฉพาะเมื่อรัน supabase/sales_edit.sql แล้ว — ยังไม่รันก็ต้องใช้งานได้ตามปกติ
    const SALES_COLS = 'branch_id,sale_date,shift,target_total,sales_total,sales_product,sales_card,customers,per_head';
    const qSalesCols = (cols) => () => { let x = sb().from('sales_daily')
      .select(cols).gte('sale_date', start).lte('sale_date', end).order('id');
      if (br) x = x.eq('branch_id', br); return x; };
    const qSales = qSalesCols(SALES_COLS + ',edited_at,edited_by,edit_note');
    const qLead = () => { let x = sb().from('shift_leads').select('branch_id,work_date,shift_id,emp_id,emp_name')
      .gte('work_date', start).lte('work_date', end).order('id');
      if (br) x = x.eq('branch_id', br); return x; };
    const qSch = () => { let x = sb().from('schedules').select('emp_id,branch_id,work_date,shift_id,note')
      .gte('work_date', start).lte('work_date', end).order('id');
      if (br) x = x.eq('branch_id', br); return x; };
    const qAtt = () => sb().from('attendance').select('emp_id,work_date,check_in')
      .not('check_in', 'is', null).gte('work_date', start).lte('work_date', end).order('id');
    let salesP;
    try { salesP = await fetchPaged(qSales); }
    catch (e) { salesP = await fetchPaged(qSalesCols(SALES_COLS)); }   // ยังไม่ได้รัน sales_edit.sql
    const [sales, leads, sch, att, shR, brR] = await Promise.all([
      salesP, fetchPaged(qLead), fetchPaged(qSch), fetchPaged(qAtt),
      sb().from('shifts').select('shift_id,name,main_shift'),
      sb().from('branches').select('branch_id,name'),
    ]);
    const grpOf = {}; (shR.data || []).forEach(x => { grpOf[x.shift_id] = x.main_shift || x.shift_id; });
    const bn = {}; (brR.data || []).forEach(b => { bn[b.branch_id] = b.name; });
    // จำนวนคนในกะ — ตัดเวรเฉพาะกิจที่ไม่มีใครมาลงเวลา (กติกาเดียวกับหน้าวินัย)
    const staff = {};
    dropPhantomAdhoc(sch, workedKeySet(att)).forEach(x => {
      if (!x.shift_id) return;
      const g = grpOf[x.shift_id] || x.shift_id;
      const k = (x.branch_id || '') + '|' + x.work_date + '|' + g;
      (staff[k] || (staff[k] = new Set())).add(x.emp_id);
    });
    const leadBy = {};
    leads.forEach(l => { leadBy[(l.branch_id || '') + '|' + l.work_date + '|' + (grpOf[l.shift_id] || l.shift_id)] = l.emp_name || l.emp_id; });
    // ★ 3 ธ.ค. 69 — สอบทานเป้าในไลน์กับเป้าเดือนที่ ผจก. ลงไว้ตั้งแต่วันที่ 1
    const aud = await _tgtAuditDB(sales);
    const rows = sales.map(x => {
      const code = SALES_SHIFT_CODE[x.shift] || null;
      const k = (x.branch_id || '') + '|' + x.sale_date + '|' + code;
      const ad = aud.day[_tgtK(x.branch_id, x.sale_date)] || null;
      const isEod = String(x.shift) === TGT_EOD;
      return {
        tgt_ok: ad ? (isEod ? !!ad.day_ok : !!ad.shift_ok) : true,
        tgt_why: ad ? (ad.why || '') : '',
        tgt_level: ad ? ad.level : 'ok',
        tgt_partial: ad ? !!ad.partial : false,
        branch_id: x.branch_id, branch_name: bn[x.branch_id] || x.branch_id,
        sale_date: x.sale_date, shift: x.shift, shift_code: code,
        target_total: +x.target_total || 0, sales_total: +x.sales_total || 0,
        sales_product: +x.sales_product || 0, sales_card: +x.sales_card || 0,
        customers: +x.customers || 0, per_head: +x.per_head || 0,
        edited_at: x.edited_at || null, edited_by: x.edited_by || '', edit_note: x.edit_note || '',
        lead_name: code ? (leadBy[k] || '') : '',
        staff_n: code ? ((staff[k] || { size: 0 }).size) : 0,
      };
    });
    return { ok: true, start, end, rows,
             tgt_month: _tgtMonthList(aud), tgt_goal_missing: !!aud.goal_missing };
  }

  // ★ 17 พ.ย. 69 — แก้ยอดขายรายผลัดในแอป (กรณีพนักงานคีย์ในไลน์มาผิด)
  //   แก้ได้ 3 ช่อง: เป้า · ยอดขาย · ลูกค้า — ยอดต่อหัวคำนวณใหม่ให้เอง
  //   เก็บค่าเดิมครั้งแรกไว้ใน orig (กู้คืนได้) + บันทึกว่าใครแก้ เมื่อไร เพราะอะไร
  //   ★ ค่าที่แก้มือ "ชนะเสมอ" — ถ้านำเข้าแชทไลน์ทับทีหลัง ระบบจะคงค่าที่แก้ไว้ (ดู _salesKeepEdited)
  //   ต้องรัน supabase/sales_edit.sql ก่อน (เพิ่มคอลัมน์ edited_at/edited_by/edit_note/orig)
  const SALES_EDIT_MAX = 2000000;
  async function hrSalesUpdate(p) {
    p = p || {};
    const br = String(p.branch_id || ''), date = String(p.sale_date || ''), sh = String(p.shift || '');
    if (!br || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !sh) return { ok: false, error: 'ข้อมูลไม่ครบ (สาขา/วันที่/ผลัด)' };
    const num = (v) => { if (v === '' || v === null || v === undefined) return null; const n = Number(String(v).replace(/,/g, '')); return isFinite(n) ? n : NaN; };
    const tgt = num(p.target_total), sale = num(p.sales_total), cust = num(p.customers);
    // ★ 19 พ.ย. 69 — เปิดให้แก้ All Cafe กับ Delivery ด้วย เพราะเป็น 2 ช่องที่คีย์ผิดหน่วยบ่อยที่สุด
    //   (เคสจริง: กรอกยอดเงินเดลิเวอรี 5,026 ลงช่องจำนวนบิล ซึ่งปกติ 12 บิล)
    //   ส่งค่าว่าง = ไม่เปลี่ยน · ส่งคำว่า clear = ล้างเป็น "ไม่มีข้อมูล" (ไม่ใช่ 0 ที่จะกดค่าเฉลี่ยลง)
    const CLR = v => String(v || '').trim().toLowerCase() === 'clear';
    const cafe = CLR(p.allcafe_cups) ? 'clear' : num(p.allcafe_cups);
    const deliv = CLR(p.delivery_bills) ? 'clear' : num(p.delivery_bills);
    for (const [k, v] of [['เป้า', tgt], ['ยอดขาย', sale], ['ลูกค้า', cust], ['All Cafe', cafe], ['Delivery', deliv]]) {
      if (v === null || v === 'clear') continue;
      if (isNaN(v) || v < 0) return { ok: false, error: k + ' ต้องเป็นตัวเลขไม่ติดลบ' };
      if (v > SALES_EDIT_MAX) return { ok: false, error: k + ' ดูสูงผิดปกติ (เกิน ' + SALES_EDIT_MAX.toLocaleString() + ') — ตรวจอีกครั้ง' };
    }
    const { data: cur, error: e0 } = await sb().from('sales_daily')
      .select('*').eq('branch_id', br).eq('sale_date', date).eq('shift', sh).maybeSingle();
    if (e0) return { ok: false, error: e0.message };
    if (!cur) return { ok: false, error: 'ไม่พบรายการนี้ (สาขา/วันที่/ผลัด)' };
    const upd = {};
    if (tgt !== null)  upd.target_total = tgt;
    if (sale !== null) upd.sales_total  = sale;
    if (cust !== null) upd.customers    = cust;
    if (cafe !== null)  upd.allcafe_cups   = (cafe === 'clear') ? null : cafe;
    if (deliv !== null) upd.delivery_bills = (deliv === 'clear') ? null : deliv;
    if (!Object.keys(upd).length) return { ok: false, error: 'ไม่มีอะไรเปลี่ยน' };
    const nSale = upd.sales_total != null ? upd.sales_total : (+cur.sales_total || 0);
    const nCust = upd.customers != null ? upd.customers : (+cur.customers || 0);
    upd.per_head = nCust > 0 ? Math.round(nSale / nCust * 100) / 100 : null;
    upd.edited_at = new Date().toISOString();
    upd.edited_by = String(p.actor || 'HR').slice(0, 120);
    upd.edit_note = String(p.note || '').slice(0, 300);
    // เก็บค่าก่อนแก้ไว้ครั้งแรกครั้งเดียว — แก้ซ้ำรอบหลังยังย้อนกลับไปหาค่าจากไลน์ได้
    if (!cur.orig) upd.orig = { target_total: cur.target_total, sales_total: cur.sales_total, customers: cur.customers, per_head: cur.per_head,
      allcafe_cups: cur.allcafe_cups, delivery_bills: cur.delivery_bills };
    // จดค่าก่อนแก้ไว้ก่อนยิง update (อ่านจากแถวเดิมหลังอัปเดตไม่ได้)
    const was0 = { t: cur.target_total, s: cur.sales_total, c: cur.customers, f: cur.allcafe_cups, d: cur.delivery_bills };
    const { error } = await sb().from('sales_daily').update(upd)
      .eq('branch_id', br).eq('sale_date', date).eq('shift', sh);
    if (error) return { ok: false, error: (/column .* does not exist/i.test(error.message) ? 'ยังไม่ได้รัน supabase/sales_edit.sql — ' : '') + error.message };
    const was = [];
    if (upd.target_total != null && +was0.t !== upd.target_total) was.push('เป้า ' + (was0.t == null ? '—' : was0.t) + ' → ' + upd.target_total);
    if (upd.sales_total != null && +was0.s !== upd.sales_total)   was.push('ยอดขาย ' + (was0.s == null ? '—' : was0.s) + ' → ' + upd.sales_total);
    if (upd.customers != null && +was0.c !== upd.customers)       was.push('ลูกค้า ' + (was0.c == null ? '—' : was0.c) + ' → ' + upd.customers);
    if ('allcafe_cups' in upd && String(was0.f) !== String(upd.allcafe_cups))     was.push('All Cafe ' + (was0.f == null ? '—' : was0.f) + ' → ' + (upd.allcafe_cups == null ? 'ไม่มีข้อมูล' : upd.allcafe_cups));
    if ('delivery_bills' in upd && String(was0.d) !== String(upd.delivery_bills)) was.push('Delivery ' + (was0.d == null ? '—' : was0.d) + ' → ' + (upd.delivery_bills == null ? 'ไม่มีข้อมูล' : upd.delivery_bills));
    await logAct('แก้ยอดขายรายผลัด', null, date + ' ' + sh + ' สาขา ' + br + ' · ' + (was.join(' · ') || 'ไม่มีตัวเลขเปลี่ยน') + (upd.edit_note ? (' · เหตุผล: ' + upd.edit_note) : ''), upd.edited_by);
    return { ok: true, changed: was };
  }

  // ★ ค่าที่ HR/ผจก. แก้มือ ต้องไม่ถูกการนำเข้าแชทไลน์ทับ
  //   รับแถวที่กำลังจะ upsert → คืนแถวเดิมที่ทับค่า 3 ช่องนั้นด้วยของที่แก้ไว้ (พร้อมธงว่าแก้แล้ว)
  async function _salesKeepEdited(rows) {
    if (!rows.length) return rows;
    const dates = [...new Set(rows.map(r => r.sale_date))].sort();
    let edited = [];
    try {
      edited = await fetchPaged(() => sb().from('sales_daily')
        .select('branch_id,sale_date,shift,target_total,sales_total,customers,per_head,edited_at,edited_by,edit_note,orig')
        .not('edited_at', 'is', null).gte('sale_date', dates[0]).lte('sale_date', dates[dates.length - 1]).order('id'));
    } catch (e) { return rows; }   // ยังไม่ได้รัน sales_edit.sql → ทำงานแบบเดิม
    if (!edited.length) return rows;
    const m = {}; edited.forEach(e => { m[e.branch_id + '|' + e.sale_date + '|' + e.shift] = e; });
    return rows.map(r => {
      const e = m[r.branch_id + '|' + r.sale_date + '|' + r.shift];
      if (!e) return r;
      return Object.assign({}, r, {
        target_total: e.target_total, sales_total: e.sales_total, customers: e.customers, per_head: e.per_head,
        edited_at: e.edited_at, edited_by: e.edited_by, edit_note: e.edit_note, orig: e.orig,
      });
    });
  }

  // ============================================================
  // ★ 18 พ.ย. 69 — ผลงานขายรายคน: ผูกยอดของ "กะ" เข้ากับ "คนที่มาทำงานกะนั้นจริง"
  // ------------------------------------------------------------
  // เจตนา: เก็บสถิติไว้คุย/โค้ชตอนประเมิน และดูว่าใครเข้ากะด้วยกันแล้วยอดดี
  // ข้อควรระวังที่ออกแบบเผื่อไว้:
  //   · ยอดดิบเทียบข้ามผลัดไม่ได้ (บ่ายคนเดินเยอะกว่าดึกหลายเท่า) → ใช้ "ดัชนี" เทียบกับ
  //     ค่าเฉลี่ยของผลัดเดียวกัน สาขาเดียวกัน ในช่วงที่เลือก (100 = เท่าค่าเฉลี่ย)
  //   · ยอดเป็นของทีม ไม่ใช่ของคนเดียว → ทุกคนที่อยู่ในกะได้ค่าเดียวกัน และต้องมีจำนวนกะพอ
  //     (SALES_MIN_SHIFTS) ก่อนจะเอาไปตีความ
  //   · ตัวที่พนักงาน "คุมได้" จริง (All Cafe / ขนมจีบ / ซาลาเปา / Delivery / ยอดต่อหัว)
  //     แยกออกมาให้ดูต่างหาก เพราะไม่ขึ้นกับจำนวนคนเดินเข้าร้าน
  // ============================================================
  const SALES_MIN_SHIFTS = 5;     // น้อยกว่านี้ถือว่ายังสรุปไม่ได้
  const SALES_PAIR_MIN   = 5;     // คู่ที่เข้ากะด้วยกันน้อยกว่านี้ ไม่เอามาจัดอันดับ
  const _exNum = (ex, k) => { try { const a = ex && ex[k]; return Array.isArray(a) ? (+a[a.length - 1] || 0) : (+a || 0); } catch (e) { return 0; } };

  // คืน: rows (รายกะพร้อมดัชนี) · people (รวมรายคน) · pairs (คู่ที่เข้ากะด้วยกัน)
  async function _salesPeopleCore(start, end, branch) {
    const br = branch ? String(branch) : '';
    const qSales = (cols) => () => { let x = sb().from('sales_daily').select(cols)
      .gte('sale_date', start).lte('sale_date', end).order('id');
      if (br) x = x.eq('branch_id', br); return x; };
    const COLS = 'branch_id,sale_date,shift,target_total,sales_total,customers,allcafe_cups,delivery_bills,extra';
    // ★ 19 พ.ย. 69 — ดึง check_out มาด้วย เพื่อคิด "ชั่วโมงแรงงานจริง" ต่อกะ
    //   ของเดิมรู้แค่ว่าใครอยู่ในกะ แต่ไม่รู้ว่าใช้คนไปกี่ชั่วโมงกับยอดเท่านั้น
    const qAtt = () => { let x = sb().from('attendance').select('emp_id,work_date,shift_id,branch_id,check_in,check_out')
      .not('check_in', 'is', null).gte('work_date', start).lte('work_date', end).order('id'); return x; };
    const [sales, att, shR, empR, brR] = await Promise.all([
      fetchPaged(qSales(COLS)), fetchPaged(qAtt),
      sb().from('shifts').select('shift_id,main_shift'),
      sb().from('employees').select('emp_id,name,nickname,branch_id,is_manager,active,end_date'),
      sb().from('branches').select('branch_id,name'),
    ]);
    const grpOf = {}; (shR.data || []).forEach(x => { grpOf[x.shift_id] = x.main_shift || x.shift_id; });
    const bn = {}; (brR.data || []).forEach(b => { bn[b.branch_id] = b.name; });
    const emp = {}; (empR.data || []).forEach(e => { emp[e.emp_id] = e; });

    // ---- 1) แถวยอดรายกะ (เฉพาะ เช้า/บ่าย/ดึก) + กรองเป้าที่คีย์ผิดด้วยค่ากลาง ----
    const SANE = 2000000;
    let rows = sales.filter(x => SALES_SHIFT_CODE[x.shift] && (+x.sales_total || 0) > 0 && (+x.sales_total || 0) <= SANE)
      .map(x => ({
        branch_id: x.branch_id, branch_name: bn[x.branch_id] || x.branch_id,
        sale_date: x.sale_date, shift: x.shift, code: SALES_SHIFT_CODE[x.shift],
        sale: +x.sales_total || 0, tgt: +x.target_total || 0, customers: +x.customers || 0,
        cafe: +x.allcafe_cups || 0, deliv: +x.delivery_bills || 0,
        jeeb: _exNum(x.extra, 'khanomjeeb'), salapao: _exNum(x.extra, 'salapao'),
      }));
    // ★ 19 พ.ย. 69 — ยอดขายที่คีย์ตกหลัก (เคสจริง 16/10/69 ผลัดเช้า คีย์ 26.904 แทน 26,904)
    //   ถ้าไม่คัดออก กะนั้นจะถูกนับเป็น "ยอด 27 บาท" แล้วลากค่าเฉลี่ยของทุกคนในกะนั้นพังทั้งรอบ
    //   ต่ำกว่า 1/10 ของค่ากลางสาขานั้น × ผลัดนั้น = เชื่อไม่ได้ ตัดทิ้งทั้งแถว (ไม่ใช่แค่ไม่คิด %)
    {
      const g = {};
      rows.forEach(x => { if (x.sale > 0) (g[x.branch_id + '|' + x.shift] || (g[x.branch_id + '|' + x.shift] = [])).push(x.sale); });
      const med = {}; Object.keys(g).forEach(k => { const a = g[k].slice().sort((p, q) => p - q); med[k] = a[a.length >> 1]; });
      rows = rows.filter(x => { const m = med[x.branch_id + '|' + x.shift] || 0; return !(m > 0 && x.sale < m / 10); });
    }
    // ★ 3 ธ.ค. 69 — เป้าต้องผ่าน 2 ด่าน: ค่ากลางของผลัดนั้น (ด่านเดิม)
    //   และการสอบทานกับเป้าเดือนที่ ผจก. ลงไว้ (ด่านใหม่)
    //   ด่านเดิมเทียบเป้ากับเป้าในไลน์เอง ถ้าคีย์ต่ำทั้งเดือนอย่างเป็นระบบจะจับไม่ได้
    const tgtAud = await _tgtAuditDB(sales);
    let tgtCut = 0;
    {
      const g = {};
      rows.forEach(x => { if (x.tgt > 0) (g[x.branch_id + '|' + x.shift] || (g[x.branch_id + '|' + x.shift] = [])).push(x.tgt); });
      const med = {}; Object.keys(g).forEach(k => { const a = g[k].slice().sort((p, q) => p - q); med[k] = a[a.length >> 1]; });
      rows.forEach(x => {
        const m = med[x.branch_id + '|' + x.shift] || 0;
        const byMed = x.tgt > 0 && m > 0 && x.tgt >= m / 3 && x.tgt <= m * 3;
        const byGoal = _tgtShiftOk(tgtAud, x.branch_id, x.sale_date);
        if (byMed && !byGoal) tgtCut++;        // ด่านเดิมปล่อย แต่ด่านใหม่จับได้
        x.tok = byMed && byGoal;
        x.tgt_why = x.tok ? '' : (byGoal ? 'เป้าห่างจากค่ากลางของผลัดนี้' : _tgtWhy(tgtAud, x.branch_id, x.sale_date));
        x.pct = x.tok ? (x.sale / x.tgt * 100) : null;
      });
    }
    // ★ 19 พ.ย. 69 — จำนวนลูกค้า: ปัดเศษทศนิยมที่หลุดมาจากฟอร์ม · ค่าที่สลับช่องกับ "ยอดต่อหัว"
    //   (เคสจริง 12/10 บ่าย คีย์ลูกค้า 93 ต่อหัว 353 ซึ่งกลับกัน) ให้ถือว่าไม่มีข้อมูลลูกค้า
    {
      const g = {};
      rows.forEach(x => { if (x.customers > 0) (g[x.branch_id + '|' + x.shift] || (g[x.branch_id + '|' + x.shift] = [])).push(Math.round(x.customers)); });
      const med = {}; Object.keys(g).forEach(k => { const a = g[k].slice().sort((p, q) => p - q); med[k] = a[a.length >> 1]; });
      rows.forEach(x => {
        x.customers = Math.round(x.customers || 0);
        const m = med[x.branch_id + '|' + x.shift] || 0;
        if (m > 0 && x.customers > 0 && (x.customers < m / 3 || x.customers > m * 3)) x.customers = 0;
        x.head = x.customers > 0 ? (x.sale / x.customers) : null;
      });
    }
    // ★ ตัวเชียร์ขายที่คีย์ผิดหน่วย (เช่น กรอกยอดเงินเดลิเวอรี 5,026 ลงช่องจำนวนบิล ซึ่งปกติ 12 บิล)
    //   ค่าเดียวแบบนี้ดึงค่าเฉลี่ยของคนทั้งกะให้เพี้ยนทั้งรอบ → ถ้าเกิน 10 เท่าของค่ากลาง
    //   ของสาขานั้น × ผลัดนั้น ให้ถือว่า "ไม่มีข้อมูล" (null) ไม่ใช่ 0 จะได้ไม่กดค่าเฉลี่ยลงเช่นกัน
    {
      const CH = ['cafe', 'jeeb', 'salapao', 'deliv'];
      const g = {};
      rows.forEach(x => { const k = x.branch_id + '|' + x.shift; const o = g[k] || (g[k] = { cafe: [], jeeb: [], salapao: [], deliv: [] });
        CH.forEach(f => { if (x[f] > 0) o[f].push(x[f]); }); });
      rows.forEach(x => {
        const o = g[x.branch_id + '|' + x.shift] || {};
        CH.forEach(f => {
          const a = (o[f] || []).slice().sort((p, q) => p - q);
          const m = a.length ? a[a.length >> 1] : 0;
          if (m > 0 && x[f] > m * 10) x[f] = null;
        });
      });
    }
    // ---- 2) ค่าเฉลี่ยของผลัดเดียวกัน สาขาเดียวกัน → ดัชนี 100 ----
    const base = {};
    rows.forEach(x => { const k = x.branch_id + '|' + x.shift; (base[k] || (base[k] = [])).push(x); });
    const avgOf = (a, f) => { const v = a.map(f).filter(z => z != null && isFinite(z)); return v.length ? v.reduce((s, z) => s + z, 0) / v.length : null; };
    const baseAvg = {};
    Object.keys(base).forEach(k => {
      baseAvg[k] = { sale: avgOf(base[k], x => x.sale), pct: avgOf(base[k], x => x.pct), head: avgOf(base[k], x => x.head),
        cafe: avgOf(base[k], x => x.cafe), jeeb: avgOf(base[k], x => x.jeeb), salapao: avgOf(base[k], x => x.salapao), deliv: avgOf(base[k], x => x.deliv) };   // avgOf ข้าม null ให้แล้ว
    });
    rows.forEach(x => {
      const b = baseAvg[x.branch_id + '|' + x.shift] || {};
      x.idx_sale = (b.sale > 0) ? (x.sale / b.sale * 100) : null;
      x.idx_pct  = (x.pct != null && b.pct > 0) ? (x.pct / b.pct * 100) : null;
      x.idx_head = (x.head != null && b.head > 0) ? (x.head / b.head * 100) : null;
    });
    const byKey = {}; rows.forEach(x => { byKey[x.branch_id + '|' + x.sale_date + '|' + x.code] = x; });

    // ---- 3) ใครอยู่กะไหน (ลงเวลาจริงเท่านั้น) ----
    const crew = {};
    // ★ 19 พ.ย. 69 — ชั่วโมงแรงงานจริงของแต่ละกะ (รวมเวลาพัก เพราะเป็นเวลาที่จ่ายค่าแรง)
    //   ใช้เฉพาะแถวที่ปิดกะแล้วและเวลาสมเหตุสมผล (0–20 ชม.) กันแถวค้างเปิด/ลงเวลาเพี้ยน
    const manH = {}, manN = {};
    att.forEach(a => {
      const code = grpOf[a.shift_id] || a.shift_id;
      const k = (a.branch_id || '') + '|' + a.work_date + '|' + code;
      if (!byKey[k]) return;                       // กะที่ไม่มียอดขาย ไม่นับ
      (crew[k] || (crew[k] = new Set())).add(a.emp_id);
      if (!a.check_out) return;
      const h = (Date.parse(a.check_out) - Date.parse(a.check_in)) / 3600000;
      if (!(h > 0 && h < 20)) return;
      manH[k] = (manH[k] || 0) + h; manN[k] = (manN[k] || 0) + 1;
    });

    // ---- 4) รวมรายคน ----
    const P = {};
    Object.keys(crew).forEach(k => {
      const x = byKey[k];
      crew[k].forEach(id => {
        const o = P[id] || (P[id] = { emp_id: id, name: (emp[id] || {}).name || id, nickname: (emp[id] || {}).nickname || '',
          branch_id: (emp[id] || {}).branch_id || '', is_manager: !!(emp[id] || {}).is_manager,
          n: 0, by_shift: {}, sale: [], pct: [], head: [], idx_sale: [], idx_pct: [], idx_head: [],
          cafe: [], jeeb: [], salapao: [], deliv: [], hit: 0, nt: 0, crewN: [] });
        o.n++;
        o.by_shift[x.shift] = (o.by_shift[x.shift] || 0) + 1;
        o.sale.push(x.sale); o.crewN.push(crew[k].size);
        if (x.pct != null) { o.pct.push(x.pct); o.nt++; if (x.sale >= x.tgt) o.hit++; }
        if (x.head != null) o.head.push(x.head);
        ['idx_sale', 'idx_pct', 'idx_head'].forEach(f => { if (x[f] != null) o[f].push(x[f]); });
        ['cafe', 'jeeb', 'salapao', 'deliv'].forEach(f => { if (x[f] != null) o[f].push(x[f]); });
      });
    });
    const mean = a => a.length ? a.reduce((s, z) => s + z, 0) / a.length : null;
    const r1 = v => v == null ? null : Math.round(v * 10) / 10;
    const people = Object.values(P).map(o => ({
      emp_id: o.emp_id, name: o.name, nickname: o.nickname, branch_id: o.branch_id, branch_name: bn[o.branch_id] || o.branch_id,
      is_manager: o.is_manager, shifts: o.n, by_shift: o.by_shift, crew_avg: r1(mean(o.crewN)),
      avg_sale: Math.round(mean(o.sale) || 0), avg_pct: r1(mean(o.pct)), avg_head: r1(mean(o.head)),
      idx_sale: r1(mean(o.idx_sale)), idx_pct: r1(mean(o.idx_pct)), idx_head: r1(mean(o.idx_head)),
      cafe: r1(mean(o.cafe)), jeeb: r1(mean(o.jeeb)), salapao: r1(mean(o.salapao)), deliv: r1(mean(o.deliv)),
      hit: o.hit, nt: o.nt, hit_pct: o.nt ? Math.round(o.hit / o.nt * 100) : null,
      enough: o.n >= SALES_MIN_SHIFTS,
    }));

    // ★ 24 พ.ย. 69 — ถ่วงน้ำหนักตามจำนวนกะ ก่อนเอามาจัดอันดับ
    //   ปัญหาจริงที่เจอ: คนเข้ากะน้อยไปกองอยู่ทั้งหัวตารางและท้ายตาราง ไม่ใช่เพราะเก่งหรือแย่ แต่เพราะตัวอย่างน้อย
    //   วัดจากข้อมูลจริง (พ.ย. 69 · 48 คน · 716 กะ): ความสัมพันธ์ จำนวนกะ ↔ %ทำเป้า = -0.01 คือไม่มีเลย
    //   แต่การกระจายต่างกันชัด — กะ <12 เหวี่ยง ±17.6 จุด · กะ ≥12 เหวี่ยง ±13.0 จุด
    //   ที่ค่าเฉลี่ย 73% ความคลาดเคลื่อนจากดวงล้วน ๆ คือ 5 กะ ±20 จุด · 25 กะ ±9 จุด
    //   คนฝีมือกลาง ๆ มีโอกาส 15% ที่จะทำเป้าครบ 6/6 กะ → 100% จาก 6 กะ แทบไม่ได้บอกอะไร
    //   วิธีแก้: ดึงเข้าหาค่ากลางของกลุ่มตามจำนวนกะ กะยิ่งน้อยยิ่งถูกดึงแรง · เลขดิบยังเก็บไว้โชว์คู่กัน
    //   ตั้งใจไม่บวกแต้มให้คนอายุงานมาก เพราะนั่นคือเอานิ้วกดตาชั่งอีกข้าง ซึ่งไม่ยุติธรรมเหมือนกัน
    const SHRINK_K = 12;                       // เท่ากับสมมุติว่าทุกคนมี 12 กะ "ฝีมือกลาง ๆ" ติดตัวมาก่อน
    const totHit = people.reduce((s, p) => s + p.hit, 0);
    const totNt  = people.reduce((s, p) => s + p.nt, 0);
    const muHit  = totNt ? totHit / totNt : 0;
    const wilson = (h, n) => {                 // ช่วงความเชื่อมั่น 95% ของอัตราทำเป้า
      if (!n) return [null, null];
      const z = 1.96, p = h / n, d = 1 + z * z / n;
      const c = (p + z * z / (2 * n)) / d;
      const m = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d;
      return [Math.round(Math.max(0, c - m) * 100), Math.round(Math.min(1, c + m) * 100)];
    };
    const shrinkIdx = (v, n) => v == null ? null : r1((n * v + SHRINK_K * 100) / (n + SHRINK_K));
    people.forEach(p => {
      p.adj_hit_pct = p.nt ? Math.round((p.hit + SHRINK_K * muHit) / (p.nt + SHRINK_K) * 100) : null;
      const w = wilson(p.hit, p.nt); p.hit_lo = w[0]; p.hit_hi = w[1];
      p.swing = p.nt ? Math.round(Math.sqrt(muHit * (1 - muHit) / p.nt) * 100) : null;   // ±จุด ที่เป็นดวงล้วน ๆ
      p.adj_idx_pct  = shrinkIdx(p.idx_pct,  p.shifts);
      p.adj_idx_sale = shrinkIdx(p.idx_sale, p.shifts);
      p.adj_idx_head = shrinkIdx(p.idx_head, p.shifts);
      p.conf = p.shifts >= 20 ? 'high' : (p.shifts >= 12 ? 'mid' : 'low');
    });
    people.sort((a, b) => (b.adj_idx_pct || 0) - (a.adj_idx_pct || 0));

    // ---- 5) คู่ที่เข้ากะด้วยกัน ----
    const pairMap = {};
    Object.keys(crew).forEach(k => {
      const x = byKey[k];
      const ids = [...crew[k]].sort();
      for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
        const pk = ids[i] + '|' + ids[j];
        const o = pairMap[pk] || (pairMap[pk] = { a: ids[i], b: ids[j], n: 0, idx: [], pct: [], hit: 0, nt: 0, branch: x.branch_id });
        o.n++;
        if (x.idx_pct != null) o.idx.push(x.idx_pct);
        if (x.pct != null) { o.pct.push(x.pct); o.nt++; if (x.sale >= x.tgt) o.hit++; }
      }
    });
    const nmOf = id => ((emp[id] || {}).nickname || (emp[id] || {}).name || id);
    const pairs = Object.values(pairMap).filter(o => o.n >= SALES_PAIR_MIN && o.idx.length >= 3).map(o => ({
      a: o.a, b: o.b, a_name: nmOf(o.a), b_name: nmOf(o.b), branch_name: bn[o.branch] || o.branch,
      n: o.n, idx: r1(mean(o.idx)), avg_pct: r1(mean(o.pct)), hit: o.hit, nt: o.nt,
    })).sort((x, y) => (y.idx || 0) - (x.idx || 0));

    // ---- 6) ★ 19 พ.ย. 69 — รายชื่อทั้งทีมของแต่ละกะ (ใช้ตอนจัดจ็อบ)
    //   ทีมเป๊ะ ๆ แทบไม่ซ้ำกัน (รอบจริง: 177 ทีม ซ้ำครั้งเดียว 141 ทีม) เพราะกะเช้า/บ่ายสลับคนทุกวัน
    //   จึงส่งทั้ง "บันทึกรายกะ" (ดูได้ทุกกะ) และ "ทีมที่ซ้ำ" (เฉพาะชุดที่พอเป็นสถิติ) ออกไปทั้งคู่
    const nmOf2 = id => ((emp[id] || {}).nickname || (emp[id] || {}).name || id);
    const shiftRows = Object.keys(crew).map(k => {
      const x = byKey[k];
      const ids = [...crew[k]].sort();
      const mh = manH[k] || 0, mn = manN[k] || 0;
      return { branch_id: x.branch_id, branch_name: x.branch_name, sale_date: x.sale_date, shift: x.shift,
        sale: x.sale, tgt: x.tgt, pct: r1(x.pct), idx_pct: r1(x.idx_pct), idx_sale: r1(x.idx_sale),
        customers: x.customers, head: r1(x.head), cafe: x.cafe, jeeb: x.jeeb, salapao: x.salapao, deliv: x.deliv,
        // ★ 19 พ.ย. 69 — ชั่วโมงแรงงานกับยอดต่อชั่วโมง (ตอบว่า "ใช้คนเท่านี้คุ้มกับยอดไหม")
        man_hours: mh > 0 ? r1(mh) : null, closed_n: mn,
        per_hour: (mh > 0 && mn >= Math.max(1, ids.length - 1)) ? Math.round(x.sale / mh) : null,
        n: ids.length, ids, members: ids.map(nmOf2) };
    }).sort((a, b) => a.sale_date === b.sale_date ? (a.branch_name < b.branch_name ? -1 : 1) : (a.sale_date < b.sale_date ? 1 : -1));
    // ทีมเดียวกันเป๊ะ ๆ (สาขา + ผลัด + รายชื่อครบชุด)
    const cmap = {};
    shiftRows.forEach(r => {
      const ck = r.branch_id + '|' + r.shift + '|' + r.ids.join(',');
      const o = cmap[ck] || (cmap[ck] = { branch_name: r.branch_name, shift: r.shift, ids: r.ids, members: r.members,
        n: 0, idx: [], pct: [], hit: 0, nt: 0, dates: [] });
      o.n++; o.dates.push(r.sale_date);
      if (r.idx_pct != null) o.idx.push(r.idx_pct);
      if (r.pct != null) { o.pct.push(r.pct); o.nt++; if (r.sale >= r.tgt) o.hit++; }
    });
    const crews = Object.values(cmap).map(o => ({ branch_name: o.branch_name, shift: o.shift, ids: o.ids, members: o.members,
      n: o.n, idx: r1(mean(o.idx)), avg_pct: r1(mean(o.pct)), hit: o.hit, nt: o.nt,
      dates: o.dates.slice().sort().reverse().slice(0, 8) }))
      .sort((a, b) => b.n - a.n || (b.idx || 0) - (a.idx || 0));

    return { rows, people, pairs, shiftRows, crews, min_shifts: SALES_MIN_SHIFTS, pair_min: SALES_PAIR_MIN,
      shrink_k: SHRINK_K, mu_hit: Math.round(muHit * 100) };
  }

  // ============================================================
  // ★ 19 พ.ย. 69 — คุณภาพข้อมูลยอดขาย: หาเลขที่คีย์ผิดจากแบบฟอร์มในไลน์ให้ HR ไล่ดูเองได้ทุกเดือน
  // ------------------------------------------------------------
  //   ทุกข้อเทียบกับ "ค่ากลางของสาขานั้น × ผลัดนั้น" ในช่วงที่เลือก ไม่ใช้ค่าคงที่
  //   แต่ละรายการบอกด้วยว่า "ระบบจัดการให้แล้วหรือยัง" เพื่อให้รู้ว่าเร่งแก้อันไหน:
  //     auto = ระบบคัดออกจากการคำนวณให้แล้ว (ตัวเลขในแดชบอร์ดไม่เพี้ยน แต่ตารางยังโชว์ค่าดิบ)
  //     open = ยังนับอยู่ ต้องแก้
  // ============================================================
  const QUAL_FIELDS = [
    ['allcafe_cups', 'All Cafe', 'แก้ว'],
    ['delivery_bills', 'Delivery', 'บิล'],
  ];
  async function hrSalesQuality(p) {
    p = p || {};
    if (!p.start || !p.end) return { ok: false, error: 'ระบุช่วงวันที่' };
    const br = String(p.branch_id || '');
    const qSales = () => { let x = sb().from('sales_daily')
      .select('id,branch_id,sale_date,shift,target_total,sales_total,sales_product,sales_card,customers,allcafe_cups,delivery_bills,edited_at,edited_by,edit_note')
      .gte('sale_date', p.start).lte('sale_date', p.end).order('id');
      if (br) x = x.eq('branch_id', br); return x; };
    const [rowsAll, brR] = await Promise.all([ fetchPaged(qSales), sb().from('branches').select('branch_id,name') ]);
    const bn = {}; (brR.data || []).forEach(b => { bn[b.branch_id] = b.name; });
    const rows = rowsAll.filter(x => SALES_SHIFT_CODE[x.shift]);
    // ★ 3 ธ.ค. 69 — สอบทานเป้าในไลน์กับเป้าเดือนที่ลงไว้ (ต้องใช้ทุกแถว ไม่ใช่แค่รายผลัด)
    const qAud = await _tgtAuditDB(rowsAll);
    const med = (arr) => { const a = arr.filter(v => v > 0).sort((x, y) => x - y); return a.length ? a[a.length >> 1] : 0; };
    const key = x => x.branch_id + '|' + x.shift;
    const M = {};
    rows.forEach(x => { const k = key(x); const o = M[k] || (M[k] = { sale: [], tgt: [], cust: [], head: [], allcafe_cups: [], delivery_bills: [] });
      o.sale.push(+x.sales_total || 0); o.tgt.push(+x.target_total || 0); o.cust.push(Math.round(+x.customers || 0));
      if (+x.customers > 0 && +x.sales_total > 0) o.head.push((+x.sales_total) / Math.round(+x.customers));
      QUAL_FIELDS.forEach(([f]) => o[f].push(+x[f] || 0)); });
    const MED = {}; Object.keys(M).forEach(k => { MED[k] = {}; Object.keys(M[k]).forEach(f => { MED[k][f] = med(M[k][f]); }); });

    const out = [];
    const add = (x, o) => out.push(Object.assign({ id: x.id, branch_id: x.branch_id, branch_name: bn[x.branch_id] || x.branch_id,
      sale_date: x.sale_date, shift: x.shift, edited_at: x.edited_at, edited_by: x.edited_by }, o));
    // ---- หาแถวซ้ำ: ยอด + เป้า + ลูกค้า ตรงกันเป๊ะ แต่ต่างวัน (ส่งฟอร์มซ้ำ/ก๊อปของวันก่อน) ----
    const dup = {};
    rows.forEach(x => { if (!(+x.sales_total > 0)) return;
      const dk = [x.branch_id, x.shift, x.sales_total, x.target_total, Math.round(+x.customers || 0)].join('|');
      (dup[dk] || (dup[dk] = [])).push(x); });
    Object.values(dup).forEach(g => {
      if (g.length < 2) return;
      const days = [...new Set(g.map(z => z.sale_date))];
      // ซ้ำ 2-3 วัน = น่าจะก๊อป · ซ้ำเกินนั้นคือสาขานั้นรายงานเลขกลม ๆ ซ้ำ ๆ อยู่แล้ว ไม่ใช่การก๊อป
      if (days.length < 2 || days.length > 3) return;
      g.sort((a, b) => a.sale_date < b.sale_date ? -1 : 1);
      g.slice(1).forEach(x => add(x, { kind: 'dup', sev: 'high', state: 'open',
        field: 'ทั้งแถว', value: _thbq(x.sales_total), normal: '—',
        why: 'ยอด/เป้า/ลูกค้า ตรงกันเป๊ะกับวันที่ ' + g.filter(z => z !== x).map(z => _dq(z.sale_date)).join(', ') + ' — น่าจะส่งฟอร์มซ้ำหรือก๊อปของวันก่อนมา',
        todo: 'เทียบกับใบปิดยอดจริงของวันนี้ ถ้าซ้ำจริงให้แก้เป็นตัวเลขของวันนี้' }));
    });
    // ---- ★ 19 พ.ย. 69 — แถวที่ด่านในฐานข้อมูลกันเลขเก่าทับไว้ (sales_copy_guard.sql) ----
    //   ฟอร์มในไลน์มีทุกผลัดในข้อความเดียว คนส่งก๊อปของเดิมมาแล้วลืมแก้ผลัดที่ไม่ใช่ของตัวเอง
    //   ด่านจะล้างตัวเลขทิ้งแทนที่จะปล่อยเลขเก่าลงระบบ → ผลัดนั้นจึง "ยังไม่มียอด" ต้องตามเอง
    rows.forEach(x => {
      if (+x.sales_total > 0) return;
      const note = String(x.edit_note || '');
      if (!/^ระบบกันไว้/.test(note)) return;
      const md = note.match(/(\d{1,2}\/\d{1,2})/);
      add(x, { kind: 'copy_blocked', sev: 'mid', state: 'auto', field: 'ทั้งผลัด', value: 'ยังไม่มียอด', normal: '—',
        why: 'ฟอร์มที่ส่งมามียอด/เป้า/ลูกค้า ตรงกับผลัดเดียวกันของวันที่ ' + (md ? md[1] : 'ก่อนหน้า')
             + ' เป๊ะ — ระบบกันไม่ให้เลขเก่าทับ ผลัดนี้จึงยังไม่มียอดจริง',
        todo: 'ขอเลขจริงของผลัดนี้จากใบปิดยอด แล้วกด "แก้" ใส่เข้าไป' });
    });
    rows.forEach(x => {
      const k = key(x), m = MED[k] || {};
      const sale = +x.sales_total || 0, tgt = +x.target_total || 0, cust = +x.customers || 0;
      // ---- ยอดขายที่คีย์ตกหลัก ----
      if (sale > 0 && m.sale > 0 && sale < m.sale / 10) {
        let guess = null;
        [100, 1000].forEach(f => { if (guess == null && tgt > 0 && sale * f > tgt / 3 && sale * f < tgt * 3) guess = sale * f; });
        const pc = (+x.sales_product || 0) + (+x.sales_card || 0);
        add(x, { kind: 'sale_tiny', sev: 'high', state: 'auto', field: 'ยอดขาย', value: String(x.sales_total),
          normal: _thbq(m.sale), why: 'ยอดขายต่ำกว่าค่ากลางของผลัดนี้เกิน 10 เท่า — น่าจะคีย์จุดทศนิยม/หลักพันตกไป',
          suggest: guess, todo: guess ? ('น่าจะเป็น ' + _thbq(guess) + (pc > 0 && Math.abs(pc - guess) > 1 ? (' (สินค้า+บัตรรวม ' + _thbq(pc) + ')') : '')) : 'เทียบกับใบปิดยอดจริง' });
      }
      // ---- เป้าที่คีย์ผิด ----
      if (tgt > 0 && m.tgt > 0 && (tgt < m.tgt / 3 || tgt > m.tgt * 3)) {
        let guess = null;
        [0.01, 0.001, 100, 1000].forEach(f => { if (guess == null && tgt * f > m.tgt / 3 && tgt * f < m.tgt * 3) guess = Math.round(tgt * f * 100) / 100; });
        add(x, { kind: 'target_bad', sev: 'high', state: 'auto', field: 'เป้า', value: String(x.target_total),
          normal: _thbq(m.tgt), why: 'เป้าห่างจากค่ากลางของผลัดนี้เกิน 3 เท่า — คิด % ของเป้าไม่ได้',
          suggest: guess, todo: guess ? ('น่าจะเป็น ' + _thbq(guess)) : 'ดูใบเป้าจริงของวันนั้น' });
      }
      // ---- จำนวนลูกค้า ----
      if (cust > 0) {
        const head = sale > 0 ? sale / Math.round(cust) : 0;
        const swap = m.cust > 0 && m.head > 0 && cust < m.cust / 3 && head > m.head * 2.5;
        if (swap) add(x, { kind: 'cust_swap', sev: 'high', state: 'auto', field: 'ลูกค้า', value: String(x.customers),
          normal: _thbq(m.cust), why: 'ลูกค้าน้อยผิดปกติ แต่ยอดต่อหัวสูงผิดปกติ (' + Math.round(head) + ' บาท/หัว ปกติ ' + Math.round(m.head) + ') — น่าจะสลับช่องกับยอดต่อหัว',
          suggest: Math.round(sale / m.head), todo: 'สลับสองช่องกลับ — ลูกค้าน่าจะราว ' + Math.round(sale / m.head) + ' คน' });
        else if (cust % 1 !== 0) add(x, { kind: 'cust_decimal', sev: 'low', state: 'auto', field: 'ลูกค้า', value: String(x.customers),
          normal: _thbq(m.cust), why: 'จำนวนลูกค้ามีจุดทศนิยม (คนไม่มีเศษ) — น่าจะหลุดมาจากช่องยอดต่อหัว',
          suggest: Math.round(cust), todo: 'ระบบปัดเป็น ' + Math.round(cust) + ' ให้แล้ว แก้ที่ต้นทางได้ตามสะดวก' });
        else if (m.cust > 0 && (cust < m.cust / 3 || cust > m.cust * 3)) add(x, { kind: 'cust_odd', sev: 'mid', state: 'auto', field: 'ลูกค้า', value: String(x.customers),
          normal: _thbq(m.cust), why: 'จำนวนลูกค้าห่างจากค่ากลางของผลัดนี้เกิน 3 เท่า', todo: 'เทียบกับเครื่องนับลูกค้าของวันนั้น' });
      } else if (sale > 0) {
        add(x, { kind: 'cust_zero', sev: 'mid', state: 'auto', field: 'ลูกค้า', value: '0',
          normal: _thbq((MED[k] || {}).cust), why: 'ไม่ได้กรอกจำนวนลูกค้า — คิดยอดต่อหัวของกะนี้ไม่ได้', todo: 'กรอกย้อนหลังได้ถ้ายังหาตัวเลขได้' });
      }
      // ---- ตัวเชียร์ขายที่คีย์ผิดหน่วย ----
      QUAL_FIELDS.forEach(([f, label, unit]) => {
        const v = +x[f] || 0;
        if (v > 0 && m[f] > 0 && v > m[f] * 10) add(x, { kind: 'cheer_unit', sev: 'high', state: 'auto', field: label, value: String(v),
          normal: _thbq(m[f]) + ' ' + unit, why: label + ' สูงกว่าค่ากลางของผลัดนี้เกิน 10 เท่า — น่าจะกรอกยอดเงินลงช่องจำนวน' + unit,
          todo: 'ถ้าหาจำนวน' + unit + 'จริงไม่ได้ ให้ล้างเป็น "ไม่มีข้อมูล" (อย่าใส่ 0)' });
      });
    });
    // ---- ★ 3 ธ.ค. 69 — เป้าในไลน์ไม่ตรงกับเป้าเดือนที่ ผจก. ลงไว้ ----
    //   ด่านอื่นในหน้านี้เทียบกับค่ากลางของไลน์เอง ด่านนี้เทียบกับของจริงที่อยู่นอกไลน์
    Object.keys(qAud.day || {}).forEach(dk => {
      const ad = qAud.day[dk];
      if (ad.partial) return;                       // วันนี้ยังไม่จบวัน ยังไม่ตัดสิน
      const base = { id: null, branch_id: ad.branch_id, branch_name: bn[ad.branch_id] || ad.branch_id,
        sale_date: ad.sale_date, shift: 'สิ้นวัน' };
      (ad.flags || []).forEach(f => {
        if (f.c === 'tgt_split') out.push(Object.assign({}, base, {
          kind: 'tgt_split', sev: 'high', state: 'open', field: 'เป้า',
          value: _thbq(ad.eod_t) + ' (สิ้นวัน)', normal: _thbq(ad.sh_t) + ' (รวม 3 ผลัด)',
          suggest: ad.split_suggest != null ? ad.split_suggest : null,
          why: f.w, todo: ad.split_pick === 'shift'
            ? ('แก้ช่องเป้าของแถวสิ้นวันเป็น ' + _thbq(ad.sh_t))
            : (ad.split_pick === 'eod' ? 'แก้เป้ารายผลัดให้รวมได้ ' + _thbq(ad.eod_t) : 'เทียบใบเป้าจริงของวันนั้นแล้วแก้ฝั่งที่ผิด') }));
        if (f.c === 'tgt_missing_shift') out.push(Object.assign({}, base, {
          kind: 'tgt_missing_shift', sev: 'mid', state: 'open', field: 'เป้า',
          value: 'มีเป้า ' + ad.sh_tn + '/' + ad.sh_n + ' ผลัด', normal: 'ครบ ' + ad.sh_n + ' ผลัด',
          why: f.w + ' — คิด % ทำเป้ารายผลัดของวันนี้ไม่ได้',
          todo: 'ใส่เป้าของผลัดที่ขาดจากใบเป้าของวันนั้น' }));
        if (f.c === 'tgt_off_month') out.push(Object.assign({}, base, {
          kind: 'tgt_off_month', sev: 'high', state: 'open', field: 'เป้า',
          value: _thbq(ad.day_target), normal: 'ราว ' + _thbq((qAud.month[_tgtK(ad.branch_id, _tgtPer(ad.sale_date))] || {}).day_target),
          why: f.w, todo: 'เทียบใบเป้าจริงของวันนั้น — เป้าที่ลงไว้ต้นเดือนเป็นตัวอ้างอิง' }));
      });
    });
    // ---- ★ สรุประดับเดือน: ผลรวมเป้าในไลน์ vs เป้าที่ลงไว้ + วันที่ขาดรายงาน ----
    Object.keys(qAud.month || {}).forEach(mk => {
      const m = qAud.month[mk];
      if (m.level === 'bad' || m.level === 'warn') out.push({ id: null, branch_id: m.branch_id,
        branch_name: bn[m.branch_id] || m.branch_id, sale_date: m.to, shift: 'ทั้งเดือน',
        kind: 'tgt_month', sev: m.level === 'bad' ? 'high' : 'mid', state: 'open', field: 'เป้ารวมเดือน',
        value: _thbq(m.line), normal: _thbq(m.expect),
        why: m.why,
        todo: m.days_missing ? 'นำเข้ารายงานของวันที่ขาด แล้วค่อยดูว่าเป้าวันอื่นยังคลาดอยู่ไหม'
                             : 'หาวันที่เป้าคีย์คลาด (ดูรายการ "เป้า" ด้านบน) แล้วแก้ให้ตรงใบเป้า' });
      if (m.level === 'nogoal' && !qAud.goal_missing) out.push({ id: null, branch_id: m.branch_id,
        branch_name: bn[m.branch_id] || m.branch_id, sale_date: m.to, shift: 'ทั้งเดือน',
        kind: 'tgt_nogoal', sev: 'mid', state: 'open', field: 'เป้าเดือน', value: 'ยังไม่ได้ลง', normal: '—',
        why: m.why + ' — ด่านตรวจเป้าจึงเหลือแค่การเทียบกับค่ากลางของไลน์เอง ซึ่งจับการคีย์ต่ำทั้งเดือนไม่ได้',
        todo: 'ไปเมนู "เป้าหมายรายเดือน" เลือกเดือน ' + m.period + ' แล้วลงเป้ายอดขายรวม' });
    });
    // ---- ผลัดที่ยังไม่มียอดขายเลย ----
    {
      const have = {}; rows.forEach(x => { have[x.branch_id + '|' + x.sale_date + '|' + x.shift] = 1; });
      const days = {}; rows.forEach(x => { (days[x.branch_id] || (days[x.branch_id] = new Set())).add(x.sale_date); });
      Object.keys(days).forEach(b => { [...days[b]].sort().forEach(d => {
        ['เช้า', 'บ่าย', 'ดึก'].forEach(sh => { if (!have[b + '|' + d + '|' + sh])
          out.push({ id: null, branch_id: b, branch_name: bn[b] || b, sale_date: d, shift: sh,
            kind: 'missing', sev: 'mid', state: 'open', field: 'ทั้งผลัด', value: 'ไม่มีข้อมูล', normal: '—',
            why: 'วันนี้มียอดของผลัดอื่นแล้ว แต่ผลัดนี้ยังไม่มี — ยังไม่ได้ส่งฟอร์ม หรือนำเข้าไม่ติด',
            todo: 'หาข้อความในกลุ่มไลน์แล้วกด "จัดหมวด/แยกยอดขายย้อนหลัง" ที่หน้าฟีด' }); });
      }); });
    }
    const SEV = { high: 0, mid: 1, low: 2 };
    out.sort((a, b) => (SEV[a.sev] - SEV[b.sev]) || (a.sale_date < b.sale_date ? 1 : a.sale_date > b.sale_date ? -1 : 0));
    const by = {}; out.forEach(o => { by[o.kind] = (by[o.kind] || 0) + 1; });
    return { ok: true, start: p.start, end: p.end, rows_scanned: rows.length, issues: out, by_kind: by,
      counts: { high: out.filter(o => o.sev === 'high').length, mid: out.filter(o => o.sev === 'mid').length, low: out.filter(o => o.sev === 'low').length } };
  }
  const _thbq = v => (v == null || !isFinite(v)) ? '—' : Math.round(v).toLocaleString('th-TH');
  const _dq = d => (+String(d).slice(8, 10)) + '/' + (+String(d).slice(5, 7));

  // ทีมในแต่ละผลัด — ใช้ประกอบการจัดจ็อบ
  async function hrSalesCrew(p) {
    p = p || {};
    if (!p.start || !p.end) return { ok: false, error: 'ระบุช่วงวันที่' };
    const r = await _salesPeopleCore(p.start, p.end, p.branch_id || '');
    // ★ 19 พ.ย. 69 — สรุปยอดต่อชั่วโมงแรงงาน รายสาขา × ผลัด
    //   ใช้ค่ากลาง ไม่ใช่ค่าเฉลี่ย — กะที่ยอดพุ่งผิดปกติวันเดียวจะได้ไม่ลากภาพรวม
    const L = {};
    (r.shiftRows || []).forEach(x => { if (x.per_hour == null) return;
      const k = x.branch_name + '|' + x.shift;
      const o = L[k] || (L[k] = { branch_name: x.branch_name, shift: x.shift, ph: [], hrs: [], crew: [], sale: 0, h: 0, n: 0 });
      o.ph.push(x.per_hour); o.hrs.push(x.man_hours); o.crew.push(x.n);
      o.sale += x.sale; o.h += x.man_hours; o.n++; });
    const _med = a => { if (!a.length) return null; const s = a.slice().sort((m, n) => m - n); return s[s.length >> 1]; };
    const _avg = a => a.length ? a.reduce((m, n) => m + n, 0) / a.length : null;
    const _r1 = v => v == null ? null : Math.round(v * 10) / 10;
    const labour = Object.values(L).map(o => ({ branch_name: o.branch_name, shift: o.shift, shifts: o.n,
      per_hour_med: _med(o.ph), per_hour_all: Math.round(o.sale / o.h),
      avg_hours: _r1(_avg(o.hrs)), avg_crew: _r1(_avg(o.crew)) }))
      .sort((a, b) => b.per_hour_med - a.per_hour_med);
    return { ok: true, start: p.start, end: p.end,
      shift_rows: r.shiftRows, crews: r.crews, people: r.people, pairs: r.pairs, labour,
      labour_shifts: (r.shiftRows || []).filter(x => x.per_hour != null).length,
      min_shifts: r.min_shifts, pair_min: r.pair_min, shifts_counted: r.rows.length,
      shrink_k: r.shrink_k, mu_hit: r.mu_hit };
  }

  async function hrSalesPeople(p) {
    p = p || {};
    if (!p.start || !p.end) return { ok: false, error: 'ระบุช่วงวันที่' };
    const r = await _salesPeopleCore(p.start, p.end, p.branch_id || '');
    return { ok: true, start: p.start, end: p.end, people: r.people, pairs: r.pairs,
      min_shifts: r.min_shifts, pair_min: r.pair_min, shifts_counted: r.rows.length };
  }

  // ดึงรายงานตรวจร้าน QSSI (แดชบอร์ด/นิดา)
  async function hrAuditList(p) {
    let q = sb().from('audit_reports').select('*').order('inspect_date', { ascending: false });
    if (p.branch_id) q = q.eq('branch_id', String(p.branch_id));
    if (p.start) q = q.gte('inspect_date', p.start);
    if (p.end) q = q.lte('inspect_date', p.end);
    q = q.limit(Math.min(Number(p.limit) || 500, 2000));
    const [{ data, error }, { data: brs }] = await Promise.all([q, sb().from('branches').select('branch_id,name')]);
    if (error) return { ok: false, error: error.message };
    const bn = {}; (brs || []).forEach(b => bn[b.branch_id] = b.name);
    const rows = (data || []).map(r => Object.assign({}, r, { branch_name: bn[r.branch_id] || r.branch_code || r.branch_id }));
    return { ok: true, rows };
  }
  // Backfill: ติดป้ายหมวด/ความสำคัญ (ข้อความที่ยังไม่จัด) + แยกยอดขายใหม่ทั้งหมด (จากข้อความหมวดยอดขายในกลุ่มที่ผูกสาขา)
  async function hrLineBackfill(p) {
    const { data: brs } = await sb().from('branches').select('branch_id,line_group_id');
    const grpBranch = {}; (brs || []).forEach(b => { if (b.line_group_id) grpBranch[b.line_group_id] = b.branch_id; });

    // ---- Pass 1: จัดหมวดข้อความที่ยังไม่มีป้าย ----
    let updated = 0;
    const { data: nulls } = await sb().from('line_messages').select('id,text').is('category', null).limit(5000);
    if (nulls && nulls.length) {
      const updates = nulls.map(m => { const cl = _classify(m.text || '', /แจ้งยอดขาย|ยอดรวม\s*=|ยอดขายสินค้า|ยอดขาย\s*=|สรุปสิ้นวัน/.test(m.text || '')); return { id: m.id, category: cl.category, msg_class: cl.msg_class }; });
      for (let i = 0; i < updates.length; i += 500) { const chunk = updates.slice(i, i + 500); const { error: e2 } = await sb().from('line_messages').upsert(chunk, { onConflict: 'id' }); if (!e2) updated += chunk.length; }
    }

    // ---- Pass 2: แยกยอดขายจากข้อความในกลุ่มที่ผูกสาขาทั้งหมด (ไล่ตรง ๆ ไม่ง้อ ilike) ----
    const mappedGids = Object.keys(grpBranch);
    const salesMap = {}; let scanned = 0, hit = 0;
    if (mappedGids.length) {
      let from = 0, page = 1000;
      for (;;) {
        const { data: sms, error } = await sb().from('line_messages')
          .select('group_id,branch_id,display_name,text,sent_at')
          .in('group_id', mappedGids)
          .order('sent_at', { ascending: true }).range(from, from + page - 1);
        if (error) return { ok: false, error: error.message, updated };
        if (!sms || !sms.length) break;
        scanned += sms.length;
        for (const m of sms) {
          const bid = grpBranch[m.group_id] || m.branch_id || null; if (!bid) continue;
          let sales = []; try { sales = _extractSales(m.text || ''); } catch (_e) {}
          if (!sales.length) continue; hit++;
          const sdate = _salesDate(m.text || '', m.sent_at); if (!sdate) continue;
          sales.forEach(s => { salesMap[bid + '|' + sdate + '|' + s.shift] = _salesRow(s, { branch_id: bid, group_id: m.group_id, sale_date: sdate, reporter: (m.display_name || '').slice(0, 120), source: 'live', raw_text: (m.text || '').slice(0, 2000) }); });
        }
        if (sms.length < page) break;
        from += page;
      }
    }
    const salesRows = await _salesKeepEdited(Object.values(salesMap)); let salesSaved = 0; let saveErr = null;   // ★ ค่าที่แก้มือชนะไฟล์ไลน์
    for (let i = 0; i < salesRows.length; i += 300) { const chunk = salesRows.slice(i, i + 300); const { error: e3 } = await sb().from('sales_daily').upsert(chunk, { onConflict: 'branch_id,sale_date,shift' }); if (!e3) salesSaved += chunk.length; else if (!saveErr) saveErr = e3.message; }

    // ---- Pass 3: แยกรายงานตรวจร้าน QSSI จากทุกกลุ่ม (ค้นข้อความที่มีฟอร์มตรวจร้าน) ----
    const hash = s => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0; return h.toString(36); };
    const auditMap = {}; const codeMap = await _branchCodeMap();
    { let from = 0, page = 1000;
      for (;;) {
        const { data: ams, error } = await sb().from('line_messages').select('group_id,text').or('text.ilike.%ร้าน 7-Eleven รหัส%,text.ilike.%คะแนนเต็ม%').order('sent_at', { ascending: true }).range(from, from + page - 1);
        if (error) break; if (!ams || !ams.length) break;
        ams.forEach(m => { const qr = _extractQssi(m.text || ''); if (!qr || !qr.inspect_date) return; const bid2 = codeMap[String(qr.code).replace(/^0+/, '')] || qr.code; const row = _auditRow(qr, { branch_id: bid2, group_id: m.group_id, source: 'live', raw_text: m.text || '' }, hash); auditMap[row.report_key] = row; });
        if (ams.length < page) break; from += page;
      }
    }
    const auditRows = Object.values(auditMap); let auditSaved = 0;
    for (let i = 0; i < auditRows.length; i += 200) { const chunk = auditRows.slice(i, i + 200); const { error: e4 } = await sb().from('audit_reports').upsert(chunk, { onConflict: 'report_key', ignoreDuplicates: true }); if (!e4) auditSaved += chunk.length; }
    return { ok: true, updated, msgs_scanned: scanned, sales_msgs: hit, sales_saved: salesSaved, audit_saved: auditSaved, save_error: saveErr };
  }
  async function hrLineGroupLabel(p) {
    if (!p.group_id) return { ok: false, error: 'ไม่ระบุกลุ่ม' };
    const { error } = await sb().from('line_groups').update({ label: (p.label || '').trim() || null }).eq('group_id', String(p.group_id));
    if (error) return { ok: false, error: error.message };
    return { ok: true };
  }
  async function hrLineGroupIgnore(p) {
    if (!p.group_id) return { ok: false, error: 'ไม่ระบุกลุ่ม' };
    const { error } = await sb().from('line_groups').update({ ignored: !!p.ignored }).eq('group_id', String(p.group_id));
    if (error) return { ok: false, error: error.message };
    return { ok: true };
  }

  async function hrTermRulesGet() {
    const { data, error } = await sb().from('termination_rules').select('*').order('sort');
    if (error) throw error;
    const has = data && data.length;
    return { ok: true, rules: has ? data : DEFAULT_TERM_RULES, is_default: !has, severity_label: TERM_SEV };
  }
  async function hrTermRulesSave(arr, auth) {
    const me = await _termActor(auth);
    if (me.role !== 'hr') return { ok: false, error: 'เฉพาะสำนักงาน (HR) เท่านั้นที่แก้เกณฑ์ได้' };
    if (!Array.isArray(arr) || !arr.length) return { ok: false, error: 'ไม่มีข้อมูล' };
    const rows = arr.map((r, i) => ({
      key: String(r.key || '').trim().replace(/[^a-zA-Z0-9_]/g, '') || ('rule_' + Date.now() + '_' + i),
      name: String(r.name || '').trim() || 'เกณฑ์ใหม่',
      kind: ['score_band', 'warning_count', 'absent_streak', 'absent_total', 'late_total', 'manual'].includes(r.kind) ? r.kind : 'manual',
      params: (r.params && typeof r.params === 'object') ? r.params : {},
      severity: ['critical', 'high', 'medium'].includes(r.severity) ? r.severity : 'high',
      note: r.note || null,
      enabled: r.enabled !== false,
      sort: Number(r.sort) || (i + 1) * 10,
    }));
    const { error } = await sb().from('termination_rules').upsert(rows, { onConflict: 'key' });
    if (error) throw error;
    await logAct('บันทึกเกณฑ์พิจารณาเลิกจ้าง', null, rows.length + ' เกณฑ์');
    return { ok: true, saved: rows.length };
  }
  async function hrTermRuleDelete(key, auth) {
    const me = await _termActor(auth);
    if (me.role !== 'hr') return { ok: false, error: 'เฉพาะสำนักงาน (HR) เท่านั้นที่ลบเกณฑ์ได้' };
    if (!key) return { ok: false, error: 'ไม่ระบุเกณฑ์' };
    const { error } = await sb().from('termination_rules').delete().eq('key', String(key));
    if (error) throw error;
    return { ok: true };
  }

  // ---------- หา "ผู้เข้าข่าย" ตามเกณฑ์ที่เปิดใช้งาน ----------
  async function hrTermCandidates(which, auth) {
    const me = await _termActor(auth);
    if (me.role === 'invalid') return { ok: false, error: 'สิทธิ์ไม่ถูกต้อง' };
    const sc = await hrScoreGet(which || 'current');
    if (!sc.ok) return sc;
    const cyc = sc.cycle;
    const today = bkkToday();

    const [rulesR, empR, wrR, caseR] = await Promise.all([
      sb().from('termination_rules').select('*').eq('enabled', true).order('sort'),
      sb().from('employees').select('emp_id,name,nickname,photo_url,branch_id,end_date').eq('active', true),
      // ★ ใบเตือนที่ถูกยกเลิกแล้ว ไม่นับเป็นหลักฐานเข้าข่ายพิจารณา
      sb().from('warnings').select('warning_id,emp_id,level,level_name,issue_date,reason,status')
        .or('status.is.null,status.neq.cancelled').order('issue_date', { ascending: false }),
      // ★ ดึงทุกเคส (รวมที่ปิดแล้ว) — คนที่มีเคสอยู่แล้วต้องไม่โผล่ในรายชื่อ "เข้าข่าย" ซ้ำอีก
      sb().from('termination_cases').select('id,case_no,emp_id,status,decision,decision_note,opened_at,closed_at')
        .neq('status', 'cancelled').order('opened_at', { ascending: false }),
    ]);
    // ★ ถ้ายังไม่มีเกณฑ์ในตาราง (HR ยังไม่เคยตั้งค่า) → ใช้เกณฑ์เริ่มต้น เพื่อให้หน้าพิจารณาเลิกจ้างทำงานได้ทันที
    let rules = rulesR.data || [];
    if (!rules.length) rules = DEFAULT_TERM_RULES.filter(r => r.enabled !== false);
    const empById = {}; (empR.data || []).forEach(e => { empById[e.emp_id] = e; });
    const openCase = {}; (caseR.data || []).forEach(c => { if (!openCase[c.emp_id]) openCase[c.emp_id] = c; });   // เอาเคสล่าสุดของแต่ละคน

    // ใบเตือนในกรอบเวลาที่กำหนดของแต่ละเกณฑ์
    const warnByEmp = {}; (wrR.data || []).forEach(w => { (warnByEmp[w.emp_id] || (warnByEmp[w.emp_id] = [])).push(w); });

    // ---- ขาดงานติดต่อกัน (นับ "วันที่ถูกจัดเวรติดกัน" ที่ไม่มา + ไม่ลา) — ★ ยึด "รอบปัจจุบัน" ให้ตรงกับหน้าคะแนน/รายงาน (เดิมย้อน 90 วันข้ามหลายรอบ) ----
    const back = cyc.start;
    const endEff = cyc.end < today ? cyc.end : today;
    const [schR, attR, lvR] = await Promise.all([
      fetchPaged(() => sb().from('schedules').select('emp_id,work_date,shift_id,note').gte('work_date', back).lte('work_date', endEff).order('id')).then(d => ({ data: d })),   // ★ note ไว้กรองเวรเฉพาะกิจ
      fetchPaged(() => sb().from('attendance').select('emp_id,work_date,check_in').not('check_in', 'is', null).gte('work_date', back).lte('work_date', endEff).order('id')).then(d => ({ data: d })),
      sb().from('leaves').select('emp_id,start_date,end_date,status').eq('status', 'approved').gte('end_date', back),
    ]);
    const workedBy = {}; (attR.data || []).forEach(a => { (workedBy[a.emp_id] || (workedBy[a.emp_id] = new Set())).add(a.work_date); });
    const lvBy = {}; (lvR.data || []).forEach(l => { (lvBy[l.emp_id] || (lvBy[l.emp_id] = [])).push(l); });
    const onLv = (emp, d) => (lvBy[emp] || []).some(l => d >= l.start_date && d <= (l.end_date || l.start_date));
    // ★ 20 ก.ย. 69 — ตัดเวร "เพิ่มเข้ากะเฉพาะกิจ" ที่ไม่มีคนมาลงเวลาออก ไม่งั้นทำให้ "ขาดติดต่อกัน" ยาวเกินจริง
    //   ตรงนี้ป้อนเข้าเกณฑ์ "เคสพิจารณาเลิกจ้าง" — ห้ามให้เวรผีดันคนขึ้นบัญชี
    const schBy = {}; dropPhantomAdhoc(schR.data, workedKeySet(attR.data)).forEach(s => { if (s.shift_id) (schBy[s.emp_id] || (schBy[s.emp_id] = [])).push(s.work_date); });
    const streakOf = (emp) => {
      const dates = (schBy[emp] || []).filter(d => d < today).sort();
      const worked = workedBy[emp] || new Set();
      let best = 0, cur = 0, bestDates = [], curDates = [];
      dates.forEach(d => {
        if (!worked.has(d) && !onLv(emp, d)) { cur++; curDates.push(d); if (cur > best) { best = cur; bestDates = curDates.slice(); } }
        else { cur = 0; curDates = []; }
      });
      return { days: best, dates: bestDates };
    };

    const monthsAgo = (n) => new Date(new Date(today + 'T00:00:00').getTime() - n * 30.5 * 86400000).toISOString().slice(0, 10);

    const candidates = [];
    const handled = [];                                   // คนที่มีเคสอยู่แล้ว (เปิดค้าง หรือ ปิดไปแล้ว)
    (sc.employees || []).forEach(e => {
      const emp = empById[e.emp_id]; if (!emp) return;
      if (emp.end_date && String(emp.end_date) < today) return;   // ★ ตัดคนที่สิ้นสุดการทำงานแล้ว
      // ★ ผจก. เห็นเฉพาะพนักงานสาขาตัวเอง
      if (me.role === 'mgr' && String(emp.branch_id || '') !== me.branch_id) return;
      const st = streakOf(e.emp_id);
      const myWarns = warnByEmp[e.emp_id] || [];
      const reasons = [];

      rules.forEach(r => {
        const p = r.params || {};
        if (r.kind === 'score_band') {
          const max = Number(p.max_score != null ? p.max_score : 25);
          if (e.score != null && e.score <= max)
            reasons.push({ key: r.key, name: r.name, severity: r.severity, detail: 'คะแนนวินัยรอบนี้ ' + e.score + '/' + e.start + ' (' + (e.band_label || '') + ') ≤ เกณฑ์ ' + max });
        } else if (r.kind === 'warning_count') {
          const need = Number(p.count || 2), months = Number(p.months || 12);
          const since = monthsAgo(months);
          const hits = myWarns.filter(w => String(w.issue_date) >= since);
          if (hits.length >= need)
            reasons.push({ key: r.key, name: r.name, severity: r.severity, detail: 'มีใบเตือน ' + hits.length + ' ใบใน ' + months + ' เดือน (เกณฑ์ ' + need + ') · ' + hits.map(w => w.warning_id).join(', ') });
        } else if (r.kind === 'absent_streak') {
          const need = Number(p.days || 3);
          if (st.days >= need)
            reasons.push({ key: r.key, name: r.name, severity: r.severity, detail: 'ขาดงานติดต่อกัน ' + st.days + ' วัน (' + st.dates.join(', ') + ') โดยไม่มีใบลา' });
        } else if (r.kind === 'absent_total') {
          const need = Number(p.days || 5);
          if ((e.absent_count || 0) >= need)
            reasons.push({ key: r.key, name: r.name, severity: r.severity, detail: 'ขาดงานรวมในรอบ ' + e.absent_count + ' วัน (เกณฑ์ ' + need + ')' });
        } else if (r.kind === 'late_total') {
          const need = Number(p.count || 15);
          if ((e.late_count || 0) >= need)
            reasons.push({ key: r.key, name: r.name, severity: r.severity, detail: 'มาสายรวมในรอบ ' + e.late_count + ' ครั้ง (เกณฑ์ ' + need + ')' });
        }
      });
      if (!reasons.length) return;

      // ★ มีเคสอยู่แล้ว (กำลังพิจารณา หรือ ปิดไปแล้ว) → ไม่ต้องโชว์ในรายชื่อ "เข้าข่าย" ซ้ำ
      const ec = openCase[e.emp_id];
      if (ec) {
        handled.push({
          emp_id: e.emp_id, emp_name: emp.name, nickname: emp.nickname || '', branch_id: emp.branch_id || '',
          score: e.score, reasons,
          case: { id: ec.id, case_no: ec.case_no, status: ec.status, decision: ec.decision || null, closed_at: ec.closed_at || null },
        });
        return;
      }

      const worst = reasons.some(x => x.severity === 'critical') ? 'critical' : 'high';
      candidates.push({
        emp_id: e.emp_id, emp_name: emp.name, nickname: emp.nickname || '', photo_url: emp.photo_url || '',
        branch_id: emp.branch_id || '',
        score: e.score, start_score: e.start, band_label: e.band_label,
        late_count: e.late_count, late_total: e.late_total, absent_count: e.absent_count,
        absent_streak: st.days, absent_streak_dates: st.dates,
        warnings: myWarns.slice(0, 5).map(w => ({ id: w.warning_id, level: w.level, name: w.level_name, date: w.issue_date, reason: w.reason })),
        warning_count: myWarns.length,
        reasons, severity: worst,
        open_case: openCase[e.emp_id] ? { id: openCase[e.emp_id].id, case_no: openCase[e.emp_id].case_no, status: openCase[e.emp_id].status } : null,
      });
    });
    candidates.sort((a, b) => (a.severity === b.severity ? (a.score || 0) - (b.score || 0) : (a.severity === 'critical' ? -1 : 1)));

    return {
      ok: true, cycle: cyc, candidates, handled,
      rules, manual_rules: rules.filter(r => r.kind === 'manual'),
      role: me.role, actor: me.name, branch_id: me.branch_id || null,
      can: me.role === 'mgr' ? TERM_MGR_CAN : { propose: true, note: true, view: true, review: true, decide: true, cancel: true, reopen: true, edit: true, rules: true, risk: true },
      note: '⚠ รายชื่อนี้คือ "เข้าข่ายให้พิจารณา" ตามเกณฑ์ที่ตั้งไว้ ไม่ใช่คำสั่งเลิกจ้าง — ต้องเปิดเคสและผ่านความเห็นตามลำดับชั้นก่อนเสมอ · คนที่มีเคสอยู่แล้ว (กำลังพิจารณา/ปิดแล้ว) จะไม่แสดงซ้ำ ดูได้ที่ตาราง "เคสที่เปิดแล้ว"',
    };
  }

  async function _nextCaseNo() {
    const { data } = await sb().from('termination_cases').select('case_no');
    const yr = new Date().getFullYear() + 543;
    const pre = 'TC-' + yr + '-';
    let max = 0;
    (data || []).forEach(c => {
      const s = String(c.case_no || '');
      if (s.startsWith(pre)) { const n = parseInt(s.slice(pre.length), 10); if (isFinite(n) && n > max) max = n; }
    });
    return pre + String(max + 1).padStart(3, '0');
  }

  async function hrTermCaseOpen(d, auth) {
    d = d || {};
    const me = await _termActor(auth);
    if (me.role === 'invalid') return { ok: false, error: 'สิทธิ์ไม่ถูกต้อง' };
    if (!d.emp_id) return { ok: false, error: 'ไม่ระบุพนักงาน' };
    if (!Array.isArray(d.reasons) || !d.reasons.length) return { ok: false, error: 'ต้องระบุเหตุที่เข้าข่ายอย่างน้อย 1 ข้อ' };
    if (!d.detail || !String(d.detail).trim()) return { ok: false, error: 'ต้องระบุพฤติการณ์/รายละเอียดประกอบ' };

    const { data: emp } = await sb().from('employees').select('emp_id,name,nickname,photo_url,branch_id').eq('emp_id', String(d.emp_id)).maybeSingle();
    if (!emp) return { ok: false, error: 'ไม่พบพนักงานรหัสนี้' };
    // ★ ผจก. เสนอเปิดเคสได้เฉพาะพนักงานสาขาตัวเอง
    if (me.role === 'mgr' && String(emp.branch_id || '') !== me.branch_id)
      return { ok: false, error: 'เสนอเปิดเคสได้เฉพาะพนักงานในสาขาของท่านเท่านั้น' };

    const { data: dupRows } = await sb().from('termination_cases').select('id,case_no,status')
      .eq('emp_id', emp.emp_id).not('status', 'in', '("closed","cancelled")').limit(1);
    if (dupRows && dupRows.length) return { ok: false, error: 'พนักงานคนนี้มีเคสที่ยังไม่ปิดอยู่แล้ว (' + dupRows[0].case_no + ')' };

    const { data: br } = await sb().from('branches').select('name').eq('branch_id', emp.branch_id || '').maybeSingle();
    const photos = (Array.isArray(d.photos) && d.photos.length) ? await _uploadMany('term', d.photos) : null;
    const case_no = await _nextCaseNo();

    const row = {
      case_no, emp_id: emp.emp_id, emp_name: emp.name, nickname: emp.nickname || null,
      photo_url: emp.photo_url || null, branch_id: emp.branch_id || null, branch_name: (br && br.name) || null,
      reasons: d.reasons, evidence: d.evidence || null, detail: String(d.detail).trim(),
      status: 'proposed',
      // ★ ชื่อผู้เสนอ/บทบาท ยึดจากผลตรวจสิทธิ์จริง ไม่ใช่ค่าที่หน้าเว็บส่งมา
      opened_by: me.role === 'mgr' ? me.name : (d.opened_by || 'สำนักงาน (HR)'),
      opened_role: me.role === 'mgr' ? 'mgr' : 'hr',
      notify_emp: d.notify_emp !== false,
      photos,
    };
    const { data: ins, error } = await sb().from('termination_cases').insert(row).select('id,case_no').single();
    if (error) throw error;

    await sb().from('termination_steps').insert({
      case_id: ins.id, stage: 'propose', seq: 1,
      actor: row.opened_by, actor_role: row.opened_role, decision: 'agree',
      note: 'เปิดเคสเสนอพิจารณา — ' + row.detail.slice(0, 300),
    });

    // แจ้งพนักงาน (สิทธิ์รับทราบ + ชี้แจง) — โปร่งใส ไม่ลับหลัง
    if (row.notify_emp) {
      try {
        await sb().from('emp_notifications').insert({
          emp_id: emp.emp_id, kind: 'warn',
          title: 'แจ้งการตั้งเรื่องพิจารณาทางวินัย (' + case_no + ')',
          body: 'บริษัทได้ตั้งเรื่องเพื่อพิจารณาตามระเบียบวินัย เนื่องจาก: '
              + d.reasons.map(x => x.name).join(' · ')
              + '\nท่านมีสิทธิ์ชี้แจงข้อเท็จจริงต่อผู้บังคับบัญชาก่อนการพิจารณา',
          ref: 'term:' + ins.id, created_by: row.opened_by,
        });
      } catch (_e) { /* ข้าม */ }
    }
    await logAct('เปิดเคสพิจารณาเลิกจ้าง ' + case_no, emp.emp_id, row.detail.slice(0, 120));
    return { ok: true, id: ins.id, case_no: ins.case_no };
  }

  async function hrTermCaseList(status, auth) {
    const me = await _termActor(auth);
    if (me.role === 'invalid') return { ok: false, error: 'สิทธิ์ไม่ถูกต้อง' };
    let q = sb().from('termination_cases').select('*').order('opened_at', { ascending: false });
    if (me.role === 'mgr') q = q.eq('branch_id', me.branch_id);       // ★ ผจก. เห็นเฉพาะสาขาตัวเอง
    if (status && status !== 'all') {
      if (status === 'open') q = q.not('status', 'in', '("closed","cancelled")');
      else q = q.eq('status', status);
    }
    const { data, error } = await q;
    if (error) throw error;
    return {
      ok: true,
      role: me.role,
      can: me.role === 'mgr' ? TERM_MGR_CAN : { propose: true, note: true, view: true, review: true, decide: true, cancel: true, reopen: true, edit: true, rules: true, risk: true },
      cases: (data || []).map(c => ({ ...c, status_label: TERM_STATUS[c.status] || c.status, decision_label: c.decision ? (TERM_DECISION[c.decision] || c.decision) : '' })),
      status_label: TERM_STATUS, decision_label: TERM_DECISION,
    };
  }

  async function hrTermCaseGet(id, auth) {
    if (!id) return { ok: false, error: 'ไม่ระบุเคส' };
    const me = await _termActor(auth);
    if (me.role === 'invalid') return { ok: false, error: 'สิทธิ์ไม่ถูกต้อง' };
    const [{ data: c }, { data: steps }] = await Promise.all([
      sb().from('termination_cases').select('*').eq('id', String(id)).maybeSingle(),
      sb().from('termination_steps').select('*').eq('case_id', String(id)).order('at'),
    ]);
    if (!c) return { ok: false, error: 'ไม่พบเคสนี้' };
    if (me.role === 'mgr' && String(c.branch_id || '') !== me.branch_id) return { ok: false, error: 'เคสนี้ไม่ใช่ของสาขาท่าน' };
    return {
      ok: true,
      role: me.role,
      can: me.role === 'mgr' ? TERM_MGR_CAN : { propose: true, note: true, view: true, review: true, decide: true, cancel: true, reopen: true, edit: true, rules: true, risk: true },
      case: { ...c, status_label: TERM_STATUS[c.status] || c.status, decision_label: c.decision ? (TERM_DECISION[c.decision] || c.decision) : '' },
      steps: steps || [],
      status_label: TERM_STATUS, decision_label: TERM_DECISION,
    };
  }

  // บันทึกความเห็น/อนุมัติแต่ละชั้น
  //   stage: hr_review (HR ตรวจสอบ) | decision (ผู้มีอำนาจให้ความเห็น) | note (บันทึกเพิ่ม) | cancel (ยกเลิกเคส)
  async function hrTermCaseStep(d, auth) {
    d = d || {};
    const me = await _termActor(auth);
    if (me.role === 'invalid') return { ok: false, error: 'สิทธิ์ไม่ถูกต้อง' };
    if (!d.case_id) return { ok: false, error: 'ไม่ระบุเคส' };
    if (!d.note || !String(d.note).trim()) return { ok: false, error: 'ต้องระบุความเห็น/เหตุผล' };
    const stage = ['hr_review', 'decision', 'note', 'cancel', 'reopen', 'edit'].includes(d.stage) ? d.stage : 'note';

    // ★ ผจก. ทำได้แค่ "บันทึกความเห็นเพิ่ม" — ตรวจสอบ/ชี้ขาด/ยกเลิก/แก้ไข เป็นสิทธิ์ของสำนักงานเท่านั้น
    if (me.role === 'mgr' && stage !== 'note')
      return { ok: false, error: 'ผู้จัดการสาขามีสิทธิ์เพียง "เสนอเปิดเคส" และ "บันทึกความเห็นเพิ่ม" เท่านั้น · การตรวจสอบและชี้ขาดเป็นของสำนักงาน (HR)' };

    const { data: c } = await sb().from('termination_cases').select('*').eq('id', String(d.case_id)).maybeSingle();
    if (!c) return { ok: false, error: 'ไม่พบเคสนี้' };
    if (me.role === 'mgr' && String(c.branch_id || '') !== me.branch_id) return { ok: false, error: 'เคสนี้ไม่ใช่ของสาขาท่าน' };
    const isClosed = (c.status === 'closed' || c.status === 'cancelled');
    // ★ เคสที่ปิดแล้ว ยังดึงกลับมาแก้ไข/เปิดใหม่ได้ (แต่ห้ามเดินขั้นตอนปกติซ้ำ)
    if (isClosed && !['reopen', 'edit', 'note'].includes(stage)) {
      return { ok: false, error: 'เคสนี้ปิดแล้ว — ถ้าต้องการดำเนินการต่อ ให้กด "เปิดเคสขึ้นมาใหม่" ก่อน' };
    }

    const { count } = await sb().from('termination_steps').select('id', { count: 'exact', head: true }).eq('case_id', c.id);
    const photos = (Array.isArray(d.photos) && d.photos.length) ? await _uploadMany('term', d.photos) : null;

    await sb().from('termination_steps').insert({
      case_id: c.id, stage, seq: (count || 0) + 1,
      actor: me.role === 'mgr' ? me.name : (d.actor || 'สำนักงาน (HR)'),
      actor_role: me.role === 'mgr' ? 'mgr' : (d.actor_role || 'hr'),
      decision: d.decision || null, note: String(d.note).trim(), photos,
    });

    const DECS = ['terminate_proposed', 'not_terminate', 'probation', 'transfer', 'training'];
    const patch = {};
    if (stage === 'hr_review') {
      if (d.decision === 'approve') patch.status = 'decision';                  // ส่งต่อผู้มีอำนาจ
      else if (d.decision === 'reject') { patch.status = 'closed'; patch.decision = 'not_terminate'; patch.decision_note = String(d.note).trim(); patch.closed_by = d.actor || 'HR'; patch.closed_at = new Date().toISOString(); }
      else patch.status = 'hr_review';                                          // need_more = ขอข้อมูลเพิ่ม
    } else if (stage === 'decision') {
      // ★ ปลายทางของระบบ = "มติเสนอ" เท่านั้น — ไม่มีการปิดใช้งานพนักงานอัตโนมัติ
      const dec = DECS.includes(d.final) ? d.final : 'not_terminate';
      patch.status = 'closed'; patch.decision = dec; patch.decision_note = String(d.note).trim();
      patch.closed_by = d.actor || 'ผู้มีอำนาจ'; patch.closed_at = new Date().toISOString();
    } else if (stage === 'cancel') {
      patch.status = 'cancelled'; patch.decision_note = String(d.note).trim();
      patch.closed_by = d.actor || 'HR'; patch.closed_at = new Date().toISOString();
    } else if (stage === 'reopen') {
      // ★ ดึงเคสที่ปิดแล้วกลับมาพิจารณาใหม่ (มติเดิมถูกล้าง แต่ไทม์ไลน์ยังอยู่ครบเป็นหลักฐาน)
      patch.status = ['proposed', 'hr_review', 'decision'].includes(d.back_to) ? d.back_to : 'decision';
      patch.decision = null; patch.decision_note = null; patch.closed_by = null; patch.closed_at = null;
    } else if (stage === 'edit') {
      // ★ แก้ไขเนื้อหา/มติ ของเคสที่ปิดแล้ว (เช่น พิมพ์ผิด หรือเปลี่ยนมติ)
      if (d.detail != null && String(d.detail).trim()) patch.detail = String(d.detail).trim();
      if (d.final && DECS.includes(d.final)) { patch.decision = d.final; patch.decision_note = String(d.note).trim(); }
    }
    if (Object.keys(patch).length) {
      const { error } = await sb().from('termination_cases').update(patch).eq('id', c.id);
      if (error) throw error;
    }
    await logAct('เคสพิจารณาเลิกจ้าง ' + c.case_no + ' · ' + stage, c.emp_id, String(d.note).trim().slice(0, 120));
    return { ok: true, status: patch.status || c.status, decision: patch.decision || c.decision || null };
  }

  // เก็บผลวิเคราะห์ความเสี่ยงของนิดา (หน้า HR เป็นคนเรียกนิดา แล้วส่งผลมาบันทึก)
  async function hrTermCaseRisk(d, auth) {
    d = d || {};
    const me = await _termActor(auth);
    if (me.role !== 'hr') return { ok: false, error: 'เฉพาะสำนักงาน (HR) เท่านั้น' };
    if (!d.case_id) return { ok: false, error: 'ไม่ระบุเคส' };
    const lv = ['low', 'medium', 'high'].includes(d.risk_level) ? d.risk_level : 'medium';
    const { error } = await sb().from('termination_cases').update({
      risk_level: lv, risk_note: String(d.risk_note || '').slice(0, 4000), risk_at: new Date().toISOString(),
    }).eq('id', String(d.case_id));
    if (error) throw error;
    return { ok: true };
  }

  // ============================================================
  // เบิกเงินล่วงหน้า (Salary Advance) — ฝั่ง HR / ผจก.
  //   HR: อนุมัติ · ปรับยอด · ปฏิเสธ · บันทึกการโอน · สรุปหักเงินเดือน · ตั้งค่า
  //   ผจก.: ดูของสาขาตัวเอง (อ่านอย่างเดียว) + เปิดสิทธิ์เบิกฉุกเฉินให้ลูกน้อง (ไม่มีสิทธิ์อนุมัติเงิน)
  // ============================================================
  const ADV_STATUS = { submitted: 'รอ HR อนุมัติ', approved: 'อนุมัติแล้ว — รอโอน', paid: 'โอนแล้ว', rejected: 'ไม่อนุมัติ', cancelled: 'พนักงานยกเลิก' };

  async function _advCfgHr() {
    const { data } = await sb().from('advance_config').select('*').eq('id', 1).maybeSingle();
    return data || {};
  }
  async function hrAdvanceConfigGet() {
    const [{ data: cfg }, { data: caps }, { data: bands }] = await Promise.all([
      sb().from('advance_config').select('*').eq('id', 1).maybeSingle(),
      sb().from('advance_emp_cap').select('*'),
      sb().from('score_bands').select('min_score,max_score,label,action_type,advance_factor').order('sort'),
    ]);
    return { ok: true, config: cfg || {}, emp_caps: caps || [], bands: bands || [] };
  }
  async function hrAdvanceConfigSave(d) {
    d = d || {};
    const num = (v, dv) => (v === '' || v == null || !isFinite(Number(v))) ? dv : Number(v);
    const row = {
      id: 1,
      enabled: d.enabled !== false,
      max_amount: num(d.max_amount, 3000), rate_per_day: num(d.rate_per_day, 150),
      min_amount: num(d.min_amount, 0), round_to: num(d.round_to, 100), min_request: num(d.min_request, 100),
      // ★ ช่วงเปลี่ยนผ่าน: ปิดการคิดตามวันทำงาน / กำหนดวันทำงานขั้นต่ำที่ใช้คำนวณ
      use_days: d.use_days !== false, assume_days: num(d.assume_days, 0),
      window_start: num(d.window_start, 10), window_end: num(d.window_end, 12),
      approve_day: num(d.approve_day, 15), payout_start: num(d.payout_start, 20), payout_end: num(d.payout_end, 22),
      min_reason_len: num(d.min_reason_len, 20), min_service_days: num(d.min_service_days, 0),
      require_face: d.require_face !== false, allow_cancel: d.allow_cancel !== false,
      emergency_enabled: d.emergency_enabled !== false,
      emergency_max_per_year: num(d.emergency_max_per_year, 2),
      emergency_window_hours: num(d.emergency_window_hours, 24),
      emergency_pay_days: num(d.emergency_pay_days, 2),
      emergency_count_in_cap: d.emergency_count_in_cap !== false,
      emergency_require_evidence: d.emergency_require_evidence !== false,
      updated_at: new Date().toISOString(),
    };
    const { error } = await sb().from('advance_config').upsert(row, { onConflict: 'id' });
    if (error) throw error;
    // ตัวคูณวินัยรายช่วงคะแนน
    if (Array.isArray(d.factors)) {
      for (const f of d.factors) {
        if (!f || f.min_score == null) continue;
        await sb().from('score_bands').update({ advance_factor: Number(f.advance_factor) || 0 }).eq('min_score', f.min_score);
      }
    }
    await logAct('บันทึกตั้งค่าเบิกเงินล่วงหน้า', null, 'เพดาน ' + row.max_amount + ' · อัตรา/วัน ' + row.rate_per_day);
    return { ok: true };
  }
  // เพดานเฉพาะบุคคล (override)
  async function hrAdvanceCapSet(d) {
    d = d || {};
    if (!d.emp_id) return { ok: false, error: 'ไม่ระบุพนักงาน' };
    if (d.max_amount === '' || d.max_amount == null) {
      await sb().from('advance_emp_cap').delete().eq('emp_id', String(d.emp_id));
      await logAct('ล้างเพดานเบิกเฉพาะบุคคล', d.emp_id, '');
      return { ok: true, cleared: true };
    }
    const { error } = await sb().from('advance_emp_cap').upsert({
      emp_id: String(d.emp_id), max_amount: Math.max(0, parseInt(d.max_amount) || 0),
      note: d.note || null, set_by: d.by || 'สำนักงาน (HR)', updated_at: new Date().toISOString(),
    }, { onConflict: 'emp_id' });
    if (error) throw error;
    await logAct('ตั้งเพดานเบิกเฉพาะบุคคล', d.emp_id, String(d.max_amount) + ' บาท · ' + (d.note || ''));
    return { ok: true };
  }

  // รายการคำขอ (HR เห็นทุกสาขา · ผจก. เห็นสาขาตัวเอง อ่านอย่างเดียว)
  async function hrAdvanceList(p) {
    p = p || {};
    const me = await _termActor(p);                    // ใช้ตัวตรวจสิทธิ์ตัวเดียวกับระบบพิจารณาเลิกจ้าง
    if (me.role === 'invalid') return { ok: false, error: 'สิทธิ์ไม่ถูกต้อง' };
    const month = p.month || bkkToday().slice(0, 7);
    let q = sb().from('advance_requests').select('*').eq('cycle_month', month).order('keyed_at', { ascending: false });
    if (me.role === 'mgr') q = q.eq('branch_id', me.branch_id);
    if (p.status && p.status !== 'all') q = q.eq('status', p.status);
    const { data, error } = await q;
    if (error) throw error;
    const rows = (data || []).map(r => ({ ...r, status_label: ADV_STATUS[r.status] || r.status }));
    const sum = (arr) => arr.reduce((s, r) => s + Number(r.approved_amount != null ? r.approved_amount : r.amount), 0);
    return {
      ok: true, month, role: me.role,
      can: { review: me.role === 'hr', pay: me.role === 'hr', config: me.role === 'hr', open_window: true },
      rows,
      summary: {
        submitted: rows.filter(r => r.status === 'submitted').length,
        submitted_amount: sum(rows.filter(r => r.status === 'submitted')),
        approved: rows.filter(r => r.status === 'approved').length,
        approved_amount: sum(rows.filter(r => r.status === 'approved')),
        paid: rows.filter(r => r.status === 'paid').length,
        paid_amount: sum(rows.filter(r => r.status === 'paid')),
        emergency: rows.filter(r => r.kind === 'emergency').length,
      },
      status_label: ADV_STATUS,
    };
  }

  // ---- วันครบกำหนดจ่าย (ฉุกเฉิน: N วันทำการ ไม่นับ ส-อา และวันหยุดบริษัท) ----
  async function _payDueDate(fromDate, workDays) {
    const { data: hol } = await sb().from('holidays').select('date').eq('active', true).gte('date', fromDate);
    const holi = new Set((hol || []).map(h => h.date));
    let d = new Date(fromDate + 'T00:00:00'), left = Math.max(1, Number(workDays) || 2);
    while (left > 0) {
      d.setDate(d.getDate() + 1);
      const iso = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
      const dow = d.getDay();
      if (dow === 0 || dow === 6 || holi.has(iso)) continue;   // ข้ามเสาร์-อาทิตย์ + วันหยุดบริษัท
      left--;
    }
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  // ★ HR อนุมัติ / ปรับยอด / ปฏิเสธ  (ผจก. ทำไม่ได้)
  async function hrAdvanceReview(d, auth) {
    const me = await _termActor(auth);
    if (me.role !== 'hr') return { ok: false, error: 'เฉพาะสำนักงาน (HR) เท่านั้นที่อนุมัติคำขอเบิกได้' };
    d = d || {};
    const ids = Array.isArray(d.ids) ? d.ids : (d.id ? [d.id] : []);
    if (!ids.length) return { ok: false, error: 'ไม่ระบุคำขอ' };
    const action = ['approve', 'reject'].includes(d.action) ? d.action : 'approve';
    if (action === 'reject' && (!d.note || !String(d.note).trim())) return { ok: false, error: 'ไม่อนุมัติ ต้องระบุเหตุผล' };

    const cfg = await _advCfgHr();
    const who = d.by || 'สำนักงาน (HR)';
    const now = new Date().toISOString();
    let done = 0; const failed = [];

    for (const id of ids) {
      const { data: r } = await sb().from('advance_requests').select('*').eq('id', id).maybeSingle();
      if (!r) { failed.push({ id, error: 'ไม่พบคำขอ' }); continue; }
      if (r.status !== 'submitted') { failed.push({ id, error: 'คำขอนี้ถูกพิจารณาไปแล้ว (' + (ADV_STATUS[r.status] || r.status) + ')' }); continue; }

      if (action === 'reject') {
        await sb().from('advance_requests').update({
          status: 'rejected', reviewed_by: who, reviewed_at: now, review_note: String(d.note).trim(),
        }).eq('id', id);
        await sb().from('advance_events').insert({ request_id: id, emp_id: r.emp_id, event: 'reject', actor: who, role: 'hr', note: String(d.note).trim(), amount_before: r.amount });
        try {
          await sb().from('emp_notifications').insert({
            emp_id: r.emp_id, kind: 'warn', title: 'คำขอเบิกเงิน ' + r.req_no + ' ไม่ได้รับอนุมัติ',
            body: 'เหตุผล: ' + String(d.note).trim(), ref: 'advance:' + id, created_by: who,
          });
        } catch (_e) { }
        done++; continue;
      }

      // อนุมัติ (ปรับยอดได้ แต่ห้ามเกินที่ขอ)
      let amt = d.approved_amount != null && ids.length === 1 ? Math.floor(Number(d.approved_amount) || 0) : Number(r.amount);
      if (amt <= 0) { failed.push({ id, error: 'ยอดอนุมัติต้องมากกว่า 0' }); continue; }
      if (amt > Number(r.amount)) { failed.push({ id, error: 'อนุมัติเกินยอดที่ขอไม่ได้' }); continue; }

      const due = r.kind === 'emergency'
        ? await _payDueDate(bkkToday(), cfg.emergency_pay_days || 2)      // ฉุกเฉิน: จ่ายภายใน N วันทำการ
        : (r.cycle_month + '-' + String(cfg.payout_start || 20).padStart(2, '0'));

      await sb().from('advance_requests').update({
        status: 'approved', approved_amount: amt, reviewed_by: who, reviewed_at: now,
        review_note: d.note ? String(d.note).trim() : null, payout_due_date: due,
      }).eq('id', id);
      await sb().from('advance_events').insert({
        request_id: id, emp_id: r.emp_id, event: amt !== Number(r.amount) ? 'adjust' : 'approve', actor: who, role: 'hr',
        note: (d.note ? String(d.note).trim() : '') + (amt !== Number(r.amount) ? ' [ปรับยอดจาก ' + r.amount + ' → ' + amt + ']' : ''),
        amount_before: r.amount, amount_after: amt,
      });
      try {
        await sb().from('emp_notifications').insert({
          emp_id: r.emp_id, kind: 'info', title: '✅ อนุมัติคำขอเบิกเงิน ' + r.req_no + ' · ' + amt.toLocaleString() + ' บาท',
          body: (amt !== Number(r.amount) ? ('อนุมัติ ' + amt.toLocaleString() + ' บาท (ขอมา ' + Number(r.amount).toLocaleString() + ')\n') : '')
            + 'กำหนดโอนเงิน: ' + due + (r.kind === 'emergency' ? ' (เบิกฉุกเฉิน)' : ''),
          ref: 'advance:' + id, created_by: who,
        });
      } catch (_e) { }
      done++;
    }
    await logAct(action === 'approve' ? 'อนุมัติคำขอเบิกเงิน' : 'ไม่อนุมัติคำขอเบิกเงิน', null, done + ' รายการ');
    return { ok: true, done, failed };
  }

  // ★ บันทึกการโอนเงิน (HR เท่านั้น)
  async function hrAdvancePay(d, auth) {
    const me = await _termActor(auth);
    if (me.role !== 'hr') return { ok: false, error: 'เฉพาะสำนักงาน (HR) เท่านั้น' };
    d = d || {};
    if (!d.id) return { ok: false, error: 'ไม่ระบุคำขอ' };
    const { data: r } = await sb().from('advance_requests').select('*').eq('id', d.id).maybeSingle();
    if (!r) return { ok: false, error: 'ไม่พบคำขอ' };
    if (r.status !== 'approved') return { ok: false, error: 'จ่ายได้เฉพาะคำขอที่อนุมัติแล้ว' };
    if (!d.payout_ref || !String(d.payout_ref).trim()) return { ok: false, error: 'ต้องระบุเลขอ้างอิงการโอน' };

    let slip = null;
    if (d.slip) { const u = await _uploadMany('advance', [d.slip]); slip = u[0] || null; }
    const who = d.by || 'สำนักงาน (HR)';
    const { error } = await sb().from('advance_requests').update({
      status: 'paid', paid_at: new Date().toISOString(), paid_by: who,
      payout_method: 'transfer', payout_ref: String(d.payout_ref).trim(), payout_slip_url: slip,
    }).eq('id', d.id);
    if (error) throw error;
    await sb().from('advance_events').insert({
      request_id: d.id, emp_id: r.emp_id, event: 'pay', actor: who, role: 'hr',
      note: 'โอนเข้าบัญชี ' + (r.bank_name || '') + ' ' + (r.bank_account || '') + ' · อ้างอิง ' + String(d.payout_ref).trim(),
      amount_after: r.approved_amount != null ? r.approved_amount : r.amount,
    });
    try {
      await sb().from('emp_notifications').insert({
        emp_id: r.emp_id, kind: 'info', title: '💸 โอนเงินเบิกล่วงหน้าแล้ว ' + Number(r.approved_amount != null ? r.approved_amount : r.amount).toLocaleString() + ' บาท',
        body: 'เลขที่คำขอ ' + r.req_no + '\nโอนเข้าบัญชี ' + (r.bank_name || '') + ' ' + (r.bank_account || '') + '\nอ้างอิง ' + String(d.payout_ref).trim()
          + '\n\n⚠️ ยอดนี้จะถูกหักคืนจากเงินเดือนรอบที่จะถึงนี้ทันที ครั้งเดียวเต็มจำนวน',
        ref: 'advance:' + d.id, created_by: who,
      });
    } catch (_e) { }
    await logAct('โอนเงินเบิกล่วงหน้า ' + r.req_no, r.emp_id, String(d.payout_ref).trim());
    return { ok: true };
  }

  // ★ สรุปสำหรับระบบเงินเดือน — ยอดที่ต้องหักคืนในเดือนที่ระบุ
  async function hrAdvancePayroll(month, auth) {
    const me = await _termActor(auth);
    if (me.role !== 'hr') return { ok: false, error: 'เฉพาะสำนักงาน (HR) เท่านั้น' };
    const m = month || bkkToday().slice(0, 7);
    const { data } = await sb().from('advance_requests').select('*').eq('deduct_month', m).eq('status', 'paid').order('emp_id');
    const rows = (data || []).map(r => ({
      req_no: r.req_no, emp_id: r.emp_id, emp_name: r.emp_name, branch_name: r.branch_name,
      cycle_month: r.cycle_month, amount: Number(r.approved_amount != null ? r.approved_amount : r.amount),
      paid_at: r.paid_at, payout_ref: r.payout_ref,
      bank_name: r.bank_name, bank_account: r.bank_account,
      deduct_month: r.deduct_month, deducted: !!r.deducted, deducted_at: r.deducted_at, payroll_ref: r.payroll_ref,
      kind: r.kind, id: r.id,
    }));
    const byEmp = {};
    rows.forEach(r => {
      const e = byEmp[r.emp_id] || (byEmp[r.emp_id] = { emp_id: r.emp_id, emp_name: r.emp_name, branch_name: r.branch_name, total: 0, count: 0, deducted: true });
      e.total += r.amount; e.count++; if (!r.deducted) e.deducted = false;
    });
    return {
      ok: true, month: m, rows, by_emp: Object.values(byEmp),
      total: rows.reduce((s, r) => s + r.amount, 0),
      pending: rows.filter(r => !r.deducted).reduce((s, r) => s + r.amount, 0),
      note: 'ยอดเหล่านี้ต้องหักคืนจากเงินเดือนรอบ ' + m + ' ครั้งเดียวเต็มจำนวน',
    };
  }
  // ทำเครื่องหมายว่าหักคืนจากเงินเดือนแล้ว
  async function hrAdvanceDeduct(d, auth) {
    const me = await _termActor(auth);
    if (me.role !== 'hr') return { ok: false, error: 'เฉพาะสำนักงาน (HR) เท่านั้น' };
    d = d || {};
    const ids = Array.isArray(d.ids) ? d.ids : (d.id ? [d.id] : []);
    if (!ids.length) return { ok: false, error: 'ไม่ระบุรายการ' };
    const who = d.by || 'สำนักงาน (HR)';
    const { error } = await sb().from('advance_requests').update({
      deducted: true, deducted_at: new Date().toISOString(), deducted_by: who, payroll_ref: d.payroll_ref || null,
    }).in('id', ids);
    if (error) throw error;
    for (const id of ids) await sb().from('advance_events').insert({ request_id: id, event: 'deduct', actor: who, role: 'hr', note: 'หักคืนจากเงินเดือนแล้ว' + (d.payroll_ref ? (' · อ้างอิง ' + d.payroll_ref) : '') });
    await logAct('บันทึกหักคืนเงินเบิก', null, ids.length + ' รายการ');
    return { ok: true, done: ids.length };
  }
  // ---- ผ่อนผัน/เลื่อนการหักเงินเบิกไปรอบถัดไป (HR อนุมัติ) ----
  async function hrAdvanceDefer(d, auth) {
    const me = await _termActor(auth);
    if (me.role !== 'hr') return { ok: false, error: 'เฉพาะสำนักงาน (HR) เท่านั้น' };
    d = d || {};
    if (!d.id) return { ok: false, error: 'ไม่ระบุคำขอ' };
    const { data: r } = await sb().from('advance_requests').select('id,deducted,defer_rounds').eq('id', d.id).maybeSingle();
    if (!r) return { ok: false, error: 'ไม่พบคำขอ' };
    if (r.deducted) return { ok: false, error: 'รายการนี้หักคืนไปแล้ว เลื่อนไม่ได้' };
    // ยกเลิกการเลื่อน → กลับมาหักในรอบที่จะถึง
    if (d.cancel) {
      const { error } = await sb().from('advance_requests').update({ defer_rounds: 0, defer_note: null, defer_by: null, defer_at: null }).eq('id', d.id);
      if (error) throw error;
      await sb().from('advance_events').insert({ request_id: d.id, event: 'defer_cancel', actor: me.name, role: 'hr', note: 'ยกเลิกการเลื่อนหัก — กลับมาหักรอบที่จะถึง' });
      await logAct('ยกเลิกเลื่อนหักเงินเบิก', null, String(d.id));
      return { ok: true, cleared: true };
    }
    // เลื่อน N รอบ (ดีฟอลต์ 1) — เพิ่มจากค่าเดิม (เผื่อขอเลื่อนซ้ำ) แต่ถ้าระบุ set=true = ตั้งค่าตรง
    const add = Math.max(1, Number(d.rounds || 1));
    const rounds = d.set ? add : (Math.max(0, Number(r.defer_rounds || 0)) + add);
    const { error } = await sb().from('advance_requests').update({
      defer_rounds: rounds, defer_note: (d.note || '').trim() || null, defer_by: me.name, defer_at: new Date().toISOString(),
    }).eq('id', d.id);
    if (error) throw error;
    await sb().from('advance_events').insert({ request_id: d.id, event: 'defer', actor: me.name, role: 'hr', note: 'เลื่อนการหัก ' + add + ' รอบ (รวมเลื่อน ' + rounds + ' รอบ)' + (d.note ? ' · เหตุผล: ' + d.note : '') });
    await logAct('เลื่อนหักเงินเบิก', null, 'เลื่อน ' + rounds + ' รอบ');
    return { ok: true, rounds };
  }

  // ---- คีย์เบิกให้พนักงาน (HR/ผจก. สร้างคำขอแทนพนักงาน) ----
  async function _nextAdvanceNo() {
    const pre = 'AD-' + (new Date().getFullYear() + 543) + '-';
    const { data } = await sb().from('advance_requests').select('req_no').like('req_no', pre + '%').order('req_no', { ascending: false }).limit(1);
    let n = 0; if (data && data.length) { const m = String(data[0].req_no).match(/(\d+)$/); if (m) n = parseInt(m[1], 10) || 0; }
    return pre + String(n + 1).padStart(4, '0');
  }
  async function hrAdvanceCreate(d, auth) {
    const me = await _termActor(auth);
    if (me.role !== 'hr') return { ok: false, error: 'เฉพาะสำนักงาน (HR) เท่านั้นที่คีย์เบิกให้พนักงานได้' };
    d = d || {};
    if (!d.emp_id) return { ok: false, error: 'เลือกพนักงาน' };
    const amt = Math.floor(Number(d.amount) || 0);
    if (amt <= 0) return { ok: false, error: 'ระบุจำนวนเงินที่เบิก' };
    const { data: emp } = await sb().from('employees').select('emp_id,name,nickname,branch_id,bank_name,bank_account').eq('emp_id', d.emp_id).maybeSingle();
    if (!emp) return { ok: false, error: 'ไม่พบพนักงาน' };
    const { data: br } = await sb().from('branches').select('name').eq('branch_id', emp.branch_id || '').maybeSingle();
    const month = d.cycle_month || cycleMonthOf();   // ดีฟอลต์ = เดือนสิ้นรอบ 21–20 (ไม่ใช่เดือนปฏิทิน)
    const approveNow = d.approve === true;
    const req_no = await _nextAdvanceNo();
    const row = {
      req_no, emp_id: emp.emp_id, emp_name: emp.name, nickname: emp.nickname || null,
      branch_id: emp.branch_id || null, branch_name: (br && br.name) || null,
      kind: 'normal', cycle_month: month, amount: amt,
      reason_category: d.reason_category || 'คีย์โดยสำนักงาน', reason: (d.reason || '').trim() || 'คีย์เบิกโดยสำนักงาน',
      bank_name: emp.bank_name || null, bank_account: emp.bank_account || null,
      status: 'submitted', keyed_at: new Date().toISOString(), device: 'hr-console',
    };
    if (approveNow) {
      const cfg = await _advCfgHr();
      row.status = 'approved'; row.approved_amount = amt; row.reviewed_by = me.name; row.reviewed_at = new Date().toISOString();
      row.payout_due_date = month + '-' + String((cfg && cfg.payout_start) || 20).padStart(2, '0');
    }
    const { data: ins, error } = await sb().from('advance_requests').insert(row).select('id').maybeSingle();
    if (error) throw error;
    await sb().from('advance_events').insert({ request_id: ins && ins.id, emp_id: emp.emp_id, event: 'submit', actor: me.name, role: me.role, note: 'คีย์เบิกให้พนักงานโดยสำนักงาน (HR)', amount_after: amt });
    if (approveNow) {
      await sb().from('advance_events').insert({ request_id: ins && ins.id, emp_id: emp.emp_id, event: 'approve', actor: me.name, role: me.role, note: 'คีย์ + อนุมัติทันที', amount_before: amt, amount_after: amt });
      try { await sb().from('emp_notifications').insert({ emp_id: emp.emp_id, kind: 'info', title: '✅ อนุมัติคำขอเบิกเงิน ' + req_no + ' · ' + amt.toLocaleString() + ' บาท', body: 'สำนักงานคีย์เบิกให้ · กำหนดโอน ' + row.payout_due_date, ref: 'advance:' + (ins && ins.id), created_by: me.name }); } catch (_e) {}
    }
    await logAct('คีย์เบิกเงินให้พนักงาน ' + req_no + (approveNow ? ' (อนุมัติทันที)' : ''), emp.emp_id, amt.toLocaleString());
    return { ok: true, id: ins && ins.id, req_no, approved: approveNow };
  }

  // เปลี่ยน "รอบที่จะหัก" (cycle_month) ของใบเบิกเงินล่วงหน้า — HR เท่านั้น · เฉพาะใบที่จ่ายแล้ว+ยังไม่หัก+ไม่ใช่ผ่อน
  async function hrAdvanceSetCycle(d, auth) {
    const me = await _termActor(auth);
    if (me.role !== 'hr') return { ok: false, error: 'เฉพาะสำนักงาน (HR) เท่านั้น' };
    d = d || {};
    if (!d.id) return { ok: false, error: 'ไม่ระบุคำขอ' };
    if (!/^\d{4}-\d{2}$/.test(String(d.cycle_month || ''))) return { ok: false, error: 'รูปแบบรอบไม่ถูกต้อง (YYYY-MM)' };
    const { data: r } = await sb().from('advance_requests').select('id,deducted,installment_id,req_no,emp_id').eq('id', d.id).maybeSingle();
    if (!r) return { ok: false, error: 'ไม่พบคำขอ' };
    if (r.deducted) return { ok: false, error: 'ใบนี้หักไปแล้ว เปลี่ยนรอบไม่ได้ (ต้องเปิดรอบที่หักก่อน)' };
    if (r.installment_id) return { ok: false, error: 'ใบนี้เป็นแผนผ่อนแล้ว เปลี่ยนรอบที่นี่ไม่ได้' };
    const { error } = await sb().from('advance_requests').update({ cycle_month: d.cycle_month }).eq('id', d.id);
    if (error) throw error;
    await logAct('เปลี่ยนรอบหักเบิกล่วงหน้า ' + r.req_no, r.emp_id, d.cycle_month);
    return { ok: true };
  }
  // ---- แปลงใบเบิกเป็น "ผ่อนหัก" (หักทีละงวดแทนก้อนเดียว) ----
  async function hrAdvanceInstallment(d, auth) {
    const me = await _termActor(auth);
    if (me.role === 'invalid') return { ok: false, error: 'สิทธิ์ไม่ถูกต้อง' };
    d = d || {};
    if (!d.id) return { ok: false, error: 'ไม่ระบุคำขอ' };
    const per = Number(d.per_round) || 0;
    if (per <= 0) return { ok: false, error: 'ระบุยอดหักต่อรอบ' };
    const { data: r } = await sb().from('advance_requests').select('*').eq('id', d.id).maybeSingle();
    if (!r) return { ok: false, error: 'ไม่พบคำขอ' };
    if (me.role === 'mgr' && r.branch_id && me.branch_id && r.branch_id !== me.branch_id) return { ok: false, error: 'ทำได้เฉพาะคำขอในสาขาของท่าน' };
    if (r.status !== 'paid') return { ok: false, error: 'ตั้งผ่อนได้เฉพาะใบที่จ่ายเงินแล้ว' };
    if (r.deducted) return { ok: false, error: 'ใบนี้หักคืน/จัดการไปแล้ว' };
    const total = Number(r.approved_amount != null ? r.approved_amount : r.amount) || 0;
    if (total <= 0) return { ok: false, error: 'ยอดเบิกไม่ถูกต้อง' };
    const cyc = cycleRange('current');
    const { data: ins, error: e1 } = await sb().from('payroll_installments').insert({
      emp_id: r.emp_id, emp_name: r.emp_name, label: 'เบิกเงิน ' + (r.req_no || ''),
      total_amount: total, per_round: per, start_period: cyc.start, status: 'active',
      note: 'แปลงจากใบเบิก ' + (r.req_no || ''), created_by: me.name,
    }).select('id').maybeSingle();
    if (e1) throw e1;
    // ทำเครื่องหมายใบเบิก = จัดการแล้ว (ไม่หักก้อนเดียว) + ผูกแผนผ่อน
    await sb().from('advance_requests').update({ deducted: true, deducted_at: new Date().toISOString(), deducted_by: me.name, installment_id: ins && ins.id, payroll_ref: null }).eq('id', d.id);
    await sb().from('advance_events').insert({ request_id: d.id, emp_id: r.emp_id, event: 'installment', actor: me.name, role: me.role, note: 'แปลงเป็นผ่อน หักงวดละ ' + per.toLocaleString() + ' (รวม ' + total.toLocaleString() + ')' });
    await logAct('แปลงเบิกเป็นผ่อน ' + (r.req_no || ''), r.emp_id, 'งวดละ ' + per);
    return { ok: true, installment_id: ins && ins.id };
  }

  // ---- ไทม์ไลน์คำขอ ----
  async function hrAdvanceTimeline(id) {
    if (!id) return { ok: false, error: 'ไม่ระบุคำขอ' };
    const [{ data: r }, { data: ev }] = await Promise.all([
      sb().from('advance_requests').select('*').eq('id', String(id)).maybeSingle(),
      sb().from('advance_events').select('*').eq('request_id', String(id)).order('at'),
    ]);
    if (!r) return { ok: false, error: 'ไม่พบคำขอ' };
    return { ok: true, request: { ...r, status_label: ADV_STATUS[r.status] || r.status }, events: ev || [] };
  }

  // ============ สิทธิ์เบิกฉุกเฉิน (ผจก. เปิดให้ · ไม่มีสิทธิ์อนุมัติเงิน) ============
  async function hrAdvanceWindowOpen(d, auth) {
    const me = await _termActor(auth);
    if (me.role === 'invalid') return { ok: false, error: 'สิทธิ์ไม่ถูกต้อง' };
    d = d || {};
    if (!d.emp_id) return { ok: false, error: 'ไม่ระบุพนักงาน' };
    if (!d.reason || !String(d.reason).trim()) return { ok: false, error: 'ต้องระบุเหตุผลที่เปิดสิทธิ์ให้' };

    const cfg = await _advCfgHr();
    if (cfg.emergency_enabled === false) return { ok: false, error: 'ระบบเบิกฉุกเฉินปิดใช้งานอยู่' };

    const { data: emp } = await sb().from('employees').select('emp_id,name,nickname,branch_id,active').eq('emp_id', String(d.emp_id)).maybeSingle();
    if (!emp || emp.active === false) return { ok: false, error: 'ไม่พบพนักงาน หรือถูกปิดใช้งาน' };
    if (me.role === 'mgr' && String(emp.branch_id || '') !== me.branch_id)
      return { ok: false, error: 'เปิดสิทธิ์ได้เฉพาะพนักงานในสาขาของท่าน' };

    // มีสิทธิ์เปิดค้างอยู่แล้ว?
    const nowIso = new Date().toISOString();
    const { data: open } = await sb().from('advance_windows').select('id,expires_at')
      .eq('emp_id', emp.emp_id).eq('status', 'open').gt('expires_at', nowIso).limit(1);
    if (open && open.length) return { ok: false, error: 'พนักงานคนนี้มีสิทธิ์เบิกฉุกเฉินที่ยังไม่หมดอายุอยู่แล้ว' };

    // โควตาต่อปี
    const yr = bkkToday().slice(0, 4);
    const { data: used } = await sb().from('advance_requests').select('id,status')
      .eq('emp_id', emp.emp_id).eq('kind', 'emergency').gte('cycle_month', yr + '-01').lte('cycle_month', yr + '-12');
    const cnt = (used || []).filter(r => ['submitted', 'approved', 'paid'].includes(r.status)).length;
    if (cnt >= Number(cfg.emergency_max_per_year || 2))
      return { ok: false, error: 'พนักงานคนนี้ใช้สิทธิ์เบิกฉุกเฉินครบ ' + cfg.emergency_max_per_year + ' ครั้งในปีนี้แล้ว' };

    const hours = Number(cfg.emergency_window_hours || 24);
    const expires = new Date(Date.now() + hours * 3600 * 1000).toISOString();
    const { data: ins, error } = await sb().from('advance_windows').insert({
      emp_id: emp.emp_id, emp_name: emp.nickname || emp.name, branch_id: emp.branch_id || null,
      opened_by: me.role === 'mgr' ? me.name : (d.by || 'สำนักงาน (HR)'),
      opened_emp: me.role === 'mgr' ? me.emp_id : null,
      expires_at: expires, reason: String(d.reason).trim(), status: 'open',
    }).select('id,expires_at').single();
    if (error) throw error;

    await sb().from('advance_events').insert({
      window_id: ins.id, emp_id: emp.emp_id, event: 'window_open',
      actor: me.role === 'mgr' ? me.name : (d.by || 'HR'), role: me.role,
      note: String(d.reason).trim(),
    });
    try {
      await sb().from('emp_notifications').insert({
        emp_id: emp.emp_id, kind: 'info', title: '🚨 เปิดสิทธิ์เบิกฉุกเฉินให้แล้ว',
        body: 'กดปุ่ม "เบิกฉุกเฉิน" ในหน้าลงเวลา (ใส่รหัสพนักงาน) ภายใน ' + hours + ' ชั่วโมง\nต้องระบุเหตุฉุกเฉิน + แนบหลักฐาน',
        ref: 'advwin:' + ins.id, created_by: 'ระบบ',
      });
    } catch (_e) { }
    await logAct('เปิดสิทธิ์เบิกฉุกเฉิน', emp.emp_id, String(d.reason).trim().slice(0, 120));
    return { ok: true, id: ins.id, expires_at: ins.expires_at, hours };
  }
  async function hrAdvanceWindowList(p) {
    p = p || {};
    const me = await _termActor(p);
    if (me.role === 'invalid') return { ok: false, error: 'สิทธิ์ไม่ถูกต้อง' };
    let q = sb().from('advance_windows').select('*').order('opened_at', { ascending: false }).limit(50);
    if (me.role === 'mgr') q = q.eq('branch_id', me.branch_id);
    const { data } = await q;
    const now = Date.now();
    const rows = (data || []).map(w => ({
      ...w,
      expired: w.status === 'open' && new Date(w.expires_at).getTime() <= now,
    }));
    return { ok: true, rows, role: me.role };
  }
  async function hrAdvanceWindowRevoke(d, auth) {
    const me = await _termActor(auth);
    if (me.role === 'invalid') return { ok: false, error: 'สิทธิ์ไม่ถูกต้อง' };
    d = d || {};
    if (!d.id) return { ok: false, error: 'ไม่ระบุสิทธิ์' };
    const { data: w } = await sb().from('advance_windows').select('*').eq('id', d.id).maybeSingle();
    if (!w) return { ok: false, error: 'ไม่พบสิทธิ์นี้' };
    if (me.role === 'mgr' && String(w.branch_id || '') !== me.branch_id) return { ok: false, error: 'ไม่ใช่สาขาของท่าน' };
    if (w.status !== 'open') return { ok: false, error: 'สิทธิ์นี้ถูกใช้/หมดอายุแล้ว' };
    const { error } = await sb().from('advance_windows').update({
      status: 'revoked', revoked_by: me.role === 'mgr' ? me.name : 'สำนักงาน (HR)', revoked_at: new Date().toISOString(),
    }).eq('id', d.id);
    if (error) throw error;
    await sb().from('advance_events').insert({ window_id: d.id, emp_id: w.emp_id, event: 'window_revoke', actor: me.role === 'mgr' ? me.name : 'HR', role: me.role, note: d.note || '' });
    return { ok: true };
  }

  // ---------- HANDOVER (ส่ง/รับผลัด) ----------
  async function hrHandoverList() {
    const [hR, brR] = await Promise.all([
      sb().from('handovers').select('*').order('created_at', { ascending: false }).limit(120),
      sb().from('branches').select('branch_id,name'),
    ]);
    if (hR.error) throw hR.error;
    const brName = {}; (brR.data || []).forEach(b => { brName[b.branch_id] = b.name; });
    const rows = (hR.data || []).map(h => ({ ...h, branch_name: brName[h.branch_id] || h.branch_id || '—' }));
    const counts = {
      no_handover: rows.filter(r => r.status === 'no_handover').length,
      rejected: rows.filter(r => r.status === 'rejected').length,
      pending: rows.filter(r => r.status === 'sent').length,
    };
    return { ok: true, rows, counts };
  }

  // ---------- TASKS (งานในกะ) ----------
  async function hrTaskDefsGet() {
    const { data, error } = await sb().from('task_defs').select('*').order('sort');
    if (error) throw error;
    return { ok: true, rows: data || [] };
  }
  async function hrTaskDefSave(d) {
    if (!d || !d.title) return { ok: false, error: 'ต้องมีชื่องาน' };
    const mp = (Number(d.min_photos) >= 0) ? Number(d.min_photos) : 0;
    const row = { title: String(d.title).trim(), require_photo: mp > 0, min_photos: mp, active: d.active !== false, sort: Number(d.sort) || 0, shift_id: d.shift_id || null, mgr_review: !!d.mgr_review };
    if (d.id) { const { error } = await sb().from('task_defs').update(row).eq('id', d.id); if (error) throw error; }
    else { const { error } = await sb().from('task_defs').insert(row); if (error) throw error; }
    return { ok: true };
  }
  async function hrTaskDefDelete(id) {
    const { error } = await sb().from('task_defs').delete().eq('id', id);
    if (error) throw error;
    return { ok: true };
  }

  // ---------- TASKS v2: ตั้งค่างานในกะรายสาขา ----------
  //   HR  : แก้ได้ทุกอย่าง (เนื้อหางาน · เปิด-ปิด · รอบ/วัน · กะ)
  //   ผจก.: แก้ได้เฉพาะ "งานนี้ให้ผลัดไหนทำ" + "กำหนดวัน" ของสาขาตัวเองเท่านั้น
  async function _tsActor(auth) {
    auth = auth || {};
    if (!auth.mgr_emp) return { role: 'hr', branch_id: null, emp_id: null, name: 'สำนักงาน (HR)' };
    const { data } = await sb().rpc('mgr_login', { p_emp_id: String(auth.mgr_emp), p_pin: String(auth.mgr_pin || '') });
    const row = Array.isArray(data) ? data[0] : data;
    if (!row || !row.branch_id) return { role: 'invalid', branch_id: null, emp_id: null, name: '' };
    return { role: 'mgr', branch_id: String(row.branch_id), emp_id: String(auth.mgr_emp), name: (row.nickname || row.name || 'ผจก.') };
  }
  const _tsArr  = v => Array.isArray(v) ? v : [];
  const _tsInts = v => _tsArr(v).map(x => parseInt(x, 10)).filter(x => !isNaN(x));

  async function hrTaskSetGet(p) {
    const actor = await _tsActor(p);
    if (actor.role === 'invalid') return { ok: false, error: 'PIN ไม่ถูกต้อง' };
    const branch = (actor.role === 'mgr') ? actor.branch_id : String(p.branch || '');
    const { data: defs, error } = await sb().from('task_defs').select('*');
    if (error) throw error;
    let brs = [];
    try { const b = await sb().from('branches').select('branch_id,name,task_v2').order('branch_id'); brs = b.data || []; }
    catch (e) { const b = await sb().from('branches').select('branch_id,name').order('branch_id'); brs = b.data || []; }
    let ov = [], dates = [];
    if (branch) {
      const o = await sb().from('task_def_branches').select('*').eq('branch_id', branch);
      ov = o.data || [];
      const m = String(p.month || '').match(/^(\d{4})-(\d{2})$/);
      if (m) {
        const d = await sb().from('task_def_dates').select('*').eq('branch_id', branch)
          .gte('work_date', m[1] + '-' + m[2] + '-01').lte('work_date', m[1] + '-' + m[2] + '-31');
        dates = d.data || [];
      }
    }
    const rows = (defs || []).slice().sort((a, b) =>
      ((a.step == null ? 99 : a.step) - (b.step == null ? 99 : b.step)) || ((a.sort || 0) - (b.sort || 0)) || (a.id - b.id));
    return { ok: true, role: actor.role, branch, rows, branches: brs, overrides: ov, dates };
  }

  // แก้ "ค่ากลาง" ของงาน — HR เท่านั้น
  async function hrTaskSetSave(p) {
    const actor = await _tsActor(p);
    if (actor.role !== 'hr') return { ok: false, error: 'เปิด-ปิด/แก้ไขงาน ทำได้เฉพาะฝั่ง HR' };
    const d = p.data || {};
    if (!d.id) return { ok: false, error: 'ไม่พบงาน' };
    const row = {};
    ['title', 'how_to', 'criteria', 'photo_hint', 'source_ref', 'qssi_cat', 'who_label', 'link_kind', 'group_kind', 'manual_note']
      .forEach(k => { if (k in d) row[k] = (d[k] === '' ? null : d[k]); });
    if ('freq' in d) row.freq = ['daily', 'weekly', 'monthly'].includes(d.freq) ? d.freq : 'daily';
    if ('days_of_week' in d) row.days_of_week = _tsInts(d.days_of_week);
    if ('day_of_month' in d) row.day_of_month = _tsInts(d.day_of_month);
    if ('shift_ids' in d)    row.shift_ids    = _tsArr(d.shift_ids).map(String);
    if ('active' in d)       row.active       = !!d.active;
    if ('mgr_review' in d)   row.mgr_review   = !!d.mgr_review;
    if ('needs_manual' in d) row.needs_manual = !!d.needs_manual;
    if ('need_review' in d) row.need_review = !!d.need_review;
    if ('flex_report' in d) row.flex_report = !!d.flex_report;
    if ('flex_label' in d)  row.flex_label  = d.flex_label || null;
    if ('per_employee' in d) row.per_employee = !!d.per_employee;
    if ('mgr_owner' in d)    row.mgr_owner    = !!d.mgr_owner;   // ★ ผจก. รับผิดชอบงานนี้ (ระบบมอบให้อัตโนมัติ)
    if ('auto_day' in d)     row.auto_day     = (d.auto_day === 'random_scheduled') ? 'random_scheduled' : null;
    if ('qss_table' in d)    row.qss_table    = (d.qss_table === '' || d.qss_table == null) ? null : Number(d.qss_table);
    if ('sort' in d)         row.sort         = Number(d.sort) || 0;
    if ('step' in d)         row.step         = (d.step === '' || d.step == null) ? null : Number(d.step);
    if ('min_photos' in d)   { const mp = Math.max(0, Number(d.min_photos) || 0); row.min_photos = mp; row.require_photo = mp > 0; }
    if (!Object.keys(row).length) return { ok: false, error: 'ไม่มีข้อมูลให้บันทึก' };
    const { error } = await sb().from('task_defs').update(row).eq('id', d.id);
    if (error) throw error;
    return { ok: true };
  }

  // ตั้งค่าเฉพาะสาขา — HR ตั้งได้ทุกช่อง · ผจก. ตั้งได้เฉพาะ shift_ids / วัน
  async function hrTaskSetBranch(p) {
    const actor = await _tsActor(p);
    if (actor.role === 'invalid') return { ok: false, error: 'PIN ไม่ถูกต้อง' };
    const d = p.data || {};
    const branch = (actor.role === 'mgr') ? actor.branch_id : String(d.branch_id || p.branch || '');
    if (!branch) return { ok: false, error: 'ต้องเลือกสาขาก่อน' };
    if (!d.task_def_id) return { ok: false, error: 'ไม่พบงาน' };
    const row = {
      task_def_id: Number(d.task_def_id), branch_id: branch,
      updated_by: actor.emp_id || 'hr', updated_role: actor.role, updated_at: new Date().toISOString(),
    };
    if ('shift_ids' in d)    row.shift_ids    = (d.shift_ids === null)    ? null : _tsArr(d.shift_ids).map(String);
    if ('days_of_week' in d) row.days_of_week = (d.days_of_week === null) ? null : _tsInts(d.days_of_week);
    if ('day_of_month' in d) row.day_of_month = (d.day_of_month === null) ? null : _tsInts(d.day_of_month);
    if ('note' in d)         row.note         = d.note || null;
    if ('active' in d) {
      if (actor.role !== 'hr') return { ok: false, error: 'เปิด-ปิดงาน ทำได้เฉพาะฝั่ง HR' };
      row.active = (d.active === null) ? null : !!d.active;
    }
    const { error } = await sb().from('task_def_branches').upsert(row, { onConflict: 'task_def_id,branch_id' });
    if (error) throw error;
    return { ok: true };
  }

  // ปฏิทิน: ระบุวันที่เพิ่มงาน (add) หรือข้ามงาน (skip) เฉพาะวัน — HR และ ผจก. ทำได้
  async function hrTaskSetDate(p) {
    const actor = await _tsActor(p);
    if (actor.role === 'invalid') return { ok: false, error: 'PIN ไม่ถูกต้อง' };
    const d = p.data || {};
    const branch = (actor.role === 'mgr') ? actor.branch_id : String(d.branch_id || p.branch || '');
    if (!branch || !d.task_def_id || !d.work_date) return { ok: false, error: 'ข้อมูลไม่ครบ' };
    if (d.remove) {
      const { error } = await sb().from('task_def_dates').delete()
        .eq('task_def_id', Number(d.task_def_id)).eq('branch_id', branch).eq('work_date', d.work_date);
      if (error) throw error;
      return { ok: true };
    }
    const row = {
      task_def_id: Number(d.task_def_id), branch_id: branch, work_date: d.work_date,
      mode: (d.mode === 'skip' ? 'skip' : 'add'), note: d.note || null, created_by: actor.emp_id || 'hr',
    };
    const { error } = await sb().from('task_def_dates').upsert(row, { onConflict: 'task_def_id,branch_id,work_date' });
    if (error) throw error;
    return { ok: true };
  }

  // เปิด/ปิดการใช้แคตตาล็อกใหม่ (v2) รายสาขา — HR เท่านั้น
  async function hrTaskSetV2Flag(p) {
    const actor = await _tsActor(p);
    if (actor.role !== 'hr') return { ok: false, error: 'เฉพาะ HR เท่านั้น' };
    const d = p.data || {};
    const b = String(d.branch_id || '');
    if (!b) return { ok: false, error: 'ต้องเลือกสาขา' };
    const { error } = await sb().from('branches').update({ task_v2: !!d.on }).eq('branch_id', b);
    if (error) throw error;
    return { ok: true };
  }


  // เพิ่มงานใหม่เข้าแคตตาล็อก — HR เท่านั้น
  async function hrTaskSetCreate(p) {
    const actor = await _tsActor(p);
    if (actor.role !== 'hr') return { ok: false, error: 'เพิ่มงานได้เฉพาะฝั่ง HR' };
    const d = p.data || {};
    const title = String(d.title || '').trim();
    if (!title) return { ok: false, error: 'ต้องมีชื่องาน' };
    const dup = await sb().from('task_defs').select('id').eq('title', title).maybeSingle();
    if (dup.data) return { ok: false, error: 'มีงานชื่อนี้อยู่แล้ว' };
    const mp = Math.max(0, Number(d.min_photos) || 0);
    const row = {
      title, active: false, require_photo: mp > 0, min_photos: mp,
      mgr_review: !!d.mgr_review, sort: Number(d.sort) || 0,
      step: (d.step === '' || d.step == null) ? null : Number(d.step),
      group_kind: d.group_kind || null, qssi_cat: d.qssi_cat || null, who_label: d.who_label || null,
      link_kind: d.link_kind || null, source_ref: d.source_ref || null,
      how_to: d.how_to || null, criteria: d.criteria || null, photo_hint: d.photo_hint || null,
      need_review: d.need_review !== false, flex_report: !!d.flex_report, flex_label: d.flex_label || null,
      mgr_owner: !!d.mgr_owner,
      freq: ['daily', 'weekly', 'monthly'].includes(d.freq) ? d.freq : 'daily',
      days_of_week: _tsInts(d.days_of_week), day_of_month: _tsInts(d.day_of_month),
      shift_ids: _tsArr(d.shift_ids).map(String), def_version: 2,
    };
    const { data, error } = await sb().from('task_defs').insert(row).select('id').maybeSingle();
    if (error) throw error;
    return { ok: true, id: data ? data.id : null };
  }

  // ลบงานออกจากแคตตาล็อก — HR เท่านั้น · ถ้าเคยมอบหมายไปแล้วให้ปิดแทนการลบ
  async function hrTaskSetDelete(p) {
    const actor = await _tsActor(p);
    if (actor.role !== 'hr') return { ok: false, error: 'ลบงานได้เฉพาะฝั่ง HR' };
    const id = Number(p.id || (p.data || {}).id || 0);
    if (!id) return { ok: false, error: 'ไม่พบงาน' };
    const used = await sb().from('task_assignments').select('id', { count: 'exact', head: true }).eq('task_def_id', id);
    if ((used.count || 0) > 0) {
      return { ok: false, error: 'งานนี้เคยถูกมอบหมายไปแล้ว ' + used.count + ' ครั้ง — ลบไม่ได้ (ประวัติจะหาย) ให้กด "ปิด" แทน' };
    }
    await sb().from('task_def_dates').delete().eq('task_def_id', id);
    await sb().from('task_def_branches').delete().eq('task_def_id', id);
    const { error } = await sb().from('task_defs').delete().eq('id', id);
    if (error) throw error;
    return { ok: true };
  }


  // เปิด/ปิดงานหลายรายการพร้อมกัน — HR เท่านั้น
  async function hrTaskSetBulk(p) {
    const actor = await _tsActor(p);
    if (actor.role !== 'hr') return { ok: false, error: 'เปิด-ปิดงาน ทำได้เฉพาะฝั่ง HR' };
    const d = p.data || {};
    const ids = _tsArr(d.ids).map(Number).filter(function (x) { return x > 0; });
    if (!ids.length) return { ok: false, error: 'ไม่มีงานให้ตั้งค่า' };
    const branch = String(d.branch_id || '');
    const on = !!d.active;
    const FIELD = ['active', 'need_review', 'flex_report'];
    const field = FIELD.indexOf(String(d.field || '')) >= 0 ? String(d.field) : 'active';
    // need_review / flex_report เป็นค่ากลางของงาน (ไม่แยกสาขา) — ตั้งที่ task_defs เสมอ
    if (!branch || field !== 'active') {
      const patch = {}; patch[field] = on;
      const { error } = await sb().from('task_defs').update(patch).in('id', ids);
      if (error) throw error;
      return { ok: true, n: ids.length, scope: 'central', field: field };
    }
    const now = new Date().toISOString();
    const rows = ids.map(function (id) {
      return { task_def_id: id, branch_id: branch, active: on, updated_by: 'hr', updated_role: 'hr', updated_at: now };
    });
    const { error } = await sb().from('task_def_branches').upsert(rows, { onConflict: 'task_def_id,branch_id' });
    if (error) throw error;
    return { ok: true, n: ids.length, scope: 'branch' };
  }

  async function hrTaskAssign(d) {
    if (!d || !d.emp_id || !Array.isArray(d.def_ids) || !d.def_ids.length) return { ok: false, error: 'เลือกพนักงานและงานอย่างน้อย 1 รายการ' };
    const date = d.work_date || bkkToday();
    const { data: emp } = await sb().from('employees').select('emp_id,name,nickname,branch_id').eq('emp_id', d.emp_id).maybeSingle();
    if (!emp) return { ok: false, error: 'ไม่พบพนักงาน' };
    const { data: defs } = await sb().from('task_defs').select('*').in('id', d.def_ids);
    const { data: existing } = await sb().from('task_assignments').select('task_def_id').eq('emp_id', d.emp_id).eq('work_date', date);
    const have = new Set((existing || []).map(x => x.task_def_id));
    const shift = d.shift_id || emp.default_shift || null;
    const rows = (defs || []).filter(df => !have.has(df.id)).map(df => ({
      work_date: date, emp_id: emp.emp_id, emp_name: emp.nickname || emp.name, branch_id: emp.branch_id || null,
      task_def_id: df.id, title: df.title, require_photo: !!df.require_photo, status: 'todo', shift_id: shift,
    }));
    if (!rows.length) return { ok: true, added: 0 };
    const { error } = await sb().from('task_assignments').insert(rows);
    if (error) throw error;
    await logAct('มอบหมายงาน', emp.emp_id, rows.length + ' งาน · ' + date);
    return { ok: true, added: rows.length };
  }
  async function hrTaskList(date) {
    const d = date || bkkToday();
    // ★ 17 ก.ย. 69 — ติด step (ขั้นตอนการทำงาน) มากับแถวด้วย
    //   task_assignments ไม่มีคอลัมน์ step — มันอยู่ที่ task_defs ฝั่ง HR เลยจัดหมวดไม่ได้
    //   ดึง task_defs มาแมปด้วย task_def_id แล้วยัด step/seq ลงในแถว
    const [tR, brR, dfR, ovR, dtR] = await Promise.all([
      sb().from('task_assignments').select('*').eq('work_date', d).order('status').order('emp_name'),
      sb().from('branches').select('branch_id,name,task_v2'),
      sb().from('task_defs').select('*').order('sort'),
      sb().from('task_def_branches').select('*'),
      sb().from('task_def_dates').select('*').eq('work_date', d),
    ]);
    if (tR.error) throw tR.error;
    const brName = {}, brV2 = {};
    (brR.data || []).forEach(b => { brName[b.branch_id] = b.name; brV2[b.branch_id] = !!b.task_v2; });
    const defs = dfR.data || [];
    const defStep = {}; defs.forEach(x => { defStep[x.id] = x; });
    const rows = (tR.data || []).map(t => {
      const df = defStep[t.task_def_id] || {};
      return { ...t, branch_name: brName[t.branch_id] || t.branch_id || '—',
               step: df.step != null ? Number(df.step) : 0,
               def_sort: df.sort != null ? Number(df.sort) : 9999 };
    });
    const counts = {
      submitted: rows.filter(r => r.status === 'submitted').length,
      sent_back: rows.filter(r => r.status === 'sent_back').length,
      todo: rows.filter(r => r.status === 'todo').length,
      approved: rows.filter(r => r.status === 'approved').length,
    };

    // ★ 17 ก.ย. 69 — หา "งานที่ควรมีของกะนี้ แต่ยังไม่ถูกมอบให้ใครเลย"
    //   เดิม HR เห็นเฉพาะงานที่มีแถวใน task_assignments คือที่มอบแล้วเท่านั้น
    //   งานที่ตั้งไว้แต่ไม่เคยมอบ = ไม่มีแถว = หายไปเงียบ ๆ ธง "ทำครบ" เลยหลอกตาได้
    //   ใช้กติกาชุดเดียวกับฝั่งพนักงาน (_taskDefsFor ใน shared/supabase.js): งานเฉพาะสาขา ·
    //   ตารางเฉพาะวัน · รายวัน/รายสัปดาห์/รายเดือน · กะที่งานนั้นสังกัด
    //   ยกเว้น per_employee และ auto_day='random_scheduled' — จำนวนที่ควรมีขึ้นกับจำนวนคน/การสุ่ม
    //   ยังไม่รู้ล่วงหน้า ถ้านับจะฟ้องผิด
    const unassigned = [];
    try {
      const ovBy = {}; (ovR.data || []).forEach(o => { (ovBy[o.branch_id] = ovBy[o.branch_id] || {})[o.task_def_id] = o; });
      const dtBy = {}; (dtR.data || []).forEach(x => { (dtBy[x.branch_id] = dtBy[x.branch_id] || {})[x.task_def_id] = x; });
      const dd = new Date(d + 'T00:00:00');
      const dayNum = dd.getDate(), dow = dd.getDay();
      const lastDay = new Date(dd.getFullYear(), dd.getMonth() + 1, 0).getDate();
      const pick = (o, x, k) => (o && o[k] != null) ? o[k] : x[k];
      const applies = (branch, group, x) => {
        const o = (ovBy[branch] || {})[x.id] || null;
        if (!brV2[branch]) return x.active !== false && (!x.shift_id || x.shift_id === group);
        const act = (o && o.active != null) ? !!o.active : (x.active !== false);
        if (!act) return false;
        const shifts = pick(o, x, 'shift_ids');
        if (Array.isArray(shifts) && shifts.length) { if (shifts.indexOf(group) < 0) return false; }
        else if (x.shift_id && x.shift_id !== group) return false;
        const ex = (dtBy[branch] || {})[x.id];
        if (ex) return ex.mode !== 'skip';
        const f = String(x.freq || 'daily');
        if (f === 'weekly') { const w = pick(o, x, 'days_of_week') || []; return w.length ? w.indexOf(dow) >= 0 : false; }
        if (f === 'monthly') { const m = pick(o, x, 'day_of_month') || []; return m.length ? (m.indexOf(dayNum) >= 0 || (m.indexOf(0) >= 0 && dayNum === lastDay)) : false; }
        return true;
      };
      // ดูเฉพาะกะที่ "เปิดอยู่จริง" ของวันนั้น (มีงานบนกระดานแล้วอย่างน้อย 1 ชิ้น)
      // กะที่ยังไม่เริ่มไม่ควรขึ้นว่าค้าง จะกลายเป็นเสียงรบกวน
      const pairs = {}; rows.forEach(r => {
        const b = r.branch_id || '', g = String(r.shift_id || '');
        if (!b || !g) return;
        const k = b + '|' + g;
        (pairs[k] = pairs[k] || { branch: b, group: g, have: new Set() }).have.add(r.task_def_id);
      });
      Object.keys(pairs).forEach(k => {
        const p = pairs[k];
        defs.forEach(x => {
          if (p.have.has(x.id)) return;
          if (x.per_employee || x.auto_day === 'random_scheduled') return;
          if (!applies(p.branch, p.group, x)) return;
          unassigned.push({ branch_id: p.branch, shift_id: p.group, task_def_id: x.id,
            title: x.title || '', step: x.step != null ? Number(x.step) : 0,
            def_sort: x.sort != null ? Number(x.sort) : 9999,
            // ★ 4 ธ.ค. 69 — ส่งธงมาด้วย เพื่อให้หน้า HR รู้ว่าใบนี้เป็นงาน ผจก. และต้องแนบรูปกี่รูป
            mgr_owner: !!x.mgr_owner, min_photos: Number(x.min_photos || 0) || (x.require_photo ? 1 : 0) });
        });
      });
    } catch (e) { /* คำนวณไม่ได้ก็ไม่ควรทำให้หน้าตรวจล่ม — แค่ไม่มีธง "ยังไม่มอบ" */ }

    return { ok: true, date: d, rows, counts, unassigned };
  }

  // ============================================================
  // ★ 14 พ.ย. 69 — "งานรายคน" ในหน้ารับส่งผลัด
  //   ส่วนกลางต้องตอบได้ว่า: วันนั้นใครได้งานกี่ชิ้น งานอะไร อยู่ขั้นตอนไหนของ 9 ขั้นตอน
  //   ทำถูกตามคู่มือไหม (ส่งวิธีทำ/เกณฑ์ตรวจ/อ้างอิงคู่มือไปด้วย) และส่งงานตอนไหนของกะ
  //   แล้วให้คะแนน + คอมเมนต์ได้ 2 ระดับ: ต่องาน และสรุปรายคนต่อวัน
  //   ตารางงานไม่มีคอลัมน์เวลาตามคู่มือ (เจ้าของเลือก "ยังไม่ตั้งเวลา") จึงวัดจาก
  //   เวลาเข้า–ออกกะจริงของคนนั้นแทน: ส่งนอกช่วงกะ / ส่งรวบท้ายกะ
  // ============================================================
  const HQ_LABEL = { 5: 'ดีเยี่ยม', 4: 'ดี', 3: 'ผ่านเกณฑ์', 2: 'ต้องปรับปรุง', 1: 'ไม่ผ่าน' };
  // 9 ขั้นตอนการทำงานในผลัด — ชุดเดียวกับที่หน้า HR และหน้าพนักงานใช้ (task_defs.step)
  const TASK_STEPS = {
    1: 'เตรียมความพร้อมก่อนรับผลัด',
    2: 'การรับผลัด',
    3: 'ดำเนินการขายและให้บริการ',
    4: 'การจัดการสินค้า',
    5: 'การจัดการคุณภาพสินค้าอาหารและเครื่องดื่ม (QA)',
    6: 'Shift Survey ตรวจสอบเงินสดระหว่างผลัด',
    7: 'การปิดผลัดและส่งผลัด',
    8: 'On-line ข้อมูลการขายและส่งเอกสารสิ้นวัน',
    9: 'การนำเงินฝากธนาคาร',
  };
  const HQ_BURST_WINDOW = 30;   // นาที — หน้าต่างที่ถือว่า "ส่งรวบทีเดียว"

  async function hqSettings() {
    const out = { auto: true, threshold: 2, points: 5 };
    try {
      const { data } = await sb().from('app_settings').select('key,value')
        .in('key', ['hq_grade_auto', 'hq_grade_threshold', 'hq_grade_points']);
      (data || []).forEach(r => {
        if (r.key === 'hq_grade_auto')      out.auto      = String(r.value) === '1';
        if (r.key === 'hq_grade_threshold') out.threshold = Math.max(1, Math.min(5, parseInt(r.value, 10) || 2));
        if (r.key === 'hq_grade_points')    out.points    = Math.max(0, Math.min(50, parseInt(r.value, 10) || 0));
      });
    } catch (e) { /* ค่าตั้งอ่านไม่ได้ก็ใช้ค่าเริ่มต้น */ }
    return out;
  }
  async function hrHqSettingsGet(p) {
    const actor = await _tsActor(p);
    if (actor.role === 'invalid') return { ok: false, error: 'PIN ไม่ถูกต้อง' };
    return { ok: true, settings: await hqSettings(), role: actor.role, labels: HQ_LABEL };
  }
  async function hrHqSettingsSave(p) {
    const actor = await _tsActor(p);
    if (actor.role !== 'hr') return { ok: false, error: 'แก้ค่าตั้งการให้คะแนน ทำได้เฉพาะฝั่งส่วนกลาง' };
    const d = p.data || {};
    const rows = [
      { key: 'hq_grade_auto',      value: d.auto ? '1' : '0' },
      { key: 'hq_grade_threshold', value: String(Math.max(1, Math.min(5, parseInt(d.threshold, 10) || 2))) },
      { key: 'hq_grade_points',    value: String(Math.max(0, Math.min(50, parseInt(d.points, 10) || 0))) },
    ];
    const { error } = await sb().from('app_settings').upsert(rows, { onConflict: 'key' });
    if (error) throw error;
    return { ok: true, settings: await hqSettings() };
  }

  // "HH:MM:SS" ของกะ + วันทำงาน → เวลาจริงแบบ epoch ms (โซนไทย)
  // กะดึกข้ามเที่ยงคืน: end <= start ให้บวกไปอีกวัน
  function _hqShiftWindow(workDate, sh) {
    if (!workDate || !sh || !sh.start_time || !sh.end_time) return null;
    const mk = (t, addDay) => {
      const m = String(t).match(/^(\d{1,2}):(\d{2})/); if (!m) return null;
      return Date.parse(workDate + 'T' + String(m[1]).padStart(2, '0') + ':' + m[2] + ':00+07:00')
        + (addDay ? 86400000 : 0);
    };
    const s = mk(sh.start_time, false); if (s == null) return null;
    let e = mk(sh.end_time, false);     if (e == null) return null;
    if (e <= s) e = mk(sh.end_time, true);
    return { start: s, end: e };
  }

  async function hrDayTasks(p) {
    const actor = await _tsActor(p);
    if (actor.role === 'invalid') return { ok: false, error: 'PIN ไม่ถูกต้อง' };
    const date = String(p.date || '').match(/^\d{4}-\d{2}-\d{2}$/) ? p.date : bkkToday();
    const onlyBranch = (actor.role === 'mgr') ? actor.branch_id : (p.branch ? String(p.branch) : '');

    const [tasks, defs, emps, brs, shs, attn, revs, settings] = await Promise.all([
      fetchPaged(() => {
        let q = sb().from('task_assignments')
          .select('id,work_date,emp_id,emp_name,branch_id,task_def_id,title,shift_id,status,'
                + 'submitted_at,reviewed_at,reviewer,review_note,emp_note,photos,photo_url,require_photo,'
                + 'sent_back_count,needs_mgr,mgr_result,closed_reason,closed_at,'
                + 'hq_score,hq_comment,hq_by,hq_at')
          .eq('work_date', date);
        if (onlyBranch) q = q.eq('branch_id', onlyBranch);
        return q.order('id');
      }),
      fetchPaged(() => sb().from('task_defs')
        .select('id,title,step,sort,min_photos,require_photo,how_to,criteria,photo_hint,source_ref,'
              + 'qssi_cat,who_label,link_kind,qss_table,freq,mgr_review,needs_manual,manual_note').order('sort')),
      fetchPaged(() => sb().from('employees').select('emp_id,name,nickname,branch_id,default_shift,active').order('emp_id')),
      fetchPaged(() => sb().from('branches').select('branch_id,name').order('branch_id')),
      fetchPaged(() => sb().from('shifts').select('shift_id,name,start_time,end_time,main_shift').order('start_time')),
      fetchPaged(() => {
        let q = sb().from('attendance').select('emp_id,work_date,shift_id,branch_id,check_in,check_out,late_min,status')
          .eq('work_date', date);
        if (onlyBranch) q = q.eq('branch_id', onlyBranch);
        return q.order('emp_id');
      }),
      fetchPaged(() => {
        let q = sb().from('shift_day_reviews').select('*').eq('work_date', date);
        if (onlyBranch) q = q.eq('branch_id', onlyBranch);
        return q.order('emp_id');
      }),
      hqSettings(),
    ]);

    // ★ 14 พ.ย. 69 — ข้อความฝากผลัดของวันนั้น (และของเมื่อวาน ไว้หาข้อความที่ผลัดเช้ารับมา)
    let subs = [];
    try {
      subs = await fetchPaged(() => {
        let q = sb().from('shift_submits').select('id,work_date,branch_id,shift_id,emp_name,note,submitted_at')
          .gte('work_date', _dShift(date, -1)).lte('work_date', date);
        if (onlyBranch) q = q.eq('branch_id', onlyBranch);
        return q.order('submitted_at');
      });
    } catch (e) { subs = []; }
    const subBy = {};
    subs.forEach(s => { subBy[String(s.work_date) + '|' + String(s.branch_id || '') + '|' + String(s.shift_id || '')] = s; });

    const defBy = {}; defs.forEach(d => { defBy[d.id] = d; });
    const empBy = {}; emps.forEach(e => { empBy[String(e.emp_id)] = e; });
    const brBy  = {}; brs.forEach(b => { brBy[String(b.branch_id)] = b.name; });
    const shBy  = {}; shs.forEach(s => { shBy[String(s.shift_id)] = s; });
    const attBy = {}; attn.forEach(a => { attBy[String(a.emp_id)] = a; });
    const revBy = {}; revs.forEach(r => { revBy[String(r.emp_id) + '|' + String(r.shift_id || '')] = r; });

    // จัดกลุ่ม: 1 การ์ด = พนักงาน 1 คน · 1 กะ
    const groups = {};
    tasks.forEach(t => {
      const eid = String(t.emp_id || '');
      const sid = String(t.shift_id || '');
      const k = eid + '|' + sid;
      if (!groups[k]) {
        const e = empBy[eid] || {};
        const sh = shBy[sid] || null;
        const att = attBy[eid] || null;
        groups[k] = {
          key: k, emp_id: eid,
          name: e.name || t.emp_name || eid,
          nickname: e.nickname || '',
          branch_id: t.branch_id || e.branch_id || '',
          branch_name: brBy[String(t.branch_id || e.branch_id || '')] || (t.branch_id || '—'),
          shift_id: sid,
          shift_name: sh ? (sh.name || sid) : (sid || 'ไม่ระบุกะ'),
          shift_start: sh ? sh.start_time : null,
          shift_end:   sh ? sh.end_time   : null,
          check_in:  att ? att.check_in  : null,
          check_out: att ? att.check_out : null,
          late_min:  att ? (att.late_min || 0) : null,
          attn_status: att ? att.status : null,
          tasks: [], steps: {},
          total: 0, done: 0, open: 0, back: 0, graded: 0, no_photo: 0,
          outside: 0, burst_max: 0, first_at: null, last_at: null,
          review: revBy[k] || null,
        };
      }
      const g = groups[k];
      const df = defBy[t.task_def_id] || {};
      const step = df.step != null ? Number(df.step) : 0;
      const minPhotos = df.min_photos != null ? Number(df.min_photos) : (t.require_photo ? 1 : 0);
      const ph = Array.isArray(t.photos) && t.photos.length ? t.photos : (t.photo_url ? [t.photo_url] : []);
      const row = {
        id: t.id, task_def_id: t.task_def_id, title: t.title || df.title || '',
        step, step_name: TASK_STEPS[step] || '',
        sort: df.sort != null ? Number(df.sort) : 9999,
        status: t.status || 'todo',
        submitted_at: t.submitted_at || null, reviewed_at: t.reviewed_at || null,
        reviewer: t.reviewer || '', review_note: t.review_note || '', emp_note: t.emp_note || '',
        photos: ph, photo_count: ph.length, min_photos: minPhotos,
        sent_back_count: t.sent_back_count || 0,
        closed_reason: t.closed_reason || null,
        // รายละเอียดจากคู่มือ — ไว้ให้ส่วนกลางเทียบว่าทำถูกไหม
        how_to: df.how_to || '', criteria: df.criteria || '', photo_hint: df.photo_hint || '',
        source_ref: df.source_ref || '', who_label: df.who_label || '',
        qssi_cat: df.qssi_cat || '', link_kind: df.link_kind || '', qss_table: df.qss_table || null,
        freq: df.freq || 'daily', needs_manual: !!df.needs_manual, manual_note: df.manual_note || '',
        // คะแนนจากส่วนกลาง
        hq_score: t.hq_score != null ? Number(t.hq_score) : null,
        hq_comment: t.hq_comment || '', hq_by: t.hq_by || '', hq_at: t.hq_at || null,
        // เวลา (เติมด้านล่างเมื่อรู้กรอบกะแล้ว)
        mins_in: null, mins_to_end: null, outside: false,
      };
      g.tasks.push(row);
      g.total++;
      g.steps[step] = (g.steps[step] || 0) + 1;
      if (row.status === 'approved') g.done++;
      if (row.status === 'todo' || row.status === 'submitted') g.open++;
      if (row.status === 'sent_back') g.back++;
      if (row.hq_score != null) g.graded++;
      if (minPhotos > 0 && ph.length < minPhotos && row.status !== 'todo') g.no_photo++;
    });

    // เวลา: เทียบกับช่วงกะจริง (ลงเวลาเข้า–ออก ถ้าไม่มีก็ใช้เวลาตามตารางกะ)
    const out = Object.keys(groups).map(k => {
      const g = groups[k];
      const win = _hqShiftWindow(date, shBy[g.shift_id]) || null;
      const t0 = g.check_in  ? Date.parse(g.check_in)  : (win ? win.start : null);
      const t1 = g.check_out ? Date.parse(g.check_out) : (win ? win.end   : null);
      const stamps = [];
      g.tasks.forEach(r => {
        if (!r.submitted_at) return;
        const ts = Date.parse(r.submitted_at);
        if (!isFinite(ts)) return;
        stamps.push(ts);
        if (t0 != null) r.mins_in     = Math.round((ts - t0) / 60000);
        if (t1 != null) r.mins_to_end = Math.round((t1 - ts) / 60000);
        // ส่งก่อนเข้างาน หรือหลังออกงานเกิน 15 นาที = อยู่นอกช่วงกะ
        if (t0 != null && ts < t0 - 60000) r.outside = true;
        if (t1 != null && ts > t1 + 15 * 60000) r.outside = true;
        if (r.outside) g.outside++;
      });
      stamps.sort((a, b) => a - b);
      g.first_at = stamps.length ? new Date(stamps[0]).toISOString() : null;
      g.last_at  = stamps.length ? new Date(stamps[stamps.length - 1]).toISOString() : null;
      // ส่งรวบทีเดียว: จำนวนงานมากสุดที่ส่งภายในหน้าต่าง 30 นาทีเดียวกัน
      let burst = 0;
      for (let i = 0; i < stamps.length; i++) {
        let n = 0;
        for (let j = i; j < stamps.length && stamps[j] - stamps[i] <= HQ_BURST_WINDOW * 60000; j++) n++;
        if (n > burst) burst = n;
      }
      g.burst_max = burst;
      g.submitted_count = stamps.length;
      g.tasks.sort((a, b) => (a.step - b.step) || (a.sort - b.sort) || (a.id - b.id));
      // ค่าเฉลี่ยคะแนนต่องานที่ให้ไว้ — ใช้เสนอคะแนนสรุปรายวัน
      const gs = g.tasks.map(r => r.hq_score).filter(v => v != null);
      g.avg_task = gs.length ? Math.round((gs.reduce((a, b) => a + b, 0) / gs.length) * 100) / 100 : null;
      g.suggest  = g.avg_task != null ? Math.max(1, Math.min(5, Math.round(g.avg_task))) : null;

      // ข้อความฝากผลัด: ที่ผลัดนี้ฝากต่อไป (out) และที่รับมาจากผลัดก่อนหน้า (in)
      const out = subBy[date + '|' + String(g.branch_id || '') + '|' + g.shift_id] || null;
      g.note_out = out ? Object.assign({ shift_name: g.shift_name, by: out.emp_name || '', at: out.submitted_at },
                                       _noteInfo(out.note)) : null;
      const pv = _prevMainShift(shBy ? Object.keys(shBy).map(k => shBy[k]) : [], g.shift_id, date);
      const inn = pv ? (subBy[pv.work_date + '|' + String(g.branch_id || '') + '|' + pv.shift_id] || null) : null;
      const innInfo = inn ? _noteInfo(inn.note) : null;
      g.note_in = (innInfo && innInfo.has_note)
        ? Object.assign({ shift_name: pv.name || pv.shift_id, by: inn.emp_name || '', at: inn.submitted_at,
                          work_date: pv.work_date }, innInfo)
        : null;
      return g;
    });

    out.sort((a, b) => String(a.branch_id).localeCompare(String(b.branch_id))
      || String(a.shift_id).localeCompare(String(b.shift_id))
      || String(a.name).localeCompare(String(b.name), 'th'));

    const stats = {
      people: out.length,
      tasks: out.reduce((n, g) => n + g.total, 0),
      graded: out.reduce((n, g) => n + g.graded, 0),
      reviewed: out.filter(g => g.review && g.review.score != null).length,
      waiting_ack: out.filter(g => g.review && g.review.reviewed_at && !g.review.ack_at).length,
      open: out.reduce((n, g) => n + g.open, 0),
    };
    return { ok: true, date, role: actor.role, branch: onlyBranch, rows: out, stats,
             steps: TASK_STEPS, labels: HQ_LABEL, settings, burst_window: HQ_BURST_WINDOW,
             branches: brs, shifts: shs };
  }

  // ให้คะแนน + คอมเมนต์ "ต่องาน"
  async function hrTaskGrade(p) {
    const actor = await _tsActor(p);
    if (actor.role !== 'hr') return { ok: false, error: 'การให้คะแนนจากส่วนกลาง ทำได้เฉพาะฝั่งสำนักงาน' };
    const d = p.data || {};
    const id = Number(d.id); if (!id) return { ok: false, error: 'ไม่พบงานนี้' };
    const clear = (d.score === '' || d.score == null) && !String(d.comment || '').trim();
    const score = clear ? null : Math.max(1, Math.min(5, parseInt(d.score, 10) || 0)) || null;
    const upd = {
      hq_score: score,
      hq_comment: clear ? null : (String(d.comment || '').slice(0, 1000) || null),
      hq_by: clear ? null : (actor.name || 'สำนักงาน (HR)'),
      hq_at: clear ? null : new Date().toISOString(),
    };
    const { error } = await sb().from('task_assignments').update(upd).eq('id', id);
    if (error) throw error;
    return { ok: true, cleared: clear };
  }

  // ให้คะแนนสรุป "รายคนต่อวัน" + คอมเมนต์ถึงพนักงาน (+ หักคะแนนวินัยถ้าต่ำกว่าเกณฑ์)
  async function hrDayReviewSave(p) {
    const actor = await _tsActor(p);
    if (actor.role !== 'hr') return { ok: false, error: 'การให้คะแนนจากส่วนกลาง ทำได้เฉพาะฝั่งสำนักงาน' };
    const d = p.data || {};
    const emp_id = String(d.emp_id || ''); if (!emp_id) return { ok: false, error: 'ไม่พบพนักงาน' };
    const work_date = String(d.work_date || '').match(/^\d{4}-\d{2}-\d{2}$/) ? d.work_date : bkkToday();
    const shift_id = String(d.shift_id || '');
    const score = (d.score === '' || d.score == null) ? null : Math.max(1, Math.min(5, parseInt(d.score, 10) || 0)) || null;
    const comment = String(d.comment || '').trim().slice(0, 2000);
    if (score == null && !comment) return { ok: false, error: 'ใส่คะแนนหรือคอมเมนต์อย่างน้อยหนึ่งอย่าง' };

    const set = await hqSettings();
    // หักกี่คะแนน: ถ้าหน้าจอส่งมาก็ใช้ค่านั้น (ส่วนกลางปรับได้) ไม่ส่งมาก็ใช้ค่าตั้ง
    let deduct = (d.deduct === '' || d.deduct == null)
      ? ((set.auto && score != null && score <= set.threshold) ? set.points : 0)
      : Math.max(0, Math.min(50, parseInt(d.deduct, 10) || 0));

    // สแนปช็อตตัวเลขงานของวันนั้น
    const myTasks = await fetchPaged(() => sb().from('task_assignments')
      .select('id,status,hq_score,shift_id').eq('work_date', work_date).eq('emp_id', emp_id).order('id'));
    const mine = myTasks.filter(t => String(t.shift_id || '') === shift_id);
    const gs = mine.map(t => t.hq_score).filter(v => v != null);
    const emp = await sb().from('employees').select('emp_id,name,nickname,branch_id').eq('emp_id', emp_id).maybeSingle();
    const e = (emp && emp.data) || {};
    const nowIso = new Date().toISOString();

    const prev = await sb().from('shift_day_reviews').select('id,score_event_id,ack_at')
      .eq('emp_id', emp_id).eq('work_date', work_date).eq('shift_id', shift_id).maybeSingle();
    const prevRow = (prev && prev.data) || null;

    const row = {
      work_date, emp_id, shift_id,
      emp_name: e.name || String(d.emp_name || ''),
      branch_id: e.branch_id || String(d.branch_id || '') || null,
      score, comment: comment || null,
      tasks_total: mine.length,
      tasks_graded: gs.length,
      tasks_open: mine.filter(t => (t.status || 'todo') === 'todo' || t.status === 'submitted').length,
      tasks_back: mine.filter(t => t.status === 'sent_back').length,
      avg_task: gs.length ? Math.round((gs.reduce((a, b) => a + b, 0) / gs.length) * 100) / 100 : null,
      deduct,
      reviewer: actor.name || 'สำนักงาน (HR)',
      reviewed_at: nowIso,
      updated_at: nowIso,
      // แก้คะแนน/คอมเมนต์ใหม่ = ต้องให้พนักงานรับทราบอีกครั้ง
      ack_at: null, ack_note: null, ack_device: null,
    };

    // ----- คะแนนวินัย: ลบเหตุเดิมก่อนเสมอ แล้วลงใหม่ถ้ายังต้องหัก -----
    //   ถ้าไม่ลบ แก้คะแนนไปมาจะกลายเป็นหักซ้ำหลายรอบในเดือนเดียว
    if (prevRow && prevRow.score_event_id) {
      try { await sb().from('score_events').delete().eq('id', prevRow.score_event_id); } catch (_e) { }
    }
    let score_event_id = null;
    if (deduct > 0) {
      const label = 'งานในกะไม่ได้มาตรฐาน (ส่วนกลางตรวจและให้คะแนน)';
      const note = (score != null ? ('คะแนนงานในกะ ' + score + '/5 · ' + (HQ_LABEL[score] || '')) : 'คอมเมนต์จากส่วนกลาง')
        + (comment ? (' — ' + comment.slice(0, 200)) : '');
      const ins = await sb().from('score_events').insert({
        emp_id, event_date: work_date, rule_key: 'hq_day_low', label,
        points: -Math.abs(deduct), note, created_by: actor.name || 'HR',
      }).select('id').maybeSingle();
      score_event_id = (ins && ins.data && ins.data.id) || null;
    }
    row.score_event_id = score_event_id;

    let savedId = null;
    if (prevRow) {
      const { error } = await sb().from('shift_day_reviews').update(row).eq('id', prevRow.id);
      if (error) throw error;
      savedId = prevRow.id;
    } else {
      const { data: ins, error } = await sb().from('shift_day_reviews').insert(row).select('id').maybeSingle();
      if (error) throw error;
      savedId = (ins && ins.id) || null;
    }

    await logAct('ให้คะแนนงานในกะ', emp_id,
      work_date + ' · ' + (score != null ? (score + '/5') : 'ไม่ให้คะแนน') + (deduct > 0 ? (' · หักวินัย ' + deduct) : ''));
    return { ok: true, id: savedId, deduct, row };
  }

  // ลบผลตรวจของวันนั้น (ลงผิดคน/ผิดวัน) — คืนคะแนนวินัยที่หักไปด้วย
  async function hrDayReviewDelete(p) {
    const actor = await _tsActor(p);
    if (actor.role !== 'hr') return { ok: false, error: 'ลบผลตรวจ ทำได้เฉพาะฝั่งสำนักงาน' };
    const id = Number(p.id); if (!id) return { ok: false, error: 'ไม่พบรายการ' };
    const cur = await sb().from('shift_day_reviews').select('id,emp_id,work_date,score_event_id').eq('id', id).maybeSingle();
    const r = (cur && cur.data) || null;
    if (!r) return { ok: false, error: 'ไม่พบรายการ' };
    if (r.score_event_id) { try { await sb().from('score_events').delete().eq('id', r.score_event_id); } catch (_e) { } }
    const { error } = await sb().from('shift_day_reviews').delete().eq('id', id);
    if (error) throw error;
    await logAct('ลบผลตรวจงานในกะ', r.emp_id, String(r.work_date || ''));
    return { ok: true };
  }

  async function hrTaskReview(id, status, note, markup) {
    const { data: t } = await sb().from('task_assignments').select('emp_id,title,sent_back_count,needs_mgr,shift_id,checked_by_emp,checked_by_name,checked_by_shift').eq('id', id).maybeSingle();
    const nowIso = new Date().toISOString();
    const upd = { status: status === 'approved' ? 'approved' : 'sent_back', reviewer: 'ผู้จัดการ', review_note: note || null, reviewed_at: nowIso };
    if (status !== 'approved') upd.sent_back_count = ((t && t.sent_back_count) || 0) + 1;
    // ★ 16 ก.ย. 69 — ตีกลับเมื่อไรก็ต้องระบุตัวคนที่ต้องแก้เสมอ
    //   เดิมตั้งเฉพาะงานที่ติ๊ก "ผจก.ตรวจ" → งานอื่น fix_emp เป็น null
    //   ทำให้กล่อง "งานที่ต้องแก้" ของพนักงานว่าง — พนักงานหาปุ่มแก้ไม่เจอ แต่ผลัดกลับถูกล็อก
    if (status !== 'approved' && t) {
      const _toChecker = !!t.checked_by_emp && t.checked_by_emp !== t.emp_id;
      upd.fix_emp = _toChecker ? t.checked_by_emp : t.emp_id;
      upd.fix_emp_name = _toChecker ? (t.checked_by_name || '') : null;
      upd.fix_shift_id = _toChecker ? (t.checked_by_shift || null) : (t.shift_id || null);
      upd.fix_assigned_at = nowIso;
      upd.fix_done_at = null;
    }
    // HR/สำนักงานตรวจงานที่ติ๊ก "ผจก.ตรวจ" → ถือว่าปิดการตรวจแล้ว ไม่ให้ค้างในคิว ผจก. ตลอดไป
    if (t && t.needs_mgr === true) {
      upd.mgr_checked_at = nowIso;
      upd.mgr_checked_by = 'สำนักงาน (HR)';
      upd.mgr_result = (status === 'approved') ? 'approved' : 'sent_back';
    }
    // รูปที่ผู้ตรวจวาดชี้จุด (data URL) → อัปโหลดเก็บเป็น review_markup
    // ★ 4 ธ.ค. 69 — เดิมเก็บเฉพาะตอนตีกลับ · "ผ่านแต่ฝากจุดที่ต้องปรับ" ก็เก็บได้แล้ว รอบหน้าพนักงานจะได้แก้
    if (Array.isArray(markup) && markup.length) {
      const urls = [];
      for (const m of markup) {
        if (typeof m === 'string' && m.startsWith('data:')) {
          try { urls.push(await window.HR.uploadPhoto('employee-docs', 'markup/' + id + '_' + Date.now() + '_' + urls.length + '.jpg', m)); } catch (e) { console.warn('markup upload', e); }
        } else if (typeof m === 'string' && m) { urls.push(m); }
      }
      upd.review_markup = urls.length ? urls : null;
    }
    // หมายเหตุ: อนุมัติแล้วไม่ลบ review_markup — เก็บไว้ให้ดูในรายงานว่าเคยสั่งแก้อะไร (คู่กับรูปที่แก้แล้ว)
    const { error } = await sb().from('task_assignments').update(upd).eq('id', id);
    if (error) throw error;
    await logAct(status === 'approved'
      ? ((note || (Array.isArray(markup) && markup.length)) ? 'อนุมัติงาน (มีคอมเมนต์)' : 'อนุมัติงาน')
      : 'ตีงานกลับ', t ? t.emp_id : null, (t ? t.title : '') + (note ? (' · ' + note) : ''));
    return { ok: true };
  }
  // ---------- ผจก. ตรวจงานในกะที่ติ๊กไว้ (ข้าม HR) ----------
  async function hrMgrIntaskList(branch, date) {
    // ดึงงานที่ "ส่งแล้ว รอตรวจ" ของสาขานั้นทั้งหมด แล้วค่อยคัดว่าเป็นงานที่ ผจก.ต้องตรวจ
    // เกณฑ์: needs_mgr === true  หรือ  (needs_mgr ว่าง/ยังไม่ถูกประทับ  และ  task_def ติ๊ก "ผจก.ตรวจ" และกะนั้นไม่ได้ปิดการตรวจของ ผจก.)
    //  → รองรับงานเก่าที่ส่งก่อนเปิดฟีเจอร์ และเครื่องพนักงานที่ยังแคชสคริปต์เดิม
    // ผจก.ต้องตรวจซ้ำได้แม้ผลัดถัดไปจะกด "ผ่าน" ไปแล้ว → ดึงทั้ง submitted และ approved ที่ ผจก.ยังไม่ได้ตรวจ
    // จำกัด "เฉพาะวันที่ที่ดูอยู่" (ค่าเริ่มต้น = วันนี้) ไม่งั้นงานย้อนหลังจะกองรวมกันทุกวัน
    // ⚠️ กะข้ามวัน (กะดึก): work_date เป็นของ "เมื่อวาน" แต่กะยังคาบเกี่ยวมาถึงวันนี้
    //    → ดึงของเมื่อวานมาด้วย แล้วเก็บไว้เฉพาะแถวที่เป็น "กะข้ามคืน" (เหมือนลอจิกหน้ารับส่งผลัด)
    const day = date || bkkToday();
    const prevDay = addDays(day, -1);
    // ★ 21 ก.ย. 69 — งานที่ ผจก. ยังไม่ได้ตรวจของ 3 วันก่อนหน้า "ยกมา" ในคิวของวันที่ดูอยู่ด้วย
    //   เดิม: วันถัดไปเห็นเฉพาะกะข้ามคืนของเมื่อวาน → งานกะบ่าย (12:30–22:30) ที่ส่ง/ผลัดถัดไปตรวจหลัง ผจก. เลิกงาน
    //         หลุดจากคิววันรุ่งขึ้น ผจก. ตรวจครบตามที่เห็น แต่พอย้อนดูวันก่อนยังค้าง "รอตรวจ"
    const CARRY_DAYS = 3;
    const carryFrom = addDays(day, -CARRY_DAYS);
    let q = sb().from('task_assignments').select('*').gte('work_date', carryFrom).lte('work_date', day)
      .in('status', ['submitted', 'approved']).is('mgr_checked_at', null).order('work_date', { ascending: false }).order('shift_id').limit(1000);   // ★ เอาเฉพาะที่ ผจก.ยังไม่ตรวจ (คิวยกมาหลายวันจะไม่ชนเพดาน)
    if (branch) q = q.eq('branch_id', branch);

    // งานที่ ผจก.ตีกลับ แล้วพนักงานเพิ่งส่งกลับมา "ข้ามวัน" (work_date เป็นของวันเก่า)
    // ต้องกลับเข้าคิวตรวจซ้ำด้วย ไม่งั้นจะหายไปเลย
    let q2 = sb().from('task_assignments').select('*')
      .eq('status', 'submitted').not('fix_done_at', 'is', null).is('mgr_checked_at', null)
      .order('fix_done_at', { ascending: false }).limit(100);
    if (branch) q2 = q2.eq('branch_id', branch);

    const [tR, t2R, brR, dfR, shR] = await Promise.all([
      q, q2,
      sb().from('branches').select('branch_id,name'),
      sb().from('task_defs').select('id,mgr_review,mgr_owner'),
      sb().from('shifts').select('shift_id,mgr_review,name,start_time,end_time'),
    ]);
    if (tR.error) throw tR.error;
    const brName = {}; (brR.data || []).forEach(b => { brName[b.branch_id] = b.name; });
    const defMgr = {}; (dfR.data || []).forEach(d => { defMgr[d.id] = !!d.mgr_review; });
    // ★ งานของ ผจก. — เข้าคิวตรวจเสมอ แม้กะนั้นจะปิด "ผจก.ตรวจ" ไว้
    const defOwn = {}; (dfR.data || []).forEach(d => { defOwn[d.id] = !!d.mgr_owner; });
    const shOff = {}, shName = {}, shOvernight = {};
    (shR.data || []).forEach(s => {
      shOff[s.shift_id] = (s.mgr_review === false);
      shName[s.shift_id] = s.name || s.shift_id;
      // กะข้ามคืน = เวลาเลิกน้อยกว่า/เท่ากับเวลาเข้า (เช่น 22:00 → 06:00)
      shOvernight[s.shift_id] = !!(s.start_time && s.end_time && String(s.end_time) <= String(s.start_time));
    });

    // รวมงาน "แก้แล้วส่งกลับ" (ข้ามวันได้) เข้ากับงานของวันที่ดูอยู่ · ตัดตัวซ้ำด้วย id
    const byId = {};
    (tR.data || []).forEach(t => { byId[t.id] = t; });
    (t2R.data || []).forEach(t => { byId[t.id] = Object.assign({}, byId[t.id] || {}, t, { resubmitted: true }); });
    const all = Object.values(byId);

    // ตัดสินจาก "การตั้งค่าปัจจุบัน" เป็นหลัก (needs_mgr default=false ทำให้แถวที่ไม่ถูกประทับหลุดคิว)
    const pick = all.filter(t => {
      if (t.mgr_checked_at) return false;      // ผจก.ตรวจซ้ำไปแล้ว
      const isResubmit = !!t.fix_done_at && t.status === 'submitted';   // แก้แล้วส่งกลับ → เข้าคิวเสมอ ไม่ผูกกับวันที่
      if (!isResubmit) {
        // ของเมื่อวาน: เก็บไว้เฉพาะกะข้ามคืน (กะดึกที่คาบเกี่ยวมาถึงวันที่ดูอยู่)
        // ของวันก่อน (ภายใน CARRY_DAYS): ยังไม่ได้ตรวจ → ยกมาเสมอ (ไม่ใช่แค่กะข้ามคืน)
        if (String(t.work_date) > day || String(t.work_date) < carryFrom) return false;
      }
      return t.needs_mgr === true || (!!defMgr[t.task_def_id] && (defOwn[t.task_def_id] || !shOff[t.shift_id]));
    });

    // ชื่อพนักงาน (ผู้ส่ง + ผู้ตรวจของผลัดถัดไป)
    const ids = [...new Set(pick.flatMap(t => [t.emp_id, t.checked_by_emp]).filter(Boolean))];
    const empName = {};
    if (ids.length) {
      const { data: emps } = await sb().from('employees').select('emp_id,name,nickname').in('emp_id', ids);
      (emps || []).forEach(e => { empName[e.emp_id] = e.nickname ? (e.name + ' (' + e.nickname + ')') : e.name; });
    }
    // ซ่อมข้อมูลย้อนหลัง: แถวที่เข้าเกณฑ์แต่ยังไม่ถูกประทับ ให้ประทับ needs_mgr=true (ครั้งเดียว)
    const unstamped = pick.filter(t => t.needs_mgr !== true).map(t => t.id);
    if (unstamped.length) { try { await sb().from('task_assignments').update({ needs_mgr: true }).in('id', unstamped); } catch (e) { console.warn('stamp needs_mgr', e); } }

    // ซ่อมข้อมูลย้อนหลัง: งานที่ "ตรวจผ่านแล้ว" แต่ไม่มีร่องรอยผู้ตรวจ → ย้อนหาหัวหน้าผลัดถัดไปมาเติม
    // (จะได้รู้ตั้งแต่ก่อนกดตีกลับว่าใครจะเป็นผู้แก้)
    const needBackfill = pick.filter(t => !t.checked_by_emp && t.status === 'approved');
    for (const t of needBackfill) {
      const ck = await findNextShiftChecker(t);
      if (!ck) continue;
      t.checked_by_emp = ck.emp_id; t.checked_by_name = ck.name; t.checked_by_shift = ck.shift_id; t.checked_at = t.reviewed_at || new Date().toISOString();
      try {
        await sb().from('task_assignments').update({
          checked_by_emp: ck.emp_id, checked_by_name: ck.name, checked_by_shift: ck.shift_id, checked_at: t.checked_at,
        }).eq('id', t.id);
      } catch (e) { console.warn('backfill checker(list)', e); }
    }

    const rows = pick.map(t => ({
      ...t,
      branch_name: brName[t.branch_id] || t.branch_id || '—',
      emp_name: empName[t.emp_id] || t.emp_id,
      shift_name: shName[t.shift_id] || t.shift_id || '',
      overnight: !!shOvernight[t.shift_id],
      from_prev_day: String(t.work_date) !== day && !!shOvernight[t.shift_id] && String(t.work_date) === prevDay,      // กะดึกของเมื่อวานที่คาบเกี่ยวมาถึงวันนี้
      carried: String(t.work_date) < day && !(shOvernight[t.shift_id] && String(t.work_date) === prevDay),   // ★ ค้างตรวจจากวันก่อน
      // ร่องรอย: ผลัดถัดไป/HR ตรวจผ่านไปแล้วหรือยัง
      //   · งานที่ approved แล้ว = มีคนตรวจผ่านไปแล้วแน่นอน (แม้ยังไม่มีร่องรอย checked_* เพราะตรวจก่อนอัปเดตระบบ)
      already_checked: !!t.checked_at || t.status === 'approved',
      has_checker_id: !!t.checked_by_emp,              // รู้ตัวผู้ตรวจ → ตีกลับแล้วมอบให้ผู้ตรวจแก้ได้
      checked_by_name: t.checked_by_name || (t.checked_by_emp ? (empName[t.checked_by_emp] || t.checked_by_emp) : (t.reviewer || '')),
      checked_shift_name: t.checked_by_shift ? (shName[t.checked_by_shift] || t.checked_by_shift) : '',
      status_th: t.status === 'approved' ? 'ผลัดถัดไปตรวจผ่านแล้ว' : (t.fix_done_at ? 'แก้แล้ว ส่งกลับมาให้ตรวจซ้ำ' : 'ส่งแล้ว รอตรวจ'),
      resubmitted: !!t.fix_done_at && t.status === 'submitted',
      fixed_by_name: t.fix_emp_name || (t.fix_emp ? (empName[t.fix_emp] || t.fix_emp) : ''),
    }));
    // meta ไว้ช่วยวิเคราะห์เวลาไม่มีงานขึ้น
    return {
      ok: true, rows,
      meta: {
        submitted_total: all.length,
        matched: rows.length,
        carried: rows.filter(r => r.carried).length, carry_days: CARRY_DAYS,
        defs_flagged: Object.values(defMgr).filter(Boolean).length,
        shifts_off: Object.keys(shOff).filter(k => shOff[k]),
      },
    };
  }
  // บันทึกไทม์ไลน์งาน (ใครส่ง / ใครตรวจ / ใครแก้) — ใช้วิเคราะห์กระบวนการภายหลัง
  async function taskFlowLog(t, event, actor) {
    try {
      await sb().from('task_flow_log').insert({
        task_id: t.id, branch_id: t.branch_id || null, work_date: t.work_date || null,
        event, actor_emp: actor.emp || null, actor_name: actor.name || null,
        actor_role: actor.role || null, shift_id: actor.shift || null, note: actor.note || null,
      });
    } catch (e) { console.warn('task_flow_log', e); }
  }

  // หา "ผลัดถัดไป" ของงานนั้น + หัวหน้าผลัดที่เป็นผู้ตรวจ (ใช้ย้อนหาเมื่อแถวเก่าไม่มีร่องรอย checked_by_*)
  async function findNextShiftChecker(t) {
    try {
      const { data: shifts } = await sb().from('shifts').select('shift_id,main_shift,start_time,report_shift').order('start_time');
      // ★ วงจรผลัดหลักเดียวกับหน้าตรวจรับผลัด — ยึดธง report_shift (เช้า/บ่าย/ดึก) ไม่ให้กะ ผจก. แทรก
      const _hasRS = (shifts || []).some(s => s.report_shift === true);
      const chain = (shifts || []).filter(s => _hasRS ? (s.report_shift === true) : (s.main_shift && s.main_shift === s.shift_id)).map(s => s.shift_id);
      const idx = chain.indexOf(t.shift_id);
      if (idx < 0) return null;                                   // กะพิเศษ ไม่อยู่ในวงจรตรวจผลัด
      const isLast = idx === chain.length - 1;
      const nextShift = isLast ? chain[0] : chain[idx + 1];       // ดึก → เช้าของวันถัดไป
      const nextDate = isLast ? addDays(t.work_date, 1) : t.work_date;
      const { data: lead } = await sb().from('shift_leads').select('emp_id,emp_name')
        .eq('work_date', nextDate).eq('branch_id', t.branch_id || '').eq('shift_id', nextShift).maybeSingle();
      if (!lead || !lead.emp_id) return null;
      return { emp_id: lead.emp_id, name: lead.emp_name || lead.emp_id, shift_id: nextShift, work_date: nextDate };
    } catch (e) { console.warn('findNextShiftChecker', e); return null; }
  }

  async function hrMgrIntaskReview(id, decision, note, markup, reviewerName) {
    const { data: t } = await sb().from('task_assignments').select('*').eq('id', id).maybeSingle();
    if (!t) return { ok: false, error: 'ไม่พบงานนี้' };

    // งานที่ "ตรวจผ่านแล้ว" แต่ยังไม่มีร่องรอยผู้ตรวจ (ตรวจก่อนอัปเดตระบบ) → ย้อนหาหัวหน้าผลัดถัดไปมาเติมให้
    if (!t.checked_by_emp && t.status === 'approved') {
      const ck = await findNextShiftChecker(t);
      if (ck) {
        t.checked_by_emp = ck.emp_id; t.checked_by_name = ck.name; t.checked_by_shift = ck.shift_id;
        try {
          await sb().from('task_assignments').update({
            checked_by_emp: ck.emp_id, checked_by_name: ck.name, checked_by_shift: ck.shift_id,
            checked_at: t.reviewed_at || new Date().toISOString(),
          }).eq('id', id);
        } catch (e) { console.warn('backfill checker', e); }
      }
    }
    const who = reviewerName ? ('ผจก. · ' + reviewerName) : 'ผจก.';
    const nowIso = new Date().toISOString();

    if (decision === 'approved') {
      const updOk = {
        status: 'approved', reviewer: who, review_note: note || null, reviewed_at: nowIso,
        mgr_checked_at: nowIso, mgr_checked_by: who, mgr_result: 'approved',
      };
      // ★ 4 ธ.ค. 69 — "ผ่าน + วงจุดที่ต้องปรับ" — งานไม่ถูกตีกลับ แต่จุดที่วงไว้ติดไปให้รอบหน้า
      if (Array.isArray(markup) && markup.length) {
        const urls = [];
        for (const m of markup) {
          if (typeof m === 'string' && m.startsWith('data:')) { try { urls.push(await window.HR.uploadPhoto('employee-docs', 'markup/' + id + '_' + Date.now() + '_' + urls.length + '.jpg', m)); } catch (e) { console.warn('markup upload', e); } }
          else if (typeof m === 'string' && m) urls.push(m);
        }
        updOk.review_markup = urls.length ? urls : null;
      }
      const { error } = await sb().from('task_assignments').update(updOk).eq('id', id);
      if (error) throw error;
      const _withNote = !!(note || (Array.isArray(markup) && markup.length));
      await taskFlowLog(t, 'mgr_approve', { name: who, role: 'mgr', note: _withNote ? ('ผ่าน · ฝากจุดที่ต้องปรับ' + (note ? (' — ' + note) : '')) : (t.checked_at ? 'ตรวจซ้ำหลังผลัดถัดไปตรวจผ่าน' : '') });
      await logAct(_withNote ? 'ผจก.อนุมัติงานในกะ (มีคอมเมนต์)' : 'ผจก.อนุมัติงานในกะ', t.emp_id, (t.title || '') + (note ? (' · ' + note) : ''));
      return { ok: true };
    }

    // ---- ตีกลับ ----
    // กติกา: ถ้าผลัดถัดไป "กดตรวจผ่าน" ไปแล้ว = รับรองงานนั้นแล้ว → คนที่ต้องแก้คือ "ผู้ตรวจ" ไม่ใช่ผู้ส่ง
    const fixToChecker = !!t.checked_by_emp;
    const upd = {
      status: 'sent_back', reviewer: who, review_note: note || null, reviewed_at: nowIso,
      sent_back_count: (t.sent_back_count || 0) + 1,
      mgr_checked_at: nowIso, mgr_checked_by: who, mgr_result: 'sent_back',
      fix_emp: fixToChecker ? t.checked_by_emp : t.emp_id,
      fix_emp_name: fixToChecker ? (t.checked_by_name || '') : null,
      fix_shift_id: fixToChecker ? (t.checked_by_shift || null) : (t.shift_id || null),
      fix_assigned_at: nowIso, fix_done_at: null,
    };
    if (Array.isArray(markup) && markup.length) {
      const urls = [];
      for (const m of markup) {
        if (typeof m === 'string' && m.startsWith('data:')) { try { urls.push(await window.HR.uploadPhoto('employee-docs', 'markup/' + id + '_' + Date.now() + '_' + urls.length + '.jpg', m)); } catch (e) { console.warn('markup upload', e); } }
        else if (typeof m === 'string' && m) urls.push(m);
      }
      upd.review_markup = urls.length ? urls : null;
    }
    const { error } = await sb().from('task_assignments').update(upd).eq('id', id);
    if (error) throw error;

    await taskFlowLog(t, 'mgr_reject', {
      name: who, role: 'mgr',
      note: (note || '') + (fixToChecker ? (' · มอบให้ผลัดที่ตรวจผ่านเป็นผู้แก้: ' + (t.checked_by_name || t.checked_by_emp) + ' (กะ ' + (t.checked_by_shift || '-') + ')') : ' · ผลัดถัดไปยังไม่ได้ตรวจ → ผู้ส่งเป็นผู้แก้'),
    });

    // แจ้งเตือนคนที่ต้องแก้
    try {
      await sb().from('emp_notifications').insert({
        emp_id: upd.fix_emp, kind: 'task_fix',
        title: fixToChecker ? 'งานที่คุณตรวจผ่านถูกผู้จัดการตีกลับ' : 'งานถูกผู้จัดการตีกลับให้แก้',
        body: 'งาน: ' + (t.title || '-') + '\nเหตุผล: ' + (note || '-') + (fixToChecker ? '\n(คุณเป็นผู้ตรวจผ่านงานนี้ จึงเป็นผู้รับผิดชอบแก้ไข)' : '') + '\nเปิดหน้า "งานรับส่งผลัด" เพื่อแก้และส่งใหม่',
        ref: 'task_fix', created_by: 'ผู้จัดการ',
      });
    } catch (e) { console.warn('fix notify', e); }

    await logAct('ผจก.ตีงานในกะกลับ', t.emp_id, (t.title || '') + (note ? (' · ' + note) : '') + (fixToChecker ? (' · ให้ ' + (t.checked_by_name || t.checked_by_emp) + ' แก้') : ''));
    return { ok: true, fix_emp: upd.fix_emp, fix_to_checker: fixToChecker };
  }

  // งานที่ ผจก. "สั่งแก้" แล้วยังรอคนแก้ส่งกลับ (ค้างอยู่ที่ผลัดที่ตรวจ/ผู้ส่ง)
  async function hrMgrIntaskFixing(branch) {
    let q = sb().from('task_assignments').select('*')
      .eq('status', 'sent_back').eq('mgr_result', 'sent_back').is('fix_done_at', null)
      .order('reviewed_at', { ascending: false }).limit(200);
    if (branch) q = q.eq('branch_id', branch);
    const [tR, brR, shR] = await Promise.all([
      q,
      sb().from('branches').select('branch_id,name'),
      sb().from('shifts').select('shift_id,name'),
    ]);
    if (tR.error) throw tR.error;
    const brName = {}; (brR.data || []).forEach(b => { brName[b.branch_id] = b.name; });
    const shName = {}; (shR.data || []).forEach(s => { shName[s.shift_id] = s.name || s.shift_id; });

    const rows0 = tR.data || [];
    const ids = [...new Set(rows0.flatMap(t => [t.emp_id, t.fix_emp, t.checked_by_emp]).filter(Boolean))];
    const empName = {};
    if (ids.length) {
      const { data: emps } = await sb().from('employees').select('emp_id,name,nickname').in('emp_id', ids);
      (emps || []).forEach(e => { empName[e.emp_id] = e.nickname ? (e.name + ' (' + e.nickname + ')') : e.name; });
    }
    const today = bkkToday();
    const rows = rows0.map(t => {
      const days = t.fix_assigned_at ? Math.max(0, Math.round((new Date(today + 'T00:00:00').getTime() - new Date(String(t.fix_assigned_at).slice(0, 10) + 'T00:00:00').getTime()) / 86400000)) : 0;
      return {
        ...t,
        branch_name: brName[t.branch_id] || t.branch_id || '—',
        shift_name: shName[t.shift_id] || t.shift_id || '',
        submitter_name: empName[t.emp_id] || t.emp_id,
        fix_name: t.fix_emp_name || empName[t.fix_emp] || t.fix_emp || '-',
        fix_shift_name: shName[t.fix_shift_id] || t.fix_shift_id || '',
        fix_to_checker: !!(t.checked_by_emp && t.fix_emp === t.checked_by_emp && t.fix_emp !== t.emp_id),
        waiting_days: days,
      };
    });
    return { ok: true, rows, count: rows.length };
  }

  // ไทม์ไลน์ของงานหนึ่ง (ใครส่ง → ใครตรวจ → ผจก.ตรวจซ้ำ → ใครแก้)
  async function hrTaskFlow(taskId) {
    if (!taskId) return { ok: false, error: 'ไม่ระบุงาน' };
    const [tR, fR] = await Promise.all([
      sb().from('task_assignments').select('*').eq('id', taskId).maybeSingle(),
      sb().from('task_flow_log').select('*').eq('task_id', taskId).order('at', { ascending: true }),
    ]);
    if (!tR.data) return { ok: false, error: 'ไม่พบงานนี้' };
    const t = tR.data;
    const EV = { submit: 'พนักงานส่งงาน', shift_approve: 'ผลัดถัดไปตรวจผ่าน', shift_reject: 'ผลัดถัดไปตีกลับ', mgr_approve: 'ผจก.ตรวจซ้ำ → ผ่าน', mgr_reject: 'ผจก.ตรวจซ้ำ → ตีกลับ', fix_submit: 'ส่งงานที่แก้แล้ว' };
    return {
      ok: true,
      task: {
        id: t.id, title: t.title, work_date: t.work_date, branch_id: t.branch_id,
        submitted_by: t.emp_id, submit_shift: t.shift_id,
        checked_by: t.checked_by_name || t.checked_by_emp || '', checked_shift: t.checked_by_shift || '', checked_at: t.checked_at,
        mgr_checked_at: t.mgr_checked_at, mgr_result: t.mgr_result,
        fix_emp: t.fix_emp, fix_emp_name: t.fix_emp_name, fix_shift: t.fix_shift_id, fix_done_at: t.fix_done_at,
        status: t.status, sent_back_count: t.sent_back_count || 0,
      },
      timeline: (fR.data || []).map(x => ({ at: x.at, event: x.event, event_th: EV[x.event] || x.event, by: x.actor_name || x.actor_emp, role: x.actor_role, shift: x.shift_id, note: x.note })),
    };
  }

  // ---------- แชทสาขา HR ↔ ผจก. ----------
  async function hrChatBranches() {
    const [brR, msgR, rdR] = await Promise.all([
      sb().from('branches').select('branch_id,name').order('branch_id'),
      sb().from('mgr_chat').select('branch_id,sender_role,sender_name,text,created_at').order('created_at', { ascending: false }).limit(800),
      sb().from('mgr_chat_reads').select('branch_id,last_read_at').eq('side', 'hr'),
    ]);
    const hrRead = {}; (rdR.data || []).forEach(r => { hrRead[r.branch_id] = r.last_read_at; });
    const last = {}, unread = {};
    (msgR.data || []).forEach(m => {
      if (!last[m.branch_id]) last[m.branch_id] = m;
      if (m.sender_role === 'mgr') { const lr = hrRead[m.branch_id]; if (!lr || m.created_at > lr) unread[m.branch_id] = (unread[m.branch_id] || 0) + 1; }
    });
    const rows = (brR.data || []).map(b => ({
      branch_id: b.branch_id, name: b.name,
      last_text: (last[b.branch_id] || {}).text || '', last_at: (last[b.branch_id] || {}).created_at || null,
      last_role: (last[b.branch_id] || {}).sender_role || '', last_name: (last[b.branch_id] || {}).sender_name || '',
      unread: unread[b.branch_id] || 0,
    })).sort((a, b) => (b.last_at || '').localeCompare(a.last_at || ''));
    return { ok: true, rows, total_unread: rows.reduce((s, r) => s + r.unread, 0) };
  }
  async function hrChatList(branch) {
    if (!branch) return { ok: false, error: 'ไม่ระบุสาขา' };
    const [msgR, rdR] = await Promise.all([
      sb().from('mgr_chat').select('*').eq('branch_id', branch).order('created_at', { ascending: true }).limit(400),
      sb().from('mgr_chat_reads').select('side,last_read_at').eq('branch_id', branch),
    ]);
    const reads = {}; (rdR.data || []).forEach(r => { reads[r.side] = r.last_read_at; });
    return { ok: true, rows: msgR.data || [], hr_read: reads.hr || null, mgr_read: reads.mgr || null };
  }
  async function hrChatSend(d) {
    d = d || {};
    const text = String(d.text || '').trim();
    // รูปที่แนบมาเป็น data URL → อัปโหลดขึ้น storage ก่อน
    const photoArr = (Array.isArray(d.photos) && d.photos.length) ? await _uploadMany('chat/' + (d.branch_id || 'bc'), d.photos) : [];
    const photos = photoArr.length ? photoArr : null;
    if (!text && !photos) return { ok: false, error: 'พิมพ์ข้อความก่อน' };
    const role = ['hr', 'mgr', 'nida'].includes(d.role) ? d.role : 'hr';
    const name = d.sender_name || (role === 'mgr' ? 'ผจก.' : role === 'nida' ? 'นิดา · ผู้ช่วยฝ่ายบริหาร / HR' : 'HR');
    const base = { sender_role: role, sender_name: name, emp_id: d.emp_id || null, text: text || null, photos };
    if (d.broadcast) {
      const { data: brs } = await sb().from('branches').select('branch_id');
      const rows = (brs || []).map(b => ({ ...base, branch_id: b.branch_id, is_broadcast: true }));
      if (rows.length) { const { error } = await sb().from('mgr_chat').insert(rows); if (error) throw error; }
      return { ok: true, sent: rows.length };
    }
    if (!d.branch_id) return { ok: false, error: 'ไม่ระบุสาขา' };
    const { error } = await sb().from('mgr_chat').insert({ ...base, branch_id: d.branch_id });
    if (error) throw error;
    return { ok: true };
  }
  async function hrChatRead(branch, side) {
    if (!branch || !['hr', 'mgr'].includes(side)) return { ok: false, error: 'ข้อมูลไม่ครบ' };
    const { error } = await sb().from('mgr_chat_reads').upsert({ branch_id: branch, side, last_read_at: new Date().toISOString() }, { onConflict: 'branch_id,side' });
    if (error) throw error;
    return { ok: true };
  }

  // ---------- แชท ผจก. ↔ ผจก. (1:1 ข้ามสาขา) ----------
  function peerRoom(a, b) { return [String(a), String(b)].sort().join('|'); }
  async function hrPeerBranches(my) {
    if (!my) return { ok: false, error: 'ไม่ระบุสาขา' };
    const [brR, msgR, rdR] = await Promise.all([
      sb().from('branches').select('branch_id,name').order('branch_id'),
      sb().from('mgr_peer_chat').select('room_key,from_branch,to_branch,sender_name,text,created_at').or('from_branch.eq.' + my + ',to_branch.eq.' + my).order('created_at', { ascending: false }).limit(600),
      sb().from('mgr_peer_reads').select('room_key,last_read_at').eq('branch_id', my),
    ]);
    const read = {}; (rdR.data || []).forEach(r => { read[r.room_key] = r.last_read_at; });
    const last = {}, unread = {};
    (msgR.data || []).forEach(m => {
      if (!last[m.room_key]) last[m.room_key] = m;
      if (m.to_branch === my) { const lr = read[m.room_key]; if (!lr || m.created_at > lr) unread[m.room_key] = (unread[m.room_key] || 0) + 1; }
    });
    const rows = (brR.data || []).filter(b => String(b.branch_id) !== String(my)).map(b => {
      const rk = peerRoom(my, b.branch_id); const l = last[rk] || {};
      return { branch_id: b.branch_id, name: b.name, room_key: rk, last_text: l.text || '', last_at: l.created_at || null, last_from: l.from_branch || '', unread: unread[rk] || 0 };
    }).sort((a, b) => (b.last_at || '').localeCompare(a.last_at || ''));
    return { ok: true, rows, total_unread: rows.reduce((s, r) => s + r.unread, 0) };
  }
  async function hrPeerList(roomKey) {
    if (!roomKey) return { ok: false, error: 'ไม่ระบุห้อง' };
    const [msgR, rdR] = await Promise.all([
      sb().from('mgr_peer_chat').select('*').eq('room_key', roomKey).order('created_at', { ascending: true }).limit(400),
      sb().from('mgr_peer_reads').select('branch_id,last_read_at').eq('room_key', roomKey),
    ]);
    const reads = {}; (rdR.data || []).forEach(r => { reads[r.branch_id] = r.last_read_at; });
    return { ok: true, rows: msgR.data || [], reads };
  }
  async function hrPeerSend(d) {
    d = d || {};
    if (!d.from_branch || !d.to_branch) return { ok: false, error: 'ไม่ระบุสาขา' };
    const text = String(d.text || '').trim();
    const photoArr = (Array.isArray(d.photos) && d.photos.length) ? await _uploadMany('peer/' + d.from_branch, d.photos) : [];
    const photos = photoArr.length ? photoArr : null;
    if (!text && !photos) return { ok: false, error: 'พิมพ์ข้อความก่อน' };
    const room_key = peerRoom(d.from_branch, d.to_branch);
    const { error } = await sb().from('mgr_peer_chat').insert({
      room_key, from_branch: String(d.from_branch), to_branch: String(d.to_branch),
      sender_emp: d.emp_id || null, sender_name: d.sender_name || 'ผจก.', text: text || null, photos,
    });
    if (error) throw error;
    return { ok: true, room_key };
  }
  // อัปโหลดโปสเตอร์ (PNG data URL) ขึ้น storage → คืน public URL (ใช้ส่ง LINE / แชท)
  // ===== รูปตัวอย่างการถ่ายภาพของแต่ละงาน (สูงสุด 4 รูป) =====
  const TASK_SAMPLE_MAX = 4;
  async function _sampleActor(p) {
    const a = await _tsActor(p);
    if (a.role === 'invalid') return { ok:false, error:'PIN ไม่ถูกต้อง' };
    if (a.role !== 'hr' && a.role !== 'mgr') return { ok:false, error:'ตั้งรูปตัวอย่างได้เฉพาะ HR และผู้จัดการร้าน' };
    return { ok:true, actor:a };
  }
  // ===================================================================
  // งานที่ปิดเพราะทำไม่ได้ + สถานะส่งผลัด + สิทธิออกงานฉุกเฉิน (15 ก.ย. 69)
  // ===================================================================
  async function hrClosedTasks(p) {
    const a = await _tsActor(p);
    if (a.role === 'invalid') return { ok: false, error: 'PIN ไม่ถูกต้อง' };
    const branch = (a.role === 'mgr') ? a.branch_id : String(p.branch || '');
    const day = String(p.date || '') || bkkToday();
    const from = addDays(day, -6);
    let q = sb().from('task_assignments').select('*')
      .not('closed_at', 'is', null).gte('work_date', from).lte('work_date', day)
      .order('closed_at', { ascending: false }).limit(300);
    if (branch) q = q.eq('branch_id', branch);
    const { data, error } = await q;
    if (error) throw error;
    const rows = data || [];
    return { ok: true, role: a.role, branch, date: day,
      rows, pending: rows.filter(r => !r.closed_ack_at).length };
  }

  async function hrClosedAck(p) {
    const a = await _tsActor(p);
    if (a.role === 'invalid') return { ok: false, error: 'PIN ไม่ถูกต้อง' };
    if (a.role !== 'hr' && a.role !== 'mgr') return { ok: false, error: 'รับทราบได้เฉพาะ HR และผู้จัดการร้าน' };
    const id = Number(p.id || 0); if (!id) return { ok: false, error: 'ไม่พบรายการ' };
    const { error } = await sb().from('task_assignments').update({
      closed_ack_by: a.emp_id || 'HR', closed_ack_name: a.name || 'สำนักงาน (HR)',
      closed_ack_note: (p.note || null), closed_ack_at: new Date().toISOString() }).eq('id', id);
    if (error) throw error;
    return { ok: true };
  }

  // ============================================================
  // ข้อความ "ฝากถึงผลัดถัดไป"                           ★ 14 พ.ย. 69
  //   หัวหน้าผลัดพิมพ์ไว้ตอนกดส่งผลัด (shift_submits.note)
  //   เดิมส่วนกลางเห็นได้เฉพาะของวันนี้ ย้อนหลังไม่ได้เลย — อันนี้ดูย้อนหลังได้
  //   และบอกด้วยว่าผลัดถัดไปเปิดอ่านหรือยัง (shift_note_reads)
  // ============================================================
  const SHIFT_NOTE_NONE = 'ไม่มีเรื่องฝาก';   // ข้อความมาตรฐานเมื่อหัวหน้าผลัดกดยืนยันว่าไม่มีอะไรฝาก

  // บวก/ลบวันแบบวันที่ไทย — ต้องชดเชย +7 ชม. ก่อน toISOString()
  // ไม่งั้นเที่ยงคืนไทยจะกลายเป็น 17:00 ของ "เมื่อวาน" ในเวลา UTC แล้วได้วันผิดไป 1 วัน
  function _dShift(dateStr, days) {
    const t = Date.parse(dateStr + 'T00:00:00+07:00') + days * 86400000 + 7 * 3600000;
    return new Date(t).toISOString().slice(0, 10);
  }
  // ผลัดหลักก่อนหน้า: เรียงผลัดหลักตามเวลาเข้างาน · ตัวแรกของวัน = ตัวสุดท้ายของเมื่อวาน
  function _prevMainShift(shifts, shiftId, workDate) {
    const mains = (shifts || []).filter(s => s.main_shift && String(s.main_shift) === String(s.shift_id))
      .sort((a, b) => String(a.start_time || '').localeCompare(String(b.start_time || '')));
    if (!mains.length) return null;
    const i = mains.findIndex(s => String(s.shift_id) === String(shiftId));
    if (i < 0) return null;
    return i === 0
      ? { shift_id: mains[mains.length - 1].shift_id, name: mains[mains.length - 1].name, work_date: _dShift(workDate, -1) }
      : { shift_id: mains[i - 1].shift_id, name: mains[i - 1].name, work_date: workDate };
  }
  function _noteInfo(raw) {
    const note = String(raw == null ? '' : raw).trim();
    return {
      note,
      has_note: !!note,
      is_none: note === SHIFT_NOTE_NONE,
      // เคสที่เจอจริง: พิมพ์รหัสพนักงานลงช่องฝากข้อความ
      looks_id: /^\d{6,10}$/.test(note),
    };
  }

  async function hrShiftNotes(p) {
    const a = await _tsActor(p);
    if (a.role === 'invalid') return { ok: false, error: 'PIN ไม่ถูกต้อง' };
    const branch = (a.role === 'mgr') ? a.branch_id : String(p.branch || '');
    const ok = s => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
    const end = ok(p.end) ? p.end : bkkToday();
    const start = ok(p.start) ? p.start : _dShift(end, -13);

    const [subs, brs, shs] = await Promise.all([
      fetchPaged(() => {
        let q = sb().from('shift_submits')
          .select('id,work_date,branch_id,shift_id,emp_id,emp_name,total,done,closed,note,submitted_at')
          .gte('work_date', start).lte('work_date', end);
        if (branch) q = q.eq('branch_id', branch);
        return q.order('work_date', { ascending: false }).order('submitted_at', { ascending: false });
      }),
      fetchPaged(() => sb().from('branches').select('branch_id,name').order('branch_id')),
      fetchPaged(() => sb().from('shifts').select('shift_id,name,start_time,main_shift,checkout_lock').order('start_time')),
    ]);

    // ใบตอบรับของข้อความเหล่านี้ (ตารางอาจยังไม่ได้สร้าง → ถือว่าไม่มีใครอ่าน ไม่ให้หน้าจอล่ม)
    let reads = [];
    const ids = subs.filter(s => String(s.note || '').trim()).map(s => s.id);
    if (ids.length) {
      try {
        for (let i = 0; i < ids.length; i += 300) {
          const part = ids.slice(i, i + 300);
          const { data } = await sb().from('shift_note_reads')
            .select('submit_id,emp_id,emp_name,read_at').in('submit_id', part);
          reads = reads.concat(data || []);
        }
      } catch (e) { reads = []; }
    }
    const readBy = {}; reads.forEach(r => { (readBy[r.submit_id] = readBy[r.submit_id] || []).push(r); });

    const brName = {}; brs.forEach(b => { brName[b.branch_id] = b.name; });
    const shName = {}; shs.forEach(s => { shName[s.shift_id] = s.name; });

    const q = String(p.q || '').trim().toLowerCase();
    let rows = subs.map(s => {
      const ni = _noteInfo(s.note);
      const rd = (readBy[s.id] || []).slice().sort((x, y) => String(x.read_at).localeCompare(String(y.read_at)));
      return Object.assign({}, s, ni, {
        branch_name: brName[s.branch_id] || s.branch_id || '—',
        shift_name: shName[s.shift_id] || s.shift_id || '—',
        reads: rd, read_count: rd.length,
        first_read_at: rd.length ? rd[0].read_at : null,
      });
    });
    if (p.shift) rows = rows.filter(r => String(r.shift_id || '') === String(p.shift));
    if (q) rows = rows.filter(r => [r.note, r.emp_name, r.emp_id, r.branch_name].some(v => String(v || '').toLowerCase().indexOf(q) > -1));

    const withNote = rows.filter(r => r.has_note && !r.is_none);
    const stats = {
      shifts: rows.length,
      with_note: withNote.length,
      none: rows.filter(r => r.is_none).length,
      blank: rows.filter(r => !r.has_note).length,
      unread: withNote.filter(r => !r.read_count).length,
      looks_id: rows.filter(r => r.looks_id).length,
    };
    // ผลัดหลักที่อยู่ใน "วงจรรับส่งผลัด" จริง — เรียงตามเวลาเข้างาน (เช้า → บ่าย → ดึก)
    //   ตัดกะที่ตั้งไว้ว่าไม่ต้องรอส่งผลัดออก (Delivery, กะ ผจก.) ไม่งั้นสายโซ่จะเพี้ยน
    const cycle = shs.filter(s => s.main_shift && String(s.main_shift) === String(s.shift_id) && s.checkout_lock !== false)
      .sort((a, b) => String(a.start_time || '').localeCompare(String(b.start_time || '')))
      .map(s => ({ shift_id: s.shift_id, name: s.name, start_time: s.start_time }));

    return { ok: true, start, end, branch, role: a.role, rows, stats,
             branches: brs, shifts: shs, cycle, none_text: SHIFT_NOTE_NONE };
  }

  async function hrShiftSubmits(p) {
    const a = await _tsActor(p);
    if (a.role === 'invalid') return { ok: false, error: 'PIN ไม่ถูกต้อง' };
    const branch = (a.role === 'mgr') ? a.branch_id : String(p.branch || '');
    const day = String(p.date || '') || bkkToday();
    let q = sb().from('shift_submits').select('*').eq('work_date', day).order('submitted_at');
    if (branch) q = q.eq('branch_id', branch);
    const { data, error } = await q;
    if (error) throw error;
    return { ok: true, date: day, branch, rows: data || [] };
  }

  // ★ 4 ธ.ค. 69 — "ทำแทน": เจ้าของร้าน/สำนักงาน ส่งงานในกะแทนคนที่ไม่อยู่
  //   ปัญหาเดิม: งานที่ติ๊ก "ผจก. รับผิดชอบ" ระบบมอบให้ ผจก. เฉพาะวันที่ ผจก. อยู่ในตารางเวร
  //              วันที่ ผจก. หยุด งานจะไม่ถูกสร้างเลย → นับเป็นงานค้าง → หัวหน้าผลัดส่งผลัดไม่ได้
  //              และหน้า HR มอบหมาย/ตรวจได้ แต่ "ส่งงาน" แทนไม่ได้
  //   ของใหม่: ส่งแทนได้จากหน้า HR โดยยังบันทึกว่าใครลงมือจริง (proxy_*) ไม่สวมสิทธิ์กัน
  //   ต้องรัน supabase/task_proxy.sql ก่อน
  async function hrTaskProxySubmit(p) {
    p = p || {};
    const branch = String(p.branch_id || '').trim();
    const shift = String(p.shift_id || '').trim();
    const defId = Number(p.task_def_id || 0) || null;
    const wd = String(p.work_date || '') || bkkToday();
    if (!branch || !shift) return { ok: false, error: 'ไม่ระบุสาขาหรือกะ' };
    if (!defId) return { ok: false, error: 'ไม่ระบุงาน' };
    if (wd > bkkToday()) return { ok: false, error: 'ส่งงานล่วงหน้าไม่ได้' };
    const role = (p.role === 'owner') ? 'owner' : 'hr';
    const actorName = String(p.actor_name || '').trim() || (role === 'owner' ? 'เจ้าของร้าน' : 'สำนักงาน (HR)');
    const actorEmp = String(p.actor_emp || '').trim() || null;
    const note = String(p.note || '').trim();

    const { data: def } = await sb().from('task_defs').select('id,title,min_photos,require_photo').eq('id', defId).maybeSingle();
    if (!def) return { ok: false, error: 'ไม่พบงานนี้' };
    const needPhotos = Number(def.min_photos || 0) || (def.require_photo ? 1 : 0);

    // ส่งผลัดไปแล้วห้ามแก้ย้อน — ไม่งั้นตัวเลขในรายงานที่ส่งเข้าไลน์จะไม่ตรงกับของจริง
    const { data: sub } = await sb().from('shift_submits').select('id,submitted_at')
      .eq('branch_id', branch).eq('work_date', wd).eq('shift_id', shift).maybeSingle();
    if (sub) return { ok: false, error: 'กะนี้กดส่งผลัดไปแล้ว (' + String(sub.submitted_at || '').slice(0, 16).replace('T', ' ') + ') — แก้ย้อนหลังไม่ได้' };

    const { data: existing } = await sb().from('task_assignments').select('*')
      .eq('branch_id', branch).eq('work_date', wd).eq('shift_id', shift).eq('task_def_id', defId)
      .order('id', { ascending: false }).limit(1);
    const cur = (existing && existing[0]) || null;
    if (cur && (cur.status === 'submitted' || cur.status === 'approved'))
      return { ok: false, error: 'งานนี้ส่งไปแล้ว' + (cur.emp_name ? (' โดย ' + cur.emp_name) : '') };

    const photos = await _uploadMany('proxy/' + branch + '/' + wd + '_' + defId, p.photos);
    if (needPhotos && photos.length < needPhotos)
      return { ok: false, error: 'งานนี้ต้องแนบรูปอย่างน้อย ' + needPhotos + ' รูป (แนบมา ' + photos.length + ')' };
    if (!photos.length && !note) return { ok: false, error: 'แนบรูปหรือพิมพ์หมายเหตุอย่างน้อยอย่างใดอย่างหนึ่ง' };

    const nowIso = new Date().toISOString();
    const patch = {
      status: 'submitted', submitted_at: nowIso,
      photos: photos.length ? photos : null,
      photo_url: photos.length ? photos[0] : null,
      emp_note: note || null,
      proxy_by: actorEmp, proxy_by_name: actorName, proxy_role: role, proxy_at: nowIso,
      // ส่งแทนแล้วถือว่าเริ่มรอบตรวจใหม่ — ล้างร่องรอยการตีกลับรอบก่อนของใบเดิม
      reviewer: null, review_note: null, reviewed_at: null, review_markup: null,
      fix_emp: null, fix_emp_name: null, fix_shift_id: null, fix_assigned_at: null, fix_done_at: null,
      closed_reason: null, closed_by: null, closed_by_name: null, closed_at: null,
    };

    let rowId = cur ? cur.id : null;
    if (cur) {
      const { error } = await sb().from('task_assignments').update(patch).eq('id', cur.id);
      if (error) throw error;
    } else {
      // ยังไม่มีใบงาน (ผจก. ไม่อยู่ในตารางเวรวันนั้น) → สร้างใบใหม่
      // ผู้รับผิดชอบ = ผจก. ของสาขานั้น ถ้าหาไม่ได้จึงใช้ผู้ลงมือแทน
      let ownerEmp = null, ownerName = null;
      try {
        const { data: mg } = await sb().from('employees').select('emp_id,name,nickname')
          .eq('branch_id', branch).eq('active', true).eq('is_manager', true).order('emp_id').limit(1);
        if (mg && mg[0]) { ownerEmp = mg[0].emp_id; ownerName = mg[0].nickname || mg[0].name; }
      } catch (e) { /* ยังไม่มีคอลัมน์ is_manager ก็ปล่อยให้ตกไปใช้ผู้ลงมือ */ }
      if (!ownerEmp) { ownerEmp = actorEmp; ownerName = actorName; }
      if (!ownerEmp) return { ok: false, error: 'สาขานี้ยังไม่มี ผจก. ที่ใช้งานอยู่ — ระบุรหัสผู้ลงมือ (actor_emp) ก่อน' };
      const ins = Object.assign({
        work_date: wd, branch_id: branch, shift_id: shift, task_def_id: def.id, title: def.title,
        require_photo: needPhotos > 0, emp_id: ownerEmp, emp_name: ownerName,
      }, patch);
      const { data: made, error } = await sb().from('task_assignments').insert(ins).select('id').maybeSingle();
      if (error) throw error;
      rowId = made ? made.id : null;
    }

    const roleTh = role === 'owner' ? 'เจ้าของร้าน' : 'สำนักงาน (HR)';
    if (rowId) await taskFlowLog({ id: rowId, branch_id: branch, work_date: wd }, 'proxy_submit',
      { emp: actorEmp, name: actorName, role, shift,
        note: 'ส่งแทนโดย' + roleTh + (note ? (' · ' + note) : '') });
    await logAct('ทำงานแทน (' + roleTh + ')', actorEmp, def.title + ' · สาขา ' + branch + ' · กะ ' + shift + ' · ' + wd + (note ? (' · ' + note) : ''));
    return { ok: true, id: rowId, photos: photos.length, title: def.title };
  }

  // ★ 4 ธ.ค. 69 — "ไล่ตามวัน" ของงานรับส่งผลัด
  //   ของเดิมดูได้ทีละวัน และบอกแค่ยอดรวม → ย้อนดูไม่ได้ว่าวันไหนกะไหนใครทำอะไรไปแล้ว อะไรยังไม่ได้ส่ง
  //   ตัวนี้ไล่ย้อนหลังเป็นช่วงวัน แยกเป็นวัน → กะ พร้อมรายชื่องานที่ยังไม่ได้ส่ง และหัวข้อที่มักพลาด
  async function hrShiftDayLog(p) {
    const branch = String((p && p.branch) || '') || null;
    const end = String((p && p.end) || '') || bkkToday();
    const days = Math.max(1, Math.min(60, Number((p && p.days) || 14)));
    const start = addDays(end, -(days - 1));
    let qA = sb().from('task_assignments')
      .select('id,work_date,shift_id,branch_id,task_def_id,title,emp_id,emp_name,status,submitted_at,reviewed_at,reviewer,review_note,review_markup,sent_back_count,closed_reason,proxy_by_name,proxy_role')
      .gte('work_date', start).lte('work_date', end).order('work_date', { ascending: false }).limit(5000);
    let qS = sb().from('shift_submits').select('*').gte('work_date', start).lte('work_date', end);
    let qL = sb().from('shift_leads').select('work_date,branch_id,shift_id,emp_id,emp_name').gte('work_date', start).lte('work_date', end);
    if (branch) { qA = qA.eq('branch_id', branch); qS = qS.eq('branch_id', branch); qL = qL.eq('branch_id', branch); }
    const [aR, sR, lR, shR, brR] = await Promise.all([
      qA, qS, qL,
      sb().from('shifts').select('shift_id,name,start_time,main_shift').order('start_time'),
      sb().from('branches').select('branch_id,name'),
    ]);
    if (aR.error) throw aR.error;
    const asg = aR.data || [], subs = sR.data || [], leads = lR.data || [];
    const shName = {}, shOrd = {};
    (shR.data || []).forEach((s, i) => { shName[s.shift_id] = s.name || s.shift_id; shOrd[s.shift_id] = i; });
    const brName = {}; (brR.data || []).forEach(b => { brName[b.branch_id] = b.name; });
    const key = (d, br, sh) => d + '|' + (br || '') + '|' + (sh || '');
    const subBy = {}; subs.forEach(x => { subBy[key(x.work_date, x.branch_id, x.shift_id)] = x; });
    const leadBy = {}; leads.forEach(x => { leadBy[key(x.work_date, x.branch_id, x.shift_id)] = x; });

    // จัดงานเข้าช่อง วัน|สาขา|กะ
    const cell = {};
    asg.forEach(a => {
      const k = key(a.work_date, a.branch_id, a.shift_id);
      (cell[k] = cell[k] || []).push(a);
    });

    const st = a => String(a.status || 'todo');
    const rows = Object.keys(cell).map(k => {
      const [d, br, sh] = k.split('|');
      const items = cell[k].slice().sort((x, y) => String(x.title || '').localeCompare(String(y.title || ''), 'th'));
      const sub = subBy[k] || null, lead = leadBy[k] || null;
      const nOk = items.filter(a => st(a) === 'approved').length;
      const nWait = items.filter(a => st(a) === 'submitted').length;
      const nBack = items.filter(a => st(a) === 'sent_back').length;
      const nTodo = items.filter(a => st(a) === 'todo').length;
      const nClosed = items.filter(a => st(a) === 'closed').length;
      // ใครทำอะไรไปแล้วบ้าง — รายคนในกะนั้น
      const byEmp = {};
      items.forEach(a => {
        const id = a.emp_id || '-';
        const e = byEmp[id] = byEmp[id] || { emp_id: a.emp_id || '', emp_name: a.emp_name || a.emp_id || 'ไม่ระบุ', total: 0, ok: 0, wait: 0, back: 0, todo: 0, first: null, last: null };
        e.total++;
        if (st(a) === 'approved') e.ok++; else if (st(a) === 'submitted') e.wait++;
        else if (st(a) === 'sent_back') e.back++; else if (st(a) === 'todo') e.todo++;
        if (a.submitted_at) { if (!e.first || a.submitted_at < e.first) e.first = a.submitted_at; if (!e.last || a.submitted_at > e.last) e.last = a.submitted_at; }
      });
      return {
        work_date: d, branch_id: br, branch_name: brName[br] || br || '—',
        shift_id: sh, shift_name: shName[sh] || sh || '-', shift_ord: (shOrd[sh] == null ? 999 : shOrd[sh]),
        n_total: items.length, n_ok: nOk, n_wait: nWait, n_back: nBack, n_todo: nTodo, n_closed: nClosed,
        leader: lead ? { emp_id: lead.emp_id, name: lead.emp_name || lead.emp_id } : null,
        submitted_at: sub ? sub.submitted_at : null,
        submit_by: sub ? (sub.emp_name || '') : '',
        submit_note: sub ? String(sub.note || '').trim() : '',
        people: Object.values(byEmp).sort((x, y) => String(x.emp_name).localeCompare(String(y.emp_name), 'th')),
        undone: items.filter(a => st(a) === 'todo').map(a => a.title || ''),
        closed: items.filter(a => st(a) === 'closed').map(a => ({ title: a.title || '', reason: a.closed_reason || '' })),
        backs: items.filter(a => st(a) === 'sent_back').map(a => ({ title: a.title || '', note: a.review_note || '', by: a.reviewer || '' })),
        notes: items.filter(a => String(a.review_note || '').trim() || (Array.isArray(a.review_markup) && a.review_markup.length))
          .map(a => ({ title: a.title || '', status: st(a), note: a.review_note || '', by: a.reviewer || '', markup: Array.isArray(a.review_markup) ? a.review_markup : [] })),
        // ★ งานที่เจ้าของร้าน/สำนักงานลงมือส่งแทน — ต้องเห็นในบันทึกไล่ตามวันด้วย
        proxies: items.filter(a => a.proxy_by_name)
          .map(a => ({ title: a.title || '', by: a.proxy_by_name || '', role: a.proxy_role || '', emp_name: a.emp_name || '' })),
      };
    }).sort((x, y) => (x.work_date < y.work_date ? 1 : x.work_date > y.work_date ? -1 : 0)
      || String(x.branch_name).localeCompare(String(y.branch_name), 'th')
      || (x.shift_ord - y.shift_ord));

    // หัวข้อที่มักพลาด — ไม่ได้ส่งเลย / ถูกตีกลับ (ทั้งช่วงที่เลือก)
    const tally = {};
    asg.forEach(a => {
      const t = String(a.title || '').trim(); if (!t) return;
      const o = tally[t] = tally[t] || { title: t, n: 0, todo: 0, back: 0 };
      o.n++;
      if (st(a) === 'todo') o.todo++;
      if (st(a) === 'sent_back' || (Number(a.sent_back_count) || 0) > 0) o.back++;
    });
    const list = Object.values(tally);
    const topUndone = list.filter(x => x.todo > 0).sort((x, y) => y.todo - x.todo || y.n - x.n).slice(0, 6);
    const topBack = list.filter(x => x.back > 0).sort((x, y) => y.back - x.back || y.n - x.n).slice(0, 6);
    // วันที่ไม่มีกะไหนกดส่งผลัดเลย
    const daysList = [];
    for (let i = 0; i < days; i++) daysList.push(addDays(end, -i));
    const noSubmit = daysList.filter(d => !rows.some(r => r.work_date === d && r.submitted_at));
    return { ok: true, start, end, days, branch, rows, top_undone: topUndone, top_back: topBack, no_submit: noSubmit };
  }

  async function hrCheckoutOverride(p) {
    const a = await _tsActor(p);
    if (a.role === 'invalid') return { ok: false, error: 'PIN ไม่ถูกต้อง' };
    if (a.role !== 'hr' && a.role !== 'mgr') return { ok: false, error: 'อนุมัติได้เฉพาะ HR และผู้จัดการร้าน' };
    const empId = String(p.emp_id || '').trim();
    if (!empId) return { ok: false, error: 'กรอกรหัสพนักงานที่ต้องการให้ออกงานก่อน' };
    const reason = String(p.reason || '').trim();
    if (reason.length < 10) return { ok: false, error: 'ต้องระบุเหตุผลอย่างน้อย 10 ตัวอักษร' };
    const { data: emp } = await sb().from('employees')
      .select('emp_id,name,nickname,branch_id,active').eq('emp_id', empId).maybeSingle();
    if (!emp) return { ok: false, error: 'ไม่พบรหัสพนักงานนี้' };
    if (a.role === 'mgr' && String(emp.branch_id || '') !== String(a.branch_id || ''))
      return { ok: false, error: 'พนักงานคนนี้ไม่ได้อยู่สาขาของคุณ' };
    const day = String(p.date || '') || bkkToday();
    // ★ 30 พ.ย. 69 — ของเดิมช่องกะว่างทุกแถว เพราะหน้าเว็บไม่เคยส่ง shift_id มา
    //   หาให้เองจากที่ลงเวลาไว้วันนั้น ถ้าไม่มีก็ดูจากตารางเวร → ตรวจย้อนหลังได้ว่าออกก่อนเลิกกะกี่นาที
    let shiftId = p.shift_id || null;
    if (!shiftId) {
      try {
        const { data: at } = await sb().from('attendance').select('shift_id')
          .eq('emp_id', emp.emp_id).eq('work_date', day).maybeSingle();
        if (at && at.shift_id) shiftId = at.shift_id;
        else {
          const { data: sc } = await sb().from('schedules').select('shift_id')
            .eq('emp_id', emp.emp_id).eq('work_date', day).maybeSingle();
          if (sc && sc.shift_id) shiftId = sc.shift_id;
        }
      } catch (e) { /* หาไม่เจอก็ปล่อยว่าง ไม่ขวางการอนุมัติ */ }
    }
    const row = { work_date: day, branch_id: emp.branch_id || null, shift_id: shiftId,
      emp_id: emp.emp_id, emp_name: emp.nickname || emp.name, reason,
      granted_by: a.emp_id || 'HR', granted_name: a.name || 'สำนักงาน (HR)' };
    const { error } = await sb().from('checkout_overrides').upsert(row, { onConflict: 'work_date,emp_id' });
    if (error) throw error;
    await logAct('ให้สิทธิออกงานฉุกเฉิน', emp.emp_id, (emp.nickname || emp.name) + ' · ' + reason);
    return { ok: true, emp_name: emp.nickname || emp.name };
  }

  // ★ 30 พ.ย. 69 — สรุปการให้สิทธิออกงานก่อนเวลาแบบย้อนหลังเป็นช่วงวัน
  //   ของเดิมดูได้ทีละวันเท่านั้น จะตรวจ 3 เดือนต้องกดไล่ทีละวัน
  //   ตัวนี้รวมให้ทั้งช่วง + เทียบกับเวลาเลิกกะจริง บอกว่าออกก่อนไปกี่นาที
  function _coMin(t) {
    const m = String(t || '').match(/^(\d{1,2}):(\d{2})/);
    return m ? (Number(m[1]) * 60 + Number(m[2])) : null;
  }
  // เวลาออกจริง (HH:MM ไทย) เทียบกับเวลาเลิกกะ — กะข้ามคืนคิดถูก
  function _coEarlyMin(checkoutTs, endTime, startTime) {
    const end = _coMin(endTime), st = _coMin(startTime);
    if (end == null || !checkoutTs) return null;
    let out;
    try {
      const d = new Date(checkoutTs);
      if (isNaN(d)) return null;
      const bkk = new Date(d.getTime() + 7 * 3600000);
      out = bkk.getUTCHours() * 60 + bkk.getUTCMinutes();
    } catch (e) { return null; }
    let e2 = end, o2 = out;
    if (st != null && end <= st) {                 // กะข้ามคืน เช่น 21:30–07:30
      e2 = end + 1440;
      if (out <= st) o2 = out + 1440;              // ออกหลังเที่ยงคืน
    }
    const diff = e2 - o2;
    return (diff > -720 && diff < 1440) ? Math.round(diff) : null;
  }

  async function hrCheckoutOverrideReport(p, auth) {
    p = p || {};
    const a = await _tsActor(auth || p);
    if (a.role === 'invalid') return { ok: false, error: 'PIN ไม่ถูกต้อง' };
    const today = bkkToday();
    const end = String(p.end || '') || today;
    const start = String(p.start || '') || addDays(end, -29);
    if (start > end) return { ok: false, error: 'ช่วงวันที่ไม่ถูกต้อง' };
    const branch = (a.role === 'mgr') ? a.branch_id : String(p.branch || '');
    let ovs;
    try {
      let q = sb().from('checkout_overrides').select('*')
        .gte('work_date', start).lte('work_date', end).order('work_date', { ascending: false });
      if (branch) q = q.eq('branch_id', branch);
      const { data, error } = await q;
      if (error) throw error;
      ovs = data || [];
    } catch (e) { return { ok: false, error: (e && e.message) || 'อ่านข้อมูลไม่สำเร็จ' }; }

    const ids = [...new Set(ovs.map(x => String(x.emp_id)).filter(Boolean))];
    const days = [...new Set(ovs.map(x => x.work_date))];
    let sch = [], att = [], shifts = [], brs = [];
    if (ovs.length) {
      try {
        const [s1, s2, s3, s4] = await Promise.all([
          sb().from('schedules').select('emp_id,work_date,shift_id').in('emp_id', ids).in('work_date', days),
          sb().from('attendance').select('emp_id,work_date,shift_id,check_in,check_out').in('emp_id', ids).in('work_date', days),
          sb().from('shifts').select('shift_id,name,start_time,end_time'),
          sb().from('branches').select('branch_id,name'),
        ]);
        sch = s1.data || []; att = s2.data || []; shifts = s3.data || []; brs = s4.data || [];
      } catch (e) { /* ขาดบางส่วนก็ยังแสดงรายการหลักได้ */ }
    }
    const shBy = {}; shifts.forEach(s => { shBy[s.shift_id] = s; });
    const bn = {}; brs.forEach(b => { bn[b.branch_id] = b.name; });
    const schBy = {}; sch.forEach(x => { schBy[x.emp_id + '|' + x.work_date] = x.shift_id; });
    const attBy = {}; att.forEach(x => { attBy[x.emp_id + '|' + x.work_date] = x; });

    const rows = ovs.map(x => {
      const k = String(x.emp_id) + '|' + x.work_date;
      const at = attBy[k] || null;
      const shId = x.shift_id || (at && at.shift_id) || schBy[k] || null;
      const sh = shId ? shBy[shId] : null;
      const outAt = x.used_at || (at && at.check_out) || null;
      const early = sh ? _coEarlyMin(outAt, sh.end_time, sh.start_time) : null;
      return {
        id: x.id, work_date: x.work_date,
        branch_id: x.branch_id || '', branch_name: bn[x.branch_id] || x.branch_id || '—',
        emp_id: x.emp_id, emp_name: x.emp_name || x.emp_id,
        reason: x.reason || '', granted_by: x.granted_by || '', granted_name: x.granted_name || x.granted_by || '—',
        granted_at: x.granted_at || null,
        shift_id: shId || '', shift_name: sh ? (sh.name || shId) : '',
        shift_end: sh ? (sh.end_time || '') : '',
        used_at: x.used_at || null,
        check_out: (at && at.check_out) || null,
        no_checkout: !x.used_at && !(at && at.check_out),      // ★ ปลดสิทธิ์แล้วแต่ไม่มีการสแกนออกเลย
        early_min: early,
      };
    });
    const cnt = (o, k) => { o[k] = (o[k] || 0) + 1; };
    const eC = {}, gC = {}, bC = {}, mC = {};
    rows.forEach(r => { cnt(eC, r.emp_name); cnt(gC, r.granted_name); cnt(bC, r.branch_name); cnt(mC, String(r.work_date).slice(0, 7)); });
    const top = o => Object.keys(o).map(k => ({ name: k, n: o[k] })).sort((x, y) => y.n - x.n);
    return {
      ok: true, start, end, branch, rows,
      summary: {
        total: rows.length,
        no_checkout: rows.filter(r => r.no_checkout).length,
        by_emp: top(eC), by_granter: top(gC), by_branch: top(bC), by_month: top(mC),
        avg_early: (() => {
          const v = rows.map(r => r.early_min).filter(n => typeof n === 'number');
          return v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length) : null;
        })(),
      },
      is_hq: a.role !== 'mgr',
    };
  }

  async function hrCheckoutOverrideList(p) {
    const a = await _tsActor(p);
    if (a.role === 'invalid') return { ok: false, error: 'PIN ไม่ถูกต้อง' };
    const branch = (a.role === 'mgr') ? a.branch_id : String(p.branch || '');
    const day = String(p.date || '') || bkkToday();
    let q = sb().from('checkout_overrides').select('*').eq('work_date', day).order('granted_at', { ascending: false });
    if (branch) q = q.eq('branch_id', branch);
    const { data, error } = await q;
    if (error) throw error;
    return { ok: true, date: day, rows: data || [] };
  }

  async function hrTaskDefSampleAdd(p) {
    const g = await _sampleActor(p); if (!g.ok) return g;
    const id = Number(p.task_def_id || 0);
    if (!id) return { ok:false, error:'ไม่พบงานที่จะผูกรูปตัวอย่าง' };
    const url0 = String(p.data_url || '');
    if (!url0) return { ok:false, error:'ไม่มีรูป' };
    const cur = await sb().from('task_defs').select('id,title,sample_photos').eq('id', id).maybeSingle();
    if (!cur.data) return { ok:false, error:'ไม่พบงานนี้ในแคตตาล็อก' };
    const list = Array.isArray(cur.data.sample_photos) ? cur.data.sample_photos.slice() : [];
    if (list.length >= TASK_SAMPLE_MAX) return { ok:false, error:'งานนี้มีรูปตัวอย่างครบ ' + TASK_SAMPLE_MAX + ' รูปแล้ว — ลบรูปเก่าออกก่อน' };
    let url = url0;
    if (url0.startsWith('data:')) {
      url = await window.HR.uploadPhoto('employee-docs', 'task-sample/def' + id + '_' + Date.now() + '.jpg', url0);
    }
    if (list.indexOf(url) >= 0) return { ok:false, error:'รูปนี้เป็นตัวอย่างอยู่แล้ว' };
    list.push(url);
    const { error } = await sb().from('task_defs').update({ sample_photos: list }).eq('id', id);
    if (error) throw error;
    return { ok:true, url, sample_photos: list, title: cur.data.title || '' };
  }
  async function hrTaskDefSampleDel(p) {
    const g = await _sampleActor(p); if (!g.ok) return g;
    const id = Number(p.task_def_id || 0);
    if (!id) return { ok:false, error:'ไม่พบงาน' };
    const cur = await sb().from('task_defs').select('id,sample_photos').eq('id', id).maybeSingle();
    if (!cur.data) return { ok:false, error:'ไม่พบงานนี้' };
    const list = (Array.isArray(cur.data.sample_photos) ? cur.data.sample_photos : []).filter(u => u !== String(p.url || ''));
    const { error } = await sb().from('task_defs').update({ sample_photos: list.length ? list : null }).eq('id', id);
    if (error) throw error;
    return { ok:true, sample_photos: list };
  }
  async function hrPosterUpload(dataUrl) {
    if (!dataUrl || typeof dataUrl !== 'string' || !dataUrl.startsWith('data:')) return { ok: false, error: 'ไม่มีรูป' };
    const url = await window.HR.uploadPhoto('employee-docs', 'posters/poster_' + Date.now() + '.png', dataUrl);
    return { ok: true, url };
  }
  async function hrPeerRead(roomKey, branch) {
    if (!roomKey || !branch) return { ok: false, error: 'ข้อมูลไม่ครบ' };
    const { error } = await sb().from('mgr_peer_reads').upsert({ room_key: roomKey, branch_id: branch, last_read_at: new Date().toISOString() }, { onConflict: 'room_key,branch_id' });
    if (error) throw error;
    return { ok: true };
  }

  // ลบงานในกะออกจากระบบ (ใช้กับงานที่ลงผิดวัน/ซ้ำ)
  async function hrTaskDelete(id) {
    if (!id) return { ok: false, error: 'ไม่ระบุงาน' };
    const { data: t } = await sb().from('task_assignments').select('emp_id,title,work_date,shift_id').eq('id', id).maybeSingle();
    const { error } = await sb().from('task_assignments').delete().eq('id', id);
    if (error) throw error;
    await logAct('ลบงานในกะ', t ? t.emp_id : null, t ? (t.title + ' · ' + (t.work_date || '') + ' · กะ ' + (t.shift_id || '')) : ('#' + id));
    return { ok: true };
  }

  // ---------- งานค้างข้ามวัน (work_date < วันนี้ ยังไม่ approved) — ไว้แสดงการ์ดใน Dashboard ----------
  async function hrOpenTasks() {
    const today = bkkToday();
    const [tR, brR, shR] = await Promise.all([
      sb().from('task_assignments').select('*').lt('work_date', today).neq('status', 'approved').order('work_date').order('shift_id'),
      sb().from('branches').select('branch_id,name'),
      sb().from('shifts').select('shift_id,name'),
    ]);
    if (tR.error) throw tR.error;
    const brName = {}; (brR.data || []).forEach(b => { brName[b.branch_id] = b.name; });
    const shName = {}; (shR.data || []).forEach(s => { shName[s.shift_id] = s.name; });
    const groups = {};
    (tR.data || []).forEach(t => {
      const k = (t.work_date || '') + '|' + (t.branch_id || '') + '|' + (t.shift_id || '');
      if (!groups[k]) groups[k] = { work_date: t.work_date, branch_id: t.branch_id, branch_name: brName[t.branch_id] || t.branch_id || '—', shift_id: t.shift_id, shift_name: shName[t.shift_id] || t.shift_id || '—', todo: 0, submitted: 0, sent_back: 0, tasks: [] };
      const g = groups[k];
      if (t.status === 'submitted') g.submitted++; else if (t.status === 'sent_back') g.sent_back++; else g.todo++;
      g.tasks.push({ id: t.id, title: t.title, emp_name: t.emp_name, status: t.status, emp_note: t.emp_note || null });
    });
    const list = Object.values(groups).sort((a, b) => (a.work_date < b.work_date ? -1 : a.work_date > b.work_date ? 1 : 0));
    return { ok: true, today, groups: list, total: (tR.data || []).length };
  }
  // ปิด (อนุมัติ) งานค้างทั้งกลุ่มในครั้งเดียว — ใช้แก้ deadlock งานข้ามวัน
  async function hrTaskCloseGroup(d) {
    if (!d || !d.work_date) return { ok: false, error: 'ไม่ระบุกลุ่มงาน' };
    let q = sb().from('task_assignments').update({ status: 'approved', reviewer: 'ผู้จัดการ', review_note: (d.note || 'ปิดโดยผู้จัดการ (งานค้างข้ามวัน)'), reviewed_at: new Date().toISOString() })
      .eq('work_date', d.work_date).neq('status', 'approved');
    if (d.branch_id != null) q = q.eq('branch_id', d.branch_id);
    if (d.shift_id != null) q = q.eq('shift_id', d.shift_id);
    const { data, error } = await q.select('id');
    if (error) throw error;
    await logAct('ปิดงานค้างข้ามวัน', null, (d.work_date || '') + ' · สาขา ' + (d.branch_id || '-') + ' · กะ ' + (d.shift_id || '-') + ' · ' + ((data || []).length) + ' งาน');
    return { ok: true, closed: (data || []).length };
  }

  // ---------- สรุปผลการทำงาน + วินัย รายบุคคล (สำหรับพิมพ์เอกสาร) ----------
  // ============================================================
  // ★ บทวิเคราะห์รายบุคคล — ใช้โดย hrEmpSummary
  //   axes    : 6 ด้าน (null = ยังไม่มีข้อมูล ไม่ใช่ 0)
  //   compare : อันดับในสาขา + ค่าเฉลี่ยสาขา
  //   trend   : 6 รอบย้อนหลัง (ครั้งสาย/นาทีสาย/ขาด/งานตีกลับ)
  //   pattern : สายตามวันในสัปดาห์ · ตามกะ · ปฏิทินรายวันของรอบ
  //   insights: จุดแข็ง/จุดต้องพัฒนา/สิ่งที่ควรทำต่อ (สร้างจากกติกา ไม่ใช่ข้อความลอย)
  // ============================================================
  const _DOW_TH = ['อา', 'จ', 'อ', 'พ', 'พฤ', 'ศ', 'ส'];
  async function _empAnalysis(x) {
    const empId = String(x.emp.emp_id), brId = x.emp.branch_id || '';
    const r1 = Math.round;
    const pct = (a, b) => (b > 0 ? Math.round(a / b * 1000) / 10 : null);

    // ---------- ข้อมูลเพิ่มที่บทวิเคราะห์ต้องใช้ ----------
    const trendFrom = cycleRange(5).start;                       // ย้อนหลัง 6 รอบ
    const [exR, exqR, bAttR, bTaR, hAttR, hTaR] = await Promise.all([
      sb().from('exam_attempts').select('exam_id,attempt_no,percent,passed,submitted_at').eq('emp_id', empId),
      sb().from('exams').select('id,title,pass_percent'),
      sb().from('attendance').select('emp_id,work_date,check_in,late_min').eq('branch_id', brId).gte('work_date', x.start).lte('work_date', x.endEff),
      sb().from('task_assignments').select('emp_id,sent_back_count').eq('branch_id', brId).gte('work_date', x.start).lte('work_date', x.end),
      sb().from('attendance').select('work_date,check_in,late_min,shift_id').eq('emp_id', empId).gte('work_date', trendFrom).lte('work_date', x.endEff),
      sb().from('task_assignments').select('work_date,sent_back_count').eq('emp_id', empId).gte('work_date', trendFrom).lte('work_date', x.end),
    ]);
    const exAll = exR.data || [], exTitle = {}; (exqR.data || []).forEach(e => { exTitle[String(e.id)] = { title: e.title, pass: e.pass_percent }; });

    // ---------- 1) 6 ด้าน ----------
    const scanned = x.att.filter(a => a.check_in).length;
    // ★ กันสรุปจากข้อมูลน้อยเกินไป — รอบที่เพิ่งเริ่ม (เช่นผ่านไป 3 วัน) ยังตัดสินพฤติกรรมไม่ได้
    const MIN_SHIFTS = 5, MIN_TASKS = 10;
    const thin = scanned < MIN_SHIFTS;
    const axOnTime = (scanned >= MIN_SHIFTS) ? pct(scanned - x.late_count, scanned) : null;
    const axAttend = x.days_should >= 3 ? Math.max(0, pct(x.days_should - x.absent, x.days_should)) : null;
    // "เคยถูกตีกลับ" (sent_back_count > 0) = ตัวชี้วัดคุณภาพที่ตรงกว่าสถานะปัจจุบัน
    const everBack = (x.tasks || []).filter(t => Number(t.sent_back_count || 0) > 0).length;
    const axQuality = x.t_total >= MIN_TASKS ? Math.max(0, pct(x.t_total - everBack, x.t_total)) : null;
    // ความรู้: ใช้ "ครั้งแรกของแต่ละชุด" = สะท้อนความเข้าใจตั้งต้น
    const firstBy = {}; exAll.forEach(a => { const c = firstBy[a.exam_id]; if (!c || a.attempt_no < c.attempt_no) firstBy[a.exam_id] = a; });
    const exFirst = Object.values(firstBy);
    const axKnow = exFirst.length ? Math.round(exFirst.reduce((s, a) => s + (Number(a.percent) || 0), 0) / exFirst.length * 10) / 10 : null;
    // ความรับผิดชอบเสริม: นับบทบาทนอกงานในกะ เทียบกับคนที่ทำมากสุดในสาขา
    const extraMe = (x.ctrl_days || 0) + (x.lead_days || 0) + (x.sh_checks || 0) + (x.qa_total || 0) + (x.gd_total || 0) + (x.sp_total || 0) + (x.mt_total || 0);
    // ---------- 2) เทียบเพื่อนร่วมสาขา ----------
    const peers = {};
    (bAttR.data || []).forEach(a => { if (!a.check_in) return; const m = peers[a.emp_id] || (peers[a.emp_id] = { shifts: 0, late: 0, tasks: 0, back: 0 }); m.shifts++; if (a.late_min > 0) m.late++; });
    (bTaR.data || []).forEach(t => { const m = peers[t.emp_id] || (peers[t.emp_id] = { shifts: 0, late: 0, tasks: 0, back: 0 }); m.tasks++; if (Number(t.sent_back_count || 0) > 0) m.back++; });
    const peerRows = Object.keys(peers).map(id => {
      const m = peers[id];
      const sc = (x.scAll.employees || []).find(e => String(e.emp_id) === String(id));
      return { emp_id: id, on_time: m.shifts ? (m.shifts - m.late) / m.shifts * 100 : null,
               quality: m.tasks ? (m.tasks - m.back) / m.tasks * 100 : null, load: m.tasks,
               score: sc && sc.score != null ? Number(sc.score) : null };
    });
    const rankOf = (key, mine, higherBetter) => {
      const vals = peerRows.map(r => r[key]).filter(v => v != null);
      if (mine == null || vals.length < 2) return null;
      const sorted = vals.slice().sort((a, b) => higherBetter ? b - a : a - b);
      const pos = sorted.findIndex(v => (higherBetter ? v <= mine : v >= mine)) + 1;
      const avg = Math.round(vals.reduce((a, b) => a + b, 0) / vals.length * 10) / 10;
      return { rank: pos || vals.length, of: vals.length, avg, mine: Math.round(mine * 10) / 10 };
    };
    const myLoad = x.t_total, myScore = (x.me && x.me.score != null) ? Number(x.me.score) : null;
    const compare = {
      on_time: rankOf('on_time', axOnTime, true),
      quality: rankOf('quality', axQuality, true),
      load: rankOf('load', myLoad, true),
      score: rankOf('score', myScore, true),
    };
    // ความรับผิดชอบเสริม: ให้คะแนนตามจำนวนครั้งที่รับบทบาทนอกงานในกะ (เกณฑ์ตายตัว อ่านเข้าใจได้)
    //   0 ครั้ง = 0 · 1–2 = 40 · 3–5 = 70 · 6–9 = 85 · 10 ขึ้นไป = 100
    const axAssist = thin ? null
      : extraMe >= 10 ? 100 : extraMe >= 6 ? 85 : extraMe >= 3 ? 70 : extraMe >= 1 ? 40 : 0;

    // ---------- 3) แนวโน้ม 6 รอบ ----------
    const cycles = [];
    for (let b = 5; b >= 0; b--) {
      const c = cycleRange(b);
      const aIn = (hAttR.data || []).filter(a => a.work_date >= c.start && a.work_date <= c.end && a.check_in);
      const tIn = (hTaR.data || []).filter(t => t.work_date >= c.start && t.work_date <= c.end);
      const lateN = aIn.filter(a => a.late_min > 0).length;
      cycles.push({
        start: c.start, end: c.end, label: String(c.start).slice(0, 7),
        shifts: aIn.length, late: lateN, late_min: aIn.reduce((s, a) => s + (Number(a.late_min) || 0), 0),
        on_time_pct: aIn.length ? Math.round((aIn.length - lateN) / aIn.length * 1000) / 10 : null,
        tasks: tIn.length, sent_back: tIn.filter(t => Number(t.sent_back_count || 0) > 0).length,
      });
    }

    // ตัดรอบหัว-ท้ายที่ไม่มีข้อมูลเลยออก (เช่น ยังไม่เข้าทำงาน หรือดูรอบเก่าแล้วรอบปัจจุบันยังว่าง)
    while (cycles.length && cycles[cycles.length - 1].shifts === 0) cycles.pop();
    while (cycles.length && cycles[0].shifts === 0) cycles.shift();

    // ---------- 4) รูปแบบพฤติกรรม ----------
    const dow = [0, 0, 0, 0, 0, 0, 0], dowShift = [0, 0, 0, 0, 0, 0, 0];
    (hAttR.data || []).forEach(a => { if (!a.check_in) return; const d = new Date(a.work_date + 'T00:00:00').getDay(); dowShift[d]++; if (a.late_min > 0) dow[d]++; });
    const byShift = {};
    (hAttR.data || []).forEach(a => { if (!a.check_in) return; const k = a.shift_id || '-'; const m = byShift[k] || (byShift[k] = { shifts: 0, late: 0 }); m.shifts++; if (a.late_min > 0) m.late++; });
    const shiftRows = Object.keys(byShift).map(k => ({ shift_id: k, name: x.shName[k] || k, shifts: byShift[k].shifts, late: byShift[k].late, late_pct: pct(byShift[k].late, byShift[k].shifts) }))
      .sort((a, b) => b.shifts - a.shifts);
    // ปฏิทินรายวันของรอบ
    const attByDate = {}; x.att.forEach(a => { attByDate[a.work_date] = a; });
    const calendar = [];
    for (let d = new Date(x.start + 'T00:00:00'); iso(d) <= x.endEff; d.setDate(d.getDate() + 1)) {
      const ds = iso(d);
      const a = attByDate[ds];
      let st = 'off';
      if (a && a.check_in) st = (a.late_min > 0) ? 'late' : 'ontime';
      else if (x.schMap[ds]) st = x.onLeave(ds) ? 'leave' : (ds < x.today ? 'absent' : 'future');
      calendar.push({ date: ds, dow: _DOW_TH[d.getDay()], status: st, late_min: a && a.late_min ? a.late_min : 0 });
    }
    const avgLateMin = x.late_count ? Math.round(x.late_total / x.late_count * 10) / 10 : null;
    // อ่านรูปแบบให้: กระจุกวันไหนไหม (วันที่สายเกิน 1.6 เท่าของค่าเฉลี่ย = กระจุก)
    const dowLatePct = dow.map((v, i) => dowShift[i] ? v / dowShift[i] : null);
    const dv = dowLatePct.filter(v => v != null);
    const dowAvg = dv.length ? dv.reduce((a, b) => a + b, 0) / dv.length : 0;
    const spikes = dowLatePct.map((v, i) => ({ i, v })).filter(o => o.v != null && dowAvg > 0 && o.v >= dowAvg * 1.6 && dow[o.i] >= 3);
    const patternText = !x.late_count ? 'ไม่มีการมาสายในช่วงที่ดู'
      : spikes.length ? ('สายกระจุกที่วัน' + spikes.map(o => _DOW_TH[o.i]).join('/') + ' มากกว่าวันอื่นชัดเจน — ควรถามเจาะจงว่าวันนั้นติดอะไร')
      : 'สายกระจายเกือบเท่ากันทุกวันในสัปดาห์ — ไม่ใช่ปัญหาเฉพาะวัน แต่เป็นรูปแบบการตื่น/ออกจากบ้าน ต้องแก้ทั้งระบบ';

    // ---------- 5) ข้อสอบรายชุด ----------
    const exams = Object.keys(firstBy).map(id => {
      const a = firstBy[id], t = exTitle[String(id)] || {};
      const best = exAll.filter(z => String(z.exam_id) === String(id)).reduce((m, z) => Math.max(m, Number(z.percent) || 0), 0);
      return { exam_id: id, title: t.title || ('ชุด #' + id), first: Number(a.percent) || 0, best, pass_percent: t.pass || null, passed: exAll.some(z => String(z.exam_id) === String(id) && z.passed) };
    });

    // ---------- 6) จุดแข็ง / จุดต้องพัฒนา / สิ่งที่ควรทำ ----------
    const strong = [], weak = [], actions = [];
    if (axAttend != null && axAttend >= 99 && x.days_should >= 5) strong.push('ไม่ขาดงานเลย — มาครบทุกเวรที่จัดให้ (' + x.days_worked + '/' + x.days_should + ' วัน)');
    if (axQuality != null && axQuality >= 95 && x.t_total >= 20) strong.push('คุณภาพงานในกะดี — ส่งงาน ' + x.t_total + ' ใบ ถูกตีกลับเพียง ' + everBack + ' ใบ (' + (100 - axQuality).toFixed(1) + '%)');
    if (compare.load && compare.load.rank <= Math.ceil(compare.load.of / 3)) strong.push('รับงานปริมาณมาก ' + x.t_total + ' ใบ — อันดับ ' + compare.load.rank + ' จาก ' + compare.load.of + ' คนในสาขา');
    if (axOnTime != null && axOnTime >= 95 && scanned >= 10) strong.push('ตรงต่อเวลาสม่ำเสมอ — สาย ' + x.late_count + ' จาก ' + scanned + ' กะ');
    if (axKnow != null && axKnow >= 85) strong.push('ทำแบบทดสอบได้ดี — เฉลี่ยครั้งแรก ' + axKnow + '%');
    if (extraMe >= 5) strong.push('รับผิดชอบงานนอกเหนืองานในกะ ' + extraMe + ' ครั้ง (หัวหน้าผลัด/เชลฟ์/QA/รับสินค้า/งานพิเศษ)');

    if (axOnTime != null && axOnTime < 80 && scanned >= 5) weak.push('มาสาย ' + x.late_count + ' จาก ' + scanned + ' กะ (' + (100 - axOnTime).toFixed(0) + '% ของกะที่ทำงาน) รวม ' + x.late_total + ' นาที');
    if (x.absent > 0) weak.push('ขาดงาน ' + x.absent + ' วัน' + (x.absentDays.length ? (' — ' + x.absentDays.slice(0, 5).join(', ')) : ''));
    if (axQuality != null && axQuality < 90 && x.t_total >= 10) weak.push('งานถูกตีกลับ ' + everBack + ' จาก ' + x.t_total + ' ใบ (' + (100 - axQuality).toFixed(1) + '%)');
    if (exFirst.length === 0) weak.push('ยังไม่เคยทำแบบทดสอบในระบบ — ยังวัดความเข้าใจงานไม่ได้');
    else if (axKnow != null && axKnow < 70) weak.push('คะแนนแบบทดสอบครั้งแรกเฉลี่ย ' + axKnow + '% — ต่ำกว่าเกณฑ์ ควรทบทวนเนื้อหา');
    if (extraMe === 0 && x.t_total > 0) weak.push('ยังไม่เคยรับงานนอกเหนืองานในกะเลย (เชลฟ์/QA/หัวหน้าผลัด)');
    // แนวโน้มแย่ลง
    const c0 = cycles[cycles.length - 1], cPrev = cycles.length > 1 ? cycles[cycles.length - 2] : null;
    let trendWord = null;
    if (c0 && cPrev && c0.on_time_pct != null && cPrev.on_time_pct != null) {
      const d = Math.round((c0.on_time_pct - cPrev.on_time_pct) * 10) / 10;
      trendWord = d < -5 ? ('ความตรงเวลาแย่ลงจากรอบก่อน ' + Math.abs(d) + ' จุด') : d > 5 ? ('ความตรงเวลาดีขึ้นจากรอบก่อน ' + d + ' จุด') : 'ความตรงเวลาใกล้เคียงรอบก่อน';
      if (d < -5) weak.push(trendWord);
    }
    const worseRun = (() => { let n = 0; for (let i = cycles.length - 1; i > 0; i--) { const a = cycles[i].on_time_pct, b = cycles[i - 1].on_time_pct; if (a != null && b != null && a < b) n++; else break; } return n; })();

    // สิ่งที่ควรทำต่อ
    if (axOnTime != null && axOnTime < 80 && scanned >= 5) {
      actions.push({ level: 'red', title: 'คุยเรื่องเวลาเข้างานโดยใช้ข้อมูลจริง',
        detail: 'สาย ' + x.late_count + ' จาก ' + scanned + ' กะ เฉลี่ยครั้งละ ' + (avgLateMin || 0) + ' นาที · ' + patternText });
    }
    const stepNext = (x.disc_history || []).length ? null : null;
    const hasVerbal = (x.disc_history || []).some(h => h.type === 'verbal' || /วาจา/.test(String(h.type_name || '')));
    const hasWritten = (x.disc_history || []).some(h => h.type === 'written' || /ลายลักษณ์/.test(String(h.type_name || '')));
    const hasWarn = (x.disc_history || []).some(h => h.type === 'warning' || /ใบเตือน/.test(String(h.type_name || '')));
    if ((axOnTime != null && axOnTime < 80) || x.absent > 0) {
      const nx = !hasVerbal ? 'ตักเตือนด้วยวาจา' : !hasWritten ? 'ตักเตือนเป็นลายลักษณ์อักษร' : !hasWarn ? 'ออกใบเตือน' : 'พิจารณาขั้นสูงสุดตามระเบียบ';
      actions.push({ level: 'amber', title: 'ขั้นวินัยถัดไปตามบันได: ' + nx,
        detail: 'ประวัติที่ผ่านมา: ' + (x.disc_history || []).length + ' รายการ · ทุกขั้นต้องมีหลักฐานแนบครบก่อนเลื่อนขั้น' });
    }
    if (shiftRows.length > 1) {
      const worst = shiftRows.slice().filter(r => r.shifts >= 3).sort((a, b) => (b.late_pct || 0) - (a.late_pct || 0))[0];
      const best = shiftRows.slice().filter(r => r.shifts >= 3).sort((a, b) => (a.late_pct || 0) - (b.late_pct || 0))[0];
      if (worst && best && worst.shift_id !== best.shift_id && (worst.late_pct - best.late_pct) >= 25) {
        actions.push({ level: 'blue', title: 'ลองปรับกะดู — กะ' + worst.name + 'สายมากกว่ากะ' + best.name + 'ชัดเจน',
          detail: 'กะ' + worst.name + ' สาย ' + worst.late_pct + '% (' + worst.shifts + ' กะ) · กะ' + best.name + ' สาย ' + best.late_pct + '% (' + best.shifts + ' กะ) — ถ้าย้ายแล้วดีขึ้นแปลว่าเป็นเรื่องเวลาตื่น ไม่ใช่ทัศนคติ' });
      }
    }
    if (axQuality != null && axQuality >= 95 && extraMe <= 2 && x.t_total >= 20) {
      actions.push({ level: 'green', title: 'มอบงานเพิ่มเพื่อรักษาคนที่งานดีไว้',
        detail: 'คุณภาพงานอยู่ในกลุ่มบน แต่ยังไม่ถูกมอบงานนอกกะ — ลองให้ดูแลเชลฟ์ หรือเป็นหัวหน้าผลัดถี่ขึ้น' });
    }
    if (exFirst.length === 0) actions.push({ level: 'blue', title: 'ส่งแบบทดสอบให้ทำ', detail: 'ยังไม่มีข้อมูลความเข้าใจงานของคนนี้เลย — เผยแพร่แบบทดสอบให้ทำสักชุดจะช่วยให้ประเมินได้ครบด้าน' });

    // ---------- หัวเรื่อง: ประเด็นเดียวที่ต้องคุย ----------
    // คะแนนประวัติวินัย — ไม่ขึ้นกับจำนวนกะในรอบ จึงคิดได้เสมอ
    function _discScore() { let v = 100; (x.disc_history || []).forEach(h => { const t = String(h.type || '') + String(h.type_name || ''); v -= /ใบเตือน|warning/.test(t) ? 40 : /ลายลักษณ์|written/.test(t) ? 25 : 15; }); return Math.max(0, v); }
    let headline = null;
    if (thin) {
      return {
        headline: { tone: 'green', focus: 'ข้อมูลยังน้อย', text: 'ช่วงที่เลือกมีข้อมูลการทำงานเพียง ' + scanned + ' กะ — ยังน้อยเกินกว่าจะสรุปพฤติกรรมได้ ลองเลือก "รอบก่อนหน้า" หรือรอให้รอบนี้เดินไปมากกว่านี้' },
        axes: [
          { key: 'on_time', label: 'ตรงต่อเวลา', score: null, good: 95, warn: 85, why: 'ข้อมูลยังน้อย (' + scanned + ' กะ) — ต้องมีอย่างน้อย ' + MIN_SHIFTS + ' กะจึงจะประเมินได้' },
          { key: 'attend', label: 'มาครบตามเวร', score: axAttend, good: 100, warn: 95, why: x.days_should > 0 ? ('จัดเวร ' + x.days_should + ' วัน มา ' + x.days_worked + ' วัน · ขาด ' + x.absent) : 'ยังไม่มีตารางเวรในช่วงนี้' },
          { key: 'quality', label: 'คุณภาพงานในกะ', score: axQuality, good: 95, warn: 85, why: x.t_total ? ('งานในกะ ' + x.t_total + ' ใบ · เคยถูกตีกลับ ' + everBack + ' ใบ') : 'ยังไม่มีงานในกะในช่วงนี้' },
          { key: 'assist', label: 'ความรับผิดชอบเสริม', score: null, good: 60, warn: 25, why: 'ข้อมูลยังน้อย' },
          { key: 'know', label: 'ความรู้ (แบบทดสอบ)', score: axKnow, good: 85, warn: 70, why: exFirst.length ? ('ทำแล้ว ' + exFirst.length + ' ชุด · เฉลี่ยครั้งแรก ' + axKnow + '%') : 'ยังไม่เคยทำแบบทดสอบในระบบ', exams: exams },
          { key: 'disc', label: 'ประวัติวินัย', score: _discScore(), good: 100, warn: 70,
            why: (x.disc_history || []).length ? ((x.disc_history || []).length + ' รายการ · ล่าสุด ' + String((x.disc_history || [])[0] && (x.disc_history || [])[0].at || '').slice(0, 10)) : 'ไม่มีประวัติการดำเนินการทางวินัย' },
        ],
        compare: {}, trend: cycles, trend_worse_run: 0, trend_text: null,
        pattern: { dow: dow, dow_shifts: dowShift, dow_labels: _DOW_TH, by_shift: shiftRows, calendar: calendar, avg_late_min: avgLateMin, text: patternText },
        strong: [], weak: [], actions: [{ level: 'blue', title: 'ข้อมูลของรอบนี้ยังน้อย', detail: 'มีเพียง ' + scanned + ' กะ — เลือก "รอบก่อนหน้า" เพื่อดูบทวิเคราะห์เต็มรูปแบบ' }],
        thin: true,
      };
    }
    const axList = [
      { k: 'on_time', name: 'ความตรงต่อเวลา', v: axOnTime },
      { k: 'attend', name: 'การมาครบตามเวร', v: axAttend },
      { k: 'quality', name: 'คุณภาพงานในกะ', v: axQuality },
      { k: 'know', name: 'ความรู้จากแบบทดสอบ', v: axKnow },
    ].filter(a => a.v != null);
    const worstAx = axList.slice().sort((a, b) => a.v - b.v)[0];
    const bestAx = axList.slice().sort((a, b) => b.v - a.v)[0];
    if (worstAx && worstAx.v < 80) {
      headline = { tone: worstAx.v < 60 ? 'red' : 'amber', focus: worstAx.name,
        text: 'ประเด็นหลักคือ' + worstAx.name + ' (' + worstAx.v + ')' + (bestAx && bestAx.v >= 90 && bestAx.k !== worstAx.k ? (' ขณะที่' + bestAx.name + 'อยู่ในเกณฑ์ดี (' + bestAx.v + ') — ปัญหาอยู่ที่พฤติกรรม ไม่ใช่ความสามารถ') : '') };
    } else if (axList.length) {
      headline = { tone: 'green', focus: 'ภาพรวมดี', text: 'ทุกด้านที่วัดได้อยู่ในเกณฑ์ดี — ไม่มีประเด็นที่ต้องเรียกคุยเป็นพิเศษ' };
    }

    return {
      headline,
      axes: [
        { key: 'on_time', label: 'ตรงต่อเวลา', score: axOnTime, good: 95, warn: 85,
          why: scanned ? ('สาย ' + x.late_count + ' จาก ' + scanned + ' กะ' + (avgLateMin ? (' · เฉลี่ยครั้งละ ' + avgLateMin + ' นาที') : '') + ' · ออกก่อนเวลา ' + (x.att.filter(a => a.early_out_min > 0).length) + ' ครั้ง') : 'ยังไม่มีการสแกนเข้างานในช่วงนี้' },
        { key: 'attend', label: 'มาครบตามเวร', score: axAttend, good: 100, warn: 95,
          why: x.days_should > 0 ? ('จัดเวร ' + x.days_should + ' วัน มา ' + x.days_worked + ' วัน · ขาด ' + x.absent + ' · ลาอนุมัติ ' + x.leave_days + ' วัน') : 'ยังไม่มีตารางเวรในช่วงนี้' },
        { key: 'quality', label: 'คุณภาพงานในกะ', score: axQuality, good: 95, warn: 85,
          why: x.t_total >= MIN_TASKS ? ('งานในกะ ' + x.t_total + ' ใบ · เคยถูกตีกลับให้แก้ ' + everBack + ' ใบ · ยังค้างแก้ ' + x.t_sentback + ' ใบ') : ('งานในกะ ' + x.t_total + ' ใบ — ยังน้อยเกินกว่าจะประเมินคุณภาพ (ต้องมีอย่างน้อย ' + MIN_TASKS + ' ใบ)') },
        { key: 'assist', label: 'ความรับผิดชอบเสริม', score: axAssist, good: 60, warn: 25,
          why: 'รวม ' + extraMe + ' ครั้ง — หัวหน้าผลัด ' + x.lead_days + ' · ผู้คุมผลัด ' + x.ctrl_days + ' · เชลฟ์ ' + x.sh_checks + ' · QA ' + x.qa_total + ' · รับสินค้า ' + x.gd_total + ' · งานพิเศษ ' + (x.sp_total + x.mt_total) },
        { key: 'know', label: 'ความรู้ (แบบทดสอบ)', score: axKnow, good: 85, warn: 70,
          why: exFirst.length ? ('ทำแล้ว ' + exFirst.length + ' ชุด · เฉลี่ยครั้งแรก ' + axKnow + '%') : 'ยังไม่เคยทำแบบทดสอบในระบบ', exams },
        { key: 'disc', label: 'ประวัติวินัย', score: _discScore(), good: 100, warn: 70,
          why: (x.disc_history || []).length ? ((x.disc_history || []).length + ' รายการ · ล่าสุด ' + String((x.disc_history || [])[0] && (x.disc_history || [])[0].at || '').slice(0, 10)) : 'ไม่มีประวัติการดำเนินการทางวินัย' },
      ],
      compare, trend: cycles, trend_worse_run: worseRun, trend_text: trendWord,
      pattern: { dow, dow_shifts: dowShift, dow_labels: _DOW_TH, by_shift: shiftRows, calendar, avg_late_min: avgLateMin, text: patternText },
      strong, weak, actions,
    };
  }
  // ============================================================
  // ★ 24 ก.ย. 69 — บัตรพนักงานหน้าแรกของแท็บ "สรุปรายบุคคล"
  //   คืนพนักงานทุกคนพร้อม "เหรียญ" ว่าโดดเด่นด้านไหน (คำนวณจากข้อมูลจริงในรอบ)
  //   ตั้งใจให้เรียกครั้งเดียวแล้วเรนเดอร์บัตรได้ทั้งหน้า — ไม่ยิงรายคน
  // ============================================================
  const CARD_MIN_SHIFTS = 5;    // ทำงานน้อยกว่านี้ในรอบ = ยังไม่ติดเหรียญ (กันตัดสินเร็วเกินไป)
  const CARD_MIN_TASKS  = 10;   // งานในกะน้อยกว่านี้ = ไม่ให้เหรียญ "งานเนี้ยบ"
  // ============================================================
  // พนักงานดีเด่นประจำเดือน + เบี้ยพนักงานคุณภาพ          ★ 8 พ.ย. 69
  //   · คัดสาขาละ 1-2 คนต่อรอบ (รอบเงินเดือน 21-20 · เก็บเป็นเดือนของวันสิ้นรอบ)
  //   · ใช้หัวข้อประเมินชุดเดียวกับหน้าสรุปรายบุคคล — คะแนนรวมคิดที่ hrEmpCards (rank_score)
  //   · ระบบจัดอันดับให้ แต่คนกดยืนยันคือ HR เท่านั้น
  //   · ได้เบี้ย 500 บาท เข้าสลิปรอบนั้นอัตโนมัติ (ดู hrPayrollRun — รายการ src:'star')
  // ============================================================
  const STAR_PER_BRANCH = 2;          // เพดานต่อสาขาต่อรอบ (ฐานข้อมูลบังคับซ้ำอีกชั้นด้วย trigger)
  const STAR_LABEL = 'เบี้ยพนักงานคุณภาพ';   // ชื่อรายการบนสลิปเงินเดือน
  const STAR_MAX_LATE = 1;            // สายได้ไม่เกินกี่ครั้งต่อรอบถึงยังเข้าชิงได้ (0 = ห้ามสายเลย)
  const STAR_MAX_BACK = 1;            // งานในกะถูกตีกลับได้อย่างน้อยกี่ใบ (ขั้นต่ำ ไม่ว่าทำงานมากน้อย)
  const STAR_BACK_RATIO = 0.01;       // ...หรือไม่เกินกี่ส่วนของงานที่ทำ (1%) แล้วแต่ว่าอันไหนมากกว่า
  // ★ 9 พ.ย. 69 — ต้องผ่านงานมาพอสมควรถึงเข้าชิงได้
  //   ของเดิมใช้ CARD_MIN_SHIFTS = 5 กะ ซึ่งต่ำเกินไปสำหรับรางวัล:
  //   พนักงานใหม่ที่เพิ่งทำ 6-8 วัน ยังไม่สาย ยังไม่ขาด ยังไม่มีงานตีกลับ
  //   จึงได้คะแนนเต็มทุกด้านและขึ้นที่ 1 แซงคนที่ทำทั้งเดือน — ไม่เป็นธรรม
  //   เกณฑ์: ต้องมี "วันทำงานสะสม" มาแล้วอย่างน้อย 26 วัน — นับทั้งหมดที่เคยทำ ไม่ใช่เฉพาะรอบนี้
  //   (เคยลองนับเฉพาะในรอบ แต่ผิดเจตนา: คนเก่าที่ตารางให้ทำ 24 วันจะตกไปด้วย
  //    ทั้งที่มาครบทุกเวรตามตาราง · เกณฑ์นี้ไว้กรอง "คนใหม่" ไม่ใช่ "คนที่ตารางให้ทำน้อย")
  const STAR_MIN_SHIFTS = 26;         // วันทำงานสะสมขั้นต่ำถึงเข้าชิงได้
  // ★ 24 พ.ย. 69 — สเกลของด้าน "ยอดขายในกะตัวเอง" (ดูเหตุผลเต็มที่จุดคำนวณใน hrEmpCards)
  //   เลือก 70/4 จากการกางข้อมูลจริง: ได้ค่ากลาง ~71 ช่วง 46–90 ไม่มีใครชนเพดานทั้งสองฝั่ง
  //   ถ้าในอนาคตผลงานกระจายกว้างขึ้นแล้วเริ่มมีคนชน 0 หรือ 100 ให้ลด SLOPE ลง ไม่ใช่ขยับ MID
  const STAR_SALES_MID   = 70;        // ดัชนีเท่าค่าเฉลี่ยของผลัดเดียวกัน = ได้กี่คะแนน
  const STAR_SALES_SLOPE = 4;         // ดัชนีต่างจากค่าเฉลี่ย 1 จุด = คะแนนต่างกันกี่คะแนน
  function starCycleKey(which) { return cycleRange(cycleBack(which)).end.slice(0, 7); }
  async function starAmount() { return await getSettingNum('star_award_amount', 500); }
  async function starAwardsOf(cycleKey) {
    try {
      const { data, error } = await sb().from('star_awards').select('*').eq('cycle', cycleKey);
      if (error) return { missing: true, rows: [] };     // ยังไม่ได้รัน star_awards.sql
      return { missing: false, rows: data || [] };
    } catch (_e) { return { missing: true, rows: [] }; }
  }

  async function hrEmpCards(p, auth) {
    p = p || {};
    // ★ 8 พ.ย. 69 — ผจก.สาขา เปิดแท็บนี้ได้แล้ว แต่ต้องเห็นเฉพาะพนักงานสาขาตัวเอง
    //   บังคับที่นี่ ไม่ใช่แค่ซ่อนฝั่งหน้าเว็บ (หน้าเว็บเรียก API ตรงได้)
    const me = await _termActor(auth);
    if (me.role === 'invalid') return { ok: false, error: 'รหัส ผจก. หรือ PIN ไม่ถูกต้อง' };
    const onlyBranch = (me.role === 'mgr') ? me.branch_id : null;
    const which = (p.cycle === 'previous') ? 'previous' : 'current';
    const cyc = cycleRange(cycleBack(which));
    const today = bkkToday();
    const endEff = cyc.end < today ? cyc.end : today;

    // ★ 9 พ.ย. 69 — ขอบเขตย้อนหลังสำหรับนับ "วันทำงานสะสม" (ดู STAR_MIN_SHIFTS)
    //   ไม่ดึงทั้งตาราง เพราะตารางลงเวลาโตขึ้นทุกเดือน จะกินเวลาเกินเพดาน 3 วินาทีในอนาคต
    //   400 วันพอเหลือเฟือ: คนที่ยังทำงานอยู่และเคยทำถึง 26 วัน ย่อมมีครบในช่วงนี้
    const _d = (s) => Date.parse(String(s) + 'T00:00:00Z');
    const everFrom = new Date(_d(endEff) - 400 * 86400000).toISOString().slice(0, 10);

    const [scoreR, empR, brR, taR, exAtR, leadR, ctrlR, shcR, qaR, gdR, spR, mtR, everR, salesR, salesW] = await Promise.all([
      hrScoreGet(which),
      sb().from('employees').select('emp_id,name,nickname,branch_id,photo_url,is_manager,position,start_date,end_date,active,default_shift'),
      sb().from('branches').select('branch_id,name').order('branch_id'),
      fetchPaged(() => sb().from('task_assignments').select('emp_id,status,sent_back_count').gte('work_date', cyc.start).lte('work_date', cyc.end)),
      fetchPaged(() => sb().from('exam_attempts').select('emp_id,exam_id,attempt_no,passed,percent').gte('submitted_at', cyc.start).lte('submitted_at', cyc.end + 'T23:59:59')),
      sb().from('shift_leads').select('emp_id,work_date').gte('work_date', cyc.start).lte('work_date', endEff),
      sb().from('shift_controllers').select('emp_id,work_date').gte('work_date', cyc.start).lte('work_date', endEff),
      // ★ 9 พ.ย. 69 — ความรับผิดชอบเสริมอีก 5 อย่าง ที่หน้าสรุปรายบุคคลนับอยู่แล้วแต่หน้านี้ไม่เคยนับ
      //   ของเดิมคิด "ช่วยทีม" จากหัวหน้าผลัด/ผู้คุมผลัดเท่านั้น → คนที่ดูแลเชลฟ์/ทำ QA/รับสินค้าขยัน
      //   แต่ไม่เคยได้เป็นหัวหน้าผลัด ได้ 0 เต็ม ๆ ทั้งที่รับงานเสริมเยอะ
      //   ตารางพวกนี้เล็กและมีดัชนี emp_id แล้ว (ดู fix-transfer-emp-timeout) จึงไม่กระทบเพดาน 3 วินาที
      sb().from('shelf_checks').select('emp_id,check_date').gte('check_date', cyc.start).lte('check_date', endEff),
      sb().from('qa_items').select('emp_id,created_at').gte('created_at', cyc.start).lte('created_at', endEff + 'T23:59:59'),
      sb().from('goods_receipts').select('done_by,work_date').gte('work_date', cyc.start).lte('work_date', endEff),
      sb().from('special_task_assignees').select('emp_id,submitted_at').gte('submitted_at', cyc.start).lte('submitted_at', endEff + 'T23:59:59'),
      sb().from('mgr_tasks').select('assignee_emp,emp_submitted_at').gte('emp_submitted_at', cyc.start).lte('emp_submitted_at', endEff + 'T23:59:59'),
      // ★ 9 พ.ย. 69 — วันทำงานสะสมของแต่ละคน (ไม่ใช่เฉพาะรอบนี้) ใช้คัดคนที่ยังใหม่เกินไปออกจากการเข้าชิง
      fetchPaged(() => sb().from('attendance').select('emp_id,work_date').gte('work_date', everFrom).lte('work_date', endEff)),
      // ★ 18 พ.ย. 69 — ผลงานขายในกะของตัวเอง (ใช้เป็นอีกด้านหนึ่งของคะแนนพนักงานดีเด่น)
      //   ใช้เครื่องคิดตัวเดียวกับหน้า "ผลงานรายคน" ตัวเลขสองที่จะได้ตรงกันเวลาพนักงานถาม
      //   ยังไม่มียอดขาย/ยังไม่ได้ตั้งน้ำหนัก = ข้ามด้านนี้ไป ไม่ใช่ให้ 0
      _salesPeopleCore(cyc.start, endEff, onlyBranch || '').catch(() => null),
      getSettingNum('sales_axis_weight', 10),
    ]);
    if (empR.error) throw empR.error;

    const SALES_W = Math.max(0, Math.min(40, +salesW || 0));
    // ★ 24 พ.ย. 69 — เก็บตัวเลขยอดขายรายคนไว้เสมอ แม้น้ำหนักจะเป็น 0
    //   เพราะแผง "ที่มาของคะแนน" ต้องชี้แจงได้ว่าด้านนี้คิดจากกะไหน เทียบกับอะไร
    //   ตั้งน้ำหนัก 0 = ไม่เอามาคิดคะแนน แต่ยังต้องอ่านดูได้
    const SALES_BY = {};
    if (salesR) (salesR.people || []).forEach(z => { SALES_BY[String(z.emp_id)] = z; });

    // นับเป็น "วัน" ไม่ใช่ "แถว" — ลงเวลาสองกะในวันเดียวต้องนับเป็นวันเดียว
    const everSet = {};
    (everR || []).forEach(a => {
      const k = String(a.emp_id || '');
      if (!k) return;
      (everSet[k] || (everSet[k] = new Set())).add(String(a.work_date));
    });

    // ★ รูปย่อที่มีอยู่จริงใน storage — ใช้แทนรูปเต็มบนบัตร (โหลดเร็วกว่าหลายเท่า)
    const thumbHave = new Set();
    try {
      const { data: tf } = await sb().storage.from('employee-photos').list('thumb', { limit: 1000 });
      (tf || []).forEach(f => thumbHave.add(String(f.name || '').replace(/\.jpg$/i, '')));
    } catch (_e) { /* ไม่มีโฟลเดอร์ thumb ก็ใช้รูปเต็ม */ }
    // ★ 29 ก.ย. 69 — รูปย่อก็ชื่อไฟล์คงที่ (thumb/<รหัส>.jpg) ติดแคชเหมือนกัน
    //   ยืม ?v= จาก photo_url ของคนนั้นมาใช้ จะได้เปลี่ยนพร้อมกันทีเดียว
    const _pv = {};
    (empR.data || []).forEach(e => {
      const m = String(e.photo_url || '').match(/[?&]v=(\d+)/);
      if (m) _pv[String(e.emp_id)] = m[1];
    });
    const thumbUrl = id => {
      try {
        const u = sb().storage.from('employee-photos').getPublicUrl('thumb/' + id + '.jpg').data.publicUrl;
        const v = _pv[String(id)];
        return v ? (u + (u.indexOf('?') >= 0 ? '&' : '?') + 'v=' + v) : u;
      } catch (_e) { return ''; }
    };

    // ★ 8 พ.ย. 69 — ตัดคนนอกสาขาทิ้งตั้งแต่ตรงนี้ ก่อนเอาไปปั้นบัตร
    if (onlyBranch) empR.data = (empR.data || []).filter(e => String(e.branch_id || '') === String(onlyBranch));

    const brName = {}; (brR.data || []).forEach(b => { brName[b.branch_id] = b.name; });
    const scMap = {}; ((scoreR && scoreR.employees) || []).forEach(s => { scMap[s.emp_id] = s; });

    // งานในกะ — นับต่อคน
    const tk = {};
    (taR || []).forEach(t => {
      const o = tk[t.emp_id] || (tk[t.emp_id] = { total: 0, back: 0, open: 0 });
      o.total++;
      if (Number(t.sent_back_count || 0) > 0) o.back++;
      // ★ 9 พ.ย. 69 — "ยังค้างแก้" คนละเรื่องกับ "เคยถูกตีกลับแล้วแก้จบ"
      //   ค้างแก้ = ปัญหาที่ยังไม่จบ · เคยตีกลับแล้วแก้แล้ว = ทำงานตามระบบจนเรียบร้อย
      if (String(t.status || '') === 'sent_back') o.open++;
    });
    // แบบทดสอบ — ผ่านตั้งแต่ครั้งแรกหรือไม่ (ดูครั้งที่ 1 ของแต่ละชุด)
    const ex = {};
    (exAtR || []).forEach(a => {
      const o = ex[a.emp_id] || (ex[a.emp_id] = {});
      const k = String(a.exam_id);
      const cur = o[k];
      if (!cur || Number(a.attempt_no || 1) < Number(cur.attempt_no || 1)) o[k] = a;
      if (cur && a.passed) cur.everPass = true;
    });
    // ช่วยทีม — หัวหน้าผลัด/ผู้คุมผลัด (ใช้กับ "เหรียญช่วยทีม" ตามนิยามเดิม ไม่เปลี่ยน)
    const helpN = {};
    ((leadR.data || []).concat(ctrlR.data || [])).forEach(x => { helpN[x.emp_id] = (helpN[x.emp_id] || 0) + 1; });

    // ★ 9 พ.ย. 69 — ความรับผิดชอบเสริม (ใช้คิดคะแนนพนักงานดีเด่น) — นับให้ตรงกับหน้าสรุปรายบุคคล
    //   หัวหน้าผลัด · ผู้คุมผลัด · ตรวจเชลฟ์ · QA · รับสินค้า · งานพิเศษ · งานที่ ผจก. มอบ
    //   ต่างจากหน้าสรุปตรงที่นับเฉพาะในรอบ — รางวัลนี้ตัดสินรายเดือน จะใช้ยอดสะสมทั้งชีวิตไม่ได้
    //   ไม่งั้นคนเข้าใหม่สู้คนเก่าไม่ได้เลยทั้งที่รอบนี้ขยันกว่า
    const assistN = {};
    const bump = (id, n) => { if (id) assistN[id] = (assistN[id] || 0) + (n || 1); };
    (leadR.data  || []).forEach(x => bump(x.emp_id));
    (ctrlR.data  || []).forEach(x => bump(x.emp_id));
    ((shcR && shcR.data) || []).forEach(x => bump(x.emp_id));
    ((qaR  && qaR.data)  || []).forEach(x => bump(x.emp_id));
    ((gdR  && gdR.data)  || []).forEach(x => bump(x.done_by));
    ((spR  && spR.data)  || []).forEach(x => bump(x.emp_id));
    ((mtR  && mtR.data)  || []).forEach(x => bump(x.assignee_emp));

    const rows = (empR.data || []).filter(e => {
      if (e.active === false) return false;
      if (e.end_date && String(e.end_date) < today) return false;
      return true;
    }).map(e => {
      const s = scMap[e.emp_id] || {};
      const shifts = Number(s.days_worked || 0);
      const thin = shifts < CARD_MIN_SHIFTS;
      const everN = (everSet[String(e.emp_id)] || { size: 0 }).size;   // ★ วันทำงานสะสม
      const lateN = Number(s.late_count || 0), absN = Number(s.absent_count || 0);
      const t = tk[e.emp_id] || { total: 0, back: 0 };
      const myEx = ex[e.emp_id] ? Object.keys(ex[e.emp_id]).map(k => ex[e.emp_id][k]) : [];
      const exFirstAll = myEx.length > 0 && myEx.every(a => a.passed === true);
      const help = Number(helpN[e.emp_id] || 0);
      const assist = Number(assistN[e.emp_id] || 0);
      const full = Number(s.start != null ? s.start : 100);
      const sc = (s.score != null) ? Number(s.score) : null;

      // ---- เหรียญ ----
      const medals = [];
      if (!thin) {
        if (lateN === 0 || (lateN / shifts) <= 0.02) medals.push({ key: 'time', label: 'ตรงเวลา', why: lateN === 0 ? ('ไม่สายเลยทั้งรอบ (' + shifts + ' กะ)') : ('สายเพียง ' + lateN + '/' + shifts + ' กะ') });
        if (absN === 0) medals.push({ key: 'full', label: 'มาครบ', why: 'ไม่ขาดงานเลยทั้งรอบ' });
      }
      if (t.total >= CARD_MIN_TASKS && t.back === 0) medals.push({ key: 'work', label: 'งานเนี้ยบ', why: 'งานในกะ ' + t.total + ' ใบ ไม่เคยถูกตีกลับ' });
      if (!thin && sc != null && sc >= full) medals.push({ key: 'disc', label: 'วินัยเต็ม', why: 'คะแนนวินัย ' + sc + '/' + full + ' ไม่มีหัก' });
      if (exFirstAll) medals.push({ key: 'exam', label: 'ความรู้ดี', why: 'สอบผ่านตั้งแต่ครั้งแรก ' + myEx.length + ' ชุด' });
      if (help >= 3) medals.push({ key: 'help', label: 'ช่วยทีม', why: 'รับหน้าที่หัวหน้าผลัด/ผู้คุมผลัด ' + help + ' ครั้ง' });
      if (e.is_manager === true && !thin && sc != null && sc >= full) medals.push({ key: 'lead', label: 'ผู้นำ', why: 'ผู้จัดการร้าน · วินัยเต็มรอบนี้' });

      // ---- แถบสถานะล่างบัตร ----
      let tone = 'none', foot = 'ยังไม่มีข้อมูลในรอบนี้';
      if (!thin) {
        if (absN > 0) { tone = 'bad'; foot = 'ขาดงาน ' + absN + ' วัน · ต้องคุย'; }
        else if (shifts > 0 && (lateN / shifts) > 0.3) { tone = 'bad'; foot = 'สาย ' + lateN + '/' + shifts + ' กะ · ต้องคุยเรื่องเวลา'; }
        else if (t.back > 0 && t.total >= CARD_MIN_TASKS && (t.back / t.total) > 0.1) { tone = 'warn'; foot = 'งานถูกตีกลับ ' + t.back + '/' + t.total + ' ใบ'; }
        else if (sc != null && sc < full) { tone = 'warn'; foot = 'วินัย ' + sc + '/' + full + (lateN ? (' · สาย ' + lateN + ' กะ') : ''); }
        else { tone = 'ok'; foot = 'วินัย ' + (sc != null ? sc : '—') + (lateN === 0 ? ' · ไม่สายเลย' : (' · สาย ' + lateN + ' กะ')); }
      } else if (shifts > 0) { tone = 'none'; foot = 'ทำงาน ' + shifts + ' กะในรอบนี้'; }

      // ---- ★ 8 พ.ย. 69 — คะแนนรวมสำหรับคัด "พนักงานดีเด่นประจำเดือน" ----
      //   คิดจากหัวข้อประเมินชุดเดียวกับหน้าสรุปรายบุคคลเท่านั้น
      //   ด้านไหนไม่มีข้อมูลให้ข้ามไป แล้วเฉลี่ยจากน้ำหนักที่เหลือ (ไม่ใช่ให้ 0 ซึ่งจะลงโทษคนที่ยังไม่มีข้อมูล)
      //   ★ 9 พ.ย. 69 — เก็บ "ที่มาของคะแนน" รายด้านไว้ด้วย เพื่อให้ HR กดดูแล้วชี้แจงพนักงานได้ว่าได้เพราะอะไร
      const axes = [];
      const exPassFirst = myEx.filter(a => a.passed === true).length;
      if (!thin && shifts > 0) axes.push({ k: 'time',   label: 'ตรงต่อเวลา',          w: 25, v: Math.max(0, 100 - (lateN / shifts) * 300),
        why: lateN === 0 ? ('ไม่สายเลยทั้งรอบ (' + shifts + ' กะ)') : ('สาย ' + lateN + ' จาก ' + shifts + ' กะ') });
      if (!thin)               axes.push({ k: 'attend', label: 'มาครบตามเวร',        w: 25, v: Math.max(0, 100 - absN * 50),
        why: absN === 0 ? ('ไม่ขาดงานเลย · ทำงาน ' + shifts + ' กะ') : ('ขาดงาน ' + absN + ' วัน') });
      if (t.total >= CARD_MIN_TASKS) axes.push({ k: 'quality', label: 'คุณภาพงานในกะ', w: 20, v: (1 - t.back / t.total) * 100,
        why: 'งานในกะ ' + t.total + ' ใบ · ถูกตีกลับ ' + t.back + ' ใบ' });
      if (sc != null && full > 0)    axes.push({ k: 'disc',    label: 'วินัย',          w: 20, v: Math.min(100, sc / full * 100),
        why: 'คะแนนวินัย ' + sc + '/' + full });
      if (myEx.length)         axes.push({ k: 'know',   label: 'ความรู้ (แบบทดสอบ)', w: 10, v: exFirstAll ? 100 : (exPassFirst / myEx.length) * 100,
        why: 'สอบผ่านตั้งแต่ครั้งแรก ' + exPassFirst + '/' + myEx.length + ' ชุด' });
      // ★ 9 พ.ย. 69 — ใช้ assist (7 อย่าง) แทน help (2 อย่าง) · เต็ม 100 ที่ 8 ครั้งในรอบ
      axes.push({ k: 'assist', label: 'ความรับผิดชอบเสริม', w: 10, v: Math.min(100, assist / 8 * 100),
        why: assist ? ('รับงานเสริม ' + assist + ' ครั้ง (เต็มที่ 8)') : 'ยังไม่เคยรับงานนอกกะในรอบนี้' });
      // ★ 24 พ.ย. 69 — เปลี่ยนวิธีคิดด้าน "ยอดขายในกะตัวเอง" ทั้งหมด
      //   ของเดิม (18 พ.ย. 69) เอา max ของสองทาง โดยทางหนึ่งคือ min(100, % ของเป้า)
      //   วัดกับของจริงรอบ 21 ต.ค.–20 พ.ย. 69 (54 คนที่เข้าเกณฑ์): คน 51 คนได้ 100 เต็ม
      //   ส่วนเบี่ยงเบนของด้านนี้ = 0.4 จุด · ต่ำสุด 98.2 — แปลว่าแทบไม่ได้แยกใครออกจากใครเลย
      //   สาเหตุ: ค่าเฉลี่ยที่ทำได้จริงคือ 107.9% ของเป้า (เป้าตั้งไว้ต่ำกว่าที่ทำได้) จึงชนเพดานพร้อมกันหมด
      //   ผลเสียที่เกิดขึ้นจริง: ด้านนี้กลายเป็นแจกฟรีเท่ากันทุกคน แล้วไปเจือจางด้านที่วัดได้จริง
      //   (ตรงเวลา 25 · มาครบ 25 · คุณภาพงาน 20 · วินัย 20) ลงประมาณ 9% ของคะแนนรวม
      //   ของใหม่: เทียบกับเพื่อนใน "ผลัดเดียวกัน สาขาเดียวกัน" แล้วถ่วงตามจำนวนกะก่อน
      //     (adj_idx_pct จาก _salesPeopleCore — คนเข้ากะน้อยจะถูกดึงเข้าหาค่ากลาง ไม่ได้เปรียบและไม่เสียเปรียบ)
      //     เท่าค่าเฉลี่ยกลุ่ม = STAR_SALES_MID คะแนน · ต่างจากค่าเฉลี่ย 1 จุด = STAR_SALES_SLOPE คะแนน
      //   ผลกับข้อมูลจริงชุดเดียวกัน: เฉลี่ย 70.7 · ช่วง 45.6–89.5 · ไม่มีใครชน 0 หรือ 100
      //     คะแนนรวมของแต่ละคนขยับ -1 ถึง -4.9 จุด (ที่น้ำหนัก 10) ตามผลงานจริง ไม่ใช่ลดเท่ากันหมด
      //   ตั้งใจไม่ใช้ "% ของเป้า" เป็นตัวให้คะแนนอีก เพราะเป้าเป็นของสาขา ไม่ใช่ของพนักงาน
      //     ถ้าเป้าตั้งหลวมทุกคนได้เต็ม ถ้าเป้าตั้งแน่นทุกคนตก — ทั้งสองแบบไม่ได้วัดตัวพนักงาน
      //     แต่ยังแสดง % ของเป้าไว้ในคำอธิบาย เพราะเป็นภาษาที่หน้าร้านใช้คุยกัน
      const _sp = SALES_BY[String(e.emp_id)];
      if (SALES_W > 0 && _sp && _sp.nt >= SALES_MIN_SHIFTS && _sp.adj_idx_pct != null) {
        const _gap = Math.round((_sp.adj_idx_pct - 100) * 10) / 10;
        const _cf  = _sp.conf === 'high' ? 'เชื่อถือได้' : (_sp.conf === 'mid' ? 'พอใช้' : 'กะยังน้อย ยังตัดสินไม่ได้');
        axes.push({ k: 'sales', label: 'ยอดขายในกะตัวเอง', w: SALES_W,
          v: Math.max(0, Math.min(100, STAR_SALES_MID + (_sp.adj_idx_pct - 100) * STAR_SALES_SLOPE)),
          why: 'จาก ' + _sp.shifts + ' กะ · ' + (_gap >= 0 ? 'สูงกว่า' : 'ต่ำกว่า') + 'ค่าเฉลี่ยผลัดเดียวกัน '
             + Math.abs(_gap) + '% (ถ่วงจำนวนกะแล้ว)'
             + (_sp.idx_pct == null ? '' : (' · เลขดิบ ' + (Math.round((_sp.idx_pct - 100) * 10) / 10 >= 0 ? '+' : '') + (Math.round((_sp.idx_pct - 100) * 10) / 10) + '%'))
             + (_sp.avg_pct == null ? '' : (' · ทำได้ ' + Math.round(_sp.avg_pct) + '% ของเป้า'))
             + ' · ถึงเป้า ' + _sp.hit + '/' + _sp.nt + ' กะ · ' + _cf });
      }
      const wsum = axes.reduce((s, a) => s + a.w, 0);
      const rank_score = wsum ? Math.round(axes.reduce((s, a) => s + a.v * a.w, 0) / wsum * 10) / 10 : null;
      // แปลงเป็น "ได้กี่คะแนนจากเต็มกี่คะแนน" ให้อ่านแล้วบวกเองได้ตรง ๆ
      const rank_axes = axes.map(a => ({
        k: a.k, label: a.label, why: a.why,
        pct: Math.round(a.v * 10) / 10,
        full: Math.round(a.w / wsum * 1000) / 10,
        got:  Math.round(a.v * a.w / wsum * 10) / 10,
      }));

      // ---- ประตูขั้นต่ำ: ไม่ผ่านข้อใดข้อหนึ่ง = ไม่เข้าชิง (ไม่ใช่แค่คะแนนน้อย) ----
      const block = [];
      if (thin) block.push('ทำงานในรอบนี้เพียง ' + shifts + ' กะ (ต้องอย่างน้อย ' + CARD_MIN_SHIFTS + ')');
      // ★ 9 พ.ย. 69 — ต้องมีวันทำงานสะสมมาแล้ว 26 วัน (ทั้งหมดที่เคยทำ ไม่ใช่เฉพาะรอบนี้)
      if (everN < STAR_MIN_SHIFTS) block.push('เพิ่งเริ่มงาน · ทำงานมาแล้วรวม ' + everN + ' วัน (เกณฑ์ ' + STAR_MIN_SHIFTS + ' วัน)');
      if (absN > 0) block.push('ขาดงาน ' + absN + ' วัน');
      // ★ 9 พ.ย. 69 — ผ่อนจาก "ห้ามสายเลย" เป็น "สายได้ไม่เกิน 1 ครั้งต่อรอบ"
      //   ของเดิมเขียนเป็น 2% ของกะ ซึ่งอ่านแล้วเหมือนผ่อนให้ แต่รอบหนึ่ง 15-25 กะ
      //   2% = 0.3-0.5 กะ แปลว่าสายครั้งเดียวก็ตกทันที คนจึงผ่านเกณฑ์น้อยมาก
      //   หมายเหตุ: ครั้งที่ยอมให้ยังหักคะแนนด้าน "ตรงเวลา" อยู่ คนไม่สายเลยจึงยังนำอยู่ดี
      if (!thin && lateN > STAR_MAX_LATE) block.push('สาย ' + lateN + ' ครั้ง (ยอมให้ไม่เกิน ' + STAR_MAX_LATE + ')');
      // ★ 9 พ.ย. 69 — ของเดิมบังคับ "ต้องไม่เคยถูกตีกลับเลย" ซึ่งลงโทษคนรับงานเยอะ
      //   คนทำ 411 ใบ ตีกลับใบเดียว (0.24%) โดนตัดสิทธิ์ ทั้งที่คะแนนคุณภาพด้านนั้นได้ 99.8
      //   เปลี่ยนเป็นสัดส่วน: ยอมให้ 1 ใบ หรือ 1% ของงานที่ทำ แล้วแต่ว่าอันไหนมากกว่า
      //   แต่ "ใบที่ยังค้างแก้" ยังตัดสิทธิ์เสมอ — นั่นคือปัญหาที่ยังไม่จบ ไม่ใช่ความผิดพลาดที่แก้แล้ว
      const backAllow = Math.max(STAR_MAX_BACK, Math.floor(t.total * STAR_BACK_RATIO));
      if (t.open > 0) block.push('ยังมีงานค้างแก้ ' + t.open + ' ใบ');
      else if (t.back > backAllow) block.push('งานในกะถูกตีกลับ ' + t.back + '/' + t.total + ' ใบ (ยอมให้ไม่เกิน ' + backAllow + ')');
      if (sc == null || sc < full) block.push('คะแนนวินัยไม่เต็ม (' + (sc == null ? '—' : sc) + '/' + full + ')');

      return {
        emp_id: e.emp_id, name: e.name || e.emp_id, nickname: e.nickname || '',
        branch_id: e.branch_id || '', branch_name: brName[e.branch_id] || e.branch_id || '—',
        photo_url: (e.photo_url && thumbHave.has(String(e.emp_id))) ? thumbUrl(e.emp_id) : (e.photo_url || ''),
        photo_full: e.photo_url || '',
        position: e.position || (e.is_manager ? 'ผู้จัดการร้าน' : ''),
        is_manager: e.is_manager === true,
        is_new: !!(e.start_date && String(e.start_date) >= cyc.start),
        score: sc, score_full: full, band_label: s.band_label || '', band_color: s.band_color || '',
        shifts, late_count: lateN, absent_count: absN, days_ever: everN,
        tasks_total: t.total, tasks_back: t.back,
        medals, star: medals.length >= 3, tone, foot, thin,
        help_count: help, assist_count: assist, exam_total: myEx.length, exam_pass_all: exFirstAll,
        rank_score, rank_axes, eligible: block.length === 0, block_reasons: block,
        // ★ 24 พ.ย. 69 — ตัวเลขยอดขายดิบ+ถ่วง ติดไปกับการ์ด เพื่อให้แผง "ที่มาของคะแนน"
        //   ชี้แจงได้ว่าด้านยอดขายคิดจากกี่กะ เทียบกับอะไร เชื่อได้แค่ไหน และอะไรที่เขาคุมได้เอง
        //   ไม่ต้องยิง API เพิ่มอีกรอบตอนกดดู (ข้อมูลชุดนี้คำนวณไปแล้วอยู่ดี)
        sales: _sp ? {
          shifts: _sp.shifts, by_shift: _sp.by_shift, crew_avg: _sp.crew_avg,
          nt: _sp.nt, hit: _sp.hit, hit_pct: _sp.hit_pct, adj_hit_pct: _sp.adj_hit_pct,
          hit_lo: _sp.hit_lo, hit_hi: _sp.hit_hi, swing: _sp.swing, conf: _sp.conf,
          avg_pct: _sp.avg_pct, idx_pct: _sp.idx_pct, adj_idx_pct: _sp.adj_idx_pct,
          avg_sale: _sp.avg_sale, idx_sale: _sp.idx_sale, adj_idx_sale: _sp.adj_idx_sale,
          avg_head: _sp.avg_head, idx_head: _sp.idx_head, adj_idx_head: _sp.adj_idx_head,
          cafe: _sp.cafe, jeeb: _sp.jeeb, salapao: _sp.salapao, deliv: _sp.deliv,
          counted: !!(SALES_W > 0 && _sp.nt >= SALES_MIN_SHIFTS && _sp.adj_idx_pct != null),
        } : null,
      };
    }).sort((a, b) => (b.medals.length - a.medals.length) || String(a.name).localeCompare(String(b.name), 'th'));

    const branches = (brR.data || []).map(b => ({
      branch_id: b.branch_id, name: b.name,
      count: rows.filter(r => r.branch_id === b.branch_id).length,
    })).filter(b => b.count > 0);

    // ★ 8 พ.ย. 69 — ติดธง "พนักงานดีเด่นประจำเดือน" ลงบัตร + สรุปสถานะรายสาขา
    const cycleKey = cyc.end.slice(0, 7);
    const aw = await starAwardsOf(cycleKey);
    const awBy = {}; aw.rows.forEach(a => { awBy[a.emp_id] = a; });
    rows.forEach(r => { const a = awBy[r.emp_id]; r.star_award = a ? { amount: Number(a.amount || 0), note: a.note || '', awarded_by: a.awarded_by || '', awarded_at: a.awarded_at } : null; });

    const starByBranch = branches.map(b => {
      const won = rows.filter(r => r.branch_id === b.branch_id && r.star_award);
      const cand = rows.filter(r => r.branch_id === b.branch_id && r.eligible && !r.star_award)
                       .sort((x, y) => (y.rank_score || 0) - (x.rank_score || 0));
      return {
        branch_id: b.branch_id, name: b.name,
        awarded: won.map(r => ({ emp_id: r.emp_id, name: r.name, nickname: r.nickname, photo_url: r.photo_url, position: r.position, shifts: r.shifts, days_ever: r.days_ever, assist_count: r.assist_count, medals: r.medals, amount: r.star_award.amount, rank_score: r.rank_score, rank_axes: r.rank_axes })),
        slots_left: Math.max(0, STAR_PER_BRANCH - won.length),
        candidates: cand.slice(0, 5).map(r => ({ emp_id: r.emp_id, name: r.name, nickname: r.nickname, photo_url: r.photo_url, position: r.position, shifts: r.shifts, days_ever: r.days_ever, assist_count: r.assist_count, rank_score: r.rank_score, rank_axes: r.rank_axes, medals: r.medals })),
        // ★ ไม่มีใครผ่านเกณฑ์เลย = ไม่ต้องฝืนเลือก ขึ้นเตือนให้เห็นแทน
        none: won.length === 0 && cand.length === 0,
      };
    });

    return {
      ok: true, cycle: which, cycle_key: cycleKey, range: { start: cyc.start, end: cyc.end },
      branches, rows,
      // ★ 8 พ.ย. 69 — closed = รอบนี้จบแล้วหรือยัง · ยืนยันพนักงานดีเด่นได้เฉพาะรอบที่จบแล้ว
      //   ระหว่างรอบ ข้อมูลยังไหลเข้าทุกวัน คนที่นำอยู่วันนี้พรุ่งนี้สายครั้งเดียวก็หลุดได้
      //   ถ้ายืนยันกลางรอบแล้วเขาขาดงานทีหลัง ธงกับเบี้ย 500 จะค้างอยู่ทั้งที่ไม่ผ่านเกณฑ์แล้ว
      star: { per_branch: STAR_PER_BRANCH, by_branch: starByBranch, table_missing: aw.missing, closed: cyc.end < today,
              min_shifts: STAR_MIN_SHIFTS },
      // ★ 24 พ.ย. 69 — กติกาของด้านยอดขาย ส่งไปให้หน้าเว็บอธิบายตรง ๆ ไม่ต้อง hard-code ซ้ำสองที่
      sales_meta: { weight: SALES_W, min_shifts: SALES_MIN_SHIFTS, mid: STAR_SALES_MID, slope: STAR_SALES_SLOPE,
                    shrink_k: salesR ? salesR.shrink_k : null, mu_hit: salesR ? salesR.mu_hit : null },
      stats: { total: rows.length, star: rows.filter(r => r.star).length, watch: rows.filter(r => r.tone === 'bad' || r.tone === 'warn').length },
    };
  }

  // มอบรางวัล — HR เท่านั้น (ผจก. ดูได้ แต่กดยืนยันไม่ได้)
  async function hrStarAward(p, auth) {
    p = p || {};
    const me = await _termActor(auth);
    if (me.role !== 'hr') return { ok: false, error: 'ยืนยันพนักงานดีเด่นได้เฉพาะสำนักงาน (HR)' };
    const empId = String(p.emp_id || '').trim();
    if (!empId) return { ok: false, error: 'ไม่ระบุพนักงาน' };
    const cycleKey = p.cycle_key || starCycleKey(p.which != null ? p.which : 'current');

    // ★ 8 พ.ย. 69 — ยืนยันได้เฉพาะ "รอบที่จบแล้ว" — บังคับที่นี่ ไม่ใช่แค่ซ่อนปุ่ม
    //   รอบปิดวันที่ 20 · ยืนยันได้ตั้งแต่วันที่ 21 ไปจนก่อนปิดเงินเดือน เบี้ยจะลงสลิปรอบนั้นพอดี
    const _cyc = cycleRange(cycleBack(p.which != null ? p.which : 'current'));
    if (_cyc.end >= bkkToday()) {
      return { ok: false, error: 'รอบนี้ยังไม่จบ (ถึง ' + _cyc.end + ') — ยืนยันพนักงานดีเด่นได้หลังรอบจบ เพราะคะแนนยังเปลี่ยนได้ทุกวัน' };
    }

    const { data: e } = await sb().from('employees').select('emp_id,name,nickname,branch_id').eq('emp_id', empId).maybeSingle();
    if (!e) return { ok: false, error: 'ไม่พบพนักงาน' };

    // กันมอบให้คนที่ไม่ผ่านเกณฑ์ — คิดจากชุดเดียวกับที่หน้าจอแสดง ไม่เชื่อค่าที่ส่งมาจากหน้าเว็บ
    const cards = await hrEmpCards({ cycle: p.which != null ? p.which : 'current' }, auth);
    const row = (cards.rows || []).find(r => r.emp_id === empId);
    if (!row) return { ok: false, error: 'ไม่พบพนักงานในรอบนี้' };
    if (!row.eligible && p.force !== true) {
      return { ok: false, error: 'ยังไม่ผ่านเกณฑ์: ' + (row.block_reasons || []).join(' · ') };
    }

    const amount = (p.amount != null && p.amount !== '') ? Number(p.amount) : await starAmount();
    const ins = await sb().from('star_awards').insert({
      cycle: cycleKey, branch_id: e.branch_id || '', emp_id: empId,
      emp_name: e.nickname || e.name || empId, amount,
      rank_score: row.rank_score, reasons: row.medals || [],
      note: (p.note || '').trim() || null, awarded_by: me.name,
    });
    if (ins.error) {
      const m = String(ins.error.message || ins.error);
      if (/star_awards/.test(m) && /does not exist|schema cache/i.test(m)) return { ok: false, error: 'ยังไม่ได้รัน supabase/star_awards.sql' };
      if (/duplicate key/i.test(m)) return { ok: false, error: 'คนนี้ได้รับเลือกในรอบนี้ไปแล้ว' };
      return { ok: false, error: m };     // รวมข้อความเพดาน 2 คนต่อสาขาจาก trigger
    }
    await logAct('ยืนยันพนักงานดีเด่นประจำเดือน', empId,
      cycleKey + ' · ' + (e.nickname || e.name || empId) + ' · สาขา ' + (e.branch_id || '—') + ' · เบี้ย ' + amount + ' บาท');
    return { ok: true, cycle_key: cycleKey, amount };
  }

  async function hrStarRevoke(p, auth) {
    p = p || {};
    const me = await _termActor(auth);
    if (me.role !== 'hr') return { ok: false, error: 'ยกเลิกได้เฉพาะสำนักงาน (HR)' };
    const empId = String(p.emp_id || '').trim();
    const cycleKey = p.cycle_key || starCycleKey(p.which != null ? p.which : 'current');
    if (!empId) return { ok: false, error: 'ไม่ระบุพนักงาน' };
    const r = await sb().from('star_awards').delete().eq('cycle', cycleKey).eq('emp_id', empId);
    if (r.error) return { ok: false, error: String(r.error.message || r.error) };
    await logAct('ยกเลิกพนักงานดีเด่นประจำเดือน', empId, cycleKey + (p.note ? (' · ' + p.note) : ''));
    return { ok: true };
  }

  // ประวัติรางวัลของคนหนึ่ง (ใช้ในหน้าสรุปรายบุคคล)
  async function hrStarHistory(p) {
    const empId = String((p && p.emp_id) || '').trim();
    if (!empId) return { ok: false, error: 'ไม่ระบุพนักงาน' };
    try {
      const { data, error } = await sb().from('star_awards').select('*').eq('emp_id', empId).order('cycle', { ascending: false }).limit(24);
      if (error) return { ok: true, rows: [], table_missing: true };
      return { ok: true, rows: data || [] };
    } catch (_e) { return { ok: true, rows: [], table_missing: true }; }
  }
  // ============================================================
  // ประเมินผลทดลองงานพนักงานใหม่                      ★ 10 พ.ย. 69
  //   · ผจก.สาขาให้คะแนน 5 หัวข้อที่ระบบวัดเองไม่ได้ · HR เป็นคนกดตัดสิน
  //   · ข้อมูลที่ระบบวัดได้ (วันทำงาน สาย ขาด วินัย งานในกะ แบบทดสอบ) ดึงมาให้เอง
  //   · ตอนตัดสินจะเก็บ "ภาพนิ่ง" ของตัวเลขไว้ด้วย เพราะตัวเลขสดเปลี่ยนทุกวัน
  //     ถ้ามีข้อโต้แย้งภายหลังต้องตอบได้ว่าตอนตัดสินเห็นอะไร
  //   ★ ใบเตือนกับการไม่ผ่านทดลองงานเป็นคนละเรื่องกัน:
  //     ใบเตือนมีไว้สร้างฐานเลิกจ้างโดยไม่จ่ายค่าชดเชยของคนที่ผ่าน 120 วันแล้ว
  //     ส่วนคนที่ยังไม่ถึง 120 วัน ไม่ต้องมีใบเตือนก็ไม่ผ่านทดลองงานได้
  //     สิ่งที่ต้องมีคือหลักฐานการประเมิน + การบอกกล่าวล่วงหน้า — เมนูนี้เก็บให้ทั้งสองอย่าง
  // ============================================================
  const PROB_AXES = [
    { k: 'ready',   label: 'ความพร้อมปฏิบัติงาน', hint: 'มาถึงแล้วพร้อมเข้ากะทันที · เครื่องแบบเรียบร้อย' },
    { k: 'learn',   label: 'การเรียนรู้งาน',       hint: 'รับงานใหม่ได้เร็ว · ไม่ต้องบอกซ้ำ' },
    { k: 'service', label: 'การบริการลูกค้า',      hint: 'ทักทาย · แก้ปัญหาหน้าร้านได้' },
    { k: 'team',    label: 'การเข้ากับทีม',        hint: 'สื่อสารดี · ช่วยงานเพื่อนร่วมกะ' },
    { k: 'trust',   label: 'ความน่าไว้วางใจ',      hint: 'ฝากงานได้ · ซื่อสัตย์เรื่องเงินและของ' },
  ];
  const PROB_MAX = 5;   // ให้คะแนนหัวข้อละ 1-5

  async function probSettings() {
    return {
      days:   await getSettingNum('probation_days', 90),
      notice: await getSettingNum('probation_notice_days', 30),
    };
  }

  // รวบรวมข้อมูลที่ระบบวัดได้ ของพนักงานกลุ่มทดลองงาน (ยิงทีเดียวทั้งกลุ่ม ไม่ยิงรายคน)
  async function probStats(ids, fromDate, today) {
    const out = {};
    ids.forEach(id => { out[id] = { days: 0, late_count: 0, late_total: 0, absent: 0, tasks: 0, back: 0, open: 0, exam: 0, exam_pass: 0, acts: [], warns: 0, notify: null }; });
    if (!ids.length) return out;
    // ★ 10 พ.ย. 69 — ต้องดึงแบบแบ่งหน้า ห้ามยิงรวดเดียว
    //   ฐานข้อมูลคืนผลสูงสุด 1000 แถวต่อครั้ง · พนักงานทดลองงาน 20 คน × 150 วัน เกิน 1000 แถวสบาย ๆ
    //   แถวที่เกินถูกตัดทิ้งเงียบ ๆ แล้ววันที่หายไปจะถูกนับเป็น "ขาดงาน" ทั้งที่มาทำงานจริง
    //   (เคสจริง: หยก มาทำงาน 93 วัน ไม่ขาดเลย แต่หน้าจอขึ้น ทำงาน 69 วัน ขาด 24 วัน)
    const [attR, schR, lvR, taR, exR, daR, wnR] = await Promise.all([
      fetchPaged(() => sb().from('attendance').select('emp_id,work_date,late_min').in('emp_id', ids).gte('work_date', fromDate).lte('work_date', today)),
      fetchPaged(() => sb().from('schedules').select('emp_id,work_date').in('emp_id', ids).gte('work_date', fromDate).lt('work_date', today)),
      fetchPaged(() => sb().from('leaves').select('emp_id,start_date,end_date').in('emp_id', ids)),
      fetchPaged(() => sb().from('task_assignments').select('emp_id,status,sent_back_count').in('emp_id', ids).gte('work_date', fromDate).lte('work_date', today)),
      fetchPaged(() => sb().from('exam_attempts').select('emp_id,exam_id,attempt_no,passed').in('emp_id', ids).gte('submitted_at', fromDate)),
      fetchPaged(() => sb().from('disc_actions').select('emp_id,action_type,level_name,reason,performed_at,status').in('emp_id', ids).gte('performed_at', fromDate)),
      fetchPaged(() => sb().from('warnings').select('emp_id,warning_id,level_name,issue_date,reason').in('emp_id', ids).gte('issue_date', fromDate)),
    ]);
    const worked = {};
    (attR || []).forEach(a => {
      const o = out[a.emp_id]; if (!o) return;
      (worked[a.emp_id] || (worked[a.emp_id] = new Set())).add(String(a.work_date));
      const m = Number(a.late_min || 0);
      if (m > 0) { o.late_count++; o.late_total += m; }
    });
    Object.keys(worked).forEach(id => { if (out[id]) out[id].days = worked[id].size; });
    const lv = {};
    (lvR || []).forEach(l => { (lv[l.emp_id] || (lv[l.emp_id] = [])).push(l); });
    (schR || []).forEach(s => {
      const o = out[s.emp_id]; if (!o) return;
      const d = String(s.work_date);
      if ((worked[s.emp_id] || new Set()).has(d)) return;
      const onLeave = (lv[s.emp_id] || []).some(l => d >= String(l.start_date) && d <= String(l.end_date || l.start_date));
      if (!onLeave) o.absent++;
    });
    (taR || []).forEach(t => {
      const o = out[t.emp_id]; if (!o) return;
      o.tasks++;
      if (Number(t.sent_back_count || 0) > 0) o.back++;
      if (String(t.status || '') === 'sent_back') o.open++;
    });
    const exSeen = {};
    (exR || []).forEach(e => {
      const o = out[e.emp_id]; if (!o) return;
      const k = e.emp_id + '|' + e.exam_id;
      if (!exSeen[k]) { exSeen[k] = true; o.exam++; if (e.passed === true && Number(e.attempt_no || 1) === 1) o.exam_pass++; }
    });
    (daR || []).forEach(a => {
      const o = out[a.emp_id]; if (!o) return;
      if (String(a.status || '') === 'cancelled') return;
      // ★ 13 พ.ย. 69 — การ "แจ้งผลประเมิน" ไม่ใช่การตักเตือน แยกเก็บไว้ต่างหาก
      //   ไม่ให้ไปปนอยู่ในประวัติการตักเตือน ซึ่งจะทำให้อ่านผิดว่าโดนลงโทษ
      if (a.action_type === 'probation') {
        const at = String(a.performed_at || '');
        if (!o.notify || at > o.notify.at) o.notify = { at, ack: !!a.ack_at, signed: !!a.doc_at };
        return;
      }
      o.acts.push({ type: a.action_type, name: a.level_name || a.action_type, at: String(a.performed_at || '').slice(0, 10), reason: a.reason || '' });
    });
    (wnR || []).forEach(w => { const o = out[w.emp_id]; if (o) o.warns++; });
    Object.keys(out).forEach(id => out[id].acts.sort((a, b) => String(a.at).localeCompare(String(b.at))));
    return out;
  }

  function probRow(e, rv, stats, cfg, today, scoreBy) {
    const start = String(e.start_date);
    const due = rv && rv.extend_to ? String(rv.extend_to) : addDays(start, cfg.days);
    const sev = addDays(start, 120);      // เส้นค่าชดเชยตามกฎหมาย — คนละเส้นกับวันครบทดลองงาน
    const st = stats[e.emp_id] || {};
    const sc = scoreBy[e.emp_id] || {};
    const dleft = Math.round((Date.parse(due + 'T00:00:00Z') - Date.parse(today + 'T00:00:00Z')) / 86400000);
    return {
      emp_id: e.emp_id, name: e.name || e.emp_id, nickname: e.nickname || '',
      branch_id: e.branch_id || '', position: e.position || '',
      photo_url: e.photo_url || '',
      start_date: start, due_date: due, severance_date: sev,
      days_left: dleft, overdue: dleft < 0,
      extended: !!(rv && rv.extend_to),
      days: st.days || 0, late_count: st.late_count || 0, late_total: st.late_total || 0,
      absent: st.absent || 0,
      tasks: st.tasks || 0, tasks_back: st.back || 0, tasks_open: st.open || 0,
      exam: st.exam || 0, exam_pass_first: st.exam_pass || 0,
      score: sc.score != null ? sc.score : null, score_full: sc.start != null ? sc.start : 100,
      band_label: sc.band_label || '',
      acts: st.acts || [], warn_count: st.warns || 0,
      notified_at: st.notify ? st.notify.at : null,
      notify_ack: !!(st.notify && st.notify.ack),
      notify_signed: !!(st.notify && st.notify.signed),
      mgr_done: !!(rv && rv.mgr_at), mgr_total: rv ? rv.mgr_total : null,
      mgr_scores: rv ? rv.mgr_scores : null, mgr_comment: rv ? rv.mgr_comment : '',
      mgr_by: rv ? rv.mgr_by : '', mgr_at: rv ? rv.mgr_at : null,
      decision: rv ? rv.decision : null, decision_reason: rv ? rv.decision_reason : '',
      decided_by: rv ? rv.decided_by : '', decided_at: rv ? rv.decided_at : null,
      notice_date: rv ? rv.notice_date : null, last_day: rv ? rv.last_day : null,
    };
  }

  async function hrProbationList(p, auth) {
    p = p || {};
    const me = await _termActor(auth);
    if (me.role === 'invalid') return { ok: false, error: 'รหัส ผจก. หรือ PIN ไม่ถูกต้อง' };
    const today = bkkToday();
    const cfg = await probSettings();
    // เผื่อหางไว้ 60 วัน จะได้เห็นคนที่เพิ่งครบกำหนดแต่ยังไม่ได้ตัดสิน และคนที่ถูกขยายเวลา
    const from = addDays(today, -(cfg.days + 60));
    const [empR, rvR, scR] = await Promise.all([
      sb().from('employees').select('emp_id,name,nickname,branch_id,position,photo_url,active,start_date,end_date').gte('start_date', from),
      sb().from('probation_reviews').select('*'),
      hrScoreGet('current'),
    ]);
    if (empR.error) throw empR.error;
    const rvBy = {};
    if (!rvR.error) (rvR.data || []).forEach(r => { rvBy[r.emp_id] = r; });
    const scoreBy = {};
    ((scR && scR.employees) || []).forEach(x => { scoreBy[x.emp_id] = x; });

    let emps = (empR.data || []).filter(e => e.start_date && e.active !== false);
    if (me.role === 'mgr') emps = emps.filter(e => String(e.branch_id || '') === String(me.branch_id));
    const ids = emps.map(e => e.emp_id);
    const earliest = ids.length ? emps.map(e => String(e.start_date)).sort()[0] : today;
    const stats = await probStats(ids, earliest, today);

    const rows = emps.map(e => { const r = probRow(e, rvBy[e.emp_id], stats, cfg, today, scoreBy); r.notify_draft = probNotifyDraft(r); return r; })
      // ยังไม่ตัดสิน = เรื่องที่ต้องทำ ขึ้นก่อนเสมอ · ในกลุ่มเดียวกันเรียงตามวันที่ใกล้ครบกำหนด
      .filter(r => !(r.decision && r.days_left < -60))
      .sort((a, b) => (a.decision ? 1 : 0) - (b.decision ? 1 : 0) || a.days_left - b.days_left);

    return {
      ok: true, today,
      role: me.role, branch_id: me.branch_id || null,
      period_days: cfg.days, notice_days: cfg.notice,
      axes: PROB_AXES, axis_max: PROB_MAX,
      table_missing: !!rvR.error,
      rows,
      stats: {
        total: rows.length,
        waiting_mgr: rows.filter(r => !r.decision && !r.mgr_done).length,
        waiting_hr: rows.filter(r => !r.decision && r.mgr_done).length,
        overdue: rows.filter(r => !r.decision && r.overdue).length,
      },
    };
  }

  async function hrProbationGet(p, auth) {
    p = p || {};
    const empId = String(p.emp_id || '').trim();
    if (!empId) return { ok: false, error: 'ไม่ระบุพนักงาน' };
    const r = await hrProbationList({}, auth);
    if (!r.ok) return r;
    const row = r.rows.find(x => String(x.emp_id) === empId);
    // ผจก.ยิง emp_id ข้ามสาขาเข้ามาตรง ๆ จะไม่เจอ เพราะ list กรองตามสาขาไปแล้ว
    if (!row) return { ok: false, error: 'ไม่พบพนักงานรหัสนี้ในรายการทดลองงานที่ดูได้' };
    return { ok: true, today: r.today, period_days: r.period_days, notice_days: r.notice_days, axes: PROB_AXES, axis_max: PROB_MAX, role: r.role, row };
  }

  // ① ผจก.ให้คะแนน — ผจก.ทำได้เฉพาะสาขาตัวเอง · HR ก็กรอกแทนได้
  async function hrProbationMgr(p, auth) {
    p = p || {};
    const me = await _termActor(auth);
    if (me.role === 'invalid') return { ok: false, error: 'รหัส ผจก. หรือ PIN ไม่ถูกต้อง' };
    const empId = String(p.emp_id || '').trim();
    if (!empId) return { ok: false, error: 'ไม่ระบุพนักงาน' };
    const { data: e } = await sb().from('employees').select('emp_id,name,branch_id,start_date').eq('emp_id', empId).maybeSingle();
    if (!e) return { ok: false, error: 'ไม่พบพนักงานรหัสนี้' };
    if (!e.start_date) return { ok: false, error: 'พนักงานคนนี้ยังไม่ได้บันทึกวันเริ่มงาน — ใส่วันเริ่มงานก่อนจึงประเมินได้' };
    if (me.role === 'mgr' && String(e.branch_id || '') !== String(me.branch_id)) {
      return { ok: false, error: 'ประเมินได้เฉพาะพนักงานสาขาตัวเอง' };
    }
    const sc = p.scores || {};
    const vals = [];
    for (const a of PROB_AXES) {
      const v = Number(sc[a.k]);
      if (!isFinite(v) || v < 1 || v > PROB_MAX) return { ok: false, error: 'ให้คะแนนหัวข้อ "' + a.label + '" ด้วย (1-' + PROB_MAX + ')' };
      vals.push(v);
    }
    const total = Math.round(vals.reduce((s, v) => s + v, 0) / (PROB_AXES.length * PROB_MAX) * 1000) / 10;
    const cfg = await probSettings();
    const row = {
      emp_id: e.emp_id, emp_name: e.name, branch_id: e.branch_id || null,
      start_date: e.start_date, period_days: cfg.days, due_date: addDays(String(e.start_date), cfg.days),
      mgr_scores: sc, mgr_total: total,
      mgr_comment: String(p.comment || '').trim() || null,
      mgr_by: p.by || me.name, mgr_at: new Date().toISOString(),
    };
    const { error } = await sb().from('probation_reviews').upsert(row, { onConflict: 'emp_id' });
    if (error) return { ok: false, error: error.message + ' (ถ้าเพิ่งเปิดใช้ ต้องรัน probation_reviews.sql)' };
    return { ok: true, mgr_total: total };
  }

  // ② HR ตัดสิน — ผจก.กดไม่ได้ (บังคับที่เซิร์ฟเวอร์ ไม่ใช่แค่ซ่อนปุ่ม)
  async function hrProbationDecide(p, auth) {
    p = p || {};
    const me = await _termActor(auth);
    if (me.role === 'invalid') return { ok: false, error: 'รหัส ผจก. หรือ PIN ไม่ถูกต้อง' };
    if (me.role !== 'hr') return { ok: false, error: 'ผลทดลองงานต้องให้สำนักงาน (HR) เป็นผู้ตัดสิน' };
    const empId = String(p.emp_id || '').trim();
    const dec = String(p.decision || '').trim();
    if (!empId) return { ok: false, error: 'ไม่ระบุพนักงาน' };
    if (!['pass', 'fail', 'extend'].includes(dec)) return { ok: false, error: 'ผลการตัดสินต้องเป็น ผ่าน / ไม่ผ่าน / ขยายเวลา' };
    const reason = String(p.reason || '').trim();
    if (!reason) return { ok: false, error: 'ต้องระบุเหตุผลประกอบผลการตัดสิน' };

    const g = await hrProbationGet({ emp_id: empId }, auth);
    if (!g.ok) return g;
    const row = g.row;
    const cfg = await probSettings();

    const upd = {
      emp_id: empId, emp_name: row.name, branch_id: row.branch_id || null,
      start_date: row.start_date, period_days: cfg.days,
      due_date: addDays(String(row.start_date), cfg.days),
      decision: dec, decision_reason: reason,
      decided_by: p.by || me.name, decided_at: new Date().toISOString(),
      status: 'decided',
      // ภาพนิ่งของตัวเลข ณ วันตัดสิน — ตัวเลขสดเปลี่ยนทุกวัน ต้องตอบได้ว่าตอนนั้นเห็นอะไร
      snapshot: {
        at: bkkToday(),
        days: row.days, late_count: row.late_count, late_total: row.late_total, absent: row.absent,
        tasks: row.tasks, tasks_back: row.tasks_back, tasks_open: row.tasks_open,
        score: row.score, score_full: row.score_full, band_label: row.band_label,
        exam: row.exam, exam_pass_first: row.exam_pass_first,
        warn_count: row.warn_count, acts: row.acts,
        mgr_total: row.mgr_total, mgr_scores: row.mgr_scores, mgr_by: row.mgr_by,
      },
    };
    if (dec === 'extend') {
      const to = String(p.extend_to || '').trim();
      if (!to) return { ok: false, error: 'ขยายเวลาทดลองงานต้องระบุวันครบกำหนดใหม่' };
      if (to <= row.due_date) return { ok: false, error: 'วันครบกำหนดใหม่ต้องหลังวันครบกำหนดเดิม (' + row.due_date + ')' };
      upd.extend_to = to;
      upd.status = 'open';           // ยังไม่จบ ต้องกลับมาตัดสินอีกครั้ง
    }
    if (dec === 'fail') {
      // ★ การบอกกล่าวล่วงหน้า 1 รอบจ่ายค่าจ้าง — ไม่บอกล่วงหน้าต้องจ่ายค่าสินจ้างแทน
      //   ระบบจึงบังคับให้ระบุวันแจ้งกับวันทำงานวันสุดท้าย ไม่ปล่อยให้ลืม
      const nd = String(p.notice_date || bkkToday());
      const ld = String(p.last_day || '').trim();
      if (!ld) return { ok: false, error: 'ต้องระบุวันทำงานวันสุดท้าย (นับจากวันแจ้งไปอีกอย่างน้อย ' + cfg.notice + ' วัน)' };
      if (ld < nd) return { ok: false, error: 'วันทำงานวันสุดท้ายต้องไม่อยู่ก่อนวันที่แจ้ง' };
      upd.notice_date = nd;
      upd.last_day = ld;
    }
    const { error } = await sb().from('probation_reviews').upsert(upd, { onConflict: 'emp_id' });
    if (error) return { ok: false, error: error.message + ' (ถ้าเพิ่งเปิดใช้ ต้องรัน probation_reviews.sql)' };

    // แจ้งพนักงานในกล่องแจ้งเตือน (ตารางเดียวกับที่ใช้แจ้งผลวินัย)
    try {
      const T = { pass: 'ผ่านการทดลองงาน', fail: 'ไม่ผ่านการทดลองงาน', extend: 'ขยายเวลาทดลองงาน' };
      await sb().from('emp_notifications').insert({
        emp_id: empId, kind: dec === 'pass' ? 'info' : 'warn',
        title: T[dec], body: reason.slice(0, 300),
        ref: 'probation:' + empId, created_by: upd.decided_by,
      });
    } catch (_e) { /* ตารางแจ้งเตือนยังไม่มีก็ข้าม */ }

    const notice_short = (dec === 'fail' && upd.notice_date && upd.last_day)
      ? (Math.round((Date.parse(upd.last_day + 'T00:00:00Z') - Date.parse(upd.notice_date + 'T00:00:00Z')) / 86400000) < cfg.notice)
      : false;
    return { ok: true, decision: dec, notice_short, notice_days: cfg.notice };
  }

  // ③ ส่งผลประเมินเข้าแอปพนักงานให้กดรับทราบ      ★ 13 พ.ย. 69
  //   แยกจากการ "ตัดสิน" โดยตั้งใจ — ส่งให้รับทราบได้ก่อนโดยยังไม่ชี้ขาดผ่าน/ไม่ผ่าน
  //   เพราะถ้าแจ้งว่าไม่ผ่านไปก่อนคุย จะกลายเป็นการบอกเลิกจ้างฝ่ายเดียว
  //   ใช้ตาราง disc_actions ตัวเดิม พนักงานจึงเจอด่านกดรับทราบในหน้ารับส่งผลัดได้ทันที
  async function hrProbationNotify(p, auth) {
    p = p || {};
    const me = await _termActor(auth);
    if (me.role === 'invalid') return { ok: false, error: 'รหัส ผจก. หรือ PIN ไม่ถูกต้อง' };
    if (me.role !== 'hr') return { ok: false, error: 'ส่งผลประเมินได้เฉพาะสำนักงาน (HR)' };
    const empId = String(p.emp_id || '').trim();
    if (!empId) return { ok: false, error: 'ไม่ระบุพนักงาน' };
    const body = String(p.body || '').trim();
    if (!body) return { ok: false, error: 'ต้องมีเนื้อหาที่จะแจ้ง' };

    const g = await hrProbationGet({ emp_id: empId }, auth);
    if (!g.ok) return g;
    const r = g.row;
    return await hrDiscActionAdd({
      emp_id: empId,
      action_type: 'probation',
      level_name: 'แจ้งผลการประเมินทดลองงาน',
      reason: body,
      detail: String(p.detail || '').trim() || null,
      score: r.score, band_label: r.band_label,
      late_count: r.late_count, late_total: r.late_total, absent_count: r.absent,
      need_ack: true,
      performed_by: p.by || me.name,
      performed_role: 'hr',
    });
  }

  // ร่างข้อความแจ้งผลจากตัวเลขจริง — หน้าเว็บเอาไปแสดงให้ HR แก้ก่อนส่ง
  function probNotifyDraft(r) {
    const L = [];
    L.push('แจ้งผลการประเมินการปฏิบัติงานในช่วงทดลองงาน');
    L.push('');
    L.push('ช่วงที่ประเมิน: ตั้งแต่วันเริ่มงาน ' + r.start_date + ' ถึงปัจจุบัน');
    L.push('วันทำงาน ' + r.days + ' วัน · มาสาย ' + r.late_count + ' ครั้ง (' + r.late_total + ' นาที) · ขาดงาน ' + r.absent + ' วัน');
    if (r.score != null) L.push('คะแนนวินัยคงเหลือ ' + r.score + '/' + r.score_full + (r.band_label ? (' · ' + r.band_label) : ''));
    if (r.tasks) L.push('งานในกะ ' + r.tasks + ' รายการ · ถูกตีกลับ ' + r.tasks_back + ' รายการ');
    if ((r.acts || []).length) {
      L.push('');
      L.push('ประวัติการตักเตือนในช่วงทดลองงาน');
      r.acts.forEach(a => L.push('• ' + a.at + ' ' + a.name + (a.reason ? (' : ' + a.reason) : '')));
    }
    L.push('');
    L.push('การกดรับทราบนี้เป็นการยืนยันว่าได้รับทราบข้อมูลข้างต้นแล้วเท่านั้น');
    L.push('ไม่ถือเป็นการยอมรับผลการประเมิน และไม่ถือเป็นการตกลงเลิกสัญญาจ้าง');
    L.push('หากมีข้อเท็จจริงเพิ่มเติม สามารถชี้แจงได้ในการเข้าพบกับฝ่ายบุคคล');
    return L.join('\n');
  }

  async function hrEmpSummary(p, auth) {
    p = p || {};
    if (!p.emp_id) return { ok: false, error: 'ไม่ระบุพนักงาน' };
    // ★ 8 พ.ย. 69 — ผจก. เปิดสรุปได้เฉพาะพนักงานสาขาตัวเอง (กันการยิง emp_id ข้ามสาขาเข้ามาตรง ๆ)
    const _actor = await _termActor(auth);
    if (_actor.role === 'invalid') return { ok: false, error: 'รหัส ผจก. หรือ PIN ไม่ถูกต้อง' };
    if (_actor.role === 'mgr') {
      const { data: tgt } = await sb().from('employees').select('branch_id').eq('emp_id', p.emp_id).maybeSingle();
      if (!tgt) return { ok: false, error: 'ไม่พบพนักงาน' };
      if (String(tgt.branch_id || '') !== String(_actor.branch_id)) {
        return { ok: false, error: 'ดูได้เฉพาะพนักงานสาขาตัวเอง' };
      }
    }
    const today = bkkToday();
    let start, end, rangeLabel;
    if (p.cycle === 'current' || p.cycle === 'previous') {
      const c = cycleRange(p.cycle); start = c.start; end = c.end;
      rangeLabel = (p.cycle === 'previous' ? 'รอบก่อนหน้า' : 'รอบปัจจุบัน') + ' (' + start + ' ถึง ' + end + ')';
    } else {
      start = p.start || cycleRange('current').start;
      end = p.end || today;
      rangeLabel = start + ' ถึง ' + end;
    }
    const endEff = end < today ? end : today;
    const [empR, brR, shR, attR, schR, lvR, taR, staR, stR, dvR,
           revR, fixR, ctrlR, leadR, gdR, qaR, shcR, shaR, hoR, mtR] = await Promise.all([
      sb().from('employees').select('emp_id,name,nickname,branch_id,weekly_off,start_date,end_date,is_manager,default_shift,photo_url,phone,position').eq('emp_id', p.emp_id).maybeSingle(),
      sb().from('branches').select('branch_id,name'),
      sb().from('shifts').select('shift_id,name,day_value,start_time,end_time'),
      sb().from('attendance').select('work_date,check_in,check_out,late_min,ot_hours,status,day_value,shift_id,early_out_min,extend_until' + _LEG).eq('emp_id', p.emp_id).gte('work_date', start).lte('work_date', endEff),
      sb().from('schedules').select('work_date,shift_id,note').eq('emp_id', p.emp_id).gte('work_date', start).lte('work_date', endEff),   // ★ note ไว้กรองเวรเฉพาะกิจ
      sb().from('leaves').select('start_date,end_date,type,status').eq('emp_id', p.emp_id).eq('status', 'approved').lte('start_date', end).gte('end_date', start),
      // งานในกะของตัวเอง
      sb().from('task_assignments').select('id,work_date,shift_id,title,status,sent_back_count,review_note,reviewer,submitted_at,needs_mgr,checked_by_name,mgr_result,fix_emp,fix_done_at').eq('emp_id', p.emp_id).gte('work_date', start).lte('work_date', end),
      sb().from('special_task_assignees').select('task_id,status,submitted_at').eq('emp_id', p.emp_id),
      sb().from('special_tasks').select('*'),
      sb().from('disc_actions').select('*').eq('emp_id', p.emp_id).order('performed_at', { ascending: false }),
      // ★ งานที่ "เขาเป็นผู้ตรวจ" ให้ผลัดก่อนหน้า (คุณภาพการตรวจ)
      sb().from('task_assignments').select('id,work_date,shift_id,title,emp_name,status,mgr_result,mgr_checked_at,checked_at,fix_emp').eq('checked_by_emp', p.emp_id).gte('work_date', start).lte('work_date', end),
      // ★ งานแก้ที่ตกเป็นความรับผิดชอบของเขา
      sb().from('task_assignments').select('id,work_date,title,emp_name,fix_assigned_at,fix_done_at,status').eq('fix_emp', p.emp_id).gte('work_date', start).lte('work_date', end),
      // ★ ผู้คุมผลัด · หัวหน้าผลัด
      sb().from('shift_controllers').select('work_date,branch_id').eq('emp_id', p.emp_id).gte('work_date', start).lte('work_date', end),
      sb().from('shift_leads').select('work_date,shift_id,branch_id').eq('emp_id', p.emp_id).gte('work_date', start).lte('work_date', end),
      // ★ รับสินค้า (คนคีย์เก็บใน done_by) · QA · เชลฟ์
      sb().from('goods_receipts').select('id,work_date,ref_no,crates_in,crates_return,return_expected,diff,warehouse_name').eq('done_by', p.emp_id).gte('work_date', start).lte('work_date', end),
      sb().from('qa_items').select('id,status,expiry_date,created_at').eq('emp_id', p.emp_id).gte('created_at', start).lte('created_at', end + 'T23:59:59'),
      sb().from('shelf_checks').select('id,shelf_id,check_date,status,sent_back_count').eq('emp_id', p.emp_id).gte('check_date', start).lte('check_date', end),
      sb().from('shelf_assignments').select('id,shelf_id,month').eq('emp_id', p.emp_id),
      // ★ รับส่งผลัด · งานที่ ผจก. มอบให้เขาโดยตรง
      sb().from('handovers').select('id,work_date,shift_id,status,from_emp_id,to_emp_id,receiver_note').or('from_emp_id.eq.' + p.emp_id + ',to_emp_id.eq.' + p.emp_id).gte('work_date', start).lte('work_date', end),
      sb().from('mgr_tasks').select('id,title,status,due_date,emp_submitted_at,done_at,created_at').eq('assignee_emp', p.emp_id),
    ]);
    if (empR.error) throw empR.error;
    if (!empR.data) return { ok: false, error: 'ไม่พบพนักงาน' };
    const emp = empR.data;
    const brName = {}; (brR.data || []).forEach(b => { brName[b.branch_id] = b.name; });
    const shName = {}; (shR.data || []).forEach(s => { shName[s.shift_id] = s.name; });
    // ★ ถ่วงน้ำหนักครึ่งวัน (day_value) ให้ตรงกับหน้าวินัย — เดิมหน้านี้นับเป็นวันเต็มหมด
    const dvMap = {}; (shR.data || []).forEach(s => { dvMap[s.shift_id] = s.day_value != null ? Number(s.day_value) : 1; });
    const dvOf = sid => (dvMap[sid] != null ? dvMap[sid] : 1);
    const att = attR.data || [], leaves = lvR.data || [];
    const onLeave = d => leaves.some(l => d >= l.start_date && d <= (l.end_date || l.start_date));
    const workedSet = new Set(att.filter(a => a.check_in).map(a => a.work_date));
    const late = att.filter(a => a.check_in && a.late_min > 0);   // ★ 21 ก.ย. 69 — เฉพาะแถวที่สแกนจริง (ฐานเดียวกับหน้าคะแนน)
    // ★ 22 ต.ค. 69 — สาย/OT ของกะที่สองนับด้วย (ควบกะแบบเว้นช่วง)
    const late2 = att.filter(a => a.check_in2 && a.late_min2 > 0);
    const late_count = late.length + late2.length;
    const late_total = late.reduce((s, a) => s + (a.late_min || 0), 0) + late2.reduce((s, a) => s + (a.late_min2 || 0), 0);
    const otWhole = await getSettingBool('ot_whole_day');
    const ot_hours = Math.round(att.reduce((s, a) => s + otAdj(a.ot_hours, otWhole) + otAdj(a.ot_hours2, otWhole), 0) * 10) / 10;
    // ออกก่อนเวลา (เกินเวลาผ่อนผัน) — เดิมเอกสารนี้ไม่มีเลย
    const earlyGrace = await getSettingNum('early_out_grace_min', 10);
    const earlyRows = att.filter(a => a.early_out_min != null && a.early_out_min > earlyGrace);
    const early_out_count = earlyRows.length;
    const early_out_hours = Math.round((earlyRows.reduce((s, a) => s + (a.early_out_min || 0), 0) / 60) * 10) / 10;

    // ★ 20 ก.ย. 69 — ตัดเวร "เพิ่มเข้ากะเฉพาะกิจ" ที่ไม่มีคนมาลงเวลาออก (ดูคำอธิบายหัวไฟล์)
    const _eRow = empR.data || {};
    const _schOkES = (schR.data || []).filter(s => s.shift_id && !(s.note === ADHOC_SCHED_NOTE && !workedSet.has(s.work_date)));
    const schMap = {}; _schOkES.forEach(s => { schMap[s.work_date] = s.shift_id; });
    // ★ 21 ก.ย. 69 — ไม่นับเวรนอกช่วงการเป็นพนักงาน (เหมือนหน้าวินัย/คะแนน)
    const pastSched = Object.keys(schMap).filter(d => d < today
      && (!_eRow.start_date || d >= _eRow.start_date) && (!_eRow.end_date || d <= _eRow.end_date));
    // ★ ใช้ฐานเดียวกับหน้าวินัยเป๊ะ ๆ: มาทำงาน = ทุกวันที่มี check_in (รวมวันที่ไม่ได้จัดเวร เช่น ไปช่วยสาขาอื่น)
    const attDV = {}; att.forEach(a => { if (a.check_in) attDV[a.work_date] = (attDV[a.work_date] || 0) + (a.day_value != null ? Number(a.day_value) : (dvOf(a.shift_id) + (a.check_in2 ? dvOf(a.shift_id2) : 0))); });   // ควบกะ: บวกทุกกะในวัน (รวมกะที่สองในแถวเดียวกัน)
    const days_should = Math.round(pastSched.reduce((s, d) => s + dvOf(schMap[d]), 0) * 10) / 10;
    // ★ 21 ก.ย. 69 — วันทำงานกติกาเดียวกับเงินเดือน (รวมเครดิตควบกะ)
    const days_worked = workDaysFor(att, _schOkES, dvOf, shiftHoursMap(shR.data), !!_eRow.is_manager).total;
    const absentDays = pastSched.filter(d => !workedSet.has(d) && !onLeave(d)).sort();
    const absent = Math.round(absentDays.reduce((s, d) => s + dvOf(schMap[d]), 0) * 10) / 10;
    let leave_days = 0;
    leaves.forEach(l => { const s = l.start_date < start ? start : l.start_date; const e = (l.end_date || l.start_date) > end ? end : (l.end_date || l.start_date); if (s <= e) leave_days += Math.round((new Date(e + 'T00:00:00') - new Date(s + 'T00:00:00')) / 86400000) + 1; });

    // ★ 21 ก.ย. 69 — ระดับวินัยในเอกสารนี้ = เฉพาะที่ HR ออกเอกสารไปแล้วเท่านั้น
    //   เดิมใช้แบนด์คะแนน → รายงานที่พิมพ์ส่งให้พนักงานขึ้นว่า "ตักเตือนด้วยวาจา" ทั้งที่ไม่เคยออกใบจริง
    //   คะแนน/แบนด์ ยังแสดงในช่อง score ต่างหาก แต่เป็นเรื่อง "เบี้ยวินัย" คนละส่วนกัน
    const scAll = await hrScoreGet(p.cycle === 'previous' ? 'previous' : 'current', (p.cycle === 'current' || p.cycle === 'previous') ? null : { start, end });
    const me = (scAll.employees || []).find(x => String(x.emp_id) === String(p.emp_id)) || {};
    let lv = { level: 0, level_name: 'ไม่มีการดำเนินการทางวินัย', level_color: '#16a34a', issued: false };
    // ประวัติการดำเนินการทางวินัย (ตักเตือนวาจา / ลายลักษณ์อักษร / ใบเตือน) — หลักฐานประกอบเอกสาร
    const ACT_LABEL = { verbal: 'ตักเตือนด้วยวาจา', written: 'ตักเตือนลายลักษณ์อักษร', warning: 'ออกใบเตือน', coaching: 'คุยปรับพฤติกรรม', note: 'บันทึกเพิ่มเติม' };
    // ★ ใบเตือนที่ถูก "ลบ" หรือ "ยกเลิก" ต้องไม่ค้างอยู่ในประวัติ
    //   (แถวใน disc_actions ผูกกับ warning_id — ถ้าใบหายไปแล้วต้องไม่แสดง)
    const { data: wAll } = await sb().from('warnings').select('warning_id,status').eq('emp_id', p.emp_id);
    // ★ 24 พ.ย. 69 — ประวัติรางวัลพนักงานดีเด่นของคนนี้ (ทุกรอบที่เคยได้ ไม่ใช่เฉพาะรอบนี้)
    //   ของเดิมหน้าสรุปรู้เรื่องรางวัลจาก EC_DATA (ผลของหน้าบัตร) เท่านั้น — ถ้ายังไม่เคยเปิดแท็บบัตร
    //   ป้ายรางวัลจะไม่ขึ้นเลย และต่อให้ขึ้น ก็เห็นแค่รอบเดียว ไม่ใช่ประวัติ
    //   ดึงที่นี่ทีเดียวจบ · ยังไม่ได้รัน star_awards.sql ก็คืนลิสต์ว่าง ไม่ทำให้สรุปพัง
    let star_history = [];
    try {
      const { data: stH, error: stE } = await sb().from('star_awards')
        .select('cycle,branch_id,amount,rank_score,reasons,note,awarded_by,awarded_at')
        .eq('emp_id', p.emp_id).order('cycle', { ascending: false }).limit(36);
      if (!stE) star_history = (stH || []).map(s => Object.assign({}, s, {
        // รอบนี้ = รอบที่กำลังดูอยู่หรือเปล่า (ใช้ติดป้ายบนหัวเอกสาร)
        in_range: String(s.cycle || '') === String(end).slice(0, 7),
      // เรียงซ้ำฝั่งนี้ด้วย ไม่ฝากลำดับไว้กับฐานข้อมูลอย่างเดียว — เอกสารต้องเรียงล่าสุดขึ้นก่อนเสมอ
      })).sort((a, b) => String(b.cycle || '').localeCompare(String(a.cycle || '')));
    } catch (_e) { /* ไม่มีตาราง star_awards ก็ข้ามไป */ }
    const liveWarn = new Set((wAll || []).filter(w => w.status !== 'cancelled').map(w => String(w.warning_id)));
    const disc_history = (dvR.data || [])
      .filter(a => a.status !== 'cancelled')                                  // การดำเนินการที่ถูกยกเลิก
      .filter(a => !a.warning_id || liveWarn.has(String(a.warning_id)))       // ใบเตือนถูกลบ/ยกเลิกไปแล้ว
      .map(a => ({
        at: a.performed_at, type: a.action_type, label: ACT_LABEL[a.action_type] || a.action_type,
        reason: a.reason, detail: a.detail, by: a.performed_by, role: a.performed_role,
        warning_id: a.warning_id, ack_at: a.ack_at, need_ack: a.need_ack, in_range: (String(a.performed_at || '').slice(0, 10) >= start && String(a.performed_at || '').slice(0, 10) <= end),
      }));
    // ★ ระดับวินัย = ขั้นสูงสุดที่ HR ออกเอกสารจริง (บันไดวินัยเดิม วาจา → ลายลักษณ์อักษร → ใบเตือน)
    {
      const _STEP_LV = { verbal: 1, written: 2, warning: 3 };
      const _live = disc_history.filter(h => _STEP_LV[h.type]);
      if (_live.length) {
        const _warnN = _live.filter(h => h.type === 'warning').length;
        let _top = _live.reduce((m, h) => Math.max(m, _STEP_LV[h.type]), 0);
        let _nm, _cl;
        if (_top >= 3) { _nm = 'ใบเตือน' + (_warnN > 1 ? (' ครั้งที่ ' + _warnN) : ''); _cl = _warnN > 1 ? '#b91c1c' : '#ea580c'; if (_warnN > 1) _top = 4; }
        else if (_top === 2) { _nm = 'ตักเตือนเป็นลายลักษณ์อักษร'; _cl = '#d97706'; }
        else { _nm = 'ตักเตือนด้วยวาจา'; _cl = '#ca8a04'; }
        lv = { level: _top, level_name: _nm, level_color: _cl, issued: true };
      }
    }
    // งานที่ได้รับมอบหมาย (task_assignments)
    const tasks = taR.data || [];
    const tCount = st => tasks.filter(t => t.status === st).length;
    const t_total = tasks.length, t_approved = tCount('approved'), t_submitted = tCount('submitted'), t_todo = tCount('todo'), t_sentback = tCount('sent_back');
    const sent_back_total = tasks.reduce((s, t) => s + (t.sent_back_count || 0), 0);
    const pass_rate = t_total ? Math.round(t_approved / t_total * 100) : 0;
    // งานพิเศษ (กรองตามวันที่สร้างงานในช่วง; ถ้าไม่มีวันที่ = รวมไว้)
    const stById = {}; (stR.data || []).forEach(t => { stById[t.id] = t; });
    const spRows = (staR.data || []).map(a => ({ status: a.status, task: stById[a.task_id] })).filter(a => {
      if (!a.task) return false; const cd = String(a.task.created_at || '').slice(0, 10);
      return !cd || (cd >= start && cd <= end);
    });
    const sp_total = spRows.length, sp_approved = spRows.filter(a => a.status === 'approved').length,
      sp_submitted = spRows.filter(a => a.status === 'submitted').length, sp_open = spRows.filter(a => a.status === 'todo' || a.status === 'sent_back').length;
    const sentBackTasks = tasks.filter(t => (t.sent_back_count || 0) > 0 || t.status === 'sent_back')
      .map(t => ({ date: t.work_date, shift: shName[t.shift_id] || t.shift_id || '-', title: t.title, note: t.review_note || '', count: t.sent_back_count || 0, status: t.status, reviewer: t.reviewer || '' }))
      .sort((a, b) => a.date < b.date ? -1 : 1);

    // ================= ผลงานรอบด้าน (ใช้ประเมิน + ให้นิดาวิเคราะห์) =================
    const shEnd = {}; (shR.data || []).forEach(s => { shEnd[s.shift_id] = String(s.end_time || '').slice(0, 5); });
    const shStart = {}; (shR.data || []).forEach(s => { shStart[s.shift_id] = String(s.start_time || '').slice(0, 5); });
    const hm2m = hm => { const q = String(hm || '').split(':'); return (parseInt(q[0]) || 0) * 60 + (parseInt(q[1]) || 0); };
    const addD = (s, n) => { const x = new Date(s + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };

    // ---- ส่งงานช้า: ส่งหลังหมดกะ (รองรับกะข้ามคืน) ----
    let t_late_submit = 0; const lateSubmitList = [];
    tasks.forEach(t => {
      if (!t.submitted_at || !t.shift_id) return;
      const en = shEnd[t.shift_id], st = shStart[t.shift_id];
      if (!en) return;
      const overnight = !!st && en <= st;
      const dueDate = overnight ? addD(t.work_date, 1) : t.work_date;
      const dueMs = new Date(dueDate + 'T' + en + ':00+07:00').getTime();
      if (new Date(t.submitted_at).getTime() > dueMs) {
        t_late_submit++;
        lateSubmitList.push({ date: t.work_date, title: t.title, shift: shName[t.shift_id] || t.shift_id });
      }
    });

    // ---- คุณภาพการตรวจงานผลัดก่อนหน้า ----
    const reviewed = revR.data || [];
    const rv_total = reviewed.length;
    // งานที่เขาตรวจผ่าน แล้ว ผจก. ตีกลับทีหลัง = ตรวจไม่ละเอียด
    const rv_missed = reviewed.filter(t => t.mgr_result === 'sent_back' || String(t.fix_emp || '') === String(p.emp_id)).length;
    const rv_accuracy = rv_total ? Math.round((rv_total - rv_missed) * 100 / rv_total) : null;

    // ---- งานแก้ที่ตกเป็นความรับผิดชอบของเขา ----
    const fixes = fixR.data || [];
    const fx_total = fixes.length;
    const fx_done = fixes.filter(t => !!t.fix_done_at).length;
    const fx_open = fx_total - fx_done;

    // ---- ผู้คุมผลัด / หัวหน้าผลัด ----
    const ctrl_days = (ctrlR.data || []).length;
    const lead_days = (leadR.data || []).length;

    // ---- รับสินค้า (ความแม่นยำการคีย์: ส่วนต่างลัง ≠ 0 = ผิดพลาด) ----
    const gds = gdR.data || [];
    const gd_total = gds.length;
    const gd_diff = gds.filter(g => Number(g.diff || 0) !== 0).length;
    const gd_accuracy = gd_total ? Math.round((gd_total - gd_diff) * 100 / gd_total) : null;

    // ---- QA / เชลฟ์ ----
    const qas = qaR.data || [];
    const qa_total = qas.length, qa_removed = qas.filter(q => q.status === 'removed').length;
    const shc = shcR.data || [];
    const sh_checks = shc.length;
    const sh_sentback = shc.filter(c => c.status === 'sent_back' || (c.sent_back_count || 0) > 0).length;
    const cycMonths = [...new Set([start.slice(0, 7), end.slice(0, 7)])];
    const sh_assigned = (shaR.data || []).filter(a => cycMonths.includes(a.month)).length;

    // ---- รับส่งผลัด ----
    const hos = hoR.data || [];
    const ho_sent = hos.filter(h => String(h.from_emp_id || '') === String(p.emp_id)).length;
    const ho_received = hos.filter(h => String(h.to_emp_id || '') === String(p.emp_id) && h.status === 'received').length;
    const ho_problem = hos.filter(h => (h.status === 'no_handover' || h.status === 'rejected') && String(h.from_emp_id || '') === String(p.emp_id)).length;

    // ---- งานที่ ผจก. มอบให้โดยตรง ----
    const mts = (mtR.data || []).filter(t => {
      const d = String(t.created_at || '').slice(0, 10);
      return !d || (d >= start && d <= end);
    });
    const mt_total = mts.length;
    const mt_done = mts.filter(t => t.status === 'done' || !!t.emp_submitted_at).length;
    const mt_overdue = mts.filter(t => t.due_date && !t.emp_submitted_at && t.status !== 'done' && t.due_date < today).length;

    // ---- ทำงานเกินกำหนด (ควบกะ) ----
    const extend_count = att.filter(a => !!a.extend_until).length;

    const performance = {
      tasks: { total: t_total, approved: t_approved, submitted: t_submitted, todo: t_todo, sent_back: t_sentback, sent_back_total, pass_rate, late_submit: t_late_submit },
      review: { total: rv_total, missed: rv_missed, accuracy: rv_accuracy },
      fixes: { total: fx_total, done: fx_done, open: fx_open },
      duty: { controller_days: ctrl_days, leader_days: lead_days, extend_shift: extend_count, ot_hours },
      goods: { total: gd_total, diff_count: gd_diff, accuracy: gd_accuracy },
      qa: { total: qa_total, removed: qa_removed },
      shelf: { assigned: sh_assigned, checks: sh_checks, sent_back: sh_sentback },
      handover: { sent: ho_sent, received: ho_received, problem: ho_problem },
      mgr_tasks: { total: mt_total, done: mt_done, overdue: mt_overdue },
      special: { total: sp_total, approved: sp_approved, submitted: sp_submitted, open: sp_open },
    };
    // ============================================================
    // ★ 23 ก.ย. 69 — บทวิเคราะห์รายบุคคล (6 ด้าน · เทียบเพื่อน · แนวโน้ม · รูปแบบพฤติกรรม · ข้อเสนอ)
    //   ใช้ข้อมูลที่มีจริงในระบบเท่านั้น · ด้านที่ไม่มีข้อมูลคืน null (ไม่ใช่ 0) เพื่อไม่ให้คะแนนเพี้ยน
    // ============================================================
    const _an = await _empAnalysis({
      emp, p, start, end, endEff, today, att, late, late_count, late_total,
      days_should, days_worked, absent, absentDays, leave_days, schMap, pastSched, workedSet, onLeave,
      tasks, t_total, t_sentback, sent_back_total, ctrl_days, lead_days, gd_total, qa_total,
      sh_checks, sp_total, mt_total, disc_history, scAll, me, shName, dvOf,
    });

    return {
      ok: true,
      analysis: _an,
      emp: { emp_id: emp.emp_id, name: emp.name, nickname: emp.nickname || '', branch_id: emp.branch_id || '', branch_name: brName[emp.branch_id] || emp.branch_id || '—', start_date: emp.start_date || '', shift_name: emp.default_shift ? (shName[emp.default_shift] || emp.default_shift) : '', photo_url: emp.photo_url || '', phone: emp.phone || '', position: emp.position || '', is_manager: emp.is_manager === true },
      range: { start, end, label: rangeLabel, generated: new Date().toISOString() },
      attendance: { days_should, days_worked, absent, late_count, late_total, leave_days, ot_hours, early_out_count, early_out_hours },
      score: {
        score: me.score != null ? me.score : null,
        start: me.start != null ? me.start : null,
        total_deduct: me.total_deduct != null ? me.total_deduct : null,
        band_label: me.band_label || '',
        band_color: me.band_color || '#475569',
        bonus: me.bonus || 0,
        // ★ ป้ายแจ้งเตือน HR เท่านั้น — ไม่ใช่คำสั่งให้ระบบออกใบ และไม่พิมพ์ในเอกสารที่ให้พนักงาน
        action_needed: me.action_type || null,
        action_needed_label: me.action_type ? ('HR ควรพิจารณา: ' + (ACT_LABEL[me.action_type] || '')) : '',
        action_needed_internal: true,
        items: me.items || [],
      },
      discipline: { level: lv.level, level_name: lv.level_name, level_color: lv.level_color, issued: !!lv.issued },
      disc_history,
      star_history,
      tasks: { total: t_total, approved: t_approved, submitted: t_submitted, todo: t_todo, sent_back: t_sentback, sent_back_total, pass_rate },
      special: { total: sp_total, approved: sp_approved, submitted: sp_submitted, open: sp_open },
      performance,
      details: {
        late: late.map(a => ({ date: a.work_date, min: a.late_min })).sort((x, y) => x.date < y.date ? -1 : 1),
        absent: absentDays,
        early_out: earlyRows.map(a => ({ date: a.work_date, min: a.early_out_min })).sort((x, y) => x.date < y.date ? -1 : 1),
        sent_back_tasks: sentBackTasks,
        late_submit_tasks: lateSubmitList,
        review_missed: reviewed.filter(t => t.mgr_result === 'sent_back' || String(t.fix_emp || '') === String(p.emp_id))
          .map(t => ({ date: t.work_date, title: t.title, owner: t.emp_name || '' })),
        goods_diff: gds.filter(g => Number(g.diff || 0) !== 0)
          .map(g => ({ date: g.work_date, ref_no: g.ref_no, diff: g.diff, warehouse: g.warehouse_name || '' })),
      },
    };
  }

  // ============================================================
  // ANALYTICS — วิเคราะห์เชิงลึก (รวมวินัย + ความรับผิดชอบงาน ทุกคน/ทุกสาขา)
  //   คืน: kpis, series(รายวัน), branches(เทียบสาขา), rows(สกอร์บอร์ดรายคน)
  //   f = { start, end, branch, cycle }
  // ============================================================
  // ★ 23 ก.ย. 2569 — PostgREST คืนได้สูงสุด 1,000 แถวต่อครั้ง
  //   เคสจริง: หน้าวิเคราะห์นับงานในกะได้ 997 จาก 2,937 งาน แล้วขึ้น "997/997 ผ่าน 100%"
  //   ต้องไล่ดึงทีละหน้าจนหมด ไม่งั้นตัวเลขทุกอย่างที่นับจากงานจะผิดหมด
  async function fetchPaged(build, pageSize) {
    const SZ = pageSize || 1000; const out = [];
    for (let from = 0; from < 100000; from += SZ) {
      const { data, error } = await build().range(from, from + SZ - 1);
      if (error) throw error;
      const rows = data || []; out.push(...rows);
      if (rows.length < SZ) break;
    }
    return out;
  }
  // ★ 19 พ.ย. 69 — รูปแบบการมาสาย: แยกให้ออกว่าเป็น "ปัญหาของคน" หรือ "ปัญหาของผลัด"
  //   ของจริงที่เจอ: สาย 31% ของการลงเวลาทั้งหมด · ผลัดเช้าสาย 44% ขณะที่บ่าย/ดึกราว 24%
  //   ถ้าดูรายคนเฉย ๆ คนกะเช้าจะดูแย่กว่าทุกคนทั้งที่อาจเป็นเรื่องของผลัดเอง (รอบรถ/เวลาเปิดร้าน)
  //   จึงเทียบคนกับ "ค่ากลางของผลัดที่เขาเข้าจริง" ถ่วงน้ำหนักตามสัดส่วนกะที่เขาทำ
  async function hrLatePattern(p) {
    p = p || {};
    const start = p.start, end = p.end;
    if (!start || !end) return { ok: false, error: 'ระบุช่วงวันที่' };
    const br = String(p.branch_id || p.branch || '');
    const qAtt = () => { let x = sb().from('attendance')
      .select('emp_id,work_date,shift_id,branch_id,check_in,late_min')
      .not('check_in', 'is', null).gte('work_date', start).lte('work_date', end).order('id');
      if (br) x = x.eq('branch_id', br); return x; };
    const [att, shR, empR] = await Promise.all([
      fetchPaged(qAtt),
      sb().from('shifts').select('shift_id,name,main_shift'),
      sb().from('employees').select('emp_id,name,nickname,branch_id,active'),
    ]);
    const shNm = {}, grpOf = {};
    (shR.data || []).forEach(s => { shNm[s.shift_id] = s.name || s.shift_id; grpOf[s.shift_id] = s.main_shift || s.shift_id; });
    const emp = {}; (empR.data || []).forEach(e => { emp[e.emp_id] = e; });

    const rows = att.filter(a => a.late_min != null).map(a => ({
      emp_id: String(a.emp_id), date: a.work_date, raw: a.shift_id || '',
      grp: grpOf[a.shift_id] || a.shift_id || '—', late: (+a.late_min || 0),
    }));
    const _med = arr => { if (!arr.length) return null; const s = arr.slice().sort((x, y) => x - y); return s[s.length >> 1]; };
    const pc = (l, n) => n ? Math.round(l / n * 1000) / 10 : null;

    // ---- รายผลัด (ใช้เป็นฐานเทียบ) ----
    const S = {};
    rows.forEach(r => { const o = S[r.grp] || (S[r.grp] = { n: 0, late: 0, mins: [] });
      o.n++; if (r.late > 0) { o.late++; o.mins.push(r.late); } });
    const by_shift = Object.entries(S).map(([k, o]) => ({ shift: k, name: shNm[k] || k,
      n: o.n, late: o.late, pct: pc(o.late, o.n), med_min: _med(o.mins) }))
      .sort((a, b) => (b.pct || 0) - (a.pct || 0));
    const basePct = {}; by_shift.forEach(s => { basePct[s.shift] = s.pct || 0; });

    // ---- รายวันในสัปดาห์ ----
    const TH_D = ['อาทิตย์', 'จันทร์', 'อังคาร', 'พุธ', 'พฤหัสฯ', 'ศุกร์', 'เสาร์'];
    const D = {};
    rows.forEach(r => { const i = new Date(r.date + 'T00:00:00Z').getUTCDay();
      const o = D[i] || (D[i] = { n: 0, late: 0 }); o.n++; if (r.late > 0) o.late++; });
    const by_dow = Object.entries(D).map(([i, o]) => ({ dow: +i, name: TH_D[+i], n: o.n, late: o.late, pct: pc(o.late, o.n) }))
      .sort((a, b) => a.dow - b.dow);

    // ---- วันแรกหลังหยุด (ไม่ได้ลงเวลาเมื่อวาน) ----
    const seen = {}; rows.forEach(r => { (seen[r.emp_id] = seen[r.emp_id] || new Set()).add(r.date); });
    const back = { n: 0, late: 0 }, cont = { n: 0, late: 0 };
    rows.forEach(r => { const y = _addDaysIso(r.date, -1);
      const t = (seen[r.emp_id] && seen[r.emp_id].has(y)) ? cont : back;
      t.n++; if (r.late > 0) t.late++; });

    // ---- รายคน เทียบกับผลัดที่ตัวเองเข้าจริง ----
    const P = {};
    rows.forEach(r => { const o = P[r.emp_id] || (P[r.emp_id] = { n: 0, late: 0, mins: [], mix: {} });
      o.n++; o.mix[r.grp] = (o.mix[r.grp] || 0) + 1; if (r.late > 0) { o.late++; o.mins.push(r.late); } });
    const MIN_N = Math.max(5, Number(p.min_shifts) || 10);
    const people = Object.entries(P).map(([id, o]) => {
      const e = emp[id] || {};
      let exp = 0; Object.entries(o.mix).forEach(([g, c]) => { exp += (basePct[g] || 0) * c; });
      exp = o.n ? exp / o.n : 0;                           // % สายที่ "ควรเป็น" ถ้าเขาสายเท่าค่ากลางของผลัดที่เขาเข้า
      const pct = pc(o.late, o.n);
      return { emp_id: id, name: e.nickname || e.name || id, branch_id: e.branch_id || '',
        active: e.active !== false, n: o.n, late: o.late, pct, med_min: _med(o.mins),
        expected_pct: Math.round(exp * 10) / 10,
        idx: (exp > 0 && pct != null) ? Math.round(pct / exp * 100) : null,
        // ★ "สายเกินเพื่อนในผลัดเดียวกันกี่ครั้ง" — ใช้เรียงลำดับแทนดัชนีล้วน
        //   ดัชนีล้วนจะดันคนที่สาย 30% ในผลัดที่ปกติไม่สาย ขึ้นเหนือคนที่สาย 90%
        //   ซึ่งผิดจากความจริงที่ว่าคนสาย 90% คือคนที่ต้องคุยด้วยก่อน
        excess: Math.round((o.late - (exp / 100) * o.n) * 10) / 10,
        shift_mix: Object.entries(o.mix).sort((a, b) => b[1] - a[1])
          .map(([g, c]) => (shNm[g] || g) + ' ' + c) };
    }).filter(x => x.n >= MIN_N).sort((a, b) => (b.excess - a.excess) || ((b.idx || 0) - (a.idx || 0)));

    const lateAll = rows.filter(r => r.late > 0);
    return { ok: true, start, end, branch_id: br, min_shifts: MIN_N,
      overall: { checkins: rows.length, late: lateAll.length, pct: pc(lateAll.length, rows.length),
        med_min: _med(lateAll.map(r => r.late)), lost_min: lateAll.reduce((s, r) => s + r.late, 0) },
      by_shift, by_dow, people,
      after_off: { back_n: back.n, back_pct: pc(back.late, back.n), cont_n: cont.n, cont_pct: pc(cont.late, cont.n) } };
  }
  function _addDaysIso(d, n) { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); }

  // ★ 19 พ.ย. 69 — ตัวชี้วัดงานในกะแบบใหม่: "ใช้เวลาเท่าไรกว่าจะส่ง" ไม่ใช่ "ผ่าน/ไม่ผ่าน"
  //   ของจริง: 90 วันล่าสุด 24,549 งาน ผ่าน 99.6% — ผลตรวจจึงแยกคนไม่ออกเลย
  //   แต่เวลาที่ใช้กระจายตัวจริง (งานความสะอาด 3-4 ชม. · งานสั่งของ/QA 9-10 ชม.)
  //   เทียบกับ "ค่ากลางของงานชิ้นนั้นในผลัดนั้น" เสมอ — ไม่เอางานถูพื้นไปเทียบกับงานสั่งของ
  async function hrTaskSpeed(p) {
    p = p || {};
    const start = p.start, end = p.end;
    if (!start || !end) return { ok: false, error: 'ระบุช่วงวันที่' };
    const br = String(p.branch_id || p.branch || '');
    const qT = () => { let x = sb().from('task_assignments')
      .select('work_date,shift_id,emp_id,emp_name,branch_id,task_def_id,title,status,sent_back_count,created_at,submitted_at')
      .gte('work_date', start).lte('work_date', end).order('id');
      if (br) x = x.eq('branch_id', br); return x; };
    const [all, shR, tdR] = await Promise.all([ fetchPaged(qT),
      sb().from('shifts').select('shift_id,name,main_shift'),
      sb().from('task_defs').select('id,title,step') ]);
    const shNm = {}, grpOf = {};
    (shR.data || []).forEach(s => { shNm[s.shift_id] = s.name || s.shift_id; grpOf[s.shift_id] = s.main_shift || s.shift_id; });
    // ★ 19 พ.ย. 69 — task_defs.step = ลำดับขั้นในกะที่ตั้งไว้ตั้งแต่แรก
    //   (1 ประชุมผลัด/ลงเวลา · 3 ทำความสะอาด · 7 ปิดผลัด · 8 ส่งเอกสารสิ้นวัน · 9 ฝากธนาคาร)
    //   ของจริงเรียงตามเวลาจริงเป๊ะ: step1 0.7 ชม. → step7 4.9 → step8 7.5
    //   ถ้าไม่หารด้วยขั้น ตารางจะกลายเป็นแค่ "เรียงตาม step" แล้วไปกล่าวหางานสิ้นวันว่าถูกดอง
    const stepOf = {}, stepByTitle = {};
    (tdR.data || []).forEach(d => { if (d.step != null) { stepOf[d.id] = d.step; stepByTitle[d.title] = d.step; } });

    const MAXH = 24;
    const rows = [];
    all.forEach(a => {
      if (!a.created_at || !a.submitted_at) return;
      const h = (Date.parse(a.submitted_at) - Date.parse(a.created_at)) / 3600000;
      if (!(h >= 0 && h <= MAXH)) return;                 // งานที่เปิดค้างข้ามวัน/เวลาเพี้ยน ไม่เอามาคิด
      const g = grpOf[a.shift_id] || a.shift_id || '—';
      const t = a.title || '—';
      const st = (a.task_def_id != null && stepOf[a.task_def_id] != null) ? stepOf[a.task_def_id]
               : (stepByTitle[t] != null ? stepByTitle[t] : null);
      rows.push({ emp_id: String(a.emp_id), name: a.emp_name || a.emp_id, title: t,
        grp: g, step: st, h, back: (+a.sent_back_count || 0) });
    });
    const _med = arr => { if (!arr.length) return null; const s = arr.slice().sort((x, y) => x - y); return s[s.length >> 1]; };
    const r1h = v => v == null ? null : Math.round(v * 10) / 10;

    // ---- ค่ากลางของ "งานชิ้นนี้ ในผลัดนี้" = ฐานเทียบ ----
    const K = {};
    rows.forEach(r => { const k = r.title + '|' + r.grp; (K[k] || (K[k] = [])).push(r.h); });
    const base = {}; Object.keys(K).forEach(k => { if (K[k].length >= 5) base[k] = _med(K[k]); });

    // ---- ฐานของแต่ละ "ขั้นในกะ" × ผลัด ----
    //   งานปิดผลัด/ส่งเอกสารสิ้นวัน ช้าโดยธรรมชาติ ไม่ใช่ถูกดอง จึงต้องเทียบกับขั้นเดียวกันเท่านั้น
    const SB = {}, SBT = {}, SBK = {};
    rows.forEach(r => { if (r.step == null) return; const k = r.step + '|' + r.grp;
      (SB[k] || (SB[k] = [])).push(r.h); (SBT[k] || (SBT[k] = new Set())).add(r.title);
      ((SBK[k] || (SBK[k] = {}))[r.title] || (SBK[k][r.title] = [])).push(r.h); });
    // ขั้นที่มีงานชนิดเดียว เทียบกับใครไม่ได้ (ฐานจะกลายเป็นตัวมันเอง → ได้ 100 เสมอ ไร้ความหมาย)
    const okStep = k => SB[k].length >= 10 && SBT[k].size >= 2;
    // ฐาน = ค่ากลางของ "ค่ากลางรายงาน" ไม่ใช่ค่ากลางของทุกแถว
    //   ไม่งั้นงานที่มีจำนวนชิ้นเยอะจะลากฐานไปทั้งขั้น แล้วงานอื่นในขั้นเดียวกันเพี้ยนตาม
    const _med2 = a => { if (!a.length) return null; const s = a.slice().sort((x, y) => x - y);
      const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
    const stepBase = {}; Object.keys(SB).forEach(k => { if (!okStep(k)) return;
      stepBase[k] = _med2(Object.keys(SBK[k]).map(t => _med(SBK[k][t]))); });
    const steps = Object.keys(SB).filter(k => SB[k].length >= 10)
      .map(k => ({ step: +k.split('|')[0], shift: shNm[k.split('|')[1]] || k.split('|')[1],
        n: SB[k].length, kinds: SBT[k].size, med_hours: r1h(_med(SB[k])), comparable: okStep(k) }))
      .sort((a, b) => a.step - b.step || (b.n - a.n));

    // ---- รายงาน: งานที่ช้ากว่างาน "ขั้นเดียวกัน" ----
    const TT = {};
    rows.forEach(r => { const o = TT[r.title] || (TT[r.title] = { hs: [], back: 0, n: 0, step: r.step, rat: [] });
      o.hs.push(r.h); o.n++; if (r.back > 0) o.back++;
      if (o.step == null && r.step != null) o.step = r.step;
      const b = (r.step == null) ? null : stepBase[r.step + '|' + r.grp];
      if (b > 0) o.rat.push(r.h / b); });
    const tasks = Object.entries(TT).filter(([k, o]) => o.n >= 20)
      .map(([k, o]) => ({ title: k, n: o.n, step: o.step, med_hours: r1h(_med(o.hs)),
        step_med: (o.step == null) ? null : r1h(_med(Object.keys(stepBase)
          .filter(z => +z.split('|')[0] === o.step).map(z => stepBase[z]))),
        // ดัชนี 100 = ช้าพอ ๆ กับงานขั้นเดียวกันในผลัดเดียวกัน · เกิน 100 = ถูกดองจริง
        idx: o.rat.length ? Math.round((_med(o.rat) || 0) * 100) : null,
        back_pct: Math.round(o.back / o.n * 1000) / 10 }))
      .sort((a, b) => (b.idx == null ? -1 : b.idx) - (a.idx == null ? -1 : a.idx));

    // ---- รายคน: เทียบกับฐานของงานชิ้นเดียวกันในผลัดเดียวกัน ----
    const P = {};
    rows.forEach(r => { const b = base[r.title + '|' + r.grp]; if (!(b > 0)) return;
      const o = P[r.emp_id] || (P[r.emp_id] = { name: r.name, n: 0, ratio: [], hs: [], back: 0, shifts: {} });
      o.n++; o.ratio.push(r.h / b); o.hs.push(r.h); if (r.back > 0) o.back++;
      o.shifts[r.grp] = (o.shifts[r.grp] || 0) + 1; });
    const MIN_N = Math.max(10, Number(p.min_tasks) || 30);
    const people = Object.entries(P).map(([id, o]) => ({
      emp_id: id, name: o.name, n: o.n, med_hours: r1h(_med(o.hs)),
      idx: Math.round((_med(o.ratio) || 0) * 100),
      back_pct: Math.round(o.back / o.n * 1000) / 10,
      shift_mix: Object.entries(o.shifts).sort((a, b) => b[1] - a[1]).map(([g, c]) => (shNm[g] || g) + ' ' + c),
    })).filter(x => x.n >= MIN_N).sort((a, b) => b.idx - a.idx);

    const st = {}; all.forEach(a => { st[a.status || '—'] = (st[a.status || '—'] || 0) + 1; });
    const appr = (st.approved || 0), tot = all.length;
    return { ok: true, start, end, branch_id: br, min_tasks: MIN_N,
      scanned: tot, measured: rows.length, status: st,
      approve_pct: tot ? Math.round(appr / tot * 1000) / 10 : null,
      med_hours: r1h(_med(rows.map(r => r.h))),
      back_pct: rows.length ? Math.round(rows.filter(r => r.back > 0).length / rows.length * 1000) / 10 : null,
      no_step: rows.filter(r => r.step == null).length,
      steps, tasks, people };
  }

  async function hrAnalytics(f) {
    f = f || {};
    const today = bkkToday();
    let start, end, label;
    if (f.cycle === 'current' || f.cycle === 'previous') {
      const c = cycleRange(f.cycle); start = c.start; end = c.end;
      label = (f.cycle === 'previous' ? 'รอบก่อนหน้า' : 'รอบปัจจุบัน') + ' (' + start + ' – ' + end + ')';
    } else {
      start = f.start || cycleRange('current').start;
      end   = f.end   || today;
      label = start + ' – ' + end;
    }
    const endEff = end < today ? end : today;   // ตัดวันอนาคตออกจากการนับ ขาด/มา
    const branch = f.branch || '';

    // ★ กรองสาขา = กรองที่ "สาขาประจำของพนักงาน" เท่านั้น
    //   ห้ามกรอง attendance/schedules ด้วย branch_id ของแถว เพราะวันที่ไป "ทำแทนสาขาอื่น"
    //   แถวจะอยู่ที่สาขาปลายทาง → ถูกตัดทิ้ง ทำให้วันทำงานหาย/ตัวเลขเพี้ยน
    const qEmpBase = sb().from('employees').select('emp_id,name,nickname,branch_id,weekly_off,default_shift,start_date,end_date,is_manager').eq('active', true);
    const qEmp = branch ? qEmpBase.eq('branch_id', branch) : qEmpBase;
    const qAtt = () => sb().from('attendance').select('emp_id,work_date,check_in,check_out,late_min,ot_hours,branch_id,shift_id,day_value' + _LEG).gte('work_date', start).lte('work_date', endEff);
    const qSch = () => sb().from('schedules').select('emp_id,work_date,shift_id,branch_id,note').gte('work_date', start).lte('work_date', endEff);   // ★ note ไว้กรองเวรเฉพาะกิจ
    const qTask = () => sb().from('task_assignments').select('emp_id,status,sent_back_count,branch_id,reviewer,mgr_checked_at,work_date').gte('work_date', start).lte('work_date', end);
    const qShelf = sb().from('shelf_checks').select('emp_id,check_date,branch_id').gte('check_date', start).lte('check_date', end);
    const qHand = sb().from('handovers').select('from_emp_id,work_date,status,branch_id').gte('work_date', start).lte('work_date', end);
    const qQa   = sb().from('qa_items').select('emp_id,branch_id,created_at').gte('created_at', start + 'T00:00:00').lte('created_at', end + 'T23:59:59');

    const [empR, brR, shR, attR, schR, lvR, taskR, shelfR, handR, qaR, scR] = await Promise.all([
      qEmp, sb().from('branches').select('branch_id,name'),
      sb().from('shifts').select('shift_id,name,day_value,start_time,end_time'),
      fetchPaged(qAtt).then(d => ({ data: d })), fetchPaged(qSch).then(d => ({ data: d })),
      sb().from('leaves').select('emp_id,start_date,end_date,status').eq('status', 'approved').lte('start_date', end).gte('end_date', start),
      fetchPaged(qTask).then(d => ({ data: d })), qShelf, qHand, qQa,
      // ★ ระดับวินัยตัดสินจาก "คะแนน" ชุดเดียวกับหน้าวินัย/คะแนน (discipline_rules เลิกใช้แล้ว)
      hrScoreGet('current', { start, end }),
    ]);
    if (empR.error) throw empR.error;

    const emps = empR.data || [];
    const brName = {}; (brR.data || []).forEach(b => { brName[b.branch_id] = b.name; });
    const dvMap = {}; (shR.data || []).forEach(s => { dvMap[s.shift_id] = s.day_value != null ? Number(s.day_value) : 1; });
    const dvOf = sid => (dvMap[sid] != null ? dvMap[sid] : 1);
    const scMap = {}; ((scR && scR.employees) || []).forEach(s => { scMap[s.emp_id] = s; });
    // ★ 20 ก.ย. 69 — ตัดเวร "เพิ่มเข้ากะเฉพาะกิจ" ที่ไม่มีคนมาลงเวลาออก (ดูคำอธิบายหัวไฟล์)
    const att = attR.data || [], sch = dropPhantomAdhoc(schR.data, workedKeySet(attR.data)), leaves = lvR.data || [];
    const tasks = taskR.data || [], shelfChk = shelfR.data || [], handovers = handR.data || [], qaItems = qaR.data || [];
    const otWhole = await getSettingBool('ot_whole_day');
    // ★ 21 ก.ย. 69 — เกณฑ์ตักเตือนเดียวกับหน้าวินัย (สายรวม N นาที/รอบ หรือขาดงาน) · 0 = ปิดเกณฑ์นั้น
    const _lateMinA = await getSettingNum('disc_late_min_total', 260);
    const _absMinA = await getSettingNum('disc_absent_min', 1);
    const _hrMapA = shiftHoursMap(shR.data);

    // จัดกลุ่มตาม emp
    const byEmp = {};
    emps.forEach(e => { byEmp[e.emp_id] = { emp: e, att: [], sched: [], leaves: [], tasks: [], shelf: 0, qa: 0, handover: 0 }; });
    const ensure = id => (byEmp[id] || (byEmp[id] = { emp: null, att: [], sched: [], leaves: [], tasks: [], shelf: 0, qa: 0, handover: 0 }));
    att.forEach(a => { if (byEmp[a.emp_id]) byEmp[a.emp_id].att.push(a); });
    sch.forEach(s => { if (s.shift_id && byEmp[s.emp_id]) byEmp[s.emp_id].sched.push(s); });
    leaves.forEach(l => { if (byEmp[l.emp_id]) byEmp[l.emp_id].leaves.push(l); });
    tasks.forEach(t => { if (byEmp[t.emp_id]) byEmp[t.emp_id].tasks.push(t); });
    shelfChk.forEach(s => { if (byEmp[s.emp_id]) byEmp[s.emp_id].shelf++; });
    qaItems.forEach(q => { if (q.emp_id && byEmp[q.emp_id]) byEmp[q.emp_id].qa++; });
    handovers.forEach(h => { if (h.from_emp_id && byEmp[h.from_emp_id]) byEmp[h.from_emp_id].handover++; });

    // ---- สกอร์บอร์ดรายคน (รวมวินัย + ความรับผิดชอบ) ----
    const rows = emps.map(e => {
      const g = byEmp[e.emp_id];
      const workedRows = g.att.filter(a => a.check_in);
      const workedSet = new Set(workedRows.map(a => a.work_date));
      const onLeave = d => g.leaves.some(l => d >= l.start_date && d <= (l.end_date || l.start_date));
      const lateRows = g.att.filter(a => a.check_in && (a.late_min || 0) > 0);   // ★ เฉพาะแถวที่สแกนจริง
      const lateRows2 = g.att.filter(a => a.check_in2 && (a.late_min2 || 0) > 0);   // ★ 22 ต.ค. 69 — สายในกะที่สอง
      const late_count = lateRows.length + lateRows2.length;
      const late_total = lateRows.reduce((s, a) => s + (a.late_min || 0), 0) + lateRows2.reduce((s, a) => s + (a.late_min2 || 0), 0);
      const ot_hours = Math.round(g.att.reduce((s, a) => s + otAdj(a.ot_hours, otWhole) + otAdj(a.ot_hours2, otWhole), 0) * 10) / 10;

      // ★ ถ่วงน้ำหนักวันด้วย day_value (กะครึ่งวัน = 0.5) ให้ตรงกับหน้ารายงาน/คะแนน
      const schMap = {}; g.sched.forEach(s => { schMap[s.work_date] = s.shift_id; });
      // ★ 21 ก.ย. 69 — ไม่นับเวรนอกช่วงการเป็นพนักงาน + วันทำงานกติกาเดียวกับเงินเดือน (รวมเครดิตควบกะ)
      const pastSched = Object.keys(schMap).filter(d => d < today
        && (!e.start_date || d >= e.start_date) && (!e.end_date || d <= e.end_date));
      const days_should = Math.round(pastSched.reduce((s, d) => s + dvOf(schMap[d]), 0) * 10) / 10;
      const days_worked = workDaysFor(g.att, g.sched, dvOf, _hrMapA, !!e.is_manager).total;
      const absent = Math.round(pastSched.filter(d => !workedSet.has(d) && !onLeave(d))
        .reduce((s, d) => s + dvOf(schMap[d]), 0) * 10) / 10;

      // ★ 21 ก.ย. 69 — สถานะวินัย = เกณฑ์ตักเตือนเดียวกับหน้าวินัย ไม่ใช่แบนด์คะแนนอีกต่อไป
      //   เดิมเอา warn_level ของแบนด์ → ขึ้น "ใบเตือนระดับ 1/2" ให้คนที่ไม่เคยได้ใบเตือนจริง
      //   คะแนนยังส่งไปในช่อง score/band_label (ใช้ดูเบี้ยวินัย)
      const sc = scMap[e.emp_id] || {};
      const _breach = (_lateMinA > 0 && late_total >= _lateMinA) || (_absMinA > 0 && absent >= _absMinA);
      const level = _breach ? 1 : 0;

      const t_total = g.tasks.length;
      const t_approved = g.tasks.filter(t => t.status === 'approved').length;
      // ★ งานที่ตั้งค่า "ไม่ต้องตรวจ" ขึ้นผ่านเองตั้งแต่ส่ง — ไม่ใช่งานที่มีคนตรวจจริง
      const t_auto = g.tasks.filter(t => /ไม่ต้องตรวจ/.test(String(t.reviewer || ''))).length;
      const t_checked = g.tasks.filter(t => t.status === 'approved' && !/ไม่ต้องตรวจ/.test(String(t.reviewer || ''))).length;
      const t_mgr = g.tasks.filter(t => t.mgr_checked_at).length;
      const t_open = g.tasks.filter(t => t.status === 'todo' || t.status === 'submitted' || t.status === 'sent_back').length;
      // ★ ตีกลับ = นับจากตัวนับจริงอย่างเดียว (เดิมบวกซ้ำกับงานที่สถานะยังเป็น sent_back → ตัวเลขบวม)
      const sent_back = g.tasks.reduce((s, t) => s + (t.sent_back_count || 0), 0);
      const pass_rate = t_total ? Math.round(t_approved / t_total * 100) : null;
      return {
        emp_id: e.emp_id, name: e.name, nickname: e.nickname || '',
        branch_id: e.branch_id || '', branch_name: brName[e.branch_id] || e.branch_id || '—',
        days_should, days_worked, late_count, late_total, absent, ot_hours,
        score: sc.score != null ? sc.score : null, band_label: sc.band_label || '',
        level, level_name: _breach ? 'เข้าเกณฑ์ตักเตือน' : 'ปกติ', level_color: _breach ? '#d97706' : '#16a34a',
        task_total: t_total, task_approved: t_approved, pass_rate, sent_back,
        task_auto: t_auto, task_checked: t_checked, task_mgr: t_mgr, task_open: t_open,
        qa: g.qa, shelf: g.shelf, handover: g.handover,
      };
    }).sort((a, b) => (b.late_total + b.absent * 480) - (a.late_total + a.absent * 480));

    // ---- ซีรีส์รายวัน (มา/สาย/ขาด/OT) ----
    // ★ ต้องจำกัดเฉพาะพนักงานในขอบเขตที่เลือก (att/sch ไม่ได้กรองสาขาแล้ว)
    const inScope = new Set(emps.map(e => e.emp_id));
    const attS = att.filter(a => inScope.has(a.emp_id));
    const schS = sch.filter(s => inScope.has(s.emp_id));
    const dayMap = {};
    const eachDay = (s, e, fn) => { const d = new Date(s + 'T00:00:00'), z = new Date(e + 'T00:00:00'); for (; d <= z; d.setDate(d.getDate() + 1)) fn(iso(d)); };
    eachDay(start, endEff, d => { dayMap[d] = { date: d, present: 0, late: 0, absent: 0, ot: 0 }; });
    attS.forEach(a => { const d = dayMap[a.work_date]; if (!d) return; if (a.check_in) d.present++; if ((a.late_min || 0) > 0) d.late++; d.ot += otAdj(a.ot_hours, otWhole); });
    // ขาดรายวัน: มีเวรวันนั้น(อดีต) แต่ไม่มาและไม่ลา
    const empLeaves = {}; emps.forEach(e => { empLeaves[e.emp_id] = byEmp[e.emp_id].leaves; });
    const workedByDay = {}; attS.forEach(a => { if (a.check_in) (workedByDay[a.work_date] = workedByDay[a.work_date] || new Set()).add(a.emp_id); });
    schS.forEach(s => {
      if (s.work_date >= today) return;
      const d = dayMap[s.work_date]; if (!d) return;
      const worked = workedByDay[s.work_date] && workedByDay[s.work_date].has(s.emp_id);
      const onLv = (empLeaves[s.emp_id] || []).some(l => s.work_date >= l.start_date && s.work_date <= (l.end_date || l.start_date));
      if (!worked && !onLv) d.absent++;
    });
    const series = Object.values(dayMap).map(d => ({ ...d, ot: Math.round(d.ot * 10) / 10 }));

    // ---- เทียบสาขา ----
    const brAgg = {};
    rows.forEach(r => {
      const b = brAgg[r.branch_id] || (brAgg[r.branch_id] = { branch_id: r.branch_id, branch_name: r.branch_name, emp: 0, late_count: 0, late_total: 0, absent: 0, ot: 0, pass_sum: 0, pass_n: 0, days_worked: 0, days_should: 0, task_total: 0, task_auto: 0, task_mgr: 0, sent_back: 0 });
      b.emp++; b.late_count += r.late_count; b.late_total += r.late_total; b.absent += r.absent; b.ot += r.ot_hours;
      b.days_worked += r.days_worked; b.days_should += r.days_should;
      b.task_total += r.task_total; b.task_auto += r.task_auto; b.task_mgr += r.task_mgr; b.sent_back += r.sent_back;
      if (r.pass_rate != null) { b.pass_sum += r.pass_rate; b.pass_n++; }
    });
    const branches = Object.values(brAgg).map(b => ({
      branch_id: b.branch_id, branch_name: b.branch_name, emp: b.emp,
      late_count: b.late_count, late_total: b.late_total, absent: Math.round(b.absent * 10) / 10,
      ot: Math.round(b.ot * 10) / 10, pass_rate: b.pass_n ? Math.round(b.pass_sum / b.pass_n) : null,
      days_worked: Math.round(b.days_worked * 10) / 10, days_should: Math.round(b.days_should * 10) / 10,
      task_total: b.task_total, task_auto: b.task_auto, task_mgr: b.task_mgr, sent_back: b.sent_back,
      // ★ ตัวเลขที่เทียบกันได้แม้คนไม่เท่ากัน
      late_per_day: b.days_worked ? Math.round(b.late_total / b.days_worked * 10) / 10 : 0,
      absent_pct: b.days_should ? Math.round(b.absent / b.days_should * 1000) / 10 : 0,
      auto_pct: b.task_total ? Math.round(b.task_auto / b.task_total * 100) : null,
    })).sort((a, b) => b.late_per_day - a.late_per_day);

    // ---- KPI รวม ----
    const passVals = rows.filter(r => r.pass_rate != null).map(r => r.pass_rate);
    const kpis = {
      total_emp: rows.length,
      worked_days: Math.round(rows.reduce((s, r) => s + r.days_worked, 0) * 10) / 10,
      late_count: rows.reduce((s, r) => s + r.late_count, 0),
      late_total: rows.reduce((s, r) => s + r.late_total, 0),
      absent: Math.round(rows.reduce((s, r) => s + r.absent, 0) * 10) / 10,
      ot_hours: Math.round(rows.reduce((s, r) => s + r.ot_hours, 0) * 10) / 10,
      sent_back: rows.reduce((s, r) => s + r.sent_back, 0),
      task_total: rows.reduce((s, r) => s + r.task_total, 0),
      task_approved: rows.reduce((s, r) => s + r.task_approved, 0),
      avg_pass_rate: passVals.length ? Math.round(passVals.reduce((a, b) => a + b, 0) / passVals.length) : null,
      // ★ 23 ก.ย. 69 — เดิมนับ level>=3 แต่ level มีแค่ 0/1 → ขึ้น 0 ตลอด
      at_risk: rows.filter(r => r.level >= 1).length,
      days_should: Math.round(rows.reduce((s, r) => s + r.days_should, 0) * 10) / 10,
      task_auto: rows.reduce((s, r) => s + r.task_auto, 0),
      task_checked: rows.reduce((s, r) => s + r.task_checked, 0),
      task_mgr: rows.reduce((s, r) => s + r.task_mgr, 0),
      task_open: rows.reduce((s, r) => s + r.task_open, 0),
      ot_real: Math.round(att.filter(a => inScope.has(a.emp_id)).reduce((s, a) => s + (Number(a.ot_hours) || 0), 0) * 10) / 10,
      ot_whole_setting: !!otWhole,
      shelf: rows.reduce((s, r) => s + r.shelf, 0),
      qa: rows.reduce((s, r) => s + r.qa, 0),
      rule_late_min: _lateMinA, rule_absent_min: _absMinA,
      no_sched: rows.filter(r => r.days_should === 0).length,
    };

    // ---- เทียบกับรอบก่อนหน้า (ช่วงยาวเท่ากันที่อยู่ติดกันก่อนหน้า) ----
    let prev = null;
    try {
      const _d = (iso1, iso2) => Math.round((new Date(iso2 + 'T00:00:00Z') - new Date(iso1 + 'T00:00:00Z')) / 86400000);
      const len = _d(start, endEff) + 1;
      const pEnd = addDays(start, -1), pStart = addDays(pEnd, -(len - 1));
      const ids = [...inScope];
      const [pAtt, pSch, pTaskN, pLv] = await Promise.all([
        fetchPaged(() => sb().from('attendance').select('emp_id,work_date,check_in,late_min').gte('work_date', pStart).lte('work_date', pEnd)),
        fetchPaged(() => sb().from('schedules').select('emp_id,work_date,shift_id').gte('work_date', pStart).lte('work_date', pEnd)),
        fetchPaged(() => sb().from('task_assignments').select('emp_id').gte('work_date', pStart).lte('work_date', pEnd)),
        sb().from('leaves').select('emp_id,start_date,end_date,status').eq('status', 'approved').lte('start_date', pEnd).gte('end_date', pStart),
      ]);
      const pA = pAtt.filter(a => inScope.has(a.emp_id));
      const pS = dropPhantomAdhoc(pSch.filter(x => inScope.has(x.emp_id)), workedKeySet(pAtt));
      const pL = (pLv.data || []).filter(l => inScope.has(l.emp_id));
      const workedKey = new Set(pA.filter(a => a.check_in).map(a => a.emp_id + '|' + a.work_date));
      const onLeaveP = (id, d) => pL.some(l => l.emp_id === id && d >= l.start_date && d <= (l.end_date || l.start_date));
      const lateRowsP = pA.filter(a => a.check_in && (a.late_min || 0) > 0);
      prev = {
        start: pStart, end: pEnd,
        worked: pA.filter(a => a.check_in).length,
        late_count: lateRowsP.length,
        late_total: lateRowsP.reduce((s, a) => s + (a.late_min || 0), 0),
        absent: Math.round(pS.filter(x => x.shift_id && !workedKey.has(x.emp_id + '|' + x.work_date) && !onLeaveP(x.emp_id, x.work_date))
          .reduce((s, x) => s + dvOf(x.shift_id), 0) * 10) / 10,
        tasks: pTaskN.filter(t => inScope.has(t.emp_id)).length,
      };
    } catch (e) { prev = null; }

    // ---- กิจกรรมอื่น (ส่งผลัด / รับสินค้า) ----
    let extra = { shift_submits: 0, goods: 0, crates_in: 0, crates_return: 0 };
    try {
      let sq = sb().from('shift_submits').select('branch_id').gte('work_date', start).lte('work_date', end);
      let gq = sb().from('goods_receipts').select('branch_id,crates_in,crates_return').gte('work_date', start).lte('work_date', end);
      if (branch) { sq = sq.eq('branch_id', branch); gq = gq.eq('branch_id', branch); }
      const [sR, gR] = await Promise.all([sq, gq]);
      extra.shift_submits = (sR.data || []).length;
      const gg = gR.data || [];
      extra.goods = gg.length;
      extra.crates_in = gg.reduce((s, r) => s + (Number(r.crates_in) || 0), 0);
      extra.crates_return = gg.reduce((s, r) => s + (Number(r.crates_return) || 0), 0);
    } catch (e) { /* ตารางอาจยังไม่มี */ }

    return { ok: true, range: { start, end, label }, kpis, series, branches, rows, prev, extra, worked_rows: att.filter(a => inScope.has(a.emp_id) && a.check_in).length };
  }

  // ---------- TASK LOG (ตรวจสอบงานย้อนหลัง) ----------
  async function hrTaskLog(f) {
    f = f || {};
    const today = bkkToday();
    const start = f.start || today, end = f.end || today;
    let tq = sb().from('task_assignments').select('*').gte('work_date', start).lte('work_date', end);
    let lq = sb().from('shift_leads').select('*').gte('work_date', start).lte('work_date', end);
    if (f.branch_id) { tq = tq.eq('branch_id', f.branch_id); lq = lq.eq('branch_id', f.branch_id); }
    const [tR, lR, brR] = await Promise.all([
      tq.order('work_date', { ascending: false }).order('submitted_at', { ascending: false }).limit(400),
      lq.order('work_date', { ascending: false }),
      sb().from('branches').select('branch_id,name'),
    ]);
    if (tR.error) throw tR.error;
    const brName = {}; (brR.data || []).forEach(b => { brName[b.branch_id] = b.name; });
    const rows = (tR.data || []).map(t => ({ ...t, branch_name: brName[t.branch_id] || t.branch_id || '—' }));
    const leaders = (lR.data || []).map(l => ({ ...l, branch_name: brName[l.branch_id] || l.branch_id || '—' }));
    return { ok: true, start, end, rows, leaders };
  }

  // ---------- SPECIAL TASKS (งานพิเศษ มอบหมายรายบุคคล) ----------
  async function hrSpecialCreate(d) {
    d = d || {};
    if (!d.title || !String(d.title).trim()) return { ok: false, error: 'ต้องระบุชื่องาน' };
    if (!Array.isArray(d.emp_ids) || !d.emp_ids.length) return { ok: false, error: 'เลือกผู้รับผิดชอบอย่างน้อย 1 คน' };
    // อัปโหลดรูปตัวอย่างจาก HR (ถ้ามี)
    const hr_photos = [];
    for (const p of (d.hr_photos || [])) {
      if (p) { try { hr_photos.push(await window.HR.uploadPhoto('employee-docs', 'special/hr_' + Date.now() + '_' + hr_photos.length + '.jpg', p)); } catch (e) { console.warn('hr photo', e); } }
    }
    const ins = {
      title: String(d.title).trim(),
      detail: (d.detail || '').trim() || null,
      deadline: d.deadline || null,
      hr_photos,
      hr_note: (d.hr_note || '').trim() || null,
      created_by: d.created_by || 'HR',
      active: true,
    };
    const { data: task, error } = await sb().from('special_tasks').insert(ins).select('id').single();
    if (error) throw error;
    // ดึงสาขาประจำของพนักงาน เพื่อ snapshot ไว้กรอง/แจ้ง HR
    const { data: emps } = await sb().from('employees').select('emp_id,branch_id,name,nickname').in('emp_id', d.emp_ids);
    const brOf = {}; (emps || []).forEach(e => { brOf[e.emp_id] = e.branch_id; });
    const rows = d.emp_ids.map(id => ({ task_id: task.id, emp_id: id, branch_id: brOf[id] || null, status: 'todo' }));
    const { error: e2 } = await sb().from('special_task_assignees').insert(rows);
    if (e2) throw e2;
    await logAct('มอบหมายงานพิเศษ', null, ins.title + ' · ' + rows.length + ' คน' + (ins.deadline ? (' · ครบกำหนด ' + ins.deadline) : ''));
    return { ok: true, id: task.id, assigned: rows.length };
  }

  async function hrSpecialList(branch) {
    const [tR, brR, empR] = await Promise.all([
      sb().from('special_tasks').select('*').eq('active', true).order('created_at', { ascending: false }).limit(200),
      sb().from('branches').select('branch_id,name'),
      sb().from('employees').select('emp_id,name,nickname'),
    ]);
    if (tR.error) throw tR.error;
    const tasks = tR.data || [];
    if (!tasks.length) return { ok: true, rows: [] };
    const ids = tasks.map(t => t.id);
    const { data: asg } = await sb().from('special_task_assignees').select('*').in('task_id', ids);
    const brName = {}; (brR.data || []).forEach(b => { brName[b.branch_id] = b.name; });
    const empName = {}; (empR.data || []).forEach(e => { empName[e.emp_id] = e.nickname || e.name; });
    const byTask = {};
    (asg || []).forEach(a => { (byTask[a.task_id] = byTask[a.task_id] || []).push(a); });
    let rows = tasks.map(t => {
      const people = (byTask[t.id] || []).map(a => ({
        ...a, emp_name: empName[a.emp_id] || a.emp_id, branch_name: brName[a.branch_id] || a.branch_id || '—',
      })).sort((x, y) => (x.emp_name > y.emp_name ? 1 : -1));
      const done = people.filter(p => p.status === 'approved').length;
      const waiting = people.filter(p => p.status === 'submitted').length;
      return { ...t, people, n: people.length, done, waiting };
    });
    if (branch) rows = rows.filter(t => t.people.some(p => p.branch_id === branch));
    return { ok: true, rows };
  }

  async function hrSpecialReview(assigneeId, status, note, markup) {
    if (!assigneeId) return { ok: false, error: 'ไม่ระบุรายการ' };
    const { data: a } = await sb().from('special_task_assignees').select('emp_id,task_id').eq('id', assigneeId).maybeSingle();
    const upd = {
      status: status === 'approved' ? 'approved' : 'sent_back',
      reviewer: 'ผู้จัดการ', review_note: note || null, reviewed_at: new Date().toISOString(),
    };
    // ตีกลับ = ให้ทำใหม่ + แจ้งพนักงานอีกครั้ง
    if (upd.status === 'sent_back') upd.assigned_notified = false;
    // รูปที่ผู้ตรวจวาดชี้จุด (data URL) → อัปโหลดเก็บเป็น review_markup
    if (status !== 'approved' && Array.isArray(markup) && markup.length) {
      const urls = [];
      for (const m of markup) {
        if (typeof m === 'string' && m.startsWith('data:')) {
          try { urls.push(await window.HR.uploadPhoto('employee-docs', 'spmarkup/' + assigneeId + '_' + Date.now() + '_' + urls.length + '.jpg', m)); } catch (e) { console.warn('special markup upload', e); }
        } else if (typeof m === 'string' && m) { urls.push(m); }
      }
      upd.review_markup = urls.length ? urls : null;
    }
    const { error } = await sb().from('special_task_assignees').update(upd).eq('id', assigneeId);
    if (error) throw error;
    let title = '';
    if (a) { const { data: t } = await sb().from('special_tasks').select('title').eq('id', a.task_id).maybeSingle(); title = t ? t.title : ''; }
    await logAct(upd.status === 'approved' ? 'อนุมัติงานพิเศษ' : 'ตีกลับงานพิเศษ', a ? a.emp_id : null, title + (note ? (' · ' + note) : ''));
    return { ok: true };
  }

  async function hrSpecialDelete(id) {
    if (!id) return { ok: false, error: 'ไม่ระบุงาน' };
    const { data: t } = await sb().from('special_tasks').select('title').eq('id', id).maybeSingle();
    const { error } = await sb().from('special_tasks').delete().eq('id', id);  // cascade ลบ assignees เอง
    if (error) throw error;
    await logAct('ลบงานพิเศษ', null, t ? t.title : ('#' + id));
    return { ok: true };
  }

  // ---------- QA สินค้าใกล้หมดอายุ (โฟลเดอร์ + สินค้า) ----------
  // ★ 3 ธ.ค. 69 — qa_folders เพิ่งมีคอลัมน์ branch_id (supabase/qa_branch.sql)
  //   ยังไม่ได้รันไฟล์นั้นก็ทำงานได้เหมือนเดิม — ตรวจครั้งเดียวแล้วจำไว้
  let _qaFBrHr = null;
  async function _qaHasBranchHr() {
    if (_qaFBrHr !== null) return _qaFBrHr;
    try { const r = await sb().from('qa_folders').select('branch_id').limit(1); _qaFBrHr = !r.error; }
    catch (e) { _qaFBrHr = false; }
    return _qaFBrHr;
  }

  // ★ 3 ธ.ค. 69 — เลือกคนข้ามสาขาในครั้งเดียว จะได้ "ใบละสาขา" ไม่ใช่ใบเดียวปนกัน
  //   ของเดิมสร้างใบเดียวแล้วมอบหมายข้ามสาขา เป็นต้นเหตุที่ของสองสาขามาอยู่ใบเดียวกัน
  async function hrQaFolderCreate(d) {
    d = d || {};
    if (!d.title || !String(d.title).trim()) return { ok: false, error: 'ต้องระบุชื่อหัวข้อ/โฟลเดอร์' };
    if (!Array.isArray(d.emp_ids) || !d.emp_ids.length) return { ok: false, error: 'เลือกผู้รับผิดชอบอย่างน้อย 1 คน' };
    const title = String(d.title).trim();
    const base = {
      title,
      target_month: (d.target_month || '').trim() || null,
      note: (d.note || '').trim() || null,
      created_by: d.created_by || 'HR',
      active: true,
    };
    const { data: emps } = await sb().from('employees').select('emp_id,branch_id,name,nickname').in('emp_id', d.emp_ids);
    const brOf = {}, nmOf = {}; (emps || []).forEach(e => { brOf[e.emp_id] = e.branch_id || null; nmOf[e.emp_id] = e.nickname || e.name; });

    const groups = {}; d.emp_ids.forEach(id => { const b = brOf[id] || ''; (groups[b] = groups[b] || []).push(id); });
    const keys = Object.keys(groups);
    const hasBr = await _qaHasBranchHr();
    const brName = {};
    if (hasBr && keys.length > 1) { const { data: brs } = await sb().from('branches').select('branch_id,name'); (brs || []).forEach(b => { brName[b.branch_id] = b.name; }); }

    const made = [], byBranch = {}, perBranch = [];
    for (const b of keys) {
      const ins = Object.assign({}, base);
      if (hasBr) ins.branch_id = b || null;
      if (hasBr && b && keys.length > 1) ins.title = (title + ' (' + (brName[b] || b) + ')').slice(0, 200);
      const { data: folder, error } = await sb().from('qa_folders').insert(ins).select('id').single();
      if (error) throw error;
      const rows = groups[b].map(id => ({ folder_id: folder.id, emp_id: id, branch_id: brOf[id] || null }));
      const { error: e2 } = await sb().from('qa_folder_assignees').insert(rows);
      if (e2) throw e2;
      made.push({ id: folder.id, branch_id: b || null, title: ins.title, assigned: rows.length });
      if (b) {
        byBranch[b] = groups[b].map(id => nmOf[id] || id);
        perBranch.push({ branch_id: b, folder_id: folder.id, folder: ins.title, assignees: byBranch[b], target_month: base.target_month });
      }
    }
    await logAct('สร้างโฟลเดอร์ QA', null, title + ' · ' + made.length + ' ใบ · ' + d.emp_ids.length + ' คน');
    return { ok: true, id: made[0].id, folders: made, assigned: d.emp_ids.length,
      notify: { folder_id: made[0].id, folder: title, target_month: base.target_month, by_branch: byBranch, per_branch: perBranch } };
  }

  async function hrQaFolderList() {
    const [fR, empR] = await Promise.all([
      sb().from('qa_folders').select('*').eq('active', true).order('created_at', { ascending: false }).limit(200),
      sb().from('employees').select('emp_id,name,nickname,branch_id'),
    ]);
    if (fR.error) throw fR.error;
    const folders = fR.data || [];
    if (!folders.length) return { ok: true, rows: [] };
    const ids = folders.map(f => f.id);
    const [asgR, itR] = await Promise.all([
      sb().from('qa_folder_assignees').select('folder_id,emp_id').in('folder_id', ids),
      sb().from('qa_items').select('folder_id,status,expiry_date').in('folder_id', ids),
    ]);
    const empName = {}; (empR.data || []).forEach(e => { empName[e.emp_id] = e.nickname || e.name; });
    const empBr = {}; (empR.data || []).forEach(e => { empBr[e.emp_id] = e.branch_id || null; });
    const asgByF = {}; (asgR.data || []).forEach(a => { (asgByF[a.folder_id] = asgByF[a.folder_id] || []).push(empName[a.emp_id] || a.emp_id); });
    const asgIdByF = {}; (asgR.data || []).forEach(a => { (asgIdByF[a.folder_id] = asgIdByF[a.folder_id] || []).push(a.emp_id); });
    const asgBrByF = {}; (asgR.data || []).forEach(a => { const s = asgBrByF[a.folder_id] = asgBrByF[a.folder_id] || new Set(); if (empBr[a.emp_id]) s.add(empBr[a.emp_id]); });
    const today = bkkToday();
    const itByF = {};
    (itR.data || []).forEach(i => {
      const o = itByF[i.folder_id] = itByF[i.folder_id] || { total: 0, on_shelf: 0, sold: 0, removed: 0, expiring: 0 };
      o.total++; o[i.status] = (o[i.status] || 0) + 1;
      if (i.status === 'on_shelf' && i.expiry_date && i.expiry_date <= addDays(today, 30) && i.expiry_date >= today) o.expiring++;
    });
    const rows = folders.map(f => ({ ...f, assignees: asgByF[f.id] || [], assignee_ids: asgIdByF[f.id] || [], branch_ids: (f.branch_id ? [f.branch_id] : [...(asgBrByF[f.id] || [])]), stats: itByF[f.id] || { total: 0, on_shelf: 0, sold: 0, removed: 0, expiring: 0 } }));
    return { ok: true, rows };
  }

  async function hrQaFolderUpdate(d) {
    d = d || {};
    if (!d.id) return { ok: false, error: 'ไม่ระบุโฟลเดอร์' };
    if (!d.title || !String(d.title).trim()) return { ok: false, error: 'ต้องระบุชื่อหัวข้อ' };
    const upd = { title: String(d.title).trim(), target_month: (d.target_month || '').trim() || null, note: (d.note || '').trim() || null };
    const { error } = await sb().from('qa_folders').update(upd).eq('id', d.id);
    if (error) return { ok: false, error: error.message };
    if (Array.isArray(d.emp_ids)) {                          // แก้ผู้รับผิดชอบ (แทนที่ทั้งหมด)
      if (!d.emp_ids.length) return { ok: false, error: 'เลือกผู้รับผิดชอบอย่างน้อย 1 คน' };
      await sb().from('qa_folder_assignees').delete().eq('folder_id', d.id);
      const { data: emps } = await sb().from('employees').select('emp_id,branch_id').in('emp_id', d.emp_ids);
      const brOf = {}; (emps || []).forEach(e => { brOf[e.emp_id] = e.branch_id; });
      const { error: e2 } = await sb().from('qa_folder_assignees').insert(d.emp_ids.map(id => ({ folder_id: d.id, emp_id: id, branch_id: brOf[id] || null })));
      if (e2) return { ok: false, error: e2.message };
    }
    await logAct('แก้ไขโฟลเดอร์ QA', null, upd.title);
    return { ok: true };
  }
  async function hrQaFolderDelete(id) {
    if (!id) return { ok: false, error: 'ไม่ระบุโฟลเดอร์' };
    const { data: f } = await sb().from('qa_folders').select('title').eq('id', id).maybeSingle();
    const { error } = await sb().from('qa_folders').delete().eq('id', id);  // cascade
    if (error) throw error;
    await logAct('ลบโฟลเดอร์ QA', null, f ? f.title : ('#' + id));
    return { ok: true };
  }

  async function hrQaItems(folderId, status) {
    if (!folderId) return { ok: false, error: 'ไม่ระบุโฟลเดอร์' };
    let q = sb().from('qa_items').select('*').eq('folder_id', folderId);
    if (status) q = q.eq('status', status);
    const [itR, brR, fR, asgR] = await Promise.all([
      q.order('expiry_date', { ascending: true }),
      sb().from('branches').select('branch_id,name'),
      sb().from('qa_folders').select('*').eq('id', folderId).maybeSingle(),
      sb().from('qa_folder_assignees').select('emp_id').eq('folder_id', folderId),
    ]);
    if (itR.error) throw itR.error;
    const brName = {}; (brR.data || []).forEach(b => { brName[b.branch_id] = b.name; });
    const rows = (itR.data || []).map(i => ({ ...i, branch_name: brName[i.branch_id] || i.branch_id || '—' }));
    // ผู้รับผิดชอบโฟลเดอร์ (สำหรับ HR/ผจก. บันทึกแทน)
    const asgIds = (asgR.data || []).map(a => a.emp_id);
    let assignees = [];
    if (asgIds.length) {
      const { data: emps } = await sb().from('employees').select('emp_id,name,nickname,branch_id').in('emp_id', asgIds);
      assignees = (emps || []).map(e => ({ emp_id: e.emp_id, name: e.name, nickname: e.nickname || '', branch_id: e.branch_id || null }));
    }
    return { ok: true, folder: fR.data || null, assignees, rows };
  }

  // รวมสินค้า QA "ทุกโฟลเดอร์" ในที่เดียว — เรียงตามวันหมดอายุใกล้สุดก่อน (สำหรับหน้าภาพรวม)
  async function hrQaAllItems(p) {
    p = p || {};
    const [itR, brR, fR] = await Promise.all([
      sb().from('qa_items').select('*').order('expiry_date', { ascending: true }).limit(3000),
      sb().from('branches').select('branch_id,name'),
      sb().from('qa_folders').select('id,title,target_month'),
    ]);
    if (itR.error) throw itR.error;
    const brName = {}; (brR.data || []).forEach(b => { brName[b.branch_id] = b.name; });
    const fMap = {}; (fR.data || []).forEach(f => { fMap[f.id] = { title: f.title, target_month: f.target_month }; });
    let rows = (itR.data || []).map(i => ({
      ...i, branch_name: brName[i.branch_id] || i.branch_id || '—',
      folder_title: (fMap[i.folder_id] || {}).title || '', folder_month: (fMap[i.folder_id] || {}).target_month || '',
    }));
    if (p.branch_id) rows = rows.filter(r => String(r.branch_id) === String(p.branch_id));
    if (p.status) rows = rows.filter(r => r.status === p.status);
    return { ok: true, rows, branches: brR.data || [] };
  }
  async function hrQaItemDelete(id) {
    if (!id) return { ok: false, error: 'ไม่ระบุรายการ' };
    const { error } = await sb().from('qa_items').delete().eq('id', id);
    if (error) throw error;
    await logAct('ลบสินค้า QA', null, '#' + id);
    return { ok: true };
  }

  // ---------- รับสมัครงาน (Recruitment) ----------
  // ★ 24 ก.ย. 69 — เปิดให้ ผจก.สาขา ดูใบสมัครได้ แต่เห็นเฉพาะคนที่สมัคร "สาขาตัวเอง"
  //   บังคับที่ฝั่งเซิร์ฟเวอร์ ไม่ใช่แค่ซ่อนที่หน้าเว็บ — ส่ง branch อะไรมาก็ถูกทับด้วยสาขาจริงของ PIN
  //   สิ่งที่ ผจก. ทำได้: ดูใบสมัคร · เปลี่ยนสถานะ · นัดสัมภาษณ์ · บันทึกผล
  //   สิ่งที่สงวนไว้ให้สำนักงาน: รับเข้าทำงาน (ออกรหัสพนักงาน) · ปฏิเสธ · ลบใบสมัคร
  async function _apGate(auth) {
    const actor = await _scActor(auth);
    if (actor.role === 'invalid') return { err: 'PIN ไม่ถูกต้อง' };
    return { actor };
  }
  // ใบสมัครใบนี้เป็นของสาขา ผจก. คนนี้หรือเปล่า
  async function _apAssertOwn(actor, id) {
    if (actor.role !== 'mgr') return null;
    const { data } = await sb().from('applicants').select('branch_id').eq('id', id).maybeSingle();
    if (!data) return 'ไม่พบใบสมัคร';
    if (String(data.branch_id || '') !== actor.branch_id) return 'ใบสมัครนี้สมัครที่สาขาอื่น — ดูได้เฉพาะสาขาของคุณ';
    return null;
  }
  async function hrApplicantsList(branch, auth) {
    const g = await _apGate(auth);
    if (g.err) return { ok: false, error: g.err };
    if (g.actor.role === 'mgr') branch = g.actor.branch_id;   // ★ ล็อกสาขาที่เซิร์ฟเวอร์
    const hasTrash = await apHasTrash();
    if (hasTrash) await apPurgeOldTrash();                    // ★ เก็บกวาดถังขยะที่เกิน 30 วัน
    let q = sb().from('applicants').select('*').order('created_at', { ascending: false }).limit(500);
    if (hasTrash) q = q.is('deleted_at', null);
    if (branch) q = q.eq('branch_id', branch);
    const [aR, brR] = await Promise.all([q, sb().from('branches').select('branch_id,name')]);
    if (aR.error) throw aR.error;
    const brName = {}; (brR.data || []).forEach(b => { brName[b.branch_id] = b.name; });
    // ★ 21 ต.ค. 69 — คนที่รับเข้าทำงานแล้ว ดึงสถานะปัจจุบันมาด้วย (ยังทำงานอยู่ / ลาออกแล้ว)
    //   ใช้ในหน้า "ประวัติ" จะได้ดูย้อนหลังได้ว่าคนที่รับเข้าไปอยู่ต่อหรือไม่
    const hiredIds = [...new Set((aR.data || []).map(a => a.hired_emp_id).filter(Boolean))];
    const empInfo = {};
    if (hiredIds.length) {
      const { data: eRows } = await sb().from('employees')
        .select('emp_id,active,start_date,end_date,branch_id').in('emp_id', hiredIds);
      (eRows || []).forEach(e => { empInfo[e.emp_id] = e; });
    }
    const rows = (aR.data || []).map(a => {
      const e = a.hired_emp_id ? empInfo[a.hired_emp_id] : null;
      return {
        ...a,
        branch_name: brName[a.branch_id] || a.branch_id || '—',
        emp_active: e ? (e.active !== false) : null,
        emp_start_date: e ? (e.start_date || null) : null,
        emp_end_date: e ? (e.end_date || null) : null,
        emp_branch_name: e ? (brName[e.branch_id] || e.branch_id || '') : '',
      };
    });
    const counts = { new: 0, reviewing: 0, interview: 0, hired: 0, rejected: 0, unseen: 0 };
    rows.forEach(r => { if (counts[r.status] != null) counts[r.status]++; if (!r.seen) counts.unseen++; });
    return { ok: true, rows, counts };
  }
  async function hrApplicantGet(id, auth) {
    if (!id) return { ok: false, error: 'ไม่ระบุผู้สมัคร' };
    const g = await _apGate(auth); if (g.err) return { ok: false, error: g.err };
    const bad = await _apAssertOwn(g.actor, id); if (bad) return { ok: false, error: bad };
    const { data, error } = await sb().from('applicants').select('*').eq('id', id).maybeSingle();
    if (error) throw error;
    if (!data) return { ok: false, error: 'ไม่พบผู้สมัคร' };
    if (data.deleted_at) return { ok: false, error: 'ใบสมัครนี้อยู่ในถังขยะ — กู้คืนก่อนจึงจะเปิดดูได้' };
    if (!data.seen) { try { await sb().from('applicants').update({ seen: true }).eq('id', id); } catch (e) {} }
    const { data: br } = await sb().from('branches').select('name').eq('branch_id', data.branch_id || '').maybeSingle();
    return { ok: true, applicant: { ...data, seen: true, branch_name: (br && br.name) || data.branch_id || '—' } };
  }
  async function hrApplicantStage(id, status, auth) {
    const allowed = ['new', 'reviewing', 'interview', 'hired', 'rejected'];
    if (!id || !allowed.includes(status)) return { ok: false, error: 'ข้อมูลไม่ถูกต้อง' };
    const g = await _apGate(auth); if (g.err) return { ok: false, error: g.err };
    const bad = await _apAssertOwn(g.actor, id); if (bad) return { ok: false, error: bad };
    if (g.actor.role === 'mgr' && (status === 'hired' || status === 'rejected')) {
      return { ok: false, error: 'การรับเข้าทำงาน/ปฏิเสธ เป็นสิทธิ์ของสำนักงาน — ผจก. เปลี่ยนเป็น "รอพิจารณา/นัดสัมภาษณ์" ได้' };
    }
    const { error } = await sb().from('applicants').update({ status, updated_at: new Date().toISOString() }).eq('id', id);
    if (error) throw error;
    await logAct('เปลี่ยนสถานะผู้สมัคร', null, '#' + id + ' → ' + status);
    return { ok: true };
  }
  async function hrApplicantInterview(id, interviewAt, note, auth) {
    if (!id || !interviewAt) return { ok: false, error: 'ระบุวัน-เวลาสัมภาษณ์' };
    const g = await _apGate(auth); if (g.err) return { ok: false, error: g.err };
    const bad = await _apAssertOwn(g.actor, id); if (bad) return { ok: false, error: bad };
    const { error } = await sb().from('applicants').update({
      status: 'interview', interview_at: interviewAt, interview_note: note || null, updated_at: new Date().toISOString(),
    }).eq('id', id);
    if (error) throw error;
    await logAct('นัดสัมภาษณ์ผู้สมัคร', null, '#' + id + ' · ' + interviewAt);
    return { ok: true };
  }
  async function hrApplicantReject(id, reason, auth) {
    if (!id) return { ok: false, error: 'ไม่ระบุผู้สมัคร' };
    const g = await _apGate(auth); if (g.err) return { ok: false, error: g.err };
    if (g.actor.role === 'mgr') return { ok: false, error: 'การปฏิเสธผู้สมัครเป็นสิทธิ์ของสำนักงาน' };
    const { error } = await sb().from('applicants').update({
      status: 'rejected', reject_reason: reason || null, updated_at: new Date().toISOString(),
    }).eq('id', id);
    if (error) throw error;
    await logAct('ปฏิเสธผู้สมัคร', null, '#' + id + (reason ? (' · ' + reason) : ''));
    return { ok: true };
  }
  // รับเข้าทำงาน → เจนรหัสชั่วคราว NEW-xxxxx + สร้างพนักงาน + ย้ายเอกสาร
  async function hrApplicantHire(id, branchId, empId, opt, auth) {
    opt = opt || {};
    if (!id) return { ok: false, error: 'ไม่ระบุผู้สมัคร' };
    const g = await _apGate(auth); if (g.err) return { ok: false, error: g.err };
    if (g.actor.role === 'mgr') return { ok: false, error: 'การรับเข้าทำงาน (ออกรหัสพนักงาน) เป็นสิทธิ์ของสำนักงาน' };
    const { data: a } = await sb().from('applicants').select('*').eq('id', id).maybeSingle();
    if (!a) return { ok: false, error: 'ไม่พบผู้สมัคร' };
    // เดิม: ถ้ามี hired_emp_id ก็ return ทันที → บั๊ก: ถ้ารหัสค้างแต่ไม่มีพนักงานจริง (attempt เก่าไม่สมบูรณ์)
    // การ์ดจะค้างที่สถานะเดิมตลอด กดรับเข้าอีกกี่ครั้งก็ไม่ขยับ · แก้: ตรวจว่ามีพนักงานจริงก่อน
    if (a.hired_emp_id) {
      const { data: exEmp } = await sb().from('employees').select('emp_id').eq('emp_id', a.hired_emp_id).maybeSingle();
      if (exEmp) {
        // มีพนักงานจริงแล้ว → แค่ทำให้สถานะตรง (การ์ดย้ายไป "รับเริ่มงาน")
        if (a.status !== 'hired') await sb().from('applicants').update({ status: 'hired', updated_at: new Date().toISOString() }).eq('id', id);
        return { ok: true, emp_id: a.hired_emp_id, already: true };
      }
      // hired_emp_id ค้างแต่ไม่มีพนักงานจริง → ถือว่ายังไม่ได้รับเข้า รับเข้าใหม่ด้วยรหัสที่กรอกด้านล่าง
    }
    const branch = branchId || a.branch_id;
    if (!branch) return { ok: false, error: 'เลือกสาขาที่รับเข้า' };

    // รหัสพนักงาน: HR กำหนดเอง (หน้าลงเวลาเป็นแป้นตัวเลข → ต้องเป็นตัวเลขล้วน)
    const code = String(empId || '').trim();
    if (!code) return { ok: false, error: 'กรุณากำหนดรหัสพนักงาน (ตัวเลขล้วน)' };
    if (!/^\d+$/.test(code)) return { ok: false, error: 'รหัสพนักงานต้องเป็นตัวเลขล้วน (หน้าลงเวลาพิมพ์ตัวอักษรไม่ได้)' };
    // ★ วันเริ่มงาน = "วันที่นัดเริ่มงาน" ที่ HR กรอกตอนรับเข้า (เดิมบันทึกเป็นวันนี้เสมอ → อายุงาน/รายงานเพี้ยน)
    const startDate = (opt.start_date && /^\d{4}-\d{2}-\d{2}$/.test(String(opt.start_date)))
      ? String(opt.start_date)
      : (a.start_date || bkkToday());
    const { data: dup } = await sb().from('employees').select('emp_id,name').eq('emp_id', code).maybeSingle();
    if (dup) {
      // รหัสนี้มีพนักงานแล้ว — ปกติกันไว้ (กันรับซ้ำ) · แต่ถ้า HR เพิ่มพนักงานเองไปแล้วและยืนยันว่าคนเดียวกัน
      // (link_existing) ให้ "เชื่อม" ใบสมัครกับพนักงานรหัสนี้แทน insert ซ้ำ → การ์ดย้ายไปรับเริ่มงาน
      if (opt.link_existing) {
        const patchL = { status: 'hired', hired_emp_id: code, updated_at: new Date().toISOString() };
        const { error: eL } = await sb().from('applicants').update({ ...patchL, start_date: startDate }).eq('id', id);
        if (eL) { const { error: eL2 } = await sb().from('applicants').update(patchL).eq('id', id); if (eL2) throw eL2; }
        await logAct('เชื่อมใบสมัครกับพนักงานที่มีอยู่', code, a.full_name + ' · รหัส ' + code + ' · สาขา ' + branch);
        return { ok: true, emp_id: code, linked: true };
      }
      return { ok: false, error: 'รหัส ' + code + ' ถูกใช้แล้ว (' + (dup.name || '') + ')', code_exists: true, exist_name: dup.name || '' };
    }

    const emp = {
      emp_id: code, name: a.full_name, nickname: a.nickname || null,
      phone: a.phone || null, address: a.address || null, id_card: a.id_card || null,
      emergency_name: a.emergency_name || null, emergency_phone: a.emergency_phone || null,
      branch_id: branch, active: true, start_date: startDate,
      default_shift: opt.default_shift || null,
      photo_url: a.photo_url || null, idcard_url: a.idcard_url || null,
      house_url: a.house_url || null, edu_url: a.edu_url || null,
    };
    const { error: e1 } = await sb().from('employees').insert(emp);
    if (e1) throw e1;
    // เก็บวันเริ่มงานไว้ที่ใบสมัครด้วย (ไว้ตรวจย้อนหลังว่านัดวันไหน)
    const patch = { status: 'hired', hired_emp_id: code, updated_at: new Date().toISOString() };
    const { error: e2 } = await sb().from('applicants').update({ ...patch, start_date: startDate }).eq('id', id);
    if (e2) {
      // เผื่อคอลัมน์ start_date ยังไม่มีในตาราง applicants — อัปเดตเฉพาะสถานะ
      const { error: e2b } = await sb().from('applicants').update(patch).eq('id', id);
      if (e2b) throw e2b;
    }
    // ★ 25 ก.ย. 69 — พนักงานใหม่: ตั้งใบเบิกเสื้อพนักงานรอ ผจก. นำจ่ายให้เลย (ไซส์ว่าง ให้ ผจก. ระบุ)
    await _shirtAutoForNewHire(code, a.nickname || a.full_name, branch, '');
    await logAct('รับผู้สมัครเข้าทำงาน', code, a.full_name + ' · สาขา ' + branch + ' · เริ่มงาน ' + startDate);
    return { ok: true, emp_id: code, start_date: startDate };
  }
  // ลบใบสมัคร (สำหรับใบซ้ำ/ไม่ผ่าน เพื่อไม่ให้รก) — ลบได้เฉพาะที่ "ยังไม่รับเข้าทำงาน"
  //   ถ้ารับเข้าแล้ว (เป็นพนักงาน) ห้ามลบใบสมัครที่นี่ → ต้องไปลบที่หน้าพนักงานแทน (กันข้อมูลพนักงานหลุด)
  // ============================================================
  // ★ 21 ต.ค. 69 — ถังขยะใบสมัคร
  //   เดิมปุ่มลบ = DELETE จริง กดพลาดแล้วจบ (เกิดขึ้นมาแล้วกับใบสมัคร 1 ใบ)
  //   ใหม่: ลบ = ใส่เวลาไว้ที่ deleted_at (ซ่อนจากทุกหน้า) · กู้คืนได้ · ครบ 30 วันค่อยลบถาวรอัตโนมัติ
  //   หมายเหตุ: ไฟล์เอกสารใน Storage ไม่ถูกลบทั้งตอนลงถังขยะและตอนลบถาวร (เผื่อต้องกู้)
  // ============================================================
  const AP_TRASH_DAYS = 30;
  // ★ กันพลาดลำดับติดตั้ง: ถ้าอัปไฟล์เว็บก่อนรัน SQL เพิ่มคอลัมน์ deleted_at
  //   หน้ารับสมัครงานจะต้องไม่พัง — ตรวจครั้งเดียวแล้วจำไว้
  let _apSoftDel = null;
  async function apHasTrash() {
    if (_apSoftDel !== null) return _apSoftDel;
    const r = await sb().from('applicants').select('id').is('deleted_at', null).limit(1);
    _apSoftDel = !r.error;
    if (r.error) console.warn('[ถังขยะใบสมัคร] ยังไม่มีคอลัมน์ deleted_at — ต้องรัน applicants_trash_setup.sql ก่อน');
    return _apSoftDel;
  }
  let _apPurgedAt = 0;
  async function apPurgeOldTrash() {
    if (Date.now() - _apPurgedAt < 3600000) return;           // เช็กอย่างมากชั่วโมงละครั้ง ไม่ให้ถ่วงทุกครั้งที่เปิดหน้า
    _apPurgedAt = Date.now();
    try {
      const cut = new Date(Date.now() - AP_TRASH_DAYS * 86400000).toISOString();
      const { data: old } = await sb().from('applicants').select('id,full_name').lt('deleted_at', cut).limit(200);
      if (!old || !old.length) return;
      await sb().from('applicants').delete().in('id', old.map(o => o.id));
      await logAct('ล้างถังขยะใบสมัครอัตโนมัติ', null, 'ลบถาวร ' + old.length + ' ใบ (อยู่ในถังขยะเกิน ' + AP_TRASH_DAYS + ' วัน)');
    } catch (e) { console.warn('apPurgeOldTrash', e); }
  }
  async function hrApplicantDelete(id, auth) {
    { const g = await _apGate(auth); if (g.err) return { ok: false, error: g.err };
      if (g.actor.role === 'mgr') return { ok: false, error: 'การลบใบสมัครเป็นสิทธิ์ของสำนักงาน' }; }
    if (!id) return { ok: false, error: 'ไม่ระบุใบสมัคร' };
    const { data: a } = await sb().from('applicants').select('id,full_name,status,hired_emp_id,deleted_at').eq('id', id).maybeSingle();
    if (!a) return { ok: false, error: 'ไม่พบใบสมัคร' };
    if (a.deleted_at) return { ok: true, already: true };
    if (a.status === 'hired' || a.hired_emp_id) return { ok: false, error: 'ผู้สมัครนี้รับเข้าทำงานแล้ว ลบใบสมัครไม่ได้ — หากต้องการนำออกให้ไปลบที่หน้าพนักงาน' };
    if (!(await apHasTrash())) return { ok: false, error: 'ยังติดตั้งถังขยะใบสมัครไม่ครบ — ต้องรันไฟล์ applicants_trash_setup.sql ก่อน จึงจะลบได้ (กันลบแล้วกู้ไม่ได้)' };
    const { error } = await sb().from('applicants')
      .update({ deleted_at: new Date().toISOString(), deleted_by: 'สำนักงาน (HR)' }).eq('id', id);
    if (error) throw error;
    await logAct('ลบใบสมัคร (ลงถังขยะ)', null, (a.full_name || '') + ' · สถานะ ' + (a.status || '') + ' · กู้คืนได้ภายใน ' + AP_TRASH_DAYS + ' วัน');
    return { ok: true, trash_days: AP_TRASH_DAYS };
  }
  // รายการในถังขยะ
  async function hrApplicantsTrash(auth) {
    const g = await _apGate(auth); if (g.err) return { ok: false, error: g.err };
    if (g.actor.role === 'mgr') return { ok: false, error: 'ถังขยะใบสมัครเป็นสิทธิ์ของสำนักงาน' };
    await apPurgeOldTrash();
    const [aR, brR] = await Promise.all([
      sb().from('applicants').select('*').not('deleted_at', 'is', null).order('deleted_at', { ascending: false }).limit(300),
      sb().from('branches').select('branch_id,name'),
    ]);
    if (aR.error) throw aR.error;
    const brName = {}; (brR.data || []).forEach(b => { brName[b.branch_id] = b.name; });
    const now = Date.now();
    const rows = (aR.data || []).map(a => ({
      ...a,
      branch_name: brName[a.branch_id] || a.branch_id || '—',
      days_left: Math.max(0, AP_TRASH_DAYS - Math.floor((now - new Date(a.deleted_at).getTime()) / 86400000)),
    }));
    return { ok: true, rows, trash_days: AP_TRASH_DAYS };
  }
  // กู้คืนจากถังขยะ
  async function hrApplicantRestore(id, auth) {
    const g = await _apGate(auth); if (g.err) return { ok: false, error: g.err };
    if (g.actor.role === 'mgr') return { ok: false, error: 'การกู้คืนใบสมัครเป็นสิทธิ์ของสำนักงาน' };
    if (!id) return { ok: false, error: 'ไม่ระบุใบสมัคร' };
    const { data: a } = await sb().from('applicants').select('id,full_name,deleted_at').eq('id', id).maybeSingle();
    if (!a) return { ok: false, error: 'ไม่พบใบสมัคร — อาจถูกลบถาวรไปแล้ว' };
    if (!a.deleted_at) return { ok: true, already: true };
    const { error } = await sb().from('applicants').update({ deleted_at: null, deleted_by: null }).eq('id', id);
    if (error) throw error;
    await logAct('กู้คืนใบสมัคร', null, a.full_name || '');
    return { ok: true };
  }
  // ลบถาวรจากถังขยะ (ตั้งใจลบเอง ไม่ต้องรอครบ 30 วัน)
  async function hrApplicantPurge(id, auth) {
    const g = await _apGate(auth); if (g.err) return { ok: false, error: g.err };
    if (g.actor.role === 'mgr') return { ok: false, error: 'การลบถาวรเป็นสิทธิ์ของสำนักงาน' };
    if (!id) return { ok: false, error: 'ไม่ระบุใบสมัคร' };
    const { data: a } = await sb().from('applicants').select('id,full_name,deleted_at').eq('id', id).maybeSingle();
    if (!a) return { ok: false, error: 'ไม่พบใบสมัคร' };
    if (!a.deleted_at) return { ok: false, error: 'ใบสมัครนี้ยังไม่อยู่ในถังขยะ' };
    const { error } = await sb().from('applicants').delete().eq('id', id);
    if (error) throw error;
    await logAct('ลบใบสมัครถาวร', null, (a.full_name || '') + ' · ลบจากถังขยะ (ไฟล์เอกสารยังอยู่ใน Storage)');
    return { ok: true };
  }
  // ---------- ตำแหน่งงาน (สำหรับหน้าสมัคร) ----------
  // ============================================================
  // ★ 26 พ.ย. 69 — ประเมินการสัมภาษณ์งาน (สุ่มคำถาม + ให้คะแนน)
  //   เสียบอยู่ระหว่าง "นัดสัมภาษณ์" กับ "รับเข้าทำงาน/ไม่ผ่าน" ของเดิม ไม่แตะ flow เดิม
  //   สิทธิ์: ผจก. เปิดรอบ/ให้คะแนน/ส่งผลของสาขาตัวเองได้ (เป็นคนสัมภาษณ์จริง)
  //           ส่วนการตัดสิน "ไม่ผ่าน" + ส่ง SMS และ "รับเข้าทำงาน" ยังเป็นของสำนักงานเหมือนเดิม
  //   ยังไม่ได้รัน interview_eval.sql → ทุกฟังก์ชันคืน missing:true ไม่ใช่ error ให้หน้าเว็บพัง
  // ============================================================
  // ★ 27 พ.ย. 69 — เดิมเหมาว่าพังเพราะยังไม่ได้ติดตั้งเสมอ ทำให้ปัญหาอื่น (เน็ตหลุด · สิทธิ์ · โค้ดค้าง cache)
  //   ขึ้นข้อความ "ให้ไปรัน SQL" ทั้งที่รันไปแล้ว — ตอนนี้แยกให้ชัดว่าตารางหายจริงหรือพังด้วยเหตุอื่น
  function _ivErrIsMissing(e) {
    if (!e) return true;
    const t = (String((e && (e.message || e.msg)) || '') + ' ' + String((e && (e.code || e.hint)) || '')).toLowerCase();
    return t.indexOf('42p01') >= 0 || t.indexOf('pgrst205') >= 0 || t.indexOf('pgrst202') >= 0
        || t.indexOf('schema cache') >= 0 || t.indexOf('does not exist') >= 0
        || t.indexOf('could not find the table') >= 0 || t.indexOf('relation') >= 0 && t.indexOf('not exist') >= 0;
  }
  // ★ 27 พ.ย. 69 — เวลาพัง ให้ไล่ยิงทีละตารางแล้วรายงานกลับว่าตารางไหนพังเพราะอะไร
  //   จะได้ไม่ต้องเดากันว่า "รัน SQL แล้วแต่ยังขึ้นว่าไม่ได้รัน" เกิดจากอะไร
  const IV_VER = 'v318';
  async function _ivProbe() {
    const out = [];
    for (const n of ['iv_section', 'iv_question', 'iv_knockout', 'iv_config', 'iv_session']) {
      try {
        const r = await sb().from(n).select('*', { count: 'exact', head: true });
        out.push(n + ': ' + (r.error
          ? ('พัง ' + (r.error.code || '') + ' ' + String(r.error.message || '').slice(0, 90))
          : ((r.count == null ? '?' : r.count) + ' แถว')));
      } catch (e) { out.push(n + ': พัง ' + String((e && e.message) || e).slice(0, 90)); }
    }
    try { out.push('client: ' + (_payCtx ? 'payroll' : 'ปกติ') + ' · ' + String((window.SUPABASE_CONFIG || {}).url || '').replace(/^https?:\/\//, '').slice(0, 30)); } catch (e) {}
    return out;
  }
  async function _ivMissing(e) {
    const probe = await _ivProbe();
    if (!_ivErrIsMissing(e)) {
      return { ok: false, ver: IV_VER, probe, error: 'อ่านข้อมูลแบบประเมินไม่สำเร็จ: ' + String((e && (e.message || e.code)) || 'ไม่ทราบสาเหตุ') };
    }
    return { ok: false, missing: true, ver: IV_VER, probe,
      error: 'ยังไม่ได้ติดตั้งระบบประเมินสัมภาษณ์ — ต้องรันไฟล์ supabase/interview_eval.sql ก่อน' };
  }
  // กันข้อตัดสิทธิ์ซ้ำ (เผื่อรันไฟล์ติดตั้งซ้ำ) — ซ้ำข้อความไหนเอาตัวแรกพอ
  function _ivUniq(rows) {
    const seen = {}, out = [];
    (rows || []).forEach(k => { const t = String(k.label || '').trim(); if (seen[t]) return; seen[t] = 1; out.push(k); });
    return out;
  }
  // คะแนน 1-5 ของแต่ละส่วน → เปอร์เซ็นต์ (ข้อที่ไม่ได้ถาม/0 ไม่นับทั้งตัวตั้งและตัวหาร)
  function _ivCalc(sections, questions, scores) {
    const byId = {}; (questions || []).forEach(q => { byId[String(q.id)] = q; });
    const per = {}, secPct = {};
    Object.keys(scores || {}).forEach(k => {
      const n = Number(scores[k]);
      if (!(n >= 1 && n <= 5)) return;                 // 0 / ว่าง = ไม่ได้ถาม
      const q = byId[k]; if (!q) return;
      const s = per[q.section] || (per[q.section] = { sum: 0, cnt: 0 });
      s.sum += n; s.cnt += 1;
    });
    let num = 0, den = 0, gateFail = null;
    (sections || []).forEach(sec => {
      const p = per[sec.key];
      if (!p || !p.cnt) return;                        // ส่วนที่ไม่ได้ให้คะแนนเลย → ตัดออกจากการคิด
      const pct = (p.sum / (p.cnt * 5)) * 100;
      secPct[sec.key] = Math.round(pct * 10) / 10;
      const w = Number(sec.weight) || 0;
      num += pct * w; den += w;
      if (sec.gate_min != null && pct < Number(sec.gate_min) && !gateFail) {
        gateFail = { key: sec.key, name: sec.name, pct: Math.round(pct * 10) / 10, min: Number(sec.gate_min) };
      }
    });
    return { total: den ? Math.round((num / den) * 10) / 10 : null, secPct, gateFail, scored: den > 0 };
  }

  // คลังคำถาม + ส่วน + ข้อตัดสิทธิ์ + เกณฑ์ (ใช้ทั้งหน้าประเมินและหน้าตั้งค่า)
  async function hrIvBank(p, auth) {
    p = p || {};
    const g = await _apGate(auth); if (g.err) return { ok: false, error: g.err };
    let sections, questions, kos, cfgs;
    try {
      const [rs, rq, rk, rc] = await Promise.all([
        sb().from('iv_section').select('key,name,weight,draw_n,sort,gate_min,active').order('sort'),
        sb().from('iv_question').select('id,section,position,question,probe,good_answer,sort,active').order('section').order('sort'),
        sb().from('iv_knockout').select('id,label,sort,active').order('sort'),
        sb().from('iv_config').select('position,pass_pct'),
      ]);
      if (rs.error || rq.error || rk.error || rc.error) return await _ivMissing(rs.error || rq.error || rk.error || rc.error);
      sections = rs.data || []; questions = rq.data || []; kos = rk.data || []; cfgs = rc.data || [];
    } catch (e) { return await _ivMissing(e); }
    if (!sections.length) return { ok: false, ver: IV_VER, probe: await _ivProbe(),
      error: 'ตาราง iv_section มีอยู่แต่ไม่มีข้อมูลเลย — ให้รัน supabase/interview_eval.sql ซ้ำอีกครั้ง (รันซ้ำได้ ไม่ทับคำถามที่แก้ไว้)' };
    const passBy = {}; cfgs.forEach(c => { passBy[String(c.position || '')] = Number(c.pass_pct); });
    return {
      ok: true, ver: IV_VER, sections, questions, knockouts: _ivUniq(kos), configs: cfgs,
      pass_pct: (passBy[String(p.position || '')] != null ? passBy[String(p.position || '')] : (passBy[''] != null ? passBy[''] : 70)),
      is_hq: g.actor.role !== 'mgr',
    };
  }

  // เปิดรอบสัมภาษณ์ — มีอยู่แล้วคืนของเดิม (ชุดคำถามถูกล็อก) ยังไม่มีก็สุ่มใหม่แล้วล็อก
  async function hrIvOpen(p, auth) {
    p = p || {};
    if (!p.applicant_id) return { ok: false, error: 'ไม่ระบุผู้สมัคร' };
    const g = await _apGate(auth); if (g.err) return { ok: false, error: g.err };
    const bad = await _apAssertOwn(g.actor, p.applicant_id); if (bad) return { ok: false, error: bad };
    const bank = await hrIvBank({ position: p.position }, auth);
    if (!bank.ok) return bank;

    let sess = null;
    try {
      const { data, error } = await sb().from('iv_session').select('*').eq('applicant_id', p.applicant_id).maybeSingle();
      if (error) return await _ivMissing(error);
      sess = data || null;
    } catch (e) { return await _ivMissing(e); }

    if (!sess) {
      const { data: a } = await sb().from('applicants').select('id,full_name,position,branch_id').eq('id', p.applicant_id).maybeSingle();
      if (!a) return { ok: false, error: 'ไม่พบใบสมัคร' };
      const pos = String(a.position || '');
      const picked = [];
      bank.sections.filter(s => s.active !== false).forEach(sec => {
        // คำถามของส่วนนี้ที่ใช้กับตำแหน่งนี้ได้ (ว่าง = ทุกตำแหน่ง)
        const pool = bank.questions.filter(q => q.active !== false && q.section === sec.key
          && (!q.position || String(q.position) === pos));
        const n = Number(sec.draw_n) || 0;
        if (n <= 0 || n >= pool.length) { pool.forEach(q => picked.push(q.id)); return; }  // 0 = ถามทุกข้อ
        const bag = pool.slice();
        for (let i = 0; i < n && bag.length; i++) picked.push(bag.splice(Math.floor(Math.random() * bag.length), 1)[0].id);
      });
      const row = {
        applicant_id: p.applicant_id, branch_id: String(a.branch_id || ''), position: pos,
        interviewer: String(p.interviewer || ''), questions: picked,
      };
      try {
        const { data: ins, error } = await sb().from('iv_session').insert(row).select('*').maybeSingle();
        if (error) throw error;
        sess = ins;
      } catch (e) {
        // ชนกันเพราะเปิดพร้อมกัน 2 เครื่อง → อ่านของที่มีอยู่แทน
        const { data: again } = await sb().from('iv_session').select('*').eq('applicant_id', p.applicant_id).maybeSingle();
        if (!again) return { ok: false, error: (e && e.message) || 'เปิดรอบสัมภาษณ์ไม่สำเร็จ' };
        sess = again;
      }
      await logAct('เปิดรอบประเมินสัมภาษณ์', null, '#' + p.applicant_id + ' · สุ่ม ' + picked.length + ' ข้อ');
    }

    // ส่งเฉพาะคำถามที่ถูกล็อกไว้ เรียงตามลำดับส่วน
    const ids = (sess.questions || []).map(String);
    const secOrder = {}; bank.sections.forEach((s, i) => { secOrder[s.key] = i; });
    const qs = bank.questions.filter(q => ids.indexOf(String(q.id)) >= 0)
      .sort((a, b) => (secOrder[a.section] - secOrder[b.section]) || (a.sort - b.sort));
    const calc = _ivCalc(bank.sections, qs, sess.scores || {});
    return {
      ok: true, session: sess, questions: qs, sections: bank.sections,
      knockouts: bank.knockouts.filter(k => k.active !== false),
      pass_pct: bank.pass_pct, is_hq: bank.is_hq, calc,
    };
  }

  // บันทึกคะแนนระหว่างสัมภาษณ์ (กดได้บ่อย ๆ ไม่สรุปผล)
  async function hrIvSave(p, auth) {
    p = p || {};
    if (!p.applicant_id) return { ok: false, error: 'ไม่ระบุผู้สมัคร' };
    const g = await _apGate(auth); if (g.err) return { ok: false, error: g.err };
    const bad = await _apAssertOwn(g.actor, p.applicant_id); if (bad) return { ok: false, error: bad };
    const patch = {};
    if (p.scores && typeof p.scores === 'object') patch.scores = p.scores;
    if (Array.isArray(p.knockouts)) patch.knockouts = p.knockouts;
    if (p.note !== undefined) patch.note = String(p.note || '');
    if (p.interviewer !== undefined) patch.interviewer = String(p.interviewer || '');
    if (!Object.keys(patch).length) return { ok: true, nothing: true };
    try {
      const { error } = await sb().from('iv_session').update(patch).eq('applicant_id', p.applicant_id);
      if (error) throw error;
    } catch (e) { return { ok: false, error: (e && e.message) || 'บันทึกไม่สำเร็จ' }; }
    return { ok: true };
  }

  // สรุปผล — คำนวณคะแนน เทียบเกณฑ์ แล้วบันทึก (ยังไม่เปลี่ยนสถานะใบสมัคร)
  async function hrIvSubmit(p, auth) {
    p = p || {};
    if (!p.applicant_id) return { ok: false, error: 'ไม่ระบุผู้สมัคร' };
    const g = await _apGate(auth); if (g.err) return { ok: false, error: g.err };
    const bad = await _apAssertOwn(g.actor, p.applicant_id); if (bad) return { ok: false, error: bad };
    const r = await hrIvOpen({ applicant_id: p.applicant_id }, auth);
    if (!r.ok) return r;
    const sess = r.session;
    const scores = (p.scores && typeof p.scores === 'object') ? p.scores : (sess.scores || {});
    const kos = Array.isArray(p.knockouts) ? p.knockouts : (sess.knockouts || []);
    const calc = _ivCalc(r.sections, r.questions, scores);
    if (!calc.scored && !kos.length) return { ok: false, error: 'ยังไม่ได้ให้คะแนนสักข้อ' };

    const koLabels = r.knockouts.filter(k => kos.map(String).indexOf(String(k.id)) >= 0).map(k => k.label);
    let result = 'pass', why = [];
    if (koLabels.length) { result = 'fail'; why.push('ข้อตัดสิทธิ์: ' + koLabels.join(' · ')); }
    if (calc.gateFail) { result = 'fail'; why.push(calc.gateFail.name + ' ได้ ' + calc.gateFail.pct + '% (ต่ำกว่าขั้นต่ำ ' + calc.gateFail.min + '%)'); }
    if (calc.total != null && calc.total < Number(r.pass_pct)) { result = 'fail'; why.push('คะแนนรวม ' + calc.total + '% (เกณฑ์ ' + r.pass_pct + '%)'); }

    const patch = {
      scores, knockouts: kos, total_pct: calc.total, section_pct: calc.secPct,
      result, fail_reason: why.join(' · '), submitted_at: new Date().toISOString(),
      decided_by: (g.actor.role === 'mgr' ? ('ผจก. ' + (g.actor.emp_id || '')) : 'สนง.ใหญ่ (HR)'),
    };
    if (p.note !== undefined) patch.note = String(p.note || '');
    try {
      const { error } = await sb().from('iv_session').update(patch).eq('applicant_id', p.applicant_id);
      if (error) throw error;
    } catch (e) { return { ok: false, error: (e && e.message) || 'บันทึกผลไม่สำเร็จ' }; }
    await logAct('สรุปผลประเมินสัมภาษณ์', null, '#' + p.applicant_id + ' · ' + (result === 'pass' ? 'ผ่าน' : 'ไม่ผ่าน') + ' ' + (calc.total != null ? calc.total + '%' : ''));
    return { ok: true, result, total: calc.total, section_pct: calc.secPct, pass_pct: r.pass_pct, why: why, knockouts: koLabels };
  }

  // สุ่มคำถามชุดใหม่ — เฉพาะรอบที่ยังไม่ได้สรุปผล และต้องระบุเหตุผล (กันสุ่มจนกว่าจะได้ชุดที่ชอบ)
  async function hrIvRedraw(p, auth) {
    p = p || {};
    if (!p.applicant_id) return { ok: false, error: 'ไม่ระบุผู้สมัคร' };
    const g = await _apGate(auth); if (g.err) return { ok: false, error: g.err };
    const bad = await _apAssertOwn(g.actor, p.applicant_id); if (bad) return { ok: false, error: bad };
    try {
      const { data: s } = await sb().from('iv_session').select('result,submitted_at').eq('applicant_id', p.applicant_id).maybeSingle();
      if (!s) return { ok: false, error: 'ยังไม่ได้เปิดรอบสัมภาษณ์' };
      if (s.submitted_at) return { ok: false, error: 'รอบนี้สรุปผลไปแล้ว สุ่มใหม่ไม่ได้' };
      const { error } = await sb().from('iv_session').delete().eq('applicant_id', p.applicant_id);
      if (error) throw error;
    } catch (e) { return { ok: false, error: (e && e.message) || 'สุ่มใหม่ไม่สำเร็จ' }; }
    await logAct('สุ่มคำถามสัมภาษณ์ใหม่', null, '#' + p.applicant_id + (p.reason ? (' · ' + p.reason) : ''));
    return await hrIvOpen({ applicant_id: p.applicant_id, interviewer: p.interviewer }, auth);
  }

  // บันทึกเวลาที่ส่ง SMS แจ้งผลไม่ผ่าน (ตัว SMS ส่งผ่าน edge function sms-send เหมือนของเดิม)
  async function hrIvSmsMark(p, auth) {
    p = p || {};
    if (!p.applicant_id) return { ok: false, error: 'ไม่ระบุผู้สมัคร' };
    const g = await _apGate(auth); if (g.err) return { ok: false, error: g.err };
    try { await sb().from('iv_session').update({ sms_sent_at: new Date().toISOString() }).eq('applicant_id', p.applicant_id); } catch (e) { }
    return { ok: true };
  }

  // ---------- หน้าตั้งค่า (สำนักงานเท่านั้น) ----------
  async function hrIvQuestionSave(p, auth) {
    p = p || {};
    const g = await _apGate(auth); if (g.err) return { ok: false, error: g.err };
    if (g.actor.role === 'mgr') return { ok: false, error: 'การแก้คลังคำถามเป็นสิทธิ์ของสำนักงาน' };
    const d = p.data || {};
    try {
      if (p.del) {
        if (!d.id) return { ok: false, error: 'ไม่ระบุคำถาม' };
        const { error } = await sb().from('iv_question').update({ active: false }).eq('id', d.id);
        if (error) throw error;
        await logAct('ปิดใช้คำถามสัมภาษณ์', null, '#' + d.id);
        return { ok: true };
      }
      if (!d.section || !String(d.question || '').trim()) return { ok: false, error: 'ระบุส่วนและคำถาม' };
      const row = {
        section: String(d.section), position: String(d.position || ''),
        question: String(d.question).trim(), probe: String(d.probe || '').trim(),
        good_answer: String(d.good_answer || '').trim(),
        sort: Number(d.sort) || 0, active: d.active !== false,
      };
      if (d.id) {
        const { error } = await sb().from('iv_question').update(row).eq('id', d.id);
        if (error) throw error;
      } else {
        const { error } = await sb().from('iv_question').insert(row);
        if (error) throw error;
      }
      await logAct('แก้คลังคำถามสัมภาษณ์', null, (d.id ? '#' + d.id : 'เพิ่มใหม่') + ' · ' + row.section);
      return { ok: true };
    } catch (e) { return { ok: false, error: (e && e.message) || 'บันทึกไม่สำเร็จ' }; }
  }
  async function hrIvSectionSave(p, auth) {
    p = p || {};
    const g = await _apGate(auth); if (g.err) return { ok: false, error: g.err };
    if (g.actor.role === 'mgr') return { ok: false, error: 'การแก้น้ำหนักคะแนนเป็นสิทธิ์ของสำนักงาน' };
    const rows = Array.isArray(p.sections) ? p.sections : [];
    if (!rows.length) return { ok: false, error: 'ไม่มีข้อมูล' };
    const sum = rows.reduce((n, r) => n + (Number(r.weight) || 0), 0);
    if (sum !== 100) return { ok: false, error: 'น้ำหนักรวมต้องได้ 100% พอดี (ตอนนี้ได้ ' + sum + '%)' };
    try {
      for (const r of rows) {
        if (!r.key) continue;
        const patch = { weight: Number(r.weight) || 0, draw_n: Math.max(0, Number(r.draw_n) || 0) };
        if (r.gate_min === '' || r.gate_min === null) patch.gate_min = null;
        else if (r.gate_min !== undefined) patch.gate_min = Math.max(0, Math.min(100, Number(r.gate_min) || 0));
        const { error } = await sb().from('iv_section').update(patch).eq('key', r.key);
        if (error) throw error;
      }
      if (p.pass_pct !== undefined) {
        const pct = Math.max(0, Math.min(100, Number(p.pass_pct) || 0));
        const { error } = await sb().from('iv_config').upsert(
          { position: String(p.position || ''), pass_pct: pct, updated_at: new Date().toISOString(), updated_by: 'สนง.ใหญ่ (HR)' },
          { onConflict: 'position' });
        if (error) throw error;
      }
      await logAct('แก้เกณฑ์ประเมินสัมภาษณ์', null, 'น้ำหนักรวม ' + sum + '%');
      return { ok: true };
    } catch (e) { return { ok: false, error: (e && e.message) || 'บันทึกไม่สำเร็จ' }; }
  }

  // ================= สอนงานพนักงานใหม่ (OJT 30 วัน) =================
  // ★ 3 ธ.ค. 69 — จากเอกสาร 2 ใบที่ใช้จริง: แผนการสอน 30 วัน + ใบรับรองสมรรถนะ 30 ข้อ
  //
  //   ⚠ เนื้อหาหัวข้อเป็นลิขสิทธิ์ CP ALL/ปัญญธารา — ไม่มีข้อความหัวข้ออยู่ในไฟล์นี้เลย
  //     ทุกอย่างอ่านจากตาราง ojt_skills / ojt_plan_days ที่นำเข้าทาง seed หรือหน้าตั้งค่า
  //
  //   หัวใจที่ต่างจากกระดาษ — แยก 4 ตัวเลขที่กระดาษรวมเป็นตัวเดียว
  //     cal_day    วันปฏิทินจากวันเริ่มงาน   → เส้นตาย 30 วันของ CP ALL
  //     work_days  วันที่เข้ากะจริง           → มีโอกาสสอนกี่วัน (อ่านจาก attendance)
  //     teach_days วันที่สอนจริง              → แผนเดินไปถึงไหน
  //     idle_days  เข้ากะแต่ไม่ได้สอน          → ติดขัดเพราะอะไร (ดูเหตุผลจาก ojt_skip_days)
  //   "วันที่ 12" บนกระดาษไม่เคยตรงกับความจริง เพราะคนใหม่ไม่ได้หยุดตรงวันที่ 7/14/21/28
  const OJT_SKIP_REASONS = ['ร้านยุ่ง', 'ของเข้าเยอะ', 'ผู้สอนคนละผลัด', 'พนักงานใหม่ลา', 'เหตุสุดวิสัยอื่น ๆ'];
  const OJT_LV = { 1: 'ปรับปรุง', 2: 'ปฏิบัติได้ตามมาตรฐาน', 3: 'ปฏิบัติได้คล่องแคล่ว' };

  function _ojtMissing(e) {
    const m = String((e && (e.message || e.code)) || '');
    if (/ojt_/i.test(m) && /does not exist|42P01/i.test(m)) {
      return { ok: false, missing: true,
        error: 'ยังไม่ได้ติดตั้งเมนูสอนงานพนักงานใหม่ — ต้องรันไฟล์ supabase/ojt.sql ก่อน (เมนูอื่นยังใช้ได้ปกติ)' };
    }
    return { ok: false, error: 'อ่านข้อมูลสอนงานไม่สำเร็จ: ' + (m || 'ไม่ทราบสาเหตุ') };
  }
  const _ojtNum = v => (v == null || v === '' || isNaN(Number(v))) ? null : Number(v);
  function _ojtAddDays(d, n) {
    const t = new Date(String(d) + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + Number(n || 0));
    return t.toISOString().slice(0, 10);
  }
  async function _ojtCfg() {
    const out = { version: '2026', days: 30, pass: 60, within: 45 };
    try {
      const { data } = await sb().from('app_settings').select('key,value')
        .in('key', ['ojt_version', 'ojt_days', 'ojt_pass_score', 'ojt_new_within']);
      (data || []).forEach(r => {
        if (r.key === 'ojt_version') out.version = String(r.value || '2026');
        if (r.key === 'ojt_days')    out.days = Number(r.value) || 30;
        if (r.key === 'ojt_pass_score') out.pass = Number(r.value) || 0;
        if (r.key === 'ojt_new_within') out.within = Number(r.value) || 45;
      });
    } catch (e) { /* ยังไม่มีค่าตั้งต้นก็ใช้ค่าในโค้ด */ }
    return out;
  }

  // ผู้ใช้คนนี้เป็น ผจก.จริงไหม — ใช้ตัดสินว่าติ๊กแล้วต้องรอยืนยันหรือไม่ และรับรองจบได้ไหม
  //   ผู้ช่วย/หัวหน้าผลัดที่ได้รับ manager_pin จะเข้ามาได้ แต่ is_manager ยังเป็น false
  async function _ojtActor(auth) {
    const g = await _apGate(auth); if (g.err) return { err: g.err };
    const a = g.actor;
    if (a.role !== 'mgr') return { actor: a, isMgr: true, isHq: true };   // สำนักงานถือว่ารับรองได้
    let isMgr = false;
    try {
      const { data } = await sb().from('employees_pub').select('is_manager').eq('emp_id', a.emp_id).maybeSingle();
      isMgr = !!(data && data.is_manager);
    } catch (e) { /* อ่านไม่ได้ ถือว่าไม่ใช่ ผจก. เพื่อความปลอดภัย */ }
    return { actor: a, isMgr, isHq: false };
  }

  // ---------- นับวันจากการลงเวลาจริง ----------
  //   work_days = วันที่มี check_in ตั้งแต่วันเริ่มงาน (นับวันไม่ซ้ำ ไม่ใช่นับแถว — ควบกะไม่นับสองครั้ง)
  async function _ojtDays(en, today) {
    const out = { work_days: 0, work_list: [], teach_days: 0, teach_list: [], skip_days: 0, idle_days: 0 };
    const end = today;
    try {
      const rows = await fetchPaged(() => sb().from('attendance')
        .select('work_date').eq('emp_id', en.emp_id).not('check_in', 'is', null)
        .gte('work_date', en.start_date).lte('work_date', end).order('work_date'));
      out.work_list = [...new Set((rows || []).map(r => r.work_date))].sort();
      out.work_days = out.work_list.length;
    } catch (e) { /* ไม่มีข้อมูลลงเวลาก็นับเป็น 0 */ }
    return out;
  }

  // ---------- อ่านหลักสูตร (หัวข้อ + แผนรายวัน) ----------
  async function _ojtCourse(version) {
    const [sk, pl] = await Promise.all([
      sb().from('ojt_skills').select('*').eq('version', version).eq('active', true).order('seq'),
      sb().from('ojt_plan_days').select('*').eq('version', version).order('day_no'),
    ]);
    if (sk.error) throw sk.error;
    if (pl.error) throw pl.error;
    return { skills: sk.data || [], plan: pl.data || [] };
  }

  // ================= อ่านใบสอนงานของคนเดียว =================
  async function hrOjtGet(p, auth) {
    p = p || {};
    const g = await _ojtActor(auth); if (g.err) return { ok: false, error: g.err };
    const empId = String(p.emp_id || '').trim();
    if (!empId) return { ok: false, error: 'ไม่ระบุพนักงาน' };
    const cfg = await _ojtCfg(), today = bkkToday();
    try {
      const { data: emp } = await sb().from('employees_pub')
        .select('emp_id,name,nickname,branch_id,start_date,position,active').eq('emp_id', empId).maybeSingle();
      if (!emp) return { ok: false, error: 'ไม่พบพนักงานรหัสนี้' };
      if (!g.isHq && String(emp.branch_id) !== String(g.actor.branch_id))
        return { ok: false, error: 'ดูได้เฉพาะพนักงานในสาขาของตัวเอง' };

      let { data: en, error: e1 } = await sb().from('ojt_enrollments').select('*').eq('emp_id', empId).maybeSingle();
      if (e1) return _ojtMissing(e1);

      // เปิดใบให้เมื่อผู้สอนเปิดดูครั้งแรก (ไม่สร้างเงียบ ๆ ตอนอ่านรายการรวม)
      if (!en && p.open) {
        if (!emp.start_date) return { ok: false, error: 'พนักงานคนนี้ยังไม่มีวันเริ่มงานในระบบ — ใส่วันเริ่มงานก่อน' };
        const row = { emp_id: empId, emp_name: emp.nickname || emp.name || empId, branch_id: emp.branch_id,
          start_date: emp.start_date, version: cfg.version, period_days: cfg.days,
          due_date: _ojtAddDays(emp.start_date, cfg.days), status: 'open',
          created_by: g.actor.name, trainer_emp: g.isHq ? null : g.actor.emp_id,
          trainer_name: g.isHq ? null : g.actor.name };
        const { data: ins, error: e2 } = await sb().from('ojt_enrollments').insert(row).select('*').maybeSingle();
        if (e2) return _ojtMissing(e2);
        en = ins;
        await logAct('เปิดใบสอนงาน OJT', empId, (emp.nickname || emp.name || empId) + ' ครบกำหนด ' + row.due_date);
      }
      if (!en) return { ok: true, enrolled: false, emp, cfg, today };

      const course = await _ojtCourse(en.version || cfg.version);
      const [mkR, lgR, spR] = await Promise.all([
        sb().from('ojt_marks').select('*').eq('enroll_id', en.id),
        sb().from('ojt_mark_log').select('*').eq('enroll_id', en.id).order('id'),
        sb().from('ojt_skip_days').select('*').eq('enroll_id', en.id).order('work_date'),
      ]);
      if (mkR.error) return _ojtMissing(mkR.error);
      const marks = mkR.data || [], logs = lgR.data || [], skips = spR.data || [];
      const byId = {}; marks.forEach(m => { byId[m.skill_id] = m; });

      const d = await _ojtDays(en, today);
      const teachSet = new Set(marks.map(m => m.taught_on));
      d.teach_list = [...teachSet].sort();
      d.teach_days = d.teach_list.length;
      d.skip_days = skips.length;
      // เข้ากะแล้วแต่วันนั้นไม่มีการสอนเลย
      const skipSet = new Set(skips.map(s => s.work_date));
      const idle = d.work_list.filter(x => !teachSet.has(x));
      d.idle_days = idle.length;
      d.idle_list = idle;
      d.idle_unexplained = idle.filter(x => !skipSet.has(x));

      // สถานะรายวัน สำหรับแถบวัน
      //   ★ รวมทุกวันที่มีร่องรอย: วันเข้ากะ + วันที่สอน + วันที่บันทึกว่าไม่ได้สอน
      //     ถ้าเอาเฉพาะวันเข้ากะ สิ่งที่บันทึกไว้ในวันที่ยังไม่มีแถวลงเวลาจะหายไปเงียบ ๆ
      const workSet = new Set(d.work_list);
      const allDays = [...new Set([].concat(d.work_list, [...teachSet], [...skipSet]))].sort();
      const dayState = allDays.map(x => ({
        date: x,
        state: teachSet.has(x) ? 'taught' : (skipSet.has(x) ? 'skip' : 'idle'),
        worked: workSet.has(x),
        n: marks.filter(m => m.taught_on === x).length,
        reason: (skips.find(s => s.work_date === x) || {}).reason || '',
      }));

      const calDay = Math.max(1, Math.round((Date.parse(today + 'T00:00:00Z') - Date.parse(en.start_date + 'T00:00:00Z')) / 86400000) + 1);
      const dueDate = en.extend_to || en.due_date;
      const daysLeft = Math.round((Date.parse(dueDate + 'T00:00:00Z') - Date.parse(today + 'T00:00:00Z')) / 86400000);

      const skills = course.skills.map(s => {
        const m = byId[s.id] || null;
        return { id: s.id, seq: s.seq, group_seq: s.group_seq, group_name: s.group_name,
          title: s.title, hint: s.hint || '', need_photo: !!s.need_photo,
          level: m ? m.level : 0, taught_on: m ? m.taught_on : null,
          taught_by_name: m ? (m.taught_by_name || '') : '', shift: m ? (m.shift || '') : '',
          note: m ? (m.note || '') : '', photos: m ? (m.photos || []) : [],
          attempt: m ? m.attempt : 0,
          need_confirm: !!(m && !m.confirmed_at),
          acked: !!(m && m.ack_at),
          redo: !!(m && m.level === 1),
          history: logs.filter(l => String(l.skill_id) === String(s.id))
            .map(l => ({ level: l.level, on: l.taught_on, by: l.taught_by_name || '', attempt: l.attempt, note: l.note || '' })),
        };
      });

      const done = skills.filter(x => x.level > 0);
      const score = done.reduce((a, x) => a + x.level, 0);
      const full = skills.length * 3;
      const redo = skills.filter(x => x.redo);
      const waitConfirm = skills.filter(x => x.level > 0 && x.need_confirm);
      const waitAck = skills.filter(x => x.level > 0 && !x.acked && !x.need_confirm);

      // แผนของวันนี้ = วันสอนถัดไป (ไม่ใช่วันปฏิทิน)
      const planNo = Math.min(course.plan.length || cfg.days, d.teach_days + 1);
      const planToday = course.plan.find(x => x.day_no === planNo) || null;
      const planSeqs = planToday ? (planToday.skill_seqs || []) : [];
      const suggest = skills.filter(x => planSeqs.includes(x.seq) && x.level === 0)
        .concat(redo).filter((v, i, a) => a.indexOf(v) === i);

      // เงื่อนไขรับรอง — ต้องครบทั้งสองอย่างตามที่ตกลงไว้
      const can = { all_taught: done.length === skills.length && skills.length > 0,
        no_level1: redo.length === 0, score_ok: score >= cfg.pass,
        no_wait: waitConfirm.length === 0 };
      can.ok = can.all_taught && can.no_level1 && can.score_ok && can.no_wait;

      return { ok: true, enrolled: true, emp, en, cfg, today,
        can_mark: true, can_confirm: g.isMgr, can_certify: g.isMgr, is_hq: g.isHq,
        actor: { emp_id: g.actor.emp_id, name: g.actor.name, is_mgr: g.isMgr },
        days: { cal_day: calDay, period: en.period_days || cfg.days, due_date: dueDate, days_left: daysLeft,
                work: d.work_days, teach: d.teach_days, idle: d.idle_days,
                idle_unexplained: d.idle_unexplained.length, skip: d.skip_days, states: dayState },
        plan: { day_no: planNo, total: course.plan.length, row: planToday, suggest_ids: suggest.map(x => x.id) },
        plan_all: course.plan,
        skills, score, full, done: done.length, count: skills.length,
        redo_ids: redo.map(x => x.id), wait_confirm: waitConfirm.length, wait_ack: waitAck.length,
        skips, can_certify_check: can, reasons: OJT_SKIP_REASONS };
    } catch (e) { return _ojtMissing(e); }
  }

  // ================= บันทึกผลประเมินรายข้อ =================
  async function hrOjtMark(p, auth) {
    p = p || {};
    const g = await _ojtActor(auth); if (g.err) return { ok: false, error: g.err };
    const enrollId = Number(p.enroll_id), skillId = Number(p.skill_id), level = Number(p.level);
    if (!enrollId || !skillId) return { ok: false, error: 'ข้อมูลไม่ครบ' };
    if (![1, 2, 3].includes(level)) return { ok: false, error: 'เลือกระดับความสามารถ 1 / 2 / 3 ก่อน' };
    const today = bkkToday();
    try {
      const { data: en, error: e0 } = await sb().from('ojt_enrollments').select('*').eq('id', enrollId).maybeSingle();
      if (e0) return _ojtMissing(e0);
      if (!en) return { ok: false, error: 'ไม่พบใบสอนงาน' };
      if (!g.isHq && String(en.branch_id) !== String(g.actor.branch_id))
        return { ok: false, error: 'แก้ได้เฉพาะพนักงานในสาขาของตัวเอง' };
      if (en.status === 'certified') return { ok: false, error: 'ใบนี้รับรองจบไปแล้ว แก้ไม่ได้ — ถ้าต้องแก้ ให้สำนักงานเปิดใบใหม่' };

      const { data: cur } = await sb().from('ojt_marks').select('*').eq('enroll_id', enrollId).eq('skill_id', skillId).maybeSingle();
      const attempt = cur ? (Number(cur.attempt) || 1) + 1 : 1;
      const row = { enroll_id: enrollId, skill_id: skillId, level,
        taught_on: today, taught_at: new Date().toISOString(),
        taught_by: g.actor.emp_id || '', taught_by_name: g.actor.name,
        shift: String(p.shift || '').slice(0, 20),
        note: String(p.note || '').slice(0, 500),
        photos: Array.isArray(p.photos) ? p.photos.slice(0, 6) : [],
        attempt,
        // ผจก.ติ๊กเอง = ยืนยันในตัว · ผู้ช่วย/หัวหน้าผลัดติ๊ก = ต้องรอ ผจก.ยืนยัน
        confirmed_by: g.isMgr ? g.actor.name : null,
        confirmed_at: g.isMgr ? new Date().toISOString() : null,
        ack_at: null,                       // ประเมินใหม่ = ต้องให้พนักงานรับทราบใหม่
      };
      const { error: e1 } = await sb().from('ojt_marks').upsert(row, { onConflict: 'enroll_id,skill_id' });
      if (e1) return _ojtMissing(e1);
      await sb().from('ojt_mark_log').insert({ enroll_id: enrollId, skill_id: skillId, level,
        taught_on: today, taught_by: row.taught_by, taught_by_name: row.taught_by_name,
        shift: row.shift, note: row.note, attempt });

      // ติ๊กวันไหน วันนั้นไม่ใช่ "วันที่ไม่ได้สอน" อีกต่อไป
      try { await sb().from('ojt_skip_days').delete().eq('enroll_id', enrollId).eq('work_date', today); } catch (e) {}

      await logAct('ประเมินสอนงาน OJT', en.emp_id,
        'ข้อ ' + skillId + ' ระดับ ' + level + ' (' + (OJT_LV[level] || '') + ')' + (attempt > 1 ? ' · ครั้งที่ ' + attempt : ''));
      return { ok: true, level, attempt, need_confirm: !g.isMgr,
        msg: (level === 1 ? 'บันทึกแล้ว — ข้อนี้จะค้างในคิว "ต้องสอนซ้ำ"' : 'บันทึกแล้ว')
             + (g.isMgr ? '' : ' · รอ ผจก.ยืนยัน') };
    } catch (e) { return _ojtMissing(e); }
  }

  // ================= ผจก.ยืนยันผลที่ผู้ช่วยติ๊กไว้ =================
  async function hrOjtConfirm(p, auth) {
    p = p || {};
    const g = await _ojtActor(auth); if (g.err) return { ok: false, error: g.err };
    if (!g.isMgr) return { ok: false, error: 'ยืนยันผลได้เฉพาะผู้จัดการร้าน' };
    const enrollId = Number(p.enroll_id);
    if (!enrollId) return { ok: false, error: 'ข้อมูลไม่ครบ' };
    try {
      const { data: en } = await sb().from('ojt_enrollments').select('id,branch_id,emp_id').eq('id', enrollId).maybeSingle();
      if (!en) return { ok: false, error: 'ไม่พบใบสอนงาน' };
      if (!g.isHq && String(en.branch_id) !== String(g.actor.branch_id))
        return { ok: false, error: 'ยืนยันได้เฉพาะสาขาของตัวเอง' };
      let q = sb().from('ojt_marks').update({ confirmed_by: g.actor.name, confirmed_at: new Date().toISOString() })
        .eq('enroll_id', enrollId).is('confirmed_at', null);
      if (p.skill_id) q = q.eq('skill_id', Number(p.skill_id));
      const { error } = await q;
      if (error) return _ojtMissing(error);
      await logAct('ยืนยันผลสอนงาน OJT', en.emp_id, p.skill_id ? ('ข้อ ' + p.skill_id) : 'ทั้งหมดที่ค้าง');
      return { ok: true };
    } catch (e) { return _ojtMissing(e); }
  }

  // ================= บันทึก "วันนี้ไม่ได้สอน" =================
  //   ★ ของจริงหน้าร้าน: บางวันลูกค้าแน่นทั้งผลัดจนสอนไม่ได้
  //     บันทึกไว้แล้วระบบจะไม่นับเป็นค้างงาน และเก็บสถิติว่าติดขัดเพราะอะไร
  async function hrOjtSkip(p, auth) {
    p = p || {};
    const g = await _ojtActor(auth); if (g.err) return { ok: false, error: g.err };
    const enrollId = Number(p.enroll_id);
    const date = /^\d{4}-\d{2}-\d{2}$/.test(String(p.work_date || '')) ? String(p.work_date) : bkkToday();
    const reason = String(p.reason || '').trim();
    if (!enrollId) return { ok: false, error: 'ข้อมูลไม่ครบ' };
    if (!reason) return { ok: false, error: 'เลือกเหตุผลก่อน' };
    try {
      const { data: en } = await sb().from('ojt_enrollments').select('id,branch_id,emp_id').eq('id', enrollId).maybeSingle();
      if (!en) return { ok: false, error: 'ไม่พบใบสอนงาน' };
      if (!g.isHq && String(en.branch_id) !== String(g.actor.branch_id))
        return { ok: false, error: 'บันทึกได้เฉพาะสาขาของตัวเอง' };
      const { count } = await sb().from('ojt_marks').select('id', { count: 'exact', head: true })
        .eq('enroll_id', enrollId).eq('taught_on', date);
      if (count) return { ok: false, error: 'วันนี้มีการประเมินไปแล้ว ' + count + ' ข้อ — ถือว่าได้สอนแล้ว' };
      const { error } = await sb().from('ojt_skip_days').upsert({
        enroll_id: enrollId, work_date: date, reason: reason.slice(0, 80),
        detail: String(p.detail || '').slice(0, 300), by_emp: g.actor.emp_id || '', by_name: g.actor.name,
      }, { onConflict: 'enroll_id,work_date' });
      if (error) return _ojtMissing(error);
      await logAct('บันทึกวันที่ไม่ได้สอนงาน', en.emp_id, date + ' — ' + reason);
      return { ok: true, msg: 'บันทึกแล้ว — วันนี้จะไม่ถูกนับเป็นค้างงาน' };
    } catch (e) { return _ojtMissing(e); }
  }
  async function hrOjtSkipUndo(p, auth) {
    p = p || {};
    const g = await _ojtActor(auth); if (g.err) return { ok: false, error: g.err };
    const enrollId = Number(p.enroll_id), date = String(p.work_date || '');
    if (!enrollId || !date) return { ok: false, error: 'ข้อมูลไม่ครบ' };
    try {
      const { data: en } = await sb().from('ojt_enrollments').select('id,branch_id').eq('id', enrollId).maybeSingle();
      if (!en) return { ok: false, error: 'ไม่พบใบสอนงาน' };
      if (!g.isHq && String(en.branch_id) !== String(g.actor.branch_id)) return { ok: false, error: 'ไม่มีสิทธิ์' };
      const { error } = await sb().from('ojt_skip_days').delete().eq('enroll_id', enrollId).eq('work_date', date);
      if (error) return _ojtMissing(error);
      return { ok: true };
    } catch (e) { return _ojtMissing(e); }
  }

  // ================= รับรองจบการสอนงาน =================
  async function hrOjtCertify(p, auth) {
    p = p || {};
    const g = await _ojtActor(auth); if (g.err) return { ok: false, error: g.err };
    if (!g.isMgr) return { ok: false, error: 'รับรองจบการสอนงานได้เฉพาะผู้จัดการร้าน' };
    const enrollId = Number(p.enroll_id);
    if (!enrollId) return { ok: false, error: 'ข้อมูลไม่ครบ' };
    const cfg = await _ojtCfg();
    try {
      const { data: en, error: e0 } = await sb().from('ojt_enrollments').select('*').eq('id', enrollId).maybeSingle();
      if (e0) return _ojtMissing(e0);
      if (!en) return { ok: false, error: 'ไม่พบใบสอนงาน' };
      if (!g.isHq && String(en.branch_id) !== String(g.actor.branch_id))
        return { ok: false, error: 'รับรองได้เฉพาะสาขาของตัวเอง' };
      if (en.status === 'certified') return { ok: false, error: 'ใบนี้รับรองไปแล้ว' };

      const course = await _ojtCourse(en.version || cfg.version);
      const { data: marks } = await sb().from('ojt_marks').select('skill_id,level,confirmed_at').eq('enroll_id', enrollId);
      const ms = marks || [], n = course.skills.length;
      const score = ms.reduce((a, m) => a + (Number(m.level) || 0), 0);
      const bad = [];
      if (!n) bad.push('ยังไม่ได้นำเข้าหัวข้อสมรรถนะ');
      if (ms.length < n) bad.push('ยังสอนไม่ครบ (' + ms.length + '/' + n + ' ข้อ)');
      const lv1 = ms.filter(m => Number(m.level) === 1).length;
      if (lv1) bad.push('ยังมี ' + lv1 + ' ข้อค้างที่ระดับ 1 — ต้องสอนซ้ำให้ผ่านก่อน');
      const wait = ms.filter(m => !m.confirmed_at).length;
      if (wait) bad.push('ยังมี ' + wait + ' ข้อรอ ผจก.ยืนยัน');
      if (score < cfg.pass) bad.push('คะแนนรวม ' + score + ' ยังไม่ถึงเกณฑ์ ' + cfg.pass);
      if (bad.length) return { ok: false, error: 'ยังรับรองไม่ได้ — ' + bad.join(' · '), blockers: bad };

      const upd = { status: 'certified', total_score: score, passed_skills: ms.length, skills_count: n,
        certified_at: new Date().toISOString(), certified_by: g.actor.name,
        assessor_name: String(p.assessor_name || '').slice(0, 120) || null,
        good_points: String(p.good_points || '').slice(0, 1000),
        improve_points: String(p.improve_points || '').slice(0, 1000) };
      if (p.sign_trainer) upd.sign_trainer = String(p.sign_trainer).slice(0, 300000);
      if (p.sign_emp) { upd.sign_emp = String(p.sign_emp).slice(0, 300000); upd.signed_at = new Date().toISOString(); }
      const { error } = await sb().from('ojt_enrollments').update(upd).eq('id', enrollId);
      if (error) return _ojtMissing(error);
      await logAct('รับรองจบการสอนงาน OJT', en.emp_id, 'คะแนน ' + score + '/' + (n * 3) + ' โดย ' + g.actor.name);
      return { ok: true, score, full: n * 3,
        notify: { branch_id: en.branch_id, emp_id: en.emp_id, emp_name: en.emp_name,
                  score, full: n * 3, by: g.actor.name } };
    } catch (e) { return _ojtMissing(e); }
  }

  // ================= แก้ข้อมูลหัวใบ (ผู้สอนหลัก · All Learning · ขยายเวลา) =================
  async function hrOjtUpdate(p, auth) {
    p = p || {};
    const g = await _ojtActor(auth); if (g.err) return { ok: false, error: g.err };
    const enrollId = Number(p.enroll_id);
    if (!enrollId) return { ok: false, error: 'ข้อมูลไม่ครบ' };
    try {
      const { data: en } = await sb().from('ojt_enrollments').select('*').eq('id', enrollId).maybeSingle();
      if (!en) return { ok: false, error: 'ไม่พบใบสอนงาน' };
      if (!g.isHq && String(en.branch_id) !== String(g.actor.branch_id)) return { ok: false, error: 'ไม่มีสิทธิ์' };
      const upd = {};
      if ('trainer_emp' in p) {
        upd.trainer_emp = String(p.trainer_emp || '') || null;
        upd.trainer_name = String(p.trainer_name || '') || null;
      }
      if ('al_assigned_on' in p) upd.al_assigned_on = p.al_assigned_on || null;
      if ('al_done_on' in p) upd.al_done_on = p.al_done_on || null;
      if ('good_points' in p) upd.good_points = String(p.good_points || '').slice(0, 1000);
      if ('improve_points' in p) upd.improve_points = String(p.improve_points || '').slice(0, 1000);
      if ('extend_to' in p && p.extend_to) {
        if (!g.isHq) return { ok: false, error: 'ขยายเวลาได้เฉพาะสำนักงาน' };
        upd.extend_to = p.extend_to; upd.status = 'extended';
      }
      if (!Object.keys(upd).length) return { ok: false, error: 'ไม่มีอะไรให้บันทึก' };
      const { error } = await sb().from('ojt_enrollments').update(upd).eq('id', enrollId);
      if (error) return _ojtMissing(error);
      return { ok: true };
    } catch (e) { return _ojtMissing(e); }
  }

  // ================= ภาพรวม (ผจก.เห็นสาขาตัวเอง · สำนักงานเห็นทุกสาขา) =================
  async function hrOjtBoard(p, auth) {
    p = p || {};
    const g = await _ojtActor(auth); if (g.err) return { ok: false, error: g.err };
    const cfg = await _ojtCfg(), today = bkkToday();
    const brFilter = g.isHq ? String(p.branch_id || '') : String(g.actor.branch_id);
    try {
      let q = sb().from('ojt_enrollments').select('*').order('due_date');
      if (brFilter) q = q.eq('branch_id', brFilter);
      const { data: ens, error: e0 } = await q;
      if (e0) return _ojtMissing(e0);
      const list = ens || [];
      const ids = list.map(x => x.id);

      const [skR, mkR, spR, brR] = await Promise.all([
        sb().from('ojt_skills').select('id,version').eq('active', true),
        ids.length ? sb().from('ojt_marks').select('enroll_id,skill_id,level,taught_on,taught_by_name,confirmed_at').in('enroll_id', ids)
                   : Promise.resolve({ data: [] }),
        ids.length ? sb().from('ojt_skip_days').select('enroll_id,work_date,reason').in('enroll_id', ids)
                   : Promise.resolve({ data: [] }),
        sb().from('branches').select('branch_id,name'),
      ]);
      const skCount = {}; (skR.data || []).forEach(s => { skCount[s.version] = (skCount[s.version] || 0) + 1; });
      const marks = mkR.data || [], skips = spR.data || [];
      const bn = {}; (brR.data || []).forEach(b => { bn[b.branch_id] = b.name; });

      const rows = [];
      for (const en of list) {
        const ms = marks.filter(m => String(m.enroll_id) === String(en.id));
        const sp = skips.filter(s => String(s.enroll_id) === String(en.id));
        const n = skCount[en.version || cfg.version] || 0;
        const d = await _ojtDays(en, today);
        const teachSet = new Set(ms.map(m => m.taught_on));
        d.teach_days = teachSet.size;
        const idle = d.work_list.filter(x => !teachSet.has(x));
        const dueDate = en.extend_to || en.due_date;
        const calDay = Math.max(1, Math.round((Date.parse(today + 'T00:00:00Z') - Date.parse(en.start_date + 'T00:00:00Z')) / 86400000) + 1);
        const daysLeft = Math.round((Date.parse(dueDate + 'T00:00:00Z') - Date.parse(today + 'T00:00:00Z')) / 86400000);
        const score = ms.reduce((a, m) => a + (Number(m.level) || 0), 0);
        const lv1 = ms.filter(m => Number(m.level) === 1).length;
        const wait = ms.filter(m => !m.confirmed_at).length;
        const left = Math.max(0, n - ms.length);

        // สถานะ — บอกให้ตรงว่าต้องทำอะไร ไม่ใช่แค่ % สวย ๆ
        let st = 'ok', stText = 'ตามแผน';
        if (en.status === 'certified') { st = 'done'; stText = 'รับรองแล้ว'; }
        else if (!n) { st = 'warn'; stText = 'ยังไม่มีหลักสูตร'; }
        else if (daysLeft < 0) { st = 'bad'; stText = 'เลยกำหนดแล้ว'; }
        else if (left > 0 && daysLeft >= 0 && left > daysLeft) { st = 'bad'; stText = 'เหลือ ' + daysLeft + ' วัน ไม่ทัน'; }
        else if (left === 0 && lv1 === 0 && !wait) { st = 'near'; stText = 'ใกล้รับรองได้'; }
        else if (d.work_days > 0 && d.teach_days * 2 < d.work_days) { st = 'warn'; stText = 'ตามแผนช้า'; }

        const why = {};
        sp.forEach(s => { why[s.reason] = (why[s.reason] || 0) + 1; });
        rows.push({ id: en.id, emp_id: en.emp_id, emp_name: en.emp_name, branch_id: en.branch_id,
          branch_name: bn[en.branch_id] || en.branch_id, start_date: en.start_date, due_date: dueDate,
          status: en.status, cal_day: calDay, period: en.period_days || cfg.days, days_left: daysLeft,
          work_days: d.work_days, teach_days: d.teach_days,
          idle_days: idle.length, idle_unexplained: idle.filter(x => !sp.some(s => s.work_date === x)).length,
          skip_why: why, done: ms.length, count: n, score, full: n * 3,
          lv1, wait_confirm: wait, st, st_text: stText,
          trainers: [...new Set(ms.map(m => m.taught_by_name).filter(Boolean))] });
      }

      // พนักงานใหม่ที่ยังไม่ได้เปิดใบ
      let eligible = [];
      try {
        const since = _ojtAddDays(today, -cfg.within);
        let qe = sb().from('employees_pub').select('emp_id,name,nickname,branch_id,start_date,is_manager')
          .eq('active', true).gte('start_date', since).order('start_date', { ascending: false });
        if (brFilter) qe = qe.eq('branch_id', brFilter);
        const { data: es } = await qe;
        const have = new Set(list.map(x => String(x.emp_id)));
        eligible = (es || []).filter(e => !have.has(String(e.emp_id)))
          .filter(e => /^\d{4}-\d{2}-\d{2}$/.test(String(e.start_date || '')))   // ไม่มีวันเริ่มงาน = เปิดใบไม่ได้
          .filter(e => !e.is_manager)                                              // แผนนี้เป็นระดับพนักงาน
          .map(e => ({ emp_id: e.emp_id, name: e.nickname || e.name || e.emp_id,
                       branch_id: e.branch_id, branch_name: bn[e.branch_id] || e.branch_id, start_date: e.start_date }));
      } catch (e) { /* อ่านรายชื่อไม่ได้ก็แค่ไม่มีรายการแนะนำ */ }

      // สถิติผู้สอน
      const tr = {};
      marks.forEach(m => {
        const k = m.taught_by_name || '—';
        const o = tr[k] || (tr[k] = { name: k, n: 0, redo: 0 });
        o.n++; if (Number(m.level) === 1) o.redo++;
      });

      const noCourse = !Object.keys(skCount).length;
      return { ok: true, today, cfg, is_hq: g.isHq, can_certify: g.isMgr,
        branch: brFilter, rows, eligible, trainers: Object.values(tr).sort((a, b) => b.n - a.n),
        no_course: noCourse,
        skill_count: skCount[cfg.version] || 0 };
    } catch (e) { return _ojtMissing(e); }
  }

  // ================= ตั้งค่าหลักสูตร (สำนักงานเท่านั้น) =================
  //   ⚠ เนื้อหาเป็นลิขสิทธิ์ CP ALL — เข้าระบบทาง seed หรือหน้านี้ ไม่มีอยู่ในโค้ด
  async function hrOjtCourseGet(p, auth) {
    const g = await _ojtActor(auth); if (g.err) return { ok: false, error: g.err };
    const cfg = await _ojtCfg();
    try {
      const c = await _ojtCourse(String((p && p.version) || cfg.version));
      return { ok: true, cfg, skills: c.skills, plan: c.plan, is_hq: g.isHq };
    } catch (e) { return _ojtMissing(e); }
  }
  async function hrOjtCourseSave(p, auth) {
    p = p || {};
    const g = await _ojtActor(auth); if (g.err) return { ok: false, error: g.err };
    if (!g.isHq) return { ok: false, error: 'แก้หลักสูตรได้เฉพาะสำนักงาน' };
    const cfg = await _ojtCfg();
    const version = String(p.version || cfg.version);
    try {
      if (Array.isArray(p.skills)) {
        const rows = p.skills.filter(s => String(s.title || '').trim()).map((s, i) => ({
          version, seq: Number(s.seq) || (i + 1), group_seq: Number(s.group_seq) || 1,
          group_name: String(s.group_name || '').slice(0, 200), title: String(s.title).slice(0, 500),
          hint: String(s.hint || '').slice(0, 500) || null, need_photo: !!s.need_photo, active: s.active !== false }));
        if (rows.length) {
          const { error } = await sb().from('ojt_skills').upsert(rows, { onConflict: 'version,seq' });
          if (error) return _ojtMissing(error);
        }
      }
      if (Array.isArray(p.plan)) {
        const rows = p.plan.filter(d => Number(d.day_no)).map(d => ({
          version, day_no: Number(d.day_no), is_rest: !!d.is_rest, is_review: !!d.is_review,
          title: String(d.title || '').slice(0, 300) || null,
          topics: Array.isArray(d.topics) ? d.topics.map(t => String(t).slice(0, 400)) : [],
          skill_seqs: Array.isArray(d.skill_seqs) ? d.skill_seqs.map(Number).filter(Boolean) : [],
          note: String(d.note || '').slice(0, 500) || null }));
        if (rows.length) {
          const { error } = await sb().from('ojt_plan_days').upsert(rows, { onConflict: 'version,day_no' });
          if (error) return _ojtMissing(error);
        }
      }
      await logAct('แก้หลักสูตรสอนงาน OJT', null, 'รุ่น ' + version
        + (Array.isArray(p.skills) ? ' · หัวข้อ ' + p.skills.length : '')
        + (Array.isArray(p.plan) ? ' · แผน ' + p.plan.length + ' วัน' : ''));
      return { ok: true };
    } catch (e) { return _ojtMissing(e); }
  }

  // ================= เป้าหมาย / ผลการดำเนินงาน รายเดือน =================
  // ★ 29 พ.ย. 69 — ผจก. ลงเป้าต้นเดือน ระบบเติมช่อง "เกิดจริง" ให้เท่าที่มีข้อมูลจริง
  //   รอบเดือน = เดือนปฏิทิน · ค่าตั้งต้นใช้ชุดเดียวทุกสาขา
  //   ต้องรัน supabase/branch_goals.sql ก่อน ยังไม่รันเมนูอื่นก็ใช้ได้ปกติ
  const GOAL_KEYS = [
    'sale_product', 'sale_card', 'sale_total',
    'profit_baht', 'profit_pct',
    'audit_baht', 'audit_pct',
    'wo_baht', 'wo_pct',
    'qssi_total', 'qssi_s', 'qssi_a', 'qssi_v', 'qssi_e', 'qssi_q', 'qssi_c', 'qssi_qms',
    'out_top', 'out_gen', '7s', 'safety',
  ];
  // ช่องที่ระบบคำนวณให้ได้จริงตอนนี้ (ที่เหลือกรอกมือ)
  const GOAL_AUTO_KEYS = ['sale_product', 'sale_card', 'sale_total', 'wo_baht', 'wo_pct'];

  function _goalMonth(period) {
    const s = String(period || '');
    if (/^\d{4}-\d{2}$/.test(s)) return s;
    return bkkToday().slice(0, 7);
  }
  function _goalRange(period) {
    const y = Number(period.slice(0, 4)), m = Number(period.slice(5, 7));
    const next = (m === 12) ? ((y + 1) + '-01-01') : (y + '-' + String(m + 1).padStart(2, '0') + '-01');
    return { start: period + '-01', next };
  }
  function _goalDays(period) {
    const y = Number(period.slice(0, 4)), m = Number(period.slice(5, 7));
    return new Date(y, m, 0).getDate();
  }
  function _goalWho(actor) { return (actor && actor.name) ? String(actor.name) : 'สนง.ใหญ่ (HR)'; }
  async function _goalMissing(e) {
    if (!_ivErrIsMissing(e)) {
      return { ok: false, error: 'อ่านข้อมูลเป้าหมายไม่สำเร็จ: ' + String((e && (e.message || e.code)) || 'ไม่ทราบสาเหตุ') };
    }
    return { ok: false, missing: true,
      error: 'ยังไม่ได้ติดตั้งเมนูเป้าหมายรายเดือน — ต้องรันไฟล์ supabase/branch_goals.sql ก่อน' };
  }

  // เติมช่อง "เกิดจริง" จากข้อมูลที่ระบบมีอยู่แล้ว
  //   ยอดขาย  → sales_daily แถว "สิ้นวัน" (กติกาเดียวกับหน้าเทียบสาขา กันนับซ้ำกับรายผลัด)
  //   ตัดจ่าย  → stock_writeoff_items ที่ period_ym ตรงเดือนนั้น
  async function _goalAuto(branchId, period) {
    const out = {}, r = _goalRange(period);
    try {
      let q = sb().from('sales_daily').select('sale_date,shift,sales_product,sales_card,sales_total')
        .eq('branch_id', branchId).eq('shift', 'สิ้นวัน')
        .gte('sale_date', r.start).lt('sale_date', r.next).order('sale_date');
      const { data, error } = await q;
      if (!error && data && data.length) {
        let p = 0, c = 0, t = 0;
        data.forEach(x => { p += +x.sales_product || 0; c += +x.sales_card || 0; t += +x.sales_total || 0; });
        out.a_sale_product = Math.round(p * 100) / 100;
        out.a_sale_card = Math.round(c * 100) / 100;
        out.a_sale_total = Math.round(t * 100) / 100;
        out._sale_days = data.length;
        out._sale_last = data[data.length - 1].sale_date;
      }
    } catch (e) { /* ไม่มีข้อมูลยอดขายเดือนนี้ ปล่อยให้กรอกมือ */ }
    try {
      const { data, error } = await sb().from('stock_writeoff_items')
        .select('amount').eq('branch_id', branchId).eq('period_ym', period);
      if (!error && data && data.length) {
        const s = data.reduce((a, x) => a + (+x.amount || 0), 0);
        out.a_wo_baht = Math.round(s * 100) / 100;
        if (out.a_sale_product > 0) out.a_wo_pct = Math.round(s / out.a_sale_product * 10000) / 100;
      }
    } catch (e) { /* ยังไม่ได้อัปไฟล์ตัดจ่ายเดือนนี้ */ }
    return out;
  }

  async function hrGoalsGet(p, auth) {
    p = p || {};
    const g = await _apGate(auth); if (g.err) return { ok: false, error: g.err };
    const period = _goalMonth(p.period);
    const isHq = g.actor.role !== 'mgr';
    const branch = isHq ? String(p.branch_id || '') : String(g.actor.branch_id || '');
    if (!branch) return { ok: false, error: 'ไม่ระบุสาขา' };
    let row = null, defaults = {};
    try {
      const [r1, r2] = await Promise.all([
        sb().from('branch_goals').select('*').eq('branch_id', branch).eq('period', period).maybeSingle(),
        sb().from('branch_goal_defaults').select('data').eq('id', 1).maybeSingle(),
      ]);
      if (r1.error) return await _goalMissing(r1.error);
      row = r1.data || null;
      defaults = (r2.data && r2.data.data) || {};
    } catch (e) { return await _goalMissing(e); }
    const auto = await _goalAuto(branch, period);
    return { ok: true, ver: IV_VER, period, branch_id: branch, row, defaults, auto,
      days_in_month: _goalDays(period), today: bkkToday(), is_hq: isHq, auto_keys: GOAL_AUTO_KEYS };
  }

  async function hrGoalsSave(p, auth) {
    p = p || {};
    const g = await _apGate(auth); if (g.err) return { ok: false, error: g.err };
    const period = _goalMonth(p.period);
    const isHq = g.actor.role !== 'mgr';
    const branch = isHq ? String(p.branch_id || '') : String(g.actor.branch_id || '');
    if (!branch) return { ok: false, error: 'ไม่ระบุสาขา' };
    const d = p.data || {};
    const num = v => (v === '' || v == null || isNaN(Number(v))) ? null : Number(v);
    const row = { branch_id: branch, period };
    let hasGoal = false;
    GOAL_KEYS.forEach(k => {
      const gk = 'g_' + k, ak = 'a_' + k;
      if (gk in d) { row[gk] = num(d[gk]); if (row[gk] != null) hasGoal = true; }
      if (ak in d) row[ak] = num(d[ak]);
    });
    row.note = String(p.note || '').slice(0, 500);
    row.overridden = (p.overridden && typeof p.overridden === 'object') ? p.overridden : {};
    row.updated_at = new Date().toISOString();
    row.updated_by = _goalWho(g.actor);
    try {
      const { data: cur, error: e0 } = await sb().from('branch_goals')
        .select('goal_filled_at,goal_filled_by').eq('branch_id', branch).eq('period', period).maybeSingle();
      if (e0) return await _goalMissing(e0);
      if (hasGoal && (!cur || !cur.goal_filled_at)) {
        row.goal_filled_at = row.updated_at;
        row.goal_filled_by = row.updated_by;
      }
      const { error } = await sb().from('branch_goals').upsert(row, { onConflict: 'branch_id,period' });
      if (error) return await _goalMissing(error);
    } catch (e) { return await _goalMissing(e); }
    await logAct('บันทึกเป้าหมายรายเดือน', null, branch + ' · ' + period);
    return { ok: true };
  }

  // ป็อปอัพ ผจก.: เดือนนี้ลงเป้าหรือยัง
  async function hrGoalsDue(p, auth) {
    p = p || {};
    const g = await _apGate(auth); if (g.err) return { ok: false, error: g.err };
    if (g.actor.role !== 'mgr') return { ok: true, due: false };
    const period = _goalMonth(null), today = bkkToday();
    try {
      const { data, error } = await sb().from('branch_goals').select('goal_filled_at')
        .eq('branch_id', g.actor.branch_id).eq('period', period).maybeSingle();
      if (error) return { ok: true, due: false };          // ยังไม่ได้ติดตั้ง → ไม่ต้องกวน
      const due = !(data && data.goal_filled_at);
      return { ok: true, due, period, day: Number(today.slice(8, 10)) || 1 };
    } catch (e) { return { ok: true, due: false }; }
  }

  // สำนักงาน: เดือนนี้สาขาไหนลงเป้าแล้ว
  async function hrGoalsStatus(p, auth) {
    p = p || {};
    const g = await _apGate(auth); if (g.err) return { ok: false, error: g.err };
    if (g.actor.role === 'mgr') return { ok: false, error: 'หน้าสรุปนี้เป็นของสำนักงาน' };
    const period = _goalMonth(p.period);
    try {
      const [br, gr] = await Promise.all([
        sb().from('branches').select('branch_id,name'),
        sb().from('branch_goals').select('branch_id,goal_filled_at,goal_filled_by,updated_at').eq('period', period),
      ]);
      if (gr.error) return await _goalMissing(gr.error);
      const by = {}; (gr.data || []).forEach(x => { by[x.branch_id] = x; });
      const rows = (br.data || []).map(b => ({
        branch_id: b.branch_id, branch_name: b.name,
        filled_at: (by[b.branch_id] && by[b.branch_id].goal_filled_at) || null,
        filled_by: (by[b.branch_id] && by[b.branch_id].goal_filled_by) || '',
      }));
      return { ok: true, period, rows };
    } catch (e) { return await _goalMissing(e); }
  }

  async function hrGoalsDefaultsSave(p, auth) {
    p = p || {};
    const g = await _apGate(auth); if (g.err) return { ok: false, error: g.err };
    if (g.actor.role === 'mgr') return { ok: false, error: 'ค่าตั้งต้นเป็นสิทธิ์ของสำนักงาน' };
    const d = p.data || {};
    const num = v => (v === '' || v == null || isNaN(Number(v))) ? null : Number(v);
    const clean = {};
    GOAL_KEYS.forEach(k => { const v = num(d['g_' + k]); if (v != null) clean['g_' + k] = v; });
    try {
      const { error } = await sb().from('branch_goal_defaults').upsert(
        { id: 1, data: clean, updated_at: new Date().toISOString(), updated_by: 'สนง.ใหญ่ (HR)' },
        { onConflict: 'id' });
      if (error) return await _goalMissing(error);
    } catch (e) { return await _goalMissing(e); }
    await logAct('บันทึกค่าตั้งต้นเป้าหมายรายเดือน', null, Object.keys(clean).length + ' ช่อง');
    return { ok: true };
  }

  async function hrPositionsList() {
    const { data, error } = await sb().from('positions').select('*').order('sort').order('id');
    if (error) throw error;
    return { ok: true, rows: data || [] };
  }
  async function hrPositionSave(d) {
    d = d || {};
    if (!d.name || !String(d.name).trim()) return { ok: false, error: 'กรอกชื่อตำแหน่ง' };
    const row = { name: String(d.name).trim(), active: d.active !== false, sort: Number(d.sort) || 0 };
    if (d.id) { const { error } = await sb().from('positions').update(row).eq('id', d.id); if (error) throw error; }
    else { const { error } = await sb().from('positions').insert(row); if (error) throw error; }
    await logAct('บันทึกตำแหน่งงาน', null, row.name);
    return { ok: true };
  }
  async function hrPositionDelete(id) {
    if (!id) return { ok: false, error: 'ไม่ระบุตำแหน่ง' };
    const { error } = await sb().from('positions').delete().eq('id', id);
    if (error) throw error;
    await logAct('ลบตำแหน่งงาน', null, '#' + id);
    return { ok: true };
  }

  // ============================================================
  // ระบบเบิกซ่อมบำรุงรถ — ตำแหน่ง Rider (เฟส 1)
  // ============================================================
  const RIDER_CLAIM_STATUS = {
    submitted: 'รออนุมัติ', approved: 'อนุมัติแล้ว', rejected: 'ไม่อนุมัติ',
    serviced: 'รับบริการแล้ว', paid: 'จ่ายแล้ว', cancelled: 'ยกเลิก',
  };

  async function _riderCfg() {
    const { data } = await sb().from('rider_claim_config').select('*').eq('id', 1).maybeSingle();
    return data || { gps_radius_m: 200, mileage_gps_gap_pct: 20, evidence_deadline_days: 3, approval_tier1_max: 500, approval_tier2_max: 2000, fuel_mode: 'receipt', require_camera: true, dedup_photos: true };
  }
  function _riderTier(amount, cfg) {
    const a = Number(amount) || 0;
    if (a <= (cfg.approval_tier1_max || 500)) return 'lead';
    if (a <= (cfg.approval_tier2_max || 2000)) return 'manager';
    return 'exec';
  }
  const RIDER_TIER_LABEL = { lead: 'หัวหน้างาน', manager: 'ผู้จัดการสาขา', exec: 'ฝ่ายบริหาร' };

  async function _riderNextClaimNo() {
    const byear = new Date().getFullYear() + 543;
    const pre = 'RC-' + byear + '-';
    const { data } = await sb().from('rider_claims').select('claim_no').like('claim_no', pre + '%').order('claim_no', { ascending: false }).limit(1);
    let n = 0;
    if (data && data.length) { const m = String(data[0].claim_no).match(/(\d+)$/); if (m) n = parseInt(m[1], 10) || 0; }
    return pre + String(n + 1).padStart(4, '0');
  }

  // ---- ทะเบียนรถ ----
  async function hrRiderVehiclesList(branch, empId) {
    let q = sb().from('rider_vehicles').select('*').order('active', { ascending: false }).order('plate');
    if (branch) q = q.eq('branch_id', branch);
    if (empId) q = q.eq('emp_id', empId);
    const { data, error } = await q;
    if (error) throw error;
    const rows = data || [];
    // แนบชื่อคนขับ (ผู้ใช้รถ) ให้แต่ละคัน — ทะเบียนรถจะได้บอกว่าเป็นของใคร
    const ids = [...new Set(rows.map(r => r.emp_id).filter(Boolean))];
    const nameById = {};
    if (ids.length) {
      const { data: emps } = await sb().from('employees').select('emp_id,name,nickname').in('emp_id', ids);
      (emps || []).forEach(e => { nameById[e.emp_id] = e.nickname || e.name || e.emp_id; });
    }
    rows.forEach(r => { r.emp_name = r.emp_id ? (nameById[r.emp_id] || r.emp_id) : null; });
    return { ok: true, rows };
  }
  async function hrRiderVehicleSave(d) {
    d = d || {};
    if (!d.plate || !String(d.plate).trim()) return { ok: false, error: 'กรอกทะเบียนรถ' };
    const photos = d.photos ? await _uploadMany('rider/veh', d.photos) : undefined;
    const row = {
      emp_id: d.emp_id || null, branch_id: d.branch_id || null,
      owner_type: d.owner_type === 'personal' ? 'personal' : 'company',
      plate: String(d.plate).trim(), brand: d.brand || null, model: d.model || null,
      year: d.year != null ? (parseInt(d.year) || null) : null,
      engine_cc: d.engine_cc != null ? (parseInt(d.engine_cc) || null) : null,
      cooling: d.cooling === 'liquid' ? 'liquid' : 'air',
      drivetrain: d.drivetrain === 'cvt' ? 'cvt' : 'chain',
      odo_start: parseInt(d.odo_start) || 0,
      active: d.active !== false, note: d.note || null,
      updated_at: new Date().toISOString(),
    };
    if (photos && photos.length) row.photos = photos;
    if (d.id) { const { error } = await sb().from('rider_vehicles').update(row).eq('id', d.id); if (error) throw error; }
    else { row.odo_last = row.odo_start; const { error } = await sb().from('rider_vehicles').insert(row); if (error) throw error; }
    await logAct('บันทึกทะเบียนรถไรเดอร์', d.emp_id || null, row.plate);
    return { ok: true };
  }
  async function hrRiderVehicleDelete(id) {
    if (!id) return { ok: false, error: 'ไม่ระบุรถ' };
    // ปิดใช้งานแทนการลบถ้ามีคำขอผูกอยู่
    const { count } = await sb().from('rider_claims').select('id', { count: 'exact', head: true }).eq('vehicle_id', id);
    if (count && count > 0) { await sb().from('rider_vehicles').update({ active: false }).eq('id', id); return { ok: true, disabled: true }; }
    const { error } = await sb().from('rider_vehicles').delete().eq('id', id);
    if (error) throw error;
    return { ok: true };
  }

  // ---- แคตตาล็อกรายการเบิก (เปิด/ปิด + เงื่อนไข) ----
  async function hrRiderItemsList(p) {
    p = p || {};
    let q = sb().from('rider_maint_items').select('*').order('sort').order('name');
    if (p.enabled_only) q = q.eq('enabled', true);
    const { data, error } = await q;
    if (error) throw error;
    let rows = data || [];
    // กรองตามชนิดรถ (สำหรับฝั่งไรเดอร์)
    if (p.cooling || p.drivetrain) {
      rows = rows.filter(it =>
        (!it.applies_cooling || it.applies_cooling === (p.cooling || '')) &&
        (!it.applies_drivetrain || it.applies_drivetrain === (p.drivetrain || '')));
    }
    return { ok: true, rows };
  }
  async function hrRiderItemSave(d, auth) {
    const me = await _termActor(auth);
    if (me.role !== 'hr') return { ok: false, error: 'เฉพาะสำนักงาน (HR) เท่านั้นที่ตั้งค่ารายการเบิกได้' };
    d = d || {};
    if (!d.code || !d.name) return { ok: false, error: 'กรอก code และชื่อรายการ' };
    const num = (v) => (v === '' || v == null) ? null : (Number(v) || 0);
    const row = {
      code: String(d.code).trim().replace(/[^a-zA-Z0-9_]/g, ''),
      name: String(d.name).trim(),
      category: ['maintenance', 'consumable', 'safety', 'operating'].includes(d.category) ? d.category : 'maintenance',
      enabled: d.enabled !== false,
      interval_km: num(d.interval_km), early_km: parseInt(d.early_km) || 0,
      per_year_cap: num(d.per_year_cap),
      cap_basis: d.cap_basis === 'by_distance' ? 'by_distance' : 'fixed',
      per_period_months: num(d.per_period_months),
      amount_cap: num(d.amount_cap),
      needs_approval: d.needs_approval !== false,
      approval_tier: ['auto', 'lead', 'manager', 'exec'].includes(d.approval_tier) ? d.approval_tier : 'auto',
      require_before_photo: d.require_before_photo !== false,
      require_after_photo: d.require_after_photo !== false,
      require_receipt: d.require_receipt !== false,
      require_gps: d.require_gps !== false,
      require_reason: d.require_reason !== false,
      applies_cooling: d.applies_cooling === 'liquid' ? 'liquid' : '',
      applies_drivetrain: ['chain', 'cvt'].includes(d.applies_drivetrain) ? d.applies_drivetrain : '',
      sort: parseInt(d.sort) || 0, note: d.note || null,
      updated_at: new Date().toISOString(),
    };
    const { error } = await sb().from('rider_maint_items').upsert(row, { onConflict: 'code' });
    if (error) throw error;
    await logAct('บันทึกรายการเบิกซ่อมรถ', null, row.name + (row.enabled ? ' (เปิด)' : ' (ปิด)'));
    return { ok: true };
  }

  async function hrRiderCfgGet() {
    const cfg = await _riderCfg();
    return { ok: true, config: cfg, tier_label: RIDER_TIER_LABEL };
  }
  async function hrRiderCfgSave(d, auth) {
    const me = await _termActor(auth);
    if (me.role !== 'hr') return { ok: false, error: 'เฉพาะสำนักงาน (HR) เท่านั้น' };
    d = d || {};
    const row = { id: 1, updated_at: new Date().toISOString() };
    if (d.enabled !== undefined) row.enabled = d.enabled !== false;
    if (d.gps_radius_m !== undefined) row.gps_radius_m = parseInt(d.gps_radius_m) || 200;
    if (d.mileage_gps_gap_pct !== undefined) row.mileage_gps_gap_pct = parseInt(d.mileage_gps_gap_pct) || 20;
    if (d.evidence_deadline_days !== undefined) row.evidence_deadline_days = parseInt(d.evidence_deadline_days) || 3;
    if (d.approval_tier1_max !== undefined) row.approval_tier1_max = parseInt(d.approval_tier1_max) || 500;
    if (d.approval_tier2_max !== undefined) row.approval_tier2_max = parseInt(d.approval_tier2_max) || 2000;
    if (d.fuel_mode !== undefined) row.fuel_mode = d.fuel_mode === 'per_km' ? 'per_km' : 'receipt';
    if (d.fuel_rate_per_km !== undefined) row.fuel_rate_per_km = Number(d.fuel_rate_per_km) || 0;
    if (d.require_camera !== undefined) row.require_camera = d.require_camera !== false;
    if (d.dedup_photos !== undefined) row.dedup_photos = d.dedup_photos !== false;
    const { error } = await sb().from('rider_claim_config').upsert(row, { onConflict: 'id' });
    if (error) throw error;
    await logAct('บันทึกตั้งค่าเบิกซ่อมรถ', null, null);
    return { ok: true };
  }

  // ---- เช็คสิทธิ์ (ถึงระยะ / เพดานปี / รอบเวลา / ชนิดรถ) ----
  async function _riderEligibility(empId, vehicle, item, odoCurrent) {
    const out = { elig_ok: true, note: '', last_km_at: null, used_this_year: 0, allowed_this_year: null, blocked: false };
    if (!item.enabled) { out.elig_ok = false; out.blocked = true; out.note = 'รายการนี้ถูกปิดการเบิก'; return out; }
    // ชนิดรถ
    if (item.applies_drivetrain && vehicle && item.applies_drivetrain !== vehicle.drivetrain) {
      out.elig_ok = false; out.blocked = true; out.note = 'รายการนี้ใช้กับรถ' + (item.applies_drivetrain === 'cvt' ? 'ออโตเมติก (สายพาน)' : 'โซ่') + 'เท่านั้น'; return out;
    }
    if (item.applies_cooling === 'liquid' && vehicle && vehicle.cooling !== 'liquid') {
      out.elig_ok = false; out.blocked = true; out.note = 'รายการนี้ใช้กับรถระบายความร้อนด้วยน้ำเท่านั้น'; return out;
    }
    const year = new Date().getFullYear();
    const yStart = year + '-01-01';
    // คำขอรายการเดียวกันปีนี้ (นับที่ไม่ถูกปฏิเสธ/ยกเลิก)
    const { data: prev } = await sb().from('rider_claims').select('odo_current,created_at,status')
      .eq('emp_id', empId).eq('item_code', item.code)
      .not('status', 'in', '(rejected,cancelled)')
      .gte('created_at', yStart).order('created_at', { ascending: false });
    const list = prev || [];
    out.used_this_year = list.length;
    // เพดานปี
    if (item.cap_basis === 'fixed' && item.per_year_cap != null) {
      out.allowed_this_year = Number(item.per_year_cap);
      if (list.length >= Number(item.per_year_cap)) { out.elig_ok = false; out.note = 'ครบเพดานปีนี้แล้ว (' + item.per_year_cap + ' ครั้ง) — เกินต้องให้ผู้จัดการพิจารณา'; }
    } else if (item.cap_basis === 'by_distance' && item.interval_km) {
      // เพดาน = ระยะทางปฏิบัติงานปีนี้ ÷ interval_km (เช่น น้ำมันเครื่อง วิ่ง 24,000/4,000 = 6 ครั้ง)
      const dist = await _riderDistanceYear(vehicle ? vehicle.id : null);
      if (dist > 0) {
        out.allowed_this_year = Math.floor(dist / Number(item.interval_km));
        if (out.allowed_this_year > 0 && list.length >= out.allowed_this_year) { out.elig_ok = false; out.note = 'ครบจำนวนครั้งตามระยะทางปีนี้ (' + out.allowed_this_year + ' ครั้ง จากระยะ ' + Math.round(dist).toLocaleString() + ' กม.)'; }
      }
    }
    // รอบระยะ กม.
    const lastWithOdo = list.find(x => x.odo_current != null);
    out.last_km_at = lastWithOdo ? lastWithOdo.odo_current : (vehicle ? vehicle.odo_start : null);
    if (item.interval_km && odoCurrent != null && out.last_km_at != null) {
      const need = Number(item.interval_km) - (Number(item.early_km) || 0);
      const run = Number(odoCurrent) - Number(out.last_km_at);
      if (run < need) { out.elig_ok = false; out.note = (out.note ? out.note + ' · ' : '') + 'ยังไม่ถึงระยะ (วิ่งไป ' + run.toLocaleString() + '/' + need.toLocaleString() + ' กม.)'; }
    }
    // รอบเวลา (เดือน)
    if (item.per_period_months && list.length) {
      const lastAt = new Date(list[0].created_at);
      const months = (Date.now() - lastAt.getTime()) / (1000 * 3600 * 24 * 30);
      if (months < Number(item.per_period_months)) { out.elig_ok = false; out.note = (out.note ? out.note + ' · ' : '') + 'ยังไม่ครบรอบ ' + item.per_period_months + ' เดือน'; }
    }
    if (out.elig_ok && !out.note) out.note = 'ผ่านเกณฑ์เบื้องต้น';
    return out;
  }

  async function hrRiderClaimEligibility(p) {
    p = p || {};
    if (!p.emp_id || !p.item_code) return { ok: false, error: 'ไม่ครบข้อมูล' };
    const { data: item } = await sb().from('rider_maint_items').select('*').eq('code', p.item_code).maybeSingle();
    if (!item) return { ok: false, error: 'ไม่พบรายการ' };
    let vehicle = null;
    if (p.vehicle_id) { const { data } = await sb().from('rider_vehicles').select('*').eq('id', p.vehicle_id).maybeSingle(); vehicle = data; }
    const e = await _riderEligibility(p.emp_id, vehicle, item, p.odo_current != null ? Number(p.odo_current) : null);
    return { ok: true, item, eligibility: e };
  }

  async function hrRiderClaimCreate(d) {
    d = d || {};
    if (!d.emp_id) return { ok: false, error: 'ไม่ระบุพนักงาน' };
    if (!d.item_code) return { ok: false, error: 'เลือกรายการที่ต้องการเบิก' };
    const { data: item } = await sb().from('rider_maint_items').select('*').eq('code', d.item_code).maybeSingle();
    if (!item) return { ok: false, error: 'ไม่พบรายการ' };
    if (!item.enabled) return { ok: false, error: 'รายการนี้ถูกปิดการเบิก' };
    let vehicle = null;
    if (d.vehicle_id) { const { data } = await sb().from('rider_vehicles').select('*').eq('id', d.vehicle_id).maybeSingle(); vehicle = data; }
    const cfg = await _riderCfg();
    const odoCur = d.odo_current != null ? Number(d.odo_current) : null;
    const e = await _riderEligibility(d.emp_id, vehicle, item, odoCur);
    if (e.blocked) return { ok: false, error: e.note };
    // หลักฐานตามที่รายการกำหนด
    if (item.require_reason && (!d.reason || !String(d.reason).trim())) return { ok: false, error: 'ระบุอาการ/เหตุผลการเบิก' };

    // อัปโหลดรูป (before/after/part/receipt)
    const photos = {};
    for (const k of ['before', 'after', 'part', 'receipt']) {
      if (d.photos && d.photos[k]) { const u = await _uploadMany('rider/claim_' + k, [d.photos[k]]); if (u[0]) photos[k] = u[0]; }
    }
    if (item.require_before_photo && !photos.before) return { ok: false, error: 'แนบรูปก่อนซ่อม/เลขไมล์ก่อน' };
    if (item.require_receipt && !photos.receipt && d.amount_actual != null) return { ok: false, error: 'แนบใบเสร็จ' };

    const amountEst = parseInt(d.amount_est) || 0;
    const tier = item.approval_tier && item.approval_tier !== 'auto' ? item.approval_tier : _riderTier(amountEst, cfg);
    const emp = await _empBrief(d.emp_id);
    const claim_no = await _riderNextClaimNo();
    const row = {
      claim_no, emp_id: d.emp_id, emp_name: emp.name, nickname: emp.nickname,
      branch_id: emp.branch_id, branch_name: emp.branch_name,
      vehicle_id: d.vehicle_id || null, vehicle_plate: vehicle ? vehicle.plate : null,
      item_code: item.code, item_name: item.name,
      odo_current: odoCur, amount_est: amountEst,
      amount_actual: d.amount_actual != null ? (parseInt(d.amount_actual) || 0) : null,
      shop_name: d.shop_name || null,
      shop_gps_lat: d.shop_gps_lat != null ? Number(d.shop_gps_lat) : null,
      shop_gps_lng: d.shop_gps_lng != null ? Number(d.shop_gps_lng) : null,
      photos: Object.keys(photos).length ? photos : null,
      reason: d.reason ? String(d.reason).trim() : null,
      elig_ok: e.elig_ok, elig_note: e.note,
      last_km_at: e.last_km_at, used_this_year: e.used_this_year, allowed_this_year: e.allowed_this_year,
      status: 'submitted', approval_tier: tier,
      device: d.device || null,
    };
    const { data: ins, error } = await sb().from('rider_claims').insert(row).select('id').maybeSingle();
    if (error) throw error;
    await sb().from('rider_claim_events').insert({ claim_id: ins && ins.id, emp_id: d.emp_id, event: 'submit', actor: emp.name, role: 'emp', note: item.name + (e.elig_ok ? '' : ' ⚠ ' + e.note), amount_after: amountEst });
    await logAct('ยื่นคำขอเบิกซ่อมรถ ' + claim_no, d.emp_id, item.name);
    return { ok: true, id: ins && ins.id, claim_no, eligibility: e };
  }

  // ข้อมูลย่อพนักงาน (ชื่อ/สาขา) ใช้ตอนสร้างคำขอ
  async function _empBrief(empId) {
    const { data } = await sb().from('employees').select('name,nickname,branch_id, branches(name)').eq('emp_id', empId).maybeSingle();
    return {
      name: (data && data.name) || empId, nickname: (data && data.nickname) || null,
      branch_id: (data && data.branch_id) || null,
      branch_name: (data && data.branches && data.branches.name) || null,
    };
  }

  async function hrRiderClaimsList(p) {
    p = p || {};
    let q = sb().from('rider_claims').select('*').order('created_at', { ascending: false });
    if (p.emp_id) q = q.eq('emp_id', p.emp_id);
    if (p.branch) q = q.eq('branch_id', p.branch);
    if (p.status) q = q.eq('status', p.status);
    if (p.pending) q = q.eq('status', 'submitted');
    const { data, error } = await q;
    if (error) throw error;
    return { ok: true, rows: data || [], status_label: RIDER_CLAIM_STATUS, tier_label: RIDER_TIER_LABEL };
  }

  // อนุมัติ/ปฏิเสธ — HR อนุมัติได้ทุกชั้น · ผจก.สาขาอนุมัติชั้น lead/manager ในสาขาตน
  async function hrRiderClaimReview(d, auth) {
    const me = await _termActor(auth);
    if (me.role === 'invalid') return { ok: false, error: 'สิทธิ์ไม่ถูกต้อง' };
    d = d || {};
    if (!d.id) return { ok: false, error: 'ไม่ระบุคำขอ' };
    const action = ['approve', 'reject'].includes(d.action) ? d.action : 'approve';
    if (action === 'reject' && (!d.note || !String(d.note).trim())) return { ok: false, error: 'ไม่อนุมัติ ต้องระบุเหตุผล' };
    const { data: r } = await sb().from('rider_claims').select('*').eq('id', d.id).maybeSingle();
    if (!r) return { ok: false, error: 'ไม่พบคำขอ' };
    if (r.status !== 'submitted') return { ok: false, error: 'คำขอนี้ถูกพิจารณาไปแล้ว (' + (RIDER_CLAIM_STATUS[r.status] || r.status) + ')' };
    // สิทธิ์ตามชั้น
    if (me.role === 'mgr') {
      if (r.approval_tier === 'exec') return { ok: false, error: 'วงเงินนี้ต้องให้ฝ่ายบริหาร/สำนักงานอนุมัติ' };
      if (r.branch_id && me.branch_id && r.branch_id !== me.branch_id) return { ok: false, error: 'อนุมัติได้เฉพาะคำขอในสาขาของท่าน' };
    }
    const who = d.by || me.name;
    const now = new Date().toISOString();
    if (action === 'reject') {
      await sb().from('rider_claims').update({ status: 'rejected', reviewed_by: who, reviewed_at: now, review_note: String(d.note).trim() }).eq('id', d.id);
      await sb().from('rider_claim_events').insert({ claim_id: d.id, emp_id: r.emp_id, event: 'reject', actor: who, role: me.role, note: String(d.note).trim() });
      try { await sb().from('emp_notifications').insert({ emp_id: r.emp_id, kind: 'warn', title: 'คำขอเบิกซ่อมรถ ' + r.claim_no + ' ไม่อนุมัติ', body: 'เหตุผล: ' + String(d.note).trim(), ref: 'rider_claim:' + d.id, created_by: who }); } catch (_e) {}
      await logAct('ไม่อนุมัติคำขอเบิกซ่อมรถ ' + r.claim_no, r.emp_id, null);
      return { ok: true };
    }
    let amt = d.approved_amount != null ? (parseInt(d.approved_amount) || 0) : (r.amount_est || 0);
    if (amt <= 0) return { ok: false, error: 'ยอดอนุมัติต้องมากกว่า 0' };
    // ★ แก้ 15 ก.ย. 69 — เดิมไม่มีเพดาน ผจก.อนุมัติ 50,000 จากใบที่ขอ 400 ได้
    //   (ชั้นอนุมัติคิดตอนยื่นจาก amount_est เท่านั้น) — ให้ล็อกไม่เกินยอดที่ขอ เหมือน hrAdvanceReview
    const _est = Number(r.amount_est || 0);
    if (_est > 0 && amt > _est) return { ok: false, error: 'อนุมัติเกินยอดที่ประเมินไว้ไม่ได้ (ขอ ' + _est.toLocaleString() + ' บาท) — ถ้าต้องเพิ่ม ให้ไรเดอร์ยื่นใบใหม่' };
    await sb().from('rider_claims').update({ status: 'approved', approved_amount: amt, reviewed_by: who, reviewed_at: now, review_note: d.note ? String(d.note).trim() : null }).eq('id', d.id);
    await sb().from('rider_claim_events').insert({ claim_id: d.id, emp_id: r.emp_id, event: 'approve', actor: who, role: me.role, note: d.note ? String(d.note).trim() : null, amount_before: r.amount_est, amount_after: amt });
    try { await sb().from('emp_notifications').insert({ emp_id: r.emp_id, kind: 'info', title: '✅ อนุมัติเบิกซ่อมรถ ' + r.claim_no + ' · ' + amt.toLocaleString() + ' บาท', body: r.item_name + '\nเข้ารับบริการแล้วส่งใบเสร็จภายในกำหนด', ref: 'rider_claim:' + d.id, created_by: who }); } catch (_e) {}
    await logAct('อนุมัติคำขอเบิกซ่อมรถ ' + r.claim_no, r.emp_id, amt.toLocaleString());
    return { ok: true };
  }

  // จ่ายเงิน (HR เท่านั้น) — ผูกยอดจริงจากใบเสร็จ
  async function hrRiderClaimPay(d, auth) {
    const me = await _termActor(auth);
    if (me.role !== 'hr') return { ok: false, error: 'เฉพาะสำนักงาน (HR) เท่านั้น' };
    d = d || {};
    if (!d.id) return { ok: false, error: 'ไม่ระบุคำขอ' };
    const { data: r } = await sb().from('rider_claims').select('*').eq('id', d.id).maybeSingle();
    if (!r) return { ok: false, error: 'ไม่พบคำขอ' };
    if (r.status !== 'approved' && r.status !== 'serviced') return { ok: false, error: 'จ่ายได้เฉพาะคำขอที่อนุมัติแล้ว' };
    if (!d.payout_ref || !String(d.payout_ref).trim()) return { ok: false, error: 'ระบุเลขอ้างอิงการโอน' };
    const actual = d.amount_actual != null ? (parseInt(d.amount_actual) || 0) : (r.amount_actual != null ? r.amount_actual : r.approved_amount);
    const who = d.by || 'สำนักงาน (HR)';
    let recv = null;
    if (d.receipt) { const u = await _uploadMany('rider/receipt', [d.receipt]); recv = u[0]; }
    const upd = { status: 'paid', paid_at: new Date().toISOString(), paid_by: who, payout_method: 'transfer', payout_ref: String(d.payout_ref).trim(), amount_actual: actual };
    if (recv) upd.photos = Object.assign({}, r.photos || {}, { receipt: recv });
    const { error } = await sb().from('rider_claims').update(upd).eq('id', d.id);
    if (error) throw error;
    await sb().from('rider_claim_events').insert({ claim_id: d.id, emp_id: r.emp_id, event: 'pay', actor: who, role: 'hr', note: 'โอน · อ้างอิง ' + String(d.payout_ref).trim(), amount_after: actual });
    try { await sb().from('emp_notifications').insert({ emp_id: r.emp_id, kind: 'info', title: '💸 จ่ายเงินเบิกซ่อมรถแล้ว ' + Number(actual).toLocaleString() + ' บาท', body: 'เลขที่ ' + r.claim_no + ' · ' + r.item_name + '\nอ้างอิง ' + String(d.payout_ref).trim(), ref: 'rider_claim:' + d.id, created_by: who }); } catch (_e) {}
    await logAct('จ่ายเงินเบิกซ่อมรถ ' + r.claim_no, r.emp_id, String(d.payout_ref).trim());
    return { ok: true };
  }

  // ---- เลขไมล์ประจำวัน + ระยะทางสะสม ----
  function _haversine(lat1, lng1, lat2, lng2) {
    if (lat1 == null || lng1 == null || lat2 == null || lng2 == null) return null;
    const R = 6371000, toRad = x => x * Math.PI / 180;
    const dLat = toRad(lat2 - lat1), dLng = toRad(lng2 - lng1);
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }
  // ระยะทางปฏิบัติงานปีนี้ (กม.) จากบันทึกเลขไมล์ = ไมล์สูงสุด − ไมล์ต่ำสุดของปี
  async function _riderDistanceYear(vehicleId) {
    if (!vehicleId) return 0;
    const yStart = new Date().getFullYear() + '-01-01';
    const { data } = await sb().from('rider_odometer').select('odo').eq('vehicle_id', vehicleId).gte('log_date', yStart);
    if (!data || !data.length) return 0;
    const vals = data.map(r => Number(r.odo)).filter(n => isFinite(n));
    if (vals.length < 2) return 0;
    return Math.max(...vals) - Math.min(...vals);
  }
  async function hrRiderOdoLog(d) {
    d = d || {};
    if (!d.vehicle_id) return { ok: false, error: 'ไม่ระบุรถ' };
    if (d.odo == null || d.odo === '') return { ok: false, error: 'กรอกเลขไมล์' };
    const phase = d.phase === 'end' ? 'end' : 'start';
    const odo = parseInt(d.odo) || 0;
    const { data: veh } = await sb().from('rider_vehicles').select('*').eq('id', d.vehicle_id).maybeSingle();
    if (!veh) return { ok: false, error: 'ไม่พบรถ' };
    // กันไมล์ถอยหลัง (เว้นแต่ override)
    const lastOdo = veh.odo_last != null ? veh.odo_last : veh.odo_start;
    if (!d.allow_lower && lastOdo != null && odo < Number(lastOdo)) {
      return { ok: false, error: 'เลขไมล์ (' + odo.toLocaleString() + ') น้อยกว่าครั้งก่อน (' + Number(lastOdo).toLocaleString() + ') — ตรวจสอบอีกครั้ง' };
    }
    const today = bkkToday();
    // GPS อยู่ในรัศมีสาขาไหม
    let gps_ok = null;
    if (d.gps_lat != null && d.gps_lng != null && veh.branch_id) {
      const { data: br } = await sb().from('branches').select('lat,lng,radius_m').eq('branch_id', veh.branch_id).maybeSingle();
      if (br && br.lat != null && br.lng != null) { const dist = _haversine(Number(d.gps_lat), Number(d.gps_lng), Number(br.lat), Number(br.lng)); gps_ok = dist != null ? dist <= (Number(br.radius_m || 200) + 200) : null; }
    }
    let photo_url = null;
    if (d.photo) { const u = await _uploadMany('rider/odo', [d.photo]); photo_url = u[0] || null; }
    const row = {
      vehicle_id: d.vehicle_id, emp_id: d.emp_id || veh.emp_id || null, branch_id: veh.branch_id || null,
      log_date: today, phase, odo, photo_url,
      gps_lat: d.gps_lat != null ? Number(d.gps_lat) : null, gps_lng: d.gps_lng != null ? Number(d.gps_lng) : null,
      gps_ok, device: d.device || 'hr',
    };
    const { error } = await sb().from('rider_odometer').upsert(row, { onConflict: 'vehicle_id,log_date,phase' });
    if (error) throw error;
    // อัปเดตไมล์ล่าสุดของรถ (ไม่ให้ต่ำลง)
    if (lastOdo == null || odo >= Number(lastOdo)) await sb().from('rider_vehicles').update({ odo_last: odo, updated_at: new Date().toISOString() }).eq('id', d.vehicle_id);
    await logAct('บันทึกเลขไมล์รถ ' + (veh.plate || ''), row.emp_id, phase + ' ' + odo.toLocaleString());
    return { ok: true, gps_ok };
  }
  async function hrRiderOdoList(vehicleId, limit) {
    if (!vehicleId) return { ok: false, error: 'ไม่ระบุรถ' };
    const { data } = await sb().from('rider_odometer').select('*').eq('vehicle_id', vehicleId).order('log_date', { ascending: false }).order('phase').limit(Number(limit) || 30);
    const dist = await _riderDistanceYear(vehicleId);
    return { ok: true, rows: data || [], distance_year: Math.round(dist) };
  }
  async function hrRiderOdoToday(vehicleId) {
    if (!vehicleId) return { ok: false, error: 'ไม่ระบุรถ' };
    const { data } = await sb().from('rider_odometer').select('phase,odo,gps_ok').eq('vehicle_id', vehicleId).eq('log_date', bkkToday());
    const map = {}; (data || []).forEach(r => map[r.phase] = r);
    return { ok: true, start: map.start || null, end: map.end || null };
  }
  // อัปเดตเลขไมล์ล่าสุดของรถ = ค่าสูงสุดในบันทึกทั้งหมด (ให้ตรงหลังแก้/เพิ่ม)
  async function _riderSyncOdoLast(vehicleId) {
    try {
      if (!vehicleId) return;
      const { data: mx } = await sb().from('rider_odometer').select('odo').eq('vehicle_id', vehicleId).order('odo', { ascending: false }).limit(1).maybeSingle();
      if (mx) await sb().from('rider_vehicles').update({ odo_last: mx.odo }).eq('id', vehicleId);
    } catch (_e) { /* ข้าม */ }
  }
  function _riderActorLabel(me) { return me.role === 'hr' ? 'สำนักงาน (HR)' : ('ผจก. ' + (me.branch_id || '')); }
  // ★ HR แก้เลขไมล์รายรายการ (พนักงานคีย์ผิด) — บันทึก edited_by/edited_at
  async function hrRiderOdoEdit(d, p) {
    const me = await _termActor(p); if (me.role === 'invalid') return { ok: false, error: 'สิทธิ์ไม่ถูกต้อง' };
    d = d || {};
    if (!d.id) return { ok: false, error: 'ไม่ระบุรายการ' };
    const odo = parseInt(d.odo);
    if (!isFinite(odo) || odo < 0) return { ok: false, error: 'เลขไมล์ต้องเป็นตัวเลข ≥ 0' };
    const { data: rec } = await sb().from('rider_odometer').select('id,vehicle_id,odo,log_date,phase').eq('id', d.id).maybeSingle();
    if (!rec) return { ok: false, error: 'ไม่พบรายการเลขไมล์' };
    const by = _riderActorLabel(me);
    const { error } = await sb().from('rider_odometer').update({ odo, edited_by: by, edited_at: new Date().toISOString() }).eq('id', d.id);
    if (error) throw error;
    await _riderSyncOdoLast(rec.vehicle_id);
    await logAct('แก้เลขไมล์ไรเดอร์', null, (rec.log_date || '') + ' ' + rec.phase + ' ' + rec.odo + '→' + odo + ' · โดย ' + by);
    return { ok: true };
  }
  // ★ HR คีย์เลขไมล์ย้อนหลัง (เพิ่มรายการที่พนักงานลืม/คีย์แทน) — บันทึก edited_by · ทับได้ถ้ามีวัน+ช่วงนั้นแล้ว
  async function hrRiderOdoAdd(d, p) {
    const me = await _termActor(p); if (me.role === 'invalid') return { ok: false, error: 'สิทธิ์ไม่ถูกต้อง' };
    d = d || {};
    if (!d.vehicle_id || !d.log_date) return { ok: false, error: 'ต้องระบุรถและวันที่' };
    const odo = parseInt(d.odo);
    if (!isFinite(odo) || odo < 0) return { ok: false, error: 'เลขไมล์ต้องเป็นตัวเลข ≥ 0' };
    const phase = d.phase === 'end' ? 'end' : 'start';
    const { data: veh } = await sb().from('rider_vehicles').select('emp_id,branch_id').eq('id', d.vehicle_id).maybeSingle();
    const by = _riderActorLabel(me);
    const row = {
      vehicle_id: d.vehicle_id, emp_id: (veh && veh.emp_id) || null, branch_id: (veh && veh.branch_id) || null,
      log_date: d.log_date, phase, odo, gps_ok: null,
      edited_by: by + ' · คีย์ย้อนหลัง', edited_at: new Date().toISOString(),
    };
    const { error } = await sb().from('rider_odometer').upsert(row, { onConflict: 'vehicle_id,log_date,phase' });
    if (error) throw error;
    await _riderSyncOdoLast(d.vehicle_id);
    await logAct('คีย์เลขไมล์ย้อนหลัง (ไรเดอร์)', null, d.log_date + ' ' + phase + ' ' + odo + ' · โดย ' + by);
    return { ok: true };
  }

  // ---------- เบิกค่าน้ำมันไรเดอร์ (HR อนุมัติ · หักคืนเงินเดือน) ----------
  const RFUEL_STATUS = { submitted: 'รออนุมัติ', approved: 'อนุมัติแล้ว', rejected: 'ไม่อนุมัติ' };
  // สรุปสถิติระยะทาง/ค่าน้ำมัน/ซ่อม ต่อไรเดอร์ (ทั้งปี) + ตรวจความไม่สอดคล้อง
  async function hrRiderStats(p) {
    p = p || {};
    const year = String(p.year || new Date().getFullYear());
    const yStart = year + '-01-01', yEnd = year + '-12-31';
    const [vehR, odoR, fuelR, maintR, empR, brR] = await Promise.all([
      sb().from('rider_vehicles').select('id,emp_id,plate,odo_start,odo_last,active'),
      sb().from('rider_odometer').select('vehicle_id,odo,log_date').gte('log_date', yStart).lte('log_date', yEnd),
      sb().from('rider_fuel_claims').select('emp_id,amount,status,odometer,created_at'),
      sb().from('rider_claims').select('emp_id,amount_est,approved_amount,amount_actual,status,created_at'),
      sb().from('employees').select('emp_id,name,nickname,branch_id'),
      sb().from('branches').select('branch_id,name'),
    ]);
    const emps = {}; (empR.data || []).forEach(e => emps[e.emp_id] = e);
    const brN = {}; (brR.data || []).forEach(b => brN[b.branch_id] = b.name);
    const inYear = s => String(s || '').slice(0, 4) === year;
    // ระยะทางต่อรถ = ไมล์สูงสุด − ต่ำสุด ในปี
    const odoByVeh = {};
    (odoR.data || []).forEach(o => { const v = Number(o.odo); if (!isFinite(v)) return; const m = odoByVeh[o.vehicle_id] || (odoByVeh[o.vehicle_id] = { min: v, max: v }); if (v < m.min) m.min = v; if (v > m.max) m.max = v; });
    const stat = {};
    const S = id => stat[id] || (stat[id] = { emp_id: id, name: (emps[id] && (emps[id].nickname || emps[id].name)) || id, branch: (emps[id] && brN[emps[id].branch_id]) || '', distance: 0, plates: [], fuel: 0, fuel_count: 0, maint: 0, maint_count: 0 });
    (vehR.data || []).forEach(v => { if (!v.emp_id) return; const s = S(v.emp_id); const d = odoByVeh[v.id]; if (d) s.distance += (d.max - d.min); if (v.plate) s.plates.push(v.plate); });
    (fuelR.data || []).forEach(f => { if (!inYear(f.created_at)) return; if (f.status !== 'approved' && f.status !== 'deducted') return; const s = S(f.emp_id); s.fuel += Number(f.amount || 0); s.fuel_count++; });
    (maintR.data || []).forEach(m => { if (!inYear(m.created_at)) return; if (!['approved', 'serviced', 'paid'].includes(m.status)) return; const s = S(m.emp_id); const amt = m.amount_actual != null ? m.amount_actual : (m.approved_amount != null ? m.approved_amount : m.amount_est); s.maint += Number(amt || 0); s.maint_count++; });
    const rows = Object.values(stat).map(s => {
      const bpk = s.distance > 0 ? (s.fuel / s.distance) : null;
      const flags = [];
      if (s.fuel > 0 && s.distance <= 0) flags.push('เบิกน้ำมันแต่ไม่มีระยะทาง (ไม่ได้บันทึกเลขไมล์)');
      if (bpk != null && bpk > 3) flags.push('ค่าน้ำมันต่อ กม. สูงผิดปกติ (' + bpk.toFixed(1) + ' ฿/กม.)');
      if (s.maint > 0 && s.distance <= 0) flags.push('เบิกซ่อมแต่ไม่มีระยะทาง');
      return { emp_id: s.emp_id, name: s.name, branch: s.branch, plates: s.plates.join(', '), distance: Math.round(s.distance), fuel: Math.round(s.fuel), fuel_count: s.fuel_count, maint: Math.round(s.maint), maint_count: s.maint_count, baht_per_km: bpk != null ? Math.round(bpk * 100) / 100 : null, flags };
    }).sort((a, b) => b.distance - a.distance);
    return { ok: true, year, rows, totals: { distance: rows.reduce((a, b) => a + b.distance, 0), fuel: rows.reduce((a, b) => a + b.fuel, 0), maint: rows.reduce((a, b) => a + b.maint, 0), flagged: rows.filter(r => r.flags.length).length } };
  }
  // ★ สรุประยะทางรายวันของแต่ละไรเดอร์ (จับการคีย์เลขไมล์ผิด) — ระยะวันนั้น = หลังงาน − ก่อนงาน
  async function hrRiderDailyDistance(p) {
    p = p || {};
    const month = String(p.month || bkkToday().slice(0, 7));   // YYYY-MM
    const mStart = month + '-01', mEnd = month + '-31';
    const TH = 200;   // เกณฑ์ผิดปกติ กม./วัน
    const [odoR, vehR, empR, brR] = await Promise.all([
      sb().from('rider_odometer').select('vehicle_id,log_date,phase,odo,edited_by').gte('log_date', mStart).lte('log_date', mEnd),
      sb().from('rider_vehicles').select('id,emp_id,plate'),
      sb().from('employees').select('emp_id,name,nickname,branch_id'),
      sb().from('branches').select('branch_id,name'),
    ]);
    const veh = {}; (vehR.data || []).forEach(v => veh[v.id] = v);
    const emp = {}; (empR.data || []).forEach(e => emp[e.emp_id] = e);
    const brN = {}; (brR.data || []).forEach(b => brN[b.branch_id] = b.name);
    const byVD = {};   // vehicle|date → {start,end}
    (odoR.data || []).forEach(o => { const k = o.vehicle_id + '|' + o.log_date; const g = byVD[k] || (byVD[k] = { vehicle_id: o.vehicle_id, log_date: o.log_date }); g[o.phase] = o; });
    const byEmp = {};
    Object.values(byVD).forEach(g => {
      const v = veh[g.vehicle_id]; const empId = v ? v.emp_id : null; if (!empId) return;
      const s = g.start ? Number(g.start.odo) : null, e = g.end ? Number(g.end.odo) : null;
      let dist = null; const flags = [];
      if (s != null && e != null) { dist = e - s; if (dist < 0) flags.push('เลขไมล์ถอยหลัง (หลังงาน < ก่อนงาน)'); else if (dist > TH) flags.push('ระยะทางต่อวันสูงผิดปกติ (' + dist.toLocaleString() + ' กม.)'); }
      else flags.push('ข้อมูลไม่ครบ (มีแค่' + (g.start ? 'ก่อนงาน' : 'หลังงาน') + ')');
      const edited = !!((g.start && g.start.edited_by) || (g.end && g.end.edited_by));
      const rec = { log_date: g.log_date, plate: (v && v.plate) || '', start: s, end: e, distance: dist, flags, edited };
      const E = byEmp[empId] || (byEmp[empId] = { emp_id: empId, name: (emp[empId] && (emp[empId].nickname || emp[empId].name)) || empId, branch: (emp[empId] && brN[emp[empId].branch_id]) || '', days: [], total: 0, flagged: 0 });
      E.days.push(rec); if (dist != null && dist > 0) E.total += dist; if (flags.length) E.flagged++;
    });
    const riders = Object.values(byEmp).map(E => { E.days.sort((a, b) => a.log_date < b.log_date ? 1 : -1); return E; }).sort((a, b) => b.total - a.total);
    return { ok: true, month, threshold: TH, riders, totals: { riders: riders.length, flagged_days: riders.reduce((s, r) => s + r.flagged, 0), distance: riders.reduce((s, r) => s + r.total, 0) } };
  }
  async function hrFuelList(p) {
    p = p || {};
    let q = sb().from('rider_fuel_claims').select('*').order('created_at', { ascending: false });
    if (p.branch) q = q.eq('branch_id', p.branch);
    if (p.month) q = q.eq('cycle_month', p.month);
    if (p.status) q = q.eq('status', p.status);
    if (p.pending) q = q.eq('status', 'submitted');
    const { data, error } = await q.limit(400);
    if (error) throw error;
    const rows = data || [];
    // สถิติต่อคนในรอบ
    const byEmp = {};
    rows.forEach(r => { const m = byEmp[r.emp_id] || (byEmp[r.emp_id] = { emp_id: r.emp_id, emp_name: r.emp_name, count: 0, approved: 0, submitted: 0 }); m.count++; if (r.status === 'approved') m.approved += Number(r.amount || 0); if (r.status === 'submitted') m.submitted += Number(r.amount || 0); });
    return { ok: true, rows, status_label: RFUEL_STATUS, stats: Object.values(byEmp) };
  }
  async function hrFuelReview(d, auth) {
    const me = await _termActor(auth);
    if (me.role !== 'hr') return { ok: false, error: 'เฉพาะสำนักงาน (HR) เท่านั้นที่อนุมัติค่าน้ำมันได้' };
    d = d || {};
    if (!d.id) return { ok: false, error: 'ไม่ระบุคำขอ' };
    const { data: r } = await sb().from('rider_fuel_claims').select('*').eq('id', d.id).maybeSingle();
    if (!r) return { ok: false, error: 'ไม่พบคำขอ' };
    // ติ๊กบิลตัวจริงอย่างเดียว (ไม่เปลี่ยนสถานะ)
    if (d.action === 'receipt') {
      await sb().from('rider_fuel_claims').update({ physical_receipt: d.physical_receipt !== false }).eq('id', d.id);
      return { ok: true };
    }
    if (r.status !== 'submitted') return { ok: false, error: 'คำขอนี้ถูกพิจารณาไปแล้ว (' + (RFUEL_STATUS[r.status] || r.status) + ')' };
    const action = ['approve', 'reject'].includes(d.action) ? d.action : 'approve';
    if (action === 'reject' && (!d.note || !String(d.note).trim())) return { ok: false, error: 'ไม่อนุมัติ ต้องระบุเหตุผล' };
    const upd = { status: action === 'approve' ? 'approved' : 'rejected', reviewed_by: d.by || 'สำนักงาน (HR)', reviewed_at: new Date().toISOString(), review_note: d.note ? String(d.note).trim() : null };
    if (action === 'approve' && d.physical_receipt != null) upd.physical_receipt = d.physical_receipt === true;
    await sb().from('rider_fuel_claims').update(upd).eq('id', d.id);
    try {
      await sb().from('emp_notifications').insert({ emp_id: r.emp_id, kind: action === 'approve' ? 'info' : 'warn',
        title: (action === 'approve' ? '✅ อนุมัติเบิกน้ำมัน ' : 'ไม่อนุมัติเบิกน้ำมัน ') + r.claim_no + (action === 'approve' ? ' · ' + Number(r.amount).toLocaleString() + ' บาท' : ''),
        body: action === 'approve' ? 'ยอดนี้จะถูกหักคืนจากเงินเดือนรอบนี้' : ('เหตุผล: ' + String(d.note).trim()), ref: 'fuel:' + d.id, created_by: d.by || 'สำนักงาน (HR)' });
    } catch (_e) {}
    await logAct(action === 'approve' ? 'อนุมัติเบิกน้ำมัน ' + r.claim_no : 'ไม่อนุมัติเบิกน้ำมัน ' + r.claim_no, r.emp_id, Number(r.amount).toLocaleString());
    return { ok: true };
  }
  // คีย์เบิกน้ำมันแทนไรเดอร์ / ย้อนหลัง (HR) — ระบุรอบ + อนุมัติทันทีได้
  async function hrFuelCreate(d, auth) {
    const me = await _termActor(auth);
    if (me.role !== 'hr') return { ok: false, error: 'เฉพาะสำนักงาน (HR) เท่านั้น' };
    d = d || {};
    if (!d.emp_id) return { ok: false, error: 'เลือกพนักงาน' };
    const amt = Math.floor(Number(d.amount) || 0);
    if (amt <= 0) return { ok: false, error: 'ระบุยอดเบิก' };
    const { data: emp } = await sb().from('employees').select('emp_id,name,nickname,branch_id').eq('emp_id', d.emp_id).maybeSingle();
    if (!emp) return { ok: false, error: 'ไม่พบพนักงาน' };
    const { data: br } = await sb().from('branches').select('name').eq('branch_id', emp.branch_id || '').maybeSingle();
    const month = d.cycle_month || cycleMonthOf();   // ดีฟอลต์ = เดือนสิ้นรอบ 21–20 (ไม่ใช่เดือนปฏิทิน)
    const pre = 'RF-' + (new Date().getFullYear() + 543) + '-';
    const { data: all } = await sb().from('rider_fuel_claims').select('claim_no').like('claim_no', pre + '%').order('claim_no', { ascending: false }).limit(1);
    let n = 0; if (all && all.length) { const m = String(all[0].claim_no).match(/(\d+)$/); if (m) n = parseInt(m[1], 10) || 0; }
    const claim_no = pre + String(n + 1).padStart(4, '0');
    let receipt_url = null;
    if (d.receipt) { const u = await _uploadMany('fuel/hr', [d.receipt]); receipt_url = u[0] || null; }
    const approveNow = d.approve === true;
    const row = {
      claim_no, emp_id: emp.emp_id, emp_name: emp.name, nickname: emp.nickname || null,
      branch_id: emp.branch_id || null, branch_name: (br && br.name) || null,
      amount: amt, odometer: (d.odometer != null && d.odometer !== '') ? parseInt(d.odometer) || null : null,
      shop_name: d.shop_name || null, receipt_url, note: (d.note || '').trim() || 'คีย์โดยสำนักงาน',
      cycle_month: month, physical_receipt: d.physical_receipt === true, device: 'hr-console',
      status: approveNow ? 'approved' : 'submitted',
    };
    if (approveNow) { row.reviewed_by = me.name; row.reviewed_at = new Date().toISOString(); }
    const { data: ins, error } = await sb().from('rider_fuel_claims').insert(row).select('id').maybeSingle();
    if (error) throw error;
    await logAct('คีย์เบิกน้ำมัน ' + claim_no + (approveNow ? ' (อนุมัติทันที)' : '') + ' รอบ ' + month, emp.emp_id, amt.toLocaleString());
    return { ok: true, claim_no, id: ins && ins.id, approved: approveNow };
  }

  async function _fuelCfg() {
    const { data } = await sb().from('rider_fuel_config').select('*').eq('id', 1).maybeSingle();
    return data || { enabled: true, per_claim_max: 500, total_max: 1500, require_odometer: false, open_weekday: 1 };
  }
  // นับรายการเบิกน้ำมัน + เบิกซ่อม ที่ "รออนุมัติ" (แจ้งเตือน HR)
  async function hrRiderPending(p) {
    p = p || {};
    let fq = sb().from('rider_fuel_claims').select('id,emp_name,nickname,amount,branch_id,branch_name,created_at').eq('status', 'submitted').order('created_at', { ascending: false }).limit(30);
    let mq = sb().from('rider_claims').select('id,emp_name,nickname,item_name,amount_est,branch_id,branch_name,created_at').eq('status', 'submitted').order('created_at', { ascending: false }).limit(30);
    if (p.branch) { fq = fq.eq('branch_id', p.branch); mq = mq.eq('branch_id', p.branch); }
    const [fuelR, maintR] = await Promise.all([fq, mq]);
    const fuel = fuelR.data || [], maint = maintR.data || [];
    return {
      ok: true,
      fuel_count: fuel.length, maint_count: maint.length,
      fuel_amount: fuel.reduce((s, r) => s + Number(r.amount || 0), 0),
      maint_amount: maint.reduce((s, r) => s + Number(r.amount_est || 0), 0),
      fuel: fuel.slice(0, 8), maint: maint.slice(0, 8),
    };
  }

  // แจ้งเตือน HR: คำขอเบิกเงินล่วงหน้า "รออนุมัติ" (status='submitted')
  async function hrAdvancePending(p) {
    p = p || {};
    let q = sb().from('advance_requests').select('id,req_no,emp_id,emp_name,nickname,amount,kind,branch_id,branch_name,created_at')
      .eq('status', 'submitted').order('created_at', { ascending: false }).limit(50);
    if (p.branch) q = q.eq('branch_id', p.branch);
    const { data } = await q;
    const rows = data || [];
    return {
      ok: true,
      count: rows.length,
      amount: rows.reduce((s, r) => s + Number(r.amount || 0), 0),
      emergency_count: rows.filter(r => r.kind === 'emergency').length,
      rows: rows.slice(0, 8),
    };
  }

  // เปลี่ยน "รอบที่จะหัก" (cycle_month) ของใบเบิกน้ำมัน — HR เท่านั้น · เฉพาะใบที่ยังไม่ถูกหัก
  async function hrFuelSetCycle(d, auth) {
    const me = await _termActor(auth);
    if (me.role !== 'hr') return { ok: false, error: 'เฉพาะสำนักงาน (HR) เท่านั้น' };
    d = d || {};
    if (!d.id) return { ok: false, error: 'ไม่ระบุคำขอ' };
    if (!/^\d{4}-\d{2}$/.test(String(d.cycle_month || ''))) return { ok: false, error: 'รูปแบบรอบไม่ถูกต้อง (YYYY-MM)' };
    const { data: r } = await sb().from('rider_fuel_claims').select('id,deducted,claim_no,emp_id').eq('id', d.id).maybeSingle();
    if (!r) return { ok: false, error: 'ไม่พบคำขอ' };
    if (r.deducted) return { ok: false, error: 'ใบนี้หักไปแล้ว เปลี่ยนรอบไม่ได้ (ต้องเปิดรอบที่หักก่อน)' };
    const { error } = await sb().from('rider_fuel_claims').update({ cycle_month: d.cycle_month }).eq('id', d.id);
    if (error) throw error;
    await logAct('เปลี่ยนรอบหักค่าน้ำมัน ' + r.claim_no, r.emp_id, d.cycle_month);
    return { ok: true };
  }
  async function hrFuelCfgGet() { return { ok: true, config: await _fuelCfg() }; }
  async function hrFuelCfgSave(d, auth) {
    const me = await _termActor(auth);
    if (me.role !== 'hr') return { ok: false, error: 'เฉพาะสำนักงาน (HR) เท่านั้น' };
    d = d || {};
    const row = { id: 1, updated_at: new Date().toISOString() };
    if (d.enabled !== undefined) row.enabled = d.enabled !== false;
    if (d.per_claim_max !== undefined) row.per_claim_max = parseInt(d.per_claim_max) || 500;
    if (d.total_max !== undefined) row.total_max = parseInt(d.total_max) || 1500;
    if (d.require_odometer !== undefined) row.require_odometer = d.require_odometer === true;
    if (d.open_weekday !== undefined) { const w = parseInt(d.open_weekday); row.open_weekday = (w >= 0 && w <= 6) ? w : 1; }
    const { error } = await sb().from('rider_fuel_config').upsert(row, { onConflict: 'id' });
    if (error) throw error;
    await logAct('บันทึกตั้งค่าเบิกน้ำมัน', null, null);
    return { ok: true };
  }

  // ---------- งาน ผจก. (Manager Tasks) ----------
  async function _uploadMany(prefix, arr) {
    const urls = [];
    for (const m of (arr || [])) {
      if (typeof m === 'string' && m.startsWith('data:')) {
        try { urls.push(await window.HR.uploadPhoto('employee-docs', prefix + '_' + Date.now() + '_' + urls.length + '.jpg', m)); } catch (e) { console.warn('mtask upload', e); }
      } else if (typeof m === 'string' && m) urls.push(m);
    }
    return urls;
  }
  async function hrMtaskCreate(d) {
    d = d || {};
    const title = String(d.title || '').trim();
    if (!title) return { ok: false, error: 'กรอกหัวข้องาน' };

    // branch_id = '*' หรือ all:true → สร้างงานเดียวกันให้ทุกสาขา (คนละใบ แยกไทม์ไลน์)
    const allBranches = d.all === true || String(d.branch_id) === '*';
    let branches = [];
    if (allBranches) {
      const { data: brs } = await sb().from('branches').select('branch_id').order('branch_id');
      branches = (brs || []).map(b => b.branch_id);
      if (!branches.length) return { ok: false, error: 'ไม่พบสาขาในระบบ' };
    } else if (Array.isArray(d.branch_ids) && d.branch_ids.length) {
      branches = d.branch_ids.map(String);
    } else {
      if (!d.branch_id) return { ok: false, error: 'เลือกสาขา' };
      branches = [d.branch_id];
    }

    // บทลงโทษ (เลือกได้หลายอย่าง) → csv
    const penModes = [];
    if (d.penalty_note) penModes.push('note');
    if (d.penalty_score) penModes.push('score');
    if (d.penalty_warning) penModes.push('warning');
    const penalty_mode = penModes.length ? penModes.join(',') : null;

    const photos = await _uploadMany('mtask/hr', d.hr_photos);   // อัปโหลดครั้งเดียว ใช้ร่วมทุกสาขา
    const baseRow = (br) => ({
      title, detail: (d.detail || '').trim() || null, branch_id: br,
      priority: d.priority === 'urgent' ? 'urgent' : 'normal', source: d.source || 'HR',
      due_date: d.due_date || null, hr_photos: photos.length ? photos : null, created_by: d.created_by || 'HR', status: 'todo',
    });
    const extRow = (br) => ({
      ...baseRow(br),
      require_photo: d.require_photo === true,
      penalty_mode, penalty_note: (d.penalty_note || '').trim() || null,
      penalty_points: (d.penalty_score && Number(d.penalty_points) > 0) ? Math.round(Number(d.penalty_points)) : null,
      penalty_warn_auto: d.penalty_warning === true && d.penalty_warn_auto === true,
      task_type: (d.task_type || 'general'),
      ack_required: d.ack_required === true,
      source_link: (d.source_link || '').trim() || null,
    });
    const ids = []; let degraded = false;
    for (const br of branches) {
      // ลองใส่คอลัมน์เต็มก่อน · ถ้ายังไม่ได้รัน mgr_task_ext.sql (คอลัมน์ใหม่ยังไม่มี) ให้ถอยไปคอลัมน์พื้นฐาน งานจะได้ขึ้นบอร์ดทันที
      let ins = await sb().from('mgr_tasks').insert(extRow(br)).select('id').single();
      if (ins.error) { degraded = true; ins = await sb().from('mgr_tasks').insert(baseRow(br)).select('id').single(); }
      if (ins.error) throw ins.error;
      ids.push(ins.data.id);
      await sb().from('mgr_task_feed').insert({ task_id: ins.data.id, role: 'hr', sender_name: 'HR', kind: 'assign', message: 'มอบหมายงาน: ' + title, photos: photos.length ? photos : null });
    }
    // batch_id = รวมงานทุกสาขาเป็นชุดเดียว (ไว้ทำการ์ดสรุปใบเดียว) — เขียนแยกกันฟ้องถ้าคอลัมน์ยังไม่มี
    let batch_id = null;
    if (ids.length > 1) {
      batch_id = 'B' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      try { const { error } = await sb().from('mgr_tasks').update({ batch_id }).in('id', ids); if (error) batch_id = null; } catch (_e) { batch_id = null; }
    }
    await logAct('มอบหมายงาน ผจก.', null, title + ' · ' + (allBranches ? ('ทุกสาขา (' + branches.length + ')') : ('สาขา ' + branches[0])));
    return { ok: true, id: ids[0], ids, count: ids.length, all: allBranches, degraded, batch_id };
  }
  // หา id งานของ "สาขาตัวเอง" ในชุด batch (ใช้ตอน ผจก. กดปุ่มการ์ดสรุปทุกสาขาจากไลน์)
  async function hrMtaskByBatch(p) {
    p = p || {};
    if (!p.batch_id || !p.branch) return { ok: false, error: 'ต้องระบุ batch_id และ branch' };
    const { data, error } = await sb().from('mgr_tasks').select('id').eq('batch_id', String(p.batch_id)).eq('branch_id', String(p.branch)).limit(1).maybeSingle();
    if (error) return { ok: false, error: error.message };
    return { ok: true, id: data ? data.id : null };
  }
  // นับคิวงาน/รออนุมัติ สำหรับ badge บนแท็บเมนู (HR = ทุกสาขา · ผจก. = สาขาตัวเอง เฉพาะงานที่เกี่ยว)
  async function hrNavBadges(p) {
    p = p || {};
    const branch = p.branch || null;
    const today = new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10);
    const C = async (q) => { try { const { count } = await q; return count || 0; } catch (_e) { return 0; } };
    let mtQ = sb().from('mgr_tasks').select('*', { count: 'exact', head: true }).in('status', ['todo', 'review']);
    if (branch) mtQ = mtQ.eq('branch_id', branch);
    // ★ "งานรอตรวจ" ต้องนับชุดเดียวกับคิวที่เปิดเข้าไปเห็นจริง (hrMgrIntaskList ข้างล่าง)
    //   เดิมนับทุกแถว submitted ของ "วันนี้" เฉย ๆ → badge / แจ้งเตือนไลน์ / หน้าจริง ได้คนละเลข
    const mgrdailyrev = await (async () => {
      try {
        const yd = addDays(today, -1);
        const cols = 'id,work_date,shift_id,task_def_id,needs_mgr,mgr_checked_at,fix_done_at';
        const carryFrom = addDays(today, -3);   // ★ ให้ตรงกับคิว (ยกงานที่ยังไม่ตรวจของ 3 วันก่อนมาด้วย · ทั้งรอตรวจและผลัดถัดไปผ่านแล้วรอ ผจก.)
        let tq = sb().from('task_assignments').select(cols).gte('work_date', carryFrom).lte('work_date', today).in('status', ['submitted', 'approved']).is('mgr_checked_at', null).limit(1000);
        let tq2 = sb().from('task_assignments').select(cols).eq('status', 'submitted').not('fix_done_at', 'is', null).is('mgr_checked_at', null).limit(100);
        if (branch) { tq = tq.eq('branch_id', branch); tq2 = tq2.eq('branch_id', branch); }
        const [tR, t2R, dfR, shR] = await Promise.all([
          tq, tq2,
          sb().from('task_defs').select('id,mgr_review,mgr_owner'),
          sb().from('shifts').select('shift_id,mgr_review,start_time,end_time'),
        ]);
        const defMgr = {}; (dfR.data || []).forEach(d => { defMgr[d.id] = !!d.mgr_review; });
        const defOwn = {}; (dfR.data || []).forEach(d => { defOwn[d.id] = !!d.mgr_owner; });
        const shOff = {}, shOvn = {};
        (shR.data || []).forEach(s => {
          shOff[s.shift_id] = (s.mgr_review === false);
          shOvn[s.shift_id] = !!(s.start_time && s.end_time && String(s.end_time) <= String(s.start_time));
        });
        const byId = {};
        (tR.data || []).forEach(t => { byId[t.id] = t; });
        (t2R.data || []).forEach(t => { byId[t.id] = t; });   // งานแก้แล้วส่งกลับ (ข้ามวันได้)
        return Object.values(byId).filter(t => {
          if (t.mgr_checked_at) return false;
          const isResubmit = !!t.fix_done_at;
          if (!isResubmit && (String(t.work_date) > today || String(t.work_date) < carryFrom)) return false;
          return t.needs_mgr === true || (!!defMgr[t.task_def_id] && (defOwn[t.task_def_id] || !shOff[t.shift_id]));
        }).length;
      } catch (_e) { return 0; }
    })();
    const out = { mgrtasks: await C(mtQ), mgrdailyrev };

    // ★ 24 ก.ย. 69 — ป้ายแดงที่ ผจก. ต้องเห็น (นับตามสาขาเมื่อเป็น ผจก. · HR เห็นทุกสาขา)
    //   เดิมสองอันนี้อยู่ในบล็อก if(!branch) ซึ่ง ผจก. ไม่มีวันเข้าถึง → ป้ายไม่เคยขึ้น
    //   เคสจริง: งานตรวจเชลฟ์รอ ผจก. ตรวจแล้วไม่มีอะไรเตือน จึงหลุดไม่ได้ตรวจ
    //   นับ "ค้างทั้งหมด" ไม่จำกัดวัน — ของจริงพบงานค้างตั้งแต่ 9 ก.ค. ถ้าจำกัดช่วงวันป้ายจะไม่ขึ้นและหลุดต่อไปเรื่อย ๆ
    out.shelf = await C((() => {
      let q = sb().from('shelf_checks').select('*', { count: 'exact', head: true }).eq('status', 'submitted');
      if (branch) q = q.eq('branch_id', branch); return q; })());
    // ★ 25 ก.ย. 69 — ใบเบิกเสื้อรอนำจ่าย (ไม่จำกัดวัน เหตุผลเดียวกับป้ายตรวจเชลฟ์)
    out.shirt = await C((() => {
      let q = sb().from('shirt_orders').select('*', { count: 'exact', head: true }).eq('status', 'pending');
      if (branch) q = q.eq('branch_id', branch); return q; })());
    out.recruit = await C((() => {
      let q = sb().from('applicants').select('*', { count: 'exact', head: true }).eq('status', 'new');
      if (_apSoftDel) q = q.is('deleted_at', null);
      if (branch) q = q.eq('branch_id', branch); return q; })());

    if (!branch) {   // คิวอนุมัติฝั่ง HR
      out.leaves = await C(sb().from('leaves').select('*', { count: 'exact', head: true }).eq('status', 'pending'));
      out.advance = await C(sb().from('advance_requests').select('*', { count: 'exact', head: true }).eq('status', 'submitted'));
      out.submissions = await C(sb().from('profile_submissions').select('*', { count: 'exact', head: true }).eq('status', 'pending'));
      const fuel = await C(sb().from('rider_fuel_claims').select('*', { count: 'exact', head: true }).eq('status', 'submitted'));
      const repair = await C(sb().from('rider_claims').select('*', { count: 'exact', head: true }).eq('status', 'submitted'));
      out.rider = fuel + repair;
      out.attnedit = await C(sb().from('dual_requests').select('*', { count: 'exact', head: true }).eq('status', 'pending'));   // ★ คำขอควบกะรอ HR
    }
    return { ok: true, counts: out };
  }
  async function hrMtaskList(branch) {
    let q = sb().from('mgr_tasks').select('*').order('updated_at', { ascending: false }).limit(300);
    if (branch) q = q.eq('branch_id', branch);
    const [tR, brR] = await Promise.all([q, sb().from('branches').select('branch_id,name')]);
    if (tR.error) throw tR.error;
    const brName = {}; (brR.data || []).forEach(b => { brName[b.branch_id] = b.name; });
    const rows = (tR.data || []).map(t => ({ ...t, branch_name: brName[t.branch_id] || t.branch_id || '—' }));
    return { ok: true, rows };
  }
  async function hrMtaskGet(id) {
    if (!id) return { ok: false, error: 'ไม่ระบุงาน' };
    const { data, error } = await sb().from('mgr_tasks').select('*').eq('id', id).maybeSingle();
    if (error) throw error;
    if (!data) return { ok: false, error: 'ไม่พบงาน' };
    const { data: br } = await sb().from('branches').select('name').eq('branch_id', data.branch_id || '').maybeSingle();
    return { ok: true, task: { ...data, branch_name: (br && br.name) || data.branch_id || '—' } };
  }
  async function hrMtaskStage(id, status, actorRole, actorName) {
    const allowed = ['todo', 'doing', 'review', 'done'];
    if (!id || !allowed.includes(status)) return { ok: false, error: 'ข้อมูลไม่ถูกต้อง' };
    const upd = { status, updated_at: new Date().toISOString() };
    if (status === 'done') upd.done_at = new Date().toISOString();
    const { error } = await sb().from('mgr_tasks').update(upd).eq('id', id);
    if (error) throw error;
    const lbl = ({ todo: 'งานใหม่', doing: 'กำลังทำ', review: 'ใกล้เสร็จ', done: 'สำเร็จ' })[status];
    await sb().from('mgr_task_feed').insert({ task_id: id, role: actorRole || 'mgr', sender_name: actorName || 'ผจก.', kind: 'status', message: 'เปลี่ยนสถานะ → ' + lbl });
    return { ok: true };
  }
  // HR ตีกลับงานที่ ผจก.ปิดว่าเสร็จแล้ว → ย้ายการ์ดกลับไป "กำลังทำ" พร้อมเหตุผล (+ รูปวาดชี้จุด)
  async function hrMtaskReject(d) {
    d = d || {};
    if (!d.id) return { ok: false, error: 'ไม่ระบุงาน' };
    const note = String(d.note || '').trim();
    if (!note) return { ok: false, error: 'ระบุเหตุผลที่ตีกลับ' };
    const back = ['todo', 'doing', 'review'].includes(d.back_to) ? d.back_to : 'doing';
    const { data: t } = await sb().from('mgr_tasks').select('title,branch_id,assignee_emp,assignee_name').eq('id', d.id).maybeSingle();
    if (!t) return { ok: false, error: 'ไม่พบงานนี้' };

    const photos = await _uploadMany('mtask/reject', d.photos);
    const { error } = await sb().from('mgr_tasks').update({ status: back, done_at: null, updated_at: new Date().toISOString() }).eq('id', d.id);
    if (error) throw error;
    await sb().from('mgr_task_feed').insert({
      task_id: d.id, role: 'hr', sender_name: 'HR', kind: 'status',
      message: '⤴ ตีกลับให้แก้ไข: ' + note, photos: photos.length ? photos : null,
    });
    // แจ้งพนักงานที่รับผิดชอบ (ถ้ามอบต่อไว้)
    if (t.assignee_emp) {
      try {
        await sb().from('emp_notifications').insert({
          emp_id: t.assignee_emp, kind: 'mgr_task',
          title: 'งานถูกตีกลับให้แก้ไข', body: 'งาน: ' + (t.title || '-') + '\nเหตุผล: ' + note,
          ref: 'mgr_task', created_by: 'ผู้จัดการ',
        });
      } catch (e) { console.warn('mtask reject notify', e); }
    }
    await logAct('ตีกลับงาน ผจก.', null, (t.title || '') + ' · สาขา ' + (t.branch_id || '') + ' · ' + note);
    return { ok: true };
  }
  async function hrMtaskFeedAdd(d) {
    d = d || {};
    if (!d.task_id) return { ok: false, error: 'ไม่ระบุงาน' };
    const msg = (d.message || '').trim();
    const photos = await _uploadMany('mtask/feed', d.photos);
    if (!msg && !photos.length) return { ok: false, error: 'พิมพ์ข้อความหรือแนบรูป' };
    const { error } = await sb().from('mgr_task_feed').insert({
      task_id: d.task_id, role: d.role || 'mgr', sender_name: d.sender_name || '', message: msg || null,
      photos: photos.length ? photos : null, kind: d.kind || 'chat',
    });
    if (error) throw error;
    await sb().from('mgr_tasks').update({ updated_at: new Date().toISOString() }).eq('id', d.task_id);
    return { ok: true };
  }
  async function hrMtaskFeedList(taskId) {
    if (!taskId) return { ok: false, error: 'ไม่ระบุงาน' };
    const { data, error } = await sb().from('mgr_task_feed').select('*').eq('task_id', taskId).order('created_at', { ascending: true });
    if (error) throw error;
    return { ok: true, rows: data || [] };
  }
  // ---------- งานประจำวัน ผจก. (Manager Daily Checklist) ----------
  async function hrMdailyDefsList() {
    const { data, error } = await sb().from('mgr_daily_defs').select('*').order('sort').order('id');
    if (error) throw error;
    return { ok: true, rows: data || [] };
  }
  async function hrMdailyDefsSave(d) {
    d = d || {};
    if (!d.title || !String(d.title).trim()) return { ok: false, error: 'กรอกชื่องาน' };
    const row = { title: String(d.title).trim(), min_photos: Math.max(0, parseInt(d.min_photos) || 0), sort: Number(d.sort) || 0, active: d.active !== false };
    if (d.id) { const { error } = await sb().from('mgr_daily_defs').update(row).eq('id', d.id); if (error) throw error; }
    else { const { error } = await sb().from('mgr_daily_defs').insert(row); if (error) throw error; }
    await logAct('บันทึกงานประจำวัน ผจก.', null, row.title);
    return { ok: true };
  }
  async function hrMdailyDefsDelete(id) {
    if (!id) return { ok: false, error: 'ไม่ระบุ' };
    const { error } = await sb().from('mgr_daily_defs').delete().eq('id', id);
    if (error) throw error;
    return { ok: true };
  }
  // เช็กลิสต์ของสาขา/วันนั้น = เทมเพลต active + ผลที่ทำแล้ว (merge)
  async function hrMdailyToday(branch, date) {
    const d = date || bkkToday();
    const [defR, logR] = await Promise.all([
      sb().from('mgr_daily_defs').select('*').eq('active', true).order('sort').order('id'),
      branch ? sb().from('mgr_daily_logs').select('*').eq('branch_id', branch).eq('work_date', d)
             : Promise.resolve({ data: [] }),
    ]);
    if (defR.error) throw defR.error;
    const logByDef = {}; (logR.data || []).forEach(l => { logByDef[l.def_id] = l; });
    const items = (defR.data || []).map(def => {
      const l = logByDef[def.id];
      return {
        def_id: def.id, title: def.title, min_photos: def.min_photos || 0,
        log_id: l ? l.id : null, status: l ? l.status : 'todo',
        photos: (l && l.photos) || [], note: (l && l.note) || '',
        review_note: (l && l.review_note) || '', review_markup: (l && l.review_markup) || [],
        done_name: (l && l.done_name) || '', submitted_at: l ? l.submitted_at : null,
      };
    });
    const done = items.filter(i => i.status !== 'todo').length;
    return { ok: true, date: d, items, total: items.length, done };
  }
  async function hrMdailySubmit(d) {
    d = d || {};
    if (!d.def_id || !d.branch_id) return { ok: false, error: 'ข้อมูลไม่ครบ' };
    const today = bkkToday();
    const wd = d.work_date || today;
    if (wd !== today) return { ok: false, error: 'ส่งได้เฉพาะงานของวันนี้' };
    // ล็อกถ้าตรวจแล้ว (ผ่าน/ไม่ผ่าน) — แก้ในวันถัดไป
    const { data: cur } = await sb().from('mgr_daily_logs').select('id,status').eq('def_id', d.def_id).eq('branch_id', d.branch_id).eq('work_date', wd).maybeSingle();
    if (cur && (cur.status === 'approved' || cur.status === 'rejected')) return { ok: false, error: 'HR ตรวจแล้ว — ปรับปรุงในวันถัดไป' };
    const photos = await _uploadMany('mdaily/' + d.branch_id, d.photos);
    const row = {
      def_id: d.def_id, branch_id: d.branch_id, work_date: wd, status: 'submitted',
      photos: photos.length ? photos : null, note: (d.note || '').trim() || null,
      done_by: d.emp_id || null, done_name: d.emp_name || null, submitted_at: new Date().toISOString(),
      reviewer: null, review_note: null, review_markup: null, reviewed_at: null,
    };
    const { error } = await sb().from('mgr_daily_logs').upsert(row, { onConflict: 'def_id,branch_id,work_date' });
    if (error) throw error;
    return { ok: true };
  }
  async function hrMdailyReview(logId, status, note, markup) {
    if (!logId || !['approved', 'rejected'].includes(status)) return { ok: false, error: 'ข้อมูลไม่ถูกต้อง' };
    const upd = { status, reviewer: 'ผู้จัดการ', review_note: note || null, reviewed_at: new Date().toISOString() };
    if (status === 'rejected' && Array.isArray(markup) && markup.length) {
      const urls = [];
      for (const m of markup) {
        if (typeof m === 'string' && m.startsWith('data:')) { try { urls.push(await window.HR.uploadPhoto('employee-docs', 'mdailymk/' + logId + '_' + Date.now() + '_' + urls.length + '.jpg', m)); } catch (e) {} }
        else if (typeof m === 'string' && m) urls.push(m);
      }
      upd.review_markup = urls.length ? urls : null;
    }
    const { error } = await sb().from('mgr_daily_logs').update(upd).eq('id', logId);
    if (error) throw error;
    await logAct(status === 'approved' ? 'อนุมัติงานประจำวัน' : 'ตีกลับงานประจำวัน', null, '#' + logId + (note ? (' · ' + note) : ''));
    return { ok: true };
  }
  // บอร์ด HR: รวมทุกสาขาของวันนั้น + สรุป
  async function hrMdailyBoard(date, branch) {
    const d = date || bkkToday();
    const [defR, brR, logR] = await Promise.all([
      // ★ ไม่กรอง active — งานประจำวันเดิมถูกปิดแล้ว แต่ต้องเปิดดูประวัติย้อนหลังได้
      sb().from('mgr_daily_defs').select('*').order('sort').order('id'),
      sb().from('branches').select('branch_id,name').order('branch_id'),
      sb().from('mgr_daily_logs').select('*').eq('work_date', d),
    ]);
    if (defR.error) throw defR.error;
    const defs = defR.data || [];
    let branches = (brR.data || []);
    if (branch) branches = branches.filter(b => b.branch_id === branch);
    const logs = (logR.data || []);
    const logKey = {}; logs.forEach(l => { logKey[l.def_id + '|' + l.branch_id] = l; });
    const rows = branches.map(b => {
      const items = defs.map(def => {
        const l = logKey[def.id + '|' + b.branch_id];
        return { def_id: def.id, title: def.title, min_photos: def.min_photos || 0,
          log_id: l ? l.id : null, status: l ? l.status : 'todo',
          photos: (l && l.photos) || [], note: (l && l.note) || '', done_name: (l && l.done_name) || '',
          review_note: (l && l.review_note) || '', review_markup: (l && l.review_markup) || [] };
      });
      const done = items.filter(i => i.status !== 'todo').length;
      const pending = items.filter(i => i.status === 'submitted').length;
      return { branch_id: b.branch_id, branch_name: b.name, items, total: items.length, done, pending };
    });
    return { ok: true, date: d, rows, def_count: defs.length };
  }
  // รายงานย้อนหลังรายเดือน (ต่อสาขา)
  async function hrMdailyReport(month, branch) {
    const today = bkkToday();
    const m = month || today.slice(0, 7);
    const start = m + '-01';
    const y = parseInt(m.slice(0, 4)), mo = parseInt(m.slice(5, 7));
    const endMonth = iso(new Date(y, mo, 0));           // วันสุดท้ายของเดือน
    const endEff = endMonth < today ? endMonth : today; // ไม่นับวันอนาคต
    const days = (endEff >= start) ? daysBetween(start, endEff) : 0;
    const [defR, brR, logR] = await Promise.all([
      sb().from('mgr_daily_defs').select('id'),   // ★ รายงานย้อนหลัง — นับรวมงานที่ปิดไปแล้วด้วย
      sb().from('branches').select('branch_id,name').order('branch_id'),
      sb().from('mgr_daily_logs').select('branch_id,def_id,work_date,status').gte('work_date', start).lte('work_date', endEff),
    ]);
    if (defR.error) throw defR.error;
    const defCount = (defR.data || []).length;
    const expected = defCount * days;
    let branches = (brR.data || []);
    if (branch) branches = branches.filter(b => b.branch_id === branch);
    const logs = logR.data || [];
    const rows = branches.map(b => {
      const bl = logs.filter(l => l.branch_id === b.branch_id);
      const approved = bl.filter(l => l.status === 'approved').length;
      const rejected = bl.filter(l => l.status === 'rejected').length;
      const submitted = bl.filter(l => l.status === 'submitted').length;
      const done = bl.length;                             // ทำแล้ว (ส่ง/ผ่าน/ไม่ผ่าน)
      const missed = Math.max(0, expected - done);
      const pct = expected ? Math.round(done / expected * 100) : 0;
      const passPct = done ? Math.round(approved / done * 100) : 0;
      return { branch_id: b.branch_id, branch_name: b.name, expected, done, approved, rejected, submitted, missed, pct, pass_pct: passPct };
    });
    return { ok: true, month: m, days, def_count: defCount, expected, rows };
  }

  // ============================================================
  // ★ 21 ต.ค. 69 — สถิติการตรวจงานในกะของผู้จัดการ (รายเดือน ต่อสาขา)
  //   มาแทนหน้า "รายงานงานประจำวัน (รายเดือน)" ที่ขึ้น 0% เพราะงานประจำวันถูกปิดไปตั้งแต่ ก.ย. 69
  //   อ่านจาก task_assignments ที่มีอยู่แล้ว — ไม่ต้องเก็บข้อมูลใหม่
  //   needs_mgr = งานที่ต้องให้ ผจก. ตรวจ · mgr_checked_at/mgr_result = ผลการตรวจ
  // ============================================================
  async function hrMgrReviewStats(month, branch) {
    const today = bkkToday();
    const m = month || today.slice(0, 7);
    const start = m + '-01';
    const y = parseInt(m.slice(0, 4)), mo = parseInt(m.slice(5, 7));
    const endMonth = iso(new Date(y, mo, 0));          // วันสุดท้ายของเดือน
    const endEff = endMonth < today ? endMonth : today; // ไม่นับวันอนาคต
    if (endEff < start) return { ok: true, month: m, days: 0, rows: [], reviewers: [], daily: [], total: null };

    // ดึงทีละ 1000 แถวจนหมด — PostgREST จำกัดผลลัพธ์ต่อครั้ง ถ้าไม่ไล่หน้าจะได้ข้อมูลไม่ครบแบบเงียบ ๆ
    const COLS = 'branch_id,work_date,needs_mgr,mgr_result,mgr_checked_at,mgr_checked_by,submitted_at';
    const rowsAll = [];
    for (let from = 0; from < 20000; from += 1000) {
      const q = await sb().from('task_assignments').select(COLS)
        .gte('work_date', start).lte('work_date', endEff)
        .or('needs_mgr.eq.true,mgr_checked_at.not.is.null')
        .order('work_date').range(from, from + 999);
      if (q.error) throw q.error;
      const got = q.data || [];
      rowsAll.push(...got);
      if (got.length < 1000) break;
    }

    const brR = await sb().from('branches').select('branch_id,name').order('branch_id');
    let branches = (brR.data || []);
    if (branch) branches = branches.filter(b => b.branch_id === branch);
    const want = new Set(branches.map(b => b.branch_id));
    const rows = rowsAll.filter(r => want.has(r.branch_id));

    const hoursOf = (r) => {
      if (!r.submitted_at || !r.mgr_checked_at) return null;
      const h = (new Date(r.mgr_checked_at) - new Date(r.submitted_at)) / 3600000;
      return (h >= 0 && h < 24 * 60) ? h : null;      // ตัดค่าติดลบ/เพี้ยนทิ้ง ไม่ให้ลากค่ากลาง
    };
    const median = (a) => {
      if (!a.length) return null;
      const s = a.slice().sort((x, z) => x - z);
      const i = Math.floor(s.length / 2);
      const v = s.length % 2 ? s[i] : (s[i - 1] + s[i]) / 2;
      return Math.round(v * 10) / 10;
    };
    const summarize = (list) => {
      const need = list.filter(r => r.needs_mgr === true).length;
      const checked = list.filter(r => r.mgr_checked_at).length;
      const approved = list.filter(r => r.mgr_result === 'approved').length;
      const sent_back = list.filter(r => r.mgr_result === 'sent_back').length;
      const waiting = list.filter(r => r.needs_mgr === true && !r.mgr_checked_at).length;
      const hrs = list.map(hoursOf).filter(h => h != null);
      return {
        need, checked, approved, sent_back, waiting,
        pct: need ? Math.round(checked / need * 100) : null,
        back_pct: checked ? Math.round(sent_back / checked * 100) : null,
        median_hours: median(hrs), timed: hrs.length,
      };
    };

    const perBranch = branches.map(b => Object.assign(
      { branch_id: b.branch_id, branch_name: b.name },
      summarize(rows.filter(r => r.branch_id === b.branch_id))
    ));

    // ใครเป็นคนตรวจ (ชื่อเท่าที่ระบบบันทึกไว้)
    const byWho = {};
    rows.filter(r => r.mgr_checked_at).forEach(r => {
      const k = (r.mgr_checked_by || '').replace(/^ผจก\.\s*·\s*/, '').trim() || '(ไม่ระบุชื่อ)';
      (byWho[k] = byWho[k] || []).push(r);
    });
    const reviewers = Object.keys(byWho).map(k => {
      const list = byWho[k]; const s = summarize(list);
      const bset = [...new Set(list.map(r => r.branch_id))]
        .map(id => (branches.find(b => b.branch_id === id) || {}).name || id);
      return { name: k, checked: s.checked, approved: s.approved, sent_back: s.sent_back, median_hours: s.median_hours, branches: bset };
    }).sort((a, b) => b.checked - a.checked);

    // แนวโน้มรายวัน — % ที่ตรวจแล้วของแต่ละสาขาในแต่ละวัน
    const daily = [];
    for (let d = new Date(start + 'T00:00:00'); iso(d) <= endEff; d.setDate(d.getDate() + 1)) {
      const day = iso(d);
      const cell = { date: day, b: {} };
      branches.forEach(b => {
        const l = rows.filter(r => r.work_date === day && r.branch_id === b.branch_id);
        const need = l.filter(r => r.needs_mgr === true).length;
        const checked = l.filter(r => r.mgr_checked_at).length;
        cell.b[b.branch_id] = { need, checked, pct: need ? Math.round(checked / need * 100) : null };
      });
      daily.push(cell);
    }

    return {
      ok: true, month: m, start, end: endEff,
      days: daysBetween(start, endEff),
      rows: perBranch, reviewers, daily,
      total: summarize(rows),
      scanned: rows.length,
    };
  }

  // แก้ไขงานที่มอบหมาย (หัวข้อ/รายละเอียด/กำหนดส่ง/ด่วน/สาขา)
  async function hrMtaskUpdate(id, d) {
    d = d || {};
    if (!id) return { ok: false, error: 'ไม่ระบุงาน' };
    if (!d.title || !String(d.title).trim()) return { ok: false, error: 'กรอกหัวข้องาน' };
    const upd = {
      title: String(d.title).trim(),
      detail: (d.detail || '').trim() || null,
      due_date: d.due_date || null,
      priority: d.priority === 'urgent' ? 'urgent' : 'normal',
      updated_at: new Date().toISOString(),
    };
    if (d.branch_id) upd.branch_id = d.branch_id;
    const { error } = await sb().from('mgr_tasks').update(upd).eq('id', id);
    if (error) throw error;
    await sb().from('mgr_task_feed').insert({ task_id: id, role: 'hr', sender_name: 'HR', kind: 'status', message: 'แก้ไขรายละเอียดงาน' });
    await logAct('แก้ไขงาน ผจก.', null, upd.title);
    return { ok: true };
  }
  async function hrMtaskDelete(id) {
    if (!id) return { ok: false, error: 'ไม่ระบุงาน' };
    const { data: t } = await sb().from('mgr_tasks').select('title').eq('id', id).maybeSingle();
    await sb().from('mgr_task_feed').delete().eq('task_id', id);   // เผื่อ FK ไม่ได้ตั้ง cascade
    const { error } = await sb().from('mgr_tasks').delete().eq('id', id);
    if (error) throw error;
    await logAct('ลบงาน ผจก.', null, (t && t.title) || ('#' + id));
    return { ok: true };
  }
  // ผจก.มอบต่อให้พนักงานในสาขา
  async function hrMtaskAssign(id, empId, empName) {
    if (!id) return { ok: false, error: 'ไม่ระบุงาน' };
    const { error } = await sb().from('mgr_tasks').update({ assignee_emp: empId || null, assignee_name: empName || null, updated_at: new Date().toISOString() }).eq('id', id);
    if (error) throw error;
    await sb().from('mgr_task_feed').insert({ task_id: id, role: 'mgr', sender_name: 'ผจก.', kind: 'status', message: empName ? ('มอบหมายให้: ' + empName) : 'ยกเลิกการมอบหมาย' });
    // แจ้งพนักงานที่ถูกมอบหมาย → เห็นในกล่องแจ้งเตือน + งานโผล่ในหน้า "งานรับส่งผลัด"
    if (empId) {
      try {
        const { data: t } = await sb().from('mgr_tasks').select('title').eq('id', id).maybeSingle();
        await sb().from('emp_notifications').insert({
          emp_id: empId, kind: 'mgr_task',
          title: 'ได้รับมอบหมายงานจากผู้จัดการ',
          body: 'งาน: ' + ((t && t.title) || '-') + '\nเปิดหน้า "งานรับส่งผลัด" เพื่อทำและส่งรูปหลักฐาน',
          ref: 'mgr_task', created_by: 'ผจก.',
        });
      } catch (e) { console.warn('mtask emp_notify', e); }
    }
    return { ok: true };
  }

  // แก้ไขรายละเอียดสินค้า QA (ชื่อ/บาร์โค้ด/ขนาด/จำนวน/หมดอายุ/โซน/สถานะ)
  async function hrQaItemUpdate(id, d) {
    if (!id) return { ok: false, error: 'ไม่ระบุรายการ' };
    d = d || {};
    if (!d.name || !String(d.name).trim()) return { ok: false, error: 'กรอกชื่อสินค้า' };
    if (!d.expiry_date) return { ok: false, error: 'เลือกวันหมดอายุ' };
    const bc = String(d.barcode || '').trim() || null;
    const upd = {
      name: String(d.name).trim(),
      barcode: bc,
      size: String(d.size || '').trim() || null,
      qty: parseInt(d.qty) > 0 ? parseInt(d.qty) : 1,
      expiry_date: d.expiry_date,
      zone: String(d.zone || '').trim() || null,
      updated_at: new Date().toISOString(),
    };
    if (d.status && ['on_shelf', 'sold', 'removed'].includes(d.status)) upd.status = d.status;
    const { error } = await sb().from('qa_items').update(upd).eq('id', id);
    if (error) throw error;
    if (bc) { try { await sb().from('qa_products').upsert({ barcode: bc, name: upd.name, size: upd.size, updated_at: new Date().toISOString() }, { onConflict: 'barcode' }); } catch (e) {} }
    await logAct('แก้ไขสินค้า QA', null, '#' + id + ' · ' + upd.name);
    return { ok: true };
  }

  // ---------- งานพิเศษ: ดูแลเชลฟ์ประจำเดือน (Shelf Care) ----------
  function curMonth() { return bkkToday().slice(0, 7); }
  function monthBounds(m) { const [y, mo] = m.split('-').map(Number); const s = m + '-01'; const nx = new Date(y, mo, 1); const e = nx.getFullYear() + '-' + String(nx.getMonth() + 1).padStart(2, '0') + '-01'; return { s, e }; }

  // ============================================================
  // ★ 2 ธ.ค. 69 — ผังเชลฟ์รับผิดชอบ (Shelf Map)
  // ------------------------------------------------------------
  // เจตนา: มอบหมายเชลฟ์โดยแตะบนผังร้านจริง แทนที่จะเลือกจากรายการตัวหนังสือ
  //   เห็นได้ทันทีว่าใครคุมโซนไหน · โซนไหนยังไม่มีคนดูแล · วันนี้ตรวจไปแล้วกี่เชลฟ์
  // กติกาที่ตกลงไว้ (2 ธ.ค. 69):
  //   · ผังเป็นตารางช่อง แตะวาง (ไม่ลากนิ้ว — บน iPad แม่นกว่ามาก)
  //   · ใส่จุดอ้างอิงที่ไม่ใช่เชลฟ์ได้ (เคาน์เตอร์/ประตู/ตู้แช่/All Cafe/ห้องน้ำ)
  //   · สำนักงานแก้ได้ทุกสาขา · ผจก. แก้ได้เฉพาะสาขาตัวเอง
  //   · มอบหมายทีละหลายเชลฟ์พร้อมกันได้
  // ออกแบบให้ไม่กระทบของเดิม:
  //   · ตำแหน่งเก็บเป็นคอลัมน์เพิ่มใน shelves → ประวัติการตรวจ/มอบหมายย้อนหลังยังผูกอยู่ที่เดิม
  //   · 5 แผงเดิมในหน้าเชลฟ์ไม่ถูกแตะเลย ผังเป็นทางเข้าเพิ่ม ไม่ใช่ทางแทน
  //   · ถ้ายังไม่ได้รัน supabase/shelf_map.sql จะคืน need_sql ให้หน้าเว็บบอกผู้ใช้ตรง ๆ
  // ============================================================
  const MAP_MIN_C = 8, MAP_MAX_C = 40, MAP_MIN_R = 6, MAP_MAX_R = 30;
  const MAP_MAX_FIX = 40;          // จุดอ้างอิงต่อสาขา
  const _mapNoCol = m => /column .*(map_x|map_y|map_w|map_h|grid_cols|grid_rows|fixtures).* does not exist|relation .*branch_maps.* does not exist/i.test(String(m || ''));
  const _mapInt = (v, lo, hi, dflt) => { const n = parseInt(v, 10); return isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt; };

  // ผจก. ทำได้เฉพาะสาขาตัวเอง · สำนักงานระบุสาขาเอง
  async function _mapGate(p, auth) {
    const g = await _apGate(auth); if (g.err) return { err: g.err };
    const isHq = g.actor.role !== 'mgr';
    const branch = isHq ? String(p.branch_id || '') : String(g.actor.branch_id || '');
    if (!branch) return { err: 'ไม่ระบุสาขา' };
    if (!isHq && p.branch_id && String(p.branch_id) !== branch)
      return { err: 'แก้ผังได้เฉพาะสาขาของคุณ' };
    return { actor: g.actor, isHq, branch };
  }

  // จุดอ้างอิง — ล้างให้เหลือเฉพาะรูปแบบที่ใช้ได้จริง (ข้อมูลมาจากหน้าเว็บ อย่าเชื่อทื่อ ๆ)
  function _mapCleanFix(list, cols, rows) {
    const out = [];
    (Array.isArray(list) ? list : []).slice(0, MAP_MAX_FIX).forEach((f, i) => {
      const label = String((f && f.label) || '').trim().slice(0, 40);
      if (!label) return;
      const w = _mapInt(f.w, 1, cols, 1), h = _mapInt(f.h, 1, rows, 1);
      const x = _mapInt(f.x, 0, cols - w, -1), y = _mapInt(f.y, 0, rows - h, -1);
      // พิกัดที่เลยขอบถูกดึงกลับเข้าผัง (ไม่ลบงานที่ผู้ใช้วาดทิ้งเงียบ ๆ) — ถ้าชนของอื่นหลังดึงกลับ
      // ตัวตรวจ _mapOverlap ข้างล่างจะปฏิเสธการบันทึกเอง · ทิ้งเฉพาะอันที่ใหญ่เกินผังจนวางไม่ได้จริง
      if (x < 0 || y < 0) return;
      out.push({ id: _mapInt(f.id, 1, 1e9, i + 1), label, x, y, w, h });
    });
    return out;
  }

  // ตรวจว่ามีบล็อกไหนวางทับกันไหม — ทำซ้ำฝั่งเซิร์ฟเวอร์ ไม่พึ่งหน้าเว็บอย่างเดียว
  function _mapOverlap(items, cols, rows) {
    for (let i = 0; i < items.length; i++) {
      const a = items[i];
      if (a.x < 0 || a.y < 0 || a.x + a.w > cols || a.y + a.h > rows) return a.label + ' เลยขอบผัง';
      for (let j = i + 1; j < items.length; j++) {
        const b = items[j];
        if (!(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y))
          return a.label + ' ทับกับ ' + b.label;
      }
    }
    return null;
  }

  // ---------- อ่านผัง + ใครรับผิดชอบเดือนนี้ + สถานะตรวจวันนี้ ----------
  async function hrShelfMapGet(p, auth) {
    p = p || {};
    const g = await _mapGate(p, auth); if (g.err) return { ok: false, error: g.err };
    const month = /^\d{4}-\d{2}$/.test(String(p.month || '')) ? String(p.month) : bkkToday().slice(0, 7);
    const today = bkkToday();
    let mapR, shR;
    try {
      [mapR, shR] = await Promise.all([
        sb().from('branch_maps').select('*').eq('branch_id', g.branch).maybeSingle(),
        sb().from('shelves').select('id,shelf_code,name,branch_id,active,map_x,map_y,map_w,map_h')
          .eq('branch_id', g.branch).order('shelf_code'),
      ]);
    } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
    if (shR.error) return _mapNoCol(shR.error.message)
      ? { ok: false, need_sql: true, error: 'ยังไม่ได้รัน supabase/shelf_map.sql' }
      : { ok: false, error: shR.error.message };
    if (mapR.error && !_mapNoCol(mapR.error.message)) return { ok: false, error: mapR.error.message };
    if (mapR.error) return { ok: false, need_sql: true, error: 'ยังไม่ได้รัน supabase/shelf_map.sql' };

    const m = mapR.data || null;
    const cols = _mapInt(m && m.grid_cols, MAP_MIN_C, MAP_MAX_C, 24);
    const rows = _mapInt(m && m.grid_rows, MAP_MIN_R, MAP_MAX_R, 16);
    const shelves = (shR.data || []).filter(s => s.active !== false);
    const ids = shelves.map(s => s.id);

    // การมอบหมายเดือนนี้ + การตรวจของวันนี้ (เชลฟ์ที่ยังไม่มีเลย = ยังไม่ตรวจ)
    let asg = [], chk = [];
    if (ids.length) {
      const [aR, cR] = await Promise.all([
        sb().from('shelf_assignments').select('shelf_id,emp_id').in('shelf_id', ids).eq('month', month),
        sb().from('shelf_checks').select('shelf_id,status').in('shelf_id', ids).eq('check_date', today),
      ]);
      asg = aR.data || []; chk = cR.data || [];
    }
    const whoBy = {}; asg.forEach(a => { (whoBy[a.shelf_id] = whoBy[a.shelf_id] || []).push(String(a.emp_id)); });
    // สถานะตรวจวันนี้: back ชนะทุกอย่าง (ต้องรีบแก้) → done → wait → none
    const RANK = { back: 3, approved: 2, submitted: 1 };
    const chkBy = {};
    chk.forEach(c => {
      const st = c.status === 'sent_back' ? 'back' : (c.status || 'submitted');
      const cur = chkBy[c.shelf_id];
      if (!cur || (RANK[st] || 0) > (RANK[cur] || 0)) chkBy[c.shelf_id] = st;
    });
    const CHK = { back: 'back', approved: 'done', submitted: 'wait' };

    return {
      ok: true, branch_id: g.branch, month, today,
      cols, rows, fixtures: _mapCleanFix(m && m.fixtures, cols, rows),
      updated_at: (m && m.updated_at) || null, updated_by: (m && m.updated_by) || '',
      can_edit: true,
      shelves: shelves.map(s => ({
        id: s.id, code: s.shelf_code, name: s.name,
        x: s.map_x == null ? null : Number(s.map_x), y: s.map_y == null ? null : Number(s.map_y),
        w: _mapInt(s.map_w, 1, cols, 4), h: _mapInt(s.map_h, 1, rows, 1),
        who: whoBy[s.id] || [], chk: CHK[chkBy[s.id]] || 'none',
      })),
    };
  }

  // ---------- บันทึกผัง (ตำแหน่งเชลฟ์ + จุดอ้างอิง + ขนาดผัง) ----------
  async function hrShelfMapSave(p, auth) {
    p = p || {};
    const g = await _mapGate(p, auth); if (g.err) return { ok: false, error: g.err };
    const cols = _mapInt(p.cols, MAP_MIN_C, MAP_MAX_C, 24);
    const rows = _mapInt(p.rows, MAP_MIN_R, MAP_MAX_R, 16);

    // เชลฟ์ของสาขานี้เท่านั้น — กันส่ง id ของสาขาอื่นมาแก้ตำแหน่ง
    const { data: mine, error: e0 } = await sb().from('shelves').select('id,shelf_code,name').eq('branch_id', g.branch);
    if (e0) return { ok: false, error: e0.message };
    const okId = {}; (mine || []).forEach(s => { okId[s.id] = s; });

    const place = [];
    (Array.isArray(p.placements) ? p.placements : []).forEach(q => {
      const s = okId[Number(q.id)]; if (!s) return;
      if (q.x == null || q.y == null) { place.push({ id: s.id, x: null, y: null, w: _mapInt(q.w, 1, cols, 4), h: _mapInt(q.h, 1, rows, 1), label: s.shelf_code }); return; }
      const w = _mapInt(q.w, 1, cols, 4), h = _mapInt(q.h, 1, rows, 1);
      place.push({ id: s.id, x: _mapInt(q.x, 0, cols - w, 0), y: _mapInt(q.y, 0, rows - h, 0), w, h, label: s.shelf_code });
    });
    const fixtures = _mapCleanFix(p.fixtures, cols, rows);

    const bad = _mapOverlap(place.filter(x => x.x != null).concat(fixtures.map(f => ({ x:f.x, y:f.y, w:f.w, h:f.h, label:f.label }))), cols, rows);
    if (bad) return { ok: false, error: 'ผังมีของวางทับกัน — ' + bad };

    // เขียนตำแหน่งทีละเชลฟ์ (จำนวนน้อย ไม่คุ้มทำ bulk) · แถวที่ไม่ได้ส่งมา ไม่แตะ
    let saved = 0, err = null;
    for (const q of place) {
      const { error } = await sb().from('shelves')
        .update({ map_x: q.x, map_y: q.y, map_w: q.w, map_h: q.h }).eq('id', q.id).eq('branch_id', g.branch);
      if (error) { err = error.message; break; }
      saved++;
    }
    if (err) return _mapNoCol(err)
      ? { ok: false, need_sql: true, error: 'ยังไม่ได้รัน supabase/shelf_map.sql' }
      : { ok: false, error: err };

    const who = String(g.actor.name || 'สำนักงาน (HR)').slice(0, 120);
    const { error: e2 } = await sb().from('branch_maps').upsert({
      branch_id: g.branch, grid_cols: cols, grid_rows: rows, fixtures,
      updated_at: new Date().toISOString(), updated_by: who,
    }, { onConflict: 'branch_id' });
    if (e2) return _mapNoCol(e2.message)
      ? { ok: false, need_sql: true, error: 'ยังไม่ได้รัน supabase/shelf_map.sql' }
      : { ok: false, error: e2.message };

    const onPlan = place.filter(x => x.x != null).length;
    await logAct('บันทึกผังเชลฟ์', null,
      'สาขา ' + g.branch + ' · ผัง ' + cols + '×' + rows + ' ช่อง · เชลฟ์บนผัง ' + onPlan + ' · จุดอ้างอิง ' + fixtures.length, who);
    return { ok: true, saved, on_plan: onPlan, fixtures: fixtures.length, cols, rows };
  }

  // ---------- มอบหมายหลายเชลฟ์พร้อมกัน (จากการแตะบนผัง) ----------
  //   ส่ง emp_ids ว่าง = ล้างผู้รับผิดชอบของเดือนนั้น (ใช้ตอนมอบผิดคน)
  async function hrShelfAssignBulk(p, auth) {
    p = p || {};
    const g = await _mapGate(p, auth); if (g.err) return { ok: false, error: g.err };
    const month = /^\d{4}-\d{2}$/.test(String(p.month || '')) ? String(p.month) : bkkToday().slice(0, 7);
    const ids = [...new Set((Array.isArray(p.shelf_ids) ? p.shelf_ids : []).map(Number).filter(Boolean))];
    if (!ids.length) return { ok: false, error: 'ยังไม่ได้เลือกเชลฟ์' };
    if (ids.length > 100) return { ok: false, error: 'เลือกเชลฟ์ได้ครั้งละไม่เกิน 100 ตัว' };
    const emps = [...new Set((Array.isArray(p.emp_ids) ? p.emp_ids : []).map(v => String(v).trim()).filter(Boolean))];
    const detail = String(p.detail || '').slice(0, 500);

    // เชลฟ์ต้องเป็นของสาขานี้
    const { data: mine, error: e0 } = await sb().from('shelves').select('id,shelf_code,name').eq('branch_id', g.branch).in('id', ids);
    if (e0) return { ok: false, error: e0.message };
    const okIds = (mine || []).map(s => s.id);
    if (!okIds.length) return { ok: false, error: 'ไม่พบเชลฟ์ของสาขานี้' };
    if (okIds.length !== ids.length) return { ok: false, error: 'มีเชลฟ์บางตัวไม่ได้อยู่ในสาขานี้' };

    // พนักงานต้องอยู่สาขานี้ — กันมอบข้ามสาขาโดยไม่ตั้งใจ
    if (emps.length) {
      const { data: es } = await sb().from('employees').select('emp_id,branch_id,nickname,name').in('emp_id', emps);
      const outside = (es || []).filter(e => String(e.branch_id || '') !== g.branch);
      if (outside.length) return { ok: false, error: 'พนักงาน ' + outside.map(e => e.nickname || e.name || e.emp_id).join(', ') + ' ไม่ได้อยู่สาขานี้' };
      if ((es || []).length !== emps.length) return { ok: false, error: 'ไม่พบพนักงานบางคน' };
    }

    // ล้างของเดือนนั้นก่อน แล้วใส่ชุดใหม่ — ผลลัพธ์ตรงกับที่เห็นบนหน้าจอเสมอ
    const { error: eDel } = await sb().from('shelf_assignments').delete().in('shelf_id', okIds).eq('month', month);
    if (eDel) return { ok: false, error: eDel.message };
    let saved = 0;
    if (emps.length) {
      const rows = [];
      okIds.forEach(sid => emps.forEach(eid => rows.push({
        shelf_id: sid, emp_id: eid, branch_id: g.branch, month, detail: detail || null,
        created_by: String(g.actor.name || 'HR').slice(0, 120),
      })));
      for (let i = 0; i < rows.length; i += 200) {
        const chunk = rows.slice(i, i + 200);
        const { error } = await sb().from('shelf_assignments').upsert(chunk, { onConflict: 'shelf_id,emp_id,month' });
        if (error) return { ok: false, error: error.message };
        saved += chunk.length;
      }
    }
    const codes = (mine || []).map(s => s.shelf_code).join(', ');
    await logAct(emps.length ? 'มอบหมายเชลฟ์จากผัง' : 'ล้างผู้รับผิดชอบเชลฟ์', null,
      'สาขา ' + g.branch + ' · เดือน ' + month + ' · ' + okIds.length + ' เชลฟ์ (' + codes + ')'
      + (emps.length ? (' · ' + emps.length + ' คน') : ' · ไม่มีผู้รับผิดชอบ')
      + (detail ? (' · ' + detail) : ''),
      String(g.actor.name || 'HR').slice(0, 120));
    // ★ 2 ธ.ค. 69 — ของเดิม (hr_shelf_assign) แจ้งพนักงานทางไลน์ตอนถูกมอบหมาย
    //   พอยุบแผงเดิมมารวมที่ผัง ต้องแจ้งเหมือนกัน ไม่งั้นพนักงานไม่รู้ตัวว่าได้เชลฟ์ใหม่
    let notify = null;
    if (emps.length) {
      try {
        const { data: es } = await sb().from('employees').select('emp_id,name,nickname').in('emp_id', emps);
        const nm = {}; (es || []).forEach(e => { nm[e.emp_id] = e.nickname || e.name || e.emp_id; });
        const list = (mine || []).map(s => (s.shelf_code ? s.shelf_code + ' ' : '') + s.name);
        const shelfTxt = list.slice(0, 5).join(' · ') + (list.length > 5 ? (' · และอีก ' + (list.length - 5) + ' เชลฟ์') : '');
        notify = { branch_id: g.branch, shelf: shelfTxt.slice(0, 400),
                   assignees: emps.map(id => nm[id] || id), month };
      } catch (e) { /* แจ้งไม่ได้ก็ไม่ควรทำให้การมอบหมายล้ม */ }
    }
    return { ok: true, shelves: okIds.length, people: emps.length, rows: saved, month, notify };
  }
  async function hrShelfList(branch) {
    const [shR, brR] = await Promise.all([
      sb().from('shelves').select('*').order('branch_id', { ascending: true }).order('shelf_code', { ascending: true }),
      sb().from('branches').select('branch_id,name'),
    ]);
    if (shR.error) throw shR.error;
    const brName = {}; (brR.data || []).forEach(b => { brName[b.branch_id] = b.name; });
    let rows = (shR.data || []).map(s => ({ ...s, branch_name: brName[s.branch_id] || s.branch_id || '—' }));
    if (branch) rows = rows.filter(s => s.branch_id === branch);
    return { ok: true, rows };
  }

  async function hrShelfSave(d) {
    d = d || {};
    if (!d.shelf_code || !String(d.shelf_code).trim()) return { ok: false, error: 'ระบุรหัสเชลฟ์' };
    if (!d.name || !String(d.name).trim()) return { ok: false, error: 'ระบุชื่อเชลฟ์' };
    if (!d.branch_id) return { ok: false, error: 'เลือกสาขา' };
    const row = { shelf_code: String(d.shelf_code).trim(), name: String(d.name).trim(), branch_id: d.branch_id, active: d.active !== false };
    if (Array.isArray(d.checklist)) {
      const cl = d.checklist.map(x => String(x || '').trim()).filter(Boolean).slice(0, 20);
      row.checklist = cl.length ? cl : ['ทำความสะอาดเชลฟ์เรียบร้อย', 'จัดเรียงสินค้าหน้าตรง เต็มชั้น', 'FIFO — สินค้าตรงป้ายราคา', 'ตรวจวันหมดอายุครบทุกแถว'];
    }
    let error;
    if (d.id) { ({ error } = await sb().from('shelves').update(row).eq('id', d.id)); }
    else { ({ error } = await sb().from('shelves').insert(row)); }
    if (error) { if (String(error.message || '').includes('duplicate')) return { ok: false, error: 'รหัสเชลฟ์นี้มีอยู่แล้วในสาขานี้' }; throw error; }
    await logAct(d.id ? 'แก้ไขเชลฟ์' : 'เพิ่มเชลฟ์', null, row.shelf_code + ' · ' + row.name);
    return { ok: true };
  }

  async function hrShelfDelete(id) {
    if (!id) return { ok: false, error: 'ไม่ระบุเชลฟ์' };
    const { data: s } = await sb().from('shelves').select('name,shelf_code').eq('id', id).maybeSingle();
    const { error } = await sb().from('shelves').delete().eq('id', id);  // cascade มอบหมาย/เช็ก
    if (error) throw error;
    await logAct('ลบเชลฟ์', null, s ? (s.shelf_code + ' · ' + s.name) : ('#' + id));
    return { ok: true };
  }

  async function hrShelfAssign(d) {
    d = d || {};
    if (!d.shelf_id) return { ok: false, error: 'เลือกเชลฟ์' };
    if (!Array.isArray(d.emp_ids) || !d.emp_ids.length) return { ok: false, error: 'เลือกผู้รับผิดชอบอย่างน้อย 1 คน' };
    const month = (d.month || curMonth());
    const { data: sh } = await sb().from('shelves').select('branch_id,name,shelf_code').eq('id', d.shelf_id).maybeSingle();
    if (!sh) return { ok: false, error: 'ไม่พบเชลฟ์' };
    const detail = (d.detail || '').trim() || null;
    const rows = d.emp_ids.map(id => ({ shelf_id: d.shelf_id, emp_id: id, branch_id: sh.branch_id || null, month, detail, created_by: d.created_by || 'HR' }));
    const { error } = await sb().from('shelf_assignments').upsert(rows, { onConflict: 'shelf_id,emp_id,month' });
    if (error) throw error;
    await logAct('มอบหมายเชลฟ์', null, sh.shelf_code + ' · ' + sh.name + ' · เดือน ' + month + ' · ' + rows.length + ' คน');
    const { data: emps } = await sb().from('employees').select('emp_id,name,nickname').in('emp_id', d.emp_ids);
    const nm = {}; (emps || []).forEach(e => { nm[e.emp_id] = e.nickname || e.name; });
    return { ok: true, assigned: rows.length, notify: { branch_id: sh.branch_id, shelf: ((sh.shelf_code ? sh.shelf_code + ' · ' : '') + sh.name), assignees: d.emp_ids.map(id => nm[id] || id), month } };
  }

  async function hrShelfAssignments(month, branch) {
    month = month || curMonth();
    const { data: asg, error } = await sb().from('shelf_assignments').select('*').eq('month', month);
    if (error) throw error;
    const rowsA = asg || [];
    if (!rowsA.length) return { ok: true, month, rows: [] };
    const shIds = [...new Set(rowsA.map(a => a.shelf_id))];
    const { s, e } = monthBounds(month);
    const [shR, empR, brR, ckR] = await Promise.all([
      sb().from('shelves').select('*').in('id', shIds),
      sb().from('employees').select('emp_id,name,nickname'),
      sb().from('branches').select('branch_id,name'),
      sb().from('shelf_checks').select('shelf_id,emp_id,check_date').in('shelf_id', shIds).gte('check_date', s).lt('check_date', e),
    ]);
    const shBy = {}; (shR.data || []).forEach(x => { shBy[x.id] = x; });
    const empName = {}; (empR.data || []).forEach(x => { empName[x.emp_id] = x.nickname || x.name; });
    const brName = {}; (brR.data || []).forEach(x => { brName[x.branch_id] = x.name; });
    const ckCnt = {}; (ckR.data || []).forEach(c => { const k = c.shelf_id + '|' + c.emp_id; (ckCnt[k] = ckCnt[k] || new Set()).add(c.check_date); });
    let rows = rowsA.map(a => {
      const sh = shBy[a.shelf_id] || {};
      const days = (ckCnt[a.shelf_id + '|' + a.emp_id] || new Set()).size;
      return { ...a, shelf_code: sh.shelf_code || '', shelf_name: sh.name || ('#' + a.shelf_id), branch_id: a.branch_id || sh.branch_id || null, branch_name: brName[a.branch_id || sh.branch_id] || '—', emp_name: empName[a.emp_id] || a.emp_id, checked_days: days };
    }).sort((x, y) => (x.shelf_name + x.emp_name > y.shelf_name + y.emp_name ? 1 : -1));
    if (branch) rows = rows.filter(r => r.branch_id === branch);
    return { ok: true, month, rows };
  }

  async function hrShelfAssignDelete(id) {
    if (!id) return { ok: false, error: 'ไม่ระบุรายการ' };
    const { error } = await sb().from('shelf_assignments').delete().eq('id', id);
    if (error) throw error;
    await logAct('ยกเลิกมอบหมายเชลฟ์', null, '#' + id);
    return { ok: true };
  }

  async function hrShelfChecks(shelfId, month) {
    if (!shelfId) return { ok: false, error: 'ไม่ระบุเชลฟ์' };
    month = month || curMonth();
    const { s, e } = monthBounds(month);
    const [ckR, empR] = await Promise.all([
      sb().from('shelf_checks').select('*').eq('shelf_id', shelfId).gte('check_date', s).lt('check_date', e).order('check_date', { ascending: false }),
      sb().from('employees').select('emp_id,name,nickname'),
    ]);
    if (ckR.error) throw ckR.error;
    const empName = {}; (empR.data || []).forEach(x => { empName[x.emp_id] = x.nickname || x.name; });
    const rows = (ckR.data || []).map(c => ({ ...c, emp_name: empName[c.emp_id] || c.emp_id }));
    return { ok: true, month, rows };
  }

  // ★ กล่อง "รอตรวจ" — รวมการตรวจเชลฟ์ที่พนักงานส่งมาแต่ยังไม่ตรวจ (ทุกเชลฟ์/ทุกสาขา)
  //   เดิมต้องเปิดทีละเชลฟ์แล้วเลื่อนหา → ตรวจยากมากบนมือถือ
  async function hrShelfPending(p) {
    p = p || {};
    const me = await _termActor(p);
    if (me.role === 'invalid') return { ok: false, error: 'สิทธิ์ไม่ถูกต้อง' };
    // ★ 24 ก.ย. 69 — days = 0 แปลว่า "ค้างทั้งหมด ไม่จำกัดวัน" (ให้ตามเก็บงานค้างเก่าได้)
    const days = (p.days === 0 || p.days === '0') ? 0 : (Number(p.days) || 30);
    const today = bkkToday();
    const since = days > 0
      ? new Date(new Date(today + 'T00:00:00').getTime() - days * 86400000).toISOString().slice(0, 10)
      : null;

    // ★ ดึงทุกสถานะในช่วงนี้ (รอตรวจ / ผ่านแล้ว / ตีกลับ) เพื่อให้เห็นงานที่ตรวจไปแล้วด้วย
    // ★ 25 ก.ย. 69 — "รอตรวจ" ไม่จำกัดช่วงวันเด็ดขาด
    //   เดิมกรองวันกับทุกสถานะ → งานค้างเก่า (ก.ค.) หลุดจากหน้าจอ แต่ป้ายแดงยังนับอยู่
    //   ผจก. เห็น "ตรวจครบแล้ว" ทั้งที่ป้ายขึ้น 6 → ตามเก็บไม่ได้เลย
    //   ช่วงวันใช้กับประวัติ (ผ่านแล้ว/ตีกลับ) เท่านั้น
    let q = sb().from('shelf_checks').select('*')
      .order('check_date', { ascending: false }).order('reviewed_at', { ascending: false });
    if (since) q = q.or('status.eq.submitted,status.is.null,check_date.gte.' + since);
    const branch = me.role === 'mgr' ? me.branch_id : (p.branch || '');
    if (branch) q = q.eq('branch_id', branch);

    const [{ data: cks }, { data: emps }, { data: shs }, { data: brs }] = await Promise.all([
      q,
      sb().from('employees').select('emp_id,name,nickname,photo_url'),
      sb().from('shelves').select('id,shelf_code,name,branch_id'),
      sb().from('branches').select('branch_id,name'),
    ]);
    const em = {}; (emps || []).forEach(e => { em[e.emp_id] = e; });
    const sh = {}; (shs || []).forEach(s => { sh[s.id] = s; });
    const bn = {}; (brs || []).forEach(b => { bn[b.branch_id] = b.name; });

    const all = (cks || []).map(c => {
      const s = sh[c.shelf_id] || {};
      const e = em[c.emp_id] || {};
      const items = Array.isArray(c.items) ? c.items : [];
      return {
        id: c.id, check_date: c.check_date, shelf_id: c.shelf_id, status: c.status || 'submitted',
        shelf_name: s.name || ('เชลฟ์ #' + c.shelf_id), shelf_code: s.shelf_code || '',
        branch_id: c.branch_id, branch_name: bn[c.branch_id] || c.branch_id || '',
        emp_id: c.emp_id, emp_name: e.nickname || e.name || c.emp_id, photo_url: e.photo_url || '',
        items, done: items.filter(i => i.done).length, total: items.length,
        note: c.note || '', photos: Array.isArray(c.photos) ? c.photos : [],
        sent_back_count: c.sent_back_count || 0,
        reviewer: c.reviewer || '', reviewed_at: c.reviewed_at || null, review_note: c.review_note || '',
        late: c.status === 'submitted' && c.check_date < today,          // ค้างข้ามวัน
      };
    });
    const rows = all.filter(c => c.status === 'submitted');              // รอตรวจ
    const approved = all.filter(c => c.status === 'approved');           // ★ ตรวจผ่านแล้ว
    const sent_back = all.filter(c => c.status === 'sent_back');         // ตีกลับ รอพนักงานแก้
    return {
      ok: true, role: me.role, today, days,
      count: rows.length, rows, approved, sent_back,
      approved_today: approved.filter(c => c.check_date === today).length,
    };
  }

  // ตรวจการดูแลเชลฟ์รายวัน: ผ่าน / ตีกลับ (แบบเดียวกับงานในกะ)
  //   status='approved' → ผ่าน · อื่น ๆ → sent_back + เก็บ review_note/review_markup + นับ sent_back_count
  async function hrShelfCheckReview(id, status, note, markup) {
    if (!id) return { ok: false, error: 'ไม่ระบุรายการตรวจ' };
    const { data: c } = await sb().from('shelf_checks').select('emp_id,shelf_id,check_date,sent_back_count').eq('id', id).maybeSingle();
    const upd = { status: status === 'approved' ? 'approved' : 'sent_back', reviewer: 'ผู้จัดการ', review_note: note || null, reviewed_at: new Date().toISOString() };
    if (status !== 'approved') upd.sent_back_count = ((c && c.sent_back_count) || 0) + 1;
    // รูปที่ผู้ตรวจวาดชี้จุด (data URL) → อัปโหลดเก็บเป็น review_markup
    // ★ 4 ธ.ค. 69 — เดิมเก็บเฉพาะตอนตีกลับ · ตอนนี้ "ผ่านแล้วแต่ฝากจุดที่ต้องปรับ" ก็เก็บด้วย
    if (Array.isArray(markup) && markup.length) {
      const urls = [];
      for (const m of markup) {
        if (typeof m === 'string' && m.startsWith('data:')) {
          try { urls.push(await window.HR.uploadPhoto('employee-docs', 'shelfmarkup/' + id + '_' + Date.now() + '_' + urls.length + '.jpg', m)); } catch (e) { console.warn('shelf markup upload', e); }
        } else if (typeof m === 'string' && m) { urls.push(m); }
      }
      upd.review_markup = urls.length ? urls : null;
    }
    const { error } = await sb().from('shelf_checks').update(upd).eq('id', id);
    if (error) throw error;
    await logAct(status === 'approved' ? (note ? 'อนุมัติการตรวจเชลฟ์ (มีคอมเมนต์)' : 'อนุมัติการตรวจเชลฟ์') : 'ตีกลับการตรวจเชลฟ์',
      c ? c.emp_id : null, 'เชลฟ์#' + (c ? c.shelf_id : '') + ' · ' + (c ? c.check_date : '') + (note ? (' · ' + note) : ''));
    return { ok: true };
  }

  // ---------- คำขอแก้ไขเวลาออก (ลืมกดออก/ระบบปิดให้) ----------
  function _otHours(actualIso, endTime, freeHours) {
    if (!endTime || !actualIso) return 0;
    const outMs = new Date(actualIso).getTime();
    const [h, m] = String(endTime).split(':').map(Number);
    // อ้างอิงเวลาไทย (+07:00) เสมอ — ไม่ขึ้นกับเขตเวลาของเครื่อง HR
    const bkk = new Date(outMs + 7 * 3600 * 1000);
    const day = bkk.getUTCFullYear() + '-' + String(bkk.getUTCMonth() + 1).padStart(2, '0') + '-' + String(bkk.getUTCDate()).padStart(2, '0');
    let endMs = new Date(day + 'T' + String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0') + ':00+07:00').getTime();
    if ((outMs - endMs) / 3600000 < -12) endMs -= 86400000;   // กะข้ามคืน: เลิกกะตกวันก่อนหน้า
    const diff = (outMs - endMs) / 3600000 - (freeHours || 0); // เริ่มคิด OT ที่ชั่วโมงที่ (freeHours+1)
    return diff > 0 ? Math.round(diff * 100) / 100 : 0;
  }
  async function _otFree() { const n = await getSettingNum('ot_start_hour', 2); return Math.max(0, n - 1); }
  async function hrCheckoutCorrList() {
    const [cR, brR] = await Promise.all([
      sb().from('checkout_corrections').select('*').order('created_at', { ascending: false }).limit(200),
      sb().from('branches').select('branch_id,name'),
    ]);
    if (cR.error) throw cR.error;
    const brName = {}; (brR.data || []).forEach(b => { brName[b.branch_id] = b.name; });
    // คำนวณ OT ที่จะได้ ถ้าอนุมัติ (โชว์เฉพาะ HR)
    const shifts = {};
    const shR = await sb().from('shifts').select('shift_id,end_time,no_ot');
    (shR.data || []).forEach(s => { shifts[s.shift_id] = s; });
    const free = await _otFree();
    const rows = (cR.data || []).map(c => {
      const sh = shifts[c.shift_id];
      return { ...c, branch_name: brName[c.branch_id] || c.branch_id || '—',
        ot_if_approved: (sh && sh.no_ot) ? 0 : _otHours(c.actual_checkout, sh ? sh.end_time : null, free) };
    });
    return { ok: true, rows, pending: rows.filter(r => r.status === 'pending').length };
  }
  async function hrCheckoutCorrReview(id, status, note, auth) {
    if (!id) return { ok: false, error: 'ไม่ระบุคำขอ' };
    const { data: c } = await sb().from('checkout_corrections').select('*').eq('id', id).maybeSingle();
    if (!c) return { ok: false, error: 'ไม่พบคำขอ' };
    // ★ แก้ 15 ก.ย. 69 — เดิมไม่ตรวจอะไรเลย: ผจก.สาขาอื่นอนุมัติข้ามสาขาได้
    //   และคำขอที่ปฏิเสธไปแล้วถูกกดอนุมัติใหม่ได้ (ซึ่งไปเขียนทับ ot_hours ที่ HR แก้มือไว้)
    const _me = await _termActor(auth);
    if (_me.role === 'invalid') return { ok: false, error: 'สิทธิ์ไม่ถูกต้อง' };
    if (_me.role === 'mgr' && String(c.branch_id || '') !== String(_me.branch_id || '')) return { ok: false, error: 'ดูได้เฉพาะคำขอของสาขาตัวเอง' };
    if (String(c.status || 'pending') !== 'pending') return { ok: false, error: 'คำขอนี้ถูกตรวจไปแล้ว (' + c.status + ')' };
    const upd = { status: status === 'approved' ? 'approved' : 'rejected', reviewer: _me.name || 'ผู้จัดการ', review_note: note || null, reviewed_at: new Date().toISOString() };
    const { error } = await sb().from('checkout_corrections').update(upd).eq('id', id);
    if (error) throw error;
    if (upd.status === 'approved') {
      const { data: sh } = await sb().from('shifts').select('end_time,no_ot').eq('shift_id', c.shift_id).maybeSingle();
      const ot = (sh && sh.no_ot) ? 0 : _otHours(c.actual_checkout, sh ? sh.end_time : null, await _otFree());
      await sb().from('attendance').update({ check_out: c.actual_checkout, ot_hours: ot, status: 'CLOSED', auto_closed: false })
        .eq('emp_id', c.emp_id).eq('work_date', c.work_date);
      await logAct('อนุมัติแก้ไขเวลาออก', c.emp_id, (c.emp_name || c.emp_id) + ' · ' + c.work_date + ' · OT ' + ot + ' ชม.');
    } else {
      await logAct('ปฏิเสธแก้ไขเวลาออก', c.emp_id, (c.emp_name || c.emp_id) + ' · ' + c.work_date + (note ? (' · ' + note) : ''));
    }
    return { ok: true };
  }

  // ============================================================
  // ★ 21 ก.ย. 69 — คำขอ "ควบกะ" ที่พนักงานกดเอง → HR อนุมัติ
  // ------------------------------------------------------------
  // รอ HR = ยังไม่นับควบ (ไม่มีเวรกะที่สองในตาราง → workDaysFor นับ 1 วัน + OT)
  // อนุมัติ = เพิ่มเวรกะที่สองลง schedules → ทุกหน้านับควบเองตามกติกาเดิม (≥2 กะ + ชั่วโมงจริง ≥75%)
  //          + คิด OT ใหม่จากเวลาเลิก "กะที่สอง" (ไม่งั้นได้ทั้ง 2 วัน + OT ของกะที่สองซ้ำ)
  // ยกเลิกอนุมัติ = ลบเวรที่ระบบเพิ่มเอง + คืน OT เดิม
  // อนุมัติได้เฉพาะ HR (ผจก.สาขาดูได้ แต่กดไม่ได้)
  // ============================================================
  function _shiftEndMs(workDate, sh) {
    if (!sh || !sh.end_time) return null;
    const st = String(sh.start_time || '').slice(0, 5), en = String(sh.end_time).slice(0, 5);
    const d = (st && en <= st) ? addDays(workDate, 1) : workDate;
    return new Date(d + 'T' + en + ':00+07:00').getTime();
  }
  async function hrDualList(p) {
    p = p || {};
    let q = sb().from('dual_requests').select('*').order('requested_at', { ascending: false }).limit(200);
    if (p.status) q = q.eq('status', p.status);
    const [rR, brR, shR] = await Promise.all([q, sb().from('branches').select('branch_id,name'), sb().from('shifts').select('shift_id,name,start_time,end_time,day_value,no_ot')]);
    // ★ 7 พ.ย. 69 — ชื่อไฟล์เดิมชี้ไปยังไฟล์ที่ไม่เคยมีอยู่ใน repo (dual-requests-2569-09-21.sql)
    //   โค้ดฝั่งหน้าเว็บเขียนไว้ตั้งแต่ 21 ก.ย. แต่ไฟล์สร้างตารางไม่เคยถูกคอมมิต → รันตามไม่ได้
    if (rR.error) return { ok: false, error: 'ยังไม่ได้รัน supabase/dual_requests.sql' };
    const rows = rR.data || [];
    const brName = {}; (brR.data || []).forEach(b => { brName[b.branch_id] = b.name; });
    const shBy = {}; (shR.data || []).forEach(x => { shBy[x.shift_id] = x; });
    const hrMap = shiftHoursMap(shR.data);
    // แถวลงเวลาของวันที่ขอ (โชว์เวลาเข้า-ออกจริง ชั่วโมงจริง และผลลัพธ์ถ้าอนุมัติ)
    const keys = [...new Set(rows.map(r => r.emp_id))];
    const dates = [...new Set(rows.map(r => r.work_date))];
    let att = [];
    if (keys.length) { const { data } = await sb().from('attendance').select('emp_id,work_date,check_in,check_out,ot_hours,status,shift_id').in('emp_id', keys).in('work_date', dates); att = data || []; }
    const attBy = {}; att.forEach(a => { attBy[a.emp_id + '|' + a.work_date] = a; });
    const free = await _otFree();
    const out = rows.map(r => {
      const a = attBy[r.emp_id + '|' + r.work_date] || null;
      const actHr = (a && a.check_in && a.check_out) ? Math.round((new Date(a.check_out) - new Date(a.check_in)) / 360000) / 10 : null;
      const needHr = (hrMap[r.base_shift] || 0) + (hrMap[r.extra_shift] || 0);
      const ex = shBy[r.extra_shift] || {};
      const endMs = _shiftEndMs(r.work_date, ex);
      let ot_if = null;
      if (a && a.check_out && endMs) { const d = (new Date(a.check_out).getTime() - endMs) / 3600000 - free; ot_if = ex.no_ot ? 0 : Math.max(0, Math.round(d * 100) / 100); }
      return {
        ...r, branch_name: brName[r.branch_id] || r.branch_id || '—',
        base_name: (shBy[r.base_shift] || {}).name || r.base_shift || '—', extra_name: ex.name || r.extra_shift,
        base_time: shBy[r.base_shift] ? (String(shBy[r.base_shift].start_time).slice(0, 5) + '–' + String(shBy[r.base_shift].end_time).slice(0, 5)) : '',
        extra_time: ex.start_time ? (String(ex.start_time).slice(0, 5) + '–' + String(ex.end_time).slice(0, 5)) : '',
        check_in: a ? a.check_in : null, check_out: a ? a.check_out : null, ot_now: a ? Number(a.ot_hours || 0) : null,
        act_hr: actHr, need_hr: Math.round(needHr * 10) / 10,
        hours_ok: (actHr == null || needHr <= 0) ? null : (actHr >= needHr * DUAL_MIN_RATIO),
        ot_if_approved: ot_if,
      };
    });
    return { ok: true, rows: out, pending: out.filter(r => r.status === 'pending').length, min_ratio: DUAL_MIN_RATIO };
  }
  async function hrDualDecide(p) {
    const id = Number(p && p.id), decision = String((p && p.decision) || '');
    if (!id) return { ok: false, error: 'ไม่ระบุคำขอ' };
    const me = await _termActor(p);
    if (me.role !== 'hr') return { ok: false, error: 'อนุมัติควบกะได้เฉพาะ HR' };
    const { data: r } = await sb().from('dual_requests').select('*').eq('id', id).maybeSingle();
    if (!r) return { ok: false, error: 'ไม่พบคำขอ' };
    const now = new Date().toISOString();
    const note = (p.note || '').trim() || null;
    const { data: att } = await sb().from('attendance').select('check_in,check_out,ot_hours,status').eq('emp_id', r.emp_id).eq('work_date', r.work_date).maybeSingle();

    if (decision === 'approve') {
      if (r.status !== 'pending') return { ok: false, error: 'คำขอนี้ถูกตัดสินไปแล้ว (' + r.status + ')' };
      // 1) เพิ่มเวรกะที่สอง (ถ้ามีอยู่แล้วก็ผูกไว้เฉย ๆ ไม่สร้างซ้ำ และตอนยกเลิกจะไม่ลบ)
      let schId = null, created = false;
      const { data: ex } = await sb().from('schedules').select('id').eq('emp_id', r.emp_id).eq('work_date', r.work_date).eq('shift_id', r.extra_shift).maybeSingle();
      if (ex) schId = ex.id;
      else {
        const { data: ins, error: e1 } = await sb().from('schedules').insert({ emp_id: r.emp_id, work_date: r.work_date, shift_id: r.extra_shift, branch_id: r.branch_id || null, note: 'ควบกะ (HR อนุมัติ)' }).select('id').maybeSingle();
        if (e1) return { ok: false, error: 'เพิ่มเวรกะที่สองไม่สำเร็จ: ' + e1.message };
        schId = ins && ins.id; created = true;
      }
      // 2) คิด OT ใหม่จากเวลาเลิกกะที่สอง (เฉพาะกรณีกดออกไปแล้ว — ถ้ายังไม่ออก ตอนกดออกระบบจะคิดจากกะสุดท้ายในตารางเอง)
      let otBefore = null, otAfter = null;
      if (att && att.check_out) {
        const { data: sh } = await sb().from('shifts').select('start_time,end_time,no_ot').eq('shift_id', r.extra_shift).maybeSingle();
        const endMs = _shiftEndMs(r.work_date, sh);
        otBefore = Number(att.ot_hours || 0);
        if (endMs) {
          const d = (new Date(att.check_out).getTime() - endMs) / 3600000 - (await _otFree());
          otAfter = (sh && sh.no_ot) ? 0 : Math.min(16, Math.max(0, Math.round(d * 100) / 100));
          await sb().from('attendance').update({ ot_hours: otAfter, status: 'CLOSED' }).eq('emp_id', r.emp_id).eq('work_date', r.work_date);
        }
      }
      await sb().from('dual_requests').update({ status: 'approved', decided_by: me.name, decided_at: now, decide_note: note, schedule_id: schId, schedule_created: created, ot_before: otBefore, ot_after: otAfter }).eq('id', id);
      await logAct('อนุมัติควบกะ', r.emp_id, (r.emp_name || r.emp_id) + ' · ' + r.work_date + ' · ' + (r.base_shift || '-') + ' + ' + r.extra_shift + (otAfter != null ? (' · OT ' + otBefore + ' → ' + otAfter + ' ชม.') : ''));
      return { ok: true, ot_before: otBefore, ot_after: otAfter };
    }
    if (decision === 'reject') {
      if (r.status !== 'pending') return { ok: false, error: 'คำขอนี้ถูกตัดสินไปแล้ว (' + r.status + ')' };
      await sb().from('dual_requests').update({ status: 'rejected', decided_by: me.name, decided_at: now, decide_note: note }).eq('id', id);
      // ไม่อนุมัติ = เป็น OT ตามเดิม · ถ้าแถวติด "ปิดช้า" จากการควบข้ามคืน ให้คิด OT จากกะเดิมให้ถูก
      await logAct('ไม่อนุมัติควบกะ', r.emp_id, (r.emp_name || r.emp_id) + ' · ' + r.work_date + ' · ' + r.extra_shift + (note ? (' · ' + note) : ''));
      return { ok: true };
    }
    if (decision === 'revoke') {
      if (r.status !== 'approved') return { ok: false, error: 'ยกเลิกได้เฉพาะคำขอที่อนุมัติแล้ว' };
      if (r.schedule_created && r.schedule_id) await sb().from('schedules').delete().eq('id', r.schedule_id).eq('note', 'ควบกะ (HR อนุมัติ)');
      if (r.ot_before != null) await sb().from('attendance').update({ ot_hours: Number(r.ot_before) }).eq('emp_id', r.emp_id).eq('work_date', r.work_date);
      await sb().from('dual_requests').update({ status: 'revoked', decided_by: me.name, decided_at: now, decide_note: note || 'ยกเลิกการอนุมัติ' }).eq('id', id);
      await logAct('ยกเลิกอนุมัติควบกะ', r.emp_id, (r.emp_name || r.emp_id) + ' · ' + r.work_date + ' · ' + r.extra_shift);
      return { ok: true };
    }
    return { ok: false, error: 'คำสั่งไม่ถูกต้อง' };
  }

  // ---------- วันอบรม / ปฏิบัติงานนอกสถานที่ (นับเป็นวันทำงาน ไม่ต้องสแกน) ----------
  async function hrMarkDuty(d) {
    d = d || {};
    if (!d.emp_id || !Array.isArray(d.dates) || !d.dates.length) return { ok: false, error: 'เลือกพนักงานและวันที่' };
    const { data: emp } = await sb().from('employees').select('emp_id,name,branch_id,default_shift').eq('emp_id', d.emp_id).maybeSingle();
    if (!emp) return { ok: false, error: 'ไม่พบพนักงาน' };
    const [schR, shR] = await Promise.all([
      sb().from('schedules').select('work_date,shift_id,branch_id').eq('emp_id', d.emp_id).in('work_date', d.dates),
      sb().from('shifts').select('shift_id,start_time,end_time'),
    ]);
    const schBy = {}; (schR.data || []).forEach(s => { schBy[s.work_date] = s; });
    const shBy = {}; (shR.data || []).forEach(s => { shBy[s.shift_id] = s; });
    const note = (d.note || '').trim() || null;
    let rows = d.dates.map(wd => {
      const sc = schBy[wd];
      const shiftId = d.shift_id || (sc && sc.shift_id) || emp.default_shift || null;   // ★ HR เลือกกะเองได้ · ไม่เลือกค่อยไล่หาจากตารางเวร → กะประจำ
      const sh = shiftId ? shBy[shiftId] : null;
      const st = (sh && sh.start_time) ? String(sh.start_time).slice(0, 5) : '09:00';
      const en = (sh && sh.end_time) ? String(sh.end_time).slice(0, 5) : '18:00';
      const branch = (sc && sc.branch_id) || emp.branch_id || null;
      return {
        emp_id: emp.emp_id, work_date: wd, shift_id: shiftId, branch_id: branch,
        check_in: new Date(wd + 'T' + st + ':00+07:00').toISOString(),
        check_out: new Date(wd + 'T' + en + ':00+07:00').toISOString(),
        late_min: 0, ot_hours: 0, status: 'TRAINING', duty_note: note,
      };
    });
    // ★ แก้ 15 ก.ย. 69 — attendance มี unique (emp_id, work_date) upsert นี้จึงเป็น UPDATE ทับ
    //   ถ้าวันนั้นมีการสแกนเข้างานจริงอยู่แล้ว การลงวันอบรมจะล้าง check_in/check_out/OT/สาย/รูป ทิ้งถาวร
    //   ตอนนี้: ข้ามวันที่มีแถวลงเวลาจริง แล้วรายงานกลับให้ HR เห็น
    let _blocked = [];
    try {
      const _keys = rows.map(r => r.work_date);
      const { data: _ex } = await sb().from('attendance').select('emp_id,work_date,check_in,status')
        .in('work_date', _keys).in('emp_id', [...new Set(rows.map(r => r.emp_id))]);
      const _has = {}; (_ex || []).forEach(a => { if (a.check_in && a.status !== 'TRAINING') _has[a.emp_id + '|' + a.work_date] = true; });
      const _keep = rows.filter(r => !_has[r.emp_id + '|' + r.work_date]);
      _blocked = rows.filter(r => _has[r.emp_id + '|' + r.work_date]).map(r => r.emp_id + ' ' + r.work_date);
      rows = _keep;
    } catch (_e) { /* ถ้าเช็กไม่ได้ ให้ทำต่อแบบเดิม */ }
    if (!rows.length) return { ok: false, error: 'วันที่เลือกมีการลงเวลาจริงอยู่แล้ว ไม่ลงทับให้ — ' + _blocked.join(', ') };
    const { error } = await sb().from('attendance').upsert(rows, { onConflict: 'emp_id,work_date' });
    if (error) throw error;
    await logAct('บันทึกวันอบรม/ปฏิบัติงานนอกสถานที่', emp.emp_id, rows.length + ' วัน' + (note ? (' · ' + note) : ''));
    return { ok: true, count: rows.length };
  }
  // รายการบันทึกวันอบรม/ปฏิบัติงานนอกสถานที่ (status=TRAINING) — ล่าสุดก่อน
  async function hrDutyList(branch) {
    let q = sb().from('attendance').select('id,emp_id,work_date,shift_id,branch_id,duty_note,created_at')
      .eq('status', 'TRAINING').order('work_date', { ascending: false }).limit(300);
    if (branch) q = q.eq('branch_id', branch);
    const [aR, empR, brR, shR] = await Promise.all([
      q,
      sb().from('employees').select('emp_id,name,nickname'),
      sb().from('branches').select('branch_id,name'),
      sb().from('shifts').select('shift_id,name'),
    ]);
    if (aR.error) throw aR.error;
    const empName = {}; (empR.data || []).forEach(e => { empName[e.emp_id] = e.name; });
    const empNick = {}; (empR.data || []).forEach(e => { empNick[e.emp_id] = e.nickname || ''; });
    const brName = {}; (brR.data || []).forEach(b => { brName[b.branch_id] = b.name; });
    const shName = {}; (shR.data || []).forEach(s => { shName[s.shift_id] = s.name; });
    const rows = (aR.data || []).map(a => ({
      id: a.id, emp_id: a.emp_id, emp_name: empName[a.emp_id] || a.emp_id, nickname: empNick[a.emp_id] || '',
      work_date: a.work_date, shift_name: shName[a.shift_id] || a.shift_id || '',
      branch_name: brName[a.branch_id] || a.branch_id || '—', note: a.duty_note || '', created_at: a.created_at,
    }));
    return { ok: true, rows };
  }
  // ลบบันทึกวันอบรม 1 วัน (ใช้กับที่ลงผิด) — ลบเฉพาะแถวที่เป็น TRAINING
  async function hrDutyDelete(empId, workDate) {
    if (!empId || !workDate) return { ok: false, error: 'ไม่ระบุพนักงาน/วันที่' };
    const { error } = await sb().from('attendance').delete().eq('emp_id', empId).eq('work_date', workDate).eq('status', 'TRAINING');
    if (error) throw error;
    await logAct('ลบบันทึกวันอบรม', empId, String(workDate));
    return { ok: true };
  }

  // ============================================================
  // ประเมินผลงานผู้จัดการสาขา (Branch Manager Scorecard)
  //   A = ผจก. ทำเอง (รับผิดชอบงาน/ตรวจคุณภาพ/ตอบสนอง)  · เต็ม 100
  //   B = ผลทีม/สาขา (วินัยทีม/ดำเนินงานหน้าร้าน) · normalize เป็น % · เต็ม 100
  //   C = KPI ธุรกิจคีย์มือ (ยอดขาย/waste/QSSI) แยกต่างหาก
  //   ★ เห็นเฉพาะ HR — ไม่มีการเปิด PIN/รหัสใด ๆ
  // ============================================================
  // ★ 23 ก.ย. 69 — ชุดตัวชี้วัดใหม่ (ตัดหัวข้อที่เลิกใช้/วัดไม่ได้ออก)
  //   A = งานที่ ผจก. รับผิดชอบเอง · B = ผลของร้าน/ทีม (รวม QSSI + ยอดขาย + ตัดจ่าย)
  async function _mgrEvalConfig() {
    const rows = ((await sb().from('mgr_eval_config').select('key,value')).data) || [];
    const cfg = {}; rows.forEach(r => { cfg[r.key] = r.value; });
    const n = (v, d) => (v == null || v === '' || isNaN(Number(v))) ? d : Number(v);
    const wa = cfg.weights_a || {}, wb = cfg.weights_b || {};
    return {
      wA: {
        mgr_own:      n(wa.mgr_own, 30),      // งานหน้าที่ ผจก. ในรอบผลัด (task_defs.mgr_owner)
        review_cov:   n(wa.review_cov, 30),   // ตรวจงานทีมครบ
        review_speed: n(wa.review_speed, 15), // ตรวจเร็วภายใน X ชม.
        hr_tasks:     n(wa.hr_tasks, 25),     // งานที่สำนักงานสั่ง ตรงกำหนด
      },
      wB: {
        qssi:        n(wb.qssi, 30),        // คะแนนตรวจร้าน QSSI
        sales:       n(wb.sales, 20),       // ยอดขายเทียบเป้า
        on_time:     n(wb.on_time, 15),     // ทีมมาตรงเวลา
        discipline:  n(wb.discipline, 12),  // คะแนนวินัยเฉลี่ยของทีม
        waste:       n(wb.waste, 10),       // ตัดจ่าย (คีย์สิ้นเดือน)
        goods:       n(wb.goods, 8),        // ลังคืนคลาดไม่เกินเกณฑ์
        shift_close: n(wb.shift_close, 5),  // ปิดผลัดครบ
      },
      bands: Array.isArray(cfg.grade_bands) && cfg.grade_bands.length ? cfg.grade_bands
        : [{ min: 90, label: 'ดีเยี่ยม', color: '#16a34a' }, { min: 75, label: 'ดี', color: '#22c55e' }, { min: 60, label: 'พอใช้', color: '#f59e0b' }, { min: 0, label: 'ต้องพัฒนา', color: '#ef4444' }],
      th: Object.assign({
        review_fast_hours: 6,   // ตรวจงานถือว่า "ไว" ภายในกี่ชั่วโมง
        goods_tol: 2,           // ลังคืนคลาดได้ไม่เกินกี่ลัง
        waste_max_pct: 2.5,     // ตัดจ่ายไม่ควรเกินกี่ % ของยอดขาย
        sales_good_pct: 100, sales_warn_pct: 90,
        qssi_good: 85, qssi_warn: 70,
      }, cfg.thresholds || {}),
    };
  }
  async function hrMgrEvalConfigGet() {
    const c = await _mgrEvalConfig();
    return { ok: true, weights_a: c.wA, weights_b: c.wB, grade_bands: c.bands, thresholds: c.th };
  }
  async function hrMgrEvalConfigSave(d) {
    d = d || {};
    const ups = [];
    if (d.weights_a) ups.push({ key: 'weights_a', value: d.weights_a, updated_at: new Date().toISOString() });
    if (d.weights_b) ups.push({ key: 'weights_b', value: d.weights_b, updated_at: new Date().toISOString() });
    if (d.grade_bands) ups.push({ key: 'grade_bands', value: d.grade_bands, updated_at: new Date().toISOString() });
    if (d.thresholds) ups.push({ key: 'thresholds', value: d.thresholds, updated_at: new Date().toISOString() });
    if (!ups.length) return { ok: false, error: 'ไม่มีค่าให้บันทึก' };
    const { error } = await sb().from('mgr_eval_config').upsert(ups, { onConflict: 'key' });
    if (error) throw error;
    return { ok: true };
  }
  async function hrMgrEvalBusinessGet(p) {
    p = p || {};
    const start = p.period_start || cycleRange(p.which === 'previous' ? 'previous' : 'current').start;
    let q = sb().from('mgr_eval_business').select('*').eq('period_start', start);
    if (p.branch_id) q = q.eq('branch_id', p.branch_id);
    const { data, error } = await q;
    if (error) throw error;
    return { ok: true, period_start: start, rows: data || [] };
  }
  async function hrMgrEvalBusinessSave(d) {
    d = d || {};
    if (!d.branch_id || !d.period_start) return { ok: false, error: 'ต้องระบุสาขาและรอบ' };
    const num = v => (v === '' || v == null || isNaN(Number(v))) ? null : Number(v);
    const row = {
      branch_id: String(d.branch_id), period_start: String(d.period_start),
      waste_value: num(d.waste_value), waste_pct: num(d.waste_pct),
      note: d.note || null, updated_at: new Date().toISOString(),
    };
    const { error } = await sb().from('mgr_eval_business').upsert(row, { onConflict: 'branch_id,period_start' });
    if (error) throw error;
    return { ok: true };
  }

  const _meBkkDate = ts => { if (!ts) return ''; const t = new Date(ts); if (isNaN(t)) return String(ts).slice(0, 10); return new Date(t.getTime() + 7 * 3600000).toISOString().slice(0, 10); };
  const _meNum = v => (v == null || v === '' || isNaN(Number(v))) ? null : Number(v);
  const _meInt = v => Math.round(Number(v) || 0).toLocaleString('th-TH');

  async function hrMgrEval(p) {
    p = p || {};
    const which = (p.which != null && p.which !== '') ? p.which : 'current';
    const cyc = cycleRange(which);
    const start = cyc.start, end = cyc.end;
    const today = bkkToday();
    const endEff = end < today ? end : today;
    const c = await _mgrEvalConfig();
    const th = c.th;
    const clamp = v => Math.max(0, Math.min(100, v));
    // ค่าเฉลี่ยถ่วงน้ำหนัก: ข้ามหัวข้อที่ไม่มีข้อมูล (null) แล้วเกลี่ยน้ำหนักให้หัวข้อที่เหลือ
    const wmean = parts => { let sw = 0, s = 0; parts.forEach(pt => { if (pt.score != null && !isNaN(pt.score)) { s += pt.score * pt.weight; sw += pt.weight; } }); return sw ? Math.round(s / sw * 10) / 10 : null; };
    const markUsed = parts => { let sw = 0; parts.forEach(pt => { if (pt.score != null && !isNaN(pt.score)) { pt.score = Math.round(pt.score * 10) / 10; sw += pt.weight; } }); parts.forEach(pt => { pt.used_weight = (pt.score != null && sw) ? Math.round(pt.weight / sw * 1000) / 10 : null; }); return parts; };
    const gradeOf = v => { if (v == null) return { label: 'ไม่มีข้อมูล', color: '#94a3b8' }; for (const b of c.bands) { if (v >= b.min) return { label: b.label, color: b.color }; } const last = c.bands[c.bands.length - 1]; return { label: last.label, color: last.color }; };
    const hoursBetween = (a, b) => (!a || !b) ? null : (new Date(b).getTime() - new Date(a).getTime()) / 3600000;

    const [empR, brR, attR, mtR, defR, gdR, dscR, ssR, auR, slR, bizR, shR] = await Promise.all([
      sb().from('employees').select('emp_id,name,nickname,branch_id,is_manager,active,start_date,photo_url').eq('active', true),
      sb().from('branches').select('branch_id,name'),
      fetchPaged(() => sb().from('attendance').select('emp_id,work_date,check_in,check_out,late_min,branch_id').gte('work_date', start).lte('work_date', endEff).order('id')).then(d => ({ data: d })),
      sb().from('mgr_tasks').select('branch_id,assignee_emp,status,due_date,emp_submitted_at,done_at,created_at,title'),
      sb().from('task_defs').select('id,title,mgr_owner,active'),
      sb().from('goods_receipts').select('branch_id,diff,work_date,no_delivery').gte('work_date', start).lte('work_date', endEff),
      sb().from('disc_actions').select('emp_id,performed_role,performed_at,action_type').gte('performed_at', start + 'T00:00:00').lte('performed_at', end + 'T23:59:59'),
      sb().from('shift_submits').select('branch_id,work_date,shift_id,total,done').gte('work_date', start).lte('work_date', endEff),
      sb().from('audit_reports').select('branch_id,inspect_date,round,score,max_score,result,qms,process,stockout,qssi_adjust').lte('inspect_date', end).order('inspect_date', { ascending: true }),
      sb().from('sales_daily').select('branch_id,sale_date,shift,sales_total,target_total').gte('sale_date', start).lte('sale_date', endEff),
      sb().from('mgr_eval_business').select('*').eq('period_start', start),
      sb().from('shifts').select('shift_id,name'),
    ]);
    // วันแรกที่ระบบรับส่งผลัดเริ่มมีข้อมูล — ใช้เป็นจุดเริ่มนับ "ปิดผลัดครบ" (ไม่งั้นรอบเก่าจะติดลบฟรี)
    const ssFirstR = await sb().from('shift_submits').select('work_date').order('work_date', { ascending: true }).limit(1);
    const ssFirst = ((ssFirstR.data || [])[0] || {}).work_date || null;
    if (empR.error) throw empR.error;
    // ★ task_assignments รอบหนึ่งมีหลายพันแถว — ต้องดึงแบบแบ่งหน้า (PostgREST คืนสูงสุด 1,000 แถว)
    const tas = await fetchPaged(() => sb().from('task_assignments')
      .select('id,task_def_id,emp_id,branch_id,work_date,status,submitted_at,needs_mgr,mgr_checked_at,mgr_result')
      .gte('work_date', start).lte('work_date', endEff).order('id', { ascending: true }), 1000);

    const emps = empR.data || [];
    const brName = {}; (brR.data || []).forEach(b => { brName[b.branch_id] = b.name; });
    const empById = {}; emps.forEach(e => { empById[e.emp_id] = e; });
    const scAll = await hrScoreGet(which, null);
    const scByEmp = {}; (scAll.employees || []).forEach(s => { scByEmp[s.emp_id] = s; });

    const att = attR.data || [], mts = mtR.data || [], gds = gdR.data || [], dscs = dscR.data || [], sss = ssR.data || [], aus = auR.data || [], sls = slR.data || [];
    const bizByBr = {}; (bizR.data || []).forEach(r => { bizByBr[r.branch_id] = r; });
    // ★ ผลัดที่ต้องปิดต่อวัน — อ่านจากผลัดที่ใช้จริงในระบบ (ไม่ fix ไว้ที่ 3)
    const SHIFT_NAME = {}; (shR.data || []).forEach(s => { SHIFT_NAME[s.shift_id] = s.name || s.shift_id; });
    const _ssIds = [...new Set(sss.map(s => String(s.shift_id)).filter(Boolean))];
    const SHIFT_IDS = (_ssIds.length >= 3 ? _ssIds : ['M', 'A', 'N']).sort();
    if (!SHIFT_NAME.N) SHIFT_NAME.N = 'ดึก';
    const ownDefIds = {}; let ownDefCount = 0;
    (defR.data || []).forEach(d => { if (d.mgr_owner) { ownDefIds[String(d.id)] = d.title || ''; if (d.active !== false) ownDefCount++; } });
    const dayCount = (endEff >= start) ? daysBetween(start, endEff) : 0;
    const cycleDays = daysBetween(start, end);

    // ★ 23 ก.ย. 69 — ยอดขายรายวัน: ตาราง sales_daily เก็บแยก "รายผลัด" (เช้า/บ่าย/ดึก) + แถวสรุป "สิ้นวัน"
    //   เดิมใช้ max() ของทั้งวัน → บังเอิญได้แถวสิ้นวัน แต่ยอดขายกับเป้าอาจมาจากคนละแถว
    //   ใหม่: ใช้แถว "สิ้นวัน" เป็นหลัก · ไม่มีค่อยรวมผลัดย่อย · และตีธงวันที่ข้อมูลเป้าไม่น่าเชื่อถือ
    // ★ 3 ธ.ค. 69 — สอบทานเป้าในไลน์กับเป้าเดือนที่ ผจก. ลงไว้ก่อนเอามาให้คะแนน
    //   เป้าที่คีย์ผิดทำให้ ผจก. ได้คะแนนเกินจริง (เป้าต่ำ) หรือเสียคะแนนฟรี (เป้าสูง)
    const meAud = await _tgtAuditDB(sls);
    const salesByBr = {};
    sls.forEach(r => {
      const b = salesByBr[r.branch_id] || (salesByBr[r.branch_id] = {});
      const d = b[r.sale_date] || (b[r.sale_date] = { s: 0, t: 0, eod: false, shifts: 0 });
      const s = _meNum(r.sales_total), t = _meNum(r.target_total);
      const isEod = /สิ้นวัน|รวม|ทั้งวัน/.test(String(r.shift || ''));
      if (isEod) { d.eod = true; if (s != null) d.s = s; if (t != null) d.t = t; return; }
      if (d.eod) return;                       // มีแถวสิ้นวันแล้ว ไม่ต้องเอาผลัดย่อยมาทับ
      d.shifts++;
      if (s != null) d.s += s;
      if (t != null) d.t += t;
    });

    const meName = {}; emps.forEach(e => { meName[e.emp_id] = e.nickname || e.name || e.emp_id; });
    const defTitle = {}; (defR.data || []).forEach(d => { defTitle[String(d.id)] = d.title; });
    const managers = emps.filter(e => e.is_manager);
    const notes = [];
    if (!ownDefCount) notes.push('ยังไม่ได้ตั้งหัวข้องานที่เป็นหน้าที่ ผจก. (mgr_owner) — หัวข้อ "งานหน้าที่ ผจก. ในรอบผลัด" จะคิดไม่ได้');
    if (!aus.length) notes.push('ยังไม่มีผลตรวจร้าน QSSI ในระบบ');
    if (!sls.length) notes.push('ยังไม่มียอดขายในรอบนี้');

    const out = managers.map(m => {
      const brId = m.branch_id || '';
      const team = emps.filter(e => e.branch_id === brId && !e.is_manager);
      const new_hires = team.filter(e => e.start_date && String(e.start_date) >= start).length;
      const bTa = tas.filter(t => t.branch_id === brId);

      // ---- A1 งานหน้าที่ ผจก. ในรอบผลัด ----
      const own = bTa.filter(t => ownDefIds[String(t.task_def_id)] != null);
      const ownDone = own.filter(t => t.status === 'submitted' || t.status === 'approved');
      const ownOnDay = ownDone.filter(t => _meBkkDate(t.submitted_at) <= String(t.work_date)).length;
      const ownByMgr = own.filter(t => String(t.emp_id || '') === String(m.emp_id)).length;
      const ownScore = own.length ? clamp(ownOnDay * 100 / own.length) : null;

      // ---- A2 ตรวจงานทีมครบ / A3 ตรวจเร็ว ----
      const needs = bTa.filter(t => t.needs_mgr);
      const checked = needs.filter(t => !!t.mgr_checked_at);
      const covScore = needs.length ? clamp(checked.length * 100 / needs.length) : null;
      const timed = checked.filter(t => !!t.submitted_at);
      const fast = timed.filter(t => { const h = hoursBetween(t.submitted_at, t.mgr_checked_at); return h != null && h <= th.review_fast_hours; }).length;
      const avgH = timed.length ? Math.round(timed.reduce((a, t) => a + (hoursBetween(t.submitted_at, t.mgr_checked_at) || 0), 0) / timed.length * 10) / 10 : null;
      const spdScore = timed.length ? clamp(fast * 100 / timed.length) : null;
      const sentBack = bTa.filter(t => t.mgr_result === 'sent_back').length;
      // หลักฐาน: งานที่ยังไม่ได้ตรวจ และงานที่ตรวจช้าเกินเกณฑ์
      const pendList = needs.filter(t => !t.mgr_checked_at)
        .map(t => ({ date: t.work_date, emp: (meName[t.emp_id] || t.emp_id), title: defTitle[String(t.task_def_id)] || ('งาน #' + t.task_def_id) }))
        .sort((x, y) => (x.date < y.date ? 1 : -1)).slice(0, 20);
      const slowList = timed.map(t => ({ date: t.work_date, emp: (meName[t.emp_id] || t.emp_id), title: defTitle[String(t.task_def_id)] || ('งาน #' + t.task_def_id), hours: Math.round((hoursBetween(t.submitted_at, t.mgr_checked_at) || 0) * 10) / 10 }))
        .filter(x => x.hours > th.review_fast_hours).sort((x, y) => y.hours - x.hours).slice(0, 20);

      // ---- A4 งานที่สำนักงานสั่ง (ผูกตามสาขา ถ้าไม่ได้ระบุชื่อ) ----
      const myMt = mts.filter(t => {
        const d = _meBkkDate(t.created_at);
        if (d && (d < start || d > end)) return false;
        if (t.assignee_emp) return String(t.assignee_emp) === String(m.emp_id);
        return String(t.branch_id || '') === String(brId);
      });
      const mtDone = myMt.filter(t => t.status === 'done' || !!t.emp_submitted_at);
      const mtOnTime = mtDone.filter(t => !t.due_date || _meBkkDate(t.emp_submitted_at || t.done_at) <= t.due_date).length;
      const mtScore = myMt.length ? clamp(mtOnTime * 100 / myMt.length) : null;

      // ---- B1 QSSI (ผลตรวจล่าสุดในระบบ) ----
      const auB = aus.filter(a => String(a.branch_id) === String(brId));
      const auLast = auB.length ? auB[auB.length - 1] : null;
      // ★ 23 ก.ย. 69 — ใช้ "Qssi Adjust (%)" เป็นคะแนนจริง เหมือนหน้าตรวจร้าน QSSI
      //   ไม่มี Adjust → ใช้คะแนนดิบ/10 · คอลัมน์ result เป็นคนละตัว (เดิมหยิบมาใช้ผิด คะแนนไม่ตรงหน้า QSSI)
      const _qPct = a => { if (!a) return null; const adj = _meNum(a.qssi_adjust); if (adj != null) return adj; const sc = _meNum(a.score); return sc != null ? Math.round(sc / 10 * 100) / 100 : null; };
      const qssiVal = _qPct(auLast);
      const qssiHist = auB.slice(-3).map(a => ({ date: a.inspect_date, pct: _qPct(a), adjust: _meNum(a.qssi_adjust), score: _meNum(a.score), result: _meNum(a.result), qms: _meNum(a.qms), stockout: _meNum(a.stockout) }));
      const qssiStale = auLast ? (String(auLast.inspect_date) < start) : false;

      // ---- B2 ยอดขายเทียบเป้า ----
      const sd = salesByBr[brId] || {};
      let sSum = 0, tSum = 0, sDays = 0;
      const salesDays = [], salesSkip = [];
      Object.keys(sd).sort().forEach(d => {
        const row = sd[d];
        const partial = (d === today);                                   // วันนี้ยังขายไม่จบวัน
        const noTarget = !(row.t > 0);                                   // ไม่มีเป้า
        const targetEqSales = row.t > 0 && row.s > 0 && Math.abs(row.t - row.s) < 1;   // เป้า = ยอดขายเป๊ะ = ข้อมูลเป้าไม่สมบูรณ์
        // ★ เป้าวันนี้สอบทานกับเป้าเดือนที่ลงไว้ผ่านไหม
        const tgtBad = !_tgtDayOk(meAud, brId, d);
        const skip = partial || noTarget || targetEqSales || tgtBad;
        const why = partial ? 'วันนี้ยังไม่จบวัน' : noTarget ? 'ไม่มีเป้าในระบบ'
          : targetEqSales ? 'เป้าเท่ากับยอดขายพอดี (ข้อมูลเป้าไม่สมบูรณ์)'
          : tgtBad ? (_tgtWhy(meAud, brId, d) || 'เป้าในไลน์ไม่ตรงกับเป้าที่ลงไว้ต้นเดือน') : '';
        const item = { date: d, sales: Math.round(row.s), target: Math.round(row.t), pct: row.t > 0 ? Math.round(row.s / row.t * 1000) / 10 : null, eod: !!row.eod, skip, why };
        if (skip) salesSkip.push(item); else { salesDays.push(item); sSum += row.s; tSum += row.t; sDays++; }
      });
      // สรุปสอบทานเป้าของสาขานี้ในรอบ — ให้หน้าเว็บอธิบายได้ว่าทำไมบางวันไม่ถูกนับ
      const salesTgt = Object.keys(meAud.month || {}).filter(k => k.indexOf(brId + '|') === 0)
        .sort().map(k => { const m = meAud.month[k];
          return { period: m.period, level: m.level, goal: m.goal, line: m.line, expect: m.expect,
                   diff_pct: m.diff_pct, days_missing: m.days_missing, missing_days: m.missing_days, why: m.why }; });
      const salesPct = tSum > 0 ? Math.round(sSum / tSum * 1000) / 10 : null;
      const salesScore = salesPct != null ? clamp(salesPct) : null;
      const salesAvgS = sDays ? Math.round(sSum / sDays) : null;
      const salesAvgT = sDays ? Math.round(tSum / sDays) : null;
      const salesGapDay = (salesAvgS != null && salesAvgT != null) ? (salesAvgS - salesAvgT) : null;

      // ---- B3 ทีมมาตรงเวลา / B4 วินัยเฉลี่ย ----
      const bAtt = att.filter(a => a.branch_id === brId && a.check_in);
      const otScore = bAtt.length ? clamp(bAtt.filter(a => !(a.late_min > 0)).length * 100 / bAtt.length) : null;
      const lateCnt = bAtt.filter(a => a.late_min > 0).length;
      // หลักฐาน: ใครสายวันไหน กี่นาที (เรียงจากสายมากสุด)
      const lateList = bAtt.filter(a => a.late_min > 0)
        .map(a => ({ date: a.work_date, emp: (meName[a.emp_id] || a.emp_id), min: Number(a.late_min) }))
        .sort((x, y) => y.min - x.min).slice(0, 20);
      const scores = team.map(e => scByEmp[e.emp_id]).filter(s => s && s.score != null).map(s => Number(s.score));
      const avgDisc = scores.length ? Math.round(scores.reduce((x, y) => x + y, 0) / scores.length * 10) / 10 : null;

      // ---- B5 ตัดจ่าย (คีย์สิ้นเดือน) ----
      const biz = bizByBr[brId] || null;
      let wasteVal = biz ? _meNum(biz.waste_value) : null;
      let wastePct = biz ? _meNum(biz.waste_pct) : null;
      if (wastePct == null && wasteVal != null && sSum > 0) wastePct = Math.round(wasteVal / sSum * 10000) / 100;
      const wMax = Number(th.waste_max_pct) || 2.5;
      const wasteScore = wastePct == null ? null : (wastePct <= wMax ? 100 : clamp(100 - (wastePct - wMax) / wMax * 100));

      // ---- B6 ลังคืน ----
      const bGd = gds.filter(g => g.branch_id === brId && !g.no_delivery);
      const tol = Number(th.goods_tol) || 0;
      const gdOk = bGd.filter(g => Math.abs(Number(g.diff || 0)) <= tol).length;
      const gdScore = bGd.length ? clamp(gdOk * 100 / bGd.length) : null;
      const gdSkip = gds.filter(g => g.branch_id === brId && g.no_delivery).length;
      const gdAvg = bGd.length ? Math.round(bGd.reduce((a, g) => a + Math.abs(Number(g.diff || 0)), 0) / bGd.length * 10) / 10 : null;
      // หลักฐาน: ใบที่คลาดเกินเกณฑ์ (วันที่ + คลาดกี่ลัง)
      const gdBad = bGd.filter(g => Math.abs(Number(g.diff || 0)) > tol)
        .map(g => ({ date: g.work_date, diff: Number(g.diff || 0) }))
        .sort((x, y) => Math.abs(y.diff) - Math.abs(x.diff)).slice(0, 20);

      // ---- B7 ปิดผลัดครบ ----
      const bSs = sss.filter(s => s.branch_id === brId);
      const ssFrom = (ssFirst && ssFirst > start) ? ssFirst : start;
      const ssDays = (ssFirst && ssFirst > endEff) ? 0 : ((endEff >= ssFrom) ? daysBetween(ssFrom, endEff) : 0);
      const ssExpect = ssDays * SHIFT_IDS.length;
      const ssScore = (bSs.length && ssExpect) ? clamp(bSs.length * 100 / ssExpect) : null;
      const ssTotal = bSs.reduce((a, s) => a + (Number(s.total) || 0), 0);
      const ssDone = bSs.reduce((a, s) => a + (Number(s.done) || 0), 0);
      // ★ หลักฐาน: ขาดปิดผลัดไหน วันที่เท่าไหร่ (เอาไว้คุยกับ ผจก. ว่าเกิดอะไรขึ้นวันนั้น)
      const ssHave = new Set(bSs.map(s => s.work_date + '|' + s.shift_id));
      const ssMiss = [];
      if (ssDays > 0) {
        for (let dt = new Date(ssFrom + 'T00:00:00'); dt.toISOString().slice(0, 10) <= endEff; dt.setDate(dt.getDate() + 1)) {
          const ds = dt.toISOString().slice(0, 10);
          if (ds === today) continue;                    // วันนี้ยังปิดไม่ครบเป็นเรื่องปกติ
          SHIFT_IDS.forEach(sid => { if (!ssHave.has(ds + '|' + sid)) ssMiss.push({ date: ds, shift_id: sid, shift_name: SHIFT_NAME[sid] || sid }); });
        }
      }

      const a_breakdown = markUsed([
        { key: 'mgr_own', label: 'งานหน้าที่ ผจก. ในรอบผลัด', score: ownScore, weight: c.wA.mgr_own,
          good: 100, warn: 90,
          raw_text: own.length ? (own.length + ' งาน · ส่งตรงวัน ' + ownOnDay + ' · ผจก. ทำเอง ' + ownByMgr + ' งาน') : 'ไม่มีงานหน้าที่ ผจก. ในรอบนี้',
          raw: { tasks: own.length, on_day: ownOnDay, by_mgr: ownByMgr, defs: ownDefCount } },
        { key: 'review_cov', label: 'ตรวจงานทีมครบ', score: covScore, weight: c.wA.review_cov,
          raw_text: needs.length ? ('ต้องตรวจ ' + needs.length + ' งาน · ตรวจแล้ว ' + checked.length + ' · ค้าง ' + (needs.length - checked.length)) : 'ไม่มีงานที่ต้องให้ ผจก. ตรวจ',
          good: 100, warn: 90,
          detail: pendList.map(x => ({ date: x.date, text: x.title + ' · ' + x.emp })), detail_label: 'งานที่ยังไม่ได้ตรวจ',
          raw: { needs_mgr: needs.length, checked: checked.length, sent_back: sentBack, pending: pendList } },
        { key: 'review_speed', label: 'ตรวจเร็วภายใน ' + th.review_fast_hours + ' ชม.', score: spdScore, weight: c.wA.review_speed,
          raw_text: timed.length ? ('ทันเวลา ' + fast + ' จาก ' + timed.length + ' ใบ · เฉลี่ย ' + avgH + ' ชม.') : 'ยังไม่มีใบที่จับเวลาได้',
          good: 90, warn: 70,
          detail: slowList.map(x => ({ date: x.date, text: x.title + ' · ' + x.emp + ' — ใช้เวลา ' + x.hours + ' ชม.' })), detail_label: 'งานที่ตรวจช้ากว่าเกณฑ์',
          raw: { timed: timed.length, fast: fast, avg_hours: avgH, slow: slowList } },
        { key: 'hr_tasks', label: 'งานที่สำนักงานสั่ง ตรงกำหนด', score: mtScore, weight: c.wA.hr_tasks,
          good: 100, warn: 90,
          raw_text: myMt.length ? (myMt.length + ' ใบ · เสร็จ ' + mtDone.length + ' · ตรงกำหนด ' + mtOnTime) : 'รอบนี้ยังไม่มีใบสั่งงาน',
          raw: { tasks: myMt.length, done: mtDone.length, on_time: mtOnTime } },
      ]);
      const b_breakdown = markUsed([
        { key: 'qssi', label: 'คะแนนตรวจร้าน QSSI', score: qssiVal, weight: c.wB.qssi,
          good: th.qssi_good, warn: th.qssi_warn,
          raw_text: auLast ? (qssiVal + '% · ตรวจ ' + auLast.inspect_date + (qssiStale ? ' (ก่อนรอบนี้)' : '') + ' · ' + (_meNum(auLast.qssi_adjust) != null ? 'Qssi Adjust' : 'คะแนนดิบ ' + (_meNum(auLast.score) != null ? auLast.score : '—') + '/1000') + ' · QMS ' + (_meNum(auLast.qms) != null ? auLast.qms : '—') + ' · ของขาด ' + (_meNum(auLast.stockout) != null ? auLast.stockout : '—') + ' รายการ') : 'ยังไม่มีผลตรวจ',
          detail: qssiHist.slice().reverse().map(h => ({ date: h.date, text: (h.pct != null ? h.pct + '%' : '—') + ' · QMS ' + (h.qms != null ? h.qms : '—') + ' · ของขาด ' + (h.stockout != null ? h.stockout : '—') + ' รายการ' })), detail_label: 'ผลตรวจย้อนหลัง',
          raw: { pct: qssiVal, adjust: auLast ? _meNum(auLast.qssi_adjust) : null, score: auLast ? _meNum(auLast.score) : null, result: auLast ? _meNum(auLast.result) : null, inspect_date: auLast ? auLast.inspect_date : null, qms: auLast ? _meNum(auLast.qms) : null, stockout: auLast ? _meNum(auLast.stockout) : null } },
        { key: 'sales', label: 'ยอดขายเทียบเป้า', score: salesScore, weight: c.wB.sales,
          good: th.sales_good_pct, warn: th.sales_warn_pct,
          raw_text: salesPct != null
            ? ('เฉลี่ย/วัน ' + _meInt(salesAvgS) + ' / เป้า ' + _meInt(salesAvgT) + ' บาท (' + (salesGapDay >= 0 ? '+' : '') + _meInt(salesGapDay) + '/วัน) = ' + salesPct + '%'
               + ' · สะสม ' + _meInt(sSum) + ' / ' + _meInt(tSum) + ' บาท (' + sDays + ' วัน)'
               + (salesSkip.length ? (' · ไม่นับ ' + salesSkip.length + ' วัน') : ''))
            : (salesSkip.length ? ('ยังคิดไม่ได้ — ' + salesSkip.length + ' วันที่มีข้อมูลยังใช้เทียบเป้าไม่ได้') : 'ยังไม่มียอดขายในรอบนี้'),
          detail: salesDays.map(x => ({ date: x.date, text: 'ยอด ' + _meInt(x.sales) + ' / เป้า ' + _meInt(x.target) + ' = ' + (x.pct != null ? x.pct + '%' : '—') + ((x.pct != null && x.pct < 100) ? (' (ขาด ' + _meInt(x.target - x.sales) + ')') : '') }))
            .concat(salesSkip.map(x => ({ date: x.date, text: 'ยอด ' + _meInt(x.sales) + ' / เป้า ' + _meInt(x.target) + ' — ไม่นับ: ' + x.why, mute: true }))),
          detail_label: 'ยอดขายรายวัน',
          raw: { sales: Math.round(sSum), target: Math.round(tSum), pct: salesPct, days: sDays,
                 avg_sales_day: salesAvgS, avg_target_day: salesAvgT, gap_day: salesGapDay,
                 days: salesDays, skipped: salesSkip, tgt_audit: salesTgt } },
        { key: 'on_time', label: 'ทีมมาตรงเวลา', score: otScore, weight: c.wB.on_time,
          good: 95, warn: 85,
          raw_text: bAtt.length ? ('ลงเวลา ' + bAtt.length + ' กะ · สาย ' + lateCnt + ' กะ') : 'ไม่มีข้อมูลลงเวลา',
          detail: lateList.map(x => ({ date: x.date, text: x.emp + ' สาย ' + x.min + ' นาที' })), detail_label: 'รายการมาสาย',
          raw: { shifts: bAtt.length, late: lateCnt, late_list: lateList } },
        { key: 'discipline', label: 'คะแนนวินัยเฉลี่ยของทีม', score: avgDisc, weight: c.wB.discipline,
          good: 90, warn: 80,
          raw_text: scores.length ? (scores.length + ' คน · เฉลี่ย ' + avgDisc + ' คะแนน') : 'ยังไม่มีคะแนนวินัย',
          raw: { team_scored: scores.length, avg: avgDisc } },
        { key: 'waste', label: 'ตัดจ่าย (ไม่เกิน ' + wMax + '% ของยอดขาย)', score: wasteScore, weight: c.wB.waste,
          good: 100, warn: 70,
          raw_text: wastePct != null ? (_meInt(wasteVal || 0) + ' บาท = ' + wastePct + '% ของยอดขาย') : 'ยังไม่ได้คีย์ยอดตัดจ่ายของรอบนี้',
          raw: { waste_value: wasteVal, waste_pct: wastePct, max_pct: wMax } },
        { key: 'goods', label: 'ลังคืนคลาดไม่เกิน ±' + tol + ' ลัง', score: gdScore, weight: c.wB.goods,
          good: 90, warn: 75,
          raw_text: bGd.length ? ('ใบที่มีของส่ง ' + bGd.length + ' · เข้าเกณฑ์ ' + gdOk + ' · คลาดเฉลี่ย ' + gdAvg + ' ลัง' + (gdSkip ? (' (ตัดใบไม่มีรถส่ง ' + gdSkip + ')') : '')) : 'ไม่มีใบรับสินค้า',
          detail: gdBad.map(x => ({ date: x.date, text: 'คลาด ' + (x.diff > 0 ? '+' : '') + x.diff + ' ลัง' })), detail_label: 'ใบที่คลาดเกินเกณฑ์',
          raw: { docs: bGd.length, in_tol: gdOk, avg_diff: gdAvg, no_delivery: gdSkip, over: gdBad } },
        { key: 'shift_close', label: 'ปิดผลัดครบ ' + SHIFT_IDS.length + ' ผลัด/วัน', score: ssScore, weight: c.wB.shift_close,
          good: 95, warn: 85,
          raw_text: (bSs.length && ssExpect) ? ('ปิดแล้ว ' + bSs.length + ' จาก ' + ssExpect + ' ผลัด (' + ssDays + ' วัน)' + (ssMiss.length ? (' · ขาด ' + ssMiss.length + ' ผลัด') : '') + ' · งานในผลัดเสร็จ ' + ssDone + '/' + ssTotal) : 'ยังไม่มีการปิดผลัดในรอบนี้',
          detail: ssMiss.slice(0, 40).map(x => ({ date: x.date, text: 'ไม่ได้ปิดผลัด ' + x.shift_name }))
            .concat(ssMiss.length > 40 ? [{ date: '', text: '… และอีก ' + (ssMiss.length - 40) + ' ผลัด', mute: true }] : []),
          detail_label: 'ผลัดที่ยังไม่ได้ปิด (' + ssMiss.length + ')',
          raw: { submits: bSs.length, expect: ssExpect, days: ssDays, done: ssDone, total: ssTotal, missing: ssMiss } },
      ]);

      const score_a = wmean(a_breakdown), score_b = wmean(b_breakdown);
      const gA = gradeOf(score_a), gB = gradeOf(score_b);
      const proactive = dscs.filter(a => { const e = empById[a.emp_id]; return e && e.branch_id === brId; }).length;
      return {
        emp_id: m.emp_id, mgr_name: m.name, nickname: m.nickname || '', photo_url: m.photo_url || '',
        branch_id: brId, branch_name: brName[brId] || brId || '—',
        team_size: team.length, new_hires,
        score_a, grade_a: gA.label, grade_a_color: gA.color, a_breakdown,
        score_b, grade_b: gB.label, grade_b_color: gB.color, b_breakdown,
        proactive_disc: proactive, sent_back: sentBack,
        qssi: { value: qssiVal, date: auLast ? auLast.inspect_date : null, stale: qssiStale, history: qssiHist },
        sales: { actual: Math.round(sSum), target: Math.round(tSum), pct: salesPct, days: sDays,
                 avg_sales_day: salesAvgS, avg_target_day: salesAvgT, gap_day: salesGapDay,
                 rows: salesDays, skipped: salesSkip, tgt_audit: salesTgt },
        waste: { value: wasteVal, pct: wastePct, max_pct: wMax, filled: wastePct != null },
        missing: [].concat(a_breakdown, b_breakdown).filter(x => x.score == null).map(x => x.label),
      };
    }).sort((a, b) => (b.score_a || 0) - (a.score_a || 0));

    return {
      ok: true,
      which, range: {
        start, end, label: (which === 'previous' ? 'รอบก่อนหน้า' : 'รอบปัจจุบัน') + ' (' + start + ' ถึง ' + end + ')',
        days_done: dayCount, days_total: cycleDays, running: end >= today,
      },
      config: { weights_a: c.wA, weights_b: c.wB, grade_bands: c.bands, thresholds: c.th },
      notes,
      managers: out,
    };
  }
  async function hrMgrEvalSnapshot(p) {
    p = p || {};
    const which = (p.which != null && p.which !== '') ? p.which : 'current';   // รองรับ offset ตัวเลข (ย้อนหลังหลายรอบ)
    const r = await hrMgrEval({ which });
    if (!r.ok) return r;
    const rows = (r.managers || []).map(m => ({
      mgr_emp: m.emp_id, mgr_name: m.mgr_name, branch_id: m.branch_id, branch_name: m.branch_name,
      period_start: r.range.start, period_end: r.range.end, team_size: m.team_size, new_hires: m.new_hires,
      score_a: m.score_a, score_b: m.score_b, grade_a: m.grade_a, grade_b: m.grade_b,
      block_c: { qssi: m.qssi || null, sales: m.sales || null, waste: m.waste || null },
      detail: { a_breakdown: m.a_breakdown, b_breakdown: m.b_breakdown }, created_by: p.by || 'สำนักงาน (HR)',
    }));
    if (!rows.length) return { ok: true, saved: 0 };
    const { error } = await sb().from('mgr_eval_snapshots').upsert(rows, { onConflict: 'mgr_emp,period_start' });
    if (error) throw error;
    return { ok: true, saved: rows.length };
  }
  async function hrMgrEvalTrend(empId) {
    if (!empId) return { ok: false, error: 'ไม่ระบุ ผจก.' };
    const { data, error } = await sb().from('mgr_eval_snapshots').select('period_start,period_end,score_a,score_b,grade_a,grade_b,block_c').eq('mgr_emp', empId).order('period_start', { ascending: true });
    if (error) throw error;
    return { ok: true, rows: data || [] };
  }

  // ============================================================
  // ระบบเงินเดือน (Payroll) — เห็นเฉพาะ HR + ล็อกรหัสอีกชั้น
  //   ★ คำนวณ+ออกสลิปเท่านั้น ไม่โอนเงินจริง · ค่าจ้างผสมรายเดือน/รายวัน
  // ============================================================
  const _pr2 = v => Math.round((Number(v) || 0) * 100) / 100;
  async function hrPayrollUnlock(pass) {
    const { data, error } = await sb().rpc('payroll_check_password', { p_password: String(pass || '') });
    if (error) throw error;
    return { ok: data === true, error: data === true ? null : 'รหัสเงินเดือนไม่ถูกต้อง' };
  }
  async function hrPayrollPassSet(d) {
    d = d || {};
    const { data, error } = await sb().rpc('payroll_set_password', { p_hr_password: String(d.hr_password || ''), p_new_password: String(d.new_password || '') });
    if (error) throw error;
    if (data !== true) return { ok: false, error: 'รหัส HR ไม่ถูกต้อง' };
    return { ok: true };
  }
  async function _payrollConfig() {
    const rows = ((await sb().from('payroll_config').select('key,value')).data) || [];
    const c = {}; rows.forEach(r => { c[r.key] = r.value; });
    return {
      wage: Object.assign({ daily_rate: 0, monthly_rate: 0 }, c.wage || {}),
      ot: Object.assign({ mode: 'flat', flat_rate: 60, default_multiplier: 1.5, base_hours_per_day: 8 }, c.ot || {}),
      sso: Object.assign({ enabled: true, rate: 5, cap: 750, wage_min: 1650, wage_max: 15000 }, c.sso || {}),
      // ★ 17 ก.ย. 69 — กองทุนสงเคราะห์ลูกจ้าง (ตาม พ.ร.บ.คุ้มครองแรงงาน)
      //   ตั้งค่าได้เหมือนประกันสังคม · ดีฟอลต์ "ปิด" เพราะยังไม่แน่ชัดว่าเริ่มบังคับใช้เมื่อไร
      //   ฝั่งลูกจ้างหัก 0.25% · (นายจ้างสมทบอีกส่วนหนึ่ง ไม่แสดงบนสลิปพนักงาน)
      welfare: Object.assign({ enabled: false, rate: 0.25, cap: 0, wage_min: 0, wage_max: 0 }, c.welfare || {}),
      diligence: Object.assign({ require_no_absent: true, allow_late_count: 0 }, c.diligence || {}),
      shift_allowance: Object.assign({ enabled: true, controller_rate: 15, staff_rate: 10 }, c.shift_allowance || {}),
      rounding: Object.assign({ net_round_to: 1 }, c.rounding || {}),
      company: Object.assign({ name: '', address: '', tax_id: '' }, c.company || {}),
      payday: Object.assign({ day: 0 }, c.payday || {}),
      mail: Object.assign({ from: 'onboarding@resend.dev', from_name: 'ฝ่ายบุคคล' }, c.mail || {}),
    };
  }
  async function hrPayrollConfigGet() { const c = await _payrollConfig(); return { ok: true, ...c }; }
  async function hrPayrollConfigSave(d) {
    d = d || {};
    const ups = [];
    ['wage', 'ot', 'sso', 'welfare', 'diligence', 'shift_allowance', 'rounding', 'company', 'payday', 'mail'].forEach(k => { if (d[k]) ups.push({ key: k, value: d[k], updated_at: new Date().toISOString() }); });
    if (!ups.length) return { ok: false, error: 'ไม่มีค่าให้บันทึก' };
    const { error } = await sb().from('payroll_config').upsert(ups, { onConflict: 'key' });
    if (error) throw error;
    return { ok: true };
  }
  async function hrPayrollProfileList() {
    const cfg = await _payrollConfig();
    const [pr, emp, br] = await Promise.all([
      sb().from('payroll_profiles').select('*'),
      sb().from('employees').select('emp_id,name,nickname,branch_id,email,bank_name,bank_account').eq('active', true).order('emp_id'),
      sb().from('branches').select('branch_id,name'),
    ]);
    const pm = {}; (pr.data || []).forEach(p => { pm[p.emp_id] = p; });
    const brName = {}; (br.data || []).forEach(b => { brName[b.branch_id] = b.name; });
    const rows = (emp.data || []).map(e => {
      const p = pm[e.emp_id] || {};
      return {
        emp_id: e.emp_id, name: e.name, nickname: e.nickname || '', branch_id: e.branch_id || '', branch_name: brName[e.branch_id] || '', email: e.email || '',
        wage_type: p.wage_type || 'daily', base_rate: p.base_rate != null ? Number(p.base_rate) : 0, ot_rate: p.ot_rate != null ? Number(p.ot_rate) : null,
        position_allowance: Number(p.position_allowance || 0), diligence_amount: Number(p.diligence_amount || 0), sso_enabled: p.sso_enabled !== false, welfare_enabled: p.welfare_enabled !== false,
        has_profile: !!pm[e.emp_id],
      };
    });
    return { ok: true, rows, defaults: { daily_rate: Number(cfg.wage.daily_rate || 0), monthly_rate: Number(cfg.wage.monthly_rate || 0) } };
  }
  async function hrPayrollProfileSave(d) {
    d = d || {};
    if (!d.emp_id) return { ok: false, error: 'ไม่ระบุพนักงาน' };
    const num = (v, def) => { const n = (v === '' || v == null) ? def : Number(v); return isNaN(n) ? def : n; };
    const row = {
      emp_id: d.emp_id, wage_type: (d.wage_type === 'monthly' ? 'monthly' : 'daily'), base_rate: num(d.base_rate, 0),
      ot_rate: (d.ot_rate === '' || d.ot_rate == null) ? null : Number(d.ot_rate),
      position_allowance: num(d.position_allowance, 0), diligence_amount: num(d.diligence_amount, 0),
      sso_enabled: d.sso_enabled !== false, welfare_enabled: d.welfare_enabled !== false, updated_at: new Date().toISOString(),
    };
    const { error } = await sb().from('payroll_profiles').upsert(row, { onConflict: 'emp_id' });
    if (error) throw error;
    return { ok: true };
  }
  // คำนวณองค์ประกอบเงินเดือน 1 คน
  function _payrollCompute(prof, cfg, stats, advanceAmt, additions, deductions) {
    const wageType = prof.wage_type || 'daily';
    // อัตราค่าแรง: รายคน (ถ้าตั้งไว้ >0) มาก่อน · ไม่ตั้ง = ใช้อัตรากลางจากค่าตั้งค่า
    const globalRate = wageType === 'daily' ? Number((cfg.wage && cfg.wage.daily_rate) || 0) : Number((cfg.wage && cfg.wage.monthly_rate) || 0);
    const baseRate = (prof.base_rate != null && Number(prof.base_rate) > 0) ? Number(prof.base_rate) : globalRate;
    const daysWorked = Number(stats.days_worked || 0);
    const base_pay = wageType === 'daily' ? _pr2(daysWorked * baseRate) : baseRate;
    const bh = Number(cfg.ot.base_hours_per_day || 8) || 8;
    let otRate = (prof.ot_rate != null) ? Number(prof.ot_rate) : null;   // อัตรารายคนมาก่อนเสมอ
    if (otRate == null) {
      if ((cfg.ot.mode || 'flat') === 'multiplier') {
        const hourly = wageType === 'daily' ? (baseRate / bh) : (baseRate / 30 / bh);
        otRate = hourly * Number(cfg.ot.default_multiplier || 1.5);
      } else {
        otRate = Number(cfg.ot.flat_rate || 0);   // เรทคงที่ต่อชั่วโมง (ง่าย)
      }
    }
    const otHours = Number(stats.ot_hours || 0);
    const ot_pay = _pr2(otHours * otRate);
    const position_allowance = Number(prof.position_allowance || 0);
    let diligence = 0;
    const dcfg = cfg.diligence || {};
    const noAbsent = !dcfg.require_no_absent || (Number(stats.absent_count || 0) === 0);
    const lateOk = Number(stats.late_count || 0) <= Number(dcfg.allow_late_count || 0);
    // dil_off = ผจก.ปิดเบี้ยวินัย · below_min = วันทำงานไม่ถึงเกณฑ์ขั้นต่ำ → ทั้งคู่ตัดเบี้ยวินัย
    if (noAbsent && lateOk && !stats.dil_off && !stats.below_min) diligence = Number(prof.diligence_amount || 0);
    // เบี้ยวินัยในระบบนี้ = โบนัสตามแบนด์คะแนน (bonus) · ปิด/ไม่ถึงเกณฑ์ → ตัดทั้งโบนัสแบนด์ + เบี้ยขยัน
    const bonus = (stats.dil_off || stats.below_min) ? 0 : Number(stats.bonus || 0);
    const addSum = (additions || []).reduce((s, a) => s + (Number(a.amount) || 0), 0);
    const gross = _pr2(base_pay + ot_pay + position_allowance + diligence + bonus + addSum);
    let sso = 0;
    if (prof.sso_enabled !== false && cfg.sso && cfg.sso.enabled !== false && base_pay > 0) {
      const wage = Math.max(Number(cfg.sso.wage_min || 0), Math.min(Number(cfg.sso.wage_max || 1e12), base_pay));
      sso = Math.min(Number(cfg.sso.cap || 1e12), _pr2(wage * Number(cfg.sso.rate || 5) / 100));
    }
    // ★ 17 ก.ย. 69 — กองทุนสงเคราะห์ลูกจ้าง — คิดแบบเดียวกับประกันสังคม
    //   เพดาน/ฐานต่ำสุด-สูงสุด = 0 หมายถึง "ไม่จำกัด" (กฎยังไม่นิ่ง จึงเปิดให้ตั้งเองทั้งหมด)
    let welfare = 0;
    const wc = cfg.welfare || {};
    if (prof.welfare_enabled !== false && wc.enabled === true && base_pay > 0) {
      const lo = Number(wc.wage_min || 0), hi = Number(wc.wage_max || 0);
      let wbase = base_pay;
      if (lo > 0) wbase = Math.max(lo, wbase);
      if (hi > 0) wbase = Math.min(hi, wbase);
      welfare = _pr2(wbase * Number(wc.rate || 0) / 100);
      if (Number(wc.cap || 0) > 0) welfare = Math.min(Number(wc.cap), welfare);
    }
    const dedSum = (deductions || []).reduce((s, a) => s + (Number(a.amount) || 0), 0);
    const total_deduct = _pr2(sso + welfare + Number(advanceAmt || 0) + dedSum);
    const rt = Number((cfg.rounding && cfg.rounding.net_round_to) || 1) || 1;
    const net = Math.round((gross - total_deduct) / rt) * rt;
    return {
      base_pay: _pr2(base_pay), days_worked: daysWorked, ot_hours: otHours, ot_pay,
      position_allowance: _pr2(position_allowance), diligence: _pr2(diligence), bonus: _pr2(bonus),
      gross, sso: _pr2(sso), welfare: _pr2(welfare), advance_deduct: _pr2(Number(advanceAmt || 0)), total_deduct, net,
    };
  }
  async function hrPayrollRun(p) {
    p = p || {};
    // ★ รองรับย้อนหลังหลายรอบ: which อาจเป็น 'current'/'previous' หรือ offset ตัวเลข ("0"=ปัจจุบัน "1"=ก่อน "2"=ย้อน2รอบ …)
    const which = (p.which != null && p.which !== '') ? p.which : 'current';
    const cyc = cycleRange(cycleBack(which));
    const payMonth = p.pay_month || cyc.end.slice(0, 7);
    const cfg = await _payrollConfig();
    const minWorkDays = await getSettingNum('min_work_days', 0);   // เกณฑ์วันทำงานขั้นต่ำ (ไม่ถึง = ตัดเบี้ยวินัย) · 0 = ปิด
    const sc = await hrScoreGet(which, null);
    const scMap = {}; (sc.employees || []).forEach(s => { scMap[s.emp_id] = s; });
    const today = bkkToday();
    const endEff = cyc.end < today ? cyc.end : today;
    const [profR, empR, brR, attR, shR, ctrlR, instR, instChR, schPR] = await Promise.all([
      sb().from('payroll_profiles').select('*'),
      // ★ แก้ 15 ก.ย. 69 — เดิม .eq('active',true) ล้มเจตนาของ or(end_date >= ต้นรอบ) ที่ตั้งใจเก็บคนลาออกกลางรอบไว้
      //   ผลคือพอ HR ปิดใช้งานรหัสวันที่ลาออก แถวค่าจ้างงวดสุดท้ายหายและถูกลบทิ้งตอนคำนวณซ้ำ
      sb().from('employees').select('emp_id,name,nickname,branch_id,email,bank_name,bank_account,end_date,start_date,is_manager,active').or('active.eq.true,end_date.gte.' + cyc.start).or('end_date.is.null,end_date.gte.' + cyc.start).or('start_date.is.null,start_date.lte.' + cyc.end).order('emp_id'),
      sb().from('branches').select('branch_id,name'),
      // ★ 23 พ.ย. 69 — ต้องไล่หน้า: ลงเวลา 1 รอบเกิน 1,000 แถวแล้ว ถ้าดึงรวดเดียวแถวที่เกินหายเงียบ ๆ → วันทำงานในสลิปขาด
      fetchPaged(() => sb().from('attendance').select('emp_id,work_date,check_in,check_out,ot_hours,day_value,shift_id,branch_id,status' + _LEG).gte('work_date', cyc.start).lte('work_date', endEff).order('id')).then(d => ({ data: d })),
      sb().from('shifts').select('shift_id,day_value,start_time,end_time,main_shift,night_allowance,name'),
      sb().from('shift_leads').select('branch_id,work_date,shift_id,emp_id').gte('work_date', cyc.start).lte('work_date', endEff),
      sb().from('payroll_installments').select('*').eq('status', 'active'),
      sb().from('payroll_installment_charges').select('*').lte('period_start', cyc.start),
      fetchPaged(() => sb().from('schedules').select('emp_id,work_date,shift_id,note').gte('work_date', cyc.start).lte('work_date', endEff).order('id')).then(d => ({ data: d })),   // ตารางเวร — ใช้เครดิตควบกะที่สแกนไม่ครบ · ★ note ไว้กรองเวรเฉพาะกิจ
    ]);
    const profM = {}; (profR.data || []).forEach(x => { profM[x.emp_id] = x; });
    const brName = {}; (brR.data || []).forEach(b => { brName[b.branch_id] = b.name; });
    const dvMap = {}; (shR.data || []).forEach(s => { dvMap[s.shift_id] = s.day_value != null ? Number(s.day_value) : 1; });
    // กะดึก = กะข้ามคืน (เลิก ≤ เข้า) · ผู้คุมผลัด = หัวหน้าผลัดของกะนั้น จาก shift_leads (แยกตามกะ)
    const grpOf = {}; (shR.data || []).forEach(s => { grpOf[s.shift_id] = s.main_shift || s.shift_id; });
    // กะที่ "จ่ายค่ากะดึก" = ธง night_allowance (HR ติ๊กเอง) · fallback: ถ้าไม่มีกะไหนตั้งธงเลย ใช้กฎเก่า (เลิก ≤ เข้า)
    const _hasNightFlag = (shR.data || []).some(s => s.night_allowance === true);
    const nightSet = new Set(); (shR.data || []).forEach(s => { if (_hasNightFlag ? (s.night_allowance === true) : _isOvernight(s.start_time, s.end_time)) nightSet.add(s.shift_id); });
    const leadMap = {}; (ctrlR.data || []).forEach(c => { leadMap[(c.branch_id || '') + '|' + c.work_date + '|' + (grpOf[c.shift_id] || c.shift_id)] = c.emp_id; });
    const saCfg = cfg.shift_allowance || {};
    const shiftAllowBy = {};
    if (saCfg.enabled !== false) {
      // ★ 22 ต.ค. 69 — จ่ายเบี้ยกะดึกตาม "กะที่ทำจริง" ทั้งสองกะของวันนั้น (ควบกะแบบเว้นช่วง)
      //   เดิมดูแค่ shift_id → คนที่ทำกะดึกเป็นกะที่สอง ไม่ได้เบี้ยกะดึกเลย
      const _payNight = (a, sid, brId) => {
        if (!sid || a.status === 'TRAINING' || !nightSet.has(sid)) return;
        const grp = grpOf[sid] || sid;
        const isCtrl = leadMap[(brId || '') + '|' + a.work_date + '|' + grp] === a.emp_id;
        shiftAllowBy[a.emp_id] = (shiftAllowBy[a.emp_id] || 0) + (isCtrl ? Number(saCfg.controller_rate || 15) : Number(saCfg.staff_rate || 10));
      };
      (attR.data || []).forEach(a => {
        if (a.check_in)  _payNight(a, a.shift_id,  a.branch_id);
        if (a.check_in2) _payNight(a, a.shift_id2, a.branch_id2 || a.branch_id);
      });
    }
    const otWhole = await getSettingBool('ot_whole_day');
    const workedDV = {}, otByEmp = {};
    (attR.data || []).forEach(a => {
      // ★ 22 ต.ค. 69 — รวมกะที่สองของวันเดียวกัน (check_in2/shift_id2) เข้ามาด้วย
      if (a.check_in) {
        const _dv1 = dvMap[a.shift_id] != null ? dvMap[a.shift_id] : 1;
        const _dv2 = a.check_in2 ? (dvMap[a.shift_id2] != null ? dvMap[a.shift_id2] : 1) : 0;
        const dv = a.day_value != null ? Number(a.day_value) : (_dv1 + _dv2);
        const _wd = workedDV[a.emp_id] || (workedDV[a.emp_id] = {}); _wd[a.work_date] = (_wd[a.work_date] || 0) + dv;
      }
      otByEmp[a.emp_id] = (otByEmp[a.emp_id] || 0) + otAdj(a.ot_hours, otWhole) + otAdj(a.ot_hours2, otWhole);
    });
    // ★ เครดิตควบกะที่ "สแกนไม่ครบ": วันควบ (จัดเวร ≥2 กะ) + มาทำงาน แต่ลงเวลาน้อยกว่าตาราง → ใช้ยอดตามตารางเวร (ให้ตรงกับหน้ารายงาน · ควบ=2)
    const empById = {}; (empR.data || []).forEach(e => { empById[e.emp_id] = e; });   // แผนที่พนักงาน (ใช้กันควบให้ ผจก.)
    const _schDVsumPR = {}, _schCntPR = {};
    // ★ 20 ก.ย. 69 — ตัดเวร "เพิ่มเข้ากะเฉพาะกิจ" ที่ไม่มีคนมาลงเวลาออกก่อนคิดเครดิตควบกะ
    //   ตรงนี้กระทบ "เงิน" โดยตรง: ถ้าปล่อยไว้ เวรผีจะทำให้วันนั้นกลายเป็น "ควบกะ" แล้วจ่าย 2 วัน
    const _schOkPR = dropPhantomAdhoc(schPR.data, workedKeySet(attR.data));
    _schOkPR.forEach(s => { if (s.shift_id) { const k = s.emp_id + '|' + s.work_date; _schDVsumPR[k] = (_schDVsumPR[k] || 0) + (dvMap[s.shift_id] != null ? dvMap[s.shift_id] : 1); (_schCntPR[k] = _schCntPR[k] || new Set()).add(s.shift_id); } });

    // ★ แก้ 15 ก.ย. 69 — กติกาเครดิตควบกะต้องมี "ชั่วโมงทำงานจริง" รองรับ
    //   เดิม: จัดเวร 2 กะ + สแกนไม่ครบ → เครดิต 2 วันทันที โดยไม่ดูว่าทำงานจริงกี่ชั่วโมง
    //   ปัญหาที่เจอจริง: วันที่จัด 2 กะ "ทับเวลากัน" (A+M10, A+M8, A+M, M10+N)
    //     พนักงานลงเวลาจริงแค่ 10–15 ชม. ไม่ใช่ 20 ชม. แต่ได้ค่าแรง 2 วันเต็ม
    //   ใหม่: เครดิตควบเต็มเฉพาะเมื่อชั่วโมงทำงานจริง >= DUAL_MIN_RATIO ของเวรที่จัด
    //     ถ้าไม่ถึง → นับ 1 วันตามที่สแกนจริง ส่วนที่เกินไปเป็น OT ตามกติกาเดิม
    //     แล้วขึ้นธงเตือนให้ HR ตรวจและตัดสินเอง (ไม่ตัดสินแทน)
    const DUAL_MIN_RATIO = 0.75;
    const _hmPR = (t) => { const m = String(t || '').match(/(\d{1,2}):(\d{2})/); return m ? (+m[1] * 60 + +m[2]) : null; };
    const _shHrPR = {};   // ความยาวกะเป็นชั่วโมง
    (shR.data || []).forEach(x => { const a = _hmPR(x.start_time), b = _hmPR(x.end_time); if (a != null && b != null) _shHrPR[x.shift_id] = ((b <= a ? b + 1440 : b) - a) / 60; });
    const _schHrPR = {};  // ชั่วโมงเวรรวมต่อวัน
    _schOkPR.forEach(s => { if (s.shift_id) { const k = s.emp_id + '|' + s.work_date; _schHrPR[k] = (_schHrPR[k] || 0) + (_shHrPR[s.shift_id] || 0); } });   // ★ ไม่รวมเวรเฉพาะกิจที่ไม่มีคนมา
    const _actHrPR = {};  // ชั่วโมงทำงานจริงต่อวัน (จากเวลาเข้า-ออก)
    (attR.data || []).forEach(a => {
      if (!a.check_in) return;
      let h = 0;
      if (a.check_out) { const x = (new Date(a.check_out).getTime() - new Date(a.check_in).getTime()) / 3600000; if (x > 0 && x < 26) h += x; }
      if (a.check_in2 && a.check_out2) { const x = (new Date(a.check_out2).getTime() - new Date(a.check_in2).getTime()) / 3600000; if (x > 0 && x < 26) h += x; }   // ★ รวมชั่วโมงกะที่สอง
      if (h > 0) { const _k = a.emp_id + '|' + a.work_date; _actHrPR[_k] = Math.max(_actHrPR[_k] || 0, h); }   // ★ ใช้ค่าสูงสุดของวัน (เหมือน workDaysFor) ไม่ใช่แถวสุดท้าย
    });
    const dualWarnBy = {};   // ธงเตือน: วันที่จัดควบแต่ชั่วโมงจริงไม่ถึงเกณฑ์
    const _dualHrPR = {};    // เก็บชั่วโมงไว้โชว์ในหน้าตรวจ
    Object.keys(workedDV).forEach(emp => { Object.keys(workedDV[emp]).forEach(date => {
      const k = emp + '|' + date, sched = _schDVsumPR[k] || 0, att = workedDV[emp][date] || 0;
      if (!(_schCntPR[k] && _schCntPR[k].size >= 2 && sched > att)) return;
      if ((empById[emp] || {}).is_manager) return;
      const actHr = _actHrPR[k], needHr = _schHrPR[k] || 0;
      _dualHrPR[k] = { act: actHr != null ? Math.round(actHr * 10) / 10 : null, need: Math.round(needHr * 10) / 10 };
      if (actHr != null && needHr > 0 && actHr < needHr * DUAL_MIN_RATIO) {
        // ไม่เครดิตเพิ่ม — ให้ส่วนที่เกินไปเป็น OT ตามปกติ แล้วขึ้นธงให้ HR ตัดสิน
        (dualWarnBy[emp] = dualWarnBy[emp] || []).push({
          date, shifts: [...(_schCntPR[k])].join('+'),
          sched_days: sched, counted_days: att,
          sched_hr: Math.round(needHr * 10) / 10, act_hr: Math.round(actHr * 10) / 10,
          pct: Math.round(actHr / needHr * 100),
        });
        _dualHrPR[k].suspect = true;
        return;
      }
      workedDV[emp][date] = sched;   // ควบจริง (ชั่วโมงถึงเกณฑ์) → เครดิตตามตาราง
    }); });
    Object.values(dualWarnBy).forEach(arr => arr.sort((a, b) => a.date < b.date ? -1 : 1));
    // ★ หักเงินเบิก "ตามรอบจริงไม่เว้นเดือน" — ดึงทุกใบที่ "จ่ายแล้ว + ยังไม่หัก" มาหักในรอบนี้ทันที
    //   (กันพนักงานเบิกเกินค่าแรงแล้วหาย · ไม่ผูกกับ deduct_month ที่อาจเป็นเดือนถัดไป)
    const runMonth = cyc.end.slice(0, 7);          // เดือนสิ้นรอบของรอบที่กำลังคิด
    const payingMonth = bkkToday().slice(0, 7);     // เดือนของ "รอบที่กำลังจะจ่าย" (รอบปัจจุบัน)
    // ★ แก้ 15 ก.ย. 69 — เดิมเทียบ "เดือนสิ้นรอบ" กับ "เดือนปฏิทินวันนี้" ซึ่งไม่มีทางเท่ากันหลังวันที่ 20
    //   ทำให้รอบที่คำนวณหลังวันที่ 20 ไม่ดึงใบเบิกค้างของเดือนก่อนมาหักเลย
    //   ตอนนี้: ถือว่า "รอบที่เริ่มแล้ว" = รอบที่กำลังจะจ่าย → ตกทอดใบเก่าได้
    const carry = String(cyc.start) <= bkkToday();
    let advByEmp = {};
    try {
      // ข้ามใบที่ถูก "เลื่อนหัก" (defer_rounds > 0)
      let aq = sb().from('advance_requests').select('emp_id,amount,approved_amount')
        .eq('status', 'paid').eq('deducted', false).or('defer_rounds.is.null,defer_rounds.lte.0');
      aq = carry ? aq.lte('cycle_month', runMonth) : aq.eq('cycle_month', runMonth);
      const { data: advRows } = await aq;
      (advRows || []).forEach(r => { const amt = Number(r.approved_amount != null ? r.approved_amount : r.amount) || 0; advByEmp[r.emp_id] = (advByEmp[r.emp_id] || 0) + amt; });
    } catch (_e) { /* ยังไม่มีระบบเบิก */ }
    // ★ เบิกค่าน้ำมันไรเดอร์ (อนุมัติแล้ว + ยังไม่หัก) → หักคืน · รอบปัจจุบันตกทอดได้ · รอบอนาคตเฉพาะใบของรอบนั้น
    let fuelByEmp = {};
    try {
      let fq = sb().from('rider_fuel_claims').select('emp_id,amount').eq('status', 'approved').eq('deducted', false);
      fq = carry ? fq.lte('cycle_month', runMonth) : fq.eq('cycle_month', runMonth);
      const { data: fuelRows } = await fq;
      (fuelRows || []).forEach(r => { fuelByEmp[r.emp_id] = (fuelByEmp[r.emp_id] || 0) + Number(r.amount || 0); });
    } catch (_e) { /* ยังไม่มีระบบน้ำมัน */ }
    // ★ ค่าเสื้อพนักงาน/เสื้อ Delivery ที่นำจ่ายแล้ว → หักคืน (รอบที่นำจ่าย · ตกทอดได้ถ้าปิดรอบไปแล้ว)
    let shirtByEmp = {};
    try {
      let sq = sb().from('shirt_orders').select('emp_id,item_type,qty,amount').eq('status', 'delivered').eq('deducted', false);
      sq = carry ? sq.lte('cycle_month', runMonth) : sq.eq('cycle_month', runMonth);
      const { data: shRows } = await sq;
      (shRows || []).forEach(r => {
        const k = r.item_type === 'delivery' ? 'delivery' : 'staff';
        const e = shirtByEmp[r.emp_id] || (shirtByEmp[r.emp_id] = { staff: 0, delivery: 0, staff_n: 0, delivery_n: 0 });
        e[k] += Number(r.amount || 0); e[k + '_n'] += Number(r.qty || 0);
      });
    } catch (_e) { /* ยังไม่ได้รัน shirt_orders.sql */ }
    // ★ ค่าซ่อมบำรุงรถไรเดอร์ (อนุมัติแล้ว ยังไม่จ่าย) → รายได้ (บริษัทจ่ายคืน จ่ายพร้อมเงินเดือน)
    let maintByEmp = {};
    try {
      // ★ แก้ 15 ก.ย. 69 — เดิมดึง "ทุกใบที่อนุมัติ" โดยไม่ผูกรอบ
      //   ใบเดียวจึงถูกใส่เป็นรายได้ได้หลายรอบ และตอนปิดรอบก็ตี paid ทุกใบ → จ่ายซ้ำ
      //   ตอนนี้: เอาเฉพาะใบที่อนุมัติภายในรอบนี้ (reviewed_at) และยังไม่ผูกกับรอบอื่น
      let mq = sb().from('rider_claims').select('emp_id,approved_amount,amount_est,reviewed_at,payroll_ref')
        .eq('status', 'approved').is('payroll_ref', null);
      const { data: mRows } = await mq;
      (mRows || []).forEach(r => {
        const _d = String(r.reviewed_at || '').slice(0, 10);
        if (_d && (_d < cyc.start || _d > cyc.end)) return;      // อนุมัติคนละรอบ → ไม่เอา
        const amt = Number(r.approved_amount != null ? r.approved_amount : r.amount_est) || 0;
        if (amt > 0) maintByEmp[r.emp_id] = (maintByEmp[r.emp_id] || 0) + amt;
      });
    } catch (_e) { /* ยังไม่มีระบบซ่อม */ }
    // ★ 8 พ.ย. 69 — เบี้ยพนักงานคุณภาพของรอบนี้ (พนักงานดีเด่นที่ HR ยืนยันแล้ว)
    //   ผูกกับรอบด้วย star_awards.cycle โดยตรง จึงไม่มีทางเข้าสลิปผิดรอบหรือจ่ายซ้ำ
    const starByEmp = {};
    try {
      const { data: stRows } = await sb().from('star_awards').select('emp_id,amount').eq('cycle', cyc.end.slice(0, 7));
      (stRows || []).forEach(r => { const a = Number(r.amount) || 0; if (a > 0) starByEmp[r.emp_id] = a; });
    } catch (_e) { /* ยังไม่ได้รัน star_awards.sql */ }
    // ★ ค่าที่ ผจก.ระดับสูงกรอกในหน้าตรวจ (payroll_review) — ดึงมาผสมเข้าเงินเดือน
    let reviewMap = {};
    try {
      const { data: rvRows } = await sb().from('payroll_review').select('*').eq('period_start', cyc.start);
      (rvRows || []).forEach(r => { reviewMap[r.emp_id] = r; });
    } catch (_e) { /* ยังไม่มีหน้าตรวจ */ }
    let { data: run } = await sb().from('payroll_runs').select('*').eq('period_start', cyc.start).maybeSingle();
    if (!run) {
      const ins = await sb().from('payroll_runs').insert({ period_start: cyc.start, period_end: cyc.end, pay_month: payMonth, status: 'draft', created_by: 'สำนักงาน (HR)' }).select().maybeSingle();
      run = ins.data;
    }
    const finalized = run && run.status === 'finalized';
    // ★ ผ่อนจ่าย (หักเป็นงวด) — คิดยอดหักงวดนี้ต่อคน (min(งวดละ, คงเหลือ)) · ล็อกยอดตอนปิดรอบ
    const instByEmp = {}; const _chargeUps = [];
    (instR && instR.data || []).forEach(pl => {
      if (String(pl.start_period) > cyc.start) return;                 // ยังไม่ถึงรอบเริ่มหัก
      const chs = (instChR && instChR.data || []).filter(c => c.installment_id === pl.id);
      const paidLocked = chs.filter(c => c.finalized && String(c.period_start) < cyc.start).reduce((s, c) => s + Number(c.amount || 0), 0);
      const remaining = Number(pl.total_amount) - Number(pl.discount || 0) - paidLocked;
      if (remaining <= 0) return;
      const thisAmt = Math.min(Number(pl.per_round), remaining);
      if (thisAmt <= 0) return;
      (instByEmp[pl.emp_id] || (instByEmp[pl.emp_id] = [])).push({ id: pl.id, label: pl.label, amount: _pr2(thisAmt), remain_after: _pr2(remaining - thisAmt) });
      if (!finalized) _chargeUps.push({ installment_id: pl.id, emp_id: pl.emp_id, period_start: cyc.start, amount: _pr2(thisAmt), finalized: false, updated_at: new Date().toISOString() });
    });
    if (!finalized && _chargeUps.length) { try { await sb().from('payroll_installment_charges').upsert(_chargeUps, { onConflict: 'installment_id,period_start' }); } catch (_e) {} }
    const { data: existing } = await sb().from('payroll_items').select('*').eq('run_id', run.id);
    const exM = {}; (existing || []).forEach(x => { exM[x.emp_id] = x; });
    const items = [];
    const dilNoteBy = {};   // เหตุผลที่ตัดเบี้ยวินัย (auto) ต่อพนักงาน
    const srcBy = {};       // ★ ที่มาของวัน/OT ต่อคน (ลงเวลา / ผจก. / HR) — โชว์ในโมดัล HR
    const _hasOtCol = !(existing || []).length || Object.prototype.hasOwnProperty.call(existing[0], 'ot_override');
    for (const e of (empR.data || [])) {
      const ex = exM[e.emp_id] || {};
      if (finalized && exM[e.emp_id]) { items.push(ex); continue; }   // ปิดรอบแล้ว = คืนยอดที่ตรึงไว้
      const prof = profM[e.emp_id] || { wage_type: 'daily', base_rate: 0, position_allowance: 0, diligence_amount: 0, sso_enabled: true, welfare_enabled: true, ot_rate: null };
      const s = scMap[e.emp_id] || {};
      const rv = reviewMap[e.emp_id] || {};
      // ★ วันที่มี check-in = อย่างน้อย 1 วัน (กันกะที่ day_value=0 เช่น M8 ทำให้วันหาย · ให้ตรงกับหน้าตรวจ/วินัยที่ใช้ `|| 1`)
      const attDays = Math.round(Object.values(workedDV[e.emp_id] || {}).reduce((x, y) => x + (y || 1), 0) * 10) / 10;
      const attOT = Math.round((otByEmp[e.emp_id] || 0) * 10) / 10;
      // ★ 21 ก.ย. 69 — ลำดับความสำคัญ: HR แก้ทีหลัง (item) > ผจก. สรุปในหน้าตรวจ (payroll_review) > ตามลงเวลา
      //   เดิม: หน้าตรวจ > item และทุกครั้งที่คำนวณจะเขียนค่าของ ผจก. ทับช่อง days_override ของ HR
      //   → HR แก้วันแล้วกดรีเฟรช ค่าเด้งกลับเป็นของ ผจก. · และแก้ OT ไม่ได้เลย
      //   ตอนนี้: payroll_items.days_override / ot_override = "ค่าที่ HR แก้เอง" เท่านั้น (ไม่คัดลอกค่า ผจก. มาใส่อีก)
      //           ว่าง = ใช้ตาม ผจก. · ผจก. ไม่ได้แก้ = ตามลงเวลา
      const hrDays = (ex.days_override != null) ? Number(ex.days_override) : null;
      const hrOT = (ex.ot_override != null) ? Number(ex.ot_override) : null;
      const rvDays = (rv.days_override != null) ? Number(rv.days_override) : null;
      const rvOT = (rv.ot_override != null) ? Number(rv.ot_override) : null;
      const daysOv = hrDays != null ? hrDays : rvDays;
      const days_worked = daysOv != null ? daysOv : attDays;
      const ot_hours = hrOT != null ? hrOT : (rvOT != null ? rvOT : attOT);
      srcBy[e.emp_id] = {
        att_days: attDays, att_ot: attOT, rv_days: rvDays, rv_ot: rvOT, hr_days: hrDays, hr_ot: hrOT,
        days_src: hrDays != null ? 'hr' : (rvDays != null ? 'mgr' : 'att'),
        ot_src: hrOT != null ? 'hr' : (rvOT != null ? 'mgr' : 'att'),
        rv_by: rv.updated_by || null, rv_at: rv.updated_at || null, rv_note: rv.note || null,
        rv_after_hr: !!(ex.hr_edit_at && rv.updated_at && String(rv.updated_at) > String(ex.hr_edit_at) && (hrDays != null || hrOT != null)),
      };
      const advAmt = (rv.advance_override != null) ? Number(rv.advance_override) : (advByEmp[e.emp_id] || 0);
      // เบี้ยพิเศษ/หักสินค้าเสื่อม/หักอื่นๆ จากหน้าตรวจ — ทำเครื่องหมาย src='rv' เพื่อรีเฟรชได้ทุกครั้ง (คงรายการที่ HR ใส่เอง)
      const RES_ADD = 'เบี้ยพิเศษ', RES_D1 = 'สินค้าเสื่อม';
      const notRv = a => a.src !== 'rv' && a.src !== 'shift' && a.src !== 'inst' && a.src !== 'fuel' && a.src !== 'maint' && a.src !== 'shirt' && a.src !== 'star' && a.label !== RES_ADD && a.label !== RES_D1 && a.label !== 'หักอื่นๆ' && a.label !== 'ค่ากะดึก' && a.label !== 'ค่าน้ำมัน (เบิก)' && a.label !== 'ค่าซ่อมบำรุงรถ' && a.label !== 'Delivery' && a.label !== STAR_LABEL;
      let additions = (Array.isArray(ex.additions) ? ex.additions : []).filter(notRv);
      if (Number(rv.add_special) > 0) additions.push({ label: RES_ADD, amount: _pr2(Number(rv.add_special)), src: 'rv' });
      if (Number(rv.delivery) > 0) additions.push({ label: 'Delivery', amount: _pr2(Number(rv.delivery)), src: 'rv' });
      // ค่ากะดึก: override จากหน้าตรวจ > ยอดที่ระบบคำนวณ
      const shiftAmt = (rv.shift_allowance_override != null) ? Number(rv.shift_allowance_override) : (shiftAllowBy[e.emp_id] || 0);
      if (shiftAmt > 0) additions.push({ label: 'ค่ากะดึก', amount: _pr2(shiftAmt), src: 'shift' });
      // ค่าซ่อมบำรุงรถ (อนุมัติแล้ว) → รายได้จ่ายพร้อมเงินเดือน
      if (Number(maintByEmp[e.emp_id]) > 0) additions.push({ label: 'ค่าซ่อมบำรุงรถ', amount: _pr2(Number(maintByEmp[e.emp_id])), src: 'maint' });
      // ★ 8 พ.ย. 69 — เบี้ยพนักงานคุณภาพ (พนักงานดีเด่นประจำเดือน) — HR ยืนยันแล้วเข้าสลิปรอบนั้นเอง
      //   src:'star' → รีเฟรชทุกครั้งที่กดคำนวณใหม่ · ถ้า HR ยกเลิกรางวัล รอบถัดไปที่คำนวณจะหายไปเอง
      if (Number(starByEmp[e.emp_id]) > 0) additions.push({ label: STAR_LABEL, amount: _pr2(Number(starByEmp[e.emp_id])), src: 'star' });
      let deductions = (Array.isArray(ex.deductions) ? ex.deductions : []).filter(notRv);
      if (Number(rv.ded_damaged) > 0) deductions.push({ label: RES_D1, amount: _pr2(Number(rv.ded_damaged)), src: 'rv' });
      if (Number(rv.ded_other) > 0) deductions.push({ label: String(rv.ded_other_note || '').trim() || 'หักอื่นๆ', amount: _pr2(Number(rv.ded_other)), src: 'rv' });
      // ผ่อนจ่าย: หักงวดนี้ทีละแผน
      (instByEmp[e.emp_id] || []).forEach(x => deductions.push({ label: 'ผ่อน: ' + x.label + (x.remain_after > 0 ? (' (เหลือ ' + x.remain_after.toLocaleString() + ')') : ' (งวดสุดท้าย)'), amount: x.amount, src: 'inst', inst_id: x.id }));
      // เบิกค่าน้ำมัน (อนุมัติแล้ว) → หักคืน
      if (Number(fuelByEmp[e.emp_id]) > 0) deductions.push({ label: 'ค่าน้ำมัน (เบิก)', amount: _pr2(Number(fuelByEmp[e.emp_id])), src: 'fuel' });
      // ค่าเสื้อพนักงาน — แยกบรรทัดตามชนิด ให้อ่านสลิปแล้วรู้ทันทีว่าหักค่าอะไร
      { const sh = shirtByEmp[e.emp_id];
        if (sh && sh.staff > 0) deductions.push({ label: 'ค่าเสื้อพนักงาน (' + sh.staff_n + ' ตัว)', amount: _pr2(sh.staff), src: 'shirt' });
        if (sh && sh.delivery > 0) deductions.push({ label: 'ค่าเสื้อ Delivery (' + sh.delivery_n + ' ตัว)', amount: _pr2(sh.delivery), src: 'shirt' }); }
      const stats = { days_worked, ot_hours, bonus: s.bonus || 0, late_count: s.late_count || 0, absent_count: s.absent_count || 0, dil_off: rv.dil_off === true, below_min: minWorkDays > 0 && Number(days_worked) < minWorkDays };
      const comp = _payrollCompute(prof, cfg, stats, advAmt, additions, deductions);
      // ★ เหตุผลที่ "ตัดเบี้ยวินัย" (auto) — โชว์ในหน้าตรวจช่องหมายเหตุ (เฉพาะคนที่ปกติมีสิทธิ์ได้เบี้ย)
      const _dcfg = cfg.diligence || {};
      const _elig = Number(prof.diligence_amount || 0) > 0 || Number(s.bonus || 0) > 0;   // ปกติมีเบี้ย/โบนัสให้ตัด
      let _dilNote = '';
      if (_elig && Number(comp.diligence) === 0 && Number(comp.bonus) === 0) {
        if (stats.dil_off) _dilNote = 'ผจก.ปิดเบี้ยวินัยรอบนี้';
        else if (stats.below_min) _dilNote = 'วันทำงาน ' + days_worked + ' < เกณฑ์ขั้นต่ำ ' + minWorkDays + ' วัน — ไม่ได้เบี้ยวินัย';
        else if (_dcfg.require_no_absent && Number(stats.absent_count || 0) > 0) _dilNote = 'มีขาดงาน ' + stats.absent_count + ' วัน — ไม่ได้เบี้ยวินัย';
        else if (Number(stats.late_count || 0) > Number(_dcfg.allow_late_count || 0)) _dilNote = 'สายเกินเกณฑ์ (' + stats.late_count + ' ครั้ง / ได้ไม่เกิน ' + Number(_dcfg.allow_late_count || 0) + ') — ไม่ได้เบี้ยวินัย';
      }
      dilNoteBy[e.emp_id] = _dilNote;
      items.push({
        run_id: run.id, emp_id: e.emp_id, emp_name: e.name, branch_id: e.branch_id || '', branch_name: brName[e.branch_id] || '',
        wage_type: prof.wage_type || 'monthly',
        days_override: hrDays,   // ★ เก็บเฉพาะค่าที่ HR แก้เอง (ไม่คัดลอกค่า ผจก.)
        base_pay: comp.base_pay, days_worked: comp.days_worked, ot_hours: comp.ot_hours, ot_pay: comp.ot_pay,
        position_allowance: comp.position_allowance, diligence: comp.diligence, bonus: comp.bonus,
        additions, gross: comp.gross, sso: comp.sso, welfare: comp.welfare, advance_deduct: comp.advance_deduct, deductions,
        total_deduct: comp.total_deduct, net: comp.net,
        bank_name: e.bank_name || null, bank_account: e.bank_account || null, email: e.email || null,
        note: ex.note || null, updated_at: new Date().toISOString(),
      });
      if (_hasOtCol) items[items.length - 1].ot_override = hrOT;
    }
    if (!finalized && items.length) {
      let { error } = await sb().from('payroll_items').upsert(items, { onConflict: 'run_id,emp_id' });
      if (error && /ot_override/.test(String(error.message || ''))) {   // ยังไม่ได้รัน SQL เพิ่มคอลัมน์ → บันทึกแบบเดิม
        items.forEach(x => { delete x.ot_override; });
        ({ error } = await sb().from('payroll_items').upsert(items, { onConflict: 'run_id,emp_id' }));
      }
      if (error) throw error;
      // ★ ลบ "แถวผี": รายการเก่าของคนที่ไม่อยู่ในรอบนี้แล้ว (เช่น เปลี่ยน emp_id ตอนย้ายสาขา) — กันค่าเก่าค้างมาโชว์
      try {
        const keepIds = items.map(x => String(x.emp_id).replace(/[^a-zA-Z0-9_-]/g, ''));
        if (keepIds.length) await sb().from('payroll_items').delete().eq('run_id', run.id).not('emp_id', 'in', '(' + keepIds.join(',') + ')');
      } catch (_e) { /* ข้าม ถ้าลบไม่ได้ก็ไม่เป็นไร */ }
    }
    // ดึงกลับมาเพื่อให้มี id ครบ (ฝั่งหน้าเว็บใช้ id ตอนแก้รายการเพิ่ม/หัก)
    const { data: finalItems } = await sb().from('payroll_items').select('*').eq('run_id', run.id).order('emp_id');
    // ---- YTD: ยอดสะสมทั้งปี (จากรอบที่ปิดแล้วในปีปฏิทินเดียวกัน) ----
    const year = String(cyc.end).slice(0, 4);
    const ytdEarn = {}, ytdSso = {}, ytdWel = {};
    try {
      const { data: finRuns } = await sb().from('payroll_runs').select('id')
        .eq('status', 'finalized').gte('period_start', year + '-01-01').lte('period_start', year + '-12-31');
      const finIds = (finRuns || []).map(r => r.id);
      if (finIds.length) {
        const { data: finIt } = await sb().from('payroll_items').select('emp_id,gross,sso,welfare').in('run_id', finIds);
        (finIt || []).forEach(x => { ytdEarn[x.emp_id] = (ytdEarn[x.emp_id] || 0) + Number(x.gross || 0); ytdSso[x.emp_id] = (ytdSso[x.emp_id] || 0) + Number(x.sso || 0); ytdWel[x.emp_id] = (ytdWel[x.emp_id] || 0) + Number(x.welfare || 0); });
      }
    } catch (_e) { /* ไม่มีรอบเก่า ก็ข้าม */ }
    const addCur = finalized ? 0 : 1;   // รอบนี้ยังไม่ปิด → บวกยอดรอบนี้เข้าไปด้วย (ถ้าปิดแล้ว อยู่ในผลรวมข้างบนแล้ว)
    // ★ รีเฟรช "อีเมล + บัญชีธนาคาร" จากข้อมูลพนักงานปัจจุบันเสมอ (เป็นข้อมูลติดต่อ/โอน ไม่ใช่ยอดเงินที่ตรึง)
    //   กันเคส: รอบถูกปิดก่อนพนักงานกรอกอีเมล → payroll_items.email ค้างว่าง → ส่งสลิปไม่ได้ทั้งที่กรอกแล้ว
    const _empInfo = {}; (empR.data || []).forEach(e => { _empInfo[e.emp_id] = e; });
    // ★ วันควบกะต่อคน = จัดเวร ≥2 กะ (หรือลงเวลา ≥2 กะ) ในวันเดียว "และมาทำงานจริง" — ตรงกับหน้ารายงาน
    const _shNm = {}; (shR.data || []).forEach(s => { _shNm[s.shift_id] = s.name || s.shift_id; });
    const _workedDatesPR = {}; (attR.data || []).forEach(a => { if (a.check_in) { (_workedDatesPR[a.emp_id] = _workedDatesPR[a.emp_id] || new Set()).add(a.work_date); } });
    const _shSetPR = {};
    const _addSetPR = (emp, date, sid) => { if (!sid) return; const k = emp + '|' + date; (_shSetPR[k] = _shSetPR[k] || new Set()).add(sid); };
    _schOkPR.forEach(s => _addSetPR(s.emp_id, s.work_date, s.shift_id));   // ★ ไม่รวมเวรเฉพาะกิจที่ไม่มีคนมา (ไม่งั้นนับเป็นควบกะปลอม)
    (attR.data || []).forEach(a => { if (a.check_in) _addSetPR(a.emp_id, a.work_date, a.shift_id); });
    const dualByEmp = {};
    Object.keys(_shSetPR).forEach(k => { if (_shSetPR[k].size >= 2) { const i = k.indexOf('|'); const emp = k.slice(0, i), date = k.slice(i + 1); if (_workedDatesPR[emp] && _workedDatesPR[emp].has(date)) {
      const _h = _dualHrPR[k] || {};
      (dualByEmp[emp] = dualByEmp[emp] || []).push({ date, label: [...(_shSetPR[k])].map(id => _shNm[id] || id).join('/'),
        act_hr: _h.act != null ? _h.act : null, sched_hr: _h.need != null ? _h.need : null, suspect: !!_h.suspect });   // ★ แนบชั่วโมงจริงไว้ให้ HR ตรวจ
    } } });
    Object.values(dualByEmp).forEach(arr => arr.sort((a, b) => a.date < b.date ? -1 : 1));
    const outItems = (finalItems || items).map(it => { const _e = _empInfo[it.emp_id] || {}; return Object.assign({}, it, {
      email: _e.email || it.email || null,
      bank_name: _e.bank_name || it.bank_name || null,
      bank_account: _e.bank_account || it.bank_account || null,
      dual_days: (dualByEmp[it.emp_id] || []).length,
      dual_dates: dualByEmp[it.emp_id] || [],
      ytd_earnings: _pr2((ytdEarn[it.emp_id] || 0) + addCur * Number(it.gross || 0)),
      ytd_sso: _pr2((ytdSso[it.emp_id] || 0) + addCur * Number(it.sso || 0)),
      ytd_welfare: _pr2((ytdWel[it.emp_id] || 0) + addCur * Number(it.welfare || 0)),
      ytd_tax: 0,
      delivery: (reviewMap[it.emp_id] && reviewMap[it.emp_id].delivery != null) ? Number(reviewMap[it.emp_id].delivery) : null,   // ค่า Delivery (จาก payroll_review) — โมดัลแก้รายคนใช้
      dil_note: dilNoteBy[it.emp_id] || '',   // เหตุผลตัดเบี้ยวินัย (auto) — โชว์ในช่องหมายเหตุ
      src: srcBy[it.emp_id] || null,          // ★ ที่มาของวัน/OT: att_days/rv_days/hr_days · days_src = att|mgr|hr
      ot_col: _hasOtCol,
      // ★ ธงเตือน: วันที่จัดควบกะแต่ชั่วโมงทำงานจริงไม่ถึงเกณฑ์ — ระบบนับให้ 1 วัน ส่วนเกินเป็น OT · รอ HR ตัดสิน
      dual_warn: dualWarnBy[it.emp_id] || [],
      dual_warn_note: (dualWarnBy[it.emp_id] || []).length
        ? ('จัดควบกะ ' + (dualWarnBy[it.emp_id] || []).length + ' วัน แต่ลงเวลาจริงไม่ถึง 75% ของเวร — ระบบนับให้วันละ 1 วัน ส่วนเกินคิดเป็น OT · '
           + (dualWarnBy[it.emp_id] || []).map(x => x.date.slice(5) + ' ' + x.shifts + ' เวร ' + x.sched_hr + ' ชม. ทำจริง ' + x.act_hr + ' ชม. (' + x.pct + '%)').join(' · ')
           + ' — โปรดตรวจว่าควรจ่ายเพิ่มหรือไม่')
        : '',
    }); });
    // ★ สถานะรอบ สำหรับเตือนบนหน้าจอ
    //   cycle_ended = รอบนี้จบแล้วหรือยัง (ถ้ายัง ตัวเลขเป็นยอดถึงวันนี้เท่านั้น)
    //   prev_open   = รอบก่อนหน้าที่ยังไม่ปิด (เสี่ยงใบเบิกถูกหักซ้ำเมื่อย้อนไปปิดทีหลัง)
    const cycle_ended = String(cyc.end) < today;
    let prev_open = [];
    try {
      const { data: po } = await sb().from('payroll_runs').select('period_start,status')
        .lt('period_start', cyc.start).neq('status', 'finalized')
        .order('period_start', { ascending: false }).limit(3);
      prev_open = (po || []).map(x => String(x.period_start));
    } catch (_e) { /* ไม่มีรอบเก่า ก็ข้าม */ }
    return {
      ok: true,
      run: { id: run.id, period_start: run.period_start, period_end: run.period_end, pay_month: run.pay_month, status: run.status },
      range: { start: cyc.start, end: cyc.end, label: 'รอบ ' + cyc.start + ' ถึง ' + cyc.end },
      cycle_ended, prev_open,
      items: outItems, config: cfg,
    };
  }
  async function hrPayrollItemSave(d) {
    d = d || {};
    if (!d.id) return { ok: false, error: 'ไม่ระบุรายการ' };
    const { data: it } = await sb().from('payroll_items').select('*').eq('id', d.id).maybeSingle();
    if (!it) return { ok: false, error: 'ไม่พบรายการ' };
    const { data: run } = await sb().from('payroll_runs').select('status').eq('id', it.run_id).maybeSingle();
    if (run && run.status === 'finalized') return { ok: false, error: 'รอบนี้ปิดแล้ว แก้ไขไม่ได้' };
    const cfg = await _payrollConfig();
    // บรรทัดอัตโนมัติ (src) = Delivery/ค่ากะ/ผ่อน/น้ำมัน/ซ่อม ฯลฯ — คงไว้ · บรรทัดที่ HR แก้เอง (ไม่มี src) มาจากตัวแก้บรรทัด
    const autoAdds = (Array.isArray(it.additions) ? it.additions : []).filter(a => a.src);
    const autoDeds = (Array.isArray(it.deductions) ? it.deductions : []).filter(a => a.src);
    let additions = Array.isArray(d.additions) ? autoAdds.concat(d.additions) : (Array.isArray(it.additions) ? it.additions : []);
    const deductions = Array.isArray(d.deductions) ? autoDeds.concat(d.deductions) : (Array.isArray(it.deductions) ? it.deductions : []);
    const dedSum = deductions.reduce((s, a) => s + (Number(a.amount) || 0), 0);
    // ★ ช่อง Delivery (รายได้เพิ่ม) — เก็บที่ payroll_review + ใส่บรรทัด "Delivery" ในรายการเพิ่ม
    if (d.delivery !== undefined) {
      additions = additions.filter(a => a.label !== 'Delivery');
      const deliv = (d.delivery === '' || d.delivery == null) ? null : Number(d.delivery);
      if (deliv > 0) additions.push({ label: 'Delivery', amount: _pr2(deliv), src: 'rv' });
      try { const { data: r2 } = await sb().from('payroll_runs').select('period_start').eq('id', it.run_id).maybeSingle(); if (r2) await sb().from('payroll_review').upsert({ period_start: r2.period_start, emp_id: it.emp_id, delivery: deliv, updated_at: new Date().toISOString() }, { onConflict: 'period_start,emp_id' }); } catch (_e) {}
    }
    const addSum = additions.reduce((s, a) => s + (Number(a.amount) || 0), 0);

    // ★ แก้ "วันทำงาน" รายคน (override) — กรณีเพิ่งเริ่มใช้ระบบ ข้อมูลลงเวลายังไม่ครบ
    //   ว่าง/null = ใช้ตามลงเวลา (คงฐานเดิม) · กรอกตัวเลข = คิดฐานใหม่ = วัน × อัตรา (เฉพาะรายวัน) และคิด ปกส.ใหม่
    let base_pay = Number(it.base_pay), days_worked = Number(it.days_worked), sso = Number(it.sso), welfare = Number(it.welfare || 0);
    // ★ 21 ก.ย. 69 — HR แก้ OT เองได้ (ทับค่าที่ ผจก. สรุป) · ว่าง = ใช้ตาม ผจก./ลงเวลา · ต้องรัน SQL เพิ่มคอลัมน์ก่อน
    let otUpd = null;
    if (d.ot_override !== undefined) {
      const ov = (d.ot_override === '' || d.ot_override == null) ? null : Number(d.ot_override);
      if (ov != null && (isNaN(ov) || ov < 0)) return { ok: false, error: 'ชั่วโมง OT ไม่ถูกต้อง' };
      if (!Object.prototype.hasOwnProperty.call(it, 'ot_override')) {
        if (ov != null) return { ok: false, error: 'ยังแก้ OT ไม่ได้ — ต้องรัน SQL payroll-hr-override-2569-09-21.sql ก่อน' };
      } else otUpd = { ot_override: ov };
    }
    let days_override = it.days_override != null ? Number(it.days_override) : null;
    if (d.days_override !== undefined) {
      days_override = (d.days_override === '' || d.days_override == null) ? null : Number(d.days_override);
      if (days_override != null && (it.wage_type || 'daily') === 'daily') {
        const { data: prof } = await sb().from('payroll_profiles').select('base_rate,sso_enabled,welfare_enabled').eq('emp_id', it.emp_id).maybeSingle();
        const globalDaily = Number((cfg.wage && cfg.wage.daily_rate) || 0);
        const rate = (prof && prof.base_rate != null && Number(prof.base_rate) > 0) ? Number(prof.base_rate) : globalDaily;
        days_worked = days_override;
        base_pay = _pr2(days_worked * rate);
        // คิดประกันสังคมใหม่จากฐานใหม่
        sso = 0;
        if ((!prof || prof.sso_enabled !== false) && cfg.sso && cfg.sso.enabled !== false && base_pay > 0) {
          const w = Math.max(Number(cfg.sso.wage_min || 0), Math.min(Number(cfg.sso.wage_max || 1e12), base_pay));
          sso = Math.min(Number(cfg.sso.cap || 1e12), _pr2(w * Number(cfg.sso.rate || 5) / 100));
        }
        // ★ 17 ก.ย. 69 — คิดกองทุนสงเคราะห์ลูกจ้างใหม่จากฐานใหม่ด้วย (เดิมค้างค่าเก่าไว้)
        welfare = 0;
        const wc2 = cfg.welfare || {};
        if ((!prof || prof.welfare_enabled !== false) && wc2.enabled === true && base_pay > 0) {
          const lo2 = Number(wc2.wage_min || 0), hi2 = Number(wc2.wage_max || 0);
          let wb = base_pay;
          if (lo2 > 0) wb = Math.max(lo2, wb);
          if (hi2 > 0) wb = Math.min(hi2, wb);
          welfare = _pr2(wb * Number(wc2.rate || 0) / 100);
          if (Number(wc2.cap || 0) > 0) welfare = Math.min(Number(wc2.cap), welfare);
        }
      } else if (days_override != null) {
        days_worked = days_override;   // รายเดือน: บันทึกวันไว้ให้ตรง แต่ฐานคงเดิม
      }
    }

    const gross = _pr2(base_pay + Number(it.ot_pay) + Number(it.position_allowance) + Number(it.diligence) + Number(it.bonus) + addSum);
    const total_deduct = _pr2(sso + welfare + Number(it.advance_deduct) + dedSum);
    const rt = Number((cfg.rounding && cfg.rounding.net_round_to) || 1) || 1;
    const net = Math.round((gross - total_deduct) / rt) * rt;
    const upd = { additions, deductions, base_pay, days_worked, days_override, sso, welfare, gross, total_deduct, net, note: d.note != null ? d.note : it.note, edited_by: 'สำนักงาน (HR)', updated_at: new Date().toISOString() };
    if (otUpd) Object.assign(upd, otUpd);
    // เวลาที่ HR แก้วัน/OT ล่าสุด — ใช้เตือนถ้า ผจก. ไปแก้หน้าตรวจทีหลัง
    const _hrChanged = (d.days_override !== undefined && days_override !== (it.days_override != null ? Number(it.days_override) : null))
      || (otUpd && otUpd.ot_override !== (it.ot_override != null ? Number(it.ot_override) : null));
    if (_hrChanged && Object.prototype.hasOwnProperty.call(it, 'hr_edit_at')) upd.hr_edit_at = new Date().toISOString();
    const { error } = await sb().from('payroll_items').update(upd).eq('id', d.id);
    if (error) throw error;
    return { ok: true, base_pay, days_worked, sso, welfare, gross, total_deduct, net };
  }
  // ---- Backfill ลงเวลาย้อนหลัง (กรณีเพิ่งเริ่มใช้ระบบ) ----
  //   นับ "มาปกติ" late_min=0 status=CLOSED source=backfill · ไม่ทับแถวจริง (ignoreDuplicates)
  async function _backfillBuild(d) {
    d = d || {};
    if (!d.start || !d.end) return { error: 'ระบุช่วงวันที่' };
    const mode = d.mode === 'manual' ? 'manual' : 'schedule';
    const exist = await fetchPaged(() => sb().from('attendance').select('emp_id,work_date').gte('work_date', d.start).lte('work_date', d.end).order('id'));
    const existSet = new Set((exist || []).map(r => r.emp_id + '|' + r.work_date));
    let candidates = [];
    if (mode === 'schedule') {
      const q = () => { let x = sb().from('schedules').select('emp_id,work_date,shift_id,branch_id,note').gte('work_date', d.start).lte('work_date', d.end).order('id');
        if (d.branch) x = x.eq('branch_id', d.branch);
        return x; };
      const sch = await fetchPaged(q);
      // ★ 20 ก.ย. 69 — ไม่เติมเวลาย้อนหลังให้ "เวรเพิ่มเข้ากะเฉพาะกิจ" ที่ไม่มีการลงเวลา
      //   เวรพวกนี้เกิดจากหัวหน้าผลัดกดเพิ่มคนเพื่อมอบงาน ไม่ใช่เวรที่ HR จัด → ไม่ควรสร้างใบลงเวลาปลอม
      candidates = (sch || []).filter(s => s.note !== ADHOC_SCHED_NOTE || existSet.has(s.emp_id + '|' + s.work_date))
        .map(s => ({ emp_id: s.emp_id, work_date: s.work_date, shift_id: s.shift_id, branch_id: s.branch_id }));
    } else {
      const emps = Array.isArray(d.emps) ? d.emps : [];
      const dates = Array.isArray(d.dates) ? d.dates.filter(x => /^\d{4}-\d{2}-\d{2}$/.test(x)) : [];
      if (!emps.length || !dates.length) return { error: 'เลือกพนักงานและวันที่อย่างน้อยอย่างละ 1' };
      const { data: empRows } = await sb().from('employees').select('emp_id,branch_id,default_shift').in('emp_id', emps);
      const em = {}; (empRows || []).forEach(e => em[e.emp_id] = e);
      emps.forEach(id => dates.forEach(dt => {
        const e = em[id] || {};
        candidates.push({ emp_id: id, work_date: dt, shift_id: d.shift_id || e.default_shift || null, branch_id: d.branch || e.branch_id || null });
      }));
    }
    const rows = []; let skipped = 0;
    for (const c of candidates) {
      if (!c.emp_id || !c.work_date) continue;
      if (existSet.has(c.emp_id + '|' + c.work_date)) { skipped++; continue; }
      rows.push({
        emp_id: c.emp_id, work_date: c.work_date, shift_id: c.shift_id || null, branch_id: c.branch_id || null,
        check_in: c.work_date + 'T00:00:00+07:00', check_out: c.work_date + 'T00:00:00+07:00',
        late_min: 0, ot_hours: 0, status: 'CLOSED', source: 'backfill', day_note: 'HR เติมย้อนหลัง',
      });
    }
    return { rows, skipped };
  }
  async function hrBackfillPreview(d) {
    const b = await _backfillBuild(d);
    if (b.error) return { ok: false, error: b.error };
    const byEmp = {}; b.rows.forEach(r => byEmp[r.emp_id] = (byEmp[r.emp_id] || 0) + 1);
    return { ok: true, to_create: b.rows.length, skipped: b.skipped, employees: Object.keys(byEmp).length, sample: b.rows.slice(0, 10).map(r => ({ emp_id: r.emp_id, work_date: r.work_date, shift_id: r.shift_id })) };
  }
  async function hrBackfillApply(d) {
    const b = await _backfillBuild(d);
    if (b.error) return { ok: false, error: b.error };
    if (!b.rows.length) return { ok: true, created: 0, skipped: b.skipped, note: 'ไม่มีวันใหม่ให้เติม (มีข้อมูลครบแล้ว)' };
    // ignoreDuplicates = ไม่ทับแถวสแกนจริงเด็ดขาด
    const { error } = await sb().from('attendance').upsert(b.rows, { onConflict: 'emp_id,work_date', ignoreDuplicates: true });
    if (error) throw error;
    await logAct('เติมวันทำงานย้อนหลัง (backfill)', null, b.rows.length + ' แถว');
    return { ok: true, created: b.rows.length, skipped: b.skipped };
  }

  async function hrPayrollFinalize(p) {
    p = p || {};
    const which = (p.which != null && p.which !== '') ? p.which : 'current';   // รองรับ offset ตัวเลข (ย้อนหลังหลายรอบ)
    const cyc = cycleRange(cycleBack(which));
    const { data: run } = await sb().from('payroll_runs').select('*').eq('period_start', cyc.start).maybeSingle();
    if (!run) return { ok: false, error: 'ยังไม่มีรอบนี้ — กดคำนวณก่อน' };
    if (run.status === 'finalized') return { ok: true, already: true };
    const runMonth = cyc.end.slice(0, 7);
    const carry = String(cyc.start) <= bkkToday();   // ★ ให้ตรงกับ hrPayrollRun (เดิมเทียบเดือนผิด หลังวันที่ 20 ไม่ตกทอดเลย)
    try {
      // ★ แก้ 15 ก.ย. 69 — เดิมตี deducted=true จาก query ใหม่ทั้งหมด ไม่ได้ดูว่าสลิปหักไปจริงเท่าไร
      //   ถ้า ผจก. ใส่ advance_override = 0 (ตกลงเลื่อนไปหักเดือนหน้า) หนี้ก้อนนั้นจะถูกล้างทิ้งฟรี ๆ
      //   ตอนนี้: ตัดยอดหักจริงจาก payroll_items ของรอบนี้ แล้วหักได้ไม่เกินยอดนั้น
      // ★ 1 พ.ย. 69 — แก้หักเงินเบิกซ้ำสองรอบ
      //   บั๊กเดิม: _paidCap เป็นยอดหักรวม "ทั้งบริษัท" แต่เอาไปครอบลูปที่ไล่ใบเบิกของทุกคนรวมกัน
      //   และ query ไม่มี order by → ลำดับแถวไม่แน่นอน
      //   ถ้ามีใครสักคนถูกปรับยอดหักลง (advance_override) หรือมีใบเบิกแต่ไม่มีสลิปในรอบนั้น
      //   ยอดรวมจะน้อยกว่าใบที่ถึงกำหนด → ใบท้ายแถวไม่ถูกตีธง ทั้งที่สลิปของเจ้าตัวหักไปแล้ว
      //   → รอบถัดไปโดนหักอีกครั้ง (เคสจริง: 0874787 หัก 600 รอบ ก.ย. แล้วโดนหักซ้ำรอบ ต.ค.)
      //   ใหม่: คิดเพดานหัก "รายคน" จากสลิปของคนนั้นเอง และเรียงใบเก่าก่อน
      let _capByEmp = null;   // null = อ่านสลิปไม่ได้ → ใช้พฤติกรรมเดิม (หักทุกใบที่ถึงกำหนด)
      try {
        const { data: _pi } = await sb().from('payroll_items').select('emp_id,advance_deduct').eq('run_id', run.id);
        _capByEmp = {};
        (_pi || []).forEach(x => { _capByEmp[x.emp_id] = (_capByEmp[x.emp_id] || 0) + (Number(x.advance_deduct) || 0); });
      } catch (_e2) { _capByEmp = null; }
      // 1) หักใบที่ถึงกำหนด (ไม่ถูกเลื่อน) — ทำเครื่องหมาย "หักแล้ว"
      //    ★ เรียงใบเก่าก่อนเสมอ หนี้เก่าสุดจะได้ถูกหักก่อน ไม่ขึ้นกับลำดับที่ฐานข้อมูลคืนมา
      let dueQ = sb().from('advance_requests').select('id,emp_id,amount,approved_amount,cycle_month,created_at')
        .eq('status', 'paid').eq('deducted', false).or('defer_rounds.is.null,defer_rounds.lte.0')
        .order('cycle_month', { ascending: true }).order('created_at', { ascending: true });
      dueQ = carry ? dueQ.lte('cycle_month', runMonth) : dueQ.eq('cycle_month', runMonth);
      const { data: dueRows } = await dueQ;
      let ids = (dueRows || []).map(r => r.id);
      if (_capByEmp) {
        // เก็บเฉพาะใบที่ยอดสะสม "ของคนนั้น" ยังไม่เกินที่สลิปของคนนั้นหักจริง
        const used = {}; const keep = []; const over = {};
        for (const r of (dueRows || [])) {
          const amt = Number(r.approved_amount != null ? r.approved_amount : r.amount) || 0;
          const cap = Number(_capByEmp[r.emp_id] || 0);
          const u = Number(used[r.emp_id] || 0);
          if (u + amt <= cap + 0.5) { used[r.emp_id] = u + amt; keep.push(r.id); }
          else { over[r.emp_id] = (over[r.emp_id] || 0) + amt; }
        }
        const overEmps = Object.keys(over);
        if (overEmps.length) {
          try { await logAct('เงินเบิกค้างหักข้ามรอบ', null,
            'รอบ ' + cyc.start + ' — ' + overEmps.length + ' คนมีใบเบิกเกินยอดที่สลิปหักจริง ยกไปรอบถัดไป: '
            + overEmps.map(function (e) { return e + ' (' + over[e] + ')'; }).join(', '), 'ระบบเงินเดือน'); } catch (_e3) {}
        }
        ids = keep;
      }
      if (ids.length) await hrAdvanceDeduct({ ids, payroll_ref: run.id, by: 'ระบบเงินเดือน' }, {});
      // 2) ใบที่ยังถูกเลื่อน → ลดตัวนับลง 1 (ปิดรอบนี้ = ผ่านไป 1 รอบ)
      //    ★ กรองรอบด้วย เดิมลดของทุกใบทั้งบริษัททุกครั้งที่ปิดรอบ (รวมตอนเปิด-ปิดซ้ำ)
      const { data: defRows } = await sb().from('advance_requests').select('id,defer_rounds')
        .eq('status', 'paid').eq('deducted', false).gt('defer_rounds', 0).lte('cycle_month', runMonth);
      for (const r of (defRows || [])) { await sb().from('advance_requests').update({ defer_rounds: Math.max(0, Number(r.defer_rounds || 0) - 1) }).eq('id', r.id); }
    } catch (_e) { /* ไม่มีระบบเบิก ก็ข้าม */ }
    try {
      // ★ ผ่อนจ่าย: ล็อกยอดหักของงวดรอบนี้ + ปิดแผนที่หักครบแล้ว
      await sb().from('payroll_installment_charges').update({ finalized: true, updated_at: new Date().toISOString() }).eq('period_start', cyc.start);
      const { data: plans } = await sb().from('payroll_installments').select('*').eq('status', 'active');
      for (const pl of (plans || [])) {
        const { data: chs } = await sb().from('payroll_installment_charges').select('amount').eq('installment_id', pl.id).eq('finalized', true);
        const paid = (chs || []).reduce((s, c) => s + Number(c.amount || 0), 0);
        if (paid >= Number(pl.total_amount) - Number(pl.discount || 0)) await sb().from('payroll_installments').update({ status: 'done', updated_at: new Date().toISOString() }).eq('id', pl.id);
      }
    } catch (_e) { /* ไม่มีระบบผ่อน ก็ข้าม */ }
    try {
      // เบิกค่าน้ำมัน: ทำเครื่องหมาย "หักคืนแล้ว" (อนุมัติ + ยังไม่หัก) · รอบปัจจุบันตกทอดได้ · รอบอนาคตเฉพาะใบของรอบนั้น
      { let fuQ = sb().from('rider_fuel_claims').update({ deducted: true, deducted_at: new Date().toISOString(), payroll_ref: run.id }).eq('status', 'approved').eq('deducted', false);
        fuQ = carry ? fuQ.lte('cycle_month', runMonth) : fuQ.eq('cycle_month', runMonth);
        await fuQ; }
    } catch (_e) { /* ไม่มีระบบน้ำมัน */ }
    try {
      // ★ ค่าเสื้อพนักงาน (นำจ่ายแล้ว): ตีธงว่าหักคืนแล้ว กันหักซ้ำรอบถัดไป
      { let shQ = sb().from('shirt_orders').update({ deducted: true, deducted_at: new Date().toISOString(), payroll_ref: run.id }).eq('status', 'delivered').eq('deducted', false);
        shQ = carry ? shQ.lte('cycle_month', runMonth) : shQ.eq('cycle_month', runMonth);
        await shQ; }
    } catch (_e) { /* ยังไม่ได้รัน shirt_orders.sql */ }
    try {
      // ค่าซ่อมบำรุงรถ: อนุมัติแล้ว → เปลี่ยนเป็น "จ่ายแล้ว" ทันที (จ่ายพร้อมเงินเดือน)
      // ★ ตี paid เฉพาะใบที่อนุมัติภายในรอบนี้และยังไม่ผูกรอบไหน (เดิมตีทุกใบ → ใบที่อนุมัติหลังคำนวณถูกปิดทั้งที่ไม่มีในสลิป)
      await sb().from('rider_claims')
        .update({ status: 'paid', paid_at: new Date().toISOString(), paid_by: 'ระบบเงินเดือน', payout_method: 'payroll', payroll_ref: run.id })
        .eq('status', 'approved').is('payroll_ref', null)
        .gte('reviewed_at', cyc.start + 'T00:00:00+07:00').lte('reviewed_at', cyc.end + 'T23:59:59+07:00');
    } catch (_e) { /* ไม่มีระบบซ่อม */ }
    const { error } = await sb().from('payroll_runs').update({ status: 'finalized', finalized_by: 'สำนักงาน (HR)', finalized_at: new Date().toISOString() }).eq('id', run.id);
    if (error) throw error;
    await logAct('ปิดรอบเงินเดือน', null, 'รอบ ' + run.period_start);
    return { ok: true };
  }
  // ★ เปิดรอบที่ปิดแล้วกลับเป็น "ร่าง" (แก้ไข/ทดสอบ) — คืนการหักเงินเบิกที่ผูกกับรอบนี้
  //   ยกเลิกการหักด้วย payroll_ref = run.id (ย้อนได้ตรงเป๊ะ) · defer_rounds ที่ถูกลดตอนปิดรอบ "ไม่คืนอัตโนมัติ" (เตือนที่ UI)
  async function hrPayrollReopen(p) {
    p = p || {};
    const which = (p.which != null && p.which !== '') ? p.which : 'current';   // รองรับ offset ตัวเลข (ย้อนหลังหลายรอบ)
    const cyc = cycleRange(cycleBack(which));
    const { data: run } = await sb().from('payroll_runs').select('*').eq('period_start', cyc.start).maybeSingle();
    if (!run) return { ok: false, error: 'ยังไม่มีรอบนี้' };
    if (run.status !== 'finalized') return { ok: false, error: 'รอบนี้ยังไม่ได้ปิด (เป็นร่างอยู่แล้ว)' };
    let reverted = 0;
    try {
      const { data: advRows } = await sb().from('advance_requests').select('id').eq('payroll_ref', run.id);
      const ids = (advRows || []).map(r => r.id);
      if (ids.length) {
        const { error: e1 } = await sb().from('advance_requests').update({ deducted: false, deducted_at: null, deducted_by: null, payroll_ref: null }).in('id', ids);
        if (e1) throw e1;
        for (const id of ids) await sb().from('advance_events').insert({ request_id: id, event: 'reopen', actor: 'สำนักงาน (HR)', role: 'hr', note: 'เปิดรอบเงินเดือนใหม่ — ยกเลิกการหักคืน (รอบ ' + run.period_start + ')' });
        reverted = ids.length;
      }
    } catch (_e) { /* ไม่มีระบบเบิก ก็ข้าม */ }
    try {
      // ★ ผ่อนจ่าย: ปลดล็อกงวดรอบนี้ + เปิดแผนที่ปิดไปแล้วกลับมาถ้ายังไม่ครบ
      await sb().from('payroll_installment_charges').update({ finalized: false, updated_at: new Date().toISOString() }).eq('period_start', cyc.start);
      const { data: plans } = await sb().from('payroll_installments').select('*').eq('status', 'done');
      for (const pl of (plans || [])) {
        const { data: chs } = await sb().from('payroll_installment_charges').select('amount').eq('installment_id', pl.id).eq('finalized', true);
        const paid = (chs || []).reduce((s, c) => s + Number(c.amount || 0), 0);
        if (paid < Number(pl.total_amount) - Number(pl.discount || 0)) await sb().from('payroll_installments').update({ status: 'active', updated_at: new Date().toISOString() }).eq('id', pl.id);
      }
    } catch (_e) { /* ไม่มีระบบผ่อน ก็ข้าม */ }
    try {
      // เบิกค่าน้ำมัน: คืนสถานะ "ยังไม่หัก" ที่ผูกกับรอบนี้
      await sb().from('rider_fuel_claims').update({ deducted: false, deducted_at: null, payroll_ref: null }).eq('payroll_ref', run.id);
    } catch (_e) { /* ไม่มีระบบน้ำมัน */ }
    try {
      // ค่าซ่อมบำรุงรถ: คืนสถานะจาก "จ่ายแล้ว" → "อนุมัติแล้ว" ที่ผูกกับรอบนี้
      await sb().from('rider_claims').update({ status: 'approved', paid_at: null, paid_by: null, payroll_ref: null }).eq('payroll_ref', run.id).eq('status', 'paid');
    } catch (_e) { /* ไม่มีระบบซ่อม */ }
    const { error } = await sb().from('payroll_runs').update({ status: 'draft', finalized_by: null, finalized_at: null }).eq('id', run.id);
    if (error) throw error;
    await logAct('เปิดรอบเงินเดือนใหม่', null, 'รอบ ' + run.period_start + ' · คืนใบเบิก ' + reverted + ' ใบ');
    return { ok: true, reverted };
  }
  async function hrPayrollSummary(p) {
    p = p || {};
    const which = (p.which != null && p.which !== '') ? p.which : 'current';   // รองรับ offset ตัวเลข (ย้อนหลังหลายรอบ)
    const cyc = cycleRange(cycleBack(which));
    const { data: run } = await sb().from('payroll_runs').select('*').eq('period_start', cyc.start).maybeSingle();
    if (!run) return { ok: true, run: null, count: 0, total_gross: 0, total_sso: 0, total_advance: 0, total_net: 0, by_branch: [] };
    const { data: items } = await sb().from('payroll_items').select('*').eq('run_id', run.id);
    const rows = items || [];
    const byBr = {};
    rows.forEach(r => { const b = byBr[r.branch_id] || (byBr[r.branch_id] = { branch_id: r.branch_id, branch_name: r.branch_name || r.branch_id || '—', count: 0, net: 0, gross: 0, sso: 0 }); b.count++; b.net += Number(r.net || 0); b.gross += Number(r.gross || 0); b.sso += Number(r.sso || 0); });
    return {
      ok: true, run: { id: run.id, period_start: run.period_start, pay_month: run.pay_month, status: run.status }, count: rows.length,
      total_gross: rows.reduce((s, r) => s + Number(r.gross || 0), 0),
      total_sso: rows.reduce((s, r) => s + Number(r.sso || 0), 0),
      total_advance: rows.reduce((s, r) => s + Number(r.advance_deduct || 0), 0),
      total_net: rows.reduce((s, r) => s + Number(r.net || 0), 0),
      by_branch: Object.values(byBr),
    };
  }

  // ============================================================
  // ★ 21 ต.ค. 69 — วิเคราะห์ Audit สินค้า + สินค้าตัดจ่าย (เฟส 1)
  //
  // รองรับ 2 รายงานจาก CP ALL
  //   RLR8803  รายงาน Audit ราย SKU      (xlsx/csv · ราคาขายรวมภาษี)
  //   RT040037 รายละเอียดค่าใช้จ่าย       (PDF  · ต้นทุน ไม่รวมภาษี)
  //
  // 1 สาขา + 1 ประเภท + 1 เดือน = 1 ใบอัปโหลด  (อัปซ้ำ = ทับของเดิม)
  // สรุปทุกตัวคำนวณด้วย RPC ฝั่งฐานข้อมูล — เลี่ยงเพดาน 1000 แถวของ PostgREST
  // ต้องรัน supabase/stock_analysis_setup.sql ก่อน ไม่งั้นทุก action คืน error ที่อ่านรู้เรื่อง
  // ============================================================
  let _stockReady = null;
  async function stockReady() {
    if (_stockReady !== null) return _stockReady;
    const r = await sb().from('stock_uploads').select('id').limit(1);
    _stockReady = !r.error;
    if (r.error) console.warn('[วิเคราะห์สต็อก] ยังไม่มีตาราง — ต้องรัน stock_analysis_setup.sql ก่อน', r.error.message);
    return _stockReady;
  }
  const STOCK_NOTREADY = { ok: false, error: 'ยังไม่ได้ติดตั้งตารางวิเคราะห์สต็อก — ให้รันไฟล์ stock_analysis_setup.sql ใน Supabase ก่อน' };

  async function hrStockUploads(branch, kind) {
    if (!(await stockReady())) return STOCK_NOTREADY;
    let q = sb().from('stock_uploads').select('*').order('period_ym', { ascending: false }).order('kind');
    if (branch) q = q.eq('branch_id', branch);
    if (kind) q = q.eq('kind', kind);
    const { data, error } = await q.limit(400);
    if (error) throw error;
    return { ok: true, rows: data || [] };
  }

  // p = { branch_id, branch_name, kind, period_ym, report_code, filename, rows:[...], totals:{} }
  async function hrStockSave(p) {
    if (!(await stockReady())) return STOCK_NOTREADY;
    const kind = String(p.kind || '');
    if (kind !== 'audit' && kind !== 'writeoff') return { ok: false, error: 'ประเภทรายงานไม่ถูกต้อง' };
    const branch = String(p.branch_id || '').trim();
    const period = String(p.period_ym || '').trim();
    if (!branch) return { ok: false, error: 'ไม่พบรหัสสาขา' };
    if (!/^\d{4}-\d{2}$/.test(period)) return { ok: false, error: 'เดือนไม่ถูกต้อง (ต้องเป็น YYYY-MM)' };
    const rows = Array.isArray(p.rows) ? p.rows : [];
    if (!rows.length) return { ok: false, error: 'ไม่พบรายการในไฟล์ — อาจเป็นไฟล์คนละรูปแบบ' };

    // ทับของเดิมเดือนเดียวกัน (items ลบตาม cascade)
    const { data: old } = await sb().from('stock_uploads').select('id')
      .eq('branch_id', branch).eq('kind', kind).eq('period_ym', period).maybeSingle();
    let replaced = false;
    if (old && old.id) { await sb().from('stock_uploads').delete().eq('id', old.id); replaced = true; }

    const { data: up, error: eUp } = await sb().from('stock_uploads').insert({
      branch_id: branch, branch_name: p.branch_name || null, kind, period_ym: period,
      report_code: p.report_code || null, filename: p.filename || null,
      row_count: rows.length, totals: p.totals || {}, note: p.note || null,
      uploaded_by: p.actor || p.emp_id || 'HR',
    }).select('id').single();
    if (eUp) throw eUp;

    const tbl = kind === 'audit' ? 'stock_audit_items' : 'stock_writeoff_items';
    const mk = kind === 'audit'
      ? (r) => ({
          upload_id: up.id, branch_id: branch, period_ym: period,
          pma: String(r.pma || r.sku || '').slice(0, 2), sku: String(r.sku || ''),
          name: r.name || null, qty: Number(r.qty) || 0, amount: Number(r.amount) || 0,
          cost_qty: Number(r.cost_qty) || 0, cost_amount: Number(r.cost_amount) || 0,
        })
      : (r) => ({
          upload_id: up.id, branch_id: branch, period_ym: period,
          section: r.section || null, pma: String(r.sku || '').slice(0, 2), sku: String(r.sku || ''),
          name: r.name || null, pack_size: r.pack_size || null,
          qty: Number(r.qty) || 0, unit_price: Number(r.unit_price) || 0, amount: Number(r.amount) || 0,
        });

    const CH = 500; let saved = 0;
    for (let i = 0; i < rows.length; i += CH) {
      const chunk = rows.slice(i, i + CH).map(mk).filter(x => x.sku);
      if (!chunk.length) continue;
      const { error } = await sb().from(tbl).insert(chunk);
      if (error) {   // ล้มกลางคัน → ลบใบทิ้งทั้งใบ ไม่ปล่อยข้อมูลครึ่ง ๆ ไว้
        await sb().from('stock_uploads').delete().eq('id', up.id);
        throw error;
      }
      saved += chunk.length;
    }

    // คู่ "คีย์ผิดตัว" ที่ฝั่งเบราว์เซอร์ตรวจไว้แล้ว (เฉพาะไฟล์ Audit)
    let pairs = 0;
    if (kind === 'audit' && Array.isArray(p.pairs) && p.pairs.length) {
      const pr = p.pairs.slice(0, 2000).map(x => ({
        upload_id: up.id, branch_id: branch, period_ym: period,
        pma: String(x.pma || '').slice(0, 2),
        pair_kind: (x.pair_kind === 'unit' ? 'unit' : 'variant'),
        short_sku: String(x.short_sku || ''), short_name: x.short_name || null,
        short_qty: Number(x.short_qty) || 0, short_amt: Number(x.short_amt) || 0,
        over_sku: String(x.over_sku || ''), over_name: x.over_name || null,
        over_qty: Number(x.over_qty) || 0, over_amt: Number(x.over_amt) || 0,
        ratio: Number(x.ratio) || 0, similarity: Number(x.similarity) || 0,
        net_amt: (Number(x.short_amt) || 0) + (Number(x.over_amt) || 0),
      })).filter(x => x.short_sku && x.over_sku);
      for (let i = 0; i < pr.length; i += CH) {
        // คู่คีย์ผิดตัวเก็บไม่ได้ไม่ใช่เรื่องคอขาดบาดตาย — ข้อมูลหลักบันทึกไปแล้ว
        const { error } = await sb().from('stock_swap_pairs').insert(pr.slice(i, i + CH));
        if (error) { console.warn('[วิเคราะห์สต็อก] เก็บคู่คีย์ผิดตัวไม่สำเร็จ', error.message); break; }
        pairs += Math.min(CH, pr.length - i);
      }
    }
    await logAct('stock_upload', null,
      (kind === 'audit' ? 'Audit' : 'ตัดจ่าย') + ' ' + branch + ' ' + period + ' · ' + saved + ' รายการ' + (replaced ? ' (ทับของเดิม)' : ''),
      p.actor || 'HR');
    return { ok: true, id: up.id, saved, pairs, replaced };
  }

  async function hrStockSwap(branch, from, to, pairKind) {
    if (!(await stockReady())) return STOCK_NOTREADY;
    const [tr, ls] = await Promise.all([
      sb().rpc('stock_swap_trend', { p_branch: branch || null, p_from: from || null, p_to: to || null, p_limit: 24 }),
      sb().rpc('stock_swap_list', {
        p_branch: branch || null, p_from: from || null, p_to: to || null,
        p_kind: pairKind || null, p_limit: 300,
      }),
    ]);
    if (tr.error) throw tr.error;
    if (ls.error) throw ls.error;
    return { ok: true, trend: tr.data || [], rows: ls.data || [] };
  }

  async function hrStockUploadDel(id, p) {
    if (!(await stockReady())) return STOCK_NOTREADY;
    if (!id) return { ok: false, error: 'ไม่พบใบอัปโหลด' };
    const { data: up } = await sb().from('stock_uploads').select('branch_id,kind,period_ym').eq('id', id).maybeSingle();
    const { error } = await sb().from('stock_uploads').delete().eq('id', id);
    if (error) throw error;
    if (up) await logAct('stock_upload_del', null, (up.kind === 'audit' ? 'Audit' : 'ตัดจ่าย') + ' ' + up.branch_id + ' ' + up.period_ym, (p && p.actor) || 'HR');
    return { ok: true };
  }

  // ภาพรวมหน้าเดียว — เรียก RPC 4 ตัวพร้อมกัน
  async function hrStockSummary(branch, from, to) {
    if (!(await stockReady())) return STOCK_NOTREADY;
    const b = branch || null, f = from || null, t = to || null;
    const [aT, wT, pma, risk, swap] = await Promise.all([
      sb().rpc('stock_audit_trend',    { p_branch: b, p_from: f, p_to: t, p_limit: 24 }),
      sb().rpc('stock_writeoff_trend', { p_branch: b, p_from: f, p_to: t, p_limit: 24 }),
      sb().rpc('stock_audit_pma',      { p_branch: b, p_from: f, p_to: t }),
      sb().rpc('stock_risk_summary',   { p_branch: b, p_from: f, p_to: t }),
      sb().rpc('stock_swap_trend',     { p_branch: b, p_from: f, p_to: t, p_limit: 24 }),
    ]);
    const bad = [aT, wT, pma, risk, swap].find(x => x.error);
    if (bad) throw bad.error;
    return { ok: true, audit_trend: aT.data || [], wo_trend: wT.data || [],
             pma: pma.data || [], risk: risk.data || [], swap_trend: swap.data || [] };
  }

  async function hrStockChronic(branch, from, to, minMonths) {
    if (!(await stockReady())) return STOCK_NOTREADY;
    const { data, error } = await sb().rpc('stock_audit_chronic', {
      p_branch: branch || null, p_from: from || null, p_to: to || null,
      p_min_months: Number(minMonths) || 2, p_limit: 300,
    });
    if (error) throw error;
    return { ok: true, rows: data || [] };
  }

  async function hrStockWoTop(branch, from, to, section) {
    if (!(await stockReady())) return STOCK_NOTREADY;
    const { data, error } = await sb().rpc('stock_writeoff_top', {
      p_branch: branch || null, p_from: from || null, p_to: to || null,
      p_section: section || null, p_limit: 60,
    });
    if (error) throw error;
    return { ok: true, rows: data || [] };
  }

  // ★ 19 พ.ย. 69 — เทียบ "เงินที่หายไป" ข้ามสาขาในหน้าเดียว
  //   ของเดิมดูได้ทีละสาขา จึงไม่มีใครเห็นว่า 2 สาขาไม่เคยอัปไฟล์เลยสักเดือน
  //   และตัวเลขบาทดิบเทียบข้ามสาขาไม่ได้ (ขนาดร้านต่างกัน) จึงคิด % ของยอดขายให้ด้วย
  //   แยก "วัสดุสิ้นเปลือง" ออกจาก "เสื่อมคุณภาพ" เพราะคนละสาเหตุคนละวิธีแก้:
  //     เสื่อมคุณภาพ = สั่งเกิน/ขายไม่ทัน → แก้ที่การสั่งและ FIFO
  //     วัสดุสิ้นเปลือง = ถุง/หลอด/น้ำยา → แก้ที่วิธีใช้และการเบิก ไม่เกี่ยวกับการสั่งของ
  const STK_SEC = { 'เสื่อมคุณภาพ-สาขา': 'spoil', 'เสื่อมคุณภาพ-คลัง': 'dc',
                    'วัสดุสิ้นเปลือง': 'consume', 'ชดเชยคืน': 'credit' };
  const r2 = v => (v == null || !isFinite(v)) ? null : Math.round(v * 100) / 100;
  async function hrStockBranchCompare(p) {
    p = p || {};
    if (!(await stockReady())) return STOCK_NOTREADY;
    const from = String(p.from || ''), to = String(p.to || '');
    const qWo = () => { let x = sb().from('stock_writeoff_items').select('branch_id,period_ym,section,amount').order('id');
      if (from) x = x.gte('period_ym', from); if (to) x = x.lte('period_ym', to); return x; };
    const qUp = () => { let x = sb().from('stock_uploads').select('branch_id,kind,period_ym,row_count').order('period_ym');
      if (from) x = x.gte('period_ym', from); if (to) x = x.lte('period_ym', to); return x; };
    // ตาราง branches ไม่มีคอลัมน์ active (เช็กกับของจริงแล้ว) — อย่าใส่เพิ่ม ไม่งั้น PostgREST ตอบ error แล้วได้สาขาว่าง
    const [wo, ups, brR] = await Promise.all([ fetchPaged(qWo), fetchPaged(qUp), sb().from('branches').select('branch_id,name') ]);
    // ยอดขายรายเดือน — ใช้ทำตัวหารให้เทียบข้ามสาขาได้
    const qS = () => { let x = sb().from('sales_daily').select('branch_id,sale_date,shift,sales_total').order('id');
      if (from) x = x.gte('sale_date', from + '-01'); if (to) x = x.lte('sale_date', to + '-31'); return x; };
    let sales = []; try { sales = await fetchPaged(qS); } catch (e) { sales = []; }
    const saleBy = {};
    sales.forEach(r => { if (r.shift !== 'สิ้นวัน') return;          // ใช้แถวสรุปสิ้นวันเท่านั้น กันนับซ้ำกับรายผลัด
      const k = r.branch_id + '|' + String(r.sale_date).slice(0, 7);
      saleBy[k] = (saleBy[k] || 0) + (+r.sales_total || 0); });

    const months = [...new Set(wo.map(x => x.period_ym).concat(ups.map(x => x.period_ym)))].filter(Boolean).sort();
    const brs = (brR.data || []);
    const upBy = {}; ups.forEach(u => { (upBy[u.branch_id + '|' + u.period_ym] = upBy[u.branch_id + '|' + u.period_ym] || {})[u.kind] = (+u.row_count || 0); });
    const cell = {};
    wo.forEach(x => { const k = x.branch_id + '|' + x.period_ym;
      const c = cell[k] || (cell[k] = { total: 0, spoil: 0, dc: 0, consume: 0, credit: 0 });
      c.total += (+x.amount || 0);
      const s = STK_SEC[x.section]; if (s) c[s] += (+x.amount || 0); });

    const rows = brs.map(b => {
      const per = months.map(m => {
        const k = b.branch_id + '|' + m, c = cell[k], u = upBy[k];
        const sale = saleBy[k] || 0;
        return { period: m, has_file: !!u, wo_rows: (u && u.writeoff) || 0, audit_rows: (u && u.audit) || 0,
          total: c ? r2(c.total) : null, spoil: c ? r2(c.spoil) : null, consume: c ? r2(c.consume) : null,
          sale: sale ? r2(sale) : null, pct: (c && sale > 0) ? r2(c.total / sale * 100) : null };
      });
      const got = per.filter(x => x.total != null);
      const first = got[0], last = got[got.length - 1];
      return { branch_id: b.branch_id, branch_name: b.name || b.branch_id, months: per,
        months_with_data: got.length, months_missing: per.filter(x => !x.has_file).map(x => x.period),
        total: r2(got.reduce((s, x) => s + x.total, 0)),
        spoil: r2(got.reduce((s, x) => s + (x.spoil || 0), 0)),
        consume: r2(got.reduce((s, x) => s + (x.consume || 0), 0)),
        avg_pct: (() => { const a = got.filter(x => x.pct != null); return a.length ? r2(a.reduce((s, x) => s + x.pct, 0) / a.length) : null; })(),
        trend_pct: (first && last && got.length >= 2 && first.total > 0) ? r2((last.total - first.total) / first.total * 100) : null };
    });
    const tot = {};
    months.forEach(m => { const g = rows.map(r => (r.months.find(x => x.period === m) || {}).total).filter(v => v != null);
      tot[m] = g.length ? r2(g.reduce((a, b2) => a + b2, 0)) : null; });
    return { ok: true, from, to, months, rows, month_total: tot,
      grand: r2(rows.reduce((s, r) => s + r.total, 0)),
      no_data: rows.filter(r => r.months_with_data === 0).map(r => r.branch_name) };
  }

  // รายการสินค้าในกลุ่ม PMA (กดจากตารางอันดับกลุ่ม) — pma ว่าง = ทุกกลุ่ม
  async function hrStockPmaItems(branch, from, to, pma, limit, risk) {
    if (!(await stockReady())) return STOCK_NOTREADY;
    const { data, error } = await sb().rpc('stock_pma_items', {
      p_branch: branch || null, p_from: from || null, p_to: to || null,
      p_pma: pma || null, p_limit: Math.min(Number(limit) || 300, 500),
      p_risk: risk || null,
    });
    if (error) {
      if (/function .*does not exist|could not find the function/i.test(error.message || ''))
        return { ok: false, error: 'ยังไม่ได้อัปเดตฟังก์ชันสำหรับกดดูรายละเอียด — ให้รันไฟล์ stock_drill_setup.sql ใน Supabase ก่อน' };
      throw error;
    }
    return { ok: true, rows: data || [] };
  }

  // เทียบ 2 เดือนระดับรายสินค้า
  async function hrStockMonthDiff(branch, a, b) {
    if (!(await stockReady())) return STOCK_NOTREADY;
    if (!a || !b) return { ok: false, error: 'ต้องเลือกเดือนที่จะเทียบทั้ง 2 เดือน' };
    if (a === b) return { ok: false, error: 'เลือกคนละเดือนจึงจะเทียบได้' };
    const { data, error } = await sb().rpc('stock_month_diff', {
      p_branch: branch || null, p_a: a, p_b: b, p_limit: 150,
    });
    if (error) throw error;
    return { ok: true, rows: data || [] };
  }

  // ============================================================
  // ★ 22 ต.ค. 69 — เฟส 2: บทวิเคราะห์ของนิดา + งานเฝ้าระวัง
  //   ต้องรัน supabase/stock_insight_setup.sql ก่อน (แยกไฟล์จากเฟส 1)
  // ============================================================
  let _insightReady = null;
  async function insightReady() {
    if (_insightReady !== null) return _insightReady;
    const r = await sb().from('stock_insights').select('id').limit(1);
    _insightReady = !r.error;
    if (r.error) console.warn('[วิเคราะห์สต็อก] ยังไม่มีตารางเฟส 2 — ต้องรัน stock_insight_setup.sql ก่อน', r.error.message);
    return _insightReady;
  }
  const INSIGHT_NOTREADY = { ok: false, error: 'ยังไม่ได้ติดตั้งตารางของเฟส 2 — ให้รันไฟล์ stock_insight_setup.sql ใน Supabase ก่อน' };

  async function hrStockInsightGet(branch, period) {
    if (!(await insightReady())) return INSIGHT_NOTREADY;
    let q = sb().from('stock_insights').select('*').order('created_at', { ascending: false }).limit(40);
    if (branch) q = q.eq('branch_id', branch);
    if (period) q = q.eq('period_ym', period);
    const { data, error } = await q;
    if (error) throw error;
    const rows = data || [];
    return { ok: true, rows, latest: rows[0] || null };
  }

  async function hrStockInsightSave(p) {
    if (!(await insightReady())) return INSIGHT_NOTREADY;
    const branch = String(p.branch_id || '').trim();
    const period = String(p.period_ym || '').trim();
    const body = String(p.body || '').trim();
    if (!branch) return { ok: false, error: 'ไม่พบรหัสสาขา' };
    if (!/^\d{4}-\d{2}$/.test(period)) return { ok: false, error: 'เดือนไม่ถูกต้อง' };
    if (!body) return { ok: false, error: 'ไม่มีเนื้อหาบทวิเคราะห์' };
    const { data, error } = await sb().from('stock_insights').insert({
      branch_id: branch, period_ym: period, body,
      facts: p.facts || {}, model: p.model || null, is_auto: !!p.is_auto,
      created_by: p.actor || p.emp_id || 'HR',
    }).select('id,created_at').single();
    if (error) throw error;
    await logAct('stock_insight', null, 'นิดาวิเคราะห์สต็อก ' + branch + ' ' + period + (p.is_auto ? ' (อัตโนมัติ)' : ''), p.actor || 'HR');
    return { ok: true, id: data.id, created_at: data.created_at };
  }

  async function hrStockWatchList(branch, status) {
    if (!(await insightReady())) return INSIGHT_NOTREADY;
    const { data, error } = await sb().rpc('stock_watch_list', {
      p_branch: branch || null, p_status: status || null, p_limit: 200,
    });
    if (error) throw error;
    return { ok: true, rows: data || [] };
  }

  // p = { branch_id, period_ym, items:[{sku,name,pma,reason,source,amt_at_set}], task:{title,detail,deadline,emp_ids} }
  //   สร้างงานพิเศษก่อน แล้วค่อยผูก special_id กลับเข้ารายการเฝ้าระวัง
  async function hrStockWatchAdd(p) {
    if (!(await insightReady())) return INSIGHT_NOTREADY;
    const branch = String(p.branch_id || '').trim();
    const period = String(p.period_ym || '').trim();
    const items = Array.isArray(p.items) ? p.items.filter(x => x && x.sku) : [];
    if (!branch) return { ok: false, error: 'ไม่พบรหัสสาขา' };
    if (!/^\d{4}-\d{2}$/.test(period)) return { ok: false, error: 'เดือนไม่ถูกต้อง' };
    if (!items.length) return { ok: false, error: 'เลือกสินค้าที่จะเฝ้าระวังอย่างน้อย 1 รายการ' };

    let specialId = null, assigned = 0;
    if (p.task && Array.isArray(p.task.emp_ids) && p.task.emp_ids.length) {
      const r = await hrSpecialCreate({
        title: p.task.title, detail: p.task.detail, deadline: p.task.deadline || null,
        hr_note: p.task.hr_note || null, hr_photos: [], emp_ids: p.task.emp_ids,
      });
      if (!r || !r.ok) return { ok: false, error: (r && r.error) || 'สร้างงานเฝ้าระวังไม่สำเร็จ' };
      specialId = r.id || null; assigned = r.assigned || 0;
    }

    const rows = items.slice(0, 60).map(x => ({
      branch_id: branch, period_ym: period,
      sku: String(x.sku), name: x.name || null,
      pma: String(x.pma || x.sku || '').slice(0, 2),
      reason: x.reason || null, source: x.source || 'chronic',
      amt_at_set: Number(x.amt_at_set) || 0,
      special_id: specialId, status: 'open',
      created_by: p.actor || p.emp_id || 'HR',
    }));
    // อัปซ้ำเดือนเดิม SKU เดิม = อัปเดตของเดิม ไม่เกิดรายการซ้ำ
    const { error } = await sb().from('stock_watch')
      .upsert(rows, { onConflict: 'branch_id,period_ym,sku' });
    if (error) throw error;
    await logAct('stock_watch', null, 'ตั้งเฝ้าระวัง ' + rows.length + ' รายการ · ' + branch + ' ' + period, p.actor || 'HR');
    return { ok: true, saved: rows.length, special_id: specialId, assigned };
  }

  async function hrStockWatchClose(id, p) {
    if (!(await insightReady())) return INSIGHT_NOTREADY;
    if (!id) return { ok: false, error: 'ไม่พบรายการ' };
    const { error } = await sb().from('stock_watch').update({
      status: 'done', closed_at: new Date().toISOString(),
      closed_by: (p && (p.actor || p.emp_id)) || 'HR',
    }).eq('id', id);
    if (error) throw error;
    return { ok: true };
  }

  // ★ 22 ต.ค. 69 — เฟส 3: ผลกระทบต่อ GP · ของที่ควรเลิกสั่ง · ของที่เกินซ้ำซาก
  //   ต้องรัน supabase/stock_gp_setup.sql ก่อน (ไฟล์แยก เพิ่มเฉพาะฟังก์ชัน)
  async function hrStockGp(branch, from, to) {
    if (!(await stockReady())) return STOCK_NOTREADY;
    const b = branch || null, f = from || null, t = to || null;
    const [gp, drop, over] = await Promise.all([
      sb().rpc('stock_gp_impact',       { p_branch: b, p_from: f, p_to: t }),
      sb().rpc('stock_drop_candidates', { p_branch: b, p_from: f, p_to: t, p_min_months: 2, p_limit: 40 }),
      sb().rpc('stock_over_chronic',    { p_branch: b, p_from: f, p_to: t, p_min_months: 2, p_limit: 40 }),
    ]);
    const bad = [gp, drop, over].find(x => x.error);
    if (bad) {
      // ยังไม่ได้รันไฟล์เฟส 3 → บอกให้รู้ว่าต้องทำอะไร แทนที่จะโยน error ดิบ
      if (/function .*does not exist|could not find the function/i.test(bad.error.message || ''))
        return { ok: false, error: 'ยังไม่ได้ติดตั้งฟังก์ชันของเฟส 3 — ให้รันไฟล์ stock_gp_setup.sql ใน Supabase ก่อน' };
      throw bad.error;
    }
    return { ok: true, gp: gp.data || [], drop: drop.data || [], over: over.data || [] };
  }

  async function hrBranchProfileGet(branch) {
    if (!(await stockReady())) return STOCK_NOTREADY;
    let q = sb().from('branch_profiles').select('*');
    if (branch) q = q.eq('branch_id', branch);
    const { data, error } = await q;
    if (error) throw error;
    return { ok: true, rows: data || [], row: (data || [])[0] || null };
  }

  async function hrBranchProfileSave(d, p) {
    if (!(await stockReady())) return STOCK_NOTREADY;
    const branch = String((d && d.branch_id) || '').trim();
    if (!branch) return { ok: false, error: 'ไม่พบรหัสสาขา' };
    const arr = (v) => Array.isArray(v) ? v.map(x => String(x).trim()).filter(Boolean).slice(0, 20) : [];
    const row = {
      branch_id: branch,
      customer_groups: arr(d.customer_groups),
      surroundings:    arr(d.surroundings),
      peak_hours:      arr(d.peak_hours),
      has_allcafe:  d.has_allcafe !== false,
      has_delivery: !!d.has_delivery,
      staff_count:  (d.staff_count  === '' || d.staff_count  == null) ? null : Number(d.staff_count),
      camera_count: (d.camera_count === '' || d.camera_count == null) ? null : Number(d.camera_count),
      blind_spots: d.blind_spots || null,
      note: d.note || null,
      updated_at: new Date().toISOString(),
      updated_by: (p && (p.actor || p.emp_id)) || 'HR',
    };
    const { error } = await sb().from('branch_profiles').upsert(row, { onConflict: 'branch_id' });
    if (error) throw error;
    await logAct('branch_profile_save', null, 'โปรไฟล์สาขา ' + branch, row.updated_by);
    return { ok: true };
  }

  window.HRAPI = { dispatch };
})();
