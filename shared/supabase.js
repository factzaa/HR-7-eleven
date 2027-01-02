// ============================================================
// 7-Eleven HR — ชั้นเชื่อมต่อ Supabase กลาง
// โหลดหลัง: <script src="https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2"></script>
//           <script src="../shared/config.js"></script>
// ============================================================
(function () {
  const cfg = window.SUPABASE_CONFIG;
  if (!cfg || cfg.url.includes('YOUR-PROJECT')) {
    console.error('ยังไม่ได้ตั้งค่า shared/config.js');
  }
  const sb = window.supabase.createClient(cfg.url, cfg.anonKey);

  // ★ 24 พ.ย. 69 — ตาราง employees มีข้อมูลส่วนบุคคล (เลขบัตร · ที่อยู่ · บัญชีธนาคาร · ใบหน้า · PIN)
  //   แอปฝั่งพนักงาน/ผจก. ไม่ได้ใช้คอลัมน์พวกนั้นเลย จึงย้ายไปอ่านผ่าน view employees_pub ที่ตัดออกแล้ว
  //   ต้องรัน supabase/employees_lock.sql ก่อน — ถ้ายังไม่รัน ระบบจะถอยไปใช้ตารางเดิมให้เอง ไม่พัง
  let _empT = null;
  async function _EMPT() {
    if (_empT) return _empT;
    try {
      const r = await sb.from('employees_pub').select('emp_id').limit(1);
      _empT = r.error ? 'employees' : 'employees_pub';
      if (r.error) console.warn('[พนักงาน] ยังไม่มี employees_pub — ใช้ตารางเดิมไปก่อน (รัน supabase/employees_lock.sql เพื่อปิดข้อมูลส่วนบุคคล)');
    } catch (e) { _empT = 'employees'; }
    return _empT;
  }
  function _euclid(a, b) {
    if (!a || !b) return null;
    const n = Math.min(a.length, b.length); if (n < 1) return null;
    let s = 0; for (let i = 0; i < n; i++) { const d = (+a[i] || 0) - (+b[i] || 0); s += d * d; }
    return Math.sqrt(s);
  }
  // โปรไฟล์ของตัวเอง (มีคอลัมน์อ่อนไหว) — ดึงผ่านฟังก์ชัน ทีละคน แทนการอ่านตารางตรง ๆ
  //   cols = คอลัมน์ที่ผู้เรียกต้องการ · ถ้ายังไม่ได้รัน SQL จะถอยไปอ่านตารางเดิมให้เอง
  async function _empSelf(empId, cols) {
    const id = String(empId || ''); if (!id) return null;
    try {
      const r = await sb.rpc('emp_profile_self', { p_emp_id: id });
      if (!r.error) {
        if (!r.data) return null;
        const want = String(cols || '').split(',').map(s => s.trim()).filter(Boolean);
        if (!want.length) return r.data;
        const out = {}; want.forEach(k => { out[k] = r.data[k] !== undefined ? r.data[k] : null; });
        return out;
      }
    } catch (e) { /* ยังไม่ได้รัน SQL → ถอยไปวิธีเดิม */ }
    const { data } = await sb.from('employees').select(cols || '*').eq('emp_id', id).maybeSingle();
    return data || null;
  }
  // เทียบใบหน้า — ให้ฐานข้อมูลเทียบให้ ข้อมูลใบหน้าจึงไม่ต้องถูกส่งออกมาที่เครื่องอีก
  //   คืน true=ตรง · false=ไม่ตรง · null=ยังไม่ได้ลงทะเบียนใบหน้า (ความหมายเดียวกับของเดิม)
  async function faceCheck(empId, descriptor, threshold) {
    const d = Array.isArray(descriptor) ? descriptor : Array.from(descriptor || []);
    if (!empId || !d.length) return null;
    try {
      const r = await sb.rpc('emp_face_check', { p_emp_id: String(empId), p_descriptor: d, p_threshold: threshold || 0.5 });
      if (!r.error) return r.data === null || r.data === undefined ? null : !!r.data;
    } catch (e) { /* ยังไม่ได้รัน SQL → ถอยไปวิธีเดิมด้านล่าง */ }
    // ถอยกลับ: ดึงใบหน้าของคนนี้ "คนเดียว" มาเทียบในเครื่อง (ยังดีกว่าโหลดของทุกคนแบบเดิม)
    const { data } = await sb.from('employees').select('face_descriptor').eq('emp_id', String(empId)).maybeSingle();
    const ref = data && Array.isArray(data.face_descriptor) ? data.face_descriptor : null;
    if (!ref) return null;
    const dist = _euclid(ref, d);
    return dist == null ? null : dist <= (threshold || 0.5);
  }

  // ---------- ข้อมูลตั้งต้น (config สาธารณะ) ----------
  async function loadConfig() {
    const [branches, shifts, employees] = await Promise.all([
      sb.from('branches').select('*'),
      sb.from('shifts').select('*'),
      sb.from(await _EMPT()).select('emp_id,name,nickname,default_shift,branch_id,active').eq('active', true),
    ]);
    return {
      branches: branches.data || [],
      shifts: shifts.data || [],
      employees: employees.data || [],
      threshold: 0.5,
    };
  }

  // ---------- อัปโหลดรูป base64 -> Storage, คืน public URL ----------
  async function uploadPhoto(bucket, path, dataUrl) {
    const blob = await (await fetch(dataUrl)).blob();
    const { error } = await sb.storage.from(bucket).upload(path, blob, {
      upsert: true, contentType: blob.type || 'image/jpeg',
    });
    if (error) throw error;
    return sb.storage.from(bucket).getPublicUrl(path).data.publicUrl;
  }

  // ---------- ลงทะเบียนใบหน้า ----------
  async function registerFace(empId, descriptor) {
    const d = Array.isArray(descriptor) ? descriptor : Array.from(descriptor || []);
    try {
      const r = await sb.rpc('emp_face_register', { p_emp_id: String(empId), p_descriptor: d });
      if (!r.error) return true;
    } catch (e) { /* ยังไม่ได้รัน SQL → ถอยไปเขียนตารางตรง ๆ แบบเดิม */ }
    const { error } = await sb.from('employees')
      .update({ face_descriptor: descriptor }).eq('emp_id', empId);
    if (error) throw error;
    return true;
  }

  // ---------- เช็กอิน ----------
  // ★ 22 ต.ค. 69 — ตรวจครั้งเดียวว่าฐานข้อมูลมีคอลัมน์ "กะที่สอง" แล้วหรือยัง
  //   ยังไม่ได้รัน attendance_dual_setup.sql → ระบบลงเวลาทำงานเหมือนเดิมทุกอย่าง ไม่พัง
  let _leg2Ok = null;
  async function _hasLeg2(){
    if (_leg2Ok !== null) return _leg2Ok;
    try{
      const r = await sb.from('attendance').select('check_in2').limit(1);
      _leg2Ok = !r.error;
      if (r.error) console.warn('[ลงเวลา] ยังไม่มีคอลัมน์กะที่สอง — ต้องรัน attendance_dual_setup.sql ก่อน จึงจะลงเวลาควบกะแบบเว้นช่วงได้');
    }catch(e){ _leg2Ok = false; }
    return _leg2Ok;
  }
  const _L2SEL = ',check_in2,check_out2,shift_id2,branch_id2,extend_until2,auto_closed2,status2,late_min2,ot_hours2';
  // ต่อท้าย select ด้วยคอลัมน์กะที่สองเมื่อฐานข้อมูลพร้อม (ยังไม่รัน SQL = คืนสตริงว่าง ระบบไม่พัง)
  async function _legSel() { return (await _hasLeg2()) ? ',check_in2,check_out2,shift_id2,late_min2,ot_hours2' : ''; }

  async function checkIn({ empId, shiftId, branchId, lat, lng, accuracy, photoDataUrl, faceMatch, unscheduledOk }) {
    const today = bangkokDate();
    // ★★ หา "วันที่ของกะ" ให้ถูกก่อนทำอย่างอื่น (แก้ 27 ส.ค. 2569)
    //   ปัญหาเดิม: ใช้วันปฏิทินตรง ๆ → คนกะดึกที่สายจนข้ามเที่ยงคืน ถูกลงเป็นวันถัดไป
    //     ผลคือ วันจริงกลายเป็น "ขาดงาน" · สายถูกบันทึกเป็น 0 · และคืนถัดไปกดเข้างานไม่ได้
    //     (เคสจริง: กะ N 21:30 ของวันที่ 26 · สแกน 00:09 ของวันที่ 27 → ลงเป็นวันที่ 27)
    //   กติกาใหม่ เรียงตามลำดับ:
    //     1) วันนี้มีเวร และตอนนี้อยู่ในหน้าต่างกะนั้น (เริ่ม − checkin_early_min ถึง เลิก) → วันนี้
    //     2) เมื่อวานมีกะข้ามคืนที่ยังไม่เลยเวลาเลิก และเมื่อวานยังไม่มีแถวลงเวลา → เมื่อวาน
    //     3) นอกนั้น → วันนี้ (เหมือนเดิม)
    let workDate = today, ovBackfill = null;
    try {
      const _yd = _addDays(today, -1);
      const _now = Date.now();
      const _stt = await _loadSettings();
      const _early = Number(_stt.checkin_early_min || 180);
      const { data: _sc } = await sb.from('schedules').select('work_date,shift_id')
        .eq('emp_id', empId).in('work_date', [today, _yd]);
      // ★ 22 ต.ค. 69 — วันหนึ่งอาจจัดไว้หลายกะ (ควบกะ) ต้องดูทุกกะ ไม่ใช่กะแรกที่เจอ
      //   เดิมใช้ .find() → วันควบที่กะแรกเป็นกะเช้า จะมองว่า "ตอนนี้ไม่อยู่ในหน้าต่างกะวันนี้"
      //   แล้วอาจย้อนไปลงเป็นกะของเมื่อวานผิด ๆ
      const _sTodayAll = (_sc || []).filter(s => s.work_date === today && s.shift_id);
      const _sYdayAll = (_sc || []).filter(s => s.work_date === _yd && s.shift_id);
      const _ids = [...new Set([..._sTodayAll.map(s => s.shift_id), ..._sYdayAll.map(s => s.shift_id)].filter(Boolean))];
      if (_ids.length) {
        const { data: _shs } = await sb.from('shifts').select('shift_id,start_time,end_time').in('shift_id', _ids);
        const _shm = {}; (_shs || []).forEach(s => { _shm[s.shift_id] = s; });
        const _win = (d, sid) => {
          const s = _shm[sid]; if (!s || !s.start_time || !s.end_time) return null;
          const a = String(s.start_time).slice(0, 5), b = String(s.end_time).slice(0, 5);
          const ovn = b <= a;                                     // กะข้ามคืน
          return {
            from: new Date(d + 'T' + a + ':00+07:00').getTime() - _early * 60000,
            to:   new Date((ovn ? _addDays(d, 1) : d) + 'T' + b + ':00+07:00').getTime(),
            ovn,
          };
        };
        const _inToday = _sTodayAll.some(s => { const w = _win(today, s.shift_id); return !!(w && _now >= w.from && _now <= w.to); });
        if (!_inToday && _sYdayAll.length) {
          // ★ 22 ต.ค. 69 — เลือก "กะข้ามคืนของเมื่อวานที่ยังไม่เลยเวลาเลิก" — ไม่ใช่กะแรกที่เจอ
          //   เดิมใช้ .find() → วันควบ (เช้า+ดึก) มักหยิบกะเช้ามา ซึ่งไม่ข้ามคืน → ย้อนวันไม่ได้
          const _cY = _sYdayAll.map(s => ({ sid: s.shift_id, w: _win(_yd, s.shift_id) }))
            .filter(x => x.w && x.w.ovn && _now < x.w.to)
            .sort((a, b) => a.w.from - b.w.from)[0];
          if (_cY) {
            const _L2b = await _hasLeg2();
            const { data: _exY } = await sb.from('attendance')
              .select('check_in,check_out,shift_id' + (_L2b ? ',check_in2' : ''))
              .eq('emp_id', empId).eq('work_date', _yd).maybeSingle();
            // ยังไม่มีแถวของเมื่อวาน → ลงเป็นกะของเมื่อวานตามเดิม
            // มีแถวแล้วแต่เป็นคนละกะ และกะที่สองยังว่าง → ลงเป็นกะที่สองของเมื่อวาน (ควบกะข้ามเที่ยงคืน)
            const _freeLeg2 = !!(_L2b && _exY && _exY.check_in && !_exY.check_in2 && _exY.shift_id !== _cY.sid);
            if (!_exY || _freeLeg2) { workDate = _yd; ovBackfill = _cY.sid; }   // ★ ลงเป็นกะของเมื่อวาน
          }
        }
      }
    } catch (_e) { /* หาไม่ได้ก็ใช้วันปฏิทินตามเดิม */ }
    // ★ 22 ต.ค. 69 — ควบกะแบบเว้นช่วง (เข้าเช้า → ออก → กลับมาเข้าดึกวันเดียวกัน)
    //   เดิม: วันนั้นมีแถวแล้ว = เด้ง "เช็กอินไปแล้ววันนี้" เสมอ → กะที่สองลงเวลาไม่ได้เลย
    //   ใหม่: ถ้ากะแรกปิดแล้ว + วันนั้นจัดเวรไว้ ≥2 กะ + ยังไม่ได้ลงกะที่สอง → ลงเป็น "กะที่สอง" ในแถวเดิม
    //   (เก็บในแถวเดิมเพราะทั้งระบบอ่าน attendance ด้วย emp_id+work_date แบบแถวเดียว)
    let leg2 = false, leg2Shift = null;
    const _L2 = await _hasLeg2();
    const { data: ex } = await sb.from('attendance')
      .select('check_in,check_out,shift_id' + (_L2 ? ',check_in2,check_out2,shift_id2' : '')).eq('emp_id', empId).eq('work_date', workDate).maybeSingle();
    if (ex && ex.check_in) {
      if (!_L2) {
        throw new Error('คุณเช็กอินไปแล้ววันนี้ เวลา ' + _fmtTime(ex.check_in) + (ex.check_out ? ' (และเช็กเอาต์แล้ว)' : '') + ' — หากต้องแก้ไข ติดต่อ HR');
      }
      if (ex.check_in2) {
        throw new Error('วันนี้คุณลงเวลาครบ 2 กะแล้ว (กะแรก ' + _fmtTime(ex.check_in) + ' · กะที่สอง ' + _fmtTime(ex.check_in2) + ') — หากต้องแก้ไข ติดต่อ HR');
      }
      if (!ex.check_out) {
        throw new Error('คุณเช็กอินไปแล้ววันนี้ เวลา ' + _fmtTime(ex.check_in) + ' และยังไม่ได้กดออกงาน — ถ้าจบกะแล้วให้กด "ออกงาน" ก่อน');
      }
      leg2Shift = await _secondShiftOf(empId, workDate, ex.shift_id);
      if (!leg2Shift) {
        throw new Error('คุณเช็กอินไปแล้ววันนี้ เวลา ' + _fmtTime(ex.check_in) + ' (และเช็กเอาต์แล้ว) — วันนี้ตารางเวรมีกะเดียว ถ้าต้องทำกะที่สองให้แจ้ง ผจก. จัดเวรเพิ่มก่อน');
      }
      leg2 = true;
    }
    // กันกดเข้างานทั้งที่ยังมีกะค้างไม่ได้กดออก (เช่น จบกะดึกเมื่อวาน แล้วเช้านี้กดเข้าแทนออก)
    const { data: openRows } = await sb.from('attendance').select('work_date,check_in,check_out' + (_L2 ? ',check_in2,check_out2' : ''))
      .eq('emp_id', empId).not('check_in', 'is', null)
      .gte('work_date', _addDays(workDate, -2)).neq('work_date', workDate)
      .order('check_in', { ascending: false }).limit(5);
    // ★ แถวค้างเปิด = กะแรกยังไม่ปิด หรือ กะที่สองยังไม่ปิด
    const openRow = (openRows || []).find(r => (r.check_in && !r.check_out) || (r.check_in2 && !r.check_out2));
    if (openRow) {
      const _oi = (openRow.check_in2 && !openRow.check_out2) ? openRow.check_in2 : openRow.check_in;
      throw new Error('คุณยังมีกะที่ยังไม่ได้กดออกงาน (วันที่ ' + openRow.work_date + ' เข้างาน ' + _fmtTime(_oi) + ') — ถ้าจบกะแล้วให้กด "ออกงาน" ก่อน · หากกดผิดโปรดติดต่อ HR');
    }
    // หา "กะวันนี้" จากตารางเวรก่อน (authoritative) แล้วค่อย fallback กะประจำที่ส่งมา
    // กันบั๊ก: ถ้าใช้ default_shift อย่างเดียว คนที่จัดกะผ่านตารางเวร (default_shift ว่าง) จะคำนวณสายไม่ได้
    let useShift = shiftId || null;
    const sched = leg2 ? null : await _schedOne(empId, workDate);
    const hasSchedule = leg2 ? true : !!(sched && sched.shift_id);
    if (leg2) useShift = leg2Shift;                 // กะที่สอง = กะที่เหลือของวันนั้น
    else if (hasSchedule) useShift = sched.shift_id;

    // ★ ไม่มีตารางเวรของวันนี้เลย → เป็น "เข้างานนอกตาราง"
    //   ต้องให้พนักงานยืนยันก่อน (unscheduledOk) และบันทึกธงไว้ให้ HR ตรวจสอบ
    //   เดิม: fallback ไปกะประจำเงียบ ๆ เหมือนถูกจัดเวร → HR ตรวจสอบไม่ได้
    const isUnscheduled = !hasSchedule;
    if (isUnscheduled && !unscheduledOk) {
      const e = new Error('วันนี้คุณไม่มีตารางเวร'); e.code = 'NO_SCHEDULE'; throw e;
    }

    let photo_url = null;
    if (photoDataUrl) {
      // ใส่ timestamp กันชื่อไฟล์ซ้ำ: ถ้าลบข้อมูลแล้วเช็กอินใหม่วันเดิม จะได้ URL ใหม่ (ไม่ติดแคชรูปเก่า)
      photo_url = await uploadPhoto('attendance-photos', `${empId}/${workDate}_${Date.now()}.jpg`, photoDataUrl);
    }
    // คำนวณสายผ่าน RPC (อิงกะที่ใช้จริง)
    const nowIso = new Date().toISOString();
    const { data: lateMin } = await sb.rpc('calc_late_min', { p_shift_id: useShift, p_check_in: nowIso });

    // ★ กะที่สองเขียนลงชุดคอลัมน์ลงท้ายด้วย 2 ในแถวเดิม (ไม่สร้างแถวใหม่)
    const row2 = leg2
      ? { shift_id2: useShift, branch_id2: branchId, check_in2: nowIso, late_min2: lateMin || 0,
          photo_url2: photo_url, gps_lat2: lat, gps_lng2: lng, gps_accuracy2: accuracy,
          face_match2: faceMatch, status2: 'OPEN', unscheduled2: false }
      : { shift_id: useShift, branch_id: branchId, check_in: nowIso, late_min: lateMin || 0,
          photo_url, gps_lat: lat, gps_lng: lng, gps_accuracy: accuracy,
          face_match: faceMatch, status: 'OPEN', unscheduled: isUnscheduled };
    const { error } = leg2
      ? await sb.from('attendance').update(row2).eq('emp_id', empId).eq('work_date', workDate)
      : await sb.from('attendance').upsert(Object.assign({ emp_id: empId, work_date: workDate }, row2), { onConflict: 'emp_id,work_date' });
    if (error) throw error;
    if (leg2) {
      try {
        await sb.from('activity_log').insert({ action: 'ลงเวลากะที่สอง (ควบกะ)', emp_id: empId, actor: empId,
          detail: 'วันที่ ' + workDate + ' เข้ากะที่สอง ' + (useShift || '-') + ' เวลา ' + _fmtTime(nowIso) + ' · สาขา ' + (branchId || '-') });
      } catch (_e) { /* ข้าม */ }
    }
    // ★ ระบบย้อนวันให้ (กะข้ามคืน สแกนหลังเที่ยงคืน) → บันทึกไว้ให้ HR เห็น
    if (workDate !== today) {
      try {
        await sb.from('activity_log').insert({ action: 'ลงเวลาย้อนวัน (กะข้ามคืน)', emp_id: empId,
          detail: 'สแกนเข้า ' + _fmtTime(nowIso) + ' ของวันที่ ' + today
                + ' → ระบบลงเป็นกะ ' + (ovBackfill || useShift || '-') + ' ของวันที่ ' + workDate, actor: empId });
      } catch (_e) { /* ข้าม */ }
    }
    // แจ้ง HR เมื่อมีคนเข้างานนอกตาราง (ไม่ให้พังการลงเวลาถ้าตารางแจ้งเตือนไม่มี)
    if (isUnscheduled) {
      try {
        await sb.from('activity_log').insert({ action: 'เข้างานนอกตาราง', emp_id: empId,
          detail: 'กดเข้างานวันที่ไม่มีตารางเวร (' + workDate + ') เวลา ' + _fmtTime(nowIso) + ' · สาขา ' + (branchId || '-'), actor: empId });
      } catch (_e) { /* ข้าม */ }
    }
    return { late_min: lateMin || 0, shift_id: useShift, unscheduled: leg2 ? false : isUnscheduled, leg2 };
  }

  // ---------- คำแนะนำก่อนเช็กอิน: กันกดเข้างานผิด (นอกกะ / เพิ่งออกงาน) ----------
  async function checkInAdvisory(empId) {
    const out = { offSchedule: false, noSchedule: false, recentCheckout: null, openRecord: null };
    if (!empId) return out;
    try {
      const today = bangkokDate();
      const yday = _addDays(today, -1);
      const nowMs = Date.now();
      const st = await _loadSettings();
      // ★ วันนี้ไม่มีตารางเวรเลยหรือไม่ (ไว้เตือน "เข้างานนอกตาราง")
      const todaySched = await _schedOne(empId, today);
      out.noSchedule = !(todaySched && todaySched.shift_id);
      const earlyMin = Number(st.checkin_early_min || 180);      // เข้างานก่อนกะได้ไม่เกิน N นาที
      const recentHrs = Number(st.recent_checkout_hours || 8);   // เพิ่งออกงานภายใน N ชม. → เตือน

      // 1) นอกกะ: หา "กะที่คาดหวัง" จากตารางเวรวันนี้/เมื่อวาน (รองรับข้ามคืน) ถ้าไม่มีใช้กะประจำ
      const { data: emp } = await sb.from(await _EMPT()).select('default_shift').eq('emp_id', empId).maybeSingle();
      const { data: sch } = await sb.from('schedules').select('work_date,shift_id').eq('emp_id', empId).in('work_date', [today, yday]);
      const cand = [];
      (sch || []).forEach(s => { if (s.shift_id) cand.push({ d: s.work_date, sid: s.shift_id }); });
      if (!cand.length && emp && emp.default_shift) { cand.push({ d: today, sid: emp.default_shift }); cand.push({ d: yday, sid: emp.default_shift }); }
      if (cand.length) {
        const ids = [...new Set(cand.map(c => c.sid))];
        const { data: shs } = await sb.from('shifts').select('shift_id,start_time,end_time').in('shift_id', ids);
        const shBy = {}; (shs || []).forEach(s => { shBy[s.shift_id] = s; });
        let inWindow = false;
        for (const c of cand) {
          const s = shBy[c.sid]; if (!s || !s.start_time || !s.end_time) continue;
          const stt = String(s.start_time).slice(0, 5), en = String(s.end_time).slice(0, 5);
          const overnight = en <= stt;                                   // กะข้ามคืน: เลิกเช้าวันถัดไป
          const startMs = new Date(c.d + 'T' + stt + ':00+07:00').getTime() - earlyMin * 60000;
          const endMs = new Date((overnight ? _addDays(c.d, 1) : c.d) + 'T' + en + ':00+07:00').getTime();
          if (nowMs >= startMs && nowMs <= endMs) { inWindow = true; break; }
        }
        out.offSchedule = !inWindow;                                     // มีกะให้เทียบ แต่เวลานี้ไม่อยู่ในกรอบกะใด
      }

      // 2) ยังมีงานที่ "ยังไม่กดออก" ค้างอยู่ (เช่น เพิ่งจบกะดึกแต่ยังไม่ปิด) → น่าจะตั้งใจกดออก ไม่ใช่เข้าใหม่
      const { data: op } = await sb.from('attendance').select('work_date,check_in,shift_id')
        .eq('emp_id', empId).not('check_in', 'is', null).is('check_out', null)
        .gte('work_date', _addDays(today, -2)).order('check_in', { ascending: false }).limit(1).maybeSingle();
      if (op && op.check_in) out.openRecord = { workDate: op.work_date, checkinTime: _fmtTime(op.check_in) };

      // 3) เพิ่งออกงาน/ถูกปิดงานอัตโนมัติภายใน N ชม.
      const { data: rc } = await sb.from('attendance').select('work_date,check_out,auto_closed,status')
        .eq('emp_id', empId).not('check_out', 'is', null)
        .gte('work_date', _addDays(today, -2)).order('check_out', { ascending: false }).limit(1).maybeSingle();
      if (rc && rc.check_out) {
        const hoursAgo = (nowMs - new Date(rc.check_out).getTime()) / 3600000;
        if (hoursAgo >= 0 && hoursAgo <= recentHrs) {
          out.recentCheckout = {
            hoursAgo: Math.round(hoursAgo * 10) / 10,
            autoClosed: rc.auto_closed === true || rc.status === 'AUTO_CLOSED',
            checkoutTime: _fmtTime(rc.check_out), workDate: rc.work_date,
          };
        }
      }
    } catch (e) { /* เงียบไว้: advisory ล้มไม่ควรบล็อกการเช็กอิน */ }
    return out;
  }

  // ---------- เช็กเอาท์ ----------
  // ===================================================================
  // ปิดงานที่ทำไม่ได้จริง + ส่งผลัด  (15 ก.ย. 69)
  //   ปิดงาน  : หัวหน้าผลัดเท่านั้น ต้องระบุเหตุผลให้ครบ → status = 'closed'
  //   ส่งผลัด : หัวหน้าผลัดยืนยันด้วยรหัสตัวเอง ว่างานพร้อมให้ผลัดถัดไปตรวจ
  //             จะกดได้ก็ต่อเมื่องานทุกรายการ "ส่งแล้ว" หรือ "ปิดงานพร้อมเหตุผล"
  // ===================================================================
  // ===================================================================
  // งานที่ถูกตีกลับแล้วค้างข้ามวัน → ล็อกการส่งงานของผลัดนั้น (15 ก.ย. 69)
  //   ตีกลับวันไหน ต้องแก้ให้จบภายในวันนั้น พอขึ้นวันใหม่ยังไม่แก้ = ผลัดนั้นทำงานต่อไม่ได้
  //   ผลัดที่ถูกล็อก = ผลัดของ "คนที่ต้องแก้" (fix_shift_id ถ้ามี ไม่งั้นใช้ผลัดเดิมของงาน)
  //   แก้งานเสร็จเมื่อไหร่ ระบบปลดล็อกทันที — และการ "ส่งงานที่แก้" จะไม่ถูกล็อกเด็ดขาด
  // ===================================================================
  async function _overdueFixRows(branch, workDate, group){
    if (!branch || !workDate || !group) return [];
    const { data } = await sb.from('task_assignments')
      .select('id,title,work_date,shift_id,fix_shift_id,fix_emp,emp_id,emp_name,review_note,reviewed_at')
      .eq('branch_id', branch).eq('status', 'sent_back').is('fix_done_at', null)
      .lt('work_date', workDate).order('work_date').limit(100);
    const all = data || [];
    if (!all.length) return [];
    const whoOf = r => String(r.fix_emp || r.emp_id || '');
    const ids = [...new Set(all.map(whoOf).filter(Boolean))];
    const [esR, schR, shR, lvR, atR] = await Promise.all([
      ids.length ? sb.from(await _EMPT()).select('emp_id,name,nickname').in('emp_id', ids) : Promise.resolve({ data: [] }),
      ids.length ? sb.from('schedules').select('emp_id,shift_id').eq('work_date', workDate).in('emp_id', ids) : Promise.resolve({ data: [] }),
      sb.from('shifts').select('shift_id,main_shift'),
      // ★ 16 ก.ย. 69 — ใบลาที่อนุมัติแล้ว (ตารางเวรไม่ได้ถูกลบ คนลาจึงยังมีแถวกะอยู่)
      ids.length ? sb.from('leaves').select('emp_id,start_date,end_date,status')
                     .in('emp_id', ids).lte('start_date', workDate).gte('end_date', workDate)
                 : Promise.resolve({ data: [] }),
      // ★ มาสแกนหน้าเข้างานจริงหรือยัง — ยังไม่มา = ยังแก้งานไม่ได้ จึงยังไม่ควรล็อกเพื่อน
      ids.length ? sb.from('attendance').select('emp_id,check_in').eq('work_date', workDate).in('emp_id', ids)
                 : Promise.resolve({ data: [] }),
    ]);
    const nameOf = {}; (esR.data || []).forEach(e => { nameOf[e.emp_id] = e.nickname || e.name; });
    const grpOf = {}; (shR.data || []).forEach(x => { grpOf[x.shift_id] = x.main_shift || x.shift_id; });
    // ★ อิงตารางเวรจริง — คนที่ต้องแก้ "วันหยุด" จะไม่ไปล็อกผลัดของคนอื่น
    const onDuty = {};
    (schR.data || []).forEach(x => { (onDuty[x.emp_id] = onDuty[x.emp_id] || new Set()).add(grpOf[x.shift_id] || x.shift_id); });
    const onLeave = {};
    (lvR.data || []).forEach(x => { if (/approve|อนุมัติ/i.test(String(x.status || ''))) onLeave[x.emp_id] = true; });
    const cameIn = {};
    (atR.data || []).forEach(x => { if (x.check_in) cameIn[x.emp_id] = true; });
    const out = [];
    all.forEach(r => {
      const who = whoOf(r);
      const duty = onDuty[who] || null;
      const scheduledHere = !!(duty && duty.has(group));          // ตารางเวรวันนี้อยู่ผลัดนี้
      const leave = !!onLeave[who];                               // ลาอนุมัติแล้ว
      const arrived = !!cameIn[who];                              // สแกนหน้าเข้างานแล้ววันนี้
      // ★ 16 ก.ย. 69 — ล็อกเฉพาะตอนที่ "คนที่ต้องแก้เข้ามาทำงานจริงแล้ว" เท่านั้น
      //   วันหยุด / ลาอนุมัติ / ยังไม่ถึงเวลาเข้าเวร → แค่แจ้งให้รู้ ไม่ล็อกเพื่อนร่วมผลัด
      const blocking = scheduledHere && !leave && arrived;
      const ownShift = String(r.fix_shift_id || r.shift_id || '') === String(group);
      if (!blocking && !ownShift) return;                         // ไม่เกี่ยวกับผลัดนี้เลย
      out.push({ id:r.id, title:r.title || '', work_date:r.work_date, shift_id:r.shift_id,
        who_id: who, who_name: nameOf[who] || r.emp_name || who || '—',
        note: r.review_note || '',
        on_duty: scheduledHere && !leave,
        arrived: arrived,
        why: blocking ? '' : (leave ? 'ลาอนุมัติแล้ว'
                            : !duty ? 'วันนี้วันหยุด'
                            : !scheduledHere ? 'วันนี้เข้าผลัดอื่น'
                            : 'ยังไม่เข้างาน'),
        blocking: blocking });
    });
    return out;
  }
  function _overdueMsg(rows0){
    const rows = rows0.filter(r => r.blocking);
    const byWho = {};
    rows.forEach(r => { (byWho[r.who_name] = byWho[r.who_name] || []).push(r.title); });
    const who = Object.keys(byWho).map(n => n + ' (' + byWho[n].length + ' งาน)').join(', ');
    const list = rows.slice(0, 4).map(r => '• ' + r.who_name + ' — ' + r.title + ' [' + r.work_date + ']').join('\n');
    return 'ผลัดนี้ถูกล็อกชั่วคราว เพราะมีงานที่ถูกตีกลับค้างจากวันก่อนยังไม่ได้แก้\n\n'
      + list + (rows.length > 4 ? ('\n…และอีก ' + (rows.length - 4) + ' รายการ') : '')
      + '\n\nคนที่ต้องแก้: ' + who
      + '\nให้แก้งานที่ค้างให้เสร็จก่อน ระบบจะปลดล็อกให้ทันที';
  }
  async function _assertNoOverdueFix(branch, workDate, group){
    const rows = await _overdueFixRows(branch, workDate, group);
    const blk = rows.filter(r => r.blocking);
    if (blk.length){ const e = new Error(_overdueMsg(rows)); e.code = 'OVERDUE_FIX'; e.rows = blk; throw e; }
  }
  // สถานะไว้โชว์แบนเนอร์ในหน้าเว็บ
  async function overdueFixState(empId){
    try{
      const emp = await lookupEmployee(empId); if (!emp) return { blocked:false, rows:[] };
      const { workDate, group, branch } = await _shiftCtx(emp);
      if (!group) return { blocked:false, rows:[] };
      const rows = await _overdueFixRows(branch, workDate, group);
      const blocking = rows.filter(r => r.blocking);
      const waiting  = rows.filter(r => !r.blocking);       // คนที่ต้องแก้วันนี้หยุด → แค่แจ้งให้รู้ ไม่ล็อก
      return { blocked: blocking.length > 0, rows: blocking, waiting, shift: group,
        mine: rows.filter(r => String(r.who_id) === String(emp.emp_id)).length };
    }catch(e){ return { blocked:false, rows:[] }; }
  }

  const CLOSE_REASON_MIN = 15;              // เหตุผลต้องยาวพอที่จะเข้าใจได้จริง

  async function _leadOf(branch, today, shift){
    const { data } = await sb.from('shift_leads').select('emp_id,emp_name')
      .eq('work_date', today).eq('branch_id', branch || '').eq('shift_id', shift).maybeSingle();
    return data || null;
  }
  async function _assertIsLead(emp, branch, today, shift){
    const lead = await _leadOf(branch, today, shift);
    if (!lead) throw new Error('กะนี้ยังไม่มีหัวหน้าผลัด — กดรับเป็นหัวหน้าผลัดก่อน');
    if (String(lead.emp_id) !== String(emp.emp_id))
      throw new Error('ทำได้เฉพาะหัวหน้าผลัดเท่านั้น (ตอนนี้คือ ' + (lead.emp_name || lead.emp_id) + ')');
    return lead;
  }
  async function _submitOf(branch, today, shift){
    const { data } = await sb.from('shift_submits').select('*')
      .eq('work_date', today).eq('branch_id', branch || '').eq('shift_id', shift).maybeSingle();
    return data || null;
  }

  // ---- ปิดงานเพราะทำไม่ได้ ----
  async function taskCloseCannotDo({ empId, task_def_id, reason }){
    const emp = await lookupEmployee(empId); if (!emp) throw new Error('ไม่พบรหัสพนักงานนี้');
    const { workDate: today, group: shift, branch } = await _shiftCtx(emp);
    _assertHasShift(shift);
    await _assertIsLead(emp, branch, today, shift);
    if (await _submitOf(branch, today, shift)) throw new Error('ผลัดนี้ส่งผลัดไปแล้ว แก้ไขงานไม่ได้');
    const rs = String(reason || '').trim();
    if (rs.length < CLOSE_REASON_MIN)
      throw new Error('ต้องระบุเหตุผลให้ครบถ้วน อย่างน้อย ' + CLOSE_REASON_MIN + ' ตัวอักษร (บอกให้ชัดว่าทำไม่ได้เพราะอะไร)');
    const def = (await sb.from('task_defs').select('id,title').eq('id', task_def_id).maybeSingle()).data;
    if (!def) throw new Error('ไม่พบงานนี้');
    const existing = await _findAsg(branch, today, shift, task_def_id);
    if (existing && (existing.status === 'submitted' || existing.status === 'approved'))
      throw new Error('งานนี้ส่งไปแล้ว ปิดงานไม่ได้');
    const nowIso = new Date().toISOString();
    const patch = { status: 'closed', closed_reason: rs, closed_by: emp.emp_id,
      closed_by_name: emp.nickname || emp.name, closed_at: nowIso,
      closed_ack_by: null, closed_ack_name: null, closed_ack_note: null, closed_ack_at: null };
    if (existing){
      const { error } = await sb.from('task_assignments').update(patch).eq('id', existing.id);
      if (error) throw error;
    } else {
      const { error } = await sb.from('task_assignments').insert(Object.assign({
        branch_id: branch || null, work_date: today, shift_id: shift, task_def_id: def.id,
        title: def.title, emp_id: emp.emp_id, emp_name: emp.nickname || emp.name }, patch));
      if (error) throw error;
    }
    try{ await sb.from('activity_log').insert({ action:'ปิดงาน (ทำไม่ได้)', emp_id:emp.emp_id,
      detail: def.title + ' · กะ ' + shift + ' · ' + rs, actor: emp.nickname || emp.name }); }catch(e){}
    return { ok:true };
  }

  // ---- ยกเลิกการปิดงาน (เปิดกลับมาทำต่อ) ----
  async function taskReopen({ empId, task_def_id }){
    const emp = await lookupEmployee(empId); if (!emp) throw new Error('ไม่พบรหัสพนักงานนี้');
    const { workDate: today, group: shift, branch } = await _shiftCtx(emp);
    _assertHasShift(shift);
    await _assertIsLead(emp, branch, today, shift);
    if (await _submitOf(branch, today, shift)) throw new Error('ผลัดนี้ส่งผลัดไปแล้ว แก้ไขงานไม่ได้');
    const existing = await _findAsg(branch, today, shift, task_def_id);
    if (!existing || existing.status !== 'closed') throw new Error('งานนี้ไม่ได้อยู่ในสถานะปิดงาน');
    const { error } = await sb.from('task_assignments').update({ status:'todo',
      closed_reason:null, closed_by:null, closed_by_name:null, closed_at:null,
      closed_ack_by:null, closed_ack_name:null, closed_ack_note:null, closed_ack_at:null }).eq('id', existing.id);
    if (error) throw error;
    return { ok:true };
  }

  // ---- สถานะปุ่มส่งผลัด ----
  async function shiftSubmitState(empId){
    const emp = await lookupEmployee(empId); if (!emp) throw new Error('ไม่พบรหัสพนักงานนี้');
    const _ctx2 = await _shiftCtx(emp);
    const { workDate: today, branch } = _ctx2;
    const shift = _ctx2.group;                      // ★ ผลัดที่เขาคุมจริง (_shiftCtx แก้ให้แล้ว)
    if (!shift) return { has_shift:false };
    const [lead, submitted, defsRaw, asgR] = await Promise.all([
      _leadOf(branch, today, shift),
      _submitOf(branch, today, shift),
      _taskDefsFor(branch, today, shift),
      sb.from('task_assignments').select('*').eq('branch_id', branch || '').eq('work_date', today).eq('shift_id', shift),
    ]);
    const defs = (defsRaw || []).filter(d => !d.auto_day);
    const byDef = {}; (asgR.data || []).forEach(a => { byDef[a.task_def_id] = a; });
    const pending = [], closed = [];
    let done = 0;
    defs.forEach(d => {
      const a = byDef[d.id];
      const st = a ? String(a.status || 'todo') : 'todo';
      if (st === 'submitted' || st === 'approved') done++;
      else if (st === 'closed') closed.push({ id:d.id, title:d.title, reason:(a && a.closed_reason) || '' });
      else pending.push({ id:d.id, title:d.title, status:st, emp_name:(a && a.emp_name) || '' });
    });
    // ★ 19 พ.ย. 69 — ด่านงาน/ข้อความฝากผลัด (ดู _handoverGate)
    const ho = await _handoverGate(branch, today, shift);
    const hoBlocks = _handoverBlocks(ho);
    return { has_shift:true, shift, branch, work_date:today,
      lead, is_lead: !!(lead && String(lead.emp_id) === String(emp.emp_id)),
      submitted, total: defs.length, done, closed, pending,
      handover: ho, handover_blocks: hoBlocks,
      can_submit: !!(lead && String(lead.emp_id) === String(emp.emp_id)) && !submitted
                  && pending.length === 0 && hoBlocks.length === 0 };
  }

  // ============================================================
  // ★ 11 ธ.ค. 69 — "ตรวจแล้ว · ปล่อยออกงาน" รายคน
  // ------------------------------------------------------------
  // ปัญหา: ประตูออกงานรอ "ส่งผลัด" ของทั้งผลัดหลัก แต่กะย่อยบางกะเลิกก่อน
  //   M10 เลิก 20:00 · ผลัด A ส่งผลัดจริงราว 22:30 → ห่างกัน 2 ชม. 30 นาที
  //   ผล 12 ต.ค. – 10 ธ.ค. 69: M10 ถูกระบบปิดกะให้ 26 จาก 33 กะ (79%)
  //   ลงเวลาออก 20:00 พอดีทุกใบ · OT ถูกตัดเป็น 0 ทุกใบ · ไม่มีใครเคยกดออกสำเร็จ
  // ของใหม่: หัวหน้าผลัดหลัก (หรือ ผจก.) ตรวจงานของคนนั้นเสร็จแล้ว กดปล่อยได้ทันที
  //   โดยไม่ต้องรอส่งผลัดทั้งกะ และไม่ต้องไปใช้ "อนุมัติออกงานฉุกเฉิน" ซึ่งคนละเรื่องกัน
  // ใช้ตาราง checkout_overrides เดิมที่ประตูออกงานเช็กอยู่แล้ว → ไม่ต้องแก้ตัวประตู
  // ============================================================

  // คนในผลัดที่ "ลงเวลาเข้าแล้ว ยังไม่ได้กดออก" และติดประตูรอส่งผลัดอยู่
  async function pendingCheckouts(empId){
    const emp = await lookupEmployee(empId); if (!emp) throw new Error('ไม่พบรหัสพนักงานนี้');
    const { workDate: today, group: shift, branch } = await _shiftCtx(emp);
    if (!shift) return { has_shift:false, rows:[] };
    const [lead, submitted] = await Promise.all([
      _leadOf(branch, today, shift), _submitOf(branch, today, shift),
    ]);
    const isLead = !!(lead && String(lead.emp_id) === String(emp.emp_id));
    const can = isLead || !!emp.is_manager;
    const out = { has_shift:true, shift, branch, work_date:today, lead, is_lead:isLead,
                  can_release:can, submitted:!!submitted, rows:[] };
    if (!can || submitted) return out;          // ส่งผลัดแล้ว = ประตูเปิดเองอยู่แล้ว ไม่ต้องปล่อยรายคน
    const [attR, shR, ovR] = await Promise.all([
      sb.from('attendance').select('emp_id,work_date,shift_id,check_in,branch_id')
        .eq('branch_id', branch || '').eq('work_date', today).not('check_in','is',null).is('check_out', null),
      sb.from('shifts').select('shift_id,name,main_shift,end_time,start_time,checkout_lock'),
      sb.from('checkout_overrides').select('emp_id').eq('work_date', today),
    ]);
    const shBy = {}; (shR.data || []).forEach(s => { shBy[s.shift_id] = s; });
    const done = new Set((ovR.data || []).map(o => String(o.emp_id)));
    const _m = t => { const q = String(t||'').match(/(\d{1,2}):(\d{2})/); return q ? (+q[1]*60 + +q[2]) : null; };
    const nowBkk = new Date(Date.now() + 7*3600000);
    const nowMin = nowBkk.getUTCHours()*60 + nowBkk.getUTCMinutes();
    const names = {};
    try {
      const ids = [...new Set((attR.data||[]).map(a => a.emp_id))];
      if (ids.length) {
        const { data: es } = await sb.from(await _EMPT()).select('emp_id,name,nickname').in('emp_id', ids);
        (es || []).forEach(e => { names[e.emp_id] = e.nickname || e.name; });
      }
    } catch (_e) { /* ไม่มีชื่อก็โชว์รหัสแทน */ }
    (attR.data || []).forEach(a => {
      const s = shBy[a.shift_id]; if (!s) return;
      if (s.checkout_lock === false) return;                             // กะนี้ไม่ติดประตูอยู่แล้ว
      if (String(s.main_shift || a.shift_id) !== String(shift)) return;  // คนละผลัดหลัก ไม่ใช่ของหัวหน้าคนนี้
      if (String(a.emp_id) === String(emp.emp_id)) return;               // ตัวเองไม่ต้องปล่อย
      if (done.has(String(a.emp_id))) return;                            // ปล่อยไปแล้ว
      const end = _m(s.end_time), st = _m(s.start_time);
      const overnight = (end != null && st != null && end <= st);
      // ยังไม่ถึงเวลาเลิกกะ (ผ่อนให้ 15 นาทีก่อนเลิก) → ยังไม่ต้องขึ้นรายการ
      if (!overnight && end != null && nowMin < end - 15) return;
      out.rows.push({ emp_id:a.emp_id, emp_name: names[a.emp_id] || a.emp_id,
        shift_id:a.shift_id, shift_name:(s.name || a.shift_id), end_time:String(s.end_time||'').slice(0,5),
        check_in:a.check_in,
        late_min: (!overnight && end != null) ? Math.max(0, nowMin - end) : 0 });
    });
    out.rows.sort((x,y) => y.late_min - x.late_min);
    return out;
  }

  // หัวหน้าผลัด/ผจก. กด "ตรวจแล้ว · ปล่อยออกงาน" ให้คนนั้นคนเดียว
  async function releaseCheckout({ byEmpId, empId, note }){
    const me = await lookupEmployee(byEmpId); if (!me) throw new Error('ไม่พบรหัสผู้กด');
    const { workDate: today, group: shift, branch } = await _shiftCtx(me);
    if (!shift) throw new Error('วันนี้คุณไม่มีกะ จึงปล่อยออกงานให้ใครไม่ได้');
    const lead = await _leadOf(branch, today, shift);
    const isLead = !!(lead && String(lead.emp_id) === String(me.emp_id));
    if (!isLead && !me.is_manager)
      throw new Error('ปล่อยออกงานได้เฉพาะหัวหน้าผลัด' + (lead ? (' (' + (lead.emp_name || lead.emp_id) + ')') : '') + ' หรือผู้จัดการร้าน');
    const target = await lookupEmployee(empId); if (!target) throw new Error('ไม่พบรหัสพนักงานที่จะปล่อย');
    const { data: att } = await sb.from('attendance').select('shift_id,check_in,check_out,branch_id')
      .eq('emp_id', target.emp_id).eq('work_date', today).maybeSingle();
    if (!att || !att.check_in) throw new Error((target.nickname||target.name) + ' ยังไม่ได้ลงเวลาเข้างานวันนี้');
    if (att.check_out) throw new Error((target.nickname||target.name) + ' กดออกงานไปแล้ว');
    const { data: sh } = await sb.from('shifts').select('shift_id,name,main_shift').eq('shift_id', att.shift_id).maybeSingle();
    const grp = (sh && sh.main_shift) || att.shift_id;
    if (String(grp) !== String(shift))
      throw new Error((target.nickname||target.name) + ' อยู่ผลัด ' + grp + ' ไม่ใช่ผลัดที่คุณดูแล (' + shift + ')');
    const row = { work_date: today, branch_id: att.branch_id || branch || null, shift_id: att.shift_id,
      emp_id: target.emp_id, emp_name: target.nickname || target.name,
      reason: 'ตรวจงานแล้ว · ปล่อยออกงานก่อนส่งผลัด' + (note ? (' — ' + String(note).trim().slice(0,120)) : ''),
      granted_by: me.emp_id, granted_name: (me.nickname || me.name) + (isLead ? ' (หัวหน้าผลัด)' : ' (ผจก.)') };
    const { error } = await sb.from('checkout_overrides').upsert(row, { onConflict: 'work_date,emp_id' });
    if (error) throw error;
    try {
      await sb.from('activity_log').insert({ action: 'ปล่อยออกงานหลังตรวจงาน', emp_id: target.emp_id, actor: me.emp_id,
        detail: (target.nickname||target.name) + ' กะ ' + att.shift_id + ' — ปล่อยโดย ' + (me.nickname||me.name) + (isLead ? ' (หัวหน้าผลัด ' + shift + ')' : ' (ผจก.)') });
    } catch (_e) { /* ไม่มี log ก็ไม่ขวาง */ }
    return { ok:true, emp_name: target.nickname || target.name };
  }

  // ---- กดส่งผลัด ----
  async function shiftSubmit({ empId, confirmEmpId, note }){
    const st = await shiftSubmitState(empId);
    if (!st.has_shift) throw new Error('วันนี้คุณไม่มีกะ');
    if (st.submitted) throw new Error('ผลัดนี้ส่งไปแล้วเมื่อ ' + new Date(st.submitted.submitted_at).toLocaleString('th-TH'));
    if (!st.lead) throw new Error('กะนี้ยังไม่มีหัวหน้าผลัด');
    if (!st.is_lead) throw new Error('ส่งผลัดได้เฉพาะหัวหน้าผลัด (' + (st.lead.emp_name || st.lead.emp_id) + ')');
    if (String(confirmEmpId || '').trim() !== String(st.lead.emp_id))
      throw new Error('รหัสยืนยันไม่ตรงกับหัวหน้าผลัด');
    if (st.pending.length)
      throw new Error('ยังมีงานค้าง ' + st.pending.length + ' รายการ — ส่งงานให้ครบ หรือปิดงานพร้อมระบุเหตุผลก่อน');
    // ★ 19 พ.ย. 69 — เรื่องที่ฝาก/รับฝากต้องเคลียร์ก่อน (ตรวจครบ · รับทราบครบ · งานฝากเสร็จ)
    if ((st.handover_blocks || []).length) throw new Error(st.handover_blocks.join('\n'));
    await _assertNoOverdueFix(st.branch, st.work_date, st.shift);   // ★ งานตีกลับค้างข้ามวัน ต้องเคลียร์ก่อนส่งผลัด
    const emp = await lookupEmployee(empId);
    // ★ สรุปเรื่องที่ฝากต่อ ลงช่อง note เดิม เพื่อให้รายงานไลน์/หน้าเก่ายังเห็นเหมือนเดิม
    let hoNote = '';
    try{
      const { data: hs } = await sb.from('shift_handovers').select('kind,title')
        .eq('branch_id', st.branch || '').eq('work_date', st.work_date).eq('shift_id', st.shift)
        .eq('review', 'approved').order('id');
      hoNote = (hs || []).map(h => (h.kind === 'task' ? '📌 งานฝาก: ' : '💬 ') + h.title).join('\n');
    }catch(e){}
    const noteAll = [String(note || '').trim(), hoNote].filter(Boolean).join('\n') || null;
    const rowIns = { work_date: st.work_date, branch_id: st.branch || '', shift_id: st.shift,
      emp_id: st.lead.emp_id, emp_name: st.lead.emp_name || (emp.nickname || emp.name),
      total: st.total, done: st.done, closed: st.closed.length, note: noteAll };
    const { error } = await sb.from('shift_submits').insert(rowIns);
    if (error && !String(error.message || '').match(/duplicate|unique/i)) throw error;
    try{ await sb.from('activity_log').insert({ action:'ส่งผลัด', emp_id: st.lead.emp_id,
      detail: 'กะ ' + st.shift + ' สาขา ' + (st.branch || '-') + ' · ส่งงาน ' + st.done + '/' + st.total
        + (st.closed.length ? (' · ปิดงาน ' + st.closed.length) : ''), actor: st.lead.emp_name || '' }); }catch(e){}
    // ยิงรายงานเข้าไลน์กลุ่มทันที — ไม่ต้องรอ cron รอบเวลา
    let line_sent = null;
    try{
      const base = String((window.SUPABASE_CONFIG || {}).url || '').replace(/\/$/, '');
      const res = await fetch(base + '/functions/v1/staff-notify', { method:'POST',
        headers:{ 'Content-Type':'application/json' },
        body: JSON.stringify({ kind:'shift_report', branch_id: st.branch || '', shift_id: st.shift, work_date: st.work_date }) });
      const j = await res.json().catch(() => ({}));
      line_sent = !!(j && j.ok && j.sent);
    }catch(e){ line_sent = false; }
    return { ok:true, line_sent, total: st.total, done: st.done, closed: st.closed.length };
  }

  // ★ 23 ก.ย. 2569 — หมายเหตุที่ผลัดก่อนหน้าฝากไว้ (ปัญหา/เรื่องที่ต้องตามต่อ)
  //   ใช้ในหน้ารับส่งผลัดของพนักงาน — ผลัดถัดไปเปิดแอปแล้วเห็นทันที
  async function prevShiftNotes(empId, limit = 1){
    try{
      const emp = await lookupEmployee(empId); if (!emp) return [];
      const { workDate: today, group: shift, branch } = await _shiftCtx(emp);
      const pv = await _prevMainShift(shift, today);                    // ★ ผลัดก่อนหน้าโดยตรงเท่านั้น
      if (!pv) return [];
      const { data } = await sb.from('shift_submits').select('*')
        .eq('branch_id', branch || '').eq('work_date', pv.work_date).eq('shift_id', pv.shift_id)
        .not('note', 'is', null).order('submitted_at', { ascending: false }).limit(3);
      const out = (data || [])
        .filter(r => String(r.note || '').trim())
        .slice(0, limit)
        .map(r => ({ id: r.id, note: String(r.note).trim(), shift_id: r.shift_id, shift_name: pv.name, work_date: r.work_date,
                     emp_name: r.emp_name || '', submitted_at: r.submitted_at }));
      // ★ 14 พ.ย. 69 — ใบตอบรับ: คนผลัดถัดไปเปิดแอปแล้วเห็นข้อความนี้จริง
      //   ส่วนกลางจะได้ตรวจได้ว่าข้อความถึงมือคนรับหรือตกหล่น
      //   เปิดซ้ำไม่ทับเวลาเดิม (ignoreDuplicates) · ตารางยังไม่ได้สร้างก็ไม่ทำให้หน้าพัง
      if (out.length) {
        try {
          await sb.from('shift_note_reads').upsert(
            out.map(x => ({ submit_id: x.id, emp_id: String(emp.emp_id), emp_name: emp.nickname || emp.name || '' })),
            { onConflict: 'submit_id,emp_id', ignoreDuplicates: true });
        } catch (_e) { /* ไม่สำคัญพอที่จะทำให้พนักงานเห็นข้อความไม่ได้ */ }
      }
      return out;
    }catch(e){ return []; }
  }

  // ---- ด่านสแกนออก: ยังไม่ส่งผลัด = ออกงานไม่ได้ ----
  //   ปลอดภัยไว้ก่อน — ถ้าตรวจไม่สำเร็จด้วยเหตุใดก็ตาม จะ "ไม่ล็อก" คนออกงาน
  async function _checkoutShiftGate(empId, row){
    try{
      const wd = row.work_date, sid = row.shift_id || '';
      if (!sid) return null;
      const { data: e } = await sb.from(await _EMPT()).select('is_manager').eq('emp_id', empId).maybeSingle();
      if (e && e.is_manager) return null;                       // ผจก. ไม่ติดล็อก (เป็นคนปลดล็อกให้คนอื่น)
      const { data: ov } = await sb.from('checkout_overrides').select('id,used_at')
        .eq('emp_id', empId).eq('work_date', wd).maybeSingle();
      if (ov){
        try{ if (!ov.used_at) await sb.from('checkout_overrides').update({ used_at: new Date().toISOString() }).eq('id', ov.id); }catch(_e){}
        return null;                                            // ผจก. อนุมัติออกงานฉุกเฉินไว้แล้ว
      }
      // ★ 16 ก.ย. 69 — เดิมใช้ report_shift ตัดสิน ซึ่งผิดหนัก
      //   report_shift คือธง "ส่งแจ้งเตือนเข้ากลุ่มไลน์" ซึ่งปิดไว้กับกะย่อยทุกตัว
      //   (M8/M9/M10/M16/N17/D) ทำให้คนกะย่อยสแกนออกได้ทั้งที่ผลัดยังไม่ส่ง
      //   ใหม่: ใช้ checkout_lock ตั้งจากเมนู "ตั้งค่ากะ" โดยตรง (ดีฟอลต์ = ล็อก)
      //   และนับการส่งผลัดตาม "ผลัดหลัก" (main_shift) เสมอ
      const { data: sh } = await sb.from('shifts').select('*').eq('shift_id', sid).maybeSingle();
      if (sh && sh.checkout_lock === false) return null;        // กะที่ตั้งไว้ว่าไม่ต้องรอส่งผลัด (เช่น Delivery, กะ ผจก.)
      const grp = (sh && (sh.main_shift || sh.shift_id)) || sid;
      const { data: sub } = await sb.from('shift_submits').select('id')
        .eq('work_date', wd).eq('branch_id', row.branch_id || '').eq('shift_id', grp).maybeSingle();
      if (sub) return null;
      const { data: lead } = await sb.from('shift_leads').select('emp_name')
        .eq('work_date', wd).eq('branch_id', row.branch_id || '').eq('shift_id', grp).maybeSingle();
      return { blockedShift:true, shift_id:grp, shift_name:(sh && sh.name) || grp,
        lead_name:(lead && lead.emp_name) || '', work_date: wd };
    }catch(e){ return null; }
  }

  async function checkOut({ empId, shiftId, checkoutBranchId, reason, photoDataUrl }) {
    const today = bangkokDate();
    // หาแถวที่ "ยังเปิดอยู่ล่าสุด" (เช็กอินแล้ว ยังไม่เช็กเอาต์) ภายใน 2 วัน — รองรับกะข้ามคืน (เข้าเมื่อวาน ออกวันนี้)
    // ★ 22 ต.ค. 69 — รองรับกะที่สองของวันเดียวกัน: ถ้ากะที่สองยังไม่ปิด ให้ปิดกะที่สองก่อน
    const _L2 = await _hasLeg2();
    const { data: _rows } = await sb.from('attendance')
      .select('work_date,check_in,check_out,shift_id,branch_id,extend_until' + (_L2 ? ',check_in2,check_out2,shift_id2,branch_id2,extend_until2' : ''))
      .eq('emp_id', empId).not('check_in', 'is', null)
      .gte('work_date', _addDays(today, -2))
      .order('check_in', { ascending: false }).limit(5);
    const _open2 = (_rows || []).find(r => r.check_in2 && !r.check_out2);
    const _open1 = (_rows || []).find(r => r.check_in && !r.check_out);
    const L2 = !!_open2;
    let row = _open2 || _open1 || null;
    if (!row) return { ot_hours: 0, none: true };   // ไม่มีแถวที่ค้างเปิดอยู่
    if (L2) {   // ทำงานกับกะที่สอง — ใช้ค่าของกะนั้นแทน
      row = Object.assign({}, row, {
        check_in: row.check_in2, shift_id: row.shift_id2,
        branch_id: row.branch_id2 || row.branch_id, extend_until: row.extend_until2,
      });
    }
    // ★ 15 ก.ย. 69 — หัวหน้าผลัดยังไม่กดส่งผลัด → คนในผลัดยังออกงานไม่ได้
    const _blk = await _checkoutShiftGate(empId, row);
    if (_blk) return _blk;
    const checkinBranch = row.branch_id || null;
    const crossBranch = !!(checkoutBranchId && checkinBranch && checkoutBranchId !== checkinBranch);
    // ข้ามสาขา แต่ยังไม่ได้ใส่เหตุผล → ขอเหตุผลก่อน (ยังไม่ปิดงาน)
    if (crossBranch && !(reason && String(reason).trim())) {
      return { needReason: true, checkinBranch, checkoutBranch: checkoutBranchId };
    }
    const nowIso = new Date().toISOString();
    const nowMs = Date.now();
    let upd_flag_stale = false;   // ★ แถวค้างข้ามวัน — ไม่คิด OT อัตโนมัติ
    const effShift = row.shift_id || shiftId;
    // ควบกะ: OT คิดจากเวลาเลิก "กะสุดท้าย" ที่จัดเวรไว้วันนั้น (รองรับข้ามคืน) ไม่ใช่กะที่เช็กอิน
    //   แต่ถ้ากำลังปิด "กะที่สอง" ให้คิดจากกะที่สองตัวเดียว (กะแรกปิดไปแล้ว คนละช่วงเวลากัน)
    const { data: daySched } = await sb.from('schedules').select('shift_id').eq('emp_id', empId).eq('work_date', row.work_date);
    const schIds = [...new Set((daySched || []).map(s => s.shift_id).filter(Boolean))];
    const consider = L2 ? (effShift ? [effShift] : []) : (schIds.length ? schIds : (effShift ? [effShift] : []));
    let ot = 0, earlyOutMin = null;
    if (consider.length) {
      const { data: shs } = await sb.from('shifts').select('shift_id,start_time,end_time,no_ot').in('shift_id', consider);
      const shById = {}; (shs || []).forEach(s => { shById[s.shift_id] = s; });
      let lastEndMs = -Infinity, lastShift = null;
      consider.forEach(sid => {
        const s = shById[sid]; if (!s || !s.end_time) return;
        const st = String(s.start_time || '').slice(0, 5), en = String(s.end_time).slice(0, 5);
        const overnight = st && en <= st;                       // กะข้ามคืน: เลิกเช้าวันถัดไป
        const endDate = overnight ? _addDays(row.work_date, 1) : row.work_date;
        const ms = new Date(endDate + 'T' + en + ':00+07:00').getTime();
        if (ms > lastEndMs) { lastEndMs = ms; lastShift = s; }
      });
      if (lastShift && !lastShift.no_ot && lastEndMs > -Infinity) {
        const diff = (nowMs - lastEndMs) / 3600000 - (await _otFreeHours());
        ot = diff > 0 ? Math.round(diff * 100) / 100 : 0;
        // ★ แก้ 15 ก.ย. 69 — กัน OT ปลอมจาก "แถวค้างเปิดข้ามวัน"
        //   เคสจริง: ลืมกดออกเมื่อวาน (auto-close พลาด) วันนี้กดออก → OT พุ่ง 15 ชม.
        //   ถ้าแถวไม่ใช่ของวันนี้ หรือเลยเวลาเลิกกะเกินความยาวกะ → ไม่คิด OT ให้อัตโนมัติ
        //   ต้องให้พนักงานยื่น "แก้เวลาออกจริง" แล้วหัวหน้า/HR อนุมัติแทน
        const _a = String(lastShift.start_time || '').slice(0, 5), _b = String(lastShift.end_time || '').slice(0, 5);
        let _len = null;
        if (_a && _b) { const [h1, m1] = _a.split(':').map(Number), [h2, m2] = _b.split(':').map(Number); _len = (h2 * 60 + m2) - (h1 * 60 + m1); if (_len <= 0) _len += 1440; }
        const _lateBy = (nowMs - lastEndMs) / 60000;                 // เลยเวลาเลิกกะกี่นาที
        // ★ 21 ก.ย. 69 — คนที่กด "ควบกะต่อ/ขอควบกะ" ไว้ ไม่ใช่คนลืมกดออก → ไม่ติด "ปิดช้า"
        //   เดิมควบข้ามคืน (บ่าย→ดึก) กดออกเช้าวันรุ่งขึ้น = คนละวันกับแถว → OT ถูกตัดเป็น 0 ทั้งที่ทำงานจริง
        //   ผ่อนให้เฉพาะเมื่อกดออกไม่เกินเวลาที่กดควบไว้ + 2 ชม.
        const _extMs = row.extend_until ? new Date(row.extend_until).getTime() : null;
        const _inExt = !!(_extMs && isFinite(_extMs) && nowMs <= _extMs + 2 * 3600000);
        const _stale = !_inExt && ((String(row.work_date) !== today) || (_len && _lateBy > _len));
        if (ot > 0 && _stale) {
          const _bad = ot; ot = 0;
          upd_flag_stale = true;
          try {
            await sb.from('activity_log').insert({ action: 'ตรวจพบเวลาผิดปกติ', emp_id: empId, actor: empId,
              detail: 'กดออกงานของวันที่ ' + row.work_date + ' ช้ากว่าเวลาเลิกกะ ' + Math.round(_lateBy) + ' นาที — ระบบไม่คิด OT ' + _bad + ' ชม. ให้อัตโนมัติ โปรดยื่นแก้เวลาออกจริง' });
          } catch (_e) { /* ข้าม */ }
        }
      }
      // ออกก่อนเวลา: กดออกก่อนเวลาเลิก "กะสุดท้าย" → เก็บจำนวนนาทีที่ออกก่อน
      if (lastEndMs > -Infinity && nowMs < lastEndMs) earlyOutMin = Math.round((lastEndMs - nowMs) / 60000);
      // ★ การ์ดกันค่าเพี้ยน: ออกก่อนเวลาเกินความยาวกะ = คำนวณจากกะผิดวัน → ทิ้งค่า แล้วแจ้ง HR
      //   (เคสจริง: เคยได้ early_out_min = 1,407 นาที = 23 ชม. เพราะ work_date ผิดวัน)
      if (earlyOutMin != null && lastShift) {
        const _a = String(lastShift.start_time || '').slice(0, 5), _b = String(lastShift.end_time || '').slice(0, 5);
        let _len = null;
        if (_a && _b) {
          const [h1, m1] = _a.split(':').map(Number), [h2, m2] = _b.split(':').map(Number);
          _len = (h2 * 60 + m2) - (h1 * 60 + m1); if (_len <= 0) _len += 1440;
        }
        if (_len && earlyOutMin > _len) {
          const _bad = earlyOutMin; earlyOutMin = null;
          try {
            await sb.from('activity_log').insert({ action: 'ตรวจพบเวลาผิดปกติ', emp_id: empId,
              detail: 'ออกก่อนเวลา ' + _bad + ' นาที เกินความยาวกะ ' + _len + ' นาที (' + row.work_date + ') — ระบบตัดค่าทิ้ง โปรดตรวจสอบวันที่ของแถวนี้', actor: empId });
          } catch (_e) { /* ข้าม */ }
        }
      }
      if (ot > 16) {                                    // OT เกิน 16 ชม. เป็นไปไม่ได้
        const _badOt = ot; ot = 0;
        try {
          await sb.from('activity_log').insert({ action: 'ตรวจพบเวลาผิดปกติ', emp_id: empId,
            detail: 'OT ' + _badOt + ' ชม. เกินความเป็นไปได้ (' + row.work_date + ') — ระบบตัดเป็น 0 โปรดตรวจสอบ', actor: empId });
        } catch (_e) { /* ข้าม */ }
      }
    }
    const upd = L2
      ? { check_out2: nowIso, ot_hours2: ot, status2: upd_flag_stale ? 'CLOSED_LATE' : 'CLOSED', auto_closed2: false, extend_until2: null }
      : { check_out: nowIso, ot_hours: ot, early_out_min: earlyOutMin, status: upd_flag_stale ? 'CLOSED_LATE' : 'CLOSED', auto_closed: false, extend_until: null };
    // รูปถ่ายตอนออกงาน (เซลฟี) — เก็บแยกจากรูปตอนเข้า
    if (photoDataUrl) {
      try { const _u = await uploadPhoto('attendance-photos', `${empId}/${row.work_date}_out_${Date.now()}.jpg`, photoDataUrl);
            if (L2) upd.checkout_photo_url2 = _u; else upd.checkout_photo_url = _u; } catch (e) { /* ไม่ให้รูปพังการกดออก */ }
    }
    if (checkoutBranchId && !L2) upd.checkout_branch_id = checkoutBranchId;
    if (crossBranch) { if (L2) upd.checkout_note2 = String(reason).trim(); else upd.checkout_note = String(reason).trim(); }
    const { error } = await sb.from('attendance')
      .update(upd)
      .eq('emp_id', empId).eq('work_date', row.work_date);
    if (error) throw error;
    return { ot_hours: ot, work_date: row.work_date, crossBranch, stale: upd_flag_stale };
  }

  // ---------- ควบกะต่อ: เลื่อนเวลาที่ระบบจะปิดงานอัตโนมัติ ----------
  // ★ แก้ 15 ก.ย. 69 — clamp เพดานเวลาควบกะ กันปิด auto-close ถาวร
  async function extendShift({ empId, untilIso }) {
    { const _max = Date.now() + 12 * 3600000;
      const _t = new Date(untilIso).getTime();
      if (!isFinite(_t) || _t > _max) untilIso = new Date(_max).toISOString(); }
    const today = bangkokDate();
    // ★ 22 ต.ค. 69 — กะที่สองที่เปิดค้างก็ต้องเลื่อนเวลาปิดอัตโนมัติได้ (แถวนั้น check_out ของกะแรกไม่ว่าง)
    const _L2 = await _hasLeg2();
    const { data: _rows } = await sb.from('attendance')
      .select('work_date,check_in,check_out' + (_L2 ? ',check_in2,check_out2' : ''))
      .eq('emp_id', empId).not('check_in', 'is', null)
      .gte('work_date', _addDays(today, -2)).order('check_in', { ascending: false }).limit(5);
    const _o2 = (_rows || []).find(r => r.check_in2 && !r.check_out2);
    const row = _o2 || (_rows || []).find(r => r.check_in && !r.check_out) || null;
    if (!row || !row.check_in) return { none: true };
    const { error } = await sb.from('attendance')
      .update(_o2 ? { extend_until2: untilIso, auto_closed2: false } : { extend_until: untilIso, auto_closed: false })
      .eq('emp_id', empId).eq('work_date', row.work_date);
    if (error) throw error;
    return { ok: true, work_date: row.work_date };
  }

  // ---------- สถานะการกดออก (ไว้โชว์การ์ดเตือน/ควบกะ/ยื่นแก้ไข) ----------
  async function getCheckoutState(empId) {
    if (!empId) return { none: true };
    const today = bangkokDate();
    const _L2 = await _hasLeg2();
    const { data: _rs } = await sb.from('attendance')
      .select('work_date,check_in,check_out,shift_id,auto_closed,extend_until' + (_L2 ? ',check_in2,check_out2,shift_id2,auto_closed2,extend_until2' : ''))
      .eq('emp_id', empId).not('check_in', 'is', null)
      .gte('work_date', _addDays(today, -2)).order('check_in', { ascending: false }).limit(5);
    let row = (_rs || [])[0] || null;
    if (!row) return { none: true };
    // ★ 22 ต.ค. 69 — ถ้ากะที่สองของวันนั้นเปิดค้างอยู่ ให้รายงานกะที่สองแทน (หน้าพนักงานจะได้โชว์ปุ่มออกงานถูกกะ)
    const _o2 = (_rs || []).find(r => r.check_in2 && !r.check_out2);
    const isLeg2 = !!_o2;
    if (isLeg2) row = Object.assign({}, _o2, {
      check_in: _o2.check_in2, check_out: _o2.check_out2, shift_id: _o2.shift_id2,
      auto_closed: _o2.auto_closed2, extend_until: _o2.extend_until2, leg2: true,
    });
    let shift = null;
    if (row.shift_id) { const { data: sh } = await sb.from('shifts').select('shift_id,name,start_time,end_time').eq('shift_id', row.shift_id).maybeSingle(); shift = sh || null; }
    // ★ 21 ก.ย. 69 — คำขอควบกะของแถวนี้ (ถ้ามี) + กะที่ควบต่อได้
    let dual = null, dual_candidates = [];
    try {
      const { data: dr } = await sb.from('dual_requests').select('id,extra_shift,status,decide_note,requested_at')
        .eq('emp_id', empId).eq('work_date', row.work_date).order('requested_at', { ascending: false }).limit(1).maybeSingle();
      dual = dr || null;
      if (!row.check_out) dual_candidates = await _dualCandidates(empId, row, shift);
    } catch (_e) { /* ยังไม่ได้รัน dual-requests SQL */ }
    return { row, shift, dual, dual_candidates, leg2: isLeg2 };
  }

  // กะที่ "ต่อจากกะนี้ได้จริง" · ไม่ซ้ำกับเวรที่มีอยู่แล้ว
  function _shMin(t) { const m = String(t || '').match(/(\d{1,2}):(\d{2})/); return m ? (+m[1] * 60 + +m[2]) : null; }
  async function _dualCandidates(empId, row, shift) {
    if (!shift || !shift.end_time) return [];
    const [{ data: shs }, { data: have }] = await Promise.all([
      sb.from('shifts').select('shift_id,name,start_time,end_time,day_value').order('start_time'),
      sb.from('schedules').select('shift_id').eq('emp_id', empId).eq('work_date', row.work_date),
    ]);
    const haveSet = new Set((have || []).map(x => x.shift_id).filter(Boolean)); haveSet.add(row.shift_id);
    const cs = _shMin(shift.start_time), ceRaw = _shMin(shift.end_time);
    const curEnd = (ceRaw != null && cs != null && ceRaw <= cs) ? ceRaw + 1440 : ceRaw;   // นาทีนับจาก 00:00 ของ work_date
    return (shs || []).filter(x => {
      if (haveSet.has(x.shift_id)) return false;
      const s = _shMin(x.start_time), eRaw = _shMin(x.end_time); if (s == null || eRaw == null) return false;
      const e = eRaw <= s ? eRaw + 1440 : eRaw;
      // เริ่มในช่วง 4 ชม. ก่อน ถึง 2 ชม. หลังเลิกกะนี้ (กันกะที่ซ้อนทับเกือบทั้งกะ) และเลิกหลังกะนี้ ≥ 1 ชม.
      return s >= curEnd - 240 && s <= curEnd + 120 && e >= curEnd + 60;
    }).map(x => ({ shift_id: x.shift_id, name: x.name, start_time: String(x.start_time).slice(0, 5), end_time: String(x.end_time).slice(0, 5) }));
  }

  // ---------- ขอควบกะ (รอ HR อนุมัติ) ----------
  // ★ 21 ก.ย. 69 — ระหว่างรออนุมัติ = ยังไม่นับควบ (คิดเป็น OT) · HR อนุมัติแล้วจึงเพิ่มเวรกะที่สอง → นับควบตามกติกาเดิม
  async function requestDualShift({ empId, extraShift }) {
    const emp = await lookupEmployee(empId); if (!emp) throw new Error('ไม่พบรหัสพนักงานนี้');
    const today = bangkokDate();
    const { data: row } = await sb.from('attendance').select('work_date,check_in,check_out,shift_id,branch_id')
      .eq('emp_id', empId).not('check_in', 'is', null).is('check_out', null)
      .gte('work_date', _addDays(today, -2)).order('check_in', { ascending: false }).limit(1).maybeSingle();
    if (!row) throw new Error('ต้องลงเวลาเข้างานอยู่ก่อนจึงขอควบกะได้');
    let shift = null;
    if (row.shift_id) { const { data: sh } = await sb.from('shifts').select('shift_id,name,start_time,end_time').eq('shift_id', row.shift_id).maybeSingle(); shift = sh || null; }
    const cands = await _dualCandidates(empId, row, shift);
    const pick = cands.find(c => c.shift_id === extraShift);
    if (!pick) throw new Error('กะนี้ต่อจากกะที่ทำอยู่ไม่ได้ หรือมีเวรกะนี้อยู่แล้ว');
    const { data: act } = await sb.from('dual_requests').select('id,status').eq('emp_id', empId).eq('work_date', row.work_date).in('status', ['pending', 'approved']).limit(1).maybeSingle();
    if (act && act.status === 'approved') throw new Error('วันนี้ HR อนุมัติควบกะไปแล้ว');
    if (act) {
      const { error } = await sb.from('dual_requests').update({ extra_shift: extraShift, requested_at: new Date().toISOString() }).eq('id', act.id);
      if (error) throw error;
    } else {
      const { error } = await sb.from('dual_requests').insert({
        emp_id: emp.emp_id, emp_name: emp.nickname || emp.name, branch_id: row.branch_id || emp.branch_id || null,
        work_date: row.work_date, base_shift: row.shift_id || null, extra_shift: extraShift, status: 'pending', requested_by: emp.emp_id,
      });
      if (error) throw error;
    }
    // เลื่อนเวลาปิดงานอัตโนมัติไปถึงเลิกกะที่ขอควบ + 1 ชม. (extendShift clamp ไม่เกิน 12 ชม. จากตอนนี้)
    const s = _shMin(pick.start_time), eRaw = _shMin(pick.end_time);
    const endMin = (eRaw <= s ? eRaw + 1440 : eRaw) + 60;
    const base = new Date(row.work_date + 'T00:00:00+07:00').getTime();
    await extendShift({ empId, untilIso: new Date(base + endMin * 60000).toISOString() });
    try { await sb.from('activity_log').insert({ action: 'ขอควบกะ (รอ HR อนุมัติ)', emp_id: emp.emp_id, actor: emp.emp_id, detail: row.work_date + ' · ' + (row.shift_id || '-') + ' + ' + extraShift }); } catch (_e) { }
    return { ok: true, work_date: row.work_date, extra_shift: extraShift, extra_name: pick.name };
  }

  // ---------- ยื่นแก้ไขเวลาออกจริง (กรณีระบบปิดให้/ลืมกด) ----------
  async function requestCheckoutCorrection({ empId, actualIso, reason }) {
    const emp = await lookupEmployee(empId); if (!emp) throw new Error('ไม่พบรหัสพนักงานนี้');
    const today = bangkokDate();
    // หาแถวที่เกี่ยวข้อง: ปิดโดยระบบ หรือ เปิดค้าง ภายใน 2 วัน
    const { data: row } = await sb.from('attendance').select('work_date,check_in,check_out,shift_id,branch_id,auto_closed')
      .eq('emp_id', empId).not('check_in', 'is', null)
      .gte('work_date', _addDays(today, -2)).order('check_in', { ascending: false }).limit(1).maybeSingle();
    if (!row) throw new Error('ไม่พบรายการลงเวลาที่จะแก้ไข');
    if (!actualIso) throw new Error('ระบุเวลาออกจริง');
    const { error } = await sb.from('checkout_corrections').insert({
      emp_id: emp.emp_id, emp_name: emp.nickname || emp.name, work_date: row.work_date,
      branch_id: row.branch_id || emp.branch_id || null, shift_id: row.shift_id || null,
      system_checkout: row.check_out || null, actual_checkout: actualIso, reason: (reason || '').trim() || null, status: 'pending',
    });
    if (error) throw error;
    return { ok: true, work_date: row.work_date };
  }

  // ---------- สถานะการลงเวลาวันนี้ (ไว้สลับปุ่มเข้า/ออก) ----------
  async function todayAttendance(empId) {
    if (!empId) return null;
    const today = bangkokDate();
    const { data } = await sb.from('attendance').select('check_in,check_out,status,late_min,work_date')
      .eq('emp_id', empId).eq('work_date', today).maybeSingle();
    if (data && data.check_in) return data;   // มีแถววันนี้ + เช็กอินแล้ว → ใช้เลย
    // เผื่อกะข้ามคืน: ถ้ายังมีแถวที่ค้างเปิดอยู่ (เข้าเมื่อวานยังไม่ออก) ให้ปุ่มยังเป็น "ออกงาน"
    const { data: open } = await sb.from('attendance').select('check_in,check_out,status,late_min,work_date')
      .eq('emp_id', empId).not('check_in', 'is', null).is('check_out', null)
      .gte('work_date', _addDays(today, -2)).order('check_in', { ascending: false }).limit(1).maybeSingle();
    return open || data || null;
  }

  // ---------- ฐานข้อมูลรอบนี้ของพนักงาน 1 คน (ใช้ร่วมกัน: สถานะของฉัน + ป๊อปอัพหลังลงเวลา) ----------
  // ★ 21 ก.ย. 69 — สูตรวันทำงาน/ขาด/สาย เดียวกับหน้า HR ทุกข้อ (ดู _workDaysFor / _schedMapFor)
  //   เดิม: ขาดนับหัวไม่ถ่วงครึ่งวัน · ไม่ตัดเวรเฉพาะกิจ · ไม่ดูวันเริ่มงาน · วันทำงาน = วันที่จัดเวรแล้วมา
  //   ตัวเลขที่พนักงานเห็นจึงอาจไม่ตรงกับที่ HR/เงินเดือนใช้จริง
  //   refIso = วันอ้างอิงในรอบที่ต้องการ (ไม่ใส่ = รอบปัจจุบัน) — ใช้ดูรอบย้อนหลังใน "ประวัติเวลางานของฉัน"
  async function _empCycleBase(empId, refIso) {
    const today = bangkokDate();
    const cyc = cycleRange21(refIso);
    const endEff = cyc.end < today ? cyc.end : today;
    const [empR, attR, schR, lvR, shR] = await Promise.all([
      sb.from(await _EMPT()).select('emp_id,name,nickname,default_shift,branch_id,weekly_off,photo_url,start_date,end_date,is_manager').eq('emp_id', empId).maybeSingle(),
      sb.from('attendance').select('work_date,check_in,check_out,late_min,status,day_value,shift_id' + (await _legSel())).eq('emp_id', empId).gte('work_date', cyc.start).lte('work_date', endEff),
      sb.from('schedules').select('work_date,shift_id,note').eq('emp_id', empId).gte('work_date', cyc.start).lte('work_date', endEff),
      sb.from('leaves').select('start_date,end_date,status').eq('emp_id', empId).eq('status', 'approved').lte('start_date', cyc.end).gte('end_date', cyc.start),
      sb.from('shifts').select('shift_id,day_value,start_time,end_time'),
    ]);
    if (empR.error) throw empR.error;
    if (!empR.data) throw new Error('ไม่พบรหัสพนักงานนี้');
    const emp = empR.data;
    const att = attR.data || [];
    const worked = new Set(att.filter(a => a.check_in).map(a => a.work_date));
    const myLeaves = lvR.data || [];
    const onLeave = d => myLeaves.some(l => d >= l.start_date && d <= (l.end_date || l.start_date));
    let leave_days = 0;
    myLeaves.forEach(l => {
      const s = l.start_date < cyc.start ? cyc.start : l.start_date;
      const e = (l.end_date || l.start_date) > endEff ? endEff : (l.end_date || l.start_date);
      if (s <= e) leave_days += _daysBetween(s, e);
    });
    const dvOf = _dvFn(shR.data), hrMap = _shiftHoursMap(shR.data);
    const schOk = _dropPhantom(schR.data, att, empId);
    const schedMap = _schedMapFor(schOk, emp, today);
    const abs = _absentOf(schedMap, worked, onLeave, dvOf);
    // ★ 22 ต.ค. 69 — สายในกะที่สองของวันเดียวกันก็คือสาย 1 ครั้ง
    const late = att.filter(a => a.check_in && a.late_min > 0)
      .concat(att.filter(a => a.check_in2 && a.late_min2 > 0).map(a => Object.assign({}, a, { late_min: a.late_min2 })));
    return {
      today, cyc, emp, att, worked, onLeave, dvOf, schedMap,
      todayRow: att.find(a => a.work_date === today),
      late_count: late.length,
      late_total: late.reduce((s, a) => s + (a.late_min || 0), 0),
      absent: abs.weighted,
      days_should: Math.round(Object.keys(schedMap).reduce((s, d) => s + dvOf(schedMap[d]), 0) * 10) / 10,
      days_worked: _workDaysFor(att, schOk, dvOf, hrMap, !!emp.is_manager),
      leave_days,
    };
  }

  // ---------- สถานะของฉัน (พนักงานตรวจวินัยตนเอง — ไม่แสดง OT) ----------
  async function selfStatus(empId) {
    const b = await _empCycleBase(empId);
    const t = b.todayRow;
    // ★ สถานะวินัย = เฉพาะเอกสารที่ HR ออกแล้ว (ไม่เดาจากจำนวนครั้งที่สาย/ขาดอีกต่อไป)
    const level = await _discIssuedFor(empId);
    return {
      emp: b.emp, cycle: b.cyc,
      today: {
        checked_in: !!(t && t.check_in),
        check_in_time: (t && t.check_in) ? _fmtTime(t.check_in) : null,
        late_min: t ? (t.late_min || 0) : 0,
        status: t ? t.status : null,
      },
      stats: { days_worked: b.days_worked, days_should: b.days_should, late_count: b.late_count, late_total: b.late_total, absent: b.absent, leave_days: b.leave_days },
      level,
    };
  }

  // ---------- ★ 23 พ.ย. 69 — ประวัติเวลางานย้อนหลังของตัวเอง ----------
  //   เจตนา: ให้พนักงานเปิดดูรอบที่ผ่านมาเองได้ตอนสลิปออก จะได้ตรวจวัน/สาย/ขาด/ลา/OT เทียบกันเองก่อนมาถาม
  //   ตั้งใจ "ไม่คิดเลขใหม่" — ใช้ชุดเดียวกับที่ HR และหน้าตรวจเงินเดือนใช้ (_empCycleBase + reviewShiftDetail)
  //   ถ้าสองที่คิดคนละสูตร พนักงานจะเห็นเลขไม่ตรงกับสลิปแล้วกลายเป็นเรื่องแทน
  //   ไม่มีตัวเงินในนี้โดยตั้งใจ (ค่าแรง/OT เป็นบาท/ยอดสุทธิ อยู่ในตารางเงินเดือนซึ่งไม่เปิดให้แอปพนักงาน)
  const MYHIST_BACK = 2;            // ย้อนหลังได้ถึง 2 รอบก่อนหน้า → รวมรอบปัจจุบันเป็น 3 รอบ
  const _THM = ['ม.ค.','ก.พ.','มี.ค.','เม.ย.','พ.ค.','มิ.ย.','ก.ค.','ส.ค.','ก.ย.','ต.ค.','พ.ย.','ธ.ค.'];
  function _cycLabel(c) {
    const s = c.start.split('-'), e = c.end.split('-');
    return (+s[2]) + ' ' + _THM[+s[1] - 1] + ' – ' + (+e[2]) + ' ' + _THM[+e[1] - 1] + ' ' + String(+e[0] + 543).slice(2);
  }
  // ============================================================
  // ★ 24 พ.ย. 69 — พนักงานดีเด่น ฝั่งพนักงาน
  //   เดิมฝั่งพนักงานไม่รู้เลยว่าตัวเองได้รางวัล (คำว่า "ดีเด่น" ไม่มีในแอปพนักงานสักที่)
  //   ทั้งสามฟังก์ชันนี้ "พังเงียบ" ได้หมด — ยังไม่ได้รัน star_awards.sql / star_seen.sql
  //   ก็แค่ไม่มีอะไรโผล่ ไม่ทำให้หน้าลงเวลาล้ม
  // ============================================================
  // ============================================================
  // ★ 26 พ.ย. 69 — หน้าที่ตามตำแหน่ง (Job Description) · แบ่งตามช่วงเวลาในกะ
  //   เนื้อหาถอดจากคู่มือ QSS Standard ตารางที่ 7-8 ซึ่งเป็นลิขสิทธิ์ CP ALL / ปัญญธารา
  //   repo นี้เป็น public จึง "ไม่ฝังเนื้อหาไว้ในโค้ด" — เก็บในฐานข้อมูลอย่างเดียว
  //   ไฟล์ติดตั้งอยู่ใน _local-ห้ามอัป-github/job_desc.sql (เนื้อหา)
  //   กับ supabase/job_desc_cfg.sql (ตั้งค่าเวลา/รถส่งของ ไม่มีเนื้อหาคู่มือ ขึ้น repo ได้)
  //
  //   พังเงียบได้ทุกชั้น:
  //     ยังไม่รัน job_desc.sql      → missing:true ให้หน้าเว็บขึ้นข้อความบอก ไม่ใช่หน้าพัง
  //     ยังไม่รัน job_desc_cfg.sql  → เวลาคำนวณจากตาราง shifts ให้เอง รถส่งของขึ้นรวมในรายการปกติ
  // ============================================================
  const _JD_ROLE_ORDER = ['mgr', 'asst', 'ctrl', 'staff', 'cashier', 'rider'];
  const _JD_SHIFT_NAME = { m: 'ผลัดเช้า', a: 'ผลัดบ่าย', n: 'ผลัดดึก', mng: 'กะผู้จัดการ' };
  const _JD_BAND = [
    { name: 'ก่อนเข้างาน', sub: 'ถึงร้านก่อนเริ่มกะ' },
    { name: 'ต้นผลัด', sub: 'รับมอบผลัด' },
    { name: 'ระหว่างผลัด', sub: 'งานหลักของกะ' },
    { name: 'กลางผลัด', sub: 'เวลาพัก' },
    { name: 'ก่อนหมดกะ', sub: 'ปิดผลัดและส่งผลัด' },
    { name: 'หลังปิดผลัด', sub: 'ก่อนออกจากร้าน' },
    { name: 'งานที่ไม่ผูกกับผลัด', sub: 'ทำเมื่อถึงรอบ' },
  ];
  const _JD_DAY = ['', 'จ', 'อ', 'พ', 'พฤ', 'ศ', 'ส', 'อา'];

  function _jdMin(hhmm) {
    const m = String(hhmm || '').match(/^(\d{1,2}):(\d{2})/);
    return m ? (+m[1] * 60 + +m[2]) : null;
  }
  function _jdHM(min) {
    const v = ((min % 1440) + 1440) % 1440;
    return String(Math.floor(v / 60)).padStart(2, '0') + ':' + String(v % 60).padStart(2, '0');
  }
  // เวลาเริ่มต้นของแต่ละช่วง คำนวณจากเวลากะจริงในตาราง shifts
  function _jdBandTimes(sh) {
    const a = _jdMin(sh && sh.start_time), b0 = _jdMin(sh && sh.end_time);
    if (a == null || b0 == null) return ['', '', '', '', '', '', ''];
    const b = (b0 <= a) ? b0 + 1440 : b0;              // กะข้ามคืน
    return [_jdHM(a - 30), _jdHM(a), _jdHM(a + 30), _jdHM(a + Math.floor((b - a) / 2)),
      _jdHM(b - 30), _jdHM(b), ''];
  }
  // วันนี้ตามเวลาไทย คืนค่า จ=1 … อา=7
  function _jdToday() {
    try {
      const d = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Bangkok' }));
      return d.getDay() === 0 ? 7 : d.getDay();
    } catch (_e) { const d = new Date(); return d.getDay() === 0 ? 7 : d.getDay(); }
  }
  function _jdDays(s) {
    return String(s || '').split(',').map(x => parseInt(x, 10)).filter(x => x >= 1 && x <= 7);
  }

  function _jdGroup(rows, shiftsById, bandOv, deliv) {
    const byRole = {};
    (rows || []).forEach(r => {
      const R = byRole[r.role] || (byRole[r.role] = { role: r.role, role_name: r.role_name, shifts: {} });
      const sk = r.shift || '';
      const S = R.shifts[sk] || (R.shifts[sk] = { key: sk, bands: {} });
      const bn = Math.max(0, Math.min(6, Number(r.band) || 0));
      const B = S.bands[bn] || (S.bands[bn] = { no: bn, secs: {} });
      const ak = r.area || r.stage || '';
      const G = B.secs[ak] || (B.secs[ak] = { name: ak, items: [] });
      const dv = r.vendor ? (deliv[r.vendor] || null) : null;
      G.items.push({
        item: r.item, freq: r.freq, note: r.note, ref: r.ref, stage: r.stage,
        only_shift: r.only_shift || '', vendor: r.vendor || '',
        deliv: dv ? { days: _jdDays(dv.days), shift: dv.shift || '', at: dv.at_time || '', note: dv.note || '' } : null,
      });
    });
    const shOrder = { mng: 0, m: 1, a: 2, n: 3, '': 9 };
    return _JD_ROLE_ORDER.filter(k => byRole[k]).concat(Object.keys(byRole).filter(k => _JD_ROLE_ORDER.indexOf(k) < 0))
      .map(k => {
        const R = byRole[k];
        return {
          role: R.role, role_name: R.role_name,
          shifts: Object.keys(R.shifts).map(x => R.shifts[x])
            .sort((a, b) => (shOrder[a.key] === undefined ? 5 : shOrder[a.key]) - (shOrder[b.key] === undefined ? 5 : shOrder[b.key]))
            .map(S => {
              const sh = shiftsById[String(S.key).toUpperCase()] || null;
              const def = _jdBandTimes(sh);
              const bands = Object.keys(S.bands).map(x => S.bands[x]).sort((a, b) => a.no - b.no).map(B => {
                const ov = bandOv[S.key + '|' + B.no];
                const secs = Object.keys(B.secs).map(x => B.secs[x]);
                return {
                  no: B.no, name: _JD_BAND[B.no].name, sub: _JD_BAND[B.no].sub,
                  at: ov || def[B.no] || '', custom: !!ov,
                  secs: secs, count: secs.reduce((n, g) => n + g.items.length, 0),
                };
              });
              return {
                key: S.key,
                name: _JD_SHIFT_NAME[S.key] || (R.role === 'rider' ? 'ทุกผลัด' : 'งานที่ไม่ผูกกับผลัด'),
                start: sh ? String(sh.start_time || '').slice(0, 5) : '',
                end: sh ? String(sh.end_time || '').slice(0, 5) : '',
                bands: bands, count: bands.reduce((n, b) => n + b.count, 0),
              };
            }),
        };
      });
  }

  // branchId ว่าง = ใช้ค่ากลาง (ยังโชว์ได้ปกติ แค่ไม่มีตารางรถส่งของของสาขา)
  async function jobDesc(branchId) {
    let rows;
    try {
      const { data, error } = await sb.from('job_desc')
        .select('role,role_name,shift,band,stage,area,item,freq,note,ref,only_shift,vendor,sort')
        .eq('active', true).order('sort');
      if (error || !data || !data.length) return { ok: false, missing: true, roles: [] };
      rows = data;
    } catch (_e) { return { ok: false, missing: true, roles: [] }; }

    const shiftsById = {};
    try {
      const { data: sh } = await sb.from('shifts').select('shift_id,name,start_time,end_time,main_shift');
      (sh || []).forEach(s => { if (s.main_shift && String(s.main_shift) === String(s.shift_id)) shiftsById[String(s.shift_id).toUpperCase()] = s; });
    } catch (_e) { }

    const bandOv = {};
    try {
      const { data: bd } = await sb.from('job_desc_band').select('branch_id,shift,band,at_time')
        .in('branch_id', ['', String(branchId || '')]);
      (bd || []).sort((a, b) => String(a.branch_id).length - String(b.branch_id).length)   // สาขาทับค่ากลาง
        .forEach(x => { if (x.at_time) bandOv[x.shift + '|' + x.band] = String(x.at_time).slice(0, 5); });
    } catch (_e) { }

    const deliv = {};
    if (branchId) {
      try {
        const { data: dv } = await sb.from('job_desc_delivery')
          .select('vendor,days,shift,at_time,note').eq('branch_id', String(branchId)).eq('active', true);
        (dv || []).forEach(x => { deliv[x.vendor] = x; });
      } catch (_e) { }
    }
    return { ok: true, today: _jdToday(), dayName: _JD_DAY[_jdToday()], roles: _jdGroup(rows, shiftsById, bandOv, deliv) };
  }

  // ---------- หน้าตั้งค่า (HR / ผจก. ของสาขาตัวเอง) ----------
  async function jobDescCfg(branchId) {
    const out = { ok: true, missing: false, bands: {}, defaults: {}, deliv: [], shifts: [] };
    try {
      const { data: sh } = await sb.from('shifts').select('shift_id,name,start_time,end_time,main_shift').order('start_time');
      (sh || []).forEach(s => {
        if (s.main_shift && String(s.main_shift) === String(s.shift_id)) {
          const k = String(s.shift_id).toLowerCase();
          out.shifts.push({ key: k, name: _JD_SHIFT_NAME[k] || s.name || s.shift_id, start: String(s.start_time || '').slice(0, 5), end: String(s.end_time || '').slice(0, 5) });
          out.defaults[k] = _jdBandTimes(s);
        }
      });
    } catch (_e) { }
    try {
      const { data: bd, error } = await sb.from('job_desc_band').select('branch_id,shift,band,at_time').eq('branch_id', String(branchId || ''));
      if (error) out.missing = true;
      (bd || []).forEach(x => { out.bands[x.shift + '|' + x.band] = String(x.at_time || '').slice(0, 5); });
    } catch (_e) { out.missing = true; }
    try {
      const { data: dv, error } = await sb.from('job_desc_delivery')
        .select('id,vendor,days,shift,at_time,note,active,sort').eq('branch_id', String(branchId || '')).order('sort');
      if (error) out.missing = true;
      out.deliv = dv || [];
    } catch (_e) { out.missing = true; }
    out.bandNames = _JD_BAND;
    return out;
  }
  // at ว่าง = ลบค่าที่ตั้งเอง กลับไปใช้ค่าที่คำนวณจากเวลากะ
  async function jobDescSaveBand(branchId, shift, band, at, by) {
    const b = String(branchId || ''), s = String(shift || ''), n = Number(band);
    const t = String(at || '').trim();
    if (!s || !(n >= 0 && n <= 6)) return { ok: false, error: 'ข้อมูลไม่ครบ' };
    try {
      if (!t) {
        const { error } = await sb.from('job_desc_band').delete().eq('branch_id', b).eq('shift', s).eq('band', n);
        if (error) throw error;
        return { ok: true, cleared: true };
      }
      if (!/^\d{1,2}:\d{2}$/.test(t)) return { ok: false, error: 'รูปแบบเวลาต้องเป็น ชช:นน เช่น 06:30' };
      const { error } = await sb.from('job_desc_band')
        .upsert({ branch_id: b, shift: s, band: n, at_time: t, updated_at: new Date().toISOString(), updated_by: String(by || '') },
          { onConflict: 'branch_id,shift,band' });
      if (error) throw error;
      return { ok: true };
    } catch (e) { return { ok: false, error: (e && e.message) || 'บันทึกไม่สำเร็จ' }; }
  }
  async function jobDescSaveDelivery(row, by) {
    if (!row || !row.id) return { ok: false, error: 'ไม่พบรายการ' };
    const t = String(row.at_time || '').trim();
    if (t && !/^\d{1,2}:\d{2}$/.test(t)) return { ok: false, error: 'รูปแบบเวลาต้องเป็น ชช:นน เช่น 21:00' };
    try {
      const { error } = await sb.from('job_desc_delivery').update({
        days: String(row.days || ''), shift: String(row.shift || ''), at_time: t,
        note: String(row.note || ''), updated_at: new Date().toISOString(), updated_by: String(by || ''),
      }).eq('id', row.id);
      if (error) throw error;
      return { ok: true };
    } catch (e) { return { ok: false, error: (e && e.message) || 'บันทึกไม่สำเร็จ' }; }
  }

  const _STAR_COLS = 'cycle,branch_id,emp_id,emp_name,amount,note,awarded_by,awarded_at';
  async function myStarAwards(empId) {
    if (!empId) return [];
    // ลองดึง seen_at ก่อน · ถ้ายังไม่ได้รัน star_seen.sql คอลัมน์ยังไม่มี ให้ถอยไปชุดเดิม
    for (const cols of [_STAR_COLS + ',seen_at', _STAR_COLS]) {
      try {
        const { data, error } = await sb.from('star_awards').select(cols)
          .eq('emp_id', String(empId)).order('cycle', { ascending: false }).limit(36);
        if (!error) return (data || []).slice()
          .sort((a, b) => String(b.cycle || '').localeCompare(String(a.cycle || '')));
      } catch (_e) { /* ลองชุดถัดไป */ }
    }
    return [];
  }
  // คนที่ได้รางวัลในสาขาเดียวกัน (รอบล่าสุดที่สาขานั้นมีผู้ได้รับ) — ให้เพื่อนร่วมสาขาเห็นด้วย
  async function branchStars(branchId) {
    if (!branchId) return { cycle: '', rows: [] };
    try {
      const { data, error } = await sb.from('star_awards')
        .select('cycle,branch_id,emp_id,emp_name,amount')
        .eq('branch_id', String(branchId)).order('cycle', { ascending: false }).limit(24);
      if (error) return { cycle: '', rows: [] };
      const rows = (data || []).slice().sort((a, b) => String(b.cycle || '').localeCompare(String(a.cycle || '')));
      if (!rows.length) return { cycle: '', rows: [] };
      const top = rows[0].cycle;
      return { cycle: top, rows: rows.filter(r => String(r.cycle) === String(top)) };
    } catch (_e) { return { cycle: '', rows: [] }; }
  }
  // บันทึกว่า "ดูฉากฉลองแล้ว" — เก็บในฐานข้อมูลเพื่อไม่ให้เด้งซ้ำตอนเปลี่ยนเครื่อง
  //   ยังไม่ได้รัน star_seen.sql → ถอยไปจำในเครื่องแทน (ดีกว่าเด้งซ้ำทุกครั้ง)
  function _starSeenKey(empId, cycle) { return 'starseen:' + empId + ':' + cycle; }
  function starSeenLocal(empId, cycle) {
    try { return localStorage.getItem(_starSeenKey(empId, cycle)) === '1'; } catch (_e) { return false; }
  }
  async function markStarSeen(empId, cycle) {
    if (!empId || !cycle) return false;
    try { localStorage.setItem(_starSeenKey(empId, cycle), '1'); } catch (_e) {}
    try {
      const { error } = await sb.rpc('star_mark_seen', { p_emp: String(empId), p_cycle: String(cycle) });
      return !error;
    } catch (_e) { return false; }
  }

  function myHistoryCycles() {
    const out = [];
    for (let b = 0; b <= MYHIST_BACK; b++) {
      const c = reviewCycleRange(b);
      out.push({ back: b, start: c.start, end: c.end, label: _cycLabel(c), current: b === 0 });
    }
    return out;
  }
  async function myWorkHistory(empId, back) {
    if (!empId) throw new Error('ไม่พบรหัสพนักงาน');
    const b = Math.max(0, Math.min(MYHIST_BACK, parseInt(back, 10) || 0));
    const cyc = reviewCycleRange(b);
    const [base, det, lvR, scfgR, srR, sbR, seR, stH] = await Promise.all([
      _empCycleBase(empId, cyc.start),
      reviewShiftDetail(empId, b),
      sb.from('leaves').select('leave_id,start_date,end_date,type,reason,status,hr_note')
        .eq('emp_id', empId).lte('start_date', cyc.end).gte('end_date', cyc.start).order('start_date'),
      sb.from('score_config').select('*').eq('id', 1).maybeSingle(),
      sb.from('score_rules').select('*').order('sort'),
      sb.from('score_bands').select('*').order('sort'),
      sb.from('score_events').select('*').eq('emp_id', empId).gte('event_date', cyc.start).lte('event_date', cyc.end),
      _loadSettings(),
    ]);
    // ★ 31 ธ.ค. 69 — รอบที่ปิดไปแล้วต้องบอกด้วยว่า "ได้เบี้ยวินัยไหม และถ้าไม่ได้ เพราะอะไร"
    //   ไม่งั้นวันที่สลิปออก พนักงานเห็นเงินไม่มีเบี้ย แต่เปิดแอปมาก็ไม่มีที่ไหนอธิบายเลย
    //   (หน้าคะแนนหลักโชว์ "รอบปัจจุบัน" เสมอ จึงคนละรอบกับสลิปที่เพิ่งได้)
    let bonusInfo = null;
    try {
      const _sc = _computeScore({ cfg: scfgR.data, rules: srR.data, bands: sbR.data, events: seR.data,
        att: base.att, schedMap: base.schedMap, dvOf: base.dvOf, worked: base.worked, onLeave: base.onLeave,
        daysWorked: base.days_worked, minWD: Number(stH.min_work_days || 0),
        minWDpen: Number(stH.min_work_days_penalty || 0),
        dedFrom: _dedFromFor(cyc, stH), disc: stH, cycEnd: cyc.end });
      if (_sc && _sc.enabled !== false) bonusInfo = {
        score: _sc.score, band_label: _sc.band_label, band_color: _sc.band_color,
        amount: _sc.bonus, amount_band: _sc.bonus_full,
        cut: _sc.bonus_cut, why: _sc.bonus_cut_why, pending: _sc.bonus_days_pending,
        min_days: Number(stH.min_work_days || 0), ded_from: _sc.ded_from || null };
    } catch (_e) { }
    const rows = det.rows || [];
    const r1 = n => Math.round(n * 10) / 10;
    return {
      ok: true, back: b, cycle: { start: cyc.start, end: cyc.end, label: _cycLabel(cyc) },
      options: myHistoryCycles(),
      closed: cyc.end < bangkokDate(),          // รอบปิดแล้ว = ตัวเลขนิ่ง เทียบสลิปได้
      bonus: bonusInfo,                         // เบี้ยวินัยของรอบนั้น + เหตุผลถ้าไม่ได้
      summary: {
        days_worked: base.days_worked, days_should: base.days_should,
        late_count: base.late_count, late_total: base.late_total,
        absent: base.absent, leave_days: base.leave_days,
        ot_hours: det.ot_total, ot_whole: det.ot_whole,
        present_days: rows.filter(x => x.has_att && x.check_in).length,
        early_out_total: rows.reduce((s, x) => s + (x.early_out_min || 0), 0),
        no_checkout: rows.filter(x => x.check_in && !x.check_out).length,
        ot_days: rows.filter(x => (x.ot_counted || 0) > 0).length,
        dual_days: rows.filter(x => x.dual && x.dual.credited).length,
      },
      days: rows.map(x => ({
        work_date: x.work_date, shift_name: x.shift_name, status: x.status,
        check_in: x.check_in, check_out: x.check_out, act_hr: x.act_hr,
        late_min: x.late_min, early_out_min: x.early_out_min,
        ot_hours: r1(x.ot_hours || 0), ot_counted: r1(x.ot_counted || 0),
        day_value: x.day_value, day_note: x.day_note || '',
        leave_type: x.leave_type, is_holiday: x.is_holiday, holiday_name: x.holiday_name,
        dual: x.dual ? { shifts: x.dual.shifts, credited: x.dual.credited } : null,
      })),
      leaves: (lvR.data || []).map(l => ({
        start_date: l.start_date, end_date: l.end_date || l.start_date, type: l.type || 'ลา',
        status: l.status, reason: l.reason || '', hr_note: l.hr_note || '',
      })),
    };
  }

  // ---------- ★ 19 พ.ย. 69 — ผลงานขายในกะของตัวเอง (พนักงานดูของตัวเองได้) ----------
  //   ใช้หลักเดียวกับหน้า "ผลงานรายคน" ของ HR เป๊ะ ๆ ตัวเลขสองที่จะได้ตรงกันเวลามาถาม:
  //     · ยอดเป็นผลงานของทั้งกะ → ยอดของกะไหนที่เราลงเวลาเข้างานจริง ถือเป็นของเราด้วย
  //     · เทียบกับค่าเฉลี่ยของผลัดเดียวกัน สาขาเดียวกัน ในรอบนี้ (ไม่เอายอดกะดึกไปชนกะบ่าย)
  //   ตั้งใจไม่ส่งข้อมูลรายคนของเพื่อนกลับมา — พนักงานเห็นแต่ของตัวเองเทียบค่าเฉลี่ย
  const MYSALES_MIN = 5;
  const _mySaleShift = { 'เช้า': 'M', 'บ่าย': 'A', 'ดึก': 'N' };
  async function mySalesPerf(empId) {
    const b = await _empCycleBase(empId);
    const cyc = b.cyc, today = b.today;
    const endEff = cyc.end < today ? cyc.end : today;
    // สาขาที่เราไปลงเวลาในรอบนี้ (ปกติสาขาเดียว แต่มีกดข้ามสาขาได้)
    const myAtt = (await sb.from('attendance').select('work_date,shift_id,branch_id,check_in')
      .eq('emp_id', empId).not('check_in', 'is', null)
      .gte('work_date', cyc.start).lte('work_date', endEff)).data || [];
    const brs = [...new Set(myAtt.map(a => String(a.branch_id || b.emp.branch_id || '')).filter(Boolean))];
    if (!brs.length) return { ok: true, cycle: cyc, shifts: 0, enough: false, rows: [] };
    const [salesR, shR] = await Promise.all([
      sb.from('sales_daily').select('branch_id,sale_date,shift,target_total,sales_total,customers,allcafe_cups,delivery_bills,extra')
        .in('branch_id', brs).gte('sale_date', cyc.start).lte('sale_date', endEff),
      sb.from('shifts').select('shift_id,main_shift'),
    ]);
    const grpOf = {}; (shR.data || []).forEach(x => { grpOf[x.shift_id] = x.main_shift || x.shift_id; });
    const exNum = (ex, k) => { try { const a = ex && ex[k]; return Array.isArray(a) ? (+a[a.length - 1] || 0) : (+a || 0); } catch (e) { return 0; } };
    const SANE = 2000000;
    const rows = (salesR.data || []).filter(x => _mySaleShift[x.shift] && (+x.sales_total || 0) > 0 && (+x.sales_total || 0) <= SANE)
      .map(x => ({ branch_id: String(x.branch_id), sale_date: x.sale_date, shift: x.shift, code: _mySaleShift[x.shift],
        sale: +x.sales_total || 0, tgt: +x.target_total || 0, customers: +x.customers || 0,
        cafe: +x.allcafe_cups || 0, deliv: +x.delivery_bills || 0,
        jeeb: exNum(x.extra, 'khanomjeeb'), salapao: exNum(x.extra, 'salapao') }));
    // ★ 19 พ.ย. 69 — ยอดขายที่คีย์ตกหลัก (เช่น 26.904 แทน 26,904) ตัดทิ้งทั้งแถว
    //   ไม่งั้นกะนั้นจะถูกนับเป็นกะที่ยอดตกของเรา ทั้งที่เป็นเลขพิมพ์ผิดในแบบฟอร์ม
    let rows2 = rows;
    { const g = {};
      rows2.forEach(x => { if (x.sale > 0) (g[x.branch_id + '|' + x.shift] || (g[x.branch_id + '|' + x.shift] = [])).push(x.sale); });
      const mm = {}; Object.keys(g).forEach(k => { const a = g[k].sort((p, q) => p - q); mm[k] = a[a.length >> 1]; });
      rows2 = rows2.filter(x => { const m = mm[x.branch_id + '|' + x.shift] || 0; return !(m > 0 && x.sale < m / 10); }); }
    // เป้าที่คีย์ผิด → ไม่เอามาคิด % (เทียบกับค่ากลางของสาขานั้น × ผลัดนั้น)
    const med = {};
    { const g = {};
      rows2.forEach(x => { if (x.tgt > 0) (g[x.branch_id + '|' + x.shift] || (g[x.branch_id + '|' + x.shift] = [])).push(x.tgt); });
      Object.keys(g).forEach(k => { const a = g[k].sort((p, q) => p - q); med[k] = a[a.length >> 1]; }); }
    // ตัวเชียร์ขายที่คีย์ผิดหน่วย → ถือว่าไม่มีข้อมูล (null)
    const CH = ['cafe', 'jeeb', 'salapao', 'deliv'];
    { const g = {};
      rows2.forEach(x => { const k = x.branch_id + '|' + x.shift; const o = g[k] || (g[k] = { cafe: [], jeeb: [], salapao: [], deliv: [] });
        CH.forEach(f => { if (x[f] > 0) o[f].push(x[f]); }); });
      rows2.forEach(x => { const o = g[x.branch_id + '|' + x.shift] || {};
        CH.forEach(f => { const a = (o[f] || []).sort((p, q) => p - q); const m = a.length ? a[a.length >> 1] : 0;
          if (m > 0 && x[f] > m * 10) x[f] = null; }); }); }
    rows2.forEach(x => {
      const m = med[x.branch_id + '|' + x.shift] || 0;
      const tok = x.tgt > 0 && m > 0 && x.tgt >= m / 3 && x.tgt <= m * 3;
      x.pct = tok ? (x.sale / x.tgt * 100) : null;
    });
    // จำนวนลูกค้า: ปัดเศษทศนิยม · ค่าที่สลับช่องกับ "ยอดต่อหัว" ถือว่าไม่มีข้อมูล (กติกาเดียวกับหน้า HR)
    { const g = {};
      rows2.forEach(x => { if (x.customers > 0) (g[x.branch_id + '|' + x.shift] || (g[x.branch_id + '|' + x.shift] = [])).push(Math.round(x.customers)); });
      const mm = {}; Object.keys(g).forEach(k => { const a = g[k].sort((p, q) => p - q); mm[k] = a[a.length >> 1]; });
      rows2.forEach(x => { x.customers = Math.round(x.customers || 0);
        const m = mm[x.branch_id + '|' + x.shift] || 0;
        if (m > 0 && x.customers > 0 && (x.customers < m / 3 || x.customers > m * 3)) x.customers = 0;
        x.head = x.customers > 0 ? (x.sale / x.customers) : null; }); }
    // ค่าเฉลี่ยของผลัดเดียวกัน สาขาเดียวกัน (ฐานเทียบ)
    const avg = (a) => { const v = a.filter(z => z != null && isFinite(z)); return v.length ? v.reduce((s, z) => s + z, 0) / v.length : null; };
    const base = {};
    rows2.forEach(x => { const k = x.branch_id + '|' + x.shift; (base[k] || (base[k] = [])).push(x); });
    const baseAvg = {};
    Object.keys(base).forEach(k => { const L = base[k];
      baseAvg[k] = { n: L.length, sale: avg(L.map(x => x.sale)), pct: avg(L.map(x => x.pct)), head: avg(L.map(x => x.head)),
        cafe: avg(L.map(x => x.cafe)), jeeb: avg(L.map(x => x.jeeb)), salapao: avg(L.map(x => x.salapao)), deliv: avg(L.map(x => x.deliv)) }; });
    // กะของเรา
    const byKey = {}; rows2.forEach(x => { byKey[x.branch_id + '|' + x.sale_date + '|' + x.code] = x; });
    const mine = [];
    myAtt.forEach(a => {
      const code = grpOf[a.shift_id] || a.shift_id;
      const x = byKey[String(a.branch_id || b.emp.branch_id || '') + '|' + a.work_date + '|' + code];
      if (x && mine.indexOf(x) < 0) mine.push(x);
    });
    mine.sort((p, q) => p.sale_date < q.sale_date ? 1 : -1);
    const r1 = v => v == null ? null : Math.round(v * 10) / 10;
    const idx = (mineV, baseV) => (mineV != null && baseV > 0) ? Math.round(mineV / baseV * 1000) / 10 : null;
    const byShift = {};
    mine.forEach(x => { byShift[x.shift] = (byShift[x.shift] || 0) + 1; });
    const withT = mine.filter(x => x.pct != null);
    const mAvg = {
      sale: avg(mine.map(x => x.sale)), pct: avg(mine.map(x => x.pct)), head: avg(mine.map(x => x.head)),
      cafe: avg(mine.map(x => x.cafe)), jeeb: avg(mine.map(x => x.jeeb)), salapao: avg(mine.map(x => x.salapao)), deliv: avg(mine.map(x => x.deliv)),
    };
    // ฐานเทียบของเรา = ถัวตามจำนวนกะที่เราเข้าในแต่ละผลัด (เข้าบ่าย 10 ดึก 2 → ฐานหนักไปทางบ่าย)
    const wBase = (f) => { let sw = 0, sv = 0;
      Object.keys(byShift).forEach(sh => { brs.forEach(br => {
        const o = baseAvg[br + '|' + sh]; if (!o || o[f] == null) return;
        const w = byShift[sh]; sw += w; sv += o[f] * w; }); });
      return sw ? sv / sw : null; };
    const B = {}; ['sale', 'pct', 'head', 'cafe', 'jeeb', 'salapao', 'deliv'].forEach(f => { B[f] = wBase(f); });
    return {
      ok: true, cycle: cyc, emp: b.emp, min_shifts: MYSALES_MIN,
      shifts: mine.length, by_shift: byShift, enough: mine.length >= MYSALES_MIN,
      hit: withT.filter(x => x.sale >= x.tgt).length, nt: withT.length,
      me: { sale: Math.round(mAvg.sale || 0), pct: r1(mAvg.pct), head: r1(mAvg.head),
        cafe: r1(mAvg.cafe), jeeb: r1(mAvg.jeeb), salapao: r1(mAvg.salapao), deliv: r1(mAvg.deliv) },
      team: { sale: Math.round(B.sale || 0), pct: r1(B.pct), head: r1(B.head),
        cafe: r1(B.cafe), jeeb: r1(B.jeeb), salapao: r1(B.salapao), deliv: r1(B.deliv) },
      index: { sale: idx(mAvg.sale, B.sale), pct: idx(mAvg.pct, B.pct), head: idx(mAvg.head, B.head),
        cafe: idx(mAvg.cafe, B.cafe), jeeb: idx(mAvg.jeeb, B.jeeb), salapao: idx(mAvg.salapao, B.salapao), deliv: idx(mAvg.deliv, B.deliv) },
      rows: mine.slice(0, 20).map(x => ({ sale_date: x.sale_date, shift: x.shift, sale: x.sale, tgt: x.tgt,
        pct: r1(x.pct), customers: x.customers, head: r1(x.head), cafe: x.cafe, jeeb: x.jeeb, salapao: x.salapao, deliv: x.deliv })),
    };
  }

  // ---------- สถานะเต็มสำหรับป๊อปอัพหลังเช็กอิน (วินัย + คะแนน) ----------
  async function myStatus(empId) {
    const [b, discipline, scfgR, srR, sbR, st] = await Promise.all([
      _empCycleBase(empId),
      _discIssuedFor(empId),          // ★ สถานะมาจากเอกสารที่ HR ออกจริงเท่านั้น
      sb.from('score_config').select('*').eq('id', 1).maybeSingle(),
      sb.from('score_rules').select('*'),
      sb.from('score_bands').select('*'),
      _loadSettings(),
    ]);
    const seR = await sb.from('score_events').select('*').eq('emp_id', empId).gte('event_date', b.cyc.start).lte('event_date', b.cyc.end);
    const t = b.todayRow;
    const todayStatus = { checked_in: !!(t && t.check_in), check_in_time: (t && t.check_in) ? _fmtTime(t.check_in) : null, late_min: t ? (t.late_min || 0) : 0 };
    const score = _computeScore({ cfg: scfgR.data, rules: srR.data, bands: sbR.data, events: seR.data, att: b.att,
      schedMap: b.schedMap, dvOf: b.dvOf, worked: b.worked, onLeave: b.onLeave,
      daysWorked: b.days_worked, minWD: Number(st.min_work_days || 0), minWDpen: Number(st.min_work_days_penalty || 0),
      dedFrom: _dedFromFor(b.cyc, st), disc: st, cycEnd: b.cyc && b.cyc.end });   // ★ 19 ธ.ค. 69 — ต้องตรงกับ hrScoreGet (ดู _dedFromFor)
    return { emp: b.emp, cycle: b.cyc, today: todayStatus, stats: { late_count: b.late_count, late_total: b.late_total, absent: b.absent, leave_days: b.leave_days }, discipline, score };
  }

  // ประกาศที่ HR เขียนถึงพนักงาน (active + ยังไม่หมดอายุ)
  async function getAnnouncements() {
    const today = bangkokDate();
    const { data } = await sb.from('announcements').select('id,message,level,created_at,kind')
      .eq('active', true).or(`expire_date.is.null,expire_date.gte.${today}`)
      .order('created_at', { ascending: false });
    // ประกาศรูปภาพแสดงเป็นสไลด์แยกต่างหาก ไม่เอามาปนกับแบนเนอร์ข้อความ
    return (data || []).filter(a => (a.kind || 'text') !== 'image');
  }

  // ---------- ระบบยืนยันการรับทราบประกาศ ----------
  // ประกาศที่ "ค้างรับทราบ" ของพนักงานคนนี้ (important / mandatory ที่ยังไม่กดรับทราบ)
  //  · normal        = แค่แจ้ง ไม่ต้องรับทราบ (ไม่คืนมาที่นี่)
  //  · important     = ต้องกดรับทราบ
  //  · mandatory     = ต้องกดรับทราบ + ตอบคำถามยืนยันความเข้าใจให้ถูก (บล็อกหน้ารับส่งผลัด)
  async function getPendingAnnouncements(empId, branchId) {
    try {
      const today = bangkokDate();
      const { data: anns } = await sb.from('announcements')
        .select('id,title,message,level,priority,branch_ids,quiz_q,quiz_choices,quiz_answer,created_at')
        .eq('active', true).in('priority', ['important', 'mandatory'])
        .or(`expire_date.is.null,expire_date.gte.${today}`)
        .order('created_at', { ascending: true });
      let list = anns || [];
      // กรองตามสาขา (branch_ids ว่าง = ทุกสาขา)
      if (branchId) {
        list = list.filter(a => {
          const bs = Array.isArray(a.branch_ids) ? a.branch_ids : [];
          return bs.length === 0 || bs.map(String).includes(String(branchId));
        });
      }
      if (!list.length) return [];
      const ids = list.map(a => a.id);
      const { data: acks } = await sb.from('announcement_acks')
        .select('ann_id,acked_at').eq('emp_id', String(empId)).in('ann_id', ids);
      const done = {}; (acks || []).forEach(a => { if (a.acked_at) done[a.ann_id] = true; });
      return list.filter(a => !done[a.id]);
    } catch (e) { console.error('pending announcements', e); return []; }
  }

  // ---------- ผลตรวจงานในกะจากส่วนกลาง: คะแนน + คอมเมนต์ที่ต้องกดรับทราบ ----------
  // ★ 14 พ.ย. 69 — ส่วนกลางตรวจงานรายคนต่อวันแล้วให้คะแนน 1–5 + คอมเมนต์
  //   พนักงานต้องเห็นและกดรับทราบ · ดึงคอมเมนต์รายงานของวันนั้นมาแสดงด้วย
  //   จะได้รู้ว่าโดนติเพราะงานชิ้นไหน ไม่ใช่รู้แค่ว่าคะแนนตก
  async function getPendingHqReviews(empId) {
    try {
      const { data } = await sb.from('shift_day_reviews')
        .select('id,work_date,shift_id,branch_id,score,comment,deduct,reviewer,reviewed_at,'
              + 'tasks_total,tasks_graded,tasks_open,tasks_back,avg_task')
        .eq('emp_id', String(empId)).is('ack_at', null).not('reviewed_at', 'is', null)
        .order('work_date', { ascending: true }).limit(20);
      const rows = data || [];
      if (!rows.length) return [];
      // คอมเมนต์รายงานของวันเดียวกัน
      const dates = [...new Set(rows.map(r => r.work_date))];
      const { data: ts } = await sb.from('task_assignments')
        .select('work_date,shift_id,title,hq_score,hq_comment')
        .eq('emp_id', String(empId)).in('work_date', dates).not('hq_at', 'is', null);
      const byDay = {};
      (ts || []).forEach(t => {
        const k = String(t.work_date) + '|' + String(t.shift_id || '');
        (byDay[k] = byDay[k] || []).push(t);
      });
      return rows.map(r => Object.assign({}, r, {
        tasks: byDay[String(r.work_date) + '|' + String(r.shift_id || '')] || [],
      }));
    } catch (e) { console.error('pending hq reviews', e); return []; }
  }

  async function ackHqReview(id, empId, note) {
    try {
      const { data: row } = await sb.from('shift_day_reviews').select('id,emp_id').eq('id', id).maybeSingle();
      if (!row) return { ok: false, error: 'ไม่พบรายการนี้' };
      if (String(row.emp_id) !== String(empId)) return { ok: false, error: 'รายการนี้ไม่ใช่ของคุณ' };
      const { error } = await sb.from('shift_day_reviews').update({
        ack_at: new Date().toISOString(),
        ack_note: (note || '').slice(0, 500) || null,
        ack_device: (navigator.userAgent || '').slice(0, 120),
      }).eq('id', id);
      if (error) throw error;
      try { await sb.from('activity_log').insert({ action: 'รับทราบผลตรวจงานในกะ', emp_id: String(empId), detail: (note || '').slice(0, 200), actor: String(empId) }); } catch (_e) { }
      return { ok: true };
    } catch (e) { console.error('ack hq review', e); return { ok: false, error: 'บันทึกไม่สำเร็จ' }; }
  }

  // ---------- เคสวินัย: การดำเนินการที่พนักงานต้องกดรับทราบ ----------
  async function getPendingDiscAcks(empId) {
    try {
      const { data } = await sb.from('disc_actions')
        .select('id,action_type,level_name,reason,detail,score,band_label,late_count,late_total,absent_count,warning_id,performed_by,performed_role,performed_at,photos,status')
        .eq('emp_id', String(empId)).eq('need_ack', true).is('ack_at', null)
        .order('performed_at', { ascending: true });
      const rows = (data || []).filter(a => a.status !== 'cancelled');
      if (!rows.length) return [];
      // ★ ใบเตือนที่ถูกลบ/ยกเลิกไปแล้ว ต้องไม่บังคับให้พนักงานกดรับทราบอีก
      const wids = [...new Set(rows.map(a => a.warning_id).filter(Boolean))];
      if (!wids.length) return rows;
      const { data: ws } = await sb.from('warnings').select('warning_id,status').in('warning_id', wids);
      const live = new Set((ws || []).filter(w => w.status !== 'cancelled').map(w => String(w.warning_id)));
      return rows.filter(a => !a.warning_id || live.has(String(a.warning_id)));
    } catch (e) { console.error('pending disc acks', e); return []; }
  }

  // พนักงานกดรับทราบ — เก็บเวลา + อุปกรณ์เป็นหลักฐาน
  async function ackDiscAction(id, empId, note) {
    try {
      const now = new Date().toISOString();
      const { data: row } = await sb.from('disc_actions').select('id,warning_id,emp_id').eq('id', id).maybeSingle();
      if (!row) return { ok: false, error: 'ไม่พบรายการนี้' };
      if (String(row.emp_id) !== String(empId)) return { ok: false, error: 'รายการนี้ไม่ใช่ของคุณ' };

      const { error } = await sb.from('disc_actions').update({
        ack_at: now, ack_note: (note || '').slice(0, 500), status: 'acknowledged',
        ack_device: (navigator.userAgent || '').slice(0, 120)
      }).eq('id', id);
      if (error) throw error;

      // ถ้าเป็นใบเตือน → อัปเดตสถานะใบเตือนด้วย
      if (row.warning_id) {
        try {
          await sb.from('warnings').update({ status: 'acknowledged', acknowledged_at: now, ack_note: (note || '').slice(0, 500) })
            .eq('warning_id', row.warning_id);
        } catch (_e) { /* ข้าม */ }
      }
      // หลักฐานเพิ่มเติมใน activity_log
      try { await sb.from('activity_log').insert({ action: 'รับทราบการดำเนินการทางวินัย', emp_id: String(empId), detail: (note || '').slice(0, 200), actor: String(empId) }); } catch (_e) { }
      return { ok: true };
    } catch (e) { console.error('ack disc', e); return { ok: false, error: 'บันทึกไม่สำเร็จ' }; }
  }

  // บันไดวินัยสะสมของพนักงาน (rolling window) — ให้พนักงานเห็นว่าอยู่ขั้นไหน + ครบ 3 ใบ = พิจารณาเลิกจ้าง
  async function myDisciplineLadder(empId) {
    try {
      let winMonths = 6;
      try { const { data: st } = await sb.from('app_settings').select('value').eq('key', 'disc_window_months').maybeSingle(); if (st && st.value) { const n = parseInt(st.value); if (n > 0) winMonths = n; } } catch (_e) {}
      const d = new Date(Date.now() + 7 * 3600 * 1000); d.setMonth(d.getMonth() - winMonths);
      const winStart = d.toISOString().slice(0, 10);
      const { data } = await sb.from('disc_actions').select('action_type,status,warning_id,performed_at')
        .eq('emp_id', String(empId)).neq('status', 'cancelled').gte('performed_at', winStart);
      let rows = data || [];
      const wids = [...new Set(rows.map(a => a.warning_id).filter(Boolean))];
      if (wids.length) { const { data: ws } = await sb.from('warnings').select('warning_id,status').in('warning_id', wids); const live = new Set((ws || []).filter(w => w.status !== 'cancelled').map(w => String(w.warning_id))); rows = rows.filter(a => !a.warning_id || live.has(String(a.warning_id))); }
      const verbal_done = rows.some(a => a.action_type === 'verbal');
      const written_done = rows.some(a => a.action_type === 'written');
      const warning_count = rows.filter(a => a.action_type === 'warning').length;
      return { verbal_done, written_done, warning_count, near_termination: warning_count >= 3, window_months: winMonths, has_history: rows.length > 0 };
    } catch (e) { return { verbal_done: false, written_done: false, warning_count: 0, near_termination: false, window_months: 6, has_history: false }; }
  }

  // ★ 12 ธ.ค. 69 — ประวัติวินัย 12 เดือน + หนังสือเตือนฉบับที่กำลังทำผิดซ้ำ
  //   ม.119(4) พ.ร.บ.คุ้มครองแรงงาน: เลิกจ้างโดยไม่จ่ายค่าชดเชยได้เมื่อ "มีหนังสือเตือนอยู่ก่อน
  //   แล้วทำผิดซ้ำเรื่องเดิมภายใน 1 ปี" — พนักงานต้องเห็นตรงนี้ก่อนกดรับทราบ ไม่ใช่เห็นแค่ว่าโดนใบที่เท่าไหร่
  //   อ่านอย่างเดียว ไม่เขียนอะไร
  function _discTopicOf(a) {
    const t = String((a && (a.reason || '')) + ' ' + (a && (a.detail || ''))).toLowerCase();
    if (/สาย|มาสาย|ตรงต่อเวลา/.test(t)) return ['late', 'การมาทำงานสาย'];
    if (/ขาดงาน|ละทิ้ง|ไม่มาทำงาน/.test(t)) return ['absent', 'การขาดงาน'];
    if (/หมดอาย|สินค้า|qssi|ชั้นวาง/.test(t)) return ['goods', 'การดูแลสินค้า/วันหมดอายุ'];
    if (/เงิน|ยอด|ทอน|ลิ้นชัก/.test(t)) return ['cash', 'การดูแลเงินสด'];
    return ['other', 'อื่น ๆ'];
  }
  async function myDiscContext(empId, curId) {
    const LB = { verbal: 'ตักเตือนด้วยวาจา', written: 'ตักเตือนลายลักษณ์อักษร', warning: 'ออกใบเตือน',
                 coaching: 'คุยปรับพฤติกรรม', note: 'บันทึกเพิ่มเติม', probation: 'แจ้งผลการประเมินทดลองงาน' };
    try {
      const d = new Date(Date.now() + 7 * 3600 * 1000); d.setMonth(d.getMonth() - 12);
      const since = d.toISOString().slice(0, 10);
      const { data } = await sb.from('disc_actions')
        .select('id,action_type,level_name,reason,detail,performed_at,status,warning_id,ack_at')
        .eq('emp_id', String(empId)).neq('status', 'cancelled')
        .gte('performed_at', since).order('performed_at', { ascending: true });
      let rows = data || [];
      const wids = [...new Set(rows.map(a => a.warning_id).filter(Boolean))];
      if (wids.length) {
        const { data: ws } = await sb.from('warnings').select('warning_id,status').in('warning_id', wids);
        const live = new Set((ws || []).filter(w => w.status !== 'cancelled').map(w => String(w.warning_id)));
        rows = rows.filter(a => !a.warning_id || live.has(String(a.warning_id)));
      }
      const cur = rows.find(a => String(a.id) === String(curId)) || null;
      const hist = rows.map(a => {
        const tp = _discTopicOf(a);
        return { id: a.id, at: String(a.performed_at || '').slice(0, 10), action_type: a.action_type,
                 level_name: a.level_name || LB[a.action_type] || '', reason: a.reason || '',
                 topic: tp[0], topic_th: tp[1], is_current: String(a.id) === String(curId) };
      });
      let repeat_of = null;
      if (cur) {
        const tp = _discTopicOf(cur)[0];
        const curAt = String(cur.performed_at || '').slice(0, 10);
        const yr = new Date(curAt + 'T00:00:00'); yr.setFullYear(yr.getFullYear() - 1);
        const yrAgo = yr.toISOString().slice(0, 10);
        const same = hist.filter(r => !r.is_current && r.at <= curAt && r.at >= yrAgo
          && (r.action_type === 'written' || r.action_type === 'warning') && r.topic === tp);
        const pick = same.length ? same[same.length - 1] : null;
        if (pick) {
          const e = new Date(pick.at + 'T00:00:00'); e.setFullYear(e.getFullYear() + 1);
          repeat_of = Object.assign({}, pick, { expires_on: e.toISOString().slice(0, 10) });
        }
      }
      const STEPS = ['verbal', 'written', 'warning'];
      const i = cur ? STEPS.indexOf(cur.action_type) : -1;
      return { ok: true, history: hist, repeat_of,
        step_no: i >= 0 ? i + 1 : null,
        next_step: (i >= 0 && i < STEPS.length - 1) ? LB[STEPS[i + 1]] : 'พิจารณาเลิกจ้าง',
        warning_count: hist.filter(r => r.action_type === 'warning').length };
    } catch (e) { console.error('disc context', e); return { ok: false, history: [], repeat_of: null }; }
  }

  // ประกาศแบบ "รูปภาพ" (สไลด์) ที่ยังแสดงอยู่ — ไม่ต้องกดรับทราบ
  async function getImageAnnouncements(empId, branchId) {
    try {
      const today = bangkokDate();
      const { data } = await sb.from('announcements')
        .select('id,title,message,images,branch_ids,created_at')
        .eq('active', true).eq('kind', 'image')
        .or(`expire_date.is.null,expire_date.gte.${today}`)
        .order('created_at', { ascending: false });
      let list = (data || []).filter(a => Array.isArray(a.images) && a.images.length);
      if (branchId) {
        list = list.filter(a => {
          const bs = Array.isArray(a.branch_ids) ? a.branch_ids : [];
          return bs.length === 0 || bs.map(String).includes(String(branchId));
        });
      }
      return list;
    } catch (e) { console.error('image announcements', e); return []; }
  }

  // บันทึกว่า "เปิดอ่าน" แล้ว (ยังไม่กดรับทราบ)
  async function markAnnouncementOpened(annId, empId, empName, branchId) {
    try {
      const { data: ex } = await sb.from('announcement_acks')
        .select('ann_id,opened_at').eq('ann_id', annId).eq('emp_id', String(empId)).maybeSingle();
      if (ex && ex.opened_at) return true;
      await sb.from('announcement_acks').upsert({
        ann_id: annId, emp_id: String(empId), emp_name: empName || '', branch_id: branchId ? String(branchId) : null,
        opened_at: new Date().toISOString(), device: (navigator.userAgent || '').slice(0, 120)
      }, { onConflict: 'ann_id,emp_id' });
      return true;
    } catch (e) { console.error('ann opened', e); return false; }
  }

  // กดรับทราบ · ถ้ามีคำถาม ต้องส่ง answerIdx มาด้วยและต้องตอบถูก
  // คืน { ok, error }
  async function ackAnnouncement(annId, empId, empName, branchId, answerIdx) {
    try {
      const { data: a } = await sb.from('announcements')
        .select('id,quiz_q,quiz_answer').eq('id', annId).maybeSingle();
      if (!a) return { ok: false, error: 'ไม่พบประกาศนี้' };

      let quizOk = null;
      if (a.quiz_q) {
        if (answerIdx === null || answerIdx === undefined || answerIdx === '') return { ok: false, error: 'กรุณาตอบคำถามยืนยันความเข้าใจ' };
        quizOk = Number(answerIdx) === Number(a.quiz_answer);
        if (!quizOk) {
          // นับจำนวนครั้งที่ตอบผิด (เก็บเป็นหลักฐานว่าอ่านจริงหรือกดมั่ว)
          const { data: cur } = await sb.from('announcement_acks')
            .select('quiz_tries').eq('ann_id', annId).eq('emp_id', String(empId)).maybeSingle();
          const tries = ((cur && cur.quiz_tries) || 0) + 1;
          await sb.from('announcement_acks').upsert({
            ann_id: annId, emp_id: String(empId), emp_name: empName || '', branch_id: branchId ? String(branchId) : null,
            quiz_tries: tries, quiz_ok: false
          }, { onConflict: 'ann_id,emp_id' });
          return { ok: false, quiz_wrong: true, quiz_tries: tries, error: 'คำตอบยังไม่ถูกต้อง กรุณาอ่านประกาศอีกครั้งแล้วลองใหม่' };
        }
      }

      const { data: cur } = await sb.from('announcement_acks')
        .select('quiz_tries,opened_at').eq('ann_id', annId).eq('emp_id', String(empId)).maybeSingle();
      await sb.from('announcement_acks').upsert({
        ann_id: annId, emp_id: String(empId), emp_name: empName || '', branch_id: branchId ? String(branchId) : null,
        opened_at: (cur && cur.opened_at) || new Date().toISOString(),
        acked_at: new Date().toISOString(),
        quiz_ok: quizOk, quiz_tries: (cur && cur.quiz_tries) || 0,
        device: (navigator.userAgent || '').slice(0, 120)
      }, { onConflict: 'ann_id,emp_id' });
      return { ok: true };
    } catch (e) { console.error('ack announcement', e); return { ok: false, error: 'บันทึกไม่สำเร็จ' }; }
  }

  // บันทึก log ว่าพนักงานรับทราบสถานะแล้ว (หลักฐานตอนออกใบเตือน)
  async function acknowledgeStatus(empId, detail, name) {
    try {
      await sb.from('activity_log').insert({ action: 'รับทราบสถานะ', emp_id: empId, detail: detail || '', actor: name || empId });
      return true;
    } catch (e) { console.error('ack log', e); return false; }
  }

  // ---------- helper ----------
  function bangkokDate() {
    const d = new Date(Date.now() + 7 * 3600 * 1000);
    return d.toISOString().slice(0, 10);
  }
  const _iso = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  function cycleRange21(refIso) {
    // refIso = วันอ้างอิง (YYYY-MM-DD) ที่ต้องการหารอบ 21–20 ที่ครอบวันนั้น — ไม่ใส่ = วันนี้
    const t = new Date(((refIso && /^\d{4}-\d{2}-\d{2}$/.test(refIso)) ? refIso : bangkokDate()) + 'T00:00:00');
    const day = t.getDate();
    const endRef = (day <= 20) ? new Date(t.getFullYear(), t.getMonth(), 20) : new Date(t.getFullYear(), t.getMonth() + 1, 20);
    const end = new Date(endRef.getFullYear(), endRef.getMonth(), 20);
    const start = new Date(endRef.getFullYear(), endRef.getMonth() - 1, 21);
    return { start: _iso(start), end: _iso(end) };
  }
  function _daysBetween(a, b) { const s = new Date(a + 'T00:00:00'), e = new Date((b || a) + 'T00:00:00'); return Math.round((e - s) / 86400000) + 1; }
  // ★ 23 พ.ย. 69 — PostgREST คืนได้สูงสุด 1000 แถวต่อคำขอ ถ้าไม่ไล่หน้า แถวที่เกินจะหายเงียบ ๆ ไม่มี error
  //   ของจริงในรอบ 21 ต.ค.–20 พ.ย.: ลงเวลา 1,155 แถว · ตารางเวร 1,225 แถว
  //   → หน้าตรวจข้อมูลเข้าเงินเดือนนับวันทำงานขาดไปทั้งสาขา (ไร เฟิร์น ได้ 22 วันทั้งที่ลงเวลาจริง 25 วัน)
  //   builder ต้องมี .order('id') ด้วย ไม่งั้นลำดับไม่นิ่ง แถวจะซ้ำหรือหายตอนไล่หน้า
  async function _paged(build, pageSize) {
    const SZ = pageSize || 1000; const out = [];
    for (let from = 0; from < 200000; from += SZ) {
      const { data, error } = await build().range(from, from + SZ - 1);
      if (error) throw error;
      const rows = data || []; out.push(...rows);
      if (rows.length < SZ) break;
    }
    return out;
  }
  const _DOW = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };
  function _workingDays(start, end, weeklyOff, holidaySet) {
    const off = new Set(); String(weeklyOff || '').split(',').map(x => x.trim().toLowerCase().slice(0, 3)).forEach(x => { if (x in _DOW) off.add(_DOW[x]); });
    let n = 0; const d = new Date(start + 'T00:00:00'), e = new Date(end + 'T00:00:00');
    for (; d <= e; d.setDate(d.getDate() + 1)) { if (off.has(d.getDay())) continue; if (holidaySet.has(_iso(d))) continue; n++; }
    return n;
  }
  function _fmtTime(ts) { try { return new Date(ts).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit', hour12: false }); } catch (e) { return ''; } }
  // ★ 21 ก.ย. 69 — สถานะวินัยที่ "พนักงานเห็น" = เฉพาะเอกสารที่ HR กดออกแล้วเท่านั้น
  //   ของเดิมมี 2 ตัว (_disciplineLevel นับครั้งแบบฮาร์ดโค้ด · _disciplineFromRules อ่าน discipline_rules)
  //   ทั้งคู่คำนวณจากจำนวนครั้งที่สาย/ขาด แล้วขึ้นคำว่า "ตักเตือนลายลักษณ์อักษร" ให้พนักงานอ่านทันที
  //   ทั้งที่ HR ยังไม่ได้ดำเนินการอะไรเลย — สายแค่ 2 นาทีก็ขึ้น ไม่เป็นธรรมกับพนักงาน
  //   ตอนนี้: ไม่มีเอกสาร = "ปกติ" · บันไดวินัย (วาจา → ลายลักษณ์อักษร → ใบเตือน) ยังเหมือนเดิมทุกอย่าง
  const _DISC_STEP = {
    verbal:  { level: 1, name: 'ตักเตือนด้วยวาจา',           color: '#ca8a04' },
    written: { level: 2, name: 'ตักเตือนเป็นลายลักษณ์อักษร', color: '#d97706' },
    warning: { level: 3, name: 'ใบเตือน',                    color: '#ea580c' },
  };
  function _disciplineIssued(actionsRaw, liveWarn) {
    const live = (actionsRaw || [])
      .filter(a => a && a.status !== 'cancelled')
      .filter(a => !a.warning_id || !liveWarn || liveWarn.has(String(a.warning_id)))
      .filter(a => _DISC_STEP[a.action_type]);
    if (!live.length) {
      return {
        level: 0, name: 'ปกติ', color: '#16a34a', issued: false, count: 0, last_at: null,
        message: 'ไม่มีการดำเนินการทางวินัยในระบบ — รักษามาตรฐานนี้ไว้',
        next: null,
      };
    }
    const warnCount = live.filter(a => a.action_type === 'warning').length;
    let top = live.reduce((m, a) => Math.max(m, _DISC_STEP[a.action_type].level), 0);
    const last = live.slice().sort((a, b) => (String(a.performed_at || '') < String(b.performed_at || '') ? 1 : -1))[0];
    let name, color;
    if (top >= 3) {
      name = 'ใบเตือน' + (warnCount > 1 ? (' ครั้งที่ ' + warnCount) : '');
      color = warnCount > 1 ? '#b91c1c' : '#ea580c';
      if (warnCount > 1) top = 4;
    } else {
      const st = _DISC_STEP[top === 2 ? 'written' : 'verbal'];
      name = st.name; color = st.color;
    }
    return {
      level: top, name, color, issued: true, count: live.length,
      last_at: last ? last.performed_at : null,
      message: 'HR ออกเอกสารการดำเนินการทางวินัยแล้ว ' + live.length + ' รายการ — เปิดดูและกดรับทราบได้ในแอปรับส่งผลัด',
      next: null,
    };
  }
  // ช่วงสะสมบันไดวินัย (ค่าเดียวกับ myDisciplineLadder) — ใช้กรองเอกสารที่ยังอยู่ในหน้าต่าง
  async function _discWindowStart() {
    let winMonths = 6;
    try {
      const { data: st } = await sb.from('app_settings').select('value').eq('key', 'disc_window_months').maybeSingle();
      if (st && st.value) { const n = parseInt(st.value); if (n > 0) winMonths = n; }
    } catch (_e) { }
    const d = new Date(); d.setMonth(d.getMonth() - winMonths);
    return d.toISOString().slice(0, 10);
  }
  // ดึงเอกสารวินัยของพนักงาน + คัดใบเตือนที่ถูกลบ/ยกเลิกออก
  async function _discIssuedFor(empId) {
    try {
      const ws = await _discWindowStart();
      const [aR, wR] = await Promise.all([
        sb.from('disc_actions').select('action_type,status,warning_id,performed_at')
          .eq('emp_id', String(empId)).gte('performed_at', ws),
        sb.from('warnings').select('warning_id,status').eq('emp_id', String(empId)),
      ]);
      const liveWarn = new Set((wR.data || []).filter(w => w.status !== 'cancelled').map(w => String(w.warning_id)));
      return _disciplineIssued(aR.data, liveWarn);
    } catch (e) {
      console.error('disc issued', e);
      return _disciplineIssued([], null);
    }
  }

  // ============================================================
  // ★ 21 ก.ย. 69 — สูตร "วันทำงาน / ขาดงาน / คะแนนวินัย" ชุดเดียวกับฝั่ง HR (shared/hr-api.js)
  // ------------------------------------------------------------
  // ไฟล์นี้ถูกใช้โดยหน้าพนักงาน · หน้าตรวจเงินเดือน (เจ้าของ) · หน้าเบิกล่วงหน้า ซึ่งเรียก hrScoreGet ไม่ได้
  // (ต้องใช้รหัส HR) จึงต้องมีสูตรของตัวเอง — แต่เดิมเขียนไว้ไม่เหมือนกัน 5 จุด:
  //   ไม่ clamp ที่ 100 · ขาดงานไม่ถ่วงครึ่งวัน · ไม่ตัดเวรเฉพาะกิจ · ไม่ดูช่วงเป็นพนักงาน · ไม่มีเกณฑ์วันทำงานขั้นต่ำ
  //   และหน้าเบิกล่วงหน้านับแถวตารางที่ไม่มีกะ (วันหยุด) เป็นขาดงาน
  // ตอนนี้ทุกข้อเหมือน hrScoreGet / hrPayrollRun · ถ้าแก้สูตรฝั่งใดฝั่งหนึ่ง ต้องแก้อีกฝั่งด้วยเสมอ
  // ============================================================
  const _ADHOC_NOTE = 'เพิ่มเข้ากะเฉพาะกิจ';
  const _DUAL_MIN_RATIO = 0.75;
  function _hmMin(t) { const m = String(t || '').match(/(\d{1,2}):(\d{2})/); return m ? (+m[1] * 60 + +m[2]) : null; }
  function _shiftHoursMap(shRows) {
    const o = {};
    (shRows || []).forEach(x => { const a = _hmMin(x.start_time), b = _hmMin(x.end_time); if (a != null && b != null) o[x.shift_id] = ((b <= a ? b + 1440 : b) - a) / 60; });
    return o;
  }
  function _dvFn(shRows) {
    const m = {}; (shRows || []).forEach(s => { m[s.shift_id] = s.day_value != null ? Number(s.day_value) : 1; });
    return sid => (m[sid] != null ? m[sid] : 1);
  }
  // ตัดเวรเฉพาะกิจที่ไม่มีคนมาลงเวลา (แถวต้องมี emp_id ถ้าเป็นหลายคน · คนเดียวส่ง empId มาแทน)
  function _dropPhantom(schRows, attRows, empId) {
    const wk = new Set(); (attRows || []).forEach(a => { if (a.check_in) wk.add(String(a.emp_id || empId) + '|' + a.work_date); });
    return (schRows || []).filter(s => !(s && s.note === _ADHOC_NOTE && !wk.has(String(s.emp_id || empId) + '|' + s.work_date)));
  }
  // วันทำงาน — เหมือน workDaysFor ใน hr-api.js ทุกบรรทัด
  function _workDaysFor(att, schOk, dvOf, hrMap, isMgr) {
    const attDV = {}, actHr = {};
    (att || []).forEach(a => {
      if (!a.check_in) return;
      // ★ 22 ต.ค. 69 — ควบกะแบบเว้นช่วง: กะที่สองอยู่แถวเดียวกัน — สูตรเดียวกับฝั่ง HR
      attDV[a.work_date] = (attDV[a.work_date] || 0)
        + (a.day_value != null ? Number(a.day_value) : (dvOf(a.shift_id) + (a.check_in2 ? dvOf(a.shift_id2) : 0)));
      let _h = 0;
      if (a.check_out) { const x = (new Date(a.check_out).getTime() - new Date(a.check_in).getTime()) / 3600000; if (x > 0 && x < 26) _h += x; }
      if (a.check_in2 && a.check_out2) { const x = (new Date(a.check_out2).getTime() - new Date(a.check_in2).getTime()) / 3600000; if (x > 0 && x < 26) _h += x; }
      if (_h > 0) actHr[a.work_date] = Math.max(actHr[a.work_date] || 0, _h);
    });
    const sDV = {}, sCnt = {}, sHr = {};
    (schOk || []).forEach(s => { if (!s.shift_id) return; const d = s.work_date; sDV[d] = (sDV[d] || 0) + dvOf(s.shift_id); (sCnt[d] = sCnt[d] || new Set()).add(s.shift_id); sHr[d] = (sHr[d] || 0) + ((hrMap && hrMap[s.shift_id]) || 0); });
    let total = 0;
    Object.keys(attDV).forEach(d => {
      const at = attDV[d], sd = sDV[d] || 0, cnt = sCnt[d] ? sCnt[d].size : 0;
      let v = at;
      if (!isMgr && cnt >= 2 && sd > at) { const ah = actHr[d], nh = sHr[d] || 0; if (!(ah != null && nh > 0 && ah < nh * _DUAL_MIN_RATIO)) v = sd; }
      if (!v) v = 1;   // วันที่มี check-in = อย่างน้อย 1 วัน — ตรงกับเงินเดือน HR
      total += v;
    });
    return Math.round(total * 10) / 10;
  }
  // วันที่ "ควรมาทำงาน" สำหรับคิดขาด: { date: shift_id } — มีกะ · ไม่ใช่เวรเฉพาะกิจผี · อยู่ในช่วงเป็นพนักงาน · ก่อนวันนี้
  function _schedMapFor(schOk, emp, today) {
    const m = {};
    (schOk || []).forEach(s => {
      if (!s.shift_id || !(s.work_date < today)) return;
      if (emp && emp.start_date && s.work_date < emp.start_date) return;
      if (emp && emp.end_date && s.work_date > emp.end_date) return;
      m[s.work_date] = s.shift_id;
    });
    return m;
  }
  // dedFrom = วันเริ่มหักคะแนน (ไม่ใส่ = หักทั้งรอบ) · ดู _dedFromFor
  function _absentOf(schedMap, worked, onLeave, dvOf, dedFrom) {
    const days = Object.keys(schedMap).filter(d => (!dedFrom || d >= dedFrom) && !worked.has(d) && !onLeave(d)).sort();
    return { days, weighted: Math.round(days.reduce((s, d) => s + dvOf(schedMap[d]), 0) * 10) / 10 };
  }

  // ★ 19 ธ.ค. 69 — วันเริ่มหักคะแนนของรอบนี้ (สูตรเดียวกับ hrScoreGet บรรทัดแรก ๆ ห้ามให้ต่าง)
  //   ปัญหาที่เจอ: 10 ธ.ค. เพิ่มกติกา "ไม่หักย้อนหลังก่อน disc_count_from" ไว้ฝั่ง HR อย่างเดียว
  //   ฝั่งพนักงาน/ผจก./วงเงินเบิก ยังหักทั้งรอบ → คนที่มีสาย/ขาดก่อนวันเริ่มนับเห็นคะแนนต่ำกว่าฝั่ง HR
  //   เงินจริงจ่ายตาม hrPayrollRun ซึ่งเรียก hrScoreGet → เลขฝั่ง HR คือเลขที่ถูก ทุกหน้าต้องตามตัวนี้
  //   คืน null เมื่อไม่ต้องตัด (วันเริ่มนับอยู่ก่อน/หลังรอบ) — รอบที่ขึ้นต้นหลัง disc_count_from จะหายไปเอง
  function _dedFromFor(cyc, st) {
    const cf = (st && st.disc_count_from) ? String(st.disc_count_from).slice(0, 10) : '';
    return (cf && cyc && cf > cyc.start && cf <= cyc.end) ? cf : null;
  }

  // คะแนนวินัยรอบนี้ — สูตรเดียวกับ hrScoreGet
  //   ใหม่: ส่ง schedMap + dvOf (+ daysWorked, minWD, minWDpen) · เก่า: mySched (array วันที่) ยังรับได้
  //   dedFrom = หักเฉพาะวันตั้งแต่วันนี้เป็นต้นไป (ไม่ใส่ = ทั้งรอบ) · days_worked ยังนับทั้งรอบเหมือน HR
  function _computeScore({ cfg, rules, bands, events, att, mySched, schedMap, dvOf, worked, onLeave, daysWorked, minWD, minWDpen, dedFrom, disc, cycEnd }) {
    bands = bands || [];
    if (!bands.length) return { enabled: false };           // ยังไม่ได้ตั้งระบบคะแนน
    const start = (cfg && cfg.start_score != null) ? Number(cfg.start_score) : 100;   // ★ ใช้ != null กัน 0 กลายเป็น 100
    const byKind = {}; (rules || []).filter(r => r.enabled !== false).forEach(r => { byKind[r.kind] = r; });
    const myAtt = (att || []).filter(a => a.check_in && (!dedFrom || String(a.work_date || '') >= dedFrom));
    // ★ 19 ธ.ค. 69 — คิดสายรายกะ ไม่ใช่รายวัน (ควบกะอยู่แถวเดียวกันได้ 2 กะ) · เหมือน hrScoreGet เป๊ะ
    //   เดิมอ่านแค่ late_min ข้อ late_min2 ทิ้งไป → ถ้าสายในกะที่สอง คะแนนฝั่งพนักงานจะสูงกว่าฝั่ง HR
    const myLateM = [];
    myAtt.forEach(a => { myLateM.push(a.late_min || 0); if (a.check_in2) myLateM.push(a.late_min2 || 0); });
    let autoDeduct = 0;
    [['auto_late_1_10', m => m >= 1 && m <= 10], ['auto_late_11_30', m => m >= 11 && m <= 30], ['auto_late_30plus', m => m > 30]]
      .forEach(([k, test]) => { const r = byKind[k]; if (!r) return; const hits = myLateM.filter(m => test(m)).length; if (hits) autoDeduct += r.points * hits; });
    const ra = byKind['auto_absent_no_notify'];
    let absent_weighted = 0;
    if (schedMap) absent_weighted = _absentOf(schedMap, worked, onLeave, dvOf || (() => 1), dedFrom).weighted;
    else absent_weighted = (mySched || []).filter(d => (!dedFrom || d >= dedFrom) && !worked.has(d) && !onLeave(d)).length;
    if (ra && absent_weighted > 0) autoDeduct += Math.round(ra.points * absent_weighted);
    // เกณฑ์วันทำงานขั้นต่ำ (เหมือน hrScoreGet) — หักคะแนนเมื่อตั้ง penalty ไว้
    const below_min = Number(minWD) > 0 && daysWorked != null && Number(daysWorked) < Number(minWD);
    if (below_min && Number(minWDpen) > 0) autoDeduct += -Math.abs(Number(minWDpen));
    let manualDeduct = 0; (events || []).forEach(ev => { manualDeduct += ev.points; });
    // ★ clamp บนที่คะแนนตั้งต้น (hrScoreGet แก้ไว้ 15 ก.ย.) — คะแนนเกิน 100 หาแบนด์ไม่เจอ = เบี้ยวินัยหายทั้งก้อน
    let score = Math.min(start, start + autoDeduct + manualDeduct); if (score < 0) score = 0;
    const sorted = bands.slice().sort((a, b) => b.min_score - a.min_score);
    const band = sorted.find(b => score >= b.min_score && score <= b.max_score) || null;
    // ★ 21 ก.ย. 69 — คะแนนวินัย = ตัวตัดสิน "เบี้ยวินัย" อย่างเดียว
    //   เดิมบอกพนักงานว่า "เหลืออีก N คะแนนจะถึงโซนใบเตือน" — คนละเรื่องกับการออกใบเตือนจริง
    //   (ใบเตือนตัดสินจากสายครบ 260 นาที/รอบ หรือขาดงาน และต้องให้ HR กดออกเอกสารเท่านั้น)
    //   ตอนนี้จึงบอกเป็น "อีกกี่คะแนนถึงจะได้เบี้ยวินัยขั้นถัดไป" แทน
    const bonusOf = b => Number((b && b.bonus_amount) || 0);
    const bonusAbove = sorted.filter(b => bonusOf(b) > bonusOf(band) && b.min_score > score)
      .sort((a, b) => a.min_score - b.min_score)[0];
    // ★ 31 ธ.ค. 69 — เบี้ยที่บอกพนักงาน ต้องเป็นยอดเดียวกับที่หน้าเงินเดือนจ่ายจริง
    //   ของเดิมบอกแค่ "คะแนนถึงแบนด์ = ได้เบี้ย" โดยไม่หักสองด่านที่ฝั่ง HR หักอยู่
    //   (วันทำงานไม่ถึงเกณฑ์ · เข้าเกณฑ์ตักเตือนในรอบ) → พนักงานเห็น "ได้ ฿500"
    //   แต่สลิปจ่าย 0 · สูตรด้านล่างลอกมาจาก hrScoreGet ตรง ๆ ห้ามให้ต่าง
    const _d = disc || {};
    const _lateCnt = myLateM.filter(m => Number(m) > 0).length;
    const _lateTot = myLateM.reduce((a, m) => a + (Number(m) || 0), 0);
    const _dLateN = Number(_d.disc_late_count || 0);
    const _dLateT = (_d.disc_late_total_min != null && _d.disc_late_total_min !== '') ? Number(_d.disc_late_total_min) : 30;
    const _dAbsN  = Number(_d.disc_absent_count || 0);
    const _bLate = _dLateN > 0 && _lateCnt >= _dLateN && (_dLateT <= 0 || _lateTot > _dLateT);
    const _bAbs  = _dAbsN  > 0 && absent_weighted >= _dAbsN;
    const bonus_full = band && band.bonus_amount ? band.bonus_amount : 0;
    // ★ รอบยังไม่จบ "วันทำงานไม่ถึงเกณฑ์" ยังไม่ใช่ข้อสรุป — วันที่เหลือยังทำเพิ่มได้
    //   ถ้าไม่แยกตรงนี้ วันที่ 10 ของรอบ พนักงานทุกคนจะเห็นว่า "ไม่ได้เบี้ย เพราะทำงาน 10 วัน" ซึ่งตกใจเปล่า
    const _cycOver = !cycEnd || String(cycEnd) < bangkokDate();
    const _daysPending = below_min && !_cycOver;
    const bonus_cut_why =
      (below_min && _cycOver) ? ('วันทำงาน ' + daysWorked + ' วัน ไม่ถึงเกณฑ์ขั้นต่ำ ' + minWD + ' วัน')
      : _bLate  ? ('มาสาย ' + _lateCnt + ' ครั้ง รวม ' + _lateTot + ' นาที (เกณฑ์ ' + _dLateN + ' ครั้ง'
                   + (_dLateT > 0 ? (' และเกิน ' + _dLateT + ' นาที') : '') + ')')
      : _bAbs   ? ('ขาดงานไม่ยื่นลา ' + absent_weighted + ' วัน (เกณฑ์ ' + _dAbsN + ' วัน)')
      : (below_min ? ('วันทำงาน ' + daysWorked + ' วัน ไม่ถึงเกณฑ์ขั้นต่ำ ' + minWD + ' วัน') : '');
    const bonus_cut = !!bonus_cut_why && bonus_full > 0;
    const bonus_pay = bonus_cut_why ? 0 : bonus_full;
    let to_bonus = null;
    if (bonus_cut && _daysPending && !_bLate && !_bAbs)
      to_bonus = { already: false, pending_days: true, amount: bonus_full, label: band.label,
                   need: Math.max(0, Number(minWD) - Number(daysWorked || 0)), days: Number(daysWorked || 0), min_days: Number(minWD) };
    else if (bonus_cut) to_bonus = { already: false, cut: true, amount: bonus_full, label: band.label, why: bonus_cut_why };
    else if (band && bonusOf(band) > 0) to_bonus = { already: true, amount: bonusOf(band), label: band.label };
    else if (bonusAbove) to_bonus = { gap: bonusAbove.min_score - score, amount: bonusOf(bonusAbove), label: bonusAbove.label, at_least: bonusAbove.min_score };
    return {
      enabled: true, start, score,
      band_label: band ? band.label : '', band_color: band ? band.color : '#475569',
      bonus: bonus_pay,          // ★ ยอดที่จะได้จริง (หักสองด่านแล้ว)
      bonus_full,                // ยอดตามแบนด์ ก่อนหัก — ไว้บอกว่าเสียไปเท่าไหร่
      bonus_cut, bonus_cut_why, bonus_days_pending: _daysPending, cyc_over: _cycOver,
      late_count: _lateCnt, late_total: _lateTot,
      to_bonus,
      to_warn: null,      // เลิกใช้ — คงคีย์ไว้กันหน้าจอรุ่นเก่าที่ยังอ่านคีย์นี้อยู่พัง
      absent_weighted, below_min,
      ded_from: dedFrom || null,   // ★ 19 ธ.ค. 69 — หน้าจอเอาไปบอกพนักงานว่าคะแนนหักตั้งแต่วันไหน
    };
  }
  // OT = ชั่วโมงหลังเลิกกะ หักชั่วโมงที่ยังไม่คิด (freeHours) — เริ่มคิด OT ที่ชั่วโมงที่ (freeHours+1)
  function computeOt(checkOutIso, endTime, freeHours) {
    if (!endTime) return 0;
    const outMs = new Date(checkOutIso).getTime();
    const [h, m] = endTime.split(':').map(Number);
    // อ้างอิงเวลาไทย (+07:00) เสมอ — ไม่ขึ้นกับเขตเวลาของเครื่อง
    const bkk = new Date(outMs + 7 * 3600 * 1000);
    const day = bkk.getUTCFullYear() + '-' + String(bkk.getUTCMonth() + 1).padStart(2, '0') + '-' + String(bkk.getUTCDate()).padStart(2, '0');
    let endMs = new Date(day + 'T' + String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0') + ':00+07:00').getTime();
    if ((outMs - endMs) / 3600000 < -12) endMs -= 86400000;   // กะข้ามคืน
    const diff = (outMs - endMs) / 3600000 - (freeHours || 0);
    return diff > 0 ? Math.round(diff * 100) / 100 : 0;
  }
  async function _otFreeHours() {
    const s = await _loadSettings();
    const start = parseInt(s['ot_start_hour']);   // เริ่มคิด OT ที่ชั่วโมงที่ N (ดีฟอลต์ 2)
    return Math.max(0, (isNaN(start) ? 2 : start) - 1);
  }

  // ---------- เงื่อนไขการลา ----------
  function _inclusiveDays(a, b) { const s = new Date(a + 'T00:00:00'), e = new Date((b || a) + 'T00:00:00'); return Math.round((e - s) / 86400000) + 1; }
  function _diffDays(from, to) { const s = new Date(from + 'T00:00:00'), e = new Date(to + 'T00:00:00'); return Math.round((e - s) / 86400000); }
  async function getLeaveRules() {
    const { data } = await sb.from('leave_types').select('*').eq('active', true).order('sort');
    return data || [];
  }
  async function getLeaveUsage(empId, refDate) {
    // โควตานับเป็น "รายรอบเงินเดือน" (21–20) — refDate = วันอ้างอิง (ไม่ใส่ = รอบปัจจุบัน)
    const cyc = cycleRange21(refDate);
    const { data } = await sb.from('leaves').select('type,start_date,end_date,status')
      .eq('emp_id', empId).in('status', ['approved', 'pending'])
      .gte('start_date', cyc.start).lte('start_date', cyc.end);
    const used = {};
    (data || []).forEach(l => { used[l.type] = (used[l.type] || 0) + _inclusiveDays(l.start_date, l.end_date || l.start_date); });
    return used;
  }

  // ============================================================
  // ★ 7 ธ.ค. 69 — วันขาดงานที่ยังไม่ยื่นลา (เตือนพนักงานเอง ไม่ต้องรอผู้จัดการ)
  // ------------------------------------------------------------
  //   ปัญหาเดิม: พนักงานขาดงานเพราะป่วยแต่ไม่ยื่นลา คะแนนหายไปวันละ 30 ทันที
  //   และไม่มีอะไรบอกเขาเลย — จากข้อมูลจริง 66 จาก 67 วันขาดไม่มีใบลาสักใบ
  //   ขณะที่คนที่ยื่น ยื่นครบ (ใบลาป่วย 27 ใบ แนบใบรับรองแพทย์ 25 ใบ)
  //
  //   ฟังก์ชันนี้คืนวัน "มีเวร · ไม่มีบันทึกเข้างาน · ไม่มีใบลา" พร้อมเวลาที่เหลือให้ยื่นย้อนหลัง
  //   นับเฉพาะวันตั้งแต่ app_settings.disc_count_from เป็นต้นไป (วันเริ่มใช้กติกาใหม่)
  //   ถ้ายังไม่ตั้งคีย์นั้น = ยังไม่เปิดกลไกนี้ คืนรายการว่าง
  //
  //   ★ ไม่นับวันนี้ เพราะกะยังไม่จบ — วันล่าสุดที่นับคือเมื่อวาน
  //   ★ ใบลาที่ยื่นแล้วแต่ยังรออนุมัติ ถือว่า "ยื่นแล้ว" จะไม่เตือนซ้ำ
  // ============================================================
  async function myAbsenceNotices(empId) {
    const out = { days: [], backfile_days: 3, count_from: null, deduct_per_day: 30 };
    if (!empId) return out;
    try {
      const today = bangkokDate();
      let countFrom = null, backDays = 3;
      try {
        const { data: st } = await sb.from('app_settings').select('key,value')
          .in('key', ['disc_count_from', 'disc_sick_backfile_days']);
        (st || []).forEach(r => {
          if (r.key === 'disc_count_from' && r.value) countFrom = String(r.value).slice(0, 10);
          if (r.key === 'disc_sick_backfile_days' && r.value) { const n = parseInt(r.value); if (n > 0) backDays = n; }
        });
      } catch (_e) { }
      if (!countFrom) return out;                       // ยังไม่ตั้งวันเริ่มนับ = ยังไม่เปิดใช้
      out.count_from = countFrom; out.backfile_days = backDays;
      const emp = await lookupEmployee(empId);
      if (!emp || emp.active === false) return out;
      let from = countFrom;
      if (emp.start_date && String(emp.start_date).slice(0, 10) > from) from = String(emp.start_date).slice(0, 10);
      // ★ ต้องอ่านเป็น UTC ('...Z') แล้วถอย 1 วัน — ถ้าอ่านเป็นเวลาท้องถิ่น toISOString จะเลื่อนไปอีกวัน
      const yday = new Date(new Date(today + 'T00:00:00Z').getTime() - 86400000).toISOString().slice(0, 10);
      if (yday < from) return out;
      const [schR, attR, lvR, ruleR] = await Promise.all([
        sb.from('schedules').select('work_date,shift_id').eq('emp_id', String(empId)).gte('work_date', from).lte('work_date', yday),
        sb.from('attendance').select('work_date').eq('emp_id', String(empId)).gte('work_date', from).lte('work_date', yday),
        sb.from('leaves').select('start_date,end_date,type,status').eq('emp_id', String(empId)).lte('start_date', yday).gte('end_date', from),
        sb.from('score_rules').select('points').eq('kind', 'auto_absent_no_notify').eq('enabled', true).maybeSingle(),
      ]);
      if (ruleR && ruleR.data && ruleR.data.points != null) out.deduct_per_day = Math.abs(Number(ruleR.data.points));
      const worked = new Set(((attR && attR.data) || []).map(r => r.work_date));
      const filed = {};
      (((lvR && lvR.data) || [])).filter(l => l && l.status !== 'rejected').forEach(l => {
        // ★ อ่านเป็น UTC เหมือนกัน — ถ้าอ่านเป็นเวลาท้องถิ่น วันที่ในแมปจะเลื่อนไป 1 วัน
        //   แล้ววันที่ยื่นใบลาไว้แล้วจะถูกเตือนซ้ำ
        let d = new Date(l.start_date + 'T00:00:00Z'), e = new Date((l.end_date || l.start_date) + 'T00:00:00Z');
        for (let i = 0; i < 180 && d <= e; i++) { filed[d.toISOString().slice(0, 10)] = l.status || 'pending'; d = new Date(d.getTime() + 86400000); }
      });
      const endD = emp.end_date ? String(emp.end_date).slice(0, 10) : null;
      ((schR && schR.data) || []).forEach(s => {
        if (!s || !s.shift_id) return;                  // ไม่มีกะ = วันหยุด ไม่นับ
        if (endD && s.work_date > endD) return;          // พ้นสภาพแล้ว
        if (worked.has(s.work_date) || filed[s.work_date]) return;
        const left = backDays - _diffDays(s.work_date, today);
        out.days.push({ date: s.work_date, days_left: left, can_backfile: left >= 0 });
      });
      out.days.sort((a, b) => (a.date < b.date ? 1 : -1));
    } catch (e) { console.error('absence notices', e); }
    return out;
  }

  // ============================================================
  // ★ 22 ธ.ค. 69 — ยื่นใบลาออกเอง (เฟส 1)
  // ------------------------------------------------------------
  //   เมนูนี้ไม่โผล่เอง — ต้องให้สำนักงานกด "เปิดเมนู" ให้รายคนก่อน (exit_cases.status='unlocked')
  //   กันการกดเล่นและกันการกดตอนอารมณ์ชั่ววูบ
  //
  //   ★ ไม่มีการบล็อกการยื่นด้วยเหตุ "แจ้งล่วงหน้าไม่ครบ" โดยตั้งใจ
  //     กฎหมายไม่ให้บังคับคนทำงานต่อ · เราแค่ให้เขารับทราบแล้วเก็บไว้เป็นหลักฐาน
  //   ★ ไม่มีข้อกฎหมาย/เลขมาตราบนจอพนักงาน — บอกเป็น "วันจ่ายจริง" แทน
  //     ไม่งั้นพนักงานจะเข้าใจผิดว่าได้เงินทันทีหลังออก ทั้งที่เงินเดือนจ่ายตามรอบ
  // ============================================================
  function _exitMiss(e) {
    const m = String((e && (e.message || e.code)) || '');
    return /exit_cases|exit_steps|exit_reasons|42P01|PGRST205|does not exist|schema cache/i.test(m);
  }
  // ★ supabase-js คืน { data, error } ไม่ได้ throw — ถ้าไม่เช็กเอง ตารางหายจะกลายเป็น "ยังไม่ได้เปิดเมนู" ซึ่งหลอกพนักงาน
  function _exitThr(r) { if (r && r.error) throw r.error; return r; }
  function _exitCyc(dateIso) {
    const t = new Date(String(dateIso) + 'T00:00:00'); const day = t.getDate();
    const endRef = (day <= 20) ? new Date(t.getFullYear(), t.getMonth(), 20)
                               : new Date(t.getFullYear(), t.getMonth() + 1, 20);
    return { start: _iso(new Date(endRef.getFullYear(), endRef.getMonth() - 1, 21)), end: _iso(endRef) };
  }
  async function _exitPayDay(cycEnd) {
    let pd = 1;
    try {
      const { data } = await sb.from('payroll_config').select('key,value').eq('key', 'payday').maybeSingle();
      const n = Number(((data || {}).value || {}).day); if (n > 0) pd = n;
    } catch (_e) { }
    const e = new Date(String(cycEnd) + 'T00:00:00');
    return _iso(new Date(e.getFullYear(), e.getMonth() + 1, pd));
  }
  // ยอดที่ "ตั้งหักไว้" — ไม่ใช่หนี้ค้าง · ระบบหักคืนตามรอบอยู่แล้วไม่ว่าจะลาออกหรือไม่
  async function _exitOwedMine(empId) {
    const out = [];
    try {
      const { data } = await sb.from('advance_requests').select('id,req_no,amount,approved_amount')
        .eq('emp_id', String(empId)).eq('status', 'paid').eq('deducted', false);
      (data || []).forEach(r => {
        const a = Number(r.approved_amount != null ? r.approved_amount : r.amount) || 0;
        if (a > 0) out.push({ label: 'เงินเบิกล่วงหน้า ' + (r.req_no || ''), amount: a });
      });
    } catch (_e) { }
    try {
      const { data: pls } = await sb.from('payroll_installments').select('*').eq('emp_id', String(empId)).eq('status', 'active');
      const ids = (pls || []).map(p => p.id); const paid = {};
      if (ids.length) {
        const { data: chs } = await sb.from('payroll_installment_charges').select('installment_id,amount,finalized').in('installment_id', ids);
        (chs || []).forEach(c => { if (c.finalized) paid[c.installment_id] = (paid[c.installment_id] || 0) + Number(c.amount || 0); });
      }
      (pls || []).forEach(p => {
        const rm = Number(p.total_amount) - Number(p.discount || 0) - (paid[p.id] || 0);
        if (rm > 0) out.push({ label: 'แผนผ่อนหัก: ' + (p.label || ''), amount: Math.round(rm * 100) / 100 });
      });
    } catch (_e) { }
    return out;
  }

  // เมนูลาออกเปิดให้ฉันอยู่ไหม + ข้อมูลที่ต้องโชว์ก่อนเซ็น
  async function myExitOpen(empId) {
    const out = { ok: false, unlocked: false, case: null, reasons: [], notice_days: 30, owed: [], owed_total: 0, ojt_open: 0, shifts_after: 0 };
    if (!empId) return out;
    try {
      const today = bangkokDate();
      const [cR, rR, stR] = await Promise.all([
        sb.from('exit_cases').select('*').eq('emp_id', String(empId))
          // ★ เฟส 4: รวมสถานะของสาย B/C/D ด้วย — พนักงานต้องเห็นเรื่องของตัวเอง ไม่ใช่รู้ทีหลัง
          //   แต่การ์ดฝั่งพนักงานต้องแยกข้อความตาม kind (ดู refreshExitCard) — ห้ามเรียกทุกใบว่า "ใบลาออก"
          .in('status', ['unlocked', 'submitted', 'mgr_ack', 'hr_logged', 'clearing', 'completed', 'notice_sent', 'recall_sent']).maybeSingle(),
        sb.from('exit_reasons').select('code,label,sort').eq('active', true),
        sb.from('app_settings').select('key,value').in('key', ['exit_notice_days']),
      ]);
      _exitThr(cR); _exitThr(rR); _exitThr(stR);
      out.ok = true;
      (stR.data || []).forEach(s => { if (s.key === 'exit_notice_days') { const n = parseInt(s.value); if (n > 0) out.notice_days = n; } });
      out.reasons = (rR.data || []).slice().sort((a, b) => (Number(a.sort) || 0) - (Number(b.sort) || 0));
      const c = cR.data;
      if (!c) return out;
      out.case = c;
      const expired = !!(c.unlock_expires_at && new Date(c.unlock_expires_at).getTime() < Date.now());
      out.unlocked = (c.status === 'unlocked') && !expired;
      out.expired = expired;
      if (c.status === 'unlocked' && !expired) {
        out.owed = await _exitOwedMine(empId);
        out.owed_total = out.owed.reduce((s, o) => s + Number(o.amount || 0), 0);
        try {
          const { data: oj } = await sb.from('ojt_enrollments').select('id').eq('emp_id', String(empId)).in('status', ['open', 'extended']);
          out.ojt_open = (oj || []).length;
        } catch (_e) { }
        try {
          const { data: sc } = await sb.from('schedules').select('work_date').eq('emp_id', String(empId)).gt('work_date', today);
          out.shifts_after = (sc || []).length;
        } catch (_e) { }
      }
      return out;
    } catch (e) { if (_exitMiss(e)) { out.not_installed = true; return out; } throw e; }
  }

  // ดูตัวอย่างผลก่อนเซ็น (เรียกซ้ำได้ตอนพนักงานเปลี่ยนวันทำงานวันสุดท้าย)
  async function myExitPreview(empId, lastWorkDate) {
    const o = { ok: false };
    if (!empId || !lastWorkDate) return o;
    const today = bangkokDate();
    const cyc = _exitCyc(lastWorkDate);
    const given = Math.round((new Date(lastWorkDate + 'T00:00:00') - new Date(today + 'T00:00:00')) / 86400000);
    let req = 30;
    try {
      const { data } = await sb.from('app_settings').select('value').eq('key', 'exit_notice_days').maybeSingle();
      const n = parseInt((data || {}).value); if (n > 0) req = n;
    } catch (_e) { }
    let shifts = 0;
    try {
      const { data: sc } = await sb.from('schedules').select('work_date').eq('emp_id', String(empId)).gt('work_date', lastWorkDate);
      shifts = (sc || []).length;
    } catch (_e) { }
    return {
      ok: true, last_work_date: lastWorkDate, notice_days_req: req, notice_days_given: given,
      notice_short: given < req, final_cycle: cyc, final_pay_date: await _exitPayDay(cyc.end), shifts_after: shifts,
    };
  }

  // ยื่นใบลาออก + ลายเซ็น
  //   sign_hash = sha256 ของตัวหนังสือฉบับที่แสดงบนจอตอนกดเซ็น — ผูกลายเซ็นกับข้อความ
  async function myExitSubmit(p) {
    p = p || {};
    const empId = String(p.emp_id || '');
    if (!empId) return { ok: false, error: 'ไม่ระบุรหัสพนักงาน' };
    if (!p.last_work_date) return { ok: false, error: 'ยังไม่ได้เลือกวันทำงานวันสุดท้าย' };
    if (!p.sign_data) return { ok: false, error: 'ยังไม่ได้ลงลายมือชื่อ' };
    try {
      const { data: c } = _exitThr(await sb.from('exit_cases').select('*').eq('emp_id', empId).eq('status', 'unlocked').maybeSingle());
      if (!c) return { ok: false, error: 'ยังไม่ได้เปิดเมนูลาออกให้คุณ หรือเมนูถูกปิดไปแล้ว — ติดต่อสำนักงาน' };
      if (c.unlock_expires_at && new Date(c.unlock_expires_at).getTime() < Date.now())
        return { ok: false, error: 'เมนูหมดอายุแล้ว — ติดต่อสำนักงานให้เปิดใหม่' };

      const today = bangkokDate();
      if (String(p.last_work_date) < today) return { ok: false, error: 'วันทำงานวันสุดท้ายอยู่ก่อนวันนี้' };
      const given = Math.round((new Date(p.last_work_date + 'T00:00:00') - new Date(today + 'T00:00:00')) / 86400000);
      const req = Number(c.notice_days_req) || 30;
      const short = given < req;
      // แจ้งไม่ครบ = ยื่นได้ แต่ต้องติ๊กรับทราบก่อน (เก็บเป็นหลักฐาน ไม่ใช่การห้าม)
      if (short && p.notice_ack !== true) return { ok: false, error: 'กรุณาติ๊กรับทราบว่าแจ้งล่วงหน้าไม่ครบก่อนยื่น' };

      const now = new Date().toISOString();
      const url = await uploadPhoto('employee-docs', 'exit-sign/' + c.id + '-' + Date.now() + '.png', p.sign_data);
      const cyc = _exitCyc(p.last_work_date);
      const patch = {
        status: 'submitted', notice_date: today, last_work_date: p.last_work_date,
        effective_date: p.last_work_date,
        notice_days_given: given, notice_short: short, notice_ack: !!p.notice_ack,
        reason_code: String(p.reason_code || ''), reason_text: String(p.reason_text || '').slice(0, 2000),
        contact_after: String(p.contact_after || '').slice(0, 300),
        submitted_at: now, submit_ua: String(p.ua || '').slice(0, 300),
        sign_url: url, sign_at: now, sign_ua: String(p.ua || '').slice(0, 300),
        sign_hash: String(p.sign_hash || '').slice(0, 128),
        final_cycle: cyc.start + '..' + cyc.end, final_pay_date: await _exitPayDay(cyc.end),
        updated_at: now,
      };
      const { error } = await sb.from('exit_cases').update(patch).eq('id', c.id).eq('status', 'unlocked');
      if (error) throw error;
      const { count } = await sb.from('exit_steps').select('id', { count: 'exact', head: true }).eq('case_id', c.id);
      await sb.from('exit_steps').insert({
        case_id: c.id, seq: (count || 0) + 1, stage: 'submit', actor: c.emp_name || empId, actor_role: 'emp',
        note: 'ยื่นใบลาออก · วันทำงานวันสุดท้าย ' + p.last_work_date + ' · แจ้งล่วงหน้า ' + given + ' วัน'
            + (short ? ' (ไม่ครบ ' + req + ' วัน — รับทราบแล้ว)' : '')
            + (p.reason_text ? ' · ' + String(p.reason_text).slice(0, 200) : ''),
      });
      return { ok: true, case_no: c.case_no, final_pay_date: patch.final_pay_date, notice_short: short };
    } catch (e) { if (_exitMiss(e)) return { ok: false, not_installed: true, error: 'ยังไม่ได้ติดตั้งระบบพ้นสภาพ' }; throw e; }
  }

  // ขอถอนใบลาออก — ฝ่ายเดียวถอนไม่ได้ บันทึกคำขอไว้ให้สำนักงานพิจารณายินยอม
  async function myExitWithdrawAsk(empId, reason) {
    if (!empId) return { ok: false, error: 'ไม่ระบุรหัสพนักงาน' };
    try {
      // ★ ถอนได้เฉพาะ "ใบลาออกที่ตัวเองยื่น" — เลิกจ้าง/ไม่ผ่านทดลองงาน/ละทิ้งหน้าที่ ไม่ใช่เรื่องที่พนักงานถอนได้
      // ★ 2 ม.ค. 70 — เพิ่ม clearing: ใบที่เดินไปถึงขั้นเคลียร์ยอดแล้วก็ยังขอถอนได้
      //   ตราบใดที่ยังไม่ปิดเคส (เคสจริง: ลาออกแล้วกลับเข้าทำงานก่อนถึงวันจ่ายงวดสุดท้าย)
      const { data: c } = _exitThr(await sb.from('exit_cases').select('id,case_no,status,emp_name,kind')
        .eq('emp_id', String(empId)).in('status', ['submitted', 'mgr_ack', 'hr_logged', 'clearing']).maybeSingle());
      if (!c) return { ok: false, error: 'ไม่มีใบลาออกที่ถอนได้' };
      if (c.kind !== 'resign') return { ok: false, error: 'ใบนี้ไม่ใช่ใบลาออกที่ท่านยื่นเอง จึงถอนไม่ได้ — ถ้าต้องการชี้แจง ให้ติดต่อสำนักงานโดยตรง' };
      const { count } = await sb.from('exit_steps').select('id', { count: 'exact', head: true }).eq('case_id', c.id);
      await sb.from('exit_steps').insert({
        case_id: c.id, seq: (count || 0) + 1, stage: 'withdraw_ask', actor: c.emp_name || String(empId), actor_role: 'emp',
        note: 'พนักงานขอถอนใบลาออก — ' + String(reason || '').slice(0, 500),
      });
      return { ok: true, msg: 'ส่งคำขอถอนแล้ว — การถอนต้องให้สำนักงานยินยอมด้วย จะยังไม่มีผลจนกว่าจะได้รับการยืนยัน' };
    } catch (e) { if (_exitMiss(e)) return { ok: false, not_installed: true, error: 'ยังไม่ได้ติดตั้งระบบพ้นสภาพ' }; throw e; }
  }

  // ขอหนังสือรับรองการทำงาน (ใบผ่านงาน) — ออกเมื่อร้องขอเท่านั้น ตามที่เจ้าของร้านกำหนด
  //   บันทึกเป็นคำขอในไทม์ไลน์ ไม่ได้ออกเอกสารเอง — สำนักงานเป็นคนออก
  async function myExitCertAsk(empId, note) {
    if (!empId) return { ok: false, error: 'ไม่ระบุรหัสพนักงาน' };
    try {
      const { data: c } = _exitThr(await sb.from('exit_cases').select('id,case_no,status,emp_name')
        .eq('emp_id', String(empId)).in('status', ['hr_logged', 'clearing', 'completed']).maybeSingle());
      if (!c) return { ok: false, error: 'ยังขอใบผ่านงานไม่ได้ — สำนักงานต้องลงรับใบลาออกก่อน' };
      const { data: had } = _exitThr(await sb.from('exit_docs').select('id,doc_no,issued_at')
        .eq('case_id', c.id).eq('doc_type', 'cert_employment'));
      if (had && had.length) return { ok: true, already: true, doc_no: had[0].doc_no,
        msg: 'ออกใบผ่านงานให้แล้ว (เลขที่ ' + had[0].doc_no + ') — ติดต่อรับได้ที่สำนักงาน' };
      const { count } = await sb.from('exit_steps').select('id', { count: 'exact', head: true }).eq('case_id', c.id);
      await sb.from('exit_steps').insert({
        case_id: c.id, seq: (count || 0) + 1, stage: 'cert_ask', actor: c.emp_name || String(empId), actor_role: 'emp',
        note: 'พนักงานขอหนังสือรับรองการทำงาน' + (String(note || '').trim() ? (' — ' + String(note).trim().slice(0, 300)) : ''),
      });
      return { ok: true, msg: 'ส่งคำขอแล้ว — สำนักงานจะออกหนังสือรับรองการทำงานให้ แล้วติดต่อกลับ' };
    } catch (e) { if (_exitMiss(e)) return { ok: false, not_installed: true, error: 'ยังไม่ได้ติดตั้งระบบพ้นสภาพ' }; throw e; }
  }

  // ---------- สรุปวินัยของตัวเอง (ใช้ในประกาศ/หน้าพนักงาน) ----------
  // ★ 7 ธ.ค. 69 — พนักงานต้องเห็นตัวเลขของตัวเองถึงจะเข้าใจว่ากติกาใหม่กระทบตัวเองอย่างไร
  //   คืนสองชุดที่ "คนละเรื่องกัน" โดยตั้งใจ — เพราะเดิมสองอย่างนี้ใช้ชื่อซ้ำกันจนเข้าใจผิด
  //     · รอบนี้ (21–20)        → สาย/ขาด/คะแนน  = ใช้ตัดสินเบี้ยวินัยกับโบนัสเท่านั้น
  //     · นับตามกติกาใหม่        → สาย x/N ใน W วัน · ขาด x/M = ใช้ตัดสินว่าจะเปิดวาระวินัยไหม
  //   อ่านอย่างเดียวทั้งหมด ไม่เขียนอะไรลงฐานข้อมูล
  async function myDiscSnapshot(empId) {
    const out = {
      ok: false, cycle: null, score: null, band_label: '', band_color: '',
      cycle_late: 0, cycle_absent: 0,
      count_from: null, started: false, ded_from: null,
      late_rule: 0, late_window_days: 30, absent_rule: 1, absent_run_severe: 3, backfile_days: 3,
      cycle_absent_dates: [],
      roll_late: 0, roll_late_dates: [], roll_absent: 0, roll_absent_dates: [], absent_run: 0,
      would_open: false, severe: false,
    };
    if (!empId) return out;
    try {
      const today = bangkokDate();
      const st = {};
      try {
        const { data } = await sb.from('app_settings').select('key,value').in('key',
          ['disc_count_from', 'disc_late_count', 'disc_late_window_days', 'disc_absent_count',
           'disc_absent_run_severe', 'disc_sick_backfile_days', 'disc_late_total_min']);
        (data || []).forEach(r => { st[r.key] = r.value; });
      } catch (_e) { }
      const numOf = (k, d) => { const n = parseInt(st[k]); return n > 0 ? n : d; };
      out.count_from        = st.disc_count_from ? String(st.disc_count_from).slice(0, 10) : null;
      out.late_rule         = numOf('disc_late_count', 0);
      // ★ 10 ธ.ค. 69 — เกณฑ์สายต้องครบทั้ง "ครั้ง" และ "นาทีรวม" (0 = ปิดเงื่อนไขนาที)
      //   พนักงานต้องเห็นเกณฑ์ชุดเดียวกับที่ระบบใช้จริง ไม่งั้นเปิดแอปมาเห็นตัวเลขไม่ตรงกับที่ ผจก. บอก
      out.late_total_min    = (() => { const n = parseInt(st.disc_late_total_min); return isFinite(n) && n >= 0 ? n : 30; })();
      out.late_window_days  = Math.max(1, numOf('disc_late_window_days', 30));
      out.absent_rule       = Math.max(1, numOf('disc_absent_count', 1));
      out.absent_run_severe = Math.max(2, numOf('disc_absent_run_severe', 3));
      out.backfile_days     = numOf('disc_sick_backfile_days', 3);
      out.started = !!(out.count_from && out.late_rule > 0 && out.count_from <= today);

      const emp = await _empSelf(empId, 'start_date,end_date,is_manager,branch_id,nickname,name');
      if (!emp) return out;

      // ----- ชุดที่ 1: รอบคะแนนปัจจุบัน (21–20) -----
      const cyc = cycleRange21();
      const endEff = cyc.end < today ? cyc.end : today;
      out.cycle = { start: cyc.start, end: cyc.end };
      const [attR, shR, scCfgR, scRulesR, scBandsR, scEvR, schR, lvR, _stS] = await Promise.all([
        sb.from('attendance').select('work_date,check_in,check_out,late_min,day_value,shift_id' + (await _legSel()))
          .eq('emp_id', String(empId)).gte('work_date', cyc.start).lte('work_date', endEff),
        sb.from('shifts').select('shift_id,day_value,start_time,end_time'),
        sb.from('score_config').select('start_score').eq('id', 1).maybeSingle(),
        sb.from('score_rules').select('*'),
        sb.from('score_bands').select('*'),
        sb.from('score_events').select('points').eq('emp_id', String(empId)).gte('event_date', cyc.start).lte('event_date', cyc.end),
        sb.from('schedules').select('work_date,shift_id,note').eq('emp_id', String(empId)).gte('work_date', cyc.start).lte('work_date', endEff),
        sb.from('leaves').select('start_date,end_date').eq('emp_id', String(empId)).eq('status', 'approved').lte('start_date', cyc.end).gte('end_date', cyc.start),
        _loadSettings(),
      ]);
      const dvOf = _dvFn(shR.data);
      const attAll = attR.data || [];
      const schOk = _dropPhantom(schR.data, attAll, String(empId));
      const worked = new Set(attAll.filter(a => a.check_in).map(a => a.work_date));
      const onLv = d => (lvR.data || []).some(l => d >= l.start_date && d <= (l.end_date || l.start_date));
      const schedMap = _schedMapFor(schOk, emp, today);
      const daysW = _workDaysFor(attAll, schOk, dvOf, _shiftHoursMap(shR.data), !!emp.is_manager);
      const sc = _computeScore({ cfg: scCfgR.data, rules: scRulesR.data, bands: scBandsR.data, events: scEvR.data,
        att: attAll, schedMap, dvOf, worked, onLeave: onLv, daysWorked: daysW,
        minWD: Number((_stS || {}).min_work_days || 0), minWDpen: Number((_stS || {}).min_work_days_penalty || 0),
        dedFrom: _dedFromFor(cyc, { disc_count_from: out.count_from }), disc: st, cycEnd: cyc && cyc.end });   // ★ 19 ธ.ค. 69 — ตรงกับ hrScoreGet
      if (sc && sc.enabled !== false) {
        out.score = sc.score; out.band_label = sc.band_label || ''; out.band_color = sc.band_color || '';
        out.ded_from = sc.ded_from || null;     // ★ หน้าจอใช้บอกว่า "คะแนนหักตั้งแต่วันนี้"
      }
      out.cycle_late   = attAll.filter(a => a.check_in && a.late_min > 0).length;
      // ★ _absentOf คืน { days, weighted } ไม่ใช่ตัวเลข — ถ้าใส่ตรง ๆ หน้าจอจะขึ้น [object Object]
      const _ab = _absentOf(schedMap, worked, onLv, dvOf);
      out.cycle_absent = Number((_ab && typeof _ab === 'object') ? (_ab.weighted || 0) : (_ab || 0));
      out.cycle_absent_dates = (_ab && _ab.days) ? _ab.days : [];

      // ----- ชุดที่ 2: หน้าต่างกติกาใหม่ -----
      if (out.started) {
        // ★ อ่านเป็น UTC ('...Z') ทุกจุด — อ่านเป็นเวลาท้องถิ่นแล้ววันจะเลื่อนไป 1 วัน
        const d0 = new Date(today + 'T00:00:00Z'); d0.setUTCDate(d0.getUTCDate() - (out.late_window_days - 1));
        let from = d0.toISOString().slice(0, 10);
        if (out.count_from > from) from = out.count_from;
        // ★ 22 ธ.ค. 69 — ต้องตรงกับ hrDiscipline ทุกประการ (บทเรียนจากคะแนนวินัยไม่ตรงกันเมื่อ 19 ธ.ค.)
        //   · นับเฉพาะเหตุที่เกิดหลังวันปิดเอกสารใบตักเตือนล่าสุด — ความผิดที่ดำเนินการไปแล้วไม่นับซ้ำ
        //   · นาทีที่โชว์ต้องเป็น "สายจริง" ก่อนหักผ่อนผัน ไม่งั้นอ่านว่าสายนิดเดียวทั้งที่สายมาก
        const [rAtt, rSch, rLv, rAct, rShf] = await Promise.all([
          sb.from('attendance').select('work_date,check_in,late_min,shift_id').eq('emp_id', String(empId)).gte('work_date', from).lte('work_date', today),
          sb.from('schedules').select('work_date,shift_id,note').eq('emp_id', String(empId)).gte('work_date', from).lte('work_date', today),
          sb.from('leaves').select('start_date,end_date,status').eq('emp_id', String(empId)).neq('status', 'rejected').lte('start_date', today).gte('end_date', from),
          sb.from('disc_actions').select('action_type,doc_at,status').eq('emp_id', String(empId)).neq('status', 'cancelled'),
          sb.from('shifts').select('shift_id,grace_min'),
        ]);
        const _grace = {}; ((rShf.data) || []).forEach(x => { _grace[x.shift_id] = Number(x.grace_min != null ? x.grace_min : 5) || 0; });
        const _lastDoc = ((rAct.data) || [])
          .filter(a => ['verbal', 'written', 'warning'].includes(a.action_type) && a.doc_at)
          .map(a => String(a.doc_at).slice(0, 10)).sort().pop() || null;
        const _afterDoc = d => !_lastDoc || String(d) > _lastDoc;
        out.count_after_doc = _lastDoc;
        const wk = new Set(((rAtt.data) || []).filter(a => a.check_in).map(a => a.work_date));
        const lv = new Set();
        ((rLv.data) || []).forEach(l => {
          let d = new Date(l.start_date + 'T00:00:00Z'), z = new Date((l.end_date || l.start_date) + 'T00:00:00Z');
          for (let i = 0; i < 200 && d <= z; i++) { lv.add(d.toISOString().slice(0, 10)); d = new Date(d.getTime() + 86400000); }
        });
        const _rlAllRows = ((rAtt.data) || []).filter(a => a.check_in && a.late_min > 0);
        const _rlRows = _rlAllRows.filter(a => _afterDoc(a.work_date));
        out.roll_late_dates = _rlRows.map(a => a.work_date).sort();
        out.roll_late_min = _rlRows.reduce((s, a) => s + (Number(a.late_min) || 0), 0);   // นาทีที่นับเข้าเกณฑ์ (หลังหักผ่อนผัน)
        out.roll_late_min_raw = _rlRows.reduce((s, a) => s + (Number(a.late_min) || 0) + (_grace[a.shift_id] || 0), 0);   // ★ นาทีที่สายจริง
        out.roll_late_before = Math.max(0, _rlAllRows.length - _rlRows.length);
        const _raAll = ((rSch.data) || []).filter(s =>
          s.shift_id && s.work_date < today && String(s.note || '') !== 'เพิ่มเข้ากะเฉพาะกิจ'
          && !wk.has(s.work_date) && !lv.has(s.work_date)).map(s => s.work_date).sort();
        out.roll_absent_dates = _raAll.filter(_afterDoc);
        out.roll_absent_before = Math.max(0, _raAll.length - out.roll_absent_dates.length);
        out.roll_late = out.roll_late_dates.length;
        out.roll_absent = out.roll_absent_dates.length;
        // ขาดติดกันยาวสุด
        let best = 0, cur = 0, prev = null;
        out.roll_absent_dates.forEach(d => {
          const gap = prev ? (new Date(d + 'T00:00:00Z') - new Date(prev + 'T00:00:00Z')) / 86400000 : null;
          cur = (gap === 1) ? cur + 1 : 1; if (cur > best) best = cur; prev = d;
        });
        out.absent_run = best;
        // ★ 10 ธ.ค. 69 — เกณฑ์สายต้องครบทั้งจำนวนครั้งและนาทีรวม ให้ตรงกับฝั่ง hr-api (hrDiscipline)
        const _hitL = out.late_rule > 0 && out.roll_late >= out.late_rule
                      && (out.late_total_min <= 0 || out.roll_late_min > out.late_total_min);
        out.would_open = _hitL || (out.roll_absent >= out.absent_rule);
        out.severe = best >= out.absent_run_severe;
      }
      out.ok = true;
    } catch (e) { console.error('disc snapshot', e); }
    return out;
  }

  // ---------- พนักงานส่งคำขอลา (รออนุมัติ) ----------
  async function requestLeave({ empId, start_date, end_date, type, reason, doc }) {
    if (!empId || !start_date) throw new Error('ต้องระบุรหัสพนักงานและวันที่');
    const emp = await lookupEmployee(empId);
    if (!emp) throw new Error('ไม่พบรหัสพนักงานนี้');
    if (emp.active === false) throw new Error('รหัสพนักงานนี้ถูกปิดใช้งาน');
    // ล็อก: มีข้อเสนอแนะเพิ่มเติมจาก HR ที่ยังไม่ตอบ → ต้องตอบก่อนยื่นใบใหม่ (กันความซับซ้อน)
    const { data: openProp } = await sb.from('leaves').select('leave_id').eq('emp_id', empId).eq('status', 'proposed').is('response', null).limit(1);
    if (openProp && openProp.length) throw new Error('คุณมีข้อเสนอแนะเพิ่มเติมจากผู้จัดการที่ยังไม่ได้ตอบ กรุณาตอบรับ/ปฏิเสธก่อนยื่นใบลาใหม่ค่ะ');
    const end = end_date || start_date;
    const today = bangkokDate();
    // เงื่อนไขตามประเภทการลา
    const { data: rule } = await sb.from('leave_types').select('*').eq('type', type).maybeSingle();
    if (rule) {
      if (!rule.allow_backdate && start_date < today)
        throw new Error('ประเภท "' + type + '" ลาย้อนหลังไม่ได้');
      // ★ 7 ธ.ค. 69 — เพดานการยื่นย้อนหลัง (leave_types.backdate_days · ว่าง = ไม่จำกัดเหมือนเดิม)
      //   เดิม allow_backdate = true แปลว่าย้อนได้ไม่จำกัด วันขาดงานเมื่อสามเดือนก่อนก็ยื่นลบทิ้งได้
      if (rule.allow_backdate && rule.backdate_days != null && start_date < today) {
        const _back = _diffDays(start_date, today);
        if (_back > Number(rule.backdate_days))
          throw new Error('ประเภท "' + type + '" ยื่นย้อนหลังได้ไม่เกิน ' + rule.backdate_days
            + ' วัน — วันที่เลือกย้อนไป ' + _back + ' วันแล้ว กรุณาติดต่อผู้จัดการหรือสำนักงาน');
      }
      if (!rule.allow_backdate && rule.advance_days > 0 && _diffDays(today, start_date) < rule.advance_days)
        throw new Error('ประเภท "' + type + '" ต้องลาล่วงหน้าอย่างน้อย ' + rule.advance_days + ' วัน');
      if (rule.quota_per_year != null) {   // quota_per_year = โควตาต่อรอบเงินเดือน (คงชื่อคอลัมน์เดิม)
        const usage = await getLeaveUsage(empId, start_date);   // นับตามรอบเงินเดือน (21–20) ที่ครอบวันลา
        const used = usage[type] || 0;
        const reqDays = _inclusiveDays(start_date, end);
        if (used + reqDays > rule.quota_per_year) {
          const _cyc = cycleRange21(start_date);
          throw new Error('เกินโควตา "' + type + '" (' + rule.quota_per_year + ' วัน/รอบ) — รอบนี้ (' + _cyc.start + ' ถึง ' + _cyc.end + ') ใช้ไปแล้ว ' + used + ' วัน ขอเพิ่ม ' + reqDays + ' วัน');
        }
      }
      if (rule.require_doc && !doc)
        throw new Error('ประเภท "' + type + '" ต้องแนบเอกสาร (เช่น ใบรับรองแพทย์)');
    }
    // ทับวันที่ถูกจัดไปทำแทนสาขา → บล็อก
    const { data: cov } = await sb.from('schedules').select('work_date')
      .eq('emp_id', empId).eq('is_cover', true).gte('work_date', start_date).lte('work_date', end);
    if (cov && cov.length)
      throw new Error('ช่วงนี้คุณถูกจัดไปทำแทนสาขา (' + cov.map(c => c.work_date).join(', ') + ') กรุณาติดต่อ HR ก่อนลา');
    // อัปโหลดเอกสารแนบ (ถ้ามี)
    let doc_url = null;
    if (doc) doc_url = await uploadPhoto('employee-docs', empId + '/leave_' + Date.now() + '.jpg', doc);
    const row = { emp_id: empId, start_date, end_date: end, type: type || null, reason: reason || null, status: 'pending', doc_url };
    const { error } = await sb.from('leaves').insert(row);
    if (error) throw error;
    return { ok: true };
  }
  // ---------- ข้อเสนอแนะเพิ่มเติมการลา (จาก HR) — ดึงที่ค้าง + ประวัติ ----------
  async function getLeaveProposals(empId) {
    if (!empId) return { pending: [], history: [] };
    const { data } = await sb.from('leaves')
      .select('leave_id,start_date,end_date,type,reason,status,proposal_msg,proposal_at,response,response_msg,response_at')
      .eq('emp_id', empId).not('proposal_at', 'is', null).order('proposal_at', { ascending: false }).limit(20);
    const rows = data || [];
    const pending = rows.filter(l => l.status === 'proposed' && !l.response);   // รอตอบ
    return { pending, history: rows };
  }
  // ---------- พนักงานตอบข้อเสนอ (ยอมรับ/ปฏิเสธ) — ปฏิเสธต้องมีเหตุผล ----------
  async function respondProposal(empId, leave_id, response, note) {
    if (!empId || !leave_id) throw new Error('ข้อมูลไม่ครบ');
    response = (response === 'accepted') ? 'accepted' : 'declined';
    note = (note || '').trim();
    if (response === 'declined' && !note) throw new Error('กรุณาระบุเหตุผลที่ไม่ยอมรับ');
    const { data: lv } = await sb.from('leaves').select('leave_id,emp_id,status').eq('leave_id', leave_id).maybeSingle();
    if (!lv || lv.emp_id !== empId) throw new Error('ไม่พบใบลานี้');
    if (lv.status !== 'proposed') throw new Error('ใบลานี้ไม่ได้อยู่ระหว่างรอตอบแล้ว');
    const upd = { response, response_msg: note || null, response_at: new Date().toISOString(), proposal_seen: true };
    const { error } = await sb.from('leaves').update(upd).eq('leave_id', leave_id).eq('emp_id', empId);
    if (error) throw error;
    return { ok: true, response };
  }

  // ---------- กล่องแจ้งเตือนของฉัน (คะแนน/ข้อความจากระบบ) ----------
  async function getMyNotifications(empId) {
    if (!empId) return { unseen: [], all: [] };
    const { data } = await sb.from('emp_notifications').select('*').eq('emp_id', empId).order('created_at', { ascending: false }).limit(30);
    const rows = data || [];
    return { unseen: rows.filter(n => !n.seen_at), all: rows };
  }
  async function markNotificationsSeen(empId, ids) {
    if (!empId) return { ok: true };
    let q = sb.from('emp_notifications').update({ seen_at: new Date().toISOString() }).eq('emp_id', empId).is('seen_at', null);
    if (Array.isArray(ids) && ids.length) q = q.in('id', ids);
    const { error } = await q; if (error) throw error;
    return { ok: true };
  }

  // ---------- ใบลาของฉัน (ดูสถานะ + เหตุผลปฏิเสธ) ----------
  async function myLeaves(empId) {
    const { data, error } = await sb.from('leaves')
      .select('leave_id,start_date,end_date,type,reason,status,hr_note,created_at')
      .eq('emp_id', empId).order('start_date', { ascending: false }).limit(10);
    if (error) throw error;
    return data || [];
  }

  // ---------- พนักงานกรอกข้อมูลตัวเอง + อัปเอกสาร (รอ HR อนุมัติ) ----------
  async function lookupEmployee(empId) {
    // ★ แก้ 15 ก.ย. 69 — ต้องมี is_manager ด้วย ไม่งั้นโค้ดที่เช็ก emp.is_manager ไม่เคยทำงาน
    //   (ทำให้ ผจก. เปิดหน้ารับส่งผลัดแล้วไม่เห็นงานของตัวเอง)
    // ★ 5 ธ.ค. 69 — เอา position มาด้วย เพื่อเช็กสิทธิ์รายตำแหน่ง (emp_positions)
    //   ฐานข้อมูลเก่าที่ยังไม่มีคอลัมน์นี้ → ถอยไปใช้ชุดเดิม ไม่ให้หน้าพัง
    const COLS='emp_id,name,nickname,active,branch_id,default_shift,is_manager';
    try{
      const r = await sb.from(await _EMPT()).select(COLS+',position').eq('emp_id', empId).maybeSingle();
      if(!r.error) return r.data || null;
    }catch(e){}
    const { data } = await sb.from(await _EMPT()).select(COLS).eq('emp_id', empId).maybeSingle();
    return data || null;
  }
  // ★ ดึงข้อมูลที่เคยกรอกไว้ มาแสดงในฟอร์ม (แก้ไขต่อได้ ไม่ต้องพิมพ์ใหม่ทั้งหมด)
  //   ลำดับความสำคัญ: ใบที่ยังรอผู้จัดการอนุมัติ (ล่าสุด) > ข้อมูลที่อนุมัติแล้วในทะเบียนพนักงาน
  const PROFILE_FIELDS = ['name', 'nickname', 'phone', 'email', 'address', 'emergency_name', 'emergency_phone',
    'bank_name', 'bank_account', 'id_card', 'photo_url', 'idcard_url', 'bankbook_url', 'house_url', 'edu_url'];
  async function getMyProfile(empId) {
    if (!empId) return null;
    const emp = await _empSelf(empId, 'emp_id,name,nickname,active,branch_id,' + PROFILE_FIELDS.join(','));
    if (!emp) return null;

    const { data: subs } = await sb.from('profile_submissions').select('*')
      .eq('emp_id', String(empId)).order('submitted_at', { ascending: false }).limit(1);
    const last = (subs && subs[0]) || null;
    const pending = last && last.status === 'pending' ? last : null;

    const profile = {};
    PROFILE_FIELDS.forEach(k => {
      const fromSub = pending && pending[k] != null && pending[k] !== '' ? pending[k] : null;
      profile[k] = fromSub != null ? fromSub : (emp[k] != null ? emp[k] : '');
    });
    return {
      emp: { emp_id: emp.emp_id, name: emp.name, nickname: emp.nickname, active: emp.active, branch_id: emp.branch_id },
      profile,
      pending: !!pending,                                   // มีใบรอผู้จัดการตรวจอยู่
      pending_at: pending ? pending.submitted_at : null,
      last_status: last ? last.status : null,               // pending | approved | rejected
      last_at: last ? last.submitted_at : null,
      reject_note: last && last.status === 'rejected' ? (last.note || last.review_note || '') : '',
    };
  }

  async function submitProfile(p) {
    const emp = await lookupEmployee(p.empId);
    if (!emp) throw new Error('ไม่พบรหัสพนักงานนี้ (ให้ผู้จัดการสร้างรหัสก่อน)');
    if (emp.active === false) throw new Error('รหัสพนักงานนี้ถูกปิดใช้งาน');
    const base = p.empId + '/' + Date.now();
    const up = async (val, name) => val ? await uploadPhoto('employee-docs', base + '_' + name + '.jpg', val) : null;
    // ★ เอกสารที่ "ไม่ได้ถ่ายใหม่" ให้ยกไฟล์เดิมมาแนบในใบนี้ด้วย (ผู้จัดการจะได้เห็นครบทุกใบ)
    const keep = p.keep || {};
    const doc = async (val, name, keepUrl) => (await up(val, name)) || (keepUrl || null);
    const row = {
      emp_id: p.empId, name: p.name || emp.name, nickname: p.nickname || null,
      phone: p.phone || null, email: p.email || null, address: p.address || null,
      emergency_name: p.emergency_name || null, emergency_phone: p.emergency_phone || null,
      bank_name: p.bank_name || null, bank_account: p.bank_account || null, id_card: p.id_card || null,
      photo_url: await doc(p.photo, 'photo', keep.photo_url),
      idcard_url: await doc(p.idcard, 'idcard', keep.idcard_url),
      bankbook_url: await doc(p.bankbook, 'bankbook', keep.bankbook_url),
      house_url: await doc(p.house, 'house', keep.house_url),
      edu_url: await doc(p.edu, 'edu', keep.edu_url),
      status: 'pending',
    };
    const { error } = await sb.from('profile_submissions').insert(row);
    if (error) throw error;
    return { ok: true };
  }

  // ============================================================
  // เบิกเงินล่วงหน้า (Salary Advance) — ฝั่งพนักงาน
  //   วงเงิน = อัตราต่อวัน × วันทำงานจริงในรอบ × ตัวคูณวินัย (ไม่เกินเพดานสูงสุด)
  //   คำนวณสดฝั่งเซิร์ฟเวอร์ทุกครั้ง — ไม่เชื่อค่าที่หน้าเว็บส่งมา
  // ============================================================
  async function _advCfg() {
    const { data } = await sb.from('advance_config').select('*').eq('id', 1).maybeSingle();
    return data || {
      enabled: true, max_amount: 3000, rate_per_day: 150, min_amount: 0, round_to: 100, min_request: 100,
      window_start: 10, window_end: 12, approve_day: 15, payout_start: 20, payout_end: 22,
      min_reason_len: 20, min_service_days: 0, require_face: true, allow_cancel: true,
      emergency_enabled: true, emergency_max_per_year: 2, emergency_window_hours: 24,
      emergency_pay_days: 2, emergency_count_in_cap: true, emergency_require_evidence: true,
    };
  }
  const _cycleMonth = () => cycleRange21().end.slice(0, 7);   // YYYY-MM ของ "เดือนสิ้นรอบ 21–20" (รอบจ่าย)
  const _advMonth = () => _cycleMonth();                      // เบิกเงินล่วงหน้า: สังกัดรอบสิ้นเดือนนี้ (ไม่ใช่เดือนปฏิทิน)

  // สิทธิ์เบิกฉุกเฉินที่ ผจก. เปิดให้ (ยังไม่หมดอายุ / ยังไม่ถูกใช้)
  async function getAdvanceWindow(empId) {
    if (!empId) return null;
    const nowIso = new Date().toISOString();
    const { data } = await sb.from('advance_windows').select('*')
      .eq('emp_id', String(empId)).eq('status', 'open').gt('expires_at', nowIso)
      .order('opened_at', { ascending: false }).limit(1);
    return (data && data[0]) || null;
  }

  // ★ คำนวณ "วงเงินเบิก" — แสดงให้พนักงานเห็นทันทีที่เปิดหน้า (ไม่ต้องรออนุมัติ)
  async function getAdvanceQuota(empId) {
    const emp = await lookupEmployee(empId);
    if (!emp) throw new Error('ไม่พบรหัสพนักงานนี้');
    if (emp.active === false) throw new Error('รหัสพนักงานนี้ถูกปิดใช้งาน');

    const cfg = await _advCfg();
    const today = bangkokDate();
    const day = Number(today.slice(8, 10));
    const month = _advMonth();
    const cyc = cycleRange21();
    const endEff = cyc.end < today ? cyc.end : today;

    const [attR, shR, scCfgR, scRulesR, scBandsR, scEvR, capR, reqR, win, empFull, schR, lvR, _stA] = await Promise.all([
      sb.from('attendance').select('work_date,check_in,check_out,late_min,day_value,shift_id' + (await _legSel()))
        .eq('emp_id', emp.emp_id).gte('work_date', cyc.start).lte('work_date', endEff),
      sb.from('shifts').select('shift_id,day_value,start_time,end_time'),
      sb.from('score_config').select('start_score').eq('id', 1).maybeSingle(),
      sb.from('score_rules').select('*'),
      sb.from('score_bands').select('*'),
      sb.from('score_events').select('points').eq('emp_id', emp.emp_id).gte('event_date', cyc.start).lte('event_date', cyc.end),
      sb.from('advance_emp_cap').select('*').eq('emp_id', emp.emp_id).maybeSingle(),
      sb.from('advance_requests').select('amount,approved_amount,status,kind')
        .eq('emp_id', emp.emp_id).eq('cycle_month', month),
      getAdvanceWindow(emp.emp_id),
      _empSelf(emp.emp_id, 'start_date,end_date,is_manager,bank_name,bank_account,branch_id,nickname,name').then(d => ({ data: d })),
      sb.from('schedules').select('work_date,shift_id,note').eq('emp_id', emp.emp_id).gte('work_date', cyc.start).lte('work_date', endEff),
      sb.from('leaves').select('start_date,end_date').eq('emp_id', emp.emp_id).eq('status', 'approved').lte('start_date', cyc.end).gte('end_date', cyc.start),
      _loadSettings(),
    ]);

    // ★ 21 ก.ย. 69 — วันทำงาน/ขาด/คะแนน ใช้สูตรเดียวกับหน้า HR (_workDaysFor / _schedMapFor / _computeScore)
    //   เดิมเขียนแยกไว้อีกชุด: นับแถวตารางที่ไม่มีกะ (วันหยุด) เป็นขาดงาน · ไม่ตัดเวรเฉพาะกิจ · ไม่ดูวันเริ่มงาน · ไม่ clamp ที่ 100
    //   → คะแนนต่ำเกินจริง → ตัวคูณวินัยต่ำ → วงเงินเบิกน้อยกว่าที่ควรได้
    const eRow = empFull.data || {};
    const dvOf = _dvFn(shR.data);
    const att = (attR.data || []).filter(a => a.check_in);
    const schOk = _dropPhantom(schR.data, attR.data, emp.emp_id);
    const days_worked = _workDaysFor(attR.data, schOk, dvOf, _shiftHoursMap(shR.data), !!eRow.is_manager);
    const worked = new Set(att.map(a => a.work_date));
    const onLv = d => (lvR.data || []).some(l => d >= l.start_date && d <= (l.end_date || l.start_date));
    const schedMap = _schedMapFor(schOk, eRow, today);
    const sc = _computeScore({ cfg: scCfgR.data, rules: scRulesR.data, bands: scBandsR.data, events: scEvR.data, att: attR.data,
      schedMap, dvOf, worked, onLeave: onLv, daysWorked: days_worked,
      minWD: Number((_stA || {}).min_work_days || 0), minWDpen: Number((_stA || {}).min_work_days_penalty || 0),
      dedFrom: _dedFromFor(cyc, _stA), disc: _stA, cycEnd: cyc && cyc.end });   // ★ 19 ธ.ค. 69 — วงเงินเบิกผูกกับแบนด์คะแนน ต้องใช้เลขชุดเดียวกับ HR
    const score = sc.enabled === false ? 100 : sc.score;
    const bands = (scBandsR.data || []).slice().sort((a, b) => b.min_score - a.min_score);
    const band = bands.find(b => score >= b.min_score && score <= b.max_score) || null;
    const factor = band && band.advance_factor != null ? Number(band.advance_factor) : 1;

    // ---- วงเงิน ----
    // ★ ช่วงเปลี่ยนผ่าน (ระบบเพิ่งเริ่มใช้ ข้อมูลลงเวลายังไม่ครบ):
    //   use_days=false → ไม่คิดตามวันทำงานเลย ใช้เพดานสูงสุด × ตัวคูณวินัย
    //   assume_days>0  → ถ้าวันทำงานในระบบน้อยกว่าค่านี้ ให้ใช้ค่านี้แทน (กันวงเงินต่ำผิดจริง)
    const useDays = cfg.use_days !== false;
    const assume = Number(cfg.assume_days) || 0;
    const daysForCalc = useDays ? Math.max(days_worked, assume) : null;

    const roundTo = Number(cfg.round_to) || 1;
    let cap = useDays
      ? Math.floor((Number(cfg.rate_per_day) * daysForCalc * factor) / roundTo) * roundTo
      : Math.floor((Number(cfg.max_amount) * factor) / roundTo) * roundTo;
    if (cfg.min_amount && cap > 0 && cap < cfg.min_amount) cap = Number(cfg.min_amount);
    if (cap > Number(cfg.max_amount)) cap = Number(cfg.max_amount);
    const override = capR.data && capR.data.max_amount != null ? Number(capR.data.max_amount) : null;
    if (override != null) cap = Math.min(override, Number(cfg.max_amount));
    if (cap < 0) cap = 0;

    // ---- ใช้ไปแล้วในเดือนนี้ (นับคำขอที่ยังไม่ถูกปฏิเสธ/ยกเลิก) ----
    const live = (reqR.data || []).filter(r => ['submitted', 'approved', 'paid'].includes(r.status));
    const used = live.reduce((s, r) => s + Number(r.approved_amount != null ? r.approved_amount : r.amount), 0);
    const remaining = Math.max(0, cap - used);

    // ---- เปิดให้คีย์ได้ไหม ----
    const inWindow = day >= Number(cfg.window_start) && day <= Number(cfg.window_end);
    const emergency = !!win;
    const svcDays = (empFull.data && empFull.data.start_date) ? _diffDays(String(empFull.data.start_date), today) : 9999;
    const passService = svcDays >= Number(cfg.min_service_days || 0);

    let blocked = null;
    if (!cfg.enabled) blocked = 'ระบบเบิกเงินปิดใช้งานชั่วคราว';
    else if (!inWindow && !emergency) blocked = 'คีย์เบิกได้เฉพาะวันที่ ' + cfg.window_start + '–' + cfg.window_end + ' ของเดือนเท่านั้น';
    else if (!passService) blocked = 'ต้องทำงานครบ ' + cfg.min_service_days + ' วันก่อนจึงจะเบิกได้ (ปัจจุบัน ' + svcDays + ' วัน)';
    else if (remaining <= 0) blocked = cap <= 0 ? 'วงเงินของคุณเดือนนี้เป็น 0 (ยังไม่มีวันทำงานในรอบ หรือคะแนนวินัยต่ำ)' : 'คุณเบิกเต็มวงเงินของเดือนนี้แล้ว';

    return {
      ok: true,
      emp: { emp_id: emp.emp_id, name: emp.name, nickname: emp.nickname || '', branch_id: emp.branch_id || '' },
      cycle: cyc, month, today, day,
      config: {
        window_start: cfg.window_start, window_end: cfg.window_end, approve_day: cfg.approve_day,
        payout_start: cfg.payout_start, payout_end: cfg.payout_end,
        min_reason_len: cfg.min_reason_len, min_request: cfg.min_request,
        require_face: cfg.require_face, allow_cancel: cfg.allow_cancel,
        emergency_require_evidence: cfg.emergency_require_evidence,
      },
      calc: {
        rate_per_day: Number(cfg.rate_per_day), days_worked,
        use_days: useDays, assume_days: assume, days_used: daysForCalc,   // ★ วันที่ใช้คำนวณจริง
        score, band_label: band ? band.label : '', advance_factor: factor,
        max_amount: Number(cfg.max_amount), cap_override: override,
      },
      cap, used, remaining,
      in_window: inWindow,
      emergency_window: win ? { id: win.id, expires_at: win.expires_at, reason: win.reason, opened_by: win.opened_by } : null,
      can_request: !blocked,
      blocked,
      bank: { bank_name: (empFull.data && empFull.data.bank_name) || '', bank_account: (empFull.data && empFull.data.bank_account) || '' },
    };
  }

  // ★ ยื่นคำขอเบิก (ตรวจทุกเงื่อนไขซ้ำฝั่งเซิร์ฟเวอร์)
  async function submitAdvance({ empId, amount, reason, reason_category, photos, face_verified, kind }) {
    const q = await getAdvanceQuota(empId);
    const cfg = await _advCfg();
    const isEmg = kind === 'emergency';

    if (isEmg) {
      if (!cfg.emergency_enabled) throw new Error('ระบบเบิกฉุกเฉินปิดใช้งานอยู่');
      if (!q.emergency_window) throw new Error('คุณยังไม่มีสิทธิ์เบิกฉุกเฉิน — ต้องให้ผู้จัดการเปิดสิทธิ์ให้ก่อน');
      if (cfg.emergency_require_evidence && !(Array.isArray(photos) && photos.length)) throw new Error('เบิกฉุกเฉินต้องแนบหลักฐานอย่างน้อย 1 รูป');
      // โควตาต่อปี
      const yr = q.today.slice(0, 4);
      const { data: used } = await sb.from('advance_requests').select('id,status,cycle_month')
        .eq('emp_id', q.emp.emp_id).eq('kind', 'emergency').gte('cycle_month', yr + '-01').lte('cycle_month', yr + '-12');
      const cnt = (used || []).filter(r => ['submitted', 'approved', 'paid'].includes(r.status)).length;
      if (cnt >= Number(cfg.emergency_max_per_year)) throw new Error('ใช้สิทธิ์เบิกฉุกเฉินครบ ' + cfg.emergency_max_per_year + ' ครั้งในปีนี้แล้ว');
    } else {
      if (!q.in_window) throw new Error('คีย์เบิกได้เฉพาะวันที่ ' + cfg.window_start + '–' + cfg.window_end + ' ของเดือนเท่านั้น');
    }
    if (cfg.require_face && !face_verified) throw new Error('ต้องสแกนใบหน้ายืนยันตัวตนก่อนส่งคำขอ');

    const amt = Math.floor(Number(amount) || 0);
    if (amt < Number(cfg.min_request)) throw new Error('ขอเบิกขั้นต่ำ ' + cfg.min_request + ' บาท');
    if (amt > q.remaining) throw new Error('เกินวงเงินที่เบิกได้ (เหลือ ' + q.remaining + ' บาท)');

    const rs = String(reason || '').trim();
    if (rs.length < Number(cfg.min_reason_len)) throw new Error('กรุณาระบุเหตุผลอย่างน้อย ' + cfg.min_reason_len + ' ตัวอักษร (ตอนนี้ ' + rs.length + ')');

    // อัปโหลดหลักฐาน
    const urls = [];
    for (const p of (photos || [])) {
      if (!p) continue;
      if (typeof p === 'string' && /^https?:/i.test(p)) urls.push(p);
      else urls.push(await uploadPhoto('employee-docs', 'advance/' + q.emp.emp_id + '_' + Date.now() + '_' + urls.length + '.jpg', p));
    }

    // เลขที่คำขอ AD-<พ.ศ.>-#### (อิงเลขสูงสุด ไม่ใช่ count)
    const yrBE = new Date().getFullYear() + 543;
    const pre = 'AD-' + yrBE + '-';
    const { data: all } = await sb.from('advance_requests').select('req_no').like('req_no', pre + '%');
    let mx = 0; (all || []).forEach(r => { const n = parseInt(String(r.req_no).slice(pre.length), 10); if (isFinite(n) && n > mx) mx = n; });
    const req_no = pre + String(mx + 1).padStart(4, '0');

    const { data: br } = await sb.from('branches').select('name').eq('branch_id', q.emp.branch_id || '').maybeSingle();
    const row = {
      req_no, emp_id: q.emp.emp_id, emp_name: q.emp.name, nickname: q.emp.nickname || null,
      branch_id: q.emp.branch_id || null, branch_name: (br && br.name) || null,
      kind: isEmg ? 'emergency' : 'normal',
      cycle_month: q.month, amount: amt,
      reason_category: reason_category || null, reason: rs,
      photos: urls.length ? urls : null,
      bank_name: q.bank.bank_name || null, bank_account: q.bank.bank_account || null,
      days_worked: q.calc.days_worked, score: q.calc.score, band_label: q.calc.band_label,
      advance_factor: q.calc.advance_factor, rate_per_day: q.calc.rate_per_day,
      cap_calculated: q.cap, cap_used_before: q.used,
      face_verified: !!face_verified,
      device: (navigator.userAgent || '').slice(0, 200),
      status: 'submitted',
      deduct_month: q.month,                             // หักคืนในรอบเงินเดือน "ปัจจุบัน" ทันที (ไม่เว้นเดือน กันเบิกเกินค่าแรง)
      window_id: isEmg ? q.emergency_window.id : null,
      emergency_opened_by: isEmg ? q.emergency_window.opened_by : null,
      emergency_opened_at: isEmg ? q.emergency_window.opened_at : null,
    };
    const { data: ins, error } = await sb.from('advance_requests').insert(row).select('id,req_no').single();
    if (error) throw error;

    if (isEmg) {
      await sb.from('advance_windows').update({ status: 'used', used_request_id: ins.id }).eq('id', q.emergency_window.id);
    }
    await sb.from('advance_events').insert({
      request_id: ins.id, emp_id: q.emp.emp_id, event: 'submit', actor: q.emp.nickname || q.emp.name, role: 'emp',
      note: (isEmg ? '[ฉุกเฉิน] ' : '') + rs.slice(0, 200), amount_after: amt,
    });
    // แจ้งเตือน HR ทันที (push) ว่ามีคำขอเบิกเงินใหม่รออนุมัติ — กัน HR หลุดการอนุมัติเพราะไม่ได้เปิดหน้าเบิกทุกวัน
    try { const base = String((window.SUPABASE_CONFIG || {}).url || '').replace(/\/$/, ''); if (base) fetch(base + '/functions/v1/hr-notify', { method: 'POST', headers: { 'Content-Type': 'application/json' } }); } catch (_e) {}
    return { ok: true, id: ins.id, req_no: ins.req_no, amount: amt };
  }
  function _nextMonth(m) {
    const [y, mo] = String(m).split('-').map(Number);
    const d = new Date(y, mo, 1);                        // mo (1-based) → เดือนถัดไป
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
  }

  // คำขอของฉัน
  async function myAdvances(empId) {
    if (!empId) return [];
    const { data } = await sb.from('advance_requests').select('*')
      .eq('emp_id', String(empId)).order('keyed_at', { ascending: false }).limit(24);
    return data || [];
  }

  // ★ พนักงานยกเลิกคำขอเอง (ได้เฉพาะก่อน HR อนุมัติ)
  async function cancelAdvance(id, empId) {
    const cfg = await _advCfg();
    if (!cfg.allow_cancel) throw new Error('ระบบไม่อนุญาตให้ยกเลิกคำขอเอง');
    const { data: r } = await sb.from('advance_requests').select('*').eq('id', id).maybeSingle();
    if (!r) throw new Error('ไม่พบคำขอนี้');
    if (String(r.emp_id) !== String(empId)) throw new Error('คำขอนี้ไม่ใช่ของคุณ');
    if (r.status !== 'submitted') throw new Error('ยกเลิกได้เฉพาะคำขอที่ยังไม่ถูกพิจารณา');
    const { error } = await sb.from('advance_requests').update({ status: 'cancelled' }).eq('id', id);
    if (error) throw error;
    // ถ้าเป็นเคสฉุกเฉิน คืนสิทธิ์ให้ (ยังไม่หมดอายุ)
    if (r.window_id) {
      try { await sb.from('advance_windows').update({ status: 'open', used_request_id: null }).eq('id', r.window_id).gt('expires_at', new Date().toISOString()); } catch (_e) { }
    }
    await sb.from('advance_events').insert({ request_id: id, emp_id: r.emp_id, event: 'cancel', actor: r.nickname || r.emp_name, role: 'emp', note: 'พนักงานยกเลิกคำขอเอง', amount_before: r.amount });
    return { ok: true };
  }

  // ---------- รับสมัครงาน (สาธารณะ) ----------
  async function getPositions() {
    const { data } = await sb.from('positions').select('name').eq('active', true).order('sort');
    return (data || []).map(p => p.name);
  }
  async function getBranchesPublic() {
    const { data } = await sb.from('branches').select('branch_id,name').order('branch_id');
    return data || [];
  }
  async function submitApplication(p) {
    p = p || {};
    if (!p.full_name || !String(p.full_name).trim()) throw new Error('กรอกชื่อ-นามสกุล');
    if (!p.phone || !String(p.phone).trim()) throw new Error('กรอกเบอร์โทร');
    if (!p.branch_id) throw new Error('เลือกสาขาที่สมัคร');
    if (!p.position) throw new Error('เลือกตำแหน่งที่สมัคร');
    if (p.id_card && !/^\d{13}$/.test(String(p.id_card).trim())) throw new Error('เลขบัตรประชาชนต้องเป็นตัวเลข 13 หลัก');
    const base = 'applicants/' + (String(p.id_card || 'x').trim() || 'x') + '_' + Date.now();
    const up = async (val, name) => val ? await uploadPhoto('employee-docs', base + '_' + name + '.jpg', val) : null;
    const row = {
      full_name: String(p.full_name).trim(),
      nickname: (p.nickname || '').trim() || null,
      phone: String(p.phone).trim(),
      line_id: (p.line_id || '').trim() || null,
      email: (p.email || '').trim() || null,
      birth_date: p.birth_date || null,
      address: (p.address || '').trim() || null,
      id_card: (p.id_card || '').trim() || null,
      emergency_name: (p.emergency_name || '').trim() || null,
      emergency_relation: (p.emergency_relation || '').trim() || null,
      emergency_phone: (p.emergency_phone || '').trim() || null,
      branch_id: p.branch_id || null,
      position: p.position || null,
      expected_salary: (p.expected_salary === '' || p.expected_salary == null) ? null : Number(p.expected_salary),
      start_available: p.start_available || null,
      experience: (p.experience || '').trim() || null,
      photo_url: await up(p.photo, 'photo'),
      idcard_url: await up(p.idcard, 'idcard'),
      house_url: await up(p.house, 'house'),
      edu_url: await up(p.edu, 'edu'),
      other_url: await up(p.other, 'other'),
      status: 'new',
    };
    const { error } = await sb.from('applicants').insert(row);
    if (error) throw error;
    return { ok: true };
  }

  // ---------- รับทราบ/ยอมรับระเบียบการทำงาน ----------
  async function acceptRules(empId, version) {
    const emp = await lookupEmployee(empId);
    if (!emp) throw new Error('ไม่พบรหัสพนักงานนี้ (ติดต่อ HR)');
    if (emp.active === false) throw new Error('รหัสพนักงานนี้ถูกปิดใช้งาน');
    const { error } = await sb.from('rule_acks').insert({ emp_id: empId, version });
    if (error) throw error;
    return { ok: true, name: emp.name };
  }
  async function getRuleAck(empId, version) {
    const { data } = await sb.from('rule_acks').select('accepted_at')
      .eq('emp_id', empId).eq('version', version).order('accepted_at', { ascending: false }).limit(1).maybeSingle();
    return data || null;
  }

  // ---------- ส่ง/รับผลัด (Shift Handover) ----------
  async function submitHandover(p) {
    const emp = await lookupEmployee(p.empId);
    if (!emp) throw new Error('ไม่พบรหัสพนักงานนี้');
    if (emp.active === false) throw new Error('รหัสพนักงานนี้ถูกปิดใช้งาน');
    // ★ แก้ 15 ก.ย. 69 — เดิมใช้สาขาประจำ + default_shift ทำให้คนไปช่วยสาขาอื่น
    //   ส่งผลัดจากสาขา B แต่แถวไปโผล่ที่สาขา A (และ default_shift มักว่าง → shift_id เป็น null)
    const _hc = await _shiftCtx(emp);
    let photo_url = null;
    if (p.photo) photo_url = await uploadPhoto('employee-docs', 'handover/' + (_hc.branch || 'x') + '_' + Date.now() + '.jpg', p.photo);
    const row = {
      branch_id: _hc.branch || emp.branch_id || null, shift_id: _hc.group || emp.default_shift || null, work_date: _hc.workDate,
      from_emp_id: emp.emp_id, from_name: emp.nickname || emp.name,
      status: 'sent', checklist: p.checklist || {},
      done_count: p.done_count || 0, total_count: p.total_count || 0,
      pending_work: p.pending_work || null, issues: p.issues || null, photo_url,
    };
    const { error } = await sb.from('handovers').insert(row);
    if (error) throw error;
    return { ok: true, branch_id: row.branch_id };
  }
  // ผลัดที่รอรับของสาขานี้วันนี้ (ล่าสุดที่ยังไม่ถูกรับ)
  async function getPendingHandover(branchId) {
    if (!branchId) return null;
    const { data } = await sb.from('handovers').select('*')
      .eq('branch_id', branchId).eq('work_date', bangkokDate()).eq('status', 'sent')
      .order('created_at', { ascending: false }).limit(1).maybeSingle();
    return data || null;
  }
  // คนกะถัดไปกดยืนยันรับผลัด (หรือแจ้งไม่เรียบร้อย)
  async function receiveHandover({ id, empId, status, note }) {
    const emp = await lookupEmployee(empId);
    if (!emp) throw new Error('ไม่พบรหัสพนักงานนี้');
    const upd = {
      to_emp_id: emp.emp_id, to_name: emp.nickname || emp.name,
      status: status === 'rejected' ? 'rejected' : 'received',
      receiver_note: note || null, received_at: new Date().toISOString(),
    };
    const { error } = await sb.from('handovers').update(upd).eq('id', id);
    if (error) throw error;
    return { ok: true };
  }
  // คนกะถัดไปแจ้งว่า "ไม่มีการส่งผลัด" → HR ได้รับแจ้งเตือน
  async function reportNoHandover({ empId, note }) {
    const emp = await lookupEmployee(empId);
    if (!emp) throw new Error('ไม่พบรหัสพนักงานนี้');
    const _hc = await _shiftCtx(emp);   // ★ ใช้สาขา/กะที่ทำงานจริง ไม่ใช่สาขาประจำ
    const row = {
      branch_id: _hc.branch || emp.branch_id || null, shift_id: _hc.group || emp.default_shift || null, work_date: _hc.workDate,
      to_emp_id: emp.emp_id, to_name: emp.nickname || emp.name,
      status: 'no_handover', receiver_note: note || null, received_at: new Date().toISOString(),
    };
    const { error } = await sb.from('handovers').insert(row);
    if (error) throw error;
    return { ok: true };
  }

  // ---------- งานในกะ (Shift Tasks) ----------
  // งานของฉันวันนี้
  async function getMyTasks(empId) {
    if (!empId) return [];
    const { data } = await sb.from('task_assignments').select('*')
      .eq('emp_id', empId).eq('work_date', bangkokDate())
      .order('status', { ascending: true }).order('id', { ascending: true });
    return data || [];
  }
  // ส่งงาน (แนบรูปถ้าต้องการ) — ใช้ตอนส่งครั้งแรกหรือแก้หลังถูกตีกลับ
  async function submitTask({ id, empId, photo, note }) {
    const row = (await sb.from('task_assignments').select('require_photo,branch_id,shift_id').eq('id', id).maybeSingle()).data;
    if (!row) throw new Error('ไม่พบงานนี้');
    let photo_url = null;
    if (photo) photo_url = await uploadPhoto('employee-docs', 'task/' + (row.branch_id || 'x') + '_' + id + '_' + Date.now() + '.jpg', photo);
    if (row.require_photo && !photo_url) throw new Error('งานนี้ต้องแนบรูปก่อนส่ง');
    const upd = { status: 'submitted', emp_note: note || null, submitted_at: new Date().toISOString(), reviewer: null, review_note: null, reviewed_at: null };
    if (photo_url) upd.photo_url = photo_url;
    const { error } = await sb.from('task_assignments').update(upd).eq('id', id);
    if (error) throw error;
    _staffDoneCheck(row.branch_id, row.shift_id);   // เช็ก "งานในกะครบทุกงาน" → แจ้งกลุ่มพนักงาน (กันซ้ำในฝั่ง edge)
    return { ok: true };
  }
  // ยิงเช็กงานในกะครบทุกงานของสาขา (fire-and-forget) → edge staff-notify ตัดสินใจส่ง/กันซ้ำเอง
  function _staffDoneCheck(branch, shift_id){
    try{ if(!branch) return; const base=String((window.SUPABASE_CONFIG||{}).url||'').replace(/\/$/,''); if(!base) return;
      const body={ kind:'staff_done_check', branch_id:branch }; if(shift_id) body.shift_id=shift_id;   // ระบุผลัด → แจ้งเสร็จครบ "รายผลัด" (การ์ดจะบอกผลัดด้วย)
      fetch(base+'/functions/v1/staff-notify',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}); }catch(e){}
  }
  // ★ 23 ก.ย. 2569 — ดึงงานที่ส่งไปแล้วกลับมาแก้เอง (เคสส่งผิดหัวข้อ/ส่งผิดรูป)
  //   เงื่อนไข: งานของตัวเอง · ยังไม่มีใครตรวจ (ผลัดถัดไป/ผจก.) · ผลัดยังไม่กดส่งผลัด
  //   รูปและหมายเหตุเดิมยังอยู่ ให้แก้แล้วส่งใหม่ได้ · นับจำนวนครั้งไว้ให้ HR/ผจก. เห็น
  async function unsubmitTask({ id, empId }){
    if (!empId) throw new Error('ต้องระบุรหัสพนักงาน');
    const emp = await lookupEmployee(empId); if (!emp) throw new Error('ไม่พบรหัสพนักงานนี้');
    const row = (await sb.from('task_assignments').select('*').eq('id', id).maybeSingle()).data;
    if (!row) throw new Error('ไม่พบงานนี้');
    if (String(row.emp_id) !== String(emp.emp_id)) throw new Error('ดึงกลับได้เฉพาะงานของตัวเอง');
    // งานที่ตั้งค่า "ไม่ต้องตรวจ" จะขึ้นสถานะ approved ทันทีที่ส่ง ทั้งที่ยังไม่มีใครตรวจ → ต้องดึงกลับได้เหมือนกัน
    const autoOk = row.status === 'approved' && /ไม่ต้องตรวจ/.test(String(row.reviewer || ''));
    if (row.status !== 'submitted' && !autoOk) throw new Error(row.status === 'approved'
      ? 'งานนี้ถูกตรวจผ่านไปแล้ว — ให้หัวหน้าผลัดหรือ ผจก. ตีกลับให้'
      : 'งานนี้ยังไม่ได้ส่ง หรือดึงกลับไม่ได้แล้ว');
    if (row.checked_at || row.mgr_checked_at || (!autoOk && (row.reviewed_at || row.reviewer)))
      throw new Error('งานนี้มีผู้ตรวจแล้ว ดึงกลับไม่ได้ — ให้ผู้ตรวจตีกลับแทน');
    const sub = (await sb.from('shift_submits').select('id')
      .eq('work_date', row.work_date).eq('branch_id', row.branch_id || '').eq('shift_id', row.shift_id || '').maybeSingle()).data;
    if (sub) throw new Error('ผลัดนี้กดส่งผลัดไปแล้ว — ให้หัวหน้าผลัดหรือ ผจก. ตีกลับแทน');
    const upd = { status: 'todo', submitted_at: null, reviewer: null, review_note: null, reviewed_at: null };
    const n = (Number(row.pull_count) || 0) + 1;
    const extra = { pull_count: n, pulled_at: new Date().toISOString(), pulled_by: emp.nickname || emp.name || emp.emp_id };
    let { error } = await sb.from('task_assignments').update({ ...upd, ...extra }).eq('id', id).eq('status', row.status);
    if (error && /pull_count|pulled_at|pulled_by|column/i.test(String(error.message || ''))) {   // ยังไม่ได้รัน SQL เพิ่มคอลัมน์ → ดึงกลับได้ แต่ไม่นับครั้ง
      const r2 = await sb.from('task_assignments').update(upd).eq('id', id).eq('status', row.status);
      error = r2.error;
    }
    if (error) throw error;
    try{ await sb.from('activity_log').insert({ action: 'ดึงงานกลับมาแก้', emp_id: emp.emp_id,
      actor: emp.nickname || emp.name || '',
      detail: (row.title || 'งาน') + ' · สาขา ' + (row.branch_id || '-') + ' · กะ ' + (row.shift_id || '-') + ' · ครั้งที่ ' + n }); }catch(e){}
    return { ok: true, pull_count: n };
  }

  // (ผู้ตรวจหน้างาน) งานที่ส่งแล้วของสาขานี้วันนี้ — ไว้ตรวจ/ตีกลับ
  async function getBranchTasks(branchId) {
    if (!branchId) return [];
    const { data } = await sb.from('task_assignments').select('*')
      .eq('branch_id', branchId).eq('work_date', bangkokDate()).eq('status', 'submitted')
      .order('submitted_at', { ascending: true });
    return data || [];
  }
  // ตรวจงาน: ผ่าน (approved) หรือ ตีกลับ (sent_back) — โดยพนักงาน(หัวหน้า)หรือคนรับผลัด
  // ★ แก้ 15 ก.ย. 69 — เดิมไม่ตรวจสิทธิ์อะไรเลย เปิด console ก็อนุมัติงานตัวเองได้
  async function reviewTask({ id, reviewerId, status, note }) {
    if (!reviewerId) throw new Error('ต้องระบุรหัสผู้ตรวจ');
    {
      const _e = await lookupEmployee(reviewerId); if (!_e) throw new Error('ไม่พบรหัสผู้ตรวจ');
      const _row = (await sb.from('task_assignments').select('branch_id,work_date,shift_id,emp_id').eq('id', id).maybeSingle()).data;
      if (!_row) throw new Error('ไม่พบงานนี้');
      const _lead = (await sb.from('shift_leads').select('emp_id')
        .eq('work_date', _row.work_date).eq('branch_id', _row.branch_id || '').eq('shift_id', _row.shift_id).maybeSingle()).data;
      if (!_lead || _lead.emp_id !== _e.emp_id) throw new Error('เฉพาะหัวหน้าผลัดของกะนี้เท่านั้นที่ตรวจได้');
      if (_row.emp_id === _e.emp_id) throw new Error('ตรวจงานของตัวเองไม่ได้');
    }
    let reviewer = 'หัวหน้า';
    if (reviewerId) { const e = await lookupEmployee(reviewerId); if (e) reviewer = e.nickname || e.name; }
    const upd = {
      status: status === 'approved' ? 'approved' : 'sent_back',
      reviewer, review_note: note || null, reviewed_at: new Date().toISOString(),
    };
    const { error } = await sb.from('task_assignments').update(upd).eq('id', id);
    if (error) throw error;
    return { ok: true };
  }


  // ---------- แคตตาล็อกงาน v2: เลือกงานตามสาขา + วันที่ + ผลัด ----------
  //   สาขาที่ยังไม่เปิด task_v2 → ใช้กติกาเดิมทุกอย่าง (active + shift_id)
  async function _taskDefsFor(branch, workDate, group) {
    const defsR = await sb.from('task_defs').select('*').order('sort');
    const defs = defsR.data || [];
    let v2 = false, ovs = [], dts = [];
    try {
      const [brR, ovR, dtR] = await Promise.all([
        sb.from('branches').select('task_v2').eq('branch_id', branch || '').maybeSingle(),
        sb.from('task_def_branches').select('*').eq('branch_id', branch || ''),
        sb.from('task_def_dates').select('*').eq('branch_id', branch || '').eq('work_date', workDate),
      ]);
      v2 = !!(brR.data && brR.data.task_v2); ovs = ovR.data || []; dts = dtR.data || [];
    } catch (e) { v2 = false; }
    if (!v2) return defs.filter(d => d.active !== false && (!d.shift_id || d.shift_id === group));
    const ov = {}; ovs.forEach(o => { ov[o.task_def_id] = o; });
    const dt = {}; dts.forEach(x => { dt[x.task_def_id] = x; });
    const dd = new Date(workDate + 'T00:00:00');
    const dayNum = dd.getDate(), dow = dd.getDay();
    const lastDay = new Date(dd.getFullYear(), dd.getMonth() + 1, 0).getDate();
    const pick = (o, d, k) => (o && o[k] != null) ? o[k] : d[k];
    return defs.filter(d => {
      const o = ov[d.id] || null;
      const act = (o && o.active != null) ? !!o.active : (d.active !== false);
      if (!act) return false;
      const shifts = pick(o, d, 'shift_ids');
      if (Array.isArray(shifts) && shifts.length) { if (shifts.indexOf(group) < 0) return false; }
      else if (d.shift_id && d.shift_id !== group) return false;
      const ex = dt[d.id];
      if (ex) return ex.mode !== 'skip';
      const f = String(d.freq || 'daily');
      if (f === 'weekly') { const w = pick(o, d, 'days_of_week') || []; return w.length ? w.indexOf(dow) >= 0 : false; }
      if (f === 'monthly') { const m = pick(o, d, 'day_of_month') || []; return m.length ? (m.indexOf(dayNum) >= 0 || (m.indexOf(0) >= 0 && dayNum === lastDay)) : false; }
      return true;
    });
  }

  // ---------- งานที่ผูกกับตัวพนักงาน: สุ่มวันจากตารางเวรของคนนั้น ----------
  //   weekly  → สุ่ม 1 วันจากวันที่มีเวรในสัปดาห์นั้น (จ.–อา.)
  //   monthly → สุ่ม 1 วันจากวันที่มีเวรในเดือนนั้น
  //   ล็อกผลไว้ในตาราง task_week_picks (1 ครั้งต่อคน/งาน/รอบ) — สุ่มครั้งเดียวแล้วไม่เปลี่ยน
  function _dstr(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
  function _periodOf(freq, dateStr) {
    const d = new Date(dateStr + 'T00:00:00');
    if (String(freq) === 'monthly') {
      const s = new Date(d.getFullYear(), d.getMonth(), 1);
      const e = new Date(d.getFullYear(), d.getMonth() + 1, 0);
      return { start: _dstr(s), end: _dstr(e) };
    }
    const dow = (d.getDay() + 6) % 7;                 // จันทร์ = 0
    const s = new Date(d.getFullYear(), d.getMonth(), d.getDate() - dow);
    const e = new Date(d.getFullYear(), d.getMonth(), d.getDate() - dow + 6);
    return { start: _dstr(s), end: _dstr(e) };
  }
  function _hash32(str) { let h = 2166136261; for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0); }
  async function _autoDayFilter(defs, emp, branch, workDate) {
    const auto = (defs || []).filter(d => d && d.auto_day === 'random_scheduled');
    if (!auto.length) return { defs: defs || [], picks: {} };
    const picks = {};
    // ดึงผลสุ่มที่ล็อกไว้แล้วของทุกงาน (คนละรอบกันได้ เพราะ weekly/monthly ไม่เท่ากัน)
    const byStart = {};
    auto.forEach(d => { const p = _periodOf(d.freq, workDate); (byStart[p.start] = byStart[p.start] || []).push(d); });
    for (const start of Object.keys(byStart)) {
      const group = byStart[start];
      const ids = group.map(d => d.id);
      let have = {};
      try {
        const { data } = await sb.from('task_week_picks').select('*').in('task_def_id', ids).eq('emp_id', emp.emp_id).eq('week_start', start);
        (data || []).forEach(p => { have[p.task_def_id] = p; });
      } catch (e) { /* ตารางยังไม่ถูกสร้าง */ }
      const need = group.filter(d => !have[d.id]);
      if (need.length) {
        const end = _periodOf(need[0].freq, workDate).end;
        let sc = [];
        try {
          const r = await sb.from('schedules').select('work_date,shift_id,branch_id').eq('emp_id', emp.emp_id)
            .gte('work_date', start).lte('work_date', end).order('work_date');
          sc = (r.data || []).filter(x => x.shift_id);
        } catch (e) { /* */ }
        for (const d of need) {
          if (!sc.length) continue;                     // ไม่มีเวรในรอบนี้ → ไม่ต้องทำ
          const s = sc[_hash32(d.id + '|' + emp.emp_id + '|' + start) % sc.length];
          const row = { task_def_id: d.id, emp_id: emp.emp_id, week_start: start, branch_id: s.branch_id || branch || null, work_date: s.work_date, shift_id: s.shift_id || null };
          try { await sb.from('task_week_picks').upsert(row, { onConflict: 'task_def_id,emp_id,week_start' }); } catch (e) { /* */ }
          have[d.id] = row;
        }
      }
      Object.keys(have).forEach(k => { picks[k] = have[k]; });
    }
    // ขึ้นให้เห็นตั้งแต่วันที่สุ่มได้ ไปจนจบรอบ (ทำไม่ทันวันนั้นก็ยังเห็น ไม่หายเงียบ)
    const out = (defs || []).filter(d => {
      if (!d || d.auto_day !== 'random_scheduled') return true;
      const p = picks[d.id]; if (!p) return false;
      return String(workDate) >= String(p.work_date);
    });
    return { defs: out, picks };
  }
  function _defBrief(d) {
    return { id: d.id, title: d.title, min_photos: d.min_photos || 0, require_photo: !!d.require_photo,
      how_to: d.how_to || '', criteria: d.criteria || '', photo_hint: d.photo_hint || '',
      who_label: d.who_label || '', qssi_cat: d.qssi_cat || '', step: (d.step == null ? null : d.step), freq: d.freq || 'daily',
      need_review: d.need_review !== false, flex_report: !!d.flex_report,
      link_kind: d.link_kind || '', per_employee: !!d.per_employee, auto_day: d.auto_day || '',
      mgr_owner: !!d.mgr_owner,
      qss_table: (d.qss_table == null ? null : Number(d.qss_table)),
      sample_photos: Array.isArray(d.sample_photos) ? d.sample_photos : [] };
  }

  // ============================================================
  // ★ ผจก. ในโฟลว์งานในกะ (14 ก.ย. 69)
  //   ผจก. มีกะของตัวเอง (MNG 08:00-20:00) ไม่ได้สังกัดผลัดเช้า/บ่าย/ดึก
  //   จึงไม่เคยโผล่ในรายชื่อ "คนในกะ" ทำให้หัวหน้าผลัดมอบงานให้ไม่ได้
  //   กติกาใหม่: ผจก. โผล่ในผลัดที่ "ช่วงเวลาทับกัน" กับกะของเขา
  //   เช่น MNG 08:00-20:00 → โผล่ในเช้า(06:30-16:30) และบ่าย(12:30-22:30) แต่ไม่โผล่ในดึก
  // ============================================================
  function _hm(t){ const m=String(t||'').match(/(\d{1,2}):(\d{2})/); return m?(+m[1]*60 + +m[2]):null; }
  function _span(sh){
    const a=_hm(sh&&sh.start_time), b=_hm(sh&&sh.end_time);
    if(a==null||b==null) return null;
    return { a, b: (b<=a ? b+1440 : b) };            // กะข้ามคืน → บวก 24 ชม.
  }
  // ทับกันจริงต้องอย่างน้อย 60 นาที — กันเคสคาบเกี่ยวหัว-ท้ายกะแค่ครึ่งชั่วโมง
  // (เช่น ผจก. เริ่ม 08:00 ส่วนกะดึกเลิก 08:30 = ทับ 30 นาที ไม่ถือว่าอยู่ผลัดดึก)
  const _MIN_OVERLAP = 60;
  function _overlap(x, y){
    if(!x||!y) return false;
    for(const sft of [0, 1440, -1440]){
      const lo=Math.max(x.a, y.a+sft), hi=Math.min(x.b, y.b+sft);
      if(hi-lo >= _MIN_OVERLAP) return true;
    }
    return false;
  }
  // คืนรายชื่อ ผจก. ที่เข้าเวรวันนั้นที่สาขานั้น และกะทับกับผลัด group
  // ตำแหน่งที่ "รักษาการแทน" ได้เมื่อวันนั้นไม่มี ผจก. ตัวจริงเข้าเวร   ★ 4 ธ.ค. 69
  // ★ 5 ธ.ค. 69 — สิทธิ์รายตำแหน่ง (ตาราง emp_positions)
  //   ตั้งค่าได้จากหน้า HR → ตำแหน่งพนักงาน · ยังไม่รัน emp_positions.sql = ถอยไปจับคำแบบเดิมอัตโนมัติ
  //   caps: mgr_task (รับงาน ผจก. แทน) · review_task (ตรวจงานผลัดก่อน) · teach_ojt · confirm_ojt
  let _POSCAPS=null, _POSCAPS_AT=0;
  async function _posCaps(){
    const now=Date.now();
    if(_POSCAPS && (now-_POSCAPS_AT)<300000) return _POSCAPS;   // null ไม่ถูกแคช — ตั้งค่าเสร็จแล้วเห็นผลทันที
    try{
      const { data, error } = await sb.from('emp_positions')
        .select('name,active,mgr_task,review_task,teach_ojt,confirm_ojt');
      // ตารางไม่มี หรือมีแต่ยังไม่มีแถวเลย → ถือว่า "ยังไม่ตั้งค่า" ถอยไปใช้วิธีเดิม
      //   กันกรณีสร้างตารางเปล่าไว้แล้วสิทธิ์ทุกตำแหน่งหายหมดทั้งระบบ
      if(error || !data || !data.length) return null;
      const m={};
      data.forEach(r=>{ if(r && r.name && r.active!==false) m[String(r.name).trim()]={
        mgr_task:r.mgr_task===true, review_task:r.review_task===true,
        teach_ojt:r.teach_ojt===true, confirm_ojt:r.confirm_ojt===true }; });
      _POSCAPS=m; _POSCAPS_AT=now; return m;
    }catch(e){ return null; }
  }
  // null = ยังไม่มีตาราง (ให้ผู้เรียกถอยไปใช้วิธีเดิม) · true/false = คำตอบจากตาราง
  async function _posCan(position, cap){
    const m=await _posCaps(); if(!m) return null;
    const p=m[String(position||'').trim()];
    return p ? !!p[cap] : false;
  }
  // ★ 5 ธ.ค. 69 — ตำแหน่งที่ไม่อยู่ในตารางเวร (เจ้าของร้าน/สำนักงาน)
  //   ยังล็อกอินและทำงานได้ปกติ แค่ไม่ต้องโผล่ในดรอปดาวน์ "เพิ่มคนเข้ากะ"/"มอบงาน" และรายชื่อรอบประเมิน
  const _OFFR_FALLBACK = ['เจ้าของร้าน'];
  let _OFFR=null, _OFFR_AT=0;
  async function _offRosterIds(){
    const now=Date.now();
    if(_OFFR && (now-_OFFR_AT)<300000) return _OFFR;
    let names=null, okTable=false;
    try{
      const r=await sb.from('emp_positions').select('name,off_roster').eq('off_roster', true);
      if(!r.error){ okTable=true; names=(r.data||[]).map(x=>String(x.name||'').trim()).filter(Boolean); }
    }catch(e){}
    if(!okTable) names=_OFFR_FALLBACK;
    const out=new Set();
    if(names.length){
      try{
        const { data } = await sb.from(await _EMPT()).select('emp_id,position').in('position', names);
        (data||[]).forEach(e=>out.add(String(e.emp_id)));
      }catch(e){}
    }
    _OFFR=out; _OFFR_AT=now; return out;
  }
  const _cutOffR=(arr,off)=>(arr||[]).filter(e=>e && !off.has(String(e.emp_id)));
  const _ACTING_MGR_POS = /ผู้ช่วยผู้จัดการ/;
  async function _mgrOnDuty(branch, workDate, group){
    if(!branch || !group) return [];
    try{
      const [{data:shs},{data:scs}] = await Promise.all([
        sb.from('shifts').select('shift_id,start_time,end_time'),
        sb.from('schedules').select('emp_id,shift_id').eq('branch_id',branch).eq('work_date',workDate),
      ]);
      const shById={}; (shs||[]).forEach(x=>{ shById[x.shift_id]=x; });
      const gSpan=_span(shById[group]); if(!gSpan) return [];
      const ids=[...new Set((scs||[]).map(r=>r.emp_id))];
      if(!ids.length) return [];
      // ★ 4 ธ.ค. 69 — ดึง ผู้ช่วยผจก. มาด้วย (position) ไว้เป็นตัวสำรอง — is_manager ของเขายังเป็น false เหมือนเดิม
      //   จึงไม่กระทบการนับวันทำงาน เงินเดือน คะแนนวินัย หรือด่านสแกนออกงาน
      let emps=null;
      try{
        const r=await sb.from(await _EMPT()).select('emp_id,name,nickname,is_manager,position,start_date,end_date')
          .in('emp_id', ids).eq('active',true);
        if(!r.error) emps=r.data;
      }catch(e){}
      if(!emps){   // ฐานข้อมูลเก่าที่ยังไม่มีคอลัมน์ position → ถอยไปใช้แบบเดิม
        const r2=await sb.from(await _EMPT()).select('emp_id,name,nickname,is_manager,start_date,end_date')
          .in('emp_id', ids).eq('active',true).eq('is_manager',true);
        emps=r2.data||[];
      }
      // ★ 20 ก.ย. 69 — ตัด ผจก. ที่พ้นสภาพแล้วออกด้วย (active อย่างเดียวไม่พอ — หลายคนลาออกแล้วแต่ active ยัง true)
      const onJob = (emps||[]).filter(e => (!e.start_date || String(e.start_date) <= workDate)
                                        && (!e.end_date   || String(e.end_date)   >= workDate));
      // ★ 5 ธ.ค. 69 — ชั้นสำรองที่ 3: หัวหน้าผลัด / ผู้คุมผลัดของวันนั้น
      //   สาขาที่ไม่มีใครเป็น "ผู้ช่วยผู้จัดการร้าน" (เช่น 10775 ตั้งเป็นผู้ช่วยฝึกหัด)
      //   งาน ผจก. จะค้างทุกวันที่ ผจก. หยุด — คนที่คุมหน้าร้านอยู่จริงคือหัวหน้าผลัด จึงให้รับไปก่อน
      //   is_manager ของเขายังเป็น false เหมือนเดิม — ไม่กระทบการนับวันทำงาน เงินเดือน คะแนนวินัย หรือด่านสแกนออกงาน
      const leadAs={};
      try{
        const [ldR, ctlR] = await Promise.all([
          sb.from('shift_leads').select('emp_id,shift_id').eq('branch_id',branch).eq('work_date',workDate),
          sb.from('shift_controllers').select('emp_id').eq('branch_id',branch).eq('work_date',workDate),
        ]);
        (((ctlR&&ctlR.data)||[])).forEach(r=>{ if(r && r.emp_id) leadAs[r.emp_id]='ผู้คุมผลัดวันนี้'; });
        (((ldR&&ldR.data)||[])).forEach(r=>{ if(r && r.emp_id) leadAs[r.emp_id]='หัวหน้าผลัดวันนี้'; });
      }catch(e){}
      // ★ 5 ธ.ค. 69 — ใครรับงาน ผจก. แทนได้ ดูจากสิทธิ์ของตำแหน่ง (ไม่มีตาราง = จับคำแบบเดิม)
      const _caps=await _posCaps();
      const _canMgrTask=(pos)=>{ const p=String(pos||'').trim();
        if(_caps){ const c=_caps[p]; return !!(c && c.mgr_task); }
        return _ACTING_MGR_POS.test(p); };
      const real={}, acting={}, lead={};
      onJob.forEach(e=>{
        if(e.is_manager===true) real[e.emp_id]=e;
        else if(_canMgrTask(e.position)) acting[e.emp_id]=e;
        else if(leadAs[e.emp_id]) lead[e.emp_id]=e;
      });
      const pickFrom=(pool,isReal)=>{
        const out=[], seen={};
        (scs||[]).forEach(r=>{
          const e=pool[r.emp_id]; if(!e || seen[r.emp_id]) return;
          if(!_overlap(gSpan, _span(shById[r.shift_id]))) return;
          seen[r.emp_id]=1;
          const _asst=_canMgrTask(e.position);
          out.push({ emp_id:e.emp_id, name:(e.nickname||e.name), is_mgr:isReal, shift_id:r.shift_id,
                     acting:!isReal, position:e.position||'',
                     role_as: isReal ? '' : (_asst ? (e.position||'ผู้ช่วยผู้จัดการร้าน')
                                                    : (leadAs[e.emp_id] || e.position || '')) });
        });
        return out;
      };
      const mgrs=pickFrom(real,true);
      if(mgrs.length) return mgrs;
      // วันนี้ไม่มี ผจก. ตัวจริงเข้าเวร → ให้ผู้ช่วยผู้จัดการรับไปก่อน งานจะได้ไม่ค้างจนกันส่งผลัด
      const asst=pickFrom(acting,false);
      if(asst.length) return asst;
      // ไม่มีผู้ช่วยผู้จัดการด้วย → หัวหน้าผลัด/ผู้คุมผลัดของวันนั้นรับไป
      return pickFrom(lead,false);
    }catch(e){ return []; }
  }
  // ★ ผลัดหลัก (เช้า/บ่าย/ดึก) ที่ช่วงเวลาทับกับกะของพนักงานคนนี้
  //   ใช้ให้ ผจก. เห็นงานของตัวเองที่ถูกเก็บไว้ใต้ผลัดเช้า/บ่าย ไม่ใช่กะ MNG
  async function _mainGroupsOverlapping(empShiftId){
    try{
      const { data: shs } = await sb.from('shifts').select('shift_id,start_time,end_time,main_shift,report_shift');
      if(!shs || !shs.length) return [];
      const by={}; shs.forEach(x=>{ by[x.shift_id]=x; });
      const mine=_span(by[empShiftId]); if(!mine) return [];
      const hasRS = shs.some(x=>x.report_shift===true);
      const mains = shs.filter(x=> hasRS ? (x.report_shift===true) : (x.main_shift && x.main_shift===x.shift_id));
      return mains.filter(m=> m.shift_id!==empShiftId && _overlap(mine, _span(m))).map(m=>m.shift_id);
    }catch(e){ return []; }
  }
  const _LAST_MGR_PICK={};   // คนที่ระบบเลือกให้รับงาน ผจก. ของแต่ละ สาขา|วัน|กะ
  // งานที่ติ๊ก "ผจก. รับผิดชอบ" → มอบให้ ผจก. ของสาขานั้นอัตโนมัติ (ถ้ายังไม่มีคนถือ)
  //   ★ 4 ธ.ค. 69 — วันที่ ผจก. ไม่เข้าเวร ผู้ช่วยผู้จัดการรับไปแทน (ดู _mgrOnDuty)
  //   ★ 5 ธ.ค. 69 — ไม่มีผู้ช่วยผู้จัดการ → หัวหน้าผลัด/ผู้คุมผลัดของวันนั้นรับไป
  async function _autoAssignMgr(defs, branch, workDate, group){
    try{
      const owned=(defs||[]).filter(d=>d && d.mgr_owner);
      if(!owned.length) return 0;
      const mgrs=await _mgrOnDuty(branch, workDate, group);
      if(!mgrs.length) return 0;
      const m=mgrs[0];
      _LAST_MGR_PICK[branch+'|'+workDate+'|'+group]=m;   // ★ จำไว้ว่ารอบนี้ใครรับงาน ผจก. ไป และรับในฐานะตัวจริงหรือตัวสำรอง
      const ids=owned.map(d=>d.id);
      const {data:have}=await sb.from('task_assignments').select('task_def_id')
        .eq('branch_id',branch).eq('work_date',workDate).eq('shift_id',group).in('task_def_id',ids);
      const has={}; (have||[]).forEach(a=>{ has[a.task_def_id]=1; });
      const rows=owned.filter(d=>!has[d.id]).map(d=>({
        work_date:workDate, branch_id:branch, shift_id:group, task_def_id:d.id,
        title:d.title, require_photo:(d.min_photos||0)>0,
        emp_id:m.emp_id, emp_name:m.name, status:'todo',
      }));
      if(!rows.length) return 0;
      await sb.from('task_assignments').insert(rows);
      return rows.length;
    }catch(e){ return 0; }
  }

  // ---------- กระดานงานตามกะ (พนักงานหยิบทำเอง/แบ่งงานกันเอง) ----------
  // เห็นงานของกะ + สถานะใครทำ + เพื่อนร่วมสาขา (ไว้แบ่งงาน) + รายการกะ
  async function getShiftBoard(empId, shiftId) {
    const emp = await lookupEmployee(empId);
    if (!emp) throw new Error('ไม่พบรหัสพนักงานนี้');
    const _ctx = await _shiftCtx(emp);               // รองรับกะข้ามคืน (ดึก) + สาขาที่ไปทำแทน
    const today = _ctx.workDate;
    const branch = _ctx.branch;                       // สาขาที่ทำงานจริงวันนี้ (อาจเป็นสาขาที่ไปแทน)
    const group = shiftId || _ctx.group;             // ★ ผลัดที่เขาคุมจริง (_shiftCtx แก้ให้แล้ว)
    const [defsR, asgR, schR, hlpR, empsR, shR, brR] = await Promise.all([
      _taskDefsFor(branch, today, group),
      sb.from('task_assignments').select('*').eq('branch_id', branch || '').eq('work_date', today).eq('shift_id', group),
      sb.from('schedules').select('emp_id,shift_id').eq('branch_id', branch || '').eq('work_date', today),
      sb.from('shift_helpers').select('emp_id,shift_id').eq('branch_id', branch || '').eq('work_date', today),   // ★ คนมาช่วยงาน (ไม่ใช่เวร)
      // ★ 20 ก.ย. 69 — ดึง start_date/end_date มาด้วย เพื่อคัดคนที่พ้นสภาพแล้วออกจากหน้ามอบงาน
      //   ของเดิมกรองแค่ active = true ซึ่งไม่พอ: พนักงานที่ลาออกไปแล้วหลายคนยังมี active = true อยู่
      //   (HR ใส่ end_date ให้ แต่ไม่ได้ปิดสวิตช์ active) → ชื่อยังโผล่ในดรอปดาวน์ "เพิ่มคนเข้ากะ" + "มอบงาน"
      //   เคสจริง: ฟาง (0657377) ลาออก 06/09 · สาขา 06573 มีแบบนี้ 5 คน (ฟาง ใบปอ บี เฟรช เมย์)
      //   และเป็นคนกลุ่มเดียวกับที่โดนกดเพิ่มเข้ากะ 19/09 แล้วขึ้นขาดงานปลอม
      sb.from(await _EMPT()).select('emp_id,name,nickname,branch_id,start_date,end_date').eq('active', true),   // ทั้งหมด → resolve ชื่อคนทำแทนจากสาขาอื่นได้
      sb.from('shifts').select('shift_id,name,main_shift').order('start_time'),
      sb.from('branches').select('branch_id,name'),
    ]);
    const brName = {}; (brR.data || []).forEach(b => { brName[b.branch_id] = b.name; });
    // ★ "ยังเป็นพนักงานอยู่ ณ วันทำงานของกะนี้" — เทียบกับ work_date ของกะ ไม่ใช่วันนี้
    //   (กะดึกข้ามคืน work_date เป็นเมื่อวาน ถ้าเทียบกับวันนี้คนที่ลาออกพอดีจะหลุดกลางกะ)
    const _inEmploy = e => (!e.start_date || String(e.start_date) <= today)
                        && (!e.end_date   || String(e.end_date)   >= today);
    const empsActive = (empsR.data || []).filter(_inEmploy);
    // nameOf ใช้ได้ 2 ทาง: (1) กรองคนในกะ (2) resolve ชื่อของคนที่เคยถูกมอบงานไว้
    //   → ชื่อต้อง resolve ได้ทุกคนแม้พ้นสภาพแล้ว ไม่งั้นงานเก่าจะขึ้นเป็นรหัสแทนชื่อ
    const nameOf = {}; (empsR.data || []).forEach(e => { nameOf[e.emp_id] = e.nickname || e.name; });
    // ส่วนรายชื่อที่ "เลือกได้" ต้องเหลือเฉพาะคนที่ยังเป็นพนักงาน
    //   ★ 5 ธ.ค. 69 — เจ้าของร้าน/สำนักงาน ไม่ขึ้นในดรอปดาวน์ "เพิ่มคนเข้ากะ"/"มอบงาน"
    //   (ชื่อยัง resolve ได้ทาง nameOf จึงไม่กระทบงานเก่าที่เคยส่งแทนไว้)
    const _offRb = await _offRosterIds();
    const pickable = {}; _cutOffR(empsActive, _offRb).forEach(e => { pickable[e.emp_id] = true; });
    const grpOf = {}; (shR.data || []).forEach(s => { grpOf[s.shift_id] = s.main_shift || s.shift_id; });
    // คนในกะ = จากตารางเวร แต่ตัดคนที่พ้นสภาพแล้วออก (ปิดใช้งาน หรือเลยวันสิ้นสุดการทำงานไปแล้ว)
    // ★ คนในกะ = ตารางเวรจริง + คนที่หัวหน้าผลัดกดเพิ่มเข้ามาช่วย (ช่วยงานได้ แต่ไม่ใช่เวร)
    const _helperIds = new Set(((hlpR && hlpR.data) || [])
      .filter(r => (grpOf[r.shift_id] || r.shift_id) === group && pickable[r.emp_id]).map(r => r.emp_id));
    const _schedIds = (schR.data || []).filter(r => grpOf[r.shift_id] === group && pickable[r.emp_id]).map(r => r.emp_id);
    const memberIds = [...new Set(_schedIds.concat([..._helperIds]))];
    const defs = (defsR || []).filter(d => !d.auto_day);   // งานที่สุ่มวันรายคน = พนักงานดึงเองในเมนูของตัวเอง
    // ★ ผจก. — เข้าร่วมผลัดที่เวลาทับกัน + งานที่ติ๊ก "ผจก.รับผิดชอบ" มอบให้อัตโนมัติ
    const mgrs = await _mgrOnDuty(branch, today, group);
    let asgRows = asgR.data || [];
    if (await _autoAssignMgr(defs, branch, today, group)) {
      const re = await sb.from('task_assignments').select('*').eq('branch_id', branch || '').eq('work_date', today).eq('shift_id', group);
      asgRows = re.data || asgRows;
    }
    const byDef = {}; asgRows.forEach(a => { byDef[a.task_def_id] = a; });
    return {
      emp, shift: group, work_date: today, branch, shifts: shR.data || [],
      members: memberIds.map(id => ({ emp_id: id, name: nameOf[id] || id, is_helper: _helperIds.has(id) && !_schedIds.includes(id) }))   // คนในกะวันนี้ (เวรจริง + คนมาช่วย)
        .concat(mgrs.filter(m => !memberIds.includes(m.emp_id)).map(m => ({ emp_id: m.emp_id, name: m.name + ' · ผจก.', is_mgr: true }))),
      managers: mgrs,
      // ★ รายชื่อที่เลือกได้ — เฉพาะคนที่ยังเป็นพนักงาน ณ วันทำงานของกะนี้
      colleagues: empsActive.filter(e => (e.branch_id || '') === (branch || '')).map(e => ({ emp_id: e.emp_id, name: e.nickname || e.name })), // ทุกคนในสาขา (ไว้เพิ่มเข้ากะ/มอบงานนอกกะ)
      all_staff: empsActive.map(e => ({ emp_id: e.emp_id, name: e.nickname || e.name, branch_id: e.branch_id || '', branch_name: brName[e.branch_id] || e.branch_id || '', same_branch: (e.branch_id || '') === (branch || '') })), // ทุกคนทุกสาขา (ไว้เพิ่มคนข้ามสาขามาช่วย)
      scheduled: memberIds.includes(emp.emp_id),
      defs: defs.map(d => Object.assign(_defBrief(d), { assignment: byDef[d.id] || null })),
    };
  }
  // หัวหน้าผลัด: กรอกรหัสซ้ำเพื่อรับเป็นคนคุมผลัดวันนี้ (บันทึก Log)
  async function leaderLogin(empId, shiftId) {
    const emp = await lookupEmployee(empId);
    if (!emp) throw new Error('ไม่พบรหัสพนักงานนี้');
    if (emp.active === false) throw new Error('รหัสนี้ถูกปิดใช้งาน');
    const today = bangkokDate();
    let shift = shiftId;
    let _leadBranch = null;
    if (!shift) {
      const sc = await _schedOne(emp.emp_id, today);
      shift = (sc && sc.shift_id) || emp.default_shift || '';
      // ★ ไปช่วยสาขาอื่น: ใช้สาขาจากตารางเวร ไม่ใช่สาขาประจำ (เดิมเขียนแถวหัวหน้าผลัดผิดสาขา)
      if (sc && sc.branch_id) _leadBranch = sc.branch_id;
    }
    const _br = _leadBranch || emp.branch_id || null;
    await sb.from('shift_leads').upsert({ work_date: today, branch_id: _br, shift_id: shift, emp_id: emp.emp_id, emp_name: emp.nickname || emp.name }, { onConflict: 'work_date,branch_id,shift_id' });
    try { await sb.from('activity_log').insert({ action: 'คุมผลัด', emp_id: emp.emp_id, detail: 'รับเป็นหัวหน้าผลัด กะ ' + (shift || '-') + ' สาขา ' + (_br || '-'), actor: emp.nickname || emp.name }); } catch (e) {}
    return { ok: true, emp, shift, branch_id: _br || '' };
  }
  // เพิ่มคนเข้ากะวันนี้เฉพาะกิจ (กรณียังไม่จัดตารางเวร) = สร้างแถวตารางเวรของวันนี้
  // by* = คนที่กดเพิ่ม (หัวหน้าผลัด) เพื่อบันทึกลง log ให้ตามรอยได้ว่ากะนี้ใครเพิ่ม
  async function addShiftMember({ branchId, shiftId, empId, workDate, byEmpId, byName }) {
    const e = await lookupEmployee(empId);
    if (!e) throw new Error('ไม่พบรหัสพนักงานที่จะเพิ่ม');
    const today = workDate || bangkokDate();   // อิงวันทำงานของกะ (รองรับกะข้ามคืน)
    const br = branchId || e.branch_id || null;
    // ★ 20 ก.ย. 69 — แยก 2 เคสที่เดิมปนกันอยู่ในแถวเดียว
    //   1) เพิ่มคนในสาขาเดียวกัน = "เฉพาะกิจ" — อาจแค่ฝากงาน ไม่ได้มาทำงานจริง
    //      → ถ้าไม่มีการลงเวลา ฝั่ง hr-api จะไม่นับเป็นขาดงาน (กันเคส 19/09/69 ที่ขึ้นขาดงานปลอม 7 คน)
    //   2) เพิ่มคนข้ามสาขา = "ไปช่วยสาขาอื่น" — เขามาทำงานจริงเต็มกะ
    //      → ต้องนับเป็นวันทำงานตามปกติ ห้ามไปโดนกฎข้อ 1 ไม่งั้นคนมาช่วยจริงแต่ลืมสแกนจะหายไปจากระบบ
    //      → และต้องตั้ง is_cover = true ให้ตรงกับที่หน้าจัดตาราง HR (hrSchedSave) คำนวณไว้
    //        ไม่งั้น: ตารางไม่ขึ้นสัญลักษณ์ "→สาขา" · ผจก. แก้/ลบแถวข้ามสาขาได้ (ต้องล็อกให้สำนักงาน)
    //        · รายงาน "ไปช่วยสาขาอื่น" (days_cover) นับขาด
    const home = e.branch_id || null;
    const isCover = !!(br && home && br !== home);

    // ★ 20 ก.ย. 69 — ห้ามเขียนทับแถวเวรที่ HR/ผจก. จัดไว้แล้ว
    //   ของเดิมใช้ upsert onConflict (emp_id, work_date, shift_id) เฉย ๆ
    //   ถ้าคนนั้น "ถูกจัดเวรกะนี้วันนี้อยู่แล้ว" มันจะไม่ insert ใหม่ แต่ไป UPDATE ทับแถวเดิม
    //   → note ของ HR ถูกเขียนเป็น 'เพิ่มเข้ากะเฉพาะกิจ' · is_cover ถูกรีเซ็ต
    //   → เวรจริงกลายเป็นเวรเฉพาะกิจ ถ้าวันนั้นเขาไม่มาทำงาน "การขาดงานจริงจะถูกซ่อน"
    //     (กฎไม่นับขาดงาน + SQL เก็บกวาด ต่างก็ดูที่ note ตัวนี้)
    //   พบแถวที่โดนทับไปแล้ว 5 แถว (นุ่มนิ่ม 19/08 · หมู 06/08 · เฟรช 11/07 · เจน, โอ๋เอ๋ 02/07)
    //   — ทั้งหมดมาทำงานจริง ตัวเลขจึงยังไม่เสียหาย แต่กลไกนี้ต้องปิด
    //   ใหม่: มีแถวอยู่แล้ว = เขาถูกจัดเวรแล้ว ไม่ต้อง "เพิ่ม" อะไรทั้งนั้น → ปล่อยแถวเดิมไว้เหมือนเดิม
    //   หมายเหตุ: PostgREST ใช้ .eq(col, null) เทียบค่า null ไม่ได้ ต้องใช้ .is(col, null)
    let _q = sb.from('schedules').select('id,note,is_cover,branch_id')
      .eq('emp_id', e.emp_id).eq('work_date', today);
    _q = shiftId ? _q.eq('shift_id', shiftId) : _q.is('shift_id', null);
    const { data: exist, error: qErr } = await _q.limit(1);
    if (qErr) throw qErr;
    if (exist && exist.length) {
      return { ok: true, name: e.nickname || e.name, is_cover: !!exist[0].is_cover, already: true };
    }
    // ★ เพิ่มเป็น "คนมาช่วย" ไว้แล้วก็ไม่ต้องเพิ่มซ้ำ
    try {
      let _qh = sb.from('shift_helpers').select('id').eq('emp_id', e.emp_id).eq('work_date', today);
      _qh = shiftId ? _qh.eq('shift_id', shiftId) : _qh.is('shift_id', null);
      const { data: exh } = await _qh.limit(1);
      if (exh && exh.length) return { ok: true, name: e.nickname || e.name, is_cover: false, already: true, helper: true };
    } catch (_e) { /* ยังไม่มีตาราง = ไม่เป็นไร */ }

    // ★ 24 ก.ย. 69 — แยก "คนมาช่วยงาน" ออกจาก "ตารางเวร" อย่างสิ้นเชิง
    //   เดิมเขียนลง schedules → โผล่เป็นกะในตารางเวร · นับเป็นวันที่ต้องมาทำงาน · ควบกะปลอม
    //   ใหม่: เก็บที่ shift_helpers ใช้แค่ให้ขึ้นบนบอร์ดมอบงานในกะ ไม่มีหน้าไหนของ
    //         วินัย/คะแนน/เงินเดือน/รายงาน อ่านตารางนี้ → ไม่กระทบกะทำงานเลย
    //   ข้ามสาขา = ไปช่วยสาขาอื่น ยังเป็นวันทำงานจริง จึงยังเขียน schedules เหมือนเดิม
    if (isCover) {
      const { error } = await sb.from('schedules').insert({
        emp_id: e.emp_id, work_date: today, shift_id: shiftId || null, branch_id: br,
        is_cover: true, note: 'ไปช่วยสาขาอื่น',
      });
      if (error) throw error;
    } else {
      const { error } = await sb.from('shift_helpers').insert({
        emp_id: e.emp_id, work_date: today, shift_id: shiftId || null, branch_id: br,
        added_by: byName || (byEmpId ? ('รหัส ' + byEmpId) : null),
      });
      // ตารางยังไม่ถูกสร้าง (ยังไม่ได้รันไฟล์ supabase/shift_helpers.sql) → ถอยไปใช้วิธีเดิมชั่วคราว
      if (error) {
        if (/shift_helpers|does not exist|schema cache/i.test(String(error.message || ''))) {
          const { error: e2 } = await sb.from('schedules').insert({
            emp_id: e.emp_id, work_date: today, shift_id: shiftId || null, branch_id: br,
            is_cover: false, note: 'เพิ่มเข้ากะเฉพาะกิจ',
          });
          if (e2) throw e2;
        } else if (!/duplicate key/i.test(String(error.message || ''))) throw error;
      }
    }
    // บันทึก log — ให้รู้ว่ากะที่ "โผล่เพิ่มเอง" จริง ๆ มาจากหัวหน้าผลัดกดเพิ่มคนเข้ากะ
    try { await sb.from('activity_log').insert({ action: isCover ? 'เพิ่มคนข้ามสาขาเข้ากะ' : 'เพิ่มคนเข้ากะ (เฉพาะกิจ)', emp_id: e.emp_id, detail: 'เพิ่ม ' + (e.nickname || e.name) + ' เข้ากะ ' + (shiftId || '-') + ' วันที่ ' + today + ' สาขา ' + (br || '-') + (isCover ? (' · ไปช่วยจากสาขาประจำ ' + home) : ''), actor: byName || (byEmpId ? ('รหัส ' + byEmpId) : 'หัวหน้าผลัด/แอปพนักงาน') }); } catch (_) {}
    return { ok: true, name: e.nickname || e.name, is_cover: isCover, helper: !isCover };
  }
  // หางาน assignment เดิมของ (สาขา+วัน+กะ+งาน)
  async function _findAsg(branch, today, shift, defId) {
    return (await sb.from('task_assignments').select('id,status,emp_id,emp_name,photos,photo_url').eq('branch_id', branch || '').eq('work_date', today).eq('shift_id', shift).eq('task_def_id', defId).maybeSingle()).data;
  }
  // ★ 15 ก.ย. 69 — งานที่ส่ง/ตรวจผ่านแล้ว เปลี่ยนคนทำไม่ได้
  //   การมอบ/ดึงงานจะ reset แถวเดิมเป็น todo แล้วล้างรูป/หมายเหตุทิ้ง — หลักฐานหายถาวร
  function _assertNotDone(existing){
    if(!existing) return;
    var st = String(existing.status || 'todo');
    if(st === 'submitted' || st === 'approved'){
      var who = existing.emp_name || existing.emp_id || '';
      throw new Error('งานนี้' + (st === 'approved' ? 'ตรวจผ่านแล้ว' : 'ส่งแล้ว รอตรวจ')
        + (who ? (' (โดย ' + who + ')') : '') + ' — เปลี่ยนคนทำไม่ได้ เพราะรูปหลักฐานจะหาย ถ้าทำไม่เรียบร้อยให้ใช้ปุ่ม "แจ้งแก้" แทน');
    }
  }
  // พนักงานกดทำงานนี้เอง + บันทึกว่าเป็นผู้ทำ (ส่งเลย)
  async function doTaskSelf({ empId, task_def_id, shiftId, photo, note }) {
    const emp = await lookupEmployee(empId);
    if (!emp) throw new Error('ไม่พบรหัสพนักงานนี้');
    const def = (await sb.from('task_defs').select('*').eq('id', task_def_id).maybeSingle()).data;
    if (!def) throw new Error('ไม่พบงานนี้');
    const _ctx = await _shiftCtx(emp);   // รองรับกะข้ามคืน + สาขาที่ไปทำแทน
    const shift = shiftId || _ctx.group || '';
    const today = _ctx.workDate;
    const branch = _ctx.branch;
    _assertHasShift(shift);
    await _assertShiftStarted(shift, today, emp);
    await _assertPrevShiftDone(branch, shift, today);
    await _assertNoOverdueFix(branch, today, shift);   // ★ มีงานตีกลับค้างข้ามวัน → ผลัดนี้ทำงานต่อไม่ได้
    let photo_url = null;
    if (photo) photo_url = await uploadPhoto('employee-docs', 'task/' + (branch || 'x') + '_' + task_def_id + '_' + Date.now() + '.jpg', photo);
    if (def.require_photo && !photo_url) throw new Error('งานนี้ต้องแนบรูปก่อนส่ง');
    const base = { emp_id: emp.emp_id, emp_name: emp.nickname || emp.name, status: 'submitted', emp_note: note || null, submitted_at: new Date().toISOString(), reviewer: null, review_note: null, reviewed_at: null };
    if (photo_url) base.photo_url = photo_url;
    const existing = await _findAsg(branch, today, shift, task_def_id);
    if (existing) { const { error } = await sb.from('task_assignments').update(base).eq('id', existing.id); if (error) throw error; }
    else { const { error } = await sb.from('task_assignments').insert(Object.assign({ work_date: today, branch_id: branch || null, shift_id: shift, task_def_id, title: def.title, require_photo: !!def.require_photo }, base)); if (error) throw error; }
    return { ok: true };
  }
  // หัวหน้าผลัดแบ่งงานให้เพื่อนในกะ (มอบหมาย — ยังไม่ส่ง)
  async function assignColleague({ byEmpId, toEmpId, task_def_id, shiftId }) {
    const by = await lookupEmployee(byEmpId); if (!by) throw new Error('ไม่พบรหัสผู้แบ่งงาน');
    const to = await lookupEmployee(toEmpId); if (!to) throw new Error('ไม่พบพนักงานที่จะมอบ');
    const def = (await sb.from('task_defs').select('*').eq('id', task_def_id).maybeSingle()).data;
    if (!def) throw new Error('ไม่พบงานนี้');
    const _ctx = await _shiftCtx(by);   // รองรับกะข้ามคืน + สาขาที่ไปทำแทน
    const shift = shiftId || _ctx.group || '';
    const today = _ctx.workDate;
    const branch = _ctx.branch;
    _assertHasShift(shift);
    await _assertShiftStarted(shift, today, by);
    await _assertPrevShiftDone(branch, shift, today);
    await _assertNoOverdueFix(branch, today, shift);   // ★ มีงานตีกลับค้างข้ามวัน → ผลัดนี้ทำงานต่อไม่ได้
    const existing = await _findAsg(branch, today, shift, task_def_id);
    _assertNotDone(existing);   // ★ งานที่ส่ง/ตรวจผ่านแล้ว เปลี่ยนคนทำไม่ได้ — กันรูปหลักฐานหาย
    const base = { emp_id: to.emp_id, emp_name: to.nickname || to.name, status: 'todo', photo_url: null, emp_note: null, submitted_at: null, reviewer: null, review_note: null, reviewed_at: null };
    if (existing) { const { error } = await sb.from('task_assignments').update(base).eq('id', existing.id); if (error) throw error; }
    else { const { error } = await sb.from('task_assignments').insert(Object.assign({ work_date: today, branch_id: branch || null, shift_id: shift, task_def_id, title: def.title, require_photo: !!def.require_photo }, base)); if (error) throw error; }
    return { ok: true };
  }


  // ★ 10 ก.ย. 2569 — ตารางเวรของวันเดียวกันอาจมีมากกว่า 1 แถว (จัดซ้อน / เปลี่ยนกะแล้วไม่ลบของเดิม)
  //   เดิมทุกที่ใช้ .maybeSingle() ซึ่ง Supabase จะคืน error ทันทีที่เจอ >1 แถว แล้ว .data กลายเป็น null
  //   ผล: ระบบคิดว่า "วันนี้ไม่มีกะ" → _assertHasShift() เด้ง กดงานรับส่งผลัดไม่ได้
  //        และสาขาตกไปใช้ emp.branch_id (สาขาประจำ) แทนสาขาที่ไปช่วยจริง
  //   ใหม่: ดึงทุกแถว แล้วเลือกแถวที่ถูกต้องที่สุด — ยึด "ใบลงเวลาจริงของวันนั้น" ก่อนเสมอ
  // ★ 22 ต.ค. 69 — หากะที่สองของวันนั้น (กะที่จัดเวรไว้ แต่ยังไม่ได้ใช้ในกะแรก)
  //   เลือกตัวที่เวลาเริ่มใกล้ตอนนี้ที่สุด เผื่อวันนั้นจัดไว้มากกว่า 2 กะ
  async function _secondShiftOf(empId, workDate, usedShift){
    try{
      const rows = (await sb.from('schedules').select('shift_id')
        .eq('emp_id', empId).eq('work_date', workDate)).data || [];
      const ids = [...new Set(rows.map(r => r.shift_id).filter(Boolean))].filter(id => id !== usedShift);
      if (!ids.length) return null;
      if (ids.length === 1) return ids[0];
      const shs = (await sb.from('shifts').select('shift_id,start_time').in('shift_id', ids)).data || [];
      const st = {}; shs.forEach(x => { st[x.shift_id] = _hm2m(String(x.start_time || '').slice(0, 5)); });
      const now = _nowBkkMin();
      return ids.slice().sort((a, b) => {
        const da = Math.abs((st[a] !== undefined ? st[a] : 0) - now);
        const db = Math.abs((st[b] !== undefined ? st[b] : 0) - now);
        return da - db;
      })[0];
    }catch(e){ return null; }
  }

  async function _schedOne(empId, workDate){
    if(!empId || !workDate) return null;
    try{
      let rows=(await sb.from('schedules').select('shift_id,branch_id')
        .eq('emp_id',empId).eq('work_date',workDate)).data||[];
      if(!rows.length) return null;
      if(rows.length===1) return rows[0];
      // ★ แถว "หยุด" (shift_id ว่าง) ปนกับกะจริงในวันเดียวกัน → ตัดแถวหยุดทิ้ง ไม่งั้นจะกลายเป็น "ไม่มีกะ"
      const real=rows.filter(r=>r.shift_id&&String(r.shift_id).trim());
      if(real.length===1) return real[0];
      if(real.length) rows=real;
      // 1) แถวที่ตรงกับกะในใบลงเวลาของวันนั้น = เขาทำกะไหนจริง ๆ
      const att=(await sb.from('attendance').select('shift_id,branch_id')
        .eq('emp_id',empId).eq('work_date',workDate).limit(1)).data||[];
      const a=att[0];
      let pick = (a && a.shift_id) ? (rows.filter(r=>r.shift_id===a.shift_id)[0]||null) : null;
      // 2) ยังไม่ลงเวลา → เอากะที่เวลาเริ่มใกล้ตอนนี้ที่สุด
      if(!pick){
        const sids=rows.map(r=>r.shift_id).filter(Boolean);
        const shs=sids.length?((await sb.from('shifts').select('shift_id,start_time').in('shift_id',sids)).data||[]):[];
        const st={}; shs.forEach(x=>{ st[x.shift_id]=_hm2m(String(x.start_time||'').slice(0,5)); });
        const now=_nowBkkMin();
        pick=rows.slice().sort((x,y)=>{
          const dx=Math.abs((st[x.shift_id]!==undefined?st[x.shift_id]:0)-now);
          const dy=Math.abs((st[y.shift_id]!==undefined?st[y.shift_id]:0)-now);
          return dx-dy;
        })[0]||rows[0];
      }
      try{ console.warn('[schedules] ตารางเวรซ้อน '+rows.length+' แถว · emp '+empId+' '+workDate+' → ใช้กะ '+(pick&&pick.shift_id)); }catch(e){}
      return pick;
    }catch(e){ return null; }
  }

  // ===== ระบบงานผลัดใหม่ (เฟส 1) =====
  function _addDays(dateStr, n){ const d=new Date(dateStr+'T00:00:00'); d.setDate(d.getDate()+n); return _iso(d); }
  async function _empShiftToday(emp){
    const today=bangkokDate();
    const sc=await _schedOne(emp.emp_id, today);
    return (sc&&sc.shift_id)||emp.default_shift||'';
  }
  async function _prevShift(curShift){
    const today=bangkokDate();
    const list=(await sb.from('shifts').select('shift_id,name,start_time').order('start_time')).data||[];
    const idx=list.findIndex(s=>s.shift_id===curShift);
    if(idx<0) return { shift:null, date:today, list };
    if(idx===0) return { shift:list[list.length-1]||null, date:_addDays(today,-1), list };  // กะแรก → ผลัดก่อนหน้า = กะสุดท้ายเมื่อวาน
    return { shift:list[idx-1], date:today, list };
  }
  // ★ 23 ก.ย. 2569 — "ผลัดก่อนหน้า" แบบผลัดหลัก (เช้า→บ่าย→ดึก) พร้อมวันทำงานของผลัดนั้น
  //   ใช้กับหมายเหตุฝากงาน: ต้องเอาเฉพาะผลัดที่ส่งงานต่อให้เราโดยตรงเท่านั้น
  //   ถ้าดึงข้ามวันหลายผลัด พนักงานจะเข้าใจผิดว่างานยังไม่ได้ทำ ทั้งที่ผลัดก่อนหน้าทำไปแล้ว
  async function _prevMainShift(curGroup, workDate){
    const day = workDate || bangkokDate();
    const list = ((await sb.from('shifts').select('shift_id,name,start_time,main_shift').order('start_time')).data || [])
      .filter(s => !s.main_shift || s.main_shift === s.shift_id);
    const idx = list.findIndex(s => s.shift_id === curGroup);
    if (idx < 0) return null;
    if (idx === 0) { const last = list[list.length - 1]; return last ? { shift_id: last.shift_id, name: last.name || last.shift_id, work_date: _addDays(day, -1) } : null; }
    const p = list[idx - 1];
    return { shift_id: p.shift_id, name: p.name || p.shift_id, work_date: day };
  }
  // ---- ผลัดหลัก (จัดกลุ่ม): group = main_shift ของกะ (ว่าง = ใช้ shift_id เดิม = พิเศษ) ----
  async function _empGroup(emp){
    const today=bangkokDate();
    const sc=await _schedOne(emp.emp_id, today);
    const raw=(sc&&sc.shift_id)||emp.default_shift||'';
    if(!raw) return '';
    const sh=(await sb.from('shifts').select('main_shift').eq('shift_id',raw).maybeSingle()).data;
    return (sh&&sh.main_shift)||raw;
  }
  // "วันทำงาน + ผลัดหลัก" ปัจจุบันของพนักงาน — รองรับกะข้ามคืน (ดึก)
  // ถ้ามีลงเวลาที่ยังเปิดค้างจากเมื่อวาน (กะดึกยังไม่จบ) ให้ยึด work_date + กะของแถวนั้น
  async function _shiftCtx(emp){
    const today=bangkokDate();
    const open=(await sb.from('attendance').select('work_date,shift_id,branch_id')
      .eq('emp_id',emp.emp_id).not('check_in','is',null).is('check_out',null)
      .gte('work_date',_addDays(today,-1)).lt('work_date',today)
      .order('check_in',{ascending:false}).limit(1).maybeSingle()).data;
    if(open && open.work_date){
      const sh=(await sb.from('shifts').select('main_shift,start_time,end_time').eq('shift_id',open.shift_id).maybeSingle()).data;
      // ★ แก้ 15 ก.ย. 69 — ยึด "แถวค้างเปิดของเมื่อวาน" ได้เฉพาะกรณีกะข้ามคืนที่ยังทำงานอยู่จริง
      //   เดิมยึดทุกกรณี ทำให้คนกะเช้าที่ลืมกดออกเมื่อวาน พอมาทำงานวันนี้
      //   งานทั้งวัน ใบรับสินค้า และหัวหน้าผลัด ถูกบันทึกเป็นของ "เมื่อวาน" ทั้งหมด
      let _useOpen = false;
      if(sh && sh.start_time && sh.end_time){
        const _m=t=>{ const q=String(t||'').match(/(\d{1,2}):(\d{2})/); return q?(+q[1]*60 + +q[2]):null; };
        const a=_m(sh.start_time), b=_m(sh.end_time);
        if(a!=null && b!=null && b<=a){                       // กะข้ามคืนจริง
          const endMs=new Date(_addDays(open.work_date,1)+'T'+String(sh.end_time).slice(0,5)+':00+07:00').getTime();
          if(Date.now() < endMs + 3*3600000) _useOpen = true;  // ยังไม่เลยเวลาเลิกกะ + ผ่อนผัน 3 ชม.
        }
      }
      if(_useOpen) return await _applyLead(emp, { workDate: open.work_date, group: (sh&&sh.main_shift)||open.shift_id, branch: open.branch_id||emp.branch_id||'', rawShift: open.shift_id });
    }
    // อิงตารางเวรวันนี้ (รองรับไปทำแทนสาขาอื่น: ใช้สาขา+กะจากตารางเวร ไม่ใช่สาขาประจำ)
    const sc=await _schedOne(emp.emp_id, today);
    const raw=(sc&&sc.shift_id)||emp.default_shift||'';
    let group=raw;
    if(raw){ const sh=(await sb.from('shifts').select('main_shift').eq('shift_id',raw).maybeSingle()).data; group=(sh&&sh.main_shift)||raw; }
    return await _applyLead(emp, { workDate: today, group, branch: (sc&&sc.branch_id)||emp.branch_id||'', rawShift: raw });
  }
  // ★ 28 ธ.ค. 69 (รอบ 4) — กะที่คร่อม 2 ผลัด: ถ้าลงชื่อคุมผลัดไหนไว้ ให้ "ทั้งระบบ" ยึดผลัดนั้น
  //   ของเดิมแก้เฉพาะหน้ากระดานงาน ปุ่มอื่นยังถาม main_shift อยู่
  //   เคสจริง: ทีม (กะ M10) เลือกคุมผลัดเช้า แต่กดปิดงานของ ผจก. ไม่ได้
  //   เพราะตัวตรวจสิทธิ์ไปถามว่า "ใครคุมผลัดบ่าย" แล้วเจอว่าไม่มี
  //   วางไว้ที่ _shiftCtx จุดเดียว ทุกฟังก์ชันที่เรียกจึงตามไปเองทั้งหมด
  //   (การลงเวลาเข้า-ออกไม่ได้ใช้ _shiftCtx จึงไม่กระทบ)
  async function _applyLead(emp, ctx){
    try{
      const opts = await leadOptions(ctx.rawShift||ctx.group);
      if(!opts || opts.length<2) return ctx;      // กะอยู่ผลัดเดียว ไม่มีอะไรต้องแก้
      const ids = opts.map(o=>String(o.shift_id));
      const mine = ((await sb.from('shift_leads').select('shift_id')
        .eq('work_date', ctx.workDate).eq('branch_id', ctx.branch||'')
        .eq('emp_id', emp.emp_id).in('shift_id', ids)).data)||[];
      if(mine.length) { ctx.group = mine[0].shift_id; ctx.lead_pick = true; }
    }catch(e){}
    return ctx;
  }
  // ★ 28 ธ.ค. 69 — กะที่คร่อม 2 ผลัด เลือกเองได้ว่าจะคุมผลัดไหน
  // ------------------------------------------------------------
  //   เคสจริง: M10 (10:00–20:00) ตั้ง main_shift ไว้เป็น A พอคนกะนี้กดรับคุมผลัด
  //   ระบบลงให้เป็นหัวหน้าผลัดบ่าย ผลัดเช้าเลยค้างไม่มีใครรับ ทั้งที่เขาอยู่ตั้งแต่ 10 โมง
  //   (M9 09:00–19:00 ตั้งเป็น M ด้วยซ้ำ — ต่างกันชั่วโมงเดียวแต่คนละผลัด ไม่สม่ำเสมอ)
  //   แก้: ดูจากเวลาเข้า-ออกจริงว่ากะนั้นทับผลัดหลักตัวไหนบ้าง ถ้าทับเกิน 1 ให้เลือกเอง
  //   กะที่อยู่ผลัดเดียวอยู่แล้วไม่มีอะไรเปลี่ยน ไม่ต้องเลือก
  const _SHMIN = t => { const q=String(t||'').match(/(\d{1,2}):(\d{2})/); return q?(+q[1]*60 + +q[2]):null; };
  //   คืนช่วงเวลาเป็นนาทีบนเส้น 0–2880 (กะข้ามคืนยืดไปวันถัดไป)
  function _shSpan(st, en){
    const a=_SHMIN(st), b=_SHMIN(en);
    if(a==null||b==null) return null;
    return [a, b<=a ? b+1440 : b];
  }
  function _ovl(x, y){
    if(!x||!y) return 0;
    let best=0;
    for(const sh of [0,1440,-1440]){           // เทียบข้ามวันด้วย กะดึกจะได้ไม่หลุด
      const o=Math.min(x[1], y[1]+sh)-Math.max(x[0], y[0]+sh);
      if(o>best) best=o;
    }
    return best;
  }
  let _shAll=null;
  async function _shiftsAll(){
    if(_shAll) return _shAll;
    const { data } = await sb.from('shifts').select('shift_id,name,start_time,end_time,main_shift,report_shift,active');
    _shAll = data||[];
    return _shAll;
  }
  //   ผลัดหลักที่กะนี้คร่อมอยู่ เรียงจากทับมากไปน้อย (ต้องทับอย่างน้อย 2 ชม. ถึงจะนับ)
  const _LEAD_MIN_OVL = 120;
  async function leadOptions(shiftId){
    const all = await _shiftsAll();
    const me  = all.find(x=>String(x.shift_id)===String(shiftId));
    if(!me) return [];
    const mine = _shSpan(me.start_time, me.end_time);
    if(!mine) return [];
    const mainOf = String(me.main_shift||me.shift_id);
    // ★ กะที่เป็น "ผลัดหลัก" อยู่แล้ว (M / A / N) คุมได้แค่ผลัดตัวเอง ไม่ต้องเลือก
    //   เทสต์จับได้ว่าถ้าใช้การทับเวลาอย่างเดียว กะเช้า 06:30–16:30 จะทับบ่าย 4 ชม.
    //   แล้วระบบเสนอให้คนกะเช้าไปคุมผลัดบ่ายด้วย ซึ่งผิดความตั้งใจ
    //   เฉพาะกะย่อย (M8/M9/M10/M16/D1/D2/N17) เท่านั้นที่เลือกได้ตามเวลาที่คร่อมจริง
    if(String(me.main_shift||'')===String(me.shift_id)){
      return [{ shift_id:me.shift_id, name:me.name||me.shift_id, overlap_min:(mine[1]-mine[0]),
                start_time:me.start_time, end_time:me.end_time, is_default:true }];
    }
    // ผลัดหลัก = กะที่ main_shift ชี้มาที่ตัวเอง (M / A / N) · ไม่เอา MNG
    const mains = all.filter(x=>x.active!==false && String(x.main_shift||'')===String(x.shift_id) && String(x.shift_id)!=='MNG');
    const out=[];
    for(const g of mains){
      const sp=_shSpan(g.start_time, g.end_time);
      const o=_ovl(mine, sp);
      if(o>=_LEAD_MIN_OVL || String(g.shift_id)===mainOf)
        out.push({ shift_id:g.shift_id, name:g.name||g.shift_id, overlap_min:o,
                   start_time:g.start_time, end_time:g.end_time, is_default:String(g.shift_id)===mainOf });
    }
    out.sort((a,b)=> b.overlap_min-a.overlap_min || (a.start_time<b.start_time?-1:1));
    return out;
  }

  // ---- ค่าตั้งระบบ + กฎกันทำงานผิดเวลา/ข้ามกะ ----
  let _appSettings=null;
  async function _loadSettings(){ if(_appSettings) return _appSettings; try{ const {data}=await sb.from('app_settings').select('key,value'); _appSettings={}; (data||[]).forEach(r=>{_appSettings[r.key]=r.value;}); }catch(e){ _appSettings={}; } return _appSettings; }
  async function _guardOn(key){ const s=await _loadSettings(); const v=s[key]; return v===undefined||v===null||v===''||v==='1'||v==='true'; }  // ดีฟอลต์ = เปิด
  function _hm2m(hm){ const p=String(hm||'').split(':'); return (parseInt(p[0])||0)*60+(parseInt(p[1])||0); }
  function _nowBkkMin(){ const hm=new Date(Date.now()+7*3600*1000).toISOString().slice(11,16); return _hm2m(hm); }
  // กฎ 0: ต้องมี "กะ" ก่อนจึงบันทึกงานได้ (งานไม่มีกะจะหลุดระบบตรวจรับผลัด → คนตรวจมองไม่เห็น)
  function _assertHasShift(shift){
    if(!shift || !String(shift).trim())
      throw new Error('ยังไม่มีกะของวันนี้ — ให้ผู้จัดการจัดตารางเวร หรือหัวหน้าผลัดใช้ "เพิ่มเข้ากะ" ก่อน จึงจะบันทึกงานได้ (งานที่ไม่มีกะจะไม่เข้าระบบตรวจรับผลัด ทำให้คนตรวจมองไม่เห็น)');
  }
  // กฎ 2: ถึงเวลาเข้ากะหรือยัง (ห้ามทำ/แจกงานก่อนเวลาเข้ากะ)
  async function _assertShiftStarted(group, workDate, emp){
    if(!(await _guardOn('guard_shift_start'))) return;
    // ★ ผจก. เข้ากะ 08:00–20:00 คาบทั้งผลัดเช้าและบ่าย — งานที่ระบบมอบให้ ผจก.
    //   ไม่ควรถูกบล็อกเพราะ "ผลัดบ่ายยังไม่เริ่ม" ในเมื่อ ผจก. เข้างานอยู่แล้ว
    if(emp && emp.is_manager){
      try{
        const _mine=(await _schedOne(emp.emp_id, workDate) || {}).shift_id || emp.default_shift;
        if(_mine){
          const { data: _s2 } = await sb.from('shifts').select('start_time').eq('shift_id',_mine).maybeSingle();
          if(_s2 && _s2.start_time && bangkokDate() >= workDate && _nowBkkMin() >= _hm2m(_s2.start_time)) return;
        }
      }catch(_e){}
    }
    const sh=(await sb.from('shifts').select('start_time,name').eq('shift_id',group).maybeSingle()).data;
    if(!sh || !sh.start_time) return;                 // ไม่รู้เวลาเข้ากะ = ไม่บล็อก
    const today=bangkokDate();
    if(today > workDate) return;                       // เลยวันเข้ากะมาแล้ว = กำลังทำอยู่
    if(today === workDate && _nowBkkMin() >= _hm2m(sh.start_time)) return;
    throw new Error('ยังไม่ถึงเวลาเข้ากะ'+(sh.name?(' '+sh.name):'')+' (เริ่ม '+String(sh.start_time).slice(0,5)+' น.) — ยังทำงานไม่ได้');
  }
  // กฎ 1: งานของ "กะเดียวกันในวันก่อนหน้า" (สาขาเดียวกัน) ต้อง "ผ่าน" ครบก่อน
  //       เช่น ดึกวันที่ 2 จะทำได้ต่อเมื่อ ดึกวันที่ 1 ผ่านครบ · ไม่เกี่ยวกับผลัดอื่น (เช้า/บ่ายทำได้ปกติ)
  async function _assertPrevShiftDone(branch, group, workDate){
    if(!(await _guardOn('guard_prev_shift'))) return;
    const prev=_addDays(workDate,-1);
    const rows=(await sb.from('task_assignments').select('status').eq('branch_id',branch||'').eq('shift_id',group).eq('work_date',prev)).data||[];
    // ★ แก้ 15 ก.ย. 69 — เดิมนับงานที่ยังเป็น todo ด้วย ทำให้กะเดิมของเมื่อวานเหลืองานไม่มีคนทำ
    //   แล้วล็อกทั้งกะวันนี้ทำงานไม่ได้เลย และในแอปพนักงานไม่มีใครมีสิทธิ์ปิดงานนั้น
    //   ตอนนี้นับเฉพาะงานที่ "มีคนทำแล้วรอตรวจ" (submitted / sent_back) เท่านั้น
    const pending=rows.filter(r=>r.status==='submitted'||r.status==='sent_back').length;
    if(pending>0) throw new Error('งานกะนี้ของวันก่อนหน้ายังไม่ผ่านครบ ('+pending+' รายการ) — ต้องทำ/ให้ตรวจให้เสร็จก่อน จึงจะเริ่มกะนี้ของวันนี้ได้');
  }
  // ผลัดหลักก่อนหน้า (วนเฉพาะกะที่เป็นผลัดหลัก main_shift===shift_id เรียงตามเวลาเริ่ม)
  // baseDate = "วันทำงานของกะที่กำลังทำ" (work_date จาก _shiftCtx) — สำคัญมากกับกะดึกข้ามคืน
  // ถ้าไม่ส่งมา ใช้วันปฏิทินจริง (fallback)
  async function _prevMainGroup(group, baseDate){
    const today=baseDate||bangkokDate();
    const list=(await sb.from('shifts').select('shift_id,main_shift,start_time,report_shift').order('start_time')).data||[];
    // ★ แก้ 14 ก.ย. 69: วงจรตรวจรับผลัด = เฉพาะผลัดหลัก เช้า → บ่าย → ดึก
    //   เดิมใช้เงื่อนไข main_shift===shift_id ซึ่งกะ ผจก. (MNG) ก็เข้าเงื่อนไขด้วย
    //   ทำให้ "ผลัดก่อนหน้า" ของบ่ายกลายเป็น ผจก. แทนที่จะเป็นเช้า
    //   ตอนนี้ยึดธง report_shift ที่ HR ติ๊กในหน้าตั้งค่ากะ (ถ้ายังไม่มีใครติ๊ก ค่อยใช้กฎเดิม)
    const _hasRS=list.some(s=>s.report_shift===true);
    const chain=list.filter(s=> _hasRS ? (s.report_shift===true) : (s.main_shift && s.main_shift===s.shift_id)).map(s=>s.shift_id);
    const idx=chain.indexOf(group);
    if(idx<0) return { group:null, date:today, isMain:false };
    if(idx===0) return { group: chain[chain.length-1]||null, date:_addDays(today,-1), isMain:true };  // ผลัดหลักแรก(เช้า) → ก่อนหน้า = ผลัดหลักสุดท้ายของวันก่อนหน้า
    return { group: chain[idx-1], date:today, isMain:true };   // เช่น ดึก(ข้ามคืน) → บ่ายของ work_date เดียวกัน (ซึ่งอาจเป็น "เมื่อวาน" ตามปฏิทิน)
  }
  async function _shiftName(group){
    if(!group) return '';
    const s=(await sb.from('shifts').select('name').eq('shift_id',group).maybeSingle()).data;
    return s?s.name:group;
  }

  // เมนู 1: หัวหน้าผลัด — ดูสถานะ / ยืนยัน (โอนสิทธิ์ได้)
  // ★ 28 ธ.ค. 69 (รอบ 3) — ทั้งหน้างานหัวหน้าผลัดต้องยึด "ผลัดที่เขาคุมจริง"
  //   ไม่ใช่ main_shift ของกะ ไม่งั้นเลือกคุมผลัดเช้าแล้ว แต่งาน/คนในผลัด/หัวข้อ
  //   ยังเป็นของผลัดบ่ายอยู่ทั้งหน้า (เคสจริง: ทีม กะ M10)
  async function leaderInfo(empId){
    const emp=await lookupEmployee(empId); if(!emp) throw new Error('ไม่พบรหัสพนักงานนี้');
    if(emp.active===false) throw new Error('รหัสนี้ถูกปิดใช้งาน');
    const _ctx=await _shiftCtx(emp);
    const {workDate:today,branch,rawShift}=_ctx;
    const shift=_ctx.group;                         // ★ ผลัดที่เขาคุมจริง (_shiftCtx แก้ให้แล้ว)
    const sh=(await sb.from('shifts').select('name').eq('shift_id',shift).maybeSingle()).data;
    const rsh=(await sb.from('shifts').select('name,start_time,end_time')
      .eq('shift_id',rawShift||shift).maybeSingle()).data||{};
    const brName=branch?((await sb.from('branches').select('name').eq('branch_id',branch).maybeSingle()).data||{}).name:'';
    const isCover = !!(branch && emp.branch_id && branch !== emp.branch_id);
    // ★ 28 ธ.ค. 69 — กะที่คร่อม 2 ผลัด: บอกหน้าจอว่าเลือกคุมผลัดไหนได้บ้าง
    //   และใครรับผลัดนั้นไปแล้วหรือยัง จะได้เห็นครบก่อนกด
    let options=[];
    try{ options = await leadOptions(rawShift||shift); }catch(e){ options=[]; }
    const ids=[...new Set(options.map(o=>o.shift_id).concat([shift]))];
    const leads=((await sb.from('shift_leads').select('shift_id,emp_id,emp_name')
      .eq('work_date',today).eq('branch_id',branch||'').in('shift_id',ids)).data)||[];
    const leadBy={}; leads.forEach(l=>{ leadBy[l.shift_id]={ emp_id:l.emp_id, name:l.emp_name }; });
    const lead=leadBy[shift]||null;
    // ★ 28 ธ.ค. 69 (รอบ 2) — ผลัดที่ "ตัวเอง" คุมอยู่ อาจไม่ใช่ผลัดตาม main_shift
    //   เคสจริง: ทีม เข้ากะ M10 แล้วไปลงเป็นหัวหน้าผลัดบ่ายไว้ก่อนหน้านี้
    //   ของเดิมหน้าจอเห็น isMe=true แล้วข้ามหน้าเลือกไปเลย เขาเลยย้ายมาคุมผลัดเช้าไม่ได้
    const myLead = (leads.find(l=>String(l.emp_id)===String(emp.emp_id))||{}).shift_id || null;
    const opts = options.map(o=>Object.assign({}, o, {
      taken: leadBy[o.shift_id]||null, is_mine: String(o.shift_id)===String(myLead) }));
    return { emp, shift, shift_name: sh?sh.name:shift, raw_shift: rawShift||shift,
      raw_shift_name: rsh.name||rawShift||shift,
      raw_start: rsh.start_time||'', raw_end: rsh.end_time||'',
      branch_id:branch||'', branch_name:brName||branch||'', is_cover:isCover,
      // ผลัดที่เลือกคุมได้ (มีมากกว่า 1 เฉพาะกะที่คร่อมจริง เช่น M10)
      lead_options: opts,
      my_lead: myLead,                       // ตอนนี้ตัวเองคุมผลัดไหนอยู่ (ถ้ามี)
      can_switch: opts.length>1,             // ยังเลือกย้ายผลัดได้ไหม
      currentLeader: lead,
      // ★ isMe = true ก็ต่อเมื่อ "คุมอยู่แล้ว และไม่มีผลัดอื่นให้ย้ายไป"
      //   ไม่งั้นหน้าจอจะข้ามหน้าเลือก ทำให้ย้ายผลัดไม่ได้ตลอดไป
      isMe: !!myLead && opts.length<=1 };
  }
  async function leaderConfirm(empId, pickShift){
    const emp=await lookupEmployee(empId); if(!emp) throw new Error('ไม่พบรหัสพนักงานนี้');
    const {workDate:today,group:_grp,branch,rawShift}=await _shiftCtx(emp);
    let shift=_grp;
    // ★ 28 ธ.ค. 69 — เลือกผลัดเองได้ ถ้ากะที่เข้าคร่อมผลัดนั้นจริง
    if(pickShift && String(pickShift)!==String(_grp)){
      const opts=await leadOptions(rawShift||_grp);
      if(!opts.some(o=>String(o.shift_id)===String(pickShift)))
        throw new Error('กะที่คุณเข้าไม่ได้คร่อมผลัดนี้ จึงรับคุมผลัดนี้ไม่ได้');
      shift=String(pickShift);
    }
    await sb.from('shift_leads').upsert({ work_date:today, branch_id:branch||null, shift_id:shift, emp_id:emp.emp_id, emp_name:emp.nickname||emp.name }, { onConflict:'work_date,branch_id,shift_id' });
    // ★ ย้ายผลัด = ถอนตัวจากผลัดเดิมของตัวเองด้วย ไม่งั้นจะค้างเป็นหัวหน้า 2 ผลัดพร้อมกัน
    let movedFrom=null;
    try{
      const mine=((await sb.from('shift_leads').select('shift_id,emp_id')
        .eq('work_date',today).eq('branch_id',branch||'').eq('emp_id',emp.emp_id)).data)||[];
      for(const r of mine){
        if(String(r.shift_id)===String(shift)) continue;
        await sb.from('shift_leads').delete()
          .eq('work_date',today).eq('branch_id',branch||'').eq('shift_id',r.shift_id).eq('emp_id',emp.emp_id);
        movedFrom=r.shift_id;
      }
    }catch(e){}
    try{ await sb.from('activity_log').insert({ action:'คุมผลัด', emp_id:emp.emp_id,
      detail:(movedFrom?('ย้ายจากผลัด '+movedFrom+' มาคุมผลัด '+shift):('รับเป็นหัวหน้าผลัด กะ '+(shift||'-')))+' สาขา '+(branch||'-'),
      actor:emp.nickname||emp.name }); }catch(e){}
    return { ok:true, emp, shift, branch_id:branch||'', moved_from:movedFrom };
  }

  // เมนู 2: งานที่ได้รับมอบหมาย (ของฉัน / ทีม / ยังว่าง)
  async function getMyAssignments(empId){
    const emp=await lookupEmployee(empId); if(!emp) throw new Error('ไม่พบรหัสพนักงานนี้');
    const {workDate:today,group:shift,branch}=await _shiftCtx(emp);
    const [defsR, asgR, shR, leadR] = await Promise.all([
      _taskDefsFor(branch, today, shift),
      sb.from('task_assignments').select('*').eq('branch_id',branch||'').eq('work_date',today).eq('shift_id',shift),
      sb.from('shifts').select('name').eq('shift_id',shift).maybeSingle(),
      sb.from('shift_leads').select('emp_id,emp_name').eq('work_date',today).eq('branch_id',branch||'').eq('shift_id',shift).maybeSingle(),
    ]);
    const _af=await _autoDayFilter(defsR||[], emp, branch, today);
    const defs=_af.defs;
    try{ await _autoAssignMgr(defs, branch, today, shift); }catch(e){}   // ★ งานของ ผจก. → มอบอัตโนมัติ
    // ★ 4 ธ.ค. 69 — วันที่ ผจก. ไม่เข้าเวร งาน ผจก. ตกมาอยู่กับผู้ช่วย — บอกเจ้าตัวให้รู้ว่าทำไมงานนี้มาหา
    let actingMgr=null;
    try{
      const _pick=_LAST_MGR_PICK[(branch||'')+'|'+today+'|'+shift];
      if(_pick && _pick.acting && String(_pick.emp_id)===String(emp.emp_id))
        actingMgr={ position:_pick.position||'', role_as:_pick.role_as||'', shift_id:shift };
    }catch(e){}
    let myShelves=[];
    if(defs.some(d=>String(d.link_kind||'')==='Shelf')){
      try{ const sh=await getMyShelves(emp.emp_id);
        myShelves=(sh.rows||[]).map(r=>({ shelf_id:r.shelf_id, code:r.shelf_code||'', name:r.name||'', detail:r.detail||'' })); }catch(e){}
    }
    const asg=asgR.data||[]; const byDef={}; asg.forEach(a=>{ byDef[a.task_def_id]=a; });
    // ★ ผจก. — งานที่ระบบมอบให้ ผจก. ถูกเก็บไว้ใต้ผลัดเช้า/บ่าย ไม่ใช่กะ MNG
    //   จึงต้องดึงงานของตัวเองข้ามผลัดมารวมใน "งานของฉัน" ด้วย
    let mine=asg.filter(a=>a.emp_id===emp.emp_id);
    // ★ แก้ 15 ก.ย. 69 — ผจก. มีกะของตัวเอง (MNG) แต่งานที่ติ๊ก "ผจก.รับผิดชอบ" ถูกเก็บไว้ใต้ผลัดเช้า/บ่าย
    //   เดิม: รอให้พนักงานผลัดนั้นเปิดแอปก่อน ระบบถึงจะสร้างงานให้ และ ผจก. ก็ยังหาไม่เจออยู่ดี
    //   ตอนนี้: ผจก. เปิดหน้าเองแล้วระบบสร้าง+ดึงงานของทุกผลัดที่เวลาทับกับกะ ผจก. มาให้เลย
    let mgrExtraDefs = [];
    if(emp.is_manager){
      try{
        const _selfShift = (await _schedOne(emp.emp_id, today) || {}).shift_id || emp.default_shift || shift;
        const _groups = await _mainGroupsOverlapping(_selfShift);
        for(const g of _groups){
          try{
            const gd = await _taskDefsFor(branch, today, g);
            await _autoAssignMgr(gd || [], branch, today, g);
            (gd || []).forEach(d=>{ if(d && d.mgr_owner) mgrExtraDefs.push(d); });
          }catch(_e){}
        }
        const {data:extra}=await sb.from('task_assignments').select('*')
          .eq('branch_id',branch||'').eq('work_date',today).eq('emp_id',emp.emp_id);
        const seen={}; mine.forEach(a=>{ seen[a.id]=1; });
        (extra||[]).forEach(a=>{ if(!seen[a.id]){ seen[a.id]=1; mine.push(a); } });
      }catch(e){}
    }
    // ★ 20 ก.ย. 69 — งานที่ถูกมอบข้ามกะ (หัวหน้าผลัดมอบให้คนที่ไม่ได้อยู่ในกะ)
    //   เดิม: หน้านี้ดึงงานเฉพาะ สาขา+กะ+วัน ของตัวเอง → งานที่อยู่ใต้กะอื่นจะมองไม่เห็น
    //   จึงต้องไปกด "เพิ่มเข้ากะ" สร้างแถวตารางเวรจริง → กลายเป็น "ขาดงานปลอม" ถ้าเขาไม่มา
    //   ใหม่: ดึงงานที่มอบให้เรา "ทุกสาขาทุกกะ" มารวมด้วย → มอบงานข้ามกะได้โดยไม่ต้องแตะตารางเวรเลย
    //   งานยังอยู่ใต้กะเจ้าของงานเหมือนเดิม — หัวหน้าผลัดกะนั้นยังตรวจ และการนับ "งานในกะครบ" ไม่เพี้ยน
    const _dayKeys = [...new Set([today, bangkokDate()].filter(Boolean))];
    let crossShift = [];
    try{
      const { data: xs } = await sb.from('task_assignments').select('*')
        .eq('emp_id', emp.emp_id).in('work_date', _dayKeys);
      const _seenId = {}; mine.forEach(a=>{ _seenId[a.id]=1; });
      (xs||[]).forEach(a=>{
        if(_seenId[a.id]) return;
        _seenId[a.id]=1;
        // ติดธงไว้ว่าเป็นงานข้ามกะ/ข้ามสาขา — หน้าจอเอาไปขึ้นป้ายบอกคนทำ
        a._x_shift = (String(a.shift_id||'') !== String(shift||'')) || (String(a.branch_id||'') !== String(branch||''));
        crossShift.push(a); mine.push(a);
      });
      // ป้ายกำกับให้คนทำรู้ว่างานนี้มาจากกะ/สาขาไหน — จะได้ไม่งงว่าทำไมงานนอกกะโผล่มา
      const _xs = crossShift.filter(a=>a._x_shift);
      if(_xs.length){
        const _sids=[...new Set(_xs.map(a=>a.shift_id).filter(Boolean))];
        const _bids=[...new Set(_xs.map(a=>a.branch_id).filter(Boolean))];
        const [_shN,_brN] = await Promise.all([
          _sids.length? sb.from('shifts').select('shift_id,name').in('shift_id',_sids) : Promise.resolve({data:[]}),
          _bids.length? sb.from('branches').select('branch_id,name').in('branch_id',_bids) : Promise.resolve({data:[]}),
        ]);
        const _sm={}; ((_shN&&_shN.data)||[]).forEach(x=>{ _sm[x.shift_id]=x.name||x.shift_id; });
        const _bm={}; ((_brN&&_brN.data)||[]).forEach(x=>{ _bm[x.branch_id]=x.name||x.branch_id; });
        _xs.forEach(a=>{
          const p=[];
          if(String(a.shift_id||'') !== String(shift||'')) p.push('\u0e01\u0e30'+(_sm[a.shift_id]||a.shift_id||'-'));
          if(String(a.branch_id||'') !== String(branch||'')) p.push('\u0e2a\u0e32\u0e02\u0e32 '+(_bm[a.branch_id]||a.branch_id||'-'));
          a._x_label = p.join(' \u00b7 ');
        });
      }
    }catch(e){}

    let details=defs.map(_defBrief);
    {
      const known={}; details.forEach(d=>{ known[d.id]=1; });
      if(emp.is_manager) mgrExtraDefs.forEach(d=>{ if(!known[d.id]){ known[d.id]=1; details.push(_defBrief(d)); } });
      // ★ เติมรายละเอียดงานที่ไม่ได้อยู่ในชุดงานของกะตัวเอง (งาน ผจก. + งานข้ามกะ) — ไม่งั้นการ์ดจะว่าง
      const need=[...new Set(mine.map(a=>a.task_def_id).filter(id=>id&&!known[id]))];
      if(need.length){
        try{ const {data:ex}=await sb.from('task_defs').select('*').in('id',need);
          (ex||[]).forEach(d=>{ known[d.id]=1; details.push(_defBrief(d)); }); }catch(e){}
      }
    }
    // ★ 23 ก.ย. 2569 — หมายเหตุของงานเดียวกันจาก "ผลัดก่อนหน้า" (เช่น วันนี้ไส้กรอกหมด ต้องเตรียมเพิ่ม)
    //   ดึงครั้งเดียวทั้งชุด แล้วแปะไว้กับงานแต่ละตัว ให้หน้าจอขึ้นเตือนก่อนลงมือทำ
    const prevNote = {};
    try{
      const _pv = await _prevMainShift(shift, today);                 // ★ เฉพาะ "ผลัดที่ส่งงานต่อให้เรา" ผลัดเดียว ไม่ไล่ย้อนหลายวัน
      const _ids = [...new Set(defs.map(d=>d.id).concat(mine.map(a=>a.task_def_id)).filter(Boolean))];
      if(_pv && _ids.length){
        const { data: pn } = await sb.from('task_assignments')
          .select('task_def_id,emp_note,emp_name,shift_id,work_date,submitted_at')
          .eq('branch_id', branch||'').eq('work_date', _pv.work_date).eq('shift_id', _pv.shift_id)
          .in('task_def_id', _ids).not('emp_note','is',null)
          .order('submitted_at',{ ascending:false }).limit(200);
        (pn||[]).forEach(r=>{
          if(!String(r.emp_note||'').trim()) return;
          if(prevNote[r.task_def_id]) return;                          // งานเดียวกันมีหลายแถว เอาอันล่าสุด
          prevNote[r.task_def_id] = { note:String(r.emp_note).trim(), by:r.emp_name||'', shift_id:r.shift_id||'', shift_name:_pv.name, work_date:r.work_date, at:r.submitted_at };
        });
      }
    }catch(e){}
    mine.forEach(a=>{ const p=prevNote[a.task_def_id]; if(p) a._prev_note=p; });
    // ★ 4 ธ.ค. 69 — คอมเมนต์/วงจุดที่ผู้ตรวจ "ฝากไว้" ของงานเดียวกันครั้งก่อน (รวมครั้งที่ตรวจผ่านแล้วแต่สั่งปรับ)
    //   เดิมคอมเมนต์ตอนตีกลับเท่านั้นที่พนักงานเห็น และเห็นเฉพาะใบนั้น ครั้งถัดไปจึงทำผิดจุดเดิมซ้ำ
    const prevReview = {};
    try{
      const _ids2 = [...new Set(defs.map(d=>d.id).concat(mine.map(a=>a.task_def_id)).filter(Boolean))];
      if(_ids2.length){
        const { data: pr } = await sb.from('task_assignments')
          .select('task_def_id,review_note,review_markup,reviewer,reviewed_at,status,work_date,shift_id')
          .eq('branch_id', branch||'').in('task_def_id', _ids2)
          .lt('work_date', today).not('reviewed_at','is',null)
          .order('reviewed_at',{ ascending:false }).limit(300);
        (pr||[]).forEach(r=>{
          if(prevReview[r.task_def_id]) return;                        // เอาครั้งล่าสุดครั้งเดียว
          const mk = Array.isArray(r.review_markup) ? r.review_markup : [];
          if(!String(r.review_note||'').trim() && !mk.length) return;  // ตรวจผ่านเฉย ๆ ไม่มีอะไรฝาก
          prevReview[r.task_def_id] = { note:String(r.review_note||'').trim(), markup:mk,
            by:r.reviewer||'', work_date:r.work_date, at:r.reviewed_at, was_sent_back:(r.status==='sent_back') };
        });
      }
    }catch(e){}
    mine.forEach(a=>{ const p=prevReview[a.task_def_id]; if(p && a.status!=='approved') a._prev_review=p; });
    return { emp, shift, shift_name: shR.data?shR.data.name:shift, prev_reviews: prevReview,
      acting_mgr: actingMgr,                                   // ★ วันนี้เรารับงาน ผจก. แทน (ผู้ช่วยผู้จัดการ)
      leader: leadR.data?{ emp_id:leadR.data.emp_id, name:leadR.data.emp_name }:null,
      mine, team: asg, prev_notes: prevNote,
      cross_shift: crossShift,   // ★ งานที่มอบข้ามกะ/ข้ามสาขามาให้
      details,
      my_shelves: myShelves, auto_picks: _af.picks,
      unassigned: defs.filter(d=>!byDef[d.id]).map(_defBrief) };
  }
  async function pullTask({ empId, task_def_id }){
    const emp=await lookupEmployee(empId); if(!emp) throw new Error('ไม่พบรหัสพนักงานนี้');
    const def=(await sb.from('task_defs').select('*').eq('id',task_def_id).maybeSingle()).data; if(!def) throw new Error('ไม่พบงานนี้');
    const {workDate:today,group:shift,branch}=await _shiftCtx(emp);
    _assertHasShift(shift);
    await _assertShiftStarted(shift, today, emp);
    await _assertPrevShiftDone(branch, shift, today);
    await _assertNoOverdueFix(branch, today, shift);   // ★ มีงานตีกลับค้างข้ามวัน → ผลัดนี้ทำงานต่อไม่ได้
    const existing=await _findAsg(branch,today,shift,task_def_id);
    _assertNotDone(existing);   // ★ งานที่ส่ง/ตรวจผ่านแล้ว ดึงมาทับไม่ได้ — กันรูปหลักฐานหาย
    const base={ emp_id:emp.emp_id, emp_name:emp.nickname||emp.name, status:'todo', photos:null, photo_url:null, emp_note:null, submitted_at:null, reviewer:null, review_note:null, reviewed_at:null };
    if(existing){ const {error}=await sb.from('task_assignments').update(base).eq('id',existing.id); if(error) throw error; }
    else { const {error}=await sb.from('task_assignments').insert(Object.assign({ work_date:today, branch_id:branch||null, shift_id:shift, task_def_id, title:def.title, require_photo:(def.min_photos||0)>0 }, base)); if(error) throw error; }
    return { ok:true };
  }
  // ★ 15 ก.ย. 69 — ร่างรูปแบบข้ามเครื่อง
  //   เดิม: ถ่ายแล้วเก็บเป็น data URL ใน IndexedDB ของเครื่องนั้น → เปิดอีกเครื่องไม่เห็น
  //   ใหม่: อัปโหลดขึ้น storage ทันทีที่ถ่าย แล้วเก็บ URL ไว้ที่ใบงาน (draft_photos)
  async function _draftRow(id){
    const row=(await sb.from('task_assignments').select('id,branch_id,status,emp_id,emp_name,draft_photos').eq('id',id).maybeSingle()).data;
    if(!row) throw new Error('ไม่พบงานนี้');
    return row;
  }
  async function taskDraftPush({ empId, id, photo }){
    const emp=await lookupEmployee(empId); if(!emp) throw new Error('ไม่พบรหัสพนักงานนี้');
    if(!photo) throw new Error('ไม่มีรูป');
    const row=await _draftRow(id);
    if(row.status==='approved') throw new Error('งานนี้ตรวจผ่านแล้ว แนบรูปเพิ่มไม่ได้');
    const cur=Array.isArray(row.draft_photos)?row.draft_photos.slice():[];
    if(cur.length>=20) throw new Error('แนบรูปได้สูงสุด 20 รูปต่อ 1 งาน');
    const url=(typeof photo==='string' && /^https?:/i.test(photo))
      ? photo
      : await uploadPhoto('employee-docs','task/'+(row.branch_id||'x')+'_'+id+'_'+Date.now()+'_'+cur.length+'.jpg', photo);
    cur.push(url);
    const { error }=await sb.from('task_assignments')
      .update({ draft_photos:cur, draft_by:emp.emp_id, draft_at:new Date().toISOString() }).eq('id',id);
    if(error) throw error;
    return { ok:true, url, photos:cur };
  }
  async function taskDraftDrop({ empId, id, url }){
    const emp=await lookupEmployee(empId); if(!emp) throw new Error('ไม่พบรหัสพนักงานนี้');
    const row=await _draftRow(id);
    const cur=(Array.isArray(row.draft_photos)?row.draft_photos:[]).filter(u=>u!==url);
    const { error }=await sb.from('task_assignments')
      .update({ draft_photos:cur.length?cur:null, draft_by:emp.emp_id, draft_at:new Date().toISOString() }).eq('id',id);
    if(error) throw error;
    return { ok:true, photos:cur };
  }
  async function taskDraftNote({ empId, id, note }){
    const emp=await lookupEmployee(empId); if(!emp) throw new Error('ไม่พบรหัสพนักงานนี้');
    const { error }=await sb.from('task_assignments')
      .update({ draft_note:String(note||'').slice(0,500), draft_by:emp.emp_id, draft_at:new Date().toISOString() }).eq('id',id);
    if(error) throw error;
    return { ok:true };
  }

  async function submitTaskMulti({ id, empId, photos, note }){
    const row=(await sb.from('task_assignments').select('*').eq('id',id).maybeSingle()).data; if(!row) throw new Error('ไม่พบงานนี้');
    // งานที่ ผจก.ตีกลับให้ "ผู้ตรวจของผลัดถัดไป" แก้ → คนแก้ไม่ได้อยู่กะเดียวกับงานเดิม จึงไม่ต้องเช็กว่ากะเริ่มหรือยัง
    // ★ 16 ก.ย. 69 — แยก 2 เรื่องออกจากกัน
    //   isFix     = กำลังส่งงานที่ถูกตีกลับ (ใครตีก็ตาม) → ต้องส่งได้เสมอ ไม่งั้นปลดล็อกไม่ได้
    //               (เดิมเช็ก fix_emp ด้วย — งานที่ HR ตีกลับไม่มี fix_emp จึงโดนกำแพงตัวเอง)
    //   isMgrFix  = ผจก./HR เป็นคนตีกลับ → แก้แล้วต้องเข้าคิวให้ ผจก. ตรวจซ้ำ
    //               (งานที่ผลัดถัดไปตีกลับเอง ส่งใหม่แล้วไปตามคิวปกติ ไม่ต้องดันเข้า ผจก.)
    const isFix = !!(!row.fix_done_at && row.status==='sent_back');
    const isMgrFix = isFix && !!(row.fix_emp || row.fix_assigned_at || row.mgr_result==='sent_back');
    const _subEmp = empId ? await lookupEmployee(empId) : null;
    // ★ งานที่กำลัง "แก้" ต้องส่งได้เสมอ ไม่งั้นจะปลดล็อกไม่ได้เลย
    if(!isFix){
      await _assertShiftStarted(row.shift_id, row.work_date, _subEmp);
      if(_subEmp){ const _c=await _shiftCtx(_subEmp); await _assertNoOverdueFix(_c.branch, _c.workDate, _c.group); }
    }
    const def=(await sb.from('task_defs').select('min_photos,mgr_review,need_review,mgr_owner').eq('id',row.task_def_id).maybeSingle()).data;
    const minP=def?(def.min_photos||0):0;
    // needs_mgr = งานติ๊ก "ผจก.ตรวจ" และกะนั้นเป็นกะที่ ผจก.ตรวจ (บางกะ เช่นดึก ไม่อยู่ในเวลา ผจก.)
    let shiftMgr=true;
    // ★ 15 ก.ย. 69 — งานที่ติ้ก "ผจก.รับผิดชอบ" เข้าคิวตรวจเสมอ ไม่ต้องดูค่าของกะ
    //   (mgr_review ระดับกะ มีไว้คุมว่า ผจก. ตรวจงาน "พนักงาน" ในกะนั้นไหม คนละเรื่องกัน
    //    กะเช้า/บ่ายตั้งปิดไว้ ทำให้งาน ผจก. ทั้งหมดผ่านโดยไม่มีใครตรวจมาตลอด)
    if(def && def.mgr_review && !def.mgr_owner && row.shift_id){ const sh=(await sb.from('shifts').select('mgr_review').eq('shift_id',row.shift_id).maybeSingle()).data; shiftMgr = !sh || sh.mgr_review!==false; }
    const wantMgr = !!(def && def.mgr_review && shiftMgr);
    const urls=[];
    // photos อาจมีทั้ง "รูปเดิม" (http URL — เก็บไว้ตามเดิม) และ "รูปใหม่" (data URL — อัปโหลด)
    // → แก้ไขงานที่ส่งแล้วได้เรื่อย ๆ: เพิ่ม/ลบรูป โดยรูปเดิมนับรวมกับขั้นต่ำ ไม่ต้องถ่ายใหม่ทั้งหมด
    for(const p of (photos||[])){
      if(!p) continue;
      if(typeof p==='string' && /^https?:/i.test(p)) urls.push(p);
      else urls.push(await uploadPhoto('employee-docs','task/'+(row.branch_id||'x')+'_'+id+'_'+Date.now()+'_'+urls.length+'.jpg', p));
    }
    if(urls.length < minP) throw new Error('งานนี้ต้องแนบรูปอย่างน้อย '+minP+' รูป');
    // งานที่ตั้งค่าไว้ว่า "ไม่ต้องให้ผลัดถัดไปตรวจ" → ส่งแล้วผ่านเลย (ผจก. ยังตรวจได้ถ้าติ๊ก ผจก.ตรวจ)
    const skipReview = !!(def && def.need_review === false);
    const upd = skipReview
      ? { status:'approved', emp_note:note||null, submitted_at:new Date().toISOString(),
          reviewer:'ไม่ต้องตรวจ (ตั้งค่าไว้)', review_note:null, reviewed_at:new Date().toISOString(), needs_mgr: wantMgr }
      : { status:'submitted', emp_note:note||null, submitted_at:new Date().toISOString(),
          reviewer:null, review_note:null, reviewed_at:null, needs_mgr: wantMgr };
    // ★ ไม่แนบรูปมา = ไม่แตะรูปเดิม (เดิมเขียน null ทับ ทำให้รูปหลักฐานหายถาวร)
    if(urls.length){ upd.photos = urls; upd.photo_url = urls[0]; }
    // ★ ส่งงานแล้ว → ล้างร่าง (รูปถูกย้ายไปอยู่ใน photos แล้ว)
    upd.draft_photos=null; upd.draft_note=null; upd.draft_by=null; upd.draft_at=null;
    if(isFix){
      // เก็บ "รูปก่อนแก้ไข" เป็นประวัติ (ก่อนเขียนทับด้วยชุดใหม่) — โชว์ในรายงานรับส่งผลัด
      const snap=Array.isArray(row.photos)?row.photos:(row.photo_url?[row.photo_url]:[]);
      if(snap.length){ const hist=Array.isArray(row.prev_photos)?row.prev_photos.slice():[]; hist.push({ at: row.submitted_at||null, reviewer: row.reviewer||null, review_note: row.review_note||null, photos: snap }); upd.prev_photos=hist.slice(-5); }
      // ส่งงานที่แก้แล้ว → ปิดงานแก้ + ล้างผลตรวจของ ผจก. เพื่อให้ ผจก.ตรวจซ้ำอีกรอบ
      upd.fix_done_at=new Date().toISOString();
      if(isMgrFix){
        upd.mgr_checked_at=null; upd.mgr_checked_by=null; upd.mgr_result=null;
        upd.needs_mgr=true;
      }
    }
    const {error}=await sb.from('task_assignments').update(upd).eq('id',id); if(error) throw error;
    try{
      const who=await lookupEmployee(empId);
      await sb.from('task_flow_log').insert({ task_id:id, branch_id:row.branch_id||null, work_date:row.work_date||null,
        event: isFix?'fix_submit':'submit', actor_emp: empId||null, actor_name: who?(who.nickname||who.name):null,
        actor_role:'emp', shift_id: row.shift_id||null, note: note||null });
    }catch(e){}
    _staffDoneCheck(row.branch_id, row.shift_id);   // เช็ก "งานในกะครบทุกงาน" → แจ้งกลุ่มพนักงาน
    return { ok:true, fix:isFix };
  }

  // เมนู 3: ตรวจผลัดก่อนหน้า (เฉพาะหัวหน้าผลัดถัดไป)
  async function getPrevShiftReview(empId){
    const emp=await lookupEmployee(empId); if(!emp) throw new Error('ไม่พบรหัสพนักงานนี้');
    const {workDate:today,group:curGroup,branch}=await _shiftCtx(emp);
    const pv=await _prevMainGroup(curGroup, today);   // อิง work_date ของกะที่ทำ (รองรับกะดึกข้ามคืน)
    const lead=(await sb.from('shift_leads').select('emp_id').eq('work_date',today).eq('branch_id',branch||'').eq('shift_id',curGroup).maybeSingle()).data;
    // ★ 5 ธ.ค. 69 — หัวหน้าผลัดของผลัดหลัก หรือตำแหน่งที่ติ๊ก "ตรวจงาน" ไว้ (emp_positions)
    let _posReview=false;
    try{ const c=await _posCan(emp.position, 'review_task'); _posReview=(c===true); }catch(e){}
    const canReview=(!!(lead&&lead.emp_id===emp.emp_id) || _posReview)&&pv.isMain;
    let all=[];
    if(pv.group) all=(await sb.from('task_assignments').select('*').eq('branch_id',branch||'').eq('work_date',pv.date).eq('shift_id',pv.group).order('id')).data||[];
    // แยกงานที่ "ต้องให้ผลัดถัดไปตรวจ" ออกจากงานที่ตั้งค่าไว้ว่าไม่ต้องตรวจ
    let needMap={};
    const dids=[...new Set(all.map(a=>a.task_def_id).filter(Boolean))];
    if(dids.length){ const {data:df}=await sb.from('task_defs').select('id,need_review').in('id',dids);
      (df||[]).forEach(d=>{ needMap[d.id]= d.need_review!==false; }); }
    // ★ งานที่ปิดเพราะทำไม่ได้ (มีเหตุผลกำกับ) ไม่ต้องให้ผลัดถัดไปไล่กดตรวจ
    const mustReview = a => (String(a.status||'')!=='closed') && ((a.task_def_id==null) ? true : (needMap[a.task_def_id]!==false));
    const tasks = all.filter(mustReview);
    const noreview = all.filter(a=>!mustReview(a));
    return { emp, curShift:curGroup, cur_name:await _shiftName(curGroup), prev_shift: pv.group, prev_name: pv.group?(await _shiftName(pv.group)):'-', prev_date: pv.date, isMain:pv.isMain, canReview, tasks, noreview, all_count: all.length };
  }
  async function reviewPrevTask({ reviewerId, id, status, note, markup }){
    const emp=await lookupEmployee(reviewerId); if(!emp) throw new Error('ไม่พบรหัสพนักงานนี้');
    const {workDate:today,group:curGroup,branch}=await _shiftCtx(emp);
    const lead=(await sb.from('shift_leads').select('emp_id').eq('work_date',today).eq('branch_id',branch||'').eq('shift_id',curGroup).maybeSingle()).data;
    let _posReview=false;
    try{ const c=await _posCan(emp.position, 'review_task'); _posReview=(c===true); }catch(e){}
    if(!(lead && lead.emp_id===emp.emp_id) && !_posReview)
      throw new Error('ตรวจได้เฉพาะหัวหน้าผลัด หรือตำแหน่งที่ตั้งสิทธิ์ "ตรวจงาน" ไว้');
    const task=(await sb.from('task_assignments').select('shift_id,work_date,sent_back_count').eq('id',id).maybeSingle()).data; if(!task) throw new Error('ไม่พบงานนี้');
    const pv=await _prevMainGroup(curGroup, today);   // อิง work_date ของกะที่ทำ (รองรับกะดึกข้ามคืน)
    if(!pv.group || task.shift_id!==pv.group || String(task.work_date)!==pv.date) throw new Error('ตรวจได้เฉพาะงานของผลัดก่อนหน้าเท่านั้น');
    const upd={ status: status==='approved'?'approved':'sent_back', reviewer: emp.nickname||emp.name, review_note:note||null, reviewed_at:new Date().toISOString() };
    if(status!=='approved') upd.sent_back_count=(task.sent_back_count||0)+1;
    // เก็บร่องรอย "ผลัดไหนตรวจ" — ถ้า ผจก.มาตรวจซ้ำแล้วไม่ผ่าน คนแก้จะเป็นผู้ตรวจคนนี้ (เพราะรับรองงานไปแล้ว)
    upd.checked_by_emp=emp.emp_id; upd.checked_by_name=emp.nickname||emp.name;
    upd.checked_by_shift=curGroup; upd.checked_at=new Date().toISOString();
    // รูปที่หัวหน้าผลัดวาดชี้จุด (data URL) → อัปโหลดเก็บเป็น review_markup
    // ★ 4 ธ.ค. 69 — เดิมเก็บเฉพาะตอนตีกลับ · ตรวจผ่านแล้วแต่อยากฝากจุดที่ต้องปรับไว้ให้รอบหน้า ก็เก็บได้แล้ว
    if(Array.isArray(markup) && markup.length){
      const urls=[];
      for(const m of markup){ if(typeof m==='string'&&m.startsWith('data:')){ try{ urls.push(await uploadPhoto('employee-docs','markup/'+id+'_'+Date.now()+'_'+urls.length+'.jpg', m)); }catch(e){} } else if(typeof m==='string'&&m){ urls.push(m); } }
      upd.review_markup=urls.length?urls:null;
    }
    const {error}=await sb.from('task_assignments').update(upd).eq('id',id); if(error) throw error;
    try{ await sb.from('task_flow_log').insert({ task_id:id, branch_id:branch||null, work_date:task.work_date||null,
      event: status==='approved'?'shift_approve':'shift_reject', actor_emp:emp.emp_id, actor_name:emp.nickname||emp.name,
      actor_role:'leader', shift_id:curGroup,
      note: (status==='approved' && (note || (Array.isArray(markup)&&markup.length))) ? ('ผ่าน · ฝากจุดที่ต้องปรับ' + (note?(' — '+note):'')) : (note||null) }); }catch(e){}
    return { ok:true };
  }

  // ---------- งานที่ ผจก.ตีกลับมาให้ "ฉัน" แก้ (อาจเป็นงานที่ฉันเป็นคนตรวจผ่าน ไม่ใช่คนส่ง) ----------
  async function getMyFixTasks(empId){
    const emp=await lookupEmployee(empId); if(!emp) throw new Error('ไม่พบรหัสพนักงานนี้');
    // ★ 16 ก.ย. 69 — งานเก่าที่ HR ตีกลับก่อนแก้บั๊ก จะไม่มี fix_emp
    //   ต้องเหมาเอา "คนส่งงานเดิม" มาเป็นคนแก้ ไม่งั้นกล่องงานแก้จะว่าง และผลัดจะปลดล็อกไม่ได้
    const { data } = await sb.from('task_assignments').select('*')
      .or('fix_emp.eq.' + emp.emp_id + ',and(fix_emp.is.null,emp_id.eq.' + emp.emp_id + ')')
      .eq('status','sent_back').is('fix_done_at', null)
      .order('work_date',{ascending:false}).limit(50);
    const rows=data||[];
    const shIds=[...new Set(rows.map(r=>r.shift_id).concat(rows.map(r=>r.fix_shift_id)).filter(Boolean))];
    let shName={};
    if(shIds.length){ const {data:sh}=await sb.from('shifts').select('shift_id,name').in('shift_id',shIds); (sh||[]).forEach(s=>{ shName[s.shift_id]=s.name||s.shift_id; }); }
    // จำนวนรูปขั้นต่ำของงานนั้น (หน้าเว็บจะได้เตือนก่อนกดส่ง แทนที่จะโดนเด้งตอนส่ง)
    const defIds=[...new Set(rows.map(r=>r.task_def_id).filter(Boolean))];
    let minP={};
    if(defIds.length){ const {data:df}=await sb.from('task_defs').select('id,min_photos').in('id',defIds); (df||[]).forEach(d=>{ minP[d.id]=d.min_photos||0; }); }
    return { emp, rows: rows.map(r=>({
      ...r,
      shift_name: shName[r.shift_id]||r.shift_id||'',
      fix_shift_name: shName[r.fix_shift_id]||r.fix_shift_id||'',
      min_photos: minP[r.task_def_id]||0,
      i_was_checker: r.checked_by_emp===emp.emp_id && r.emp_id!==emp.emp_id,   // ฉันเป็นคนตรวจผ่าน → ฉันต้องแก้
    })) };
  }

  // รายงานรับส่งผลัด (พนักงานดูสาขาตัวเอง)
  async function getHandoverReport({ empId, date }){
    const emp=await lookupEmployee(empId); if(!emp) throw new Error('ไม่พบรหัสพนักงานนี้');
    const d=date||bangkokDate();
    // ★ 4 ธ.ค. 69 — ดึงหัวหน้าผลัด + เวลากดส่งผลัดมาด้วย เพื่อให้รายงานบอกได้ว่า "วันนี้แต่ละกะทำอะไรไปแล้ว"
    const [asgR, shR, subR, ldR] = await Promise.all([
      sb.from('task_assignments').select('*').eq('branch_id',emp.branch_id||'').eq('work_date',d).order('shift_id').order('id'),
      sb.from('shifts').select('shift_id,name,start_time').order('start_time'),
      sb.from('shift_submits').select('*').eq('branch_id',emp.branch_id||'').eq('work_date',d),
      sb.from('shift_leads').select('shift_id,emp_id,emp_name').eq('branch_id',emp.branch_id||'').eq('work_date',d),
    ]);
    return { emp, date:d, shifts: shR.data||[], rows: asgR.data||[],
      submits: subR.data||[], leads: ldR.data||[] };
  }

  // ---------- SPECIAL TASKS (งานพิเศษจาก HR — แสดงในหน้า "งานของฉัน") ----------
  async function getSpecialTasks(empId){
    const emp=await lookupEmployee(empId); if(!emp) throw new Error('ไม่พบรหัสพนักงานนี้');
    const { data: asg } = await sb.from('special_task_assignees').select('*').eq('emp_id', empId).order('id', { ascending:false });
    if(!asg || !asg.length) return { emp, rows:[] };
    const ids=[...new Set(asg.map(a=>a.task_id))];
    const { data: tasks } = await sb.from('special_tasks').select('*').in('id', ids);
    const tById={}; (tasks||[]).forEach(t=>{ tById[t.id]=t; });
    const all = asg.filter(a=>{ const t=tById[a.task_id]; return t && t.active!==false; }).map(a=>{
      const t=tById[a.task_id];
      return {
        id:a.id, task_id:a.task_id, title:t.title, detail:t.detail, deadline:t.deadline,
        hr_photos:t.hr_photos||[], hr_note:t.hr_note,
        status:a.status, photos:a.photos||[], emp_note:a.emp_note,
        review_note:a.review_note, review_markup:a.review_markup||null, reviewer:a.reviewer,
        submitted_at:a.submitted_at, reviewed_at:a.reviewed_at||null,
      };
    });
    // ★ งานที่ "ตรวจผ่านแล้ว" ต้องหายจากหน้างานของพนักงาน (เดิมค้างอยู่ตลอด)
    //   เหลือไว้เฉพาะที่เพิ่งผ่านภายในวันนี้ ในรายการแยก (แสดงเป็นบรรทัดสั้น ๆ ให้รู้ว่าผ่านแล้ว)
    const today = bangkokDate();
    const isToday = ts => !!ts && String(ts).slice(0,10) === today;
    const rows = all.filter(a => a.status !== 'approved');
    const done_today = all.filter(a => a.status === 'approved' && isToday(a.reviewed_at));
    return { emp, rows, done_today, done_count: all.filter(a=>a.status==='approved').length };
  }
  async function submitSpecialTask({ assignee_id, empId, photos, note }){
    const emp=await lookupEmployee(empId); if(!emp) throw new Error('ไม่พบรหัสพนักงานนี้');
    const a=(await sb.from('special_task_assignees').select('id,emp_id,task_id,status').eq('id',assignee_id).maybeSingle()).data;
    if(!a) throw new Error('ไม่พบงานนี้');
    if(a.emp_id!==empId) throw new Error('ไม่ใช่งานของคุณ');
    const urls=[];
    for(const p of (photos||[])){ if(p) urls.push(await uploadPhoto('employee-docs','special/'+(emp.branch_id||'x')+'_'+a.task_id+'_'+empId+'_'+Date.now()+'_'+urls.length+'.jpg', p)); }
    const upd={ status:'submitted', emp_note:note||null, submitted_at:new Date().toISOString(), reviewer:null, review_note:null, review_markup:null, reviewed_at:null, submit_notified:false };
    if(urls.length){ upd.photos=urls; }
    const {error}=await sb.from('special_task_assignees').update(upd).eq('id',assignee_id); if(error) throw error;
    return { ok:true };
  }

  // ---------- งานที่ ผจก. มอบหมายให้พนักงาน (mgr_tasks.assignee_emp) ----------
  async function getMyMgrTasks(empId){
    const emp=await lookupEmployee(empId); if(!emp) throw new Error('ไม่พบรหัสพนักงานนี้');
    const { data } = await sb.from('mgr_tasks').select('*')
      .eq('assignee_emp', empId).neq('status','done')
      .order('updated_at',{ ascending:false }).limit(60);
    const rows=(data||[]).map(t=>({
      id:t.id, title:t.title, detail:t.detail||'', priority:t.priority||'normal',
      due_date:t.due_date, status:t.status, hr_photos:t.hr_photos||[],
      emp_photos:t.emp_photos||[], emp_note:t.emp_note||'', emp_submitted_at:t.emp_submitted_at||null,
    }));
    return { emp, rows };
  }
  async function submitMgrTaskByEmp({ task_id, empId, photos, note }){
    const emp=await lookupEmployee(empId); if(!emp) throw new Error('ไม่พบรหัสพนักงานนี้');
    const t=(await sb.from('mgr_tasks').select('id,assignee_emp,status,branch_id').eq('id',task_id).maybeSingle()).data;
    if(!t) throw new Error('ไม่พบงานนี้');
    if(t.assignee_emp!==empId) throw new Error('งานนี้ไม่ได้มอบหมายให้คุณ');
    const msg=(note||'').trim();
    const urls=[];
    for(const p of (photos||[])){ if(p) urls.push(await uploadPhoto('employee-docs','mtask/emp/'+(t.branch_id||'x')+'_'+task_id+'_'+empId+'_'+Date.now()+'_'+urls.length+'.jpg', p)); }
    if(!urls.length && !msg) throw new Error('กรุณาแนบรูปหรือพิมพ์หมายเหตุ');
    // 1) เข้าไทม์ไลน์งาน ผจก. (role='emp') → ผจก./HR เห็นแบบเรียลไทม์
    const who=emp.nickname||emp.name||('พนง.'+empId);
    const { error:eF }=await sb.from('mgr_task_feed').insert({
      task_id, role:'emp', sender_name:who,
      message: msg||('พนักงานส่งความคืบหน้า'+(urls.length?(' · '+urls.length+' รูป'):'')),
      photos: urls.length?urls:null, kind:'progress',
    });
    if(eF) throw eF;
    // 2) อัปเดตงาน: เก็บชุดล่าสุด + ดันสถานะเป็น review ถ้ายังไม่ถึง
    const upd={ emp_submitted_at:new Date().toISOString(), emp_note:msg||null, updated_at:new Date().toISOString() };
    if(urls.length) upd.emp_photos=urls;
    if(t.status==='todo'||t.status==='doing') upd.status='review';
    const { error:eT }=await sb.from('mgr_tasks').update(upd).eq('id',task_id);
    if(eT) throw eT;
    return { ok:true };
  }

  // ---------- ผู้คุมผลัด + รับสินค้า (Goods Receiving) ----------
  async function getWarehouses(){
    const { data } = await sb.from('warehouses').select('*').eq('active',true).order('sort').order('id');
    return { rows: data||[] };
  }
  async function getShiftController(empId){
    const emp=await lookupEmployee(empId); if(!emp) throw new Error('ไม่พบรหัสพนักงานนี้');
    const {workDate,branch}=await _shiftCtx(emp);
    const ctrl=(await sb.from('shift_controllers').select('*').eq('branch_id',branch||'').eq('work_date',workDate).maybeSingle()).data;
    return { emp, branch, work_date:workDate, controller:ctrl||null, is_me: !!(ctrl&&ctrl.emp_id===emp.emp_id) };
  }
  async function claimShiftController({empId}){
    const emp=await lookupEmployee(empId); if(!emp) throw new Error('ไม่พบรหัสพนักงานนี้');
    const {workDate,branch}=await _shiftCtx(emp);
    if(!branch) throw new Error('ยังไม่มีข้อมูลสาขา/กะของคุณวันนี้ จึงกดรับผู้คุมผลัดไม่ได้');
    const cur=(await sb.from('shift_controllers').select('*').eq('branch_id',branch).eq('work_date',workDate).maybeSingle()).data;
    if(cur){ if(cur.emp_id===emp.emp_id) return { ok:true, already:true }; throw new Error('วันนี้ '+(cur.emp_name||cur.emp_id)+' เป็นผู้คุมผลัดของสาขานี้แล้ว'); }
    const { error }=await sb.from('shift_controllers').insert({ branch_id:branch, work_date:workDate, emp_id:emp.emp_id, emp_name:emp.nickname||emp.name });
    if(error){ if(String(error.message||'').toLowerCase().includes('duplicate')) throw new Error('เพิ่งมีคนกดรับเป็นผู้คุมผลัดไปแล้ว'); throw error; }
    return { ok:true };
  }
  async function releaseShiftController({empId}){
    const emp=await lookupEmployee(empId); if(!emp) throw new Error('ไม่พบรหัสพนักงานนี้');
    const {workDate,branch}=await _shiftCtx(emp);
    const cur=(await sb.from('shift_controllers').select('emp_id').eq('branch_id',branch||'').eq('work_date',workDate).maybeSingle()).data;
    if(!cur) return { ok:true };
    if(cur.emp_id!==emp.emp_id) throw new Error('เฉพาะผู้คุมผลัดปัจจุบันเท่านั้นที่ปล่อยสิทธิ์ได้');
    const { error }=await sb.from('shift_controllers').delete().eq('branch_id',branch).eq('work_date',workDate); if(error) throw error;
    return { ok:true };
  }
  // ยอดคงค้างต่อคลัง ณ "ก่อน" วันที่กำหนด
  // ★ 15 พ.ย. 69 — เดิมคิดจากยอดตั้งต้น + Σ(ลังเข้า − ลังคืน) อย่างเดียว ปรับยอดไม่ได้เลย
  //   ใหม่: ถ้ามี "ใบนับลัง" ก่อนหน้านั้น ให้เริ่มนับจากจำนวนที่นับได้จริงในใบล่าสุดแทนยอดตั้งต้น
  //   (ต้องตรงกับฟังก์ชัน recalc_goods_chain ใน supabase/goods_crate_count.sql)
  async function _whOutstanding(branch, warehouseId, beforeDate){
    const [rcp, op, cnt] = await Promise.all([
      sb.from('goods_receipts').select('crates_in,crates_return,work_date').eq('branch_id',branch||'').eq('warehouse_id',warehouseId).lt('work_date',beforeDate),
      sb.from('goods_opening').select('opening').eq('branch_id',branch||'').eq('warehouse_id',warehouseId).maybeSingle(),
      sb.from('goods_crate_counts').select('counted,count_date').eq('branch_id',branch||'').eq('warehouse_id',warehouseId)
        .lt('count_date',beforeDate).order('count_date',{ascending:false}).limit(1),
    ]);
    const last=(cnt&&cnt.data&&cnt.data[0])||null;
    let bal = last ? (last.counted||0) : ((op.data&&op.data.opening)||0);
    (rcp.data||[]).forEach(r=>{
      if(last && String(r.work_date) <= String(last.count_date)) return;   // ก่อน/วันเดียวกับที่นับ นับรวมไปแล้ว
      bal += (r.crates_in||0) - (r.crates_return||0);
    });
    return bal;
  }
  // ยอดคงค้าง ณ "สิ้นวัน" ที่กำหนด — ใช้ตอนนับลัง (รวมใบรับสินค้าของวันนั้นด้วย)
  async function _whBalanceEndOf(branch, warehouseId, date){
    const base=await _whOutstanding(branch, warehouseId, date);
    const { data }=await sb.from('goods_receipts').select('crates_in,crates_return')
      .eq('branch_id',branch||'').eq('warehouse_id',warehouseId).eq('work_date',date);
    let bal=base; (data||[]).forEach(r=>{ bal += (r.crates_in||0) - (r.crates_return||0); });
    return bal;
  }
  // ★ 15 ก.ย. 69 — งานรับสินค้าเข้าโฟลว์งานในผลัด
  //   สิทธิ์บันทึก = คนที่ได้รับมอบงานรับสินค้าในผลัดนั้น / หัวหน้าผลัด / ผจก.
  //   (เดิมบังคับเฉพาะ ผู้คุมผลัด ซึ่งมีได้คนเดียว/สาขา/วัน ชนกับงานรายผลัด)
  async function _goodsDef(branch, workDate, shift){
    const defs = await _taskDefsFor(branch, workDate, shift);
    return (defs||[]).find(d => String(d.link_kind||'') === 'รับสินค้า') || null;
  }
  // ผลัดหลักที่อยู่ใน "วงจรงานผลัด" จริง (ตัดกะ ผจก. / Delivery ที่ไม่ต้องรอส่งผลัดออก)
  async function _cycleShifts(){
    const { data }=await sb.from('shifts').select('shift_id,name,start_time,end_time,main_shift,checkout_lock').order('start_time');
    return (data||[]).filter(s=>s.main_shift && String(s.main_shift)===String(s.shift_id) && s.checkout_lock!==false);
  }
  // ผลัดที่ครอบเวลาตอนนี้ (เวลาไทย) — ใช้เดาให้ ผจก. ว่ากำลังทำแทนผลัดไหน
  function _shiftNow(list){
    const now=new Date(Date.now()+7*3600000);
    const mins=now.getUTCHours()*60+now.getUTCMinutes();
    const m=t=>{ const q=String(t||'').match(/(\d{1,2}):(\d{2})/); return q?(+q[1]*60 + +q[2]):null; };
    for(const s of list){
      const a=m(s.start_time), b=m(s.end_time); if(a==null||b==null) continue;
      if(b>a ? (mins>=a && mins<b) : (mins>=a || mins<b)) return s.shift_id;   // รองรับกะข้ามเที่ยงคืน
    }
    return (list[0]||{}).shift_id||'';
  }

  // ★ 15 พ.ย. 69 — กะ ผจก. (MNG) ไม่ได้อยู่ในวงจรงานผลัด งานรับสินค้าจึงไม่เคยผูกกับกะนี้
  //   เดิม ผจก. เปิดหน้ารับสินค้าแล้วเจอ "กะนี้ไม่มีงานรับสินค้าในรายการงาน" เข้าใช้ไม่ได้เลย
  //   ใหม่: ถ้ากะตัวเองไม่มีงานนี้ ให้ ผจก. ทำแทนผลัดที่มีงาน โดยเลือกผลัดได้
  async function _goodsCtx(empId, shiftOverride){
    const emp=await lookupEmployee(empId); if(!emp) throw new Error('ไม่พบรหัสพนักงานนี้');
    const {workDate,branch,group:ownShift}=await _shiftCtx(emp);
    let shift=ownShift;
    let def = (branch && shift) ? await _goodsDef(branch, workDate, shift) : null;
    let altShifts=[], actingFor=null;
    if(emp.is_manager && branch){
      const cyc=await _cycleShifts();
      for(const s of cyc){
        if(String(s.shift_id)===String(ownShift)) continue;
        if(await _goodsDef(branch, workDate, s.shift_id)) altShifts.push({ shift_id:s.shift_id, name:s.name });
      }
      const want = (shiftOverride && altShifts.some(s=>String(s.shift_id)===String(shiftOverride))) ? String(shiftOverride) : null;
      if(want || !def){
        const pick = want || (altShifts.length ? _shiftNow(cyc.filter(s=>altShifts.some(a=>a.shift_id===s.shift_id))) : '');
        if(pick){
          const d=await _goodsDef(branch, workDate, pick);
          if(d){ shift=pick; def=d; actingFor=(altShifts.find(s=>String(s.shift_id)===String(pick))||{}).name||pick; }
        }
      }
    }
    let asg = null;
    if(def) asg = await _findAsg(branch, workDate, shift, def.id);
    const lead=(await sb.from('shift_leads').select('emp_id,emp_name').eq('work_date',workDate).eq('branch_id',branch||'').eq('shift_id',shift||'').maybeSingle()).data;
    const isLead = !!(lead && lead.emp_id === emp.emp_id);
    const isMine = !!(asg && asg.emp_id === emp.emp_id);
    return { emp, branch, workDate, shift, own_shift:ownShift, def, asg, lead, isLead,
      alt_shifts:altShifts, acting_for:actingFor,
      canEdit: !!(def && (isMine || isLead || emp.is_manager)) };
  }
  // ===== ตารางอ้างอิง QSS Standard (อ่านอย่างเดียว) =====
  const _QSS_CACHE = {};
  async function qssRef({ table_no, shift }){
    const t = Number(table_no||0);
    if(!t) return { table_no:0, shift:shift||'', groups:[], total:0 };
    if(!_QSS_CACHE[t]){
      const { data, error } = await sb.from('qss_ref').select('*').eq('table_no', t).order('sort');
      if(error) throw error;
      _QSS_CACHE[t] = data || [];
    }
    const all = _QSS_CACHE[t];
    const sh = String(shift||'').toUpperCase();
    const rows = sh ? all.filter(r => (r.shifts||[]).indexOf(sh) >= 0) : all.slice();
    // จัดกลุ่มตาม section แล้วตาม grp เพื่อให้หน้าเว็บวาดได้เลย
    const order = [], byKey = {};
    rows.forEach(function(r){
      const k = String(r.section||'') + '||' + String(r.grp||'');
      if(!byKey[k]){ byKey[k] = { section:r.section||'', section_label:r.section_label||'', grp:r.grp||'', items:[] }; order.push(k); }
      byKey[k].items.push({ code:r.code||'', name:r.name||'', roles:r.roles||'', freq:r.freq||'', cycle:r.cycle||'', note:r.note||'' });
    });
    return { table_no:t, shift:sh, total:rows.length, all_total:all.length, groups:order.map(function(k){ return byKey[k]; }) };
  }
  async function getGoodsReceiving(empId, shiftOverride){
    const c = await _goodsCtx(empId, shiftOverride);
    const { emp, branch, workDate, shift } = c;
    const [whR, todayR]=await Promise.all([
      sb.from('warehouses').select('*').eq('active',true).order('sort').order('id'),
      sb.from('goods_receipts').select('*').eq('branch_id',branch||'').eq('work_date',workDate).order('submitted_at',{ascending:false}),
    ]);
    const warehouses=whR.data||[]; const all=todayR.data||[];
    const mine=all.filter(r => String(r.shift_id||'') === String(shift||''));
    const outstanding={};
    for(const w of warehouses){ outstanding[w.id]=await _whOutstanding(branch, w.id, workDate); }
    return { emp, branch, work_date:workDate, shift, warehouses, outstanding,
      today: mine.filter(r => !r.no_delivery),
      other_shifts: all.filter(r => String(r.shift_id||'') !== String(shift||'') && !r.no_delivery),
      no_delivery: mine.some(r => !!r.no_delivery),
      def_id: c.def ? c.def.id : null,
      own_shift: c.own_shift, alt_shifts: c.alt_shifts||[], acting_for: c.acting_for||null,
      is_manager: !!c.emp.is_manager,
      task_status: c.asg ? String(c.asg.status||'todo') : null,
      assignee: c.asg ? (c.asg.emp_name || c.asg.emp_id || '') : '',
      can_edit: c.canEdit, is_lead: c.isLead };
  }
  async function submitGoodsReceipt({ empId, id, warehouse_id, ref_no, crates_in, crates_return, in_photos, note, shift_id }){
    const emp=await lookupEmployee(empId); if(!emp) throw new Error('ไม่พบรหัสพนักงานนี้');
    // ★ 15 ก.ย. 69 — สิทธิ์มาจากงานที่ได้รับมอบในผลัด แทนกติกา "ผู้คุมผลัด 1 คน/สาขา/วัน"
    const _gc = await _goodsCtx(emp.emp_id, shift_id);
    const workDate=_gc.workDate, branch=_gc.branch;
    if(!_gc.def) throw new Error('กะนี้ไม่มีงานรับสินค้าในรายการงาน — แจ้งผู้จัดการเปิดงานนี้ใน "ตั้งค่ากะ" ก่อน');
    if(!_gc.canEdit) throw new Error('งานรับสินค้าผลัดนี้มอบให้ ' + (_gc.asg ? (_gc.asg.emp_name||_gc.asg.emp_id) : 'คนอื่น') + ' — ถ้าต้องการทำเอง ให้หัวหน้าผลัดมอบงานนี้ให้คุณก่อน');
    const _gShift = _gc.shift || null;
    if(!warehouse_id) throw new Error('เลือกคลังก่อน');
    const ref=String(ref_no||'').trim();
    if(!/^\d{6}$/.test(ref)) throw new Error('เลขรันต้องเป็นตัวเลข 6 หลัก');
    const wh=(await sb.from('warehouses').select('code,name').eq('id',warehouse_id).maybeSingle()).data;
    const cin=Math.max(0, parseInt(crates_in)||0);
    const cret=Math.max(0, parseInt(crates_return)||0);
    const expected=await _whOutstanding(branch, warehouse_id, workDate);
    const diff=cret - expected;
    const urls=[];
    for(const p of (in_photos||[])){ if(!p) continue; if(typeof p==='string'&&/^https?:/i.test(p)) urls.push(p); else urls.push(await uploadPhoto('employee-docs','goods/'+(branch||'x')+'_'+warehouse_id+'_'+Date.now()+'_'+urls.length+'.jpg', p)); }
    // ★ มีของเข้าจริงแล้ว → ล้างธง "ผลัดนี้ไม่มีสินค้าจัดส่ง" ที่เคยติ๊กไว้ (ถ้ามี)
    try{ await sb.from('goods_receipts').delete().eq('branch_id',branch||'').eq('work_date',workDate).eq('shift_id',_gShift||'').eq('no_delivery',true); }catch(e){}
    const row={ ref_no:ref, branch_id:branch, work_date:workDate, shift_id:_gShift, no_delivery:false, warehouse_id, warehouse_code:(wh&&wh.code)||null, warehouse_name:(wh&&wh.name)||null,
      crates_in:cin, crates_return:cret, return_expected:expected, diff, in_photos:urls.length?urls:null, note:(note||'').trim()||null,
      done_by:emp.emp_id, done_name:emp.nickname||emp.name, updated_at:new Date().toISOString(), line_notified:false };
    let rid=id;
    if(id){ const {error}=await sb.from('goods_receipts').update(row).eq('id',id); if(error) throw error; }
    else { const {data,error}=await sb.from('goods_receipts').insert(row).select('id').single(); if(error) throw error; rid=data&&data.id; }

    // ★ คำนวณ "ควรคืน/ส่วนต่าง" ใหม่ทั้งสายของสาขา×คลังนี้
    //   (กันตัวเลขเพี้ยนเป็นลูกโซ่เมื่อมีการแก้ใบย้อนหลัง หรือแก้ยอดตั้งต้น)
    try{ await sb.rpc('recalc_goods_chain', { p_branch: branch, p_wh: Number(warehouse_id) }); }catch(e){ console.warn('recalc_goods_chain', e); }

    // ยิง Flex เข้ากลุ่ม LINE ของสาขา (fire-and-forget · edge function กันซ้ำด้วย line_notified)
    try{ const base=String((window.SUPABASE_CONFIG||{}).url||'').replace(/\/$/,''); if(base&&rid) fetch(base+'/functions/v1/line-goods-notify',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:rid})}); }catch(e){}
    return { ok:true, id:rid };
  }

  // ============================================================
  // นับลังคงค้าง (ใบนับลัง)                               ★ 15 พ.ย. 69
  //   นับของจริงทุกสัปดาห์ แล้วตั้งยอดคงค้างใหม่ ณ วันที่นับ
  //   สิทธิ์: หัวหน้าผลัด หรือ ผจก. เท่านั้น
  // ============================================================
  async function _crateTypes(){
    try{
      const { data }=await sb.from('app_settings').select('value').eq('key','crate_types').maybeSingle();
      const list=String((data&&data.value)||'').split(',').map(s=>s.trim()).filter(Boolean);
      return list.length?list:['ลังแดง','ลังฟ้า','ลังนม','ลังผัก'];
    }catch(e){ return ['ลังแดง','ลังฟ้า','ลังนม','ลังผัก']; }
  }
  async function _crateCtx(empId){
    const emp=await lookupEmployee(empId); if(!emp) throw new Error('ไม่พบรหัสพนักงานนี้');
    const {workDate,branch,group:shift}=await _shiftCtx(emp);
    const lead=(await sb.from('shift_leads').select('emp_id,emp_name')
      .eq('work_date',workDate).eq('branch_id',branch||'').eq('shift_id',shift||'').maybeSingle()).data;
    const isLead=!!(lead && lead.emp_id===emp.emp_id);
    const isMgr=!!emp.is_manager;
    return { emp, branch, workDate, shift, lead, isLead, isMgr,
             canEdit:(isLead||isMgr), role:isMgr?'mgr':(isLead?'lead':'') };
  }

  // สถานะหน้าจอนับลัง: ทุกคลัง + ยอดระบบ ณ วันนี้ + ใบนับของวันนี้ (ถ้ามี) + ใบนับล่าสุด
  async function crateCountState(empId){
    const c=await _crateCtx(empId);
    const [whR, types]=await Promise.all([
      sb.from('warehouses').select('id,code,name,active').order('sort').order('id'),
      _crateTypes(),
    ]);
    const whs=(whR.data||[]).filter(w=>w.active!==false);
    const [todayR, lastR]=await Promise.all([
      sb.from('goods_crate_counts').select('*').eq('branch_id',c.branch||'').eq('count_date',c.workDate),
      sb.from('goods_crate_counts').select('warehouse_id,count_date,counted,diff')
        .eq('branch_id',c.branch||'').lt('count_date',c.workDate).order('count_date',{ascending:false}).limit(60),
    ]);
    const today={}; (todayR.data||[]).forEach(r=>{ today[r.warehouse_id]=r; });
    const last={}; (lastR.data||[]).forEach(r=>{ if(!last[r.warehouse_id]) last[r.warehouse_id]=r; });
    const rows=[];
    for(const w of whs){
      // expected = ยอดตามระบบ "ก่อนนับ" ของวันนี้ — ใช้วัดส่วนต่างเสมอ แม้นับซ้ำรอบสอง
      const expected=await _whBalanceEndOf(c.branch, w.id, c.workDate);
      const lc=last[w.id]||null;
      const t=today[w.id]||null;
      rows.push({ warehouse_id:w.id, code:w.code||'', name:w.name||('คลัง #'+w.id),
        expected,
        // current = ยอดคงค้างจริงตอนนี้ (ถ้านับวันนี้ไปแล้ว ยอดถูกตั้งใหม่เป็นจำนวนที่นับได้)
        current: t ? (t.counted||0) : expected,
        today:t, last_count:lc,
        days_since: lc ? Math.round((Date.parse(c.workDate+'T00:00:00+07:00')-Date.parse(lc.count_date+'T00:00:00+07:00'))/86400000) : null });
    }
    return { ok:true, work_date:c.workDate, branch:c.branch, shift:c.shift,
             canEdit:c.canEdit, role:c.role, lead:c.lead, crate_types:types, rows };
  }

  async function submitCrateCount({ empId, warehouse_id, counted, by_type, reason, photos, note }){
    const c=await _crateCtx(empId);
    if(!c.canEdit) throw new Error('บันทึกผลนับลังได้เฉพาะหัวหน้าผลัดหรือผู้จัดการร้าน'
      + (c.lead?(' — หัวหน้าผลัดตอนนี้คือ '+(c.lead.emp_name||c.lead.emp_id)):''));
    const wid=Number(warehouse_id); if(!wid) throw new Error('เลือกคลังก่อน');
    // ★ 15 พ.ย. 69 — นับเป็นจำนวนรวมของคลังนั้นช่องเดียว
    //   (เลือกคลังไปแล้ว ลังในคลังเดียวกันเป็นชนิดเดียวกันอยู่แล้ว จึงไม่ต้องแยกช่องอีก)
    //   ยังรับ by_type ไว้เผื่อข้อมูลเก่า/การเรียกแบบเดิม
    let bt=null, cnt;
    if(counted==null && by_type && typeof by_type==='object'){
      bt={}; cnt=0;
      Object.keys(by_type).forEach(t=>{ const n=Math.max(0, parseInt(by_type[t])||0); bt[t]=n; cnt+=n; });
    } else {
      cnt=Math.max(0, parseInt(counted)||0);
    }
    const expected=await _whBalanceEndOf(c.branch, wid, c.workDate);
    const diff=cnt-expected;
    const why=String(reason||'').trim();
    if(diff!==0 && why.length<5)
      throw new Error('นับได้ '+cnt+' แต่ระบบมี '+expected+' ('+(diff>0?'เกิน ':'ขาด ')+Math.abs(diff)+' ลัง) — ต้องระบุเหตุผลอย่างน้อย 5 ตัวอักษร');
    const urls=[];
    for(const p of (photos||[])){ if(!p) continue;
      if(typeof p==='string'&&/^https?:/i.test(p)) urls.push(p);
      else urls.push(await uploadPhoto('employee-docs','crate/'+(c.branch||'x')+'_'+wid+'_'+Date.now()+'_'+urls.length+'.jpg', p)); }
    const row={ branch_id:c.branch, warehouse_id:wid, count_date:c.workDate,
      counted:cnt, by_type:bt, expected, diff, reason:why||null, note:(note||'').trim()||null,
      photos:urls.length?urls:null, shift_id:c.shift||null,
      counted_by:c.emp.emp_id, counted_name:c.emp.nickname||c.emp.name, counted_role:c.role,
      updated_at:new Date().toISOString() };
    const { error }=await sb.from('goods_crate_counts').upsert(row, { onConflict:'branch_id,warehouse_id,count_date' });
    if(error) throw error;
    // ยอดคงค้างถูกตั้งใหม่ → "ควรคืน/ส่วนต่าง" ของใบรับสินค้าหลังจากนี้เปลี่ยนตาม
    try{ await sb.rpc('recalc_goods_chain', { p_branch:c.branch, p_wh:wid }); }catch(e){ console.warn('recalc_goods_chain', e); }
    try{ await sb.from('activity_log').insert({ action:'นับลังคงค้าง', emp_id:String(c.emp.emp_id),
      detail:'คลัง #'+wid+' นับได้ '+cnt+' · ระบบ '+expected+' · ส่วนต่าง '+diff, actor:c.emp.nickname||c.emp.name }); }catch(e){}
    return { ok:true, counted:cnt, expected, diff };
  }

  // ปิดงาน "นับลังคงค้าง" ของผลัด — ต้องนับครบทุกคลังที่เปิดใช้อยู่
  async function crateCountConfirm({ empId }){
    const c=await _crateCtx(empId);
    if(!c.canEdit) throw new Error('ปิดงานนับลังได้เฉพาะหัวหน้าผลัดหรือผู้จัดการร้าน');
    const defs=await _taskDefsFor(c.branch, c.workDate, c.shift);
    const def=(defs||[]).find(d=>String(d.link_kind||'')==='นับลัง');
    if(!def) throw new Error('กะนี้ไม่มีงานนับลังในรายการงาน — เปิดงานนี้ที่หน้า "ตั้งค่างาน" ก่อน');
    const asg=await _findAsg(c.branch, c.workDate, c.shift, def.id);
    const whR=await sb.from('warehouses').select('id,name,active').order('sort').order('id');
    const whs=(whR.data||[]).filter(w=>w.active!==false);
    const cntR=await sb.from('goods_crate_counts').select('warehouse_id,counted,diff,photos')
      .eq('branch_id',c.branch||'').eq('count_date',c.workDate);
    const done={}; (cntR.data||[]).forEach(r=>{ done[r.warehouse_id]=r; });
    const missing=whs.filter(w=>!done[w.id]);
    if(missing.length) throw new Error('ยังไม่ได้นับ '+missing.length+' คลัง: '+missing.map(w=>w.name).join(', '));
    const rows=whs.map(w=>done[w.id]);
    const off=rows.filter(r=>(r.diff||0)!==0).length;
    const note='นับลังครบ '+whs.length+' คลัง · รวม '+rows.reduce((s,r)=>s+(r.counted||0),0)+' ลัง'
      + (off?(' · ไม่ตรงกับระบบ '+off+' คลัง'):' · ตรงกับระบบทุกคลัง');
    const photos=[]; rows.forEach(r=>{ (Array.isArray(r.photos)?r.photos:[]).forEach(u=>{ if(photos.indexOf(u)<0) photos.push(u); }); });
    const now=new Date().toISOString();
    let shiftMgr=true;
    if(def.mgr_review && !def.mgr_owner && c.shift){
      const sh=(await sb.from('shifts').select('mgr_review').eq('shift_id',c.shift).maybeSingle()).data;
      shiftMgr = !sh || sh.mgr_review!==false;
    }
    const wantMgr=!!(def.mgr_review && shiftMgr);
    const skipReview = def.need_review === false;
    const upd=Object.assign(
      { emp_note:note, submitted_at:now, needs_mgr:wantMgr, review_note:null },
      skipReview ? { status:'approved', reviewer:'ไม่ต้องตรวจ (ตั้งค่าไว้)', reviewed_at:now }
                 : { status:'submitted', reviewer:null, reviewed_at:null },
      photos.length ? { photos, photo_url:photos[0] } : {});
    if(asg){ const { error }=await sb.from('task_assignments').update(upd).eq('id',asg.id); if(error) throw error; }
    return { ok:true, note };
  }

  // ★ 15 ก.ย. 69 — ปิดงานรับสินค้าของผลัด
  //   no_delivery = true  → บันทึกว่า "ผลัดนี้ไม่มีสินค้าจัดส่ง" แล้วปิดงาน
  //   no_delivery = false → ต้องมีใบรับสินค้าอย่างน้อย 1 ใบในผลัดนี้ก่อน
  async function goodsConfirm({ empId, no_delivery, shift_id }){
    const c = await _goodsCtx(empId, shift_id);
    if(!c.def) throw new Error('กะนี้ไม่มีงานรับสินค้าในรายการงาน — แจ้งผู้จัดการเปิดงานนี้ใน "ตั้งค่ากะ" ก่อน');
    if(!c.canEdit) throw new Error('งานรับสินค้าผลัดนี้มอบให้ ' + (c.asg ? (c.asg.emp_name||c.asg.emp_id) : 'คนอื่น') + ' — ถ้าต้องการทำเอง ให้หัวหน้าผลัดมอบงานนี้ให้คุณก่อน');
    const { emp, branch, workDate, shift, def } = c;
    const rows=(await sb.from('goods_receipts').select('*').eq('branch_id',branch||'').eq('work_date',workDate).eq('shift_id',shift||'')).data||[];
    const real=rows.filter(r=>!r.no_delivery);
    const nd=rows.find(r=>!!r.no_delivery);
    let note='';
    if(no_delivery){
      if(real.length) throw new Error('ผลัดนี้บันทึกรับสินค้าไปแล้ว '+real.length+' ใบ จึงติ๊ก "ไม่มีสินค้าจัดส่ง" ไม่ได้');
      if(!nd){
        const { error }=await sb.from('goods_receipts').insert({ branch_id:branch, work_date:workDate, shift_id:shift,
          no_delivery:true, crates_in:0, crates_return:0, return_expected:0, diff:0,
          note:'ผลัดนี้ไม่มีสินค้าจัดส่ง', done_by:emp.emp_id, done_name:emp.nickname||emp.name,
          updated_at:new Date().toISOString(), line_notified:true });
        if(error) throw error;
      }
      note='ผลัดนี้ไม่มีสินค้าจัดส่ง';
    } else {
      if(!real.length) throw new Error('ยังไม่มีใบรับสินค้าในผลัดนี้ — บันทึกอย่างน้อย 1 ใบ หรือติ๊ก "ไม่มีสินค้าจัดส่ง"');
      if(nd){ try{ await sb.from('goods_receipts').delete().eq('id', nd.id); }catch(e){} }
      const cin=real.reduce((s,r)=>s+(r.crates_in||0),0), cret=real.reduce((s,r)=>s+(r.crates_return||0),0);
      note='รับสินค้า '+real.length+' ใบ · ลังเข้า '+cin+' · ลังคืน '+cret;
    }
    // รูปหลักฐาน = รูปจากใบรับสินค้าของผลัดนี้ (ไม่ต้องถ่ายซ้ำในการ์ดงาน)
    const photos=[]; real.forEach(r=>{ (Array.isArray(r.in_photos)?r.in_photos:[]).forEach(u=>{ if(typeof u==='string'&&photos.indexOf(u)<0) photos.push(u); }); });
    // ผจก./HR ตรวจไหม — กติกาเดียวกับการส่งงานปกติ
    let shiftMgr=true;
    if(def.mgr_review && !def.mgr_owner && shift){ const sh=(await sb.from('shifts').select('mgr_review').eq('shift_id',shift).maybeSingle()).data; shiftMgr = !sh || sh.mgr_review!==false; }
    const wantMgr=!!(def.mgr_review && shiftMgr);
    const now=new Date().toISOString();
    const skipReview = def.need_review === false;
    const upd = Object.assign(
      { emp_note:note, submitted_at:now, needs_mgr:wantMgr, review_note:null },
      skipReview ? { status:'approved', reviewer:'ไม่ต้องตรวจ (ตั้งค่าไว้)', reviewed_at:now }
                 : { status:'submitted', reviewer:null, reviewed_at:null },
      photos.length ? { photos, photo_url:photos[0] } : {});
    if(c.asg){ const { error }=await sb.from('task_assignments').update(upd).eq('id', c.asg.id); if(error) throw error; }
    else {
      const { error }=await sb.from('task_assignments').insert(Object.assign({ work_date:workDate, branch_id:branch||null, shift_id:shift,
        task_def_id:def.id, title:def.title, require_photo:!!def.require_photo,
        emp_id:emp.emp_id, emp_name:emp.nickname||emp.name }, upd));
      if(error) throw error;
    }
    return { ok:true, no_delivery:!!no_delivery, receipts:real.length, note };
  }

  // ---------- QSSI · เช็คลิสต์เตรียมรับตรวจ (ฝั่งพนักงาน) ----------
  // ★ 9 ก.ย. 2569 — ผจก. มอบหมายหัวข้อจากแอป HR แล้วพนักงานมาส่งงานที่หน้านี้
  //   งานที่ถูกมอบหมายให้เราขึ้นก่อน · ที่เหลือของสาขายังหยิบทำได้ (กันงานค้างเพราะยังไม่มอบหมาย)
  const QSSI_CAT_NAME_EMP = { S:'Service — บริการ', A:'Assortment — สินค้า', V:'Value — สื่อ/ป้าย/ราคา', E:'Environment — สะดวก/ปลอดภัย', Q:'Quality — คุณภาพสินค้า', C:'Cleanliness — ความสะอาด', QMS:'QMS — เอกสาร/การจัดการ', Process:'Process — ความรู้พนักงาน' };
  async function getQssiChecklist(empId){
    const emp=await lookupEmployee(empId); if(!emp) throw new Error('ไม่พบรหัสพนักงานนี้');
    const branch=emp.branch_id||'';
    const cycle=bangkokDate().slice(0,7);
    const [itR,lgR,asR,fdR]=await Promise.all([
      sb.from('qssi_check_items').select('*').eq('active',true).order('sort'),
      sb.from('qssi_check_logs').select('*').eq('branch_id',branch).eq('cycle',cycle).order('created_at',{ascending:false}),
      sb.from('qssi_assignments').select('*').eq('branch_id',branch).eq('cycle',cycle),
      sb.from('qssi_findings').select('cat,item_no,question,finding,score,max_score,inspect_date').eq('branch_id',branch).order('inspect_date',{ascending:false}).limit(80),
    ]);
    if(itR.error) throw new Error('ยังไม่ได้ตั้งค่ารายการตรวจ (ให้ HR รัน qssi_check.sql)');
    // ★ 10 ก.ย. 2569 — ร่าง (status='draft') = เก็บรูปไว้แล้วแต่ยังไม่กดส่ง ต้องไม่นับว่าเสร็จ
    const byItem={}; (lgR.data||[]).forEach(l=>{ if(!byItem[l.item_id]) byItem[l.item_id]=l; });
    const isDone=l=>!!l && String(l.status||'done')==='done';
    const asgBy={}; (asR.data||[]).forEach(a=>{ (asgBy[a.item_id]=asgBy[a.item_id]||[]).push(a); });
    const lostByCat={};
    (fdR.data||[]).forEach(f=>{
      const lost=(Number(f.max_score)||0)-(Number(f.score)||0); if(lost<=0) return;
      (lostByCat[f.cat]=lostByCat[f.cat]||[]).push({ item_no:f.item_no, question:f.question, finding:f.finding, lost:+lost.toFixed(2), date:f.inspect_date });
    });
    Object.keys(lostByCat).forEach(k=>{ lostByCat[k].sort((a,b)=>b.lost-a.lost); lostByCat[k]=lostByCat[k].slice(0,3); });
    const items=(itR.data||[]).map(it=>{
      const asg=asgBy[it.id]||[];
      return { ...it, log:byItem[it.id]||null, assigns:asg, mine:asg.some(a=>String(a.emp_id)===String(empId)) };
    });
    const mine=items.filter(x=>x.mine);
    const others=items.filter(x=>!x.mine);
    // ★ 10 ก.ย. 2569 — นับงานที่ ผจก./HR คอมเมนต์ไว้ ให้พนักงานเห็นเป็นตัวเลขแจ้งเตือน
    //   needFix = ขอให้แก้ (ด่วน) · hasCm = มีคอมเมนต์ (รวมที่แก้แล้ว)
    const needFix=x=>!!(x.log&&x.log.need_fix);
    const hasCm=x=>!!(x.log&&(x.log.mgr_note||(Array.isArray(x.log.mgr_photos)&&x.log.mgr_photos.length)));
    const group=(list)=>{
      const gs={};
      list.forEach(x=>{ (gs[x.cat]=gs[x.cat]||[]).push(x); });
      return Object.keys(gs).map(c=>({ cat:c, name:QSSI_CAT_NAME_EMP[c]||c,
        // ข้อที่ ผจก. ขอให้แก้ ดันขึ้นบนสุดของหมวด — พนักงานจะได้เจอก่อน
        items:gs[c].slice().sort((a,b)=>(needFix(b)?1:0)-(needFix(a)?1:0)),
        lost:lostByCat[c]||[],
        done:gs[c].filter(x=>isDone(x.log)).length, total:gs[c].length,
        fix:gs[c].filter(needFix).length, cm:gs[c].filter(hasCm).length }));
    };
    return { emp, cycle, branch_id:branch,
      mine:{ groups:group(mine), total:mine.length, done:mine.filter(x=>isDone(x.log)).length,
             fix:mine.filter(needFix).length, cm:mine.filter(hasCm).length },
      others:{ groups:group(others), total:others.length, done:others.filter(x=>isDone(x.log)).length,
             fix:others.filter(needFix).length, cm:others.filter(hasCm).length } };
  }
  async function submitQssiCheck(d){
    d=d||{};
    if(!d.emp_id||!d.item_id) throw new Error('ข้อมูลไม่ครบ');
    const emp=await lookupEmployee(d.emp_id); if(!emp) throw new Error('ไม่พบรหัสพนักงาน');
    const { data: it } = await sb.from('qssi_check_items').select('*').eq('id',Number(d.item_id)).maybeSingle();
    if(!it) throw new Error('ไม่พบรายการนี้');
    const photos=[];
    for(const ph of (d.photos||[])){
      if(!ph) continue;
      if(typeof ph==='string'&&/^https?:/i.test(ph)){ photos.push(ph); continue; }
      try{ photos.push(await uploadPhoto('employee-docs','qssi/'+(emp.branch_id||'x')+'_'+d.item_id+'_'+Date.now()+'_'+photos.length+'.jpg', ph)); }catch(e){}
    }
    const note=String(d.note||'').trim();
    // ★ 9 ก.ย. 2569 — ต้องอ่านแถวร่างก่อนตรวจ "ต้องแนบรูป"
    //   เดิมตรวจจาก d.photos เท่านั้น แต่หน้าพนักงานเซฟร่างอัตโนมัติแล้วเคลียร์รูปในหน้าจอทิ้ง
    //   ทำให้คนที่เซฟร่างไว้ 20 รูปกดส่งไม่ได้ ขึ้นว่า "ข้อนี้ต้องแนบรูป"
    const cycle2=bangkokDate().slice(0,7);
    const { data: exist }=await sb.from('qssi_check_logs').select('id,photos,note')
      .eq('branch_id', emp.branch_id||'').eq('cycle', cycle2).eq('item_id', Number(d.item_id)).maybeSingle();
    const cur=(exist&&Array.isArray(exist.photos))?exist.photos:[];
    const all=cur.concat(photos);                                  // ร่างที่เซฟไว้ + ที่เพิ่งเลือกเพิ่ม
    const anyNote=note||String((exist&&exist.note)||'').trim();     // หมายเหตุที่เคยเซฟไว้ก็นับ
    if(it.need_photo && !all.length && !anyNote) throw new Error('ข้อนี้ต้องแนบรูป — ถ้าถ่ายไม่ได้จริง ๆ ให้พิมพ์รายงานสิ่งที่ทำแทน');
    if(!it.need_photo && !anyNote && !all.length) throw new Error('พิมพ์รายงานสั้น ๆ ว่าทำอะไรไปบ้าง');
    // ถ้ามีร่างค้างอยู่ ให้ "ต่อยอดแถวเดิม" ไม่สร้างแถวใหม่ — รูปที่เซฟไว้ตอนร่างจะไม่หาย
    if(exist){
      const { error:e2 }=await sb.from('qssi_check_logs').update({
        emp_id: String(d.emp_id), emp_name: emp.nickname||emp.name||null,
        photos: all.length?all:null, note: note||exist.note||null, status:'done',
        done_date: bangkokDate(), need_fix:false, mgr_note:null, mgr_by:null, mgr_at:null,
      }).eq('id', exist.id);
      if(e2) throw e2;
      return { ok:true, photos:all.length };
    }
    const { error }=await sb.from('qssi_check_logs').insert({
      branch_id: emp.branch_id||'', cycle: cycle2, item_id: Number(d.item_id),
      emp_id: String(d.emp_id), emp_name: emp.nickname||emp.name||null,
      photos: photos.length?photos:null, note: note||null, status:'done',
    });
    if(error) throw error;
    return { ok:true, photos:photos.length };
  }
  // ★ 10 ก.ย. 2569 — บันทึกรูปเข้าระบบทันทีที่เลือก โดยยังไม่กดส่ง (กันรูปหายเวลาปิดแอป/รีเฟรช)
  //   เก็บเป็นแถวเดียวกับตอนส่งจริง แค่ status='draft' · กดส่งทีหลังจะอัปเดตแถวเดิมเป็น 'done'
  async function saveQssiDraft(d){
    d=d||{};
    if(!d.emp_id||!d.item_id) throw new Error('ข้อมูลไม่ครบ');
    const emp=await lookupEmployee(d.emp_id); if(!emp) throw new Error('ไม่พบรหัสพนักงาน');
    const branch=emp.branch_id||'', cycle=bangkokDate().slice(0,7);
    const add=[];
    for(const ph of (d.photos||[])){
      if(!ph) continue;
      if(typeof ph==='string'&&/^https?:/i.test(ph)){ add.push(ph); continue; }
      try{ add.push(await uploadPhoto('employee-docs','qssi/'+(branch||'x')+'_'+d.item_id+'_d'+Date.now()+'_'+add.length+'.jpg', ph)); }catch(e){}
    }
    const note=String(d.note||'').trim();
    const { data: exist }=await sb.from('qssi_check_logs').select('id,photos,note,status')
      .eq('branch_id',branch).eq('cycle',cycle).eq('item_id',Number(d.item_id)).maybeSingle();
    if(exist){
      const cur=Array.isArray(exist.photos)?exist.photos:[];
      const all=cur.concat(add);
      const { error }=await sb.from('qssi_check_logs').update({
        photos: all.length?all:null, note: note||exist.note||null,
        emp_id: String(d.emp_id), emp_name: emp.nickname||emp.name||null,
      }).eq('id', exist.id);
      if(error) throw error;
      return { ok:true, log_id:exist.id, total:all.length, status:exist.status||'draft' };
    }
    const { data: ins, error }=await sb.from('qssi_check_logs').insert({
      branch_id:branch, cycle, item_id:Number(d.item_id),
      emp_id:String(d.emp_id), emp_name:emp.nickname||emp.name||null,
      photos: add.length?add:null, note: note||null, status:'draft',
    }).select('id').maybeSingle();
    if(error) throw error;
    return { ok:true, log_id:(ins&&ins.id)||null, total:add.length, status:'draft' };
  }

  // ★ 10 ก.ย. 2569 — เพิ่มรูปเข้างานที่ "ส่งไปแล้ว" ได้
  //   เหตุผล: 1 ข้อ (เช่น ความสะอาดพื้นที่หน้าร้าน) มีหลายจุดต้องถ่าย ถ่ายรอบเดียวไม่ครบ
  //   เดิมส่งแล้วเหลือแค่ปุ่มยกเลิก ต้องยกเลิกแล้วเริ่มใหม่ = รูปเดิมหาย
  //   คนในสาขาเดียวกันเพิ่มรูปได้ทุกคน (คนละคนถ่ายคนละจุดได้) · ระบบต่อท้ายชื่อคนเพิ่มไว้ในรายงาน
  async function addQssiPhotos(d){
    d=d||{};
    if(!d.emp_id||!d.log_id) throw new Error('ข้อมูลไม่ครบ');
    const emp=await lookupEmployee(d.emp_id); if(!emp) throw new Error('ไม่พบรหัสพนักงาน');
    const { data: log } = await sb.from('qssi_check_logs').select('id,branch_id,photos,note').eq('id',Number(d.log_id)).maybeSingle();
    if(!log) throw new Error('ไม่พบงานที่ส่งไว้');
    if(String(log.branch_id||'')!==String(emp.branch_id||'')) throw new Error('เพิ่มรูปได้เฉพาะงานของสาขาตัวเอง');
    const cur=Array.isArray(log.photos)?log.photos.slice():[];
    const add=[];
    for(const ph of (d.photos||[])){
      if(!ph) continue;
      if(typeof ph==='string'&&/^https?:/i.test(ph)){ add.push(ph); continue; }
      try{ add.push(await uploadPhoto('employee-docs','qssi/'+(emp.branch_id||'x')+'_log'+log.id+'_'+Date.now()+'_'+add.length+'.jpg', ph)); }catch(e){}
    }
    const extra=String(d.note||'').trim();
    if(!add.length && !extra) throw new Error('ยังไม่ได้เลือกรูป หรือพิมพ์บอกว่าเป็นจุดไหน');
    const who=emp.nickname||emp.name||String(d.emp_id);
    // ตอบข้อความเปล่า ๆ = 💬 · แนบรูปด้วย = ➕ (อ่านย้อนหลังแล้วรู้ว่าอันไหนคือคำตอบ อันไหนคือรูปเพิ่ม)
    const line = add.length
      ? ('➕ '+who+' เพิ่ม '+add.length+' รูป'+(extra?(' · '+extra):''))
      : ('💬 '+who+' ตอบ: '+extra);
    const note=String(log.note||'') ? (String(log.note)+'\n'+line) : line;
    // พนักงานเพิ่มรูปตอบกลับ = ถือว่าจัดการตามที่ ผจก. ขอแล้ว ปลดธง need_fix ให้ ผจก. มาดูใหม่
    const { error }=await sb.from('qssi_check_logs').update({ photos: cur.concat(add), note, need_fix:false }).eq('id', log.id);
    if(error) throw error;
    return { ok:true, added:add.length, total:cur.length+add.length };
  }
  async function undoQssiCheck(id, empId){
    if(!id) throw new Error('ไม่ระบุ');
    const { data: row } = await sb.from('qssi_check_logs').select('emp_id').eq('id',Number(id)).maybeSingle();
    if(!row) throw new Error('ไม่พบรายการ');
    if(String(row.emp_id)!==String(empId)) throw new Error('ยกเลิกได้เฉพาะงานที่ตัวเองส่ง');
    const { error }=await sb.from('qssi_check_logs').delete().eq('id',Number(id));
    if(error) throw error;
    return { ok:true };
  }

  // ---------- QA สินค้าใกล้หมดอายุ (พนักงานบันทึก/ดู + ระบบจำบาร์โค้ด) ----------
  function _addDaysStr(s, n){ return new Date(new Date(s+'T00:00:00Z').getTime()+n*86400000).toISOString().slice(0,10); }
  // ★ 9 ก.ย. 2569 — เดิมโชว์เฉพาะโฟลเดอร์ที่ HR "มอบหมายรายคน" เท่านั้น
  //   เคสจริง: พนักงาน 21 จาก 45 คนไม่ถูกมอบหมายเลย (สาขาตลาดหล่มสัก 14 จาก 15 คน)
  //   เปิดหน้า QA แล้วขึ้น "ยังไม่มีโฟลเดอร์ที่มอบหมายให้คุณ" ทั้งที่สาขามีของใกล้หมดอายุ 25 รายการ
  //   แก้เป็น: เห็นโฟลเดอร์ "ของสาขาตัวเอง" ทุกใบ · ใบที่ถูกมอบหมายจะมีธง mine=true ให้ UI ขึ้นป้าย
  //   (qa_folders ไม่มีคอลัมน์สาขา — สาขาของโฟลเดอร์จึงดูจากสินค้าในใบ + สาขาของคนที่ถูกมอบหมาย
  //    ทางที่สองสำคัญ เพราะโฟลเดอร์เดือนใหม่ที่ยังไม่มีสินค้าจะไม่มีใครเห็นเลย)
  // ★ 3 ธ.ค. 69 — qa_folders เพิ่งมีคอลัมน์ branch_id (supabase/qa_branch.sql)
  //   ตรวจครั้งเดียวแล้วจำไว้ · ยังไม่ได้รันไฟล์นั้นก็ทำงานได้เหมือนเดิม ไม่พัง
  let _qaFBr = null;
  async function _qaHasBranch(){
    if(_qaFBr !== null) return _qaFBr;
    try{ const r = await sb.from('qa_folders').select('branch_id').limit(1); _qaFBr = !r.error; }
    catch(e){ _qaFBr = false; }
    return _qaFBr;
  }

  async function getQaFolders(empId){
    const emp=await lookupEmployee(empId); if(!emp) throw new Error('ไม่พบรหัสพนักงานนี้');
    const { data: asg } = await sb.from('qa_folder_assignees').select('folder_id').eq('emp_id', empId);
    const mine=new Set((asg||[]).map(a=>a.folder_id));
    const ids=new Set(mine);
    if(emp.branch_id){
      const [biR, beR] = await Promise.all([
        sb.from('qa_items').select('folder_id').eq('branch_id', emp.branch_id).limit(5000),
        sb.from(await _EMPT()).select('emp_id').eq('branch_id', emp.branch_id).limit(300),
      ]);
      (biR.data||[]).forEach(x=>ids.add(x.folder_id));
      const mates=(beR.data||[]).map(x=>x.emp_id);
      if(mates.length){
        const { data: ba } = await sb.from('qa_folder_assignees').select('folder_id').in('emp_id', mates).limit(2000);
        (ba||[]).forEach(x=>ids.add(x.folder_id));
      }
    }
    // ★ 3 ธ.ค. 69 — ใบที่ผูกสาขาตัวเองไว้แล้ว ต้องเห็นเสมอ แม้ยังไม่มีสินค้าและยังไม่ถูกมอบหมาย
    const _hasBr = await _qaHasBranch();
    if(_hasBr && emp.branch_id){
      try{
        const { data: mb } = await sb.from('qa_folders').select('id').eq('branch_id', emp.branch_id).eq('active', true).limit(500);
        (mb||[]).forEach(x=>ids.add(x.id));
      }catch(_e){}
    }
    const idList=[...ids];
    if(!idList.length) return { emp, rows:[] };
    const [fR, itR] = await Promise.all([
      sb.from('qa_folders').select('*').in('id', idList).eq('active', true).order('created_at', { ascending:false }),
      // ★ 3 ธ.ค. 69 — นับเฉพาะสินค้าของสาขาตัวเอง ให้ตรงกับที่เปิดเข้าไปแล้วเห็นจริง
      //   ของเดิมนับทั้งใบ การ์ดจึงขึ้น "บันทึกแล้ว 43 รายการ" แต่เปิดเข้าไปเจอ 8
      (emp.branch_id
        ? sb.from('qa_items').select('folder_id,status,expiry_date').in('folder_id', idList).eq('branch_id', emp.branch_id)
        : sb.from('qa_items').select('folder_id,status,expiry_date').in('folder_id', idList)),
    ]);
    const today=bangkokDate(); const soon=_addDaysStr(today, 30);
    const cnt={};
    (itR.data||[]).forEach(i=>{ const o=cnt[i.folder_id]=cnt[i.folder_id]||{ total:0, on_shelf:0, expiring:0 }; o.total++; if(i.status==='on_shelf'){ o.on_shelf++; if(i.expiry_date&&i.expiry_date>=today&&i.expiry_date<=soon) o.expiring++; } });
    // ★ 3 ธ.ค. 69 — ใบที่ผูกไว้กับอีกสาขา ตัดทิ้งเลย ไม่ให้ขึ้นในรายการของเรา
    //   ใบที่ยังไม่มีสาขา (ของเก่าก่อนรัน qa_branch.sql) ยังเห็นได้ตามเดิม จะได้ไม่มีงานหาย
    const rows=(fR.data||[]).map(f=>({ ...f, mine: mine.has(f.id), stats: cnt[f.id]||{ total:0, on_shelf:0, expiring:0 } }))
      .filter(f=>!(_hasBr && f.branch_id && emp.branch_id && String(f.branch_id)!==String(emp.branch_id)))
      .sort((a,b)=>(b.mine?1:0)-(a.mine?1:0));   // งานที่มอบหมายให้เราขึ้นก่อน
    return { emp, rows };
  }
  // ★ 3 ธ.ค. 69 — กรองสาขา: โฟลเดอร์หนึ่งใบใช้ร่วมหลายสาขาได้ (qa_folders ไม่มีคอลัมน์สาขา)
  //   ของเดิมดึงสินค้าทั้งใบ พนักงานสาขาหนึ่งจึงเห็นของอีกสาขา — เกิดจริงแล้วกับใบเดือน 01/27
  //   หน้าพนักงานส่ง branchId มาเสมอ · ไม่ส่ง = เห็นทั้งใบ (ฝั่ง HR ที่ต้องเห็นทุกสาขายังใช้ทางนั้น)
  async function getQaItems(folderId, branchId){
    let q = sb.from('qa_items').select('*').eq('folder_id', folderId);
    if(branchId) q = q.eq('branch_id', branchId);
    const { data } = await q.order('expiry_date', { ascending:true });
    return { rows: data||[] };
  }
  // ★ 3 ธ.ค. 69 (รอบที่ 3) — หน้าแรกของพนักงาน: สินค้าของสาขาตัวเองทุกใบรวมกัน
  //   เลิกให้พนักงานต้องเลือกโฟลเดอร์ก่อน — จัดกลุ่มตามความด่วนแทน
  async function qaMyBoard(empId){
    const emp=await lookupEmployee(empId); if(!emp) throw new Error('ไม่พบรหัสพนักงานนี้');
    const today=bangkokDate();
    if(!emp.branch_id) return { emp, today, rows:[] };
    const [itR, foR] = await Promise.all([
      sb.from('qa_items').select('*').eq('branch_id', emp.branch_id).order('expiry_date', { ascending:true }).limit(3000),
      sb.from('qa_folders').select('id,title,target_month').eq('active', true).limit(500),
    ]);
    const ft={}; (foR.data||[]).forEach(f=>{ ft[f.id]=f.title; });
    const rows=(itR.data||[]).map(i=>Object.assign({}, i, { folder_title: ft[i.folder_id]||'' }));
    return { emp, today, rows };
  }

  // ★ 3 ธ.ค. 69 — หาใบของ "สาขาฉัน + เดือนที่สินค้าหมดอายุ" ให้เอง ไม่มีก็สร้างให้
  //   นี่คือหัวใจที่ทำให้พนักงานไม่ต้องเลือกโฟลเดอร์อีกต่อไป
  async function qaFolderFor(empId, expiry_date){
    const emp=await lookupEmployee(empId); if(!emp) throw new Error('ไม่พบรหัสพนักงานนี้');
    const m=String(expiry_date||'').slice(0,7);
    if(!/^\d{4}-\d{2}$/.test(m)) throw new Error('วันหมดอายุไม่ถูกต้อง');
    const hasBr=await _qaHasBranch();
    if(hasBr && emp.branch_id){
      const { data } = await sb.from('qa_folders').select('id,title').eq('active', true)
        .eq('branch_id', emp.branch_id).eq('target_month', m).order('id', { ascending:true }).limit(1);
      if(data && data.length) return { id:data[0].id, title:data[0].title, created:false };
    }
    const title='หมดอายุ '+m.slice(5,7)+'/'+m.slice(2,4);
    const ins={ title, target_month:m, note:null, created_by:(emp.nickname||emp.name||'พนักงาน'), active:true };
    if(hasBr) ins.branch_id = emp.branch_id||null;
    const { data: f, error } = await sb.from('qa_folders').insert(ins).select('id,title').single();
    if(error) throw error;
    try{ await sb.from('qa_folder_assignees').insert({ folder_id:f.id, emp_id:emp.emp_id, branch_id:emp.branch_id||null }); }catch(_e){}
    return { id:f.id, title:f.title, created:true };
  }

  // เหตุผลที่เก็บออกได้ — คุมไว้ 2 ทางเท่านั้น ไม่ให้พิมพ์อิสระ จะได้นับสถิติได้
  const QA_REMOVE_REASON = { markdown:'แยกไปติดป้ายลดราคา', destroy:'แยกไปทำลาย' };
  async function qaLookupProduct(barcode){
    if(!barcode) return null;
    const bc=String(barcode).trim();
    // ★ 25 ธ.ค. 69 — ดึงรูปประจำสินค้ามาด้วย ถ้ามีแล้วหน้าจอจะไม่ขอให้ถ่ายซ้ำ
    //   คอลัมน์ image_* เพิ่งเพิ่ม ถ้ายังไม่ได้รัน SQL ให้ถอยไปอ่านแบบเดิม ไม่พัง
    try{
      const { data, error } = await sb.from('qa_products').select('name,size,image_url,image_at,image_by').eq('barcode', bc).maybeSingle();
      if(!error) return data||null;
    }catch(e){}
    const { data } = await sb.from('qa_products').select('name,size').eq('barcode', bc).maybeSingle();
    return data||null;
  }
  // ---------- ล้างพื้นหลังรูปประจำสินค้า (25 ธ.ค. 69) ----------
  //   ตัวตัดพื้นหลังรันในเบราว์เซอร์ ไม่ได้อยู่ตรงนี้ — ฝั่งนี้แค่เก็บผล
  //   image_orig เก็บรูปก่อนล้างเสมอ กดย้อนกลับได้
  //   รูปหลักฐานใน qa_items.photos ไม่ถูกแตะเด็ดขาด คนละหน้าที่กัน
  async function qaCleanQueue({ limit }){
    const n = Math.min(Math.max(parseInt(limit)||60, 1), 300);
    const { data, error } = await sb.from('qa_products')
      .select('barcode,name,size,image_url,image_orig,image_at,image_by,image_clean_at,image_clean_st')
      .not('image_url','is',null).is('image_clean_at', null).order('barcode').limit(n);
    if(error){
      if(/image_clean_at|image_orig|column .* does not exist|schema cache/i.test(String(error.message||'')))
        throw new Error('ยังไม่ได้ติดตั้ง — ต้องรัน supabase/qa_product_image_clean.sql ก่อน');
      throw error;
    }
    return { ok:true, rows:data||[] };
  }
  async function qaCleanCount(){
    const one = async (f)=>{ try{ const r=await f(); return (r.data||[]).length; }catch(e){ return null; } };
    const { data: all }  = await sb.from('qa_products').select('barcode').not('image_url','is',null);
    const { data: todo } = await sb.from('qa_products').select('barcode').not('image_url','is',null).is('image_clean_at', null);
    const { data: done } = await sb.from('qa_products').select('barcode').eq('image_clean_st','cleaned');
    const { data: kept } = await sb.from('qa_products').select('barcode').eq('image_clean_st','kept');
    return { ok:true, total:(all||[]).length, todo:(todo||[]).length, cleaned:(done||[]).length, kept:(kept||[]).length };
  }
  // ยืนยันใช้รูปที่ล้างแล้ว — รูปเดิมย้ายไปอยู่ image_orig
  async function qaApplyCleanImage({ barcode, photo, empId }){
    const bc=String(barcode||'').trim();
    if(!bc) throw new Error('ไม่มีบาร์โค้ด');
    if(!photo) throw new Error('ไม่มีรูปที่ล้างแล้ว');
    let nm=''; try{ const e=await lookupEmployee(empId); if(e) nm=e.nickname||e.name||empId; }catch(_e){}
    const { data: cur } = await sb.from('qa_products').select('image_url,image_orig').eq('barcode', bc).maybeSingle();
    const url=await uploadPhoto('employee-docs','qaclean/'+bc+'_'+Date.now()+'.jpg', photo);
    const upd={ image_url:url, image_clean_at:new Date().toISOString(),
                image_clean_by:nm||empId||null, image_clean_st:'cleaned' };
    // เก็บรูปก่อนล้างไว้ครั้งแรกครั้งเดียว ล้างซ้ำรอบหลังยังย้อนกลับไปต้นฉบับได้
    if(cur && !cur.image_orig && cur.image_url) upd.image_orig=cur.image_url;
    const { error }=await sb.from('qa_products').update(upd).eq('barcode', bc);
    if(error) throw error;
    return { ok:true, image_url:url };
  }
  // ดูแล้วเลือกเก็บรูปเดิม — จำไว้ว่าตรวจแล้ว จะได้ไม่เอามาถามซ้ำ
  async function qaKeepOldImage({ barcode, empId }){
    const bc=String(barcode||'').trim();
    if(!bc) throw new Error('ไม่มีบาร์โค้ด');
    let nm=''; try{ const e=await lookupEmployee(empId); if(e) nm=e.nickname||e.name||empId; }catch(_e){}
    const { error }=await sb.from('qa_products')
      .update({ image_clean_at:new Date().toISOString(), image_clean_by:nm||empId||null, image_clean_st:'kept' })
      .eq('barcode', bc);
    if(error) throw error;
    return { ok:true };
  }
  // ย้อนกลับไปรูปก่อนล้าง
  async function qaRevertCleanImage({ barcode }){
    const bc=String(barcode||'').trim();
    if(!bc) throw new Error('ไม่มีบาร์โค้ด');
    const { data: cur } = await sb.from('qa_products').select('image_orig').eq('barcode', bc).maybeSingle();
    if(!cur || !cur.image_orig) throw new Error('ไม่มีรูปเดิมให้ย้อนกลับ');
    const { error }=await sb.from('qa_products')
      .update({ image_url:cur.image_orig, image_orig:null, image_clean_at:new Date().toISOString(), image_clean_st:'kept' })
      .eq('barcode', bc);
    if(error) throw error;
    return { ok:true, image_url:cur.image_orig };
  }

  // ตั้ง/เปลี่ยนรูปประจำสินค้า — ใช้ตอนรูปเดิมไม่ชัด
  //   รูปนี้ไม่ใช่หลักฐาน จึงเปลี่ยนทับได้ ต่างจาก qa_items.photos ที่ห้ามแตะ
  async function qaSetProductImage({ barcode, photo, empId }){
    const bc=String(barcode||'').trim();
    if(!bc) throw new Error('ไม่มีบาร์โค้ด');
    if(!photo) throw new Error('ยังไม่ได้เลือกรูป');
    let nm=''; try{ const e=await lookupEmployee(empId); if(e) nm=e.nickname||e.name||empId; }catch(_e){}
    const url=await uploadPhoto('employee-docs','qaprod/'+bc+'_'+Date.now()+'.jpg', photo);
    // ★ 25 ธ.ค. 69 — ถ่ายใหม่ทับ = ถือว่าคนตรวจแล้ว ไม่ต้องวนกลับเข้าคิวล้างอีก
    //   รูปก่อนล้างเดิมยังอยู่ ไม่ทับทิ้ง จะได้ย้อนกลับไปต้นฉบับได้เสมอ
    const upd={ image_url:url, image_at:new Date().toISOString(), image_by:nm||empId||null };
    try{
      const probe=await sb.from('qa_products').select('image_clean_st').eq('barcode', bc).maybeSingle();
      if(!probe.error){ upd.image_clean_at=new Date().toISOString(); upd.image_clean_by=nm||empId||null; upd.image_clean_st='reshot'; }
    }catch(_e){}
    const { error }=await sb.from('qa_products').update(upd).eq('barcode', bc);
    if(error) throw error;
    return { ok:true, image_url:url };
  }
  // ★ 25 ธ.ค. 69 — คลังสินค้า: ดูรูปประจำสินค้าทั้งหมด ค้นหา แล้วถ่ายแก้ใบที่ไม่สวยได้
  //   only='noimg' = เฉพาะตัวที่ยังไม่มีรูป · 'cleaned' = เฉพาะตัวที่ล้างแล้ว (ไว้ไล่ตรวจ)
  async function qaProductList({ q, only, limit, offset }){
    const n=Math.min(Math.max(parseInt(limit)||60,1),300);
    const off=Math.max(parseInt(offset)||0,0);
    const COLS='barcode,name,size,image_url,image_orig,image_at,image_by,image_clean_at,image_clean_st';
    const build=(cols)=>{
      let x=sb.from('qa_products').select(cols);
      const t=String(q||'').trim();
      if(t) x=x.or('barcode.ilike.%'+t+'%,name.ilike.%'+t+'%');
      if(only==='noimg')  x=x.is('image_url', null);
      if(only==='hasimg') x=x.not('image_url','is',null);
      if(only==='cleaned') x=x.eq('image_clean_st','cleaned');
      return x.order('name').range(off, off+n-1);
    };
    let r=await build(COLS);
    if(r.error && /image_clean|image_orig|column .* does not exist|schema cache/i.test(String(r.error.message||'')))
      r=await build('barcode,name,size,image_url,image_at,image_by');
    if(r.error) throw r.error;
    return { ok:true, rows:r.data||[], more:(r.data||[]).length===n };
  }
  // ★ 21 ก.ย. 69 — หาสินค้าที่บันทึกไว้แล้ว "ตัวเดียวกัน + วันหมดอายุเดียวกัน" ในสาขาเดียวกัน
  //   ตัวเดียวกัน = บาร์โค้ดตรงกัน (ถ้ามีทั้งคู่) · ไม่มีบาร์โค้ด = ชื่อ (+ขนาด) ตรงกันแบบไม่สนตัวพิมพ์/ช่องว่าง
  const _qaNorm=v=>String(v||'').toLowerCase().replace(/\s+/g,'');
  async function qaFindDuplicate({ branch_id, barcode, name, size, expiry_date }){
    if(!expiry_date) return [];
    let q=sb.from('qa_items').select('id,folder_id,barcode,name,size,qty,expiry_date,status,emp_name,created_at,zone').eq('expiry_date', expiry_date);
    if(branch_id) q=q.eq('branch_id', branch_id);
    const { data }=await q.limit(200);
    const bc=String(barcode||'').trim(), nm=_qaNorm(name), sz=_qaNorm(size);
    return (data||[]).filter(r=>{
      const rb=String(r.barcode||'').trim();
      if(bc && rb) return bc===rb;
      if(!nm || _qaNorm(r.name)!==nm) return false;
      return !sz || !r.size || _qaNorm(r.size)===sz;
    });
  }
  async function qaAddItem({ folder_id, empId, barcode, name, size, qty, expiry_date, zone, photos, status, allow_dup, removed_reason }){
    const emp=await lookupEmployee(empId); if(!emp) throw new Error('ไม่พบรหัสพนักงานนี้');
    if(!name||!String(name).trim()) throw new Error('กรอกชื่อสินค้า');
    if(!expiry_date) throw new Error('เลือกวันหมดอายุ');
    const st=['on_shelf','sold','removed'].includes(status)?status:'on_shelf';
    if(st==='removed'&&!(photos&&photos.length)) throw new Error('การเก็บออกต้องแนบรูปหลักฐานอย่างน้อย 1 รูป');
    // ★ 25 ธ.ค. 69 — เก็บออกต้องบอกว่าเอาไปทำอะไรต่อ ลดราคา หรือ ทำลาย
    //   จบที่ขั้นนี้ ไม่ตามต่อว่าของลดราคาขายได้ไหม (ตามที่ตกลงไว้)
    const _rsn = st==='removed' ? String(removed_reason||'').trim() : '';
    if(st==='removed' && !QA_REMOVE_REASON[_rsn])
      throw new Error('เลือกก่อนว่าเก็บออกไปทำอะไร — ลดราคา หรือ ทำลาย');
    // ★ 3 ธ.ค. 69 — ใบที่ผูกสาขาไว้แล้ว รับได้เฉพาะคนสาขาเดียวกัน (ต้นเหตุที่ของเคยปนกัน)
    if(await _qaHasBranch()){
      try{
        const { data: fd }=await sb.from('qa_folders').select('branch_id').eq('id', folder_id).maybeSingle();
        if(fd && fd.branch_id && emp.branch_id && String(fd.branch_id)!==String(emp.branch_id))
          throw new Error('โฟลเดอร์นี้เป็นของอีกสาขา บันทึกลงใบนี้ไม่ได้');
      }catch(e){ if(e && e.message && e.message.indexOf('อีกสาขา')>=0) throw e; }
    }
    // ★ กันบันทึกซ้ำ — เช็กก่อนอัปโหลดรูป · ผู้ใช้ยืนยัน "บันทึกซ้ำ" ได้ (allow_dup)
    if(!allow_dup){
      let dups=[]; try{ dups=await qaFindDuplicate({ branch_id:emp.branch_id, barcode, name, size, expiry_date }); }catch(_e){ dups=[]; }
      if(dups.length){ const err=new Error('สินค้านี้ (วันหมดอายุเดียวกัน) บันทึกไปแล้ว'); err.code='QA_DUP'; err.dups=dups; throw err; }
    }
    const bc=(barcode||'').trim()||null;
    // ★ 25 ธ.ค. 69 — บาร์โค้ดที่มีรูปในคลังแล้ว ไม่ต้องถ่ายซ้ำ
    //   บาร์โค้ดใหม่ต้องถ่าย 1 รูป เพื่อเก็บเข้าคลังให้ครั้งหน้าไม่ต้องถ่ายอีก
    //   (ตอนเก็บออกยังบังคับรูปหลักฐานเสมอ ไม่เกี่ยวกับคลังรูป)
    let prod=null; if(bc){ try{ prod=await qaLookupProduct(bc); }catch(_e){} }
    const hasLib = !!(prod && prod.image_url);
    if(st!=='removed' && bc && !hasLib && !(photos&&photos.filter(Boolean).length))
      throw new Error('สินค้าตัวนี้ยังไม่มีรูปในคลัง — ถ่าย 1 รูปเก็บไว้ ครั้งหน้าไม่ต้องถ่ายอีก');
    const urls=[];
    for(const p of (photos||[])){ if(p) urls.push(await uploadPhoto('employee-docs','qa/'+(emp.branch_id||'x')+'_'+folder_id+'_'+Date.now()+'_'+urls.length+'.jpg', p)); }
    const row={ folder_id, barcode:bc, name:String(name).trim(), size:(size||'').trim()||null, qty: parseInt(qty)>0?parseInt(qty):1, expiry_date, zone:(zone||'').trim()||null, photos:urls, removed_reason:_rsn||null, status:st, branch_id:emp.branch_id||null, emp_id:emp.emp_id, emp_name:emp.nickname||emp.name };
    const { error }=await sb.from('qa_items').insert(row); if(error) throw error;
    if(bc){
      const up={ barcode:bc, name:row.name, size:row.size, updated_at:new Date().toISOString() };
      // บาร์โค้ดใหม่ + เพิ่งถ่ายรูปมา → รูปแรกกลายเป็นรูปประจำสินค้า
      if(!hasLib && urls.length){ up.image_url=urls[0]; up.image_at=new Date().toISOString(); up.image_by=emp.nickname||emp.name||empId||null; }
      try{ await sb.from('qa_products').upsert(up, { onConflict:'barcode' }); }
      catch(e){ try{ await sb.from('qa_products').upsert({ barcode:bc, name:row.name, size:row.size, updated_at:new Date().toISOString() }, { onConflict:'barcode' }); }catch(_e){} }
    }
    return { ok:true, used_library_photo: hasLib && !urls.length };
  }
  async function qaUpdateItemStatus({ item_id, empId, status, by_name, photos, removed_reason }){
    if(!['on_shelf','sold','removed'].includes(status)) throw new Error('สถานะไม่ถูกต้อง');
    const upd={ status, updated_at:new Date().toISOString() };
    if(status==='on_shelf'){ upd.action_name=null; upd.action_emp=null; upd.action_at=null; }   // คืนขึ้นเชลฟ์ = ล้างผู้ดำเนินการ
    else {
      let nm=(by_name||'').trim();
      if(!nm && empId){ try{ const e=await lookupEmployee(empId); if(e) nm=e.nickname||e.name||empId; }catch(_e){} }
      upd.action_name=nm||'สนง.ใหญ่'; upd.action_emp=empId||null; upd.action_at=new Date().toISOString();
      // ★ เก็บออก = ต้องมีรูปหลักฐานเสมอ (เดิมบังคับเฉพาะตอน "เพิ่มรายการใหม่แบบเก็บออก" ตอนเปลี่ยนสถานะหลุดไป)
      //   รูปที่แนบตอนนี้จะต่อท้ายรูปเดิมของรายการ ไม่ทับของเก่า
      if(status==='removed'){
        const list=(photos||[]).filter(Boolean);
        if(!list.length) throw new Error('การเก็บออกต้องแนบรูปหลักฐานอย่างน้อย 1 รูป');
        const rsn=String(removed_reason||'').trim();
        if(!QA_REMOVE_REASON[rsn]) throw new Error('เลือกก่อนว่าเก็บออกไปทำอะไร — ลดราคา หรือ ทำลาย');
        upd.removed_reason=rsn;
        let cur=null; try{ const r=await sb.from('qa_items').select('photos,branch_id,folder_id').eq('id', item_id).maybeSingle(); cur=r.data||null; }catch(_e){}
        const urls=[];
        for(const p of list){ if(p) urls.push(await uploadPhoto('employee-docs','qa/'+((cur&&cur.branch_id)||'x')+'_'+((cur&&cur.folder_id)||0)+'_'+Date.now()+'_'+urls.length+'.jpg', p)); }
        const old=(cur&&Array.isArray(cur.photos))?cur.photos:[];
        upd.photos=old.concat(urls);
      }
    }
    const { error }=await sb.from('qa_items').update(upd).eq('id', item_id);
    if(error) throw error; return { ok:true };
  }
  // ---------- ข้อสอบพนักงาน ----------
  async function getMyExams(empId){
    const emp=await lookupEmployee(empId); if(!emp) throw new Error('ไม่พบรหัสพนักงานนี้');
    const { data: exams }=await sb.from('exams').select('*').eq('status','published').eq('active',true).order('created_at',{ascending:false}).limit(100);
    let list=(exams||[]).filter(e=>{
      if(e.scope==='branch') return Array.isArray(e.branch_ids) && e.branch_ids.map(String).includes(String(emp.branch_id));
      return true; // all · (emp = กรองด้วย assignees ด้านล่าง)
    });
    // scope=emp → ต้องอยู่ในรายชื่อ
    const empScoped=list.filter(e=>e.scope==='emp').map(e=>e.id);
    let asgSet=new Set();
    if(empScoped.length){ const { data: asg }=await sb.from('exam_assignees').select('exam_id').eq('emp_id',emp.emp_id).in('exam_id',empScoped); asgSet=new Set((asg||[]).map(a=>a.exam_id)); }
    list=list.filter(e=>e.scope!=='emp' || asgSet.has(e.id));
    const ids=list.map(e=>e.id);
    const attBy={};
    if(ids.length){ const { data: ats }=await sb.from('exam_attempts').select('exam_id,percent,passed').eq('emp_id',emp.emp_id).in('exam_id',ids);
      (ats||[]).forEach(a=>{ const m=attBy[a.exam_id]=attBy[a.exam_id]||{used:0,best:0,passed:false}; m.used++; if(a.percent>m.best)m.best=a.percent; if(a.passed)m.passed=true; }); }
    const today=bangkokDate();
    const rows=list.map(e=>{ const m=attBy[e.id]||{used:0,best:0,passed:false}; const expired=e.deadline && String(e.deadline)<today;
      return { id:e.id, title:e.title, description:e.description, pass_percent:e.pass_percent, time_limit_min:e.time_limit_min, max_attempts:e.max_attempts, deadline:e.deadline,
        attempts_used:m.used, best:m.best, passed:m.passed, expired,
        // ★ 23 ก.ย. 69 — บอกพนักงานตรง ๆ ว่าชุดนี้มีผลกับคะแนนวินัยไหม
        disc_enabled: e.disc_enabled===true && (Math.abs(parseInt(e.disc_points,10)||0)>0 || Math.abs(parseInt(e.disc_bonus_points,10)||0)>0),
        disc_points: Math.abs(parseInt(e.disc_points,10)||0),
        disc_threshold: (e.disc_threshold!=null && e.disc_threshold!=='') ? Number(e.disc_threshold) : Number(e.pass_percent||80),
        disc_bonus_points: Math.abs(parseInt(e.disc_bonus_points,10)||0),
        disc_bonus_min: (e.disc_bonus_min!=null && e.disc_bonus_min!=='') ? Number(e.disc_bonus_min) : Number(e.pass_percent||80),
        disc_basis: ['first','best','last'].includes(e.disc_basis)?e.disc_basis:'first',
        can_attempt: !m.passed && m.used < e.max_attempts && !expired }; });
    return { emp, rows };
  }
  async function getExamPaper(examId, empId){
    const emp=await lookupEmployee(empId); if(!emp) throw new Error('ไม่พบรหัสพนักงานนี้');
    const { data: ex }=await sb.from('exams').select('id,title,description,pass_percent,time_limit_min,max_attempts,shuffle,status,deadline').eq('id',examId).maybeSingle();
    if(!ex||ex.status!=='published') throw new Error('ข้อสอบนี้ยังไม่เปิดให้ทำ');
    const { count }=await sb.from('exam_attempts').select('id',{count:'exact',head:true}).eq('exam_id',examId).eq('emp_id',emp.emp_id);
    if((count||0)>=ex.max_attempts) throw new Error('คุณทำครบจำนวนครั้งที่กำหนดแล้ว');
    const { data: qs }=await sb.from('exam_questions').select('id,seq,question,choices').eq('exam_id',examId).order('seq');
    return { exam: ex, questions:(qs||[]).map(q=>({ id:q.id, question:q.question, choices:Array.isArray(q.choices)?q.choices:[] })) };
  }
  // answers = { [q_id]: chosenIndex(อิง index เดิมของ choices) } · ตรวจคะแนนที่เซิร์ฟเวอร์
  async function submitExam({ empId, examId, answers, started_at }){
    const emp=await lookupEmployee(empId); if(!emp) throw new Error('ไม่พบรหัสพนักงานนี้');
    const { data: ex }=await sb.from('exams').select('*').eq('id',examId).maybeSingle();
    if(!ex||ex.status!=='published') throw new Error('ข้อสอบนี้ยังไม่เปิดให้ทำ');
    const { data: existing }=await sb.from('exam_attempts').select('id,passed').eq('exam_id',examId).eq('emp_id',emp.emp_id);
    const used=(existing||[]).length;
    if(used>=ex.max_attempts) throw new Error('ทำครบจำนวนครั้งแล้ว');
    const { data: qs }=await sb.from('exam_questions').select('*').eq('exam_id',examId).order('seq');
    const ansMap=answers||{};
    let score=0; const detail=(qs||[]).map(q=>{ const chosen=(ansMap[q.id]!=null)?Number(ansMap[q.id]):-1; const correct=chosen===Number(q.answer); if(correct)score++; return { q_id:q.id, chosen, correct }; });
    const total=(qs||[]).length; const percent= total? Math.round(score/total*100):0; const passed= percent>=Number(ex.pass_percent||80);
    const attempt_no=used+1;
    const dur = started_at ? Math.max(0, Math.round((Date.now()-new Date(started_at).getTime())/1000)) : null;
    const { error }=await sb.from('exam_attempts').insert({ exam_id:examId, emp_id:emp.emp_id, emp_name:emp.nickname||emp.name, branch_id:emp.branch_id||null, attempt_no, started_at:started_at||null, score, total, percent, passed, duration_sec:dur, answers:detail });
    if(error) throw error;
    const attemptsLeft = Math.max(0, Number(ex.max_attempts)-attempt_no);
    // ★ 23 ก.ย. 69 — ผลสอบมีผลกับคะแนนวินัย (ตั้งค่าได้รายชุดข้อสอบ)
    let disc=null;
    try{ disc=await applyExamDiscipline(ex, emp); }catch(e){ console.warn('examDisc', e); }
    // สร้าง review ตามโหมด show_result
    const revealFull = ex.show_result==='full' || (ex.show_result==='score_until_pass' && (passed || attemptsLeft<=0));
    let review=null;
    if(ex.show_result!=='score_only'){
      review=(qs||[]).map(q=>{ const d=detail.find(x=>x.q_id===q.id)||{}; const base={ question:q.question, chosen:d.chosen, correct:d.correct }; if(revealFull){ base.answer=Number(q.answer); base.choices=q.choices; base.explain=q.explain||''; } return base; });
    }
    return { ok:true, score, total, percent, passed, attempt_no, attempts_left:attemptsLeft, pass_percent:Number(ex.pass_percent||80), show_result:ex.show_result, reveal:revealFull, review, discipline:disc };
  }
  // ---------- ★ 23 ก.ย. 69 — ผลสอบ → คะแนนวินัย ----------
  //  ตั้งค่าที่ชุดข้อสอบ: disc_enabled / disc_threshold (ว่าง = ใช้เกณฑ์ผ่าน) / disc_points / disc_basis
  //  disc_basis: 'first' ยึดครั้งแรกเป็นหลัก (ตัดสินครั้งเดียว ทำใหม่ทีหลังไม่คืนคะแนน)
  //              'best'  ยึดคะแนนดีที่สุด · 'last' ยึดครั้งล่าสุด — สองแบบนี้ถ้าสอบใหม่แล้วผ่าน ระบบคืนคะแนนให้เอง
  //  กันหักซ้ำด้วย ref = 'exam:<examId>:<empId>' บนตาราง score_events
  async function applyExamDiscipline(ex, emp){
    if(!ex || ex.disc_enabled!==true) return null;
    const pts=Math.abs(parseInt(ex.disc_points,10)||0);
    const bonus=Math.abs(parseInt(ex.disc_bonus_points,10)||0);
    if(!pts && !bonus) return null;
    const thr=(ex.disc_threshold!=null && ex.disc_threshold!=='') ? Number(ex.disc_threshold) : Number(ex.pass_percent||80);
    const bthr=(ex.disc_bonus_min!=null && ex.disc_bonus_min!=='') ? Number(ex.disc_bonus_min) : Number(ex.pass_percent||80);
    const basis=['first','best','last'].includes(ex.disc_basis)?ex.disc_basis:'first';
    const { data: ats }=await sb.from('exam_attempts').select('attempt_no,percent').eq('exam_id',ex.id).eq('emp_id',emp.emp_id);
    const list=(ats||[]).slice().sort((a,b)=>Number(a.attempt_no||0)-Number(b.attempt_no||0));
    if(!list.length) return null;
    let usePct, useLabel;
    if(basis==='best'){ usePct=Math.max(...list.map(a=>Number(a.percent)||0)); useLabel='คะแนนดีที่สุด'; }
    else if(basis==='last'){ usePct=Number(list[list.length-1].percent)||0; useLabel='คะแนนครั้งล่าสุด'; }
    else { usePct=Number(list[0].percent)||0; useLabel='คะแนนครั้งแรก'; }
    const title=String(ex.title||'แบบทดสอบ').slice(0,60);
    const out={ basis, used_percent:usePct, threshold:thr, bonus_min:bthr };
    // ---- หักคะแนน: ได้ต่ำกว่าเกณฑ์ ----
    if(pts){
      const ref='exam:'+ex.id+':'+emp.emp_id;
      const { data: exist }=await sb.from('score_events').select('id').eq('ref',ref).limit(1);
      const has=(exist||[])[0];
      out.points=pts;
      if(usePct < thr && !has){
        await addExamScoreEvent({ emp, ref, rule_key:'exam_fail', points:-pts,
          label:'สอบไม่ผ่านเกณฑ์: '+title, note:useLabel+' '+usePct+'% (เกณฑ์ '+thr+'%)' });
        out.deducted=true;
      } else if(usePct >= thr && has && basis!=='first'){
        // ยึดครั้งแรก = ตัดสินครั้งเดียว ไม่คืนคะแนนแม้สอบใหม่ผ่าน
        await sb.from('score_events').delete().eq('id', has.id);
        try{ await sb.from('emp_notifications').delete().eq('ref','score:'+has.id); }catch(_e){}
        out.deducted=false; out.restored=true;
      } else out.deducted=!!has;
    }
    // ---- บวกคะแนน: สอบผ่านเกณฑ์ที่ตั้งไว้ ----
    if(bonus){
      const bref='exampass:'+ex.id+':'+emp.emp_id;
      const { data: bex }=await sb.from('score_events').select('id').eq('ref',bref).limit(1);
      const bhas=(bex||[])[0];
      out.bonus_points=bonus;
      if(usePct >= bthr && !bhas){
        await addExamScoreEvent({ emp, ref:bref, rule_key:'exam_pass', points:bonus,
          label:'สอบผ่านเกณฑ์: '+title, note:useLabel+' '+usePct+'% (เกณฑ์บวกคะแนน '+bthr+'%)' });
        out.bonus_added=true;
      } else if(usePct < bthr && bhas && basis!=='first'){
        await sb.from('score_events').delete().eq('id', bhas.id);
        try{ await sb.from('emp_notifications').delete().eq('ref','score:'+bhas.id); }catch(_e){}
        out.bonus_added=false; out.bonus_removed=true;
      } else out.bonus_added=!!bhas;
    }
    return out;
  }
  // บันทึกรายการคะแนน (บวก/ลบ) จากผลสอบ + แจ้งเตือนพนักงานให้รู้เหตุผล
  async function addExamScoreEvent({ emp, ref, rule_key, label, note, points }){
    const { data: ins }=await sb.from('score_events').insert({
      emp_id: emp.emp_id, event_date: bangkokDate(), rule_key, label, points, note, ref,
      created_by: 'ระบบแบบทดสอบ',
    }).select('id').maybeSingle();
    try{
      await sb.from('emp_notifications').insert({
        emp_id: emp.emp_id, kind: points>0?'score_add':'score_deduct',
        title: points>0 ? ('🎉 ได้รับคะแนนเพิ่ม '+points+' คะแนน') : ('คะแนนวินัยถูกหัก '+Math.abs(points)+' คะแนน'),
        body: 'เหตุผล: '+label+'\n'+note+'\nดูคะแนนรวมล่าสุดในหน้า "สถานะของฉัน"',
        ref: ins ? ('score:'+ins.id) : 'score', created_by: 'ระบบแบบทดสอบ',
      });
    }catch(_e){}
    return ins;
  }
  // พนักงานที่ได้รับมอบหมายเชลฟ์ สร้างโฟลเดอร์ QA เองได้ (เดือนปัจจุบัน)
  async function qaCreateFolder({ empId, title, target_month, note }){
    const emp=await lookupEmployee(empId); if(!emp) throw new Error('ไม่พบรหัสพนักงานนี้');
    const month=(target_month||bangkokDate().slice(0,7));
    // ต้องมีสิทธิ์: ได้รับมอบหมายเชลฟ์อย่างน้อย 1 รายการในเดือนนี้
    const { data: asg }=await sb.from('shelf_assignments').select('id').eq('emp_id', empId).eq('month', month).limit(1);
    if(!asg||!asg.length) throw new Error('ยังไม่ได้รับมอบหมายเชลฟ์ในเดือนนี้ จึงยังสร้างโฟลเดอร์ไม่ได้');
    const t=(title||('QA เชลฟ์ '+month)).trim();
    const _ins={ title:t, target_month:month, note:(note||'').trim()||null, created_by:(emp.nickname||emp.name||'พนักงาน'), active:true };
    if(await _qaHasBranch()) _ins.branch_id = emp.branch_id||null;   // ★ ใบใหม่ผูกสาขาคนสร้างเสมอ
    const { data: folder, error }=await sb.from('qa_folders').insert(_ins).select('id').single();
    if(error) throw error;
    const { error:e2 }=await sb.from('qa_folder_assignees').insert({ folder_id:folder.id, emp_id:emp.emp_id, branch_id:emp.branch_id||null });
    if(e2) throw e2;
    return { ok:true, id:folder.id };
  }

  // ---------- เช็กลิสต์รับตรวจ SCA ----------
  // ★ 6 พ.ย. 69 — เนื้อหาแบบตรวจอยู่ในฐานข้อมูล ไม่ฝังในหน้าเว็บ เพราะ repo เป็นสาธารณะ
  //   ทั้งสามฟังก์ชันจึงเรียกผ่าน RPC ที่ตรวจรหัสพนักงานก่อน ไม่ได้ select ตารางตรง ๆ
  //   (ดู supabase/sca_setup.sql — ตาราง sca_items ปิดสิทธิ์ของ anon ไว้)
  function _scaThrow(r, err){
    if(err) throw new Error(err.message||'เชื่อมต่อฐานข้อมูลไม่ได้');
    if(!r) throw new Error('ไม่ได้รับข้อมูลจากระบบ');
    if(r.ok===false) throw new Error(r.error||'ทำรายการไม่สำเร็จ');
    return r;
  }
  async function getScaChecklist(empId, cycle){
    const { data, error } = await sb.rpc('sca_checklist', {
      p_emp_id: String(empId||'').trim(), p_cycle: cycle||null });
    return _scaThrow(data, error);
  }
  async function saveScaTick(empId, d){
    d = d || {};
    const { data, error } = await sb.rpc('sca_tick', {
      p_emp_id: String(empId||'').trim(),
      p_shift:  String(d.shift||'day'),
      p_role:   String(d.role||''),
      p_item_id: Number(d.item_id),
      p_kind:   String(d.kind||'p'),
      p_idx:    Number(d.idx)||0,
      p_done:   !!d.done });
    return _scaThrow(data, error);
  }
  async function clearScaTicks(empId, shift, role){
    const { data, error } = await sb.rpc('sca_clear', {
      p_emp_id: String(empId||'').trim(), p_shift: String(shift||'day'), p_role: String(role||'') });
    return _scaThrow(data, error);
  }
  async function getScaProgress(empId, cycle){
    const { data, error } = await sb.rpc('sca_progress', {
      p_emp_id: String(empId||'').trim(), p_cycle: cycle||null });
    return _scaThrow(data, error);
  }
  // ★ 6 พ.ย. 69 — ทางเข้าของฝ่ายบุคคล
  //   HR ไม่มีรหัสพนักงาน จึงยืนยันด้วยรหัสผ่าน และต้องระบุสาขาเอง
  //   (การติ๊กผูกกับสาขาเสมอ ส่วน HR ไม่ได้สังกัดสาขาใดสาขาหนึ่ง)
  async function getScaBranchesHr(password){
    const { data, error } = await sb.rpc('sca_branches_hr', { p_password: String(password||'') });
    return _scaThrow(data, error);
  }
  async function getScaChecklistHr(password, branchId, cycle){
    const { data, error } = await sb.rpc('sca_checklist_hr', {
      p_password: String(password||''), p_branch_id: String(branchId||''), p_cycle: cycle||null });
    return _scaThrow(data, error);
  }
  async function saveScaTickHr(password, branchId, d){
    d = d || {};
    const { data, error } = await sb.rpc('sca_tick_hr', {
      p_password: String(password||''), p_branch_id: String(branchId||''),
      p_shift: String(d.shift||'day'), p_role: String(d.role||''),
      p_item_id: Number(d.item_id), p_kind: String(d.kind||'p'),
      p_idx: Number(d.idx)||0, p_done: !!d.done });
    return _scaThrow(data, error);
  }
  async function clearScaTicksHr(password, branchId, shift, role){
    const { data, error } = await sb.rpc('sca_clear_hr', {
      p_password: String(password||''), p_branch_id: String(branchId||''),
      p_shift: String(shift||'day'), p_role: String(role||'') });
    return _scaThrow(data, error);
  }

  // ---------- งานพิเศษ: ดูแลเชลฟ์ประจำเดือน (พนักงาน) ----------
  // ================= สอนงานพนักงานใหม่ (OJT) — ฝั่งพนักงาน =================
  // ★ 3 ธ.ค. 69 — คนใหม่เห็นแผนของตัวเองก่อนเข้ากะ และกดรับทราบผลรายข้อ
  //   กระดาษมีลายเซ็นพนักงานแค่ท้ายใบใบเดียว ตอนทุกอย่างจบไปแล้ว
  //   ⚠ หัวข้ออยู่ในตาราง ojt_skills (ลิขสิทธิ์ CP ALL) ไม่มีข้อความใดอยู่ในโค้ดนี้
  // ★ 11 ธ.ค. 69 — ระดับ 4 = สอนแล้วแต่ยังไม่เกิดงานจริงให้วัดผล (ไม่คิดคะแนน · รับรองจบไม่ได้)
  const OJT_LV_TH = { 1:'ปรับปรุง', 2:'ปฏิบัติได้ตามมาตรฐาน', 3:'ปฏิบัติได้คล่องแคล่ว', 4:'สอนแล้ว · ยังวัดผลไม่ได้' };
  const OJT_MEASURED = lv => { const n=Number(lv)||0; return n>=1 && n<=3; };

  async function ojtMine(empId){
    const id=String(empId||'').trim();
    if(!id) return { enrolled:false };
    try{
      // ★ 11 ธ.ค. 69 — คนหนึ่งมีใบสอนงานได้หลายใบ (พนักงานร้าน / ผู้ช่วย)
      //   หน้าพนักงานโชว์ใบที่ยังไม่จบก่อน ถ้าจบหมดแล้วโชว์ใบล่าสุด
      const { data:ens, error:e0 }=await sb.from('ojt_enrollments').select('*').eq('emp_id', id).order('id');
      if(e0 || !ens || !ens.length) return { enrolled:false };   // ยังไม่ได้ติดตั้ง/ยังไม่เปิดใบ → หน้าลงเวลาต้องไม่พัง
      const en = ens.find(x=>x.status!=='certified') || ens[ens.length-1];
      const ver=en.version||'2026', today=bangkokDate();
      const [skR, plR, mkR, atR, spR]=await Promise.all([
        sb.from('ojt_skills').select('id,seq,group_seq,group_name,title').eq('version',ver).eq('active',true).order('seq'),
        sb.from('ojt_plan_days').select('day_no,title,topics,skill_seqs,is_rest,is_review').eq('version',ver).order('day_no'),
        sb.from('ojt_marks').select('*').eq('enroll_id', en.id),
        sb.from('attendance').select('work_date').eq('emp_id', id).not('check_in','is',null)
          .gte('work_date', en.start_date).lte('work_date', today),
        sb.from('ojt_skip_days').select('work_date,reason').eq('enroll_id', en.id),
      ]);
      const skills=skR.data||[], plan=plR.data||[], marks=mkR.data||[], skips=spR.data||[];
      const byId={}; marks.forEach(m=>{ byId[m.skill_id]=m; });
      const workDays=[...new Set((atR.data||[]).map(r=>r.work_date))];
      const teachDays=[...new Set(marks.map(m=>m.taught_on))];

      // ความคืบหน้ารายหมวด (6 หมวดตามฟอร์ม)
      const gm={};
      skills.forEach(s=>{
        const k=s.group_seq+'|'+s.group_name;
        const o=gm[k]||(gm[k]={ group_seq:s.group_seq, name:s.group_name, n:0, lv3:0, lv2:0, lv1:0, lv4:0 });
        o.n++; const m=byId[s.id]; if(m && o['lv'+m.level]!=null) o['lv'+m.level]++;
      });

      // วันสอนที่เท่าไร — นับจากวันที่สอนจริง ไม่ใช่วันปฏิทิน
      const planNo=Math.min(plan.length||30, teachDays.length+1);
      const row=plan.find(x=>x.day_no===planNo)||null;
      const seqs=row?(row.skill_seqs||[]):[];
      const dueDate=en.extend_to||en.due_date;

      // รอรับทราบ — เฉพาะข้อที่ ผจก.ยืนยันแล้ว (ของที่ยังรอยืนยันไม่ต้องให้พนักงานเห็น)
      const ack=marks.filter(m=>m.confirmed_at && !m.ack_at).map(m=>{
        const s=skills.find(x=>String(x.id)===String(m.skill_id))||{};
        return { mark_id:m.id, seq:s.seq||0, title:s.title||'', level:m.level,
                 level_text:OJT_LV_TH[m.level]||'', on:m.taught_on, by:m.taught_by_name||'', note:m.note||'' };
      }).sort((a,b)=>a.seq-b.seq);

      return { enrolled:true, status:en.status, emp_name:en.emp_name,
        start_date:en.start_date, due_date:dueDate,
        days_left:Math.round((Date.parse(dueDate+'T00:00:00Z')-Date.parse(today+'T00:00:00Z'))/86400000),
        cal_day:Math.max(1,Math.round((Date.parse(today+'T00:00:00Z')-Date.parse(en.start_date+'T00:00:00Z'))/86400000)+1),
        period:en.period_days||30,
        work_days:workDays.length, teach_days:teachDays.length,
        skip_days:skips.length,
        plan_day:planNo, plan_total:plan.length,
        plan_title:row?(row.title||''):'', plan_topics:row?(row.topics||[]):[],
        plan_rest:!!(row&&row.is_rest), plan_review:!!(row&&row.is_review),
        today_skills:skills.filter(s=>seqs.includes(s.seq))
          .map(s=>({ seq:s.seq, title:s.title, done:!!(byId[s.id]&&OJT_MEASURED(byId[s.id].level)),
                     pending:!!(byId[s.id]&&Number(byId[s.id].level)===4) })),
        // ★ 11 ธ.ค. 69 — done/score/full นับเฉพาะข้อที่วัดผลได้จริง · ระดับ 4 ตัดออกทั้งตัวตั้งและตัวหาร
        done:marks.filter(m=>OJT_MEASURED(m.level)).length, touched:marks.length, count:skills.length,
        score:marks.reduce((a,m)=>a+(OJT_MEASURED(m.level)?Number(m.level):0),0),
        full:Math.max(0, skills.length - marks.filter(m=>Number(m.level)===4).length)*3,
        redo:skills.filter(s=>byId[s.id]&&byId[s.id].level===1).map(s=>({seq:s.seq,title:s.title})),
        pending:skills.filter(s=>byId[s.id]&&Number(byId[s.id].level)===4).map(s=>({seq:s.seq,title:s.title})),
        groups:Object.values(gm).sort((a,b)=>a.group_seq-b.group_seq),
        ack, certified_at:en.certified_at, total_score:en.total_score };
    }catch(e){ return { enrolled:false }; }
  }

  // พนักงานกดรับทราบผลรายข้อ — ตรวจว่าเป็นใบของตัวเองจริงก่อนเขียน
  async function ojtAck(empId, markId){
    const id=String(empId||'').trim(), mid=Number(markId);
    if(!id||!mid) throw new Error('ข้อมูลไม่ครบ');
    const { data:mk }=await sb.from('ojt_marks').select('id,enroll_id,ack_at').eq('id',mid).maybeSingle();
    if(!mk) throw new Error('ไม่พบรายการนี้');
    const { data:en }=await sb.from('ojt_enrollments').select('id,emp_id').eq('id',mk.enroll_id).maybeSingle();
    if(!en||String(en.emp_id)!==id) throw new Error('รายการนี้ไม่ใช่ของคุณ');
    if(mk.ack_at) return { ok:true, already:true };
    const { error }=await sb.from('ojt_marks').update({ ack_at:new Date().toISOString() }).eq('id',mid);
    if(error) throw error;
    return { ok:true };
  }

  // ============================================================
  // สอนงานพนักงานใหม่ — ฝั่งแอปพนักงาน (หน้างานผลัด)            ★ 4 ธ.ค. 69
  //   ของเดิมติ๊กสอนงานได้เฉพาะหน้า HR/ผจก. ซึ่งต้องมี PIN ผจก.
  //   ผู้ช่วยผู้จัดการ/หัวหน้าผลัดจึงติ๊กไม่ได้เลย ทั้งที่เป็นคนสอนจริงหน้างาน
  //   ตรงนี้เปิดให้ติ๊กจากแอปพนักงานด้วยรหัสของตัวเอง — กติกาการยืนยันยังเหมือนเดิม
  //   ผจก.ติ๊ก = ยืนยันในตัว · ผู้ช่วย/หัวหน้าผลัดติ๊ก = รอ ผจก.ยืนยัน · รับรองจบยังอยู่ที่ ผจก.
  // ============================================================
  const _OJT_ASSIST_POS = /ผู้ช่วยผู้จัดการ/;
  // ใครสอนได้บ้างในสาขานั้นวันนั้น
  async function _ojtTeacher(empId){
    const emp = await lookupEmployee(empId);
    if(!emp) throw new Error('ไม่พบรหัสพนักงานนี้');
    let ctx={}; try{ ctx = await _shiftCtx(emp) || {}; }catch(e){}
    const branch = ctx.branch || emp.branch_id || '';
    const today  = ctx.workDate || bangkokDate();
    const group  = ctx.group || '';
    let position='';
    try{
      const { data } = await sb.from(await _EMPT()).select('position').eq('emp_id', emp.emp_id).maybeSingle();
      position = (data && data.position) || '';
    }catch(e){ /* ฐานข้อมูลเก่าที่ยังไม่มีคอลัมน์ position */ }
    let isLead=false;
    if(branch && group){
      try{
        const { data } = await sb.from('shift_leads').select('emp_id')
          .eq('work_date',today).eq('branch_id',branch).eq('shift_id',group).maybeSingle();
        isLead = !!(data && String(data.emp_id)===String(emp.emp_id));
      }catch(e){}
    }
    // ★ 5 ธ.ค. 69 — ผู้คุมผลัดประจำวัน (shift_controllers) ก็สอนงานหน้าร้านจริง → ติ๊กผลได้ด้วย
    let isCtrl=false;
    if(branch){
      try{
        const { data } = await sb.from('shift_controllers').select('emp_id')
          .eq('work_date',today).eq('branch_id',branch).maybeSingle();
        isCtrl = !!(data && String(data.emp_id)===String(emp.emp_id));
      }catch(e){}
    }
    const isMgr = emp.is_manager===true;
    // ★ 5 ธ.ค. 69 — ดูสิทธิ์จากตำแหน่ง (emp_positions) ก่อน · ไม่มีตาราง = จับคำแบบเดิม
    const _capTeach = await _posCan(position, 'teach_ojt');
    const _capConf  = await _posCan(position, 'confirm_ojt');
    const isAssist = (_capTeach===null) ? _OJT_ASSIST_POS.test(String(position||'')) : (_capTeach===true);
    const canConfirm = isMgr || (_capConf===true);
    const role = isMgr ? 'ผู้จัดการร้าน'
      : (isAssist ? (position||'ผู้ช่วยผู้จัดการร้าน')
      : (isLead ? 'หัวหน้าผลัดวันนี้'
      : (isCtrl ? 'ผู้คุมผลัดวันนี้' : '')));
    return { emp, branch, today, group, position, is_mgr:isMgr, can_confirm:canConfirm,
             can_teach: !!(isMgr || isAssist || isLead || isCtrl), role };
  }
  // รายชื่อพนักงานใหม่ที่กำลังสอนอยู่ในสาขานี้
  async function ojtTeachBoard(empId){
    const t = await _ojtTeacher(empId);
    if(!t.branch) return { can_teach:false, role:t.role, rows:[], reason:'วันนี้ยังไม่รู้ว่าคุณอยู่สาขาไหน' };
    let ens=[];
    try{
      const { data, error } = await sb.from('ojt_enrollments').select('*')
        .eq('branch_id', t.branch).eq('status','open').order('start_date');
      if(error) return { can_teach:t.can_teach, role:t.role, rows:[], not_installed:true };
      ens = data||[];
    }catch(e){ return { can_teach:t.can_teach, role:t.role, rows:[], not_installed:true }; }
    ens = ens.filter(e=>String(e.emp_id)!==String(t.emp.emp_id));   // สอนตัวเองไม่ได้
    if(!ens.length) return { can_teach:t.can_teach, role:t.role, branch:t.branch, rows:[] };
    const vers=[...new Set(ens.map(e=>e.version||'2026'))];
    const [skR, mkR] = await Promise.all([
      sb.from('ojt_skills').select('id,version,seq').in('version',vers).eq('active',true),
      sb.from('ojt_marks').select('enroll_id,level,confirmed_at,taught_on').in('enroll_id', ens.map(e=>e.id)),
    ]);
    const nSkill={}; (skR.data||[]).forEach(s=>{ nSkill[s.version]=(nSkill[s.version]||0)+1; });
    const by={}; (mkR.data||[]).forEach(m=>{ (by[m.enroll_id]=by[m.enroll_id]||[]).push(m); });
    const today=t.today;
    const rows=ens.map(e=>{
      const ms=by[e.id]||[];
      const due=e.extend_to||e.due_date;
      return { enroll_id:e.id, emp_id:e.emp_id, emp_name:e.emp_name||e.emp_id,
        start_date:e.start_date, due_date:due,
        days_left: Math.round((Date.parse(due+'T00:00:00Z')-Date.parse(today+'T00:00:00Z'))/86400000),
        done:ms.filter(m=>OJT_MEASURED(m.level)).length, touched:ms.length,
        pending:ms.filter(m=>Number(m.level)===4).length,
        count:nSkill[e.version||'2026']||0,
        wait_confirm: ms.filter(m=>!m.confirmed_at).length,
        taught_today: ms.some(m=>String(m.taught_on)===today),
        trainer_name:e.trainer_name||'' };
    });
    return { can_teach:t.can_teach, role:t.role, branch:t.branch, is_mgr:t.is_mgr, can_confirm:t.can_confirm, rows };
  }
  // เปิดใบสอนงาน 1 ใบ — หัวข้อทั้งหมด + ผลที่ติ๊กไว้แล้ว + แผนของวันนี้
  async function ojtTeachGet(empId, enrollId){
    const t = await _ojtTeacher(empId);
    const { data:en } = await sb.from('ojt_enrollments').select('*').eq('id', Number(enrollId)).maybeSingle();
    if(!en) throw new Error('ไม่พบใบสอนงาน');
    if(String(en.branch_id||'')!==String(t.branch||'')) throw new Error('ใบนี้เป็นของสาขาอื่น');
    if(String(en.emp_id)===String(t.emp.emp_id)) throw new Error('ใบสอนงานของตัวเอง ดูได้ที่หน้าข้อมูลพนักงาน');
    const ver=en.version||'2026';
    const [skR, mkR, plR] = await Promise.all([
      sb.from('ojt_skills').select('id,seq,group_seq,group_name,title,hint,need_photo').eq('version',ver).eq('active',true).order('seq'),
      sb.from('ojt_marks').select('*').eq('enroll_id', en.id),
      sb.from('ojt_plan_days').select('day_no,title,topics,skill_seqs,is_rest,is_review').eq('version',ver).order('day_no'),
    ]);
    const skills=skR.data||[], marks=mkR.data||[], plan=plR.data||[];
    const byId={}; marks.forEach(m=>{ byId[m.skill_id]=m; });
    const teachDays=[...new Set(marks.map(m=>m.taught_on))];
    const planNo=Math.min(plan.length||30, teachDays.length+1);
    const prow=plan.find(x=>x.day_no===planNo)||null;
    const seqs=prow?(prow.skill_seqs||[]):[];
    return {
      can_teach:t.can_teach, role:t.role, is_mgr:t.is_mgr, can_confirm:t.can_confirm, shift:t.group,
      en:{ id:en.id, emp_id:en.emp_id, emp_name:en.emp_name||en.emp_id, status:en.status,
           start_date:en.start_date, due_date:en.extend_to||en.due_date, trainer_name:en.trainer_name||'' },
      plan_day:planNo, plan_total:plan.length, plan_title:prow?(prow.title||''):'',
      plan_topics:prow?(prow.topics||[]):[], plan_rest:!!(prow&&prow.is_rest), plan_review:!!(prow&&prow.is_review),
      today_seqs:seqs,
      skills: skills.map(s=>{
        const m=byId[s.id]||null;
        return { id:s.id, seq:s.seq, group_seq:s.group_seq, group_name:s.group_name,
          title:s.title, hint:s.hint||'', need_photo:!!s.need_photo,
          mark: m ? { level:m.level, level_text:OJT_LV_TH[m.level]||'', taught_on:m.taught_on,
                      by:m.taught_by_name||'', note:m.note||'', photos:m.photos||[],
                      attempt:m.attempt||1, confirmed:!!m.confirmed_at, confirmed_by:m.confirmed_by||'',
                      acked:!!m.ack_at } : null };
      }),
      done:marks.filter(m=>OJT_MEASURED(m.level)).length, touched:marks.length, count:skills.length,
      pending:marks.filter(m=>Number(m.level)===4).length,
      wait_confirm: marks.filter(m=>!m.confirmed_at).length,
    };
  }
  // ติ๊กผลสอนงาน 1 ข้อ
  async function ojtTeachMark({ empId, enroll_id, skill_id, level, note, photos }){
    const t = await _ojtTeacher(empId);
    if(!t.can_teach) throw new Error('ติ๊กผลสอนงานได้เฉพาะผู้จัดการร้าน ผู้ช่วยผู้จัดการร้าน หัวหน้าผลัด และผู้คุมผลัดของวันนั้น');
    const lv=Number(level);
    if(![1,2,3,4].includes(lv)) throw new Error('เลือกผลประเมินก่อน (1 / 2 / 3 หรือ "ยังวัดผลไม่ได้")');
    const { data:en } = await sb.from('ojt_enrollments').select('*').eq('id', Number(enroll_id)).maybeSingle();
    if(!en) throw new Error('ไม่พบใบสอนงาน');
    if(String(en.branch_id||'')!==String(t.branch||'')) throw new Error('ใบนี้เป็นของสาขาอื่น');
    if(String(en.emp_id)===String(t.emp.emp_id)) throw new Error('ติ๊กให้ตัวเองไม่ได้');
    if(en.status==='certified') throw new Error('ใบนี้รับรองจบไปแล้ว แก้ไม่ได้');
    const { data:sk } = await sb.from('ojt_skills').select('id,title,seq').eq('id', Number(skill_id)).maybeSingle();
    if(!sk) throw new Error('ไม่พบหัวข้อนี้');
    const { data:cur } = await sb.from('ojt_marks').select('*').eq('enroll_id', en.id).eq('skill_id', sk.id).maybeSingle();
    const attempt = cur ? (Number(cur.attempt)||1)+1 : 1;
    // รูปประกอบ (ถ้ามี) — อัปขึ้น storage แล้วเก็บเป็น URL เหมือนที่อื่นในระบบ
    const urls=[];
    for(const ph of (Array.isArray(photos)?photos.slice(0,6):[])){
      if(typeof ph==='string' && ph.startsWith('data:')){
        try{ urls.push(await uploadPhoto('employee-docs','ojt/'+en.id+'_'+sk.id+'_'+Date.now()+'_'+urls.length+'.jpg', ph)); }catch(e){}
      } else if(typeof ph==='string' && ph) urls.push(ph);
    }
    const nowIso=new Date().toISOString();
    const who=t.emp.nickname||t.emp.name||String(empId);
    const row={ enroll_id:en.id, skill_id:sk.id, level:lv,
      taught_on:t.today, taught_at:nowIso,
      taught_by:t.emp.emp_id, taught_by_name:who,
      shift:String(t.group||'').slice(0,20),
      note:String(note||'').slice(0,500),
      photos:urls,
      attempt,
      confirmed_by: (t.can_confirm||t.is_mgr) ? who : null,
      confirmed_at: (t.can_confirm||t.is_mgr) ? nowIso : null,
      ack_at:null,
      updated_at:nowIso };
    const { error } = await sb.from('ojt_marks').upsert(row, { onConflict:'enroll_id,skill_id' });
    if(error) throw error;
    try{ await sb.from('ojt_mark_log').insert({ enroll_id:en.id, skill_id:sk.id, level:lv,
      taught_on:t.today, taught_by:t.emp.emp_id, taught_by_name:who,
      shift:row.shift, note:row.note, attempt }); }catch(e){}
    try{ await sb.from('ojt_skip_days').delete().eq('enroll_id', en.id).eq('work_date', t.today); }catch(e){}
    try{ await sb.from('activity_log').insert({ action:'ประเมินสอนงาน OJT (หน้างาน)', emp_id:en.emp_id,
      detail:'ข้อ '+(sk.seq||sk.id)+' '+(lv===4?'สอนแล้ว · ยังวัดผลไม่ได้':('ระดับ '+lv))
        +(attempt>1?(' · ครั้งที่ '+attempt):''), actor:who }); }catch(e){}
    return { ok:true, level:lv, attempt, need_confirm: !(t.can_confirm||t.is_mgr) };
  }

  // ★ 24 ธ.ค. 69 — รวมคำขอที่ซ้อนกันให้เหลือครั้งเดียว
  //   หน้ารับ-ส่งผลัดเรียก getMyShelves เอง และ getMyAssignments ก็เรียกซ้ำอีกรอบ
  //   เก็บเฉพาะ "คำขอที่กำลังวิ่งอยู่" ไม่ได้เก็บผลลัพธ์ไว้ใช้ซ้ำ
  //   พอคำขอจบ ลบทิ้งทันที — ครั้งถัดไปยิงใหม่เสมอ จึงไม่มีทางได้ข้อมูลเก่าค้าง
  const _shvFlight = {};
  async function getMyShelves(empId){
    const _k = String(empId||'');
    if(_shvFlight[_k]) return _shvFlight[_k];
    const _p = _getMyShelves(empId);
    _shvFlight[_k] = _p;
    _p.then(()=>{ delete _shvFlight[_k]; }, ()=>{ delete _shvFlight[_k]; });
    return _p;
  }
  async function _getMyShelves(empId){
    const emp=await lookupEmployee(empId); if(!emp) throw new Error('ไม่พบรหัสพนักงานนี้');
    const month=bangkokDate().slice(0,7); const today=bangkokDate();
    const { data: asg }=await sb.from('shelf_assignments').select('*').eq('emp_id', empId).eq('month', month);
    const rowsA=asg||[]; if(!rowsA.length) return { emp, month, rows:[] };
    const ids=[...new Set(rowsA.map(a=>a.shelf_id))];
    // ★ 22 ก.ย. 69 — ประวัติการตรวจของเชลฟ์นั้น "ของทุกคน" (ก่อนวันนี้ · 30 วัน · สูงสุด 5 ครั้ง/เชลฟ์) ให้คนถัดไปทำต่อได้ถูก
    const since30=new Date(new Date(today+'T00:00:00').getTime()-30*86400000).toISOString().slice(0,10);
    const [shR, ckR, hsR]=await Promise.all([
      sb.from('shelves').select('*').in('id', ids),
      sb.from('shelf_checks').select('*').eq('emp_id', empId).eq('check_date', today).in('shelf_id', ids),
      sb.from('shelf_checks').select('shelf_id,emp_id,check_date,status,note,review_note,review_markup,reviewer,reviewed_at,items').in('shelf_id', ids).lt('check_date', today).gte('check_date', since30).order('check_date',{ascending:false}).limit(ids.length*8),
    ]);
    const shBy={}; (shR.data||[]).forEach(s=>{ shBy[s.id]=s; });
    const ckBy={}; (ckR.data||[]).forEach(c=>{ ckBy[c.shelf_id]=c; });
    const hsBy={}; const hsEmp=new Set();
    (hsR.data||[]).forEach(h=>{ const a=hsBy[h.shelf_id]||(hsBy[h.shelf_id]=[]); if(a.length<5){ a.push(h); if(h.emp_id) hsEmp.add(h.emp_id); } });
    const hsNm={};
    if(hsEmp.size){ try{ const { data: es }=await sb.from(await _EMPT()).select('emp_id,name,nickname').in('emp_id',[...hsEmp]); (es||[]).forEach(e=>{ hsNm[e.emp_id]=e.nickname||e.name||e.emp_id; }); }catch(_e){} }
    const DEF_CL=['ทำความสะอาดเชลฟ์เรียบร้อย','จัดเรียงสินค้าหน้าตรง เต็มชั้น','FIFO — สินค้าตรงป้ายราคา','ตรวจวันหมดอายุครบทุกแถว'];
    const rows=rowsA.map(a=>{ const s=shBy[a.shelf_id]||{}; const cl=(Array.isArray(s.checklist)&&s.checklist.length)?s.checklist:DEF_CL; return {
      assignment_id:a.id, shelf_id:a.shelf_id, shelf_code:s.shelf_code||'', name:s.name||('#'+a.shelf_id),
      branch_id:a.branch_id||s.branch_id||null, detail:a.detail||'', checklist:cl, today_check:ckBy[a.shelf_id]||null,
      history:(hsBy[a.shelf_id]||[]).slice().reverse().map(h=>{ const it=Array.isArray(h.items)?h.items:[]; return { check_date:h.check_date, emp_name:hsNm[h.emp_id]||h.emp_id||'', status:h.status||'submitted', note:h.note||'', review_note:h.review_note||'', review_markup:Array.isArray(h.review_markup)?h.review_markup:[], reviewer:h.reviewer||'', done:it.filter(x=>x&&x.done).length, total:it.length }; }),
      // ★ 4 ธ.ค. 69 — คอมเมนต์ล่าสุดจากผู้ตรวจ (ผ่านหรือตีกลับก็ตาม) ให้โชว์ก่อนลงมือครั้งถัดไป
      last_review:(function(){ const hs=(hsBy[a.shelf_id]||[]); for(const h of hs){ if(h.review_note || (Array.isArray(h.review_markup)&&h.review_markup.length))
        return { check_date:h.check_date, emp_name:hsNm[h.emp_id]||h.emp_id||'', status:h.status||'', note:h.review_note||'', markup:Array.isArray(h.review_markup)?h.review_markup:[], reviewer:h.reviewer||'' }; } return null; })() };
    }).sort((x,y)=>(x.name>y.name?1:-1));
    // ★ 2 ธ.ค. 69 — ผังร้านของสาขา เพื่อให้พนักงานเห็นว่าเชลฟ์ที่ตัวเองดูแลอยู่ตรงไหน
    //   ห่อ try ไว้: ถ้ายังไม่ได้รัน supabase/shelf_map.sql หน้าเชลฟ์ต้องทำงานเหมือนเดิมทุกอย่าง
    let map=null;
    try{
      const br=emp.branch_id||rowsA.map(a=>a.branch_id).find(Boolean)||null;
      if(br){
        const [mR,allR]=await Promise.all([
          sb.from('branch_maps').select('grid_cols,grid_rows,fixtures').eq('branch_id',br).maybeSingle(),
          sb.from('shelves').select('id,shelf_code,name,active,map_x,map_y,map_w,map_h').eq('branch_id',br),
        ]);
        const blocks=(allR.data||[]).filter(x=>x.active!==false&&x.map_x!=null).map(x=>({
          id:x.id, code:x.shelf_code||'', name:x.name||'',
          x:Number(x.map_x), y:Number(x.map_y), w:Number(x.map_w)||4, h:Number(x.map_h)||1 }));
        if(blocks.length) map={ branch_id:br,
          cols:Number((mR.data||{}).grid_cols)||24, rows:Number((mR.data||{}).grid_rows)||16,
          fixtures:Array.isArray((mR.data||{}).fixtures)?(mR.data||{}).fixtures:[], blocks };
      }
    }catch(e){ map=null; }
    return { emp, month, today, rows, map };
  }
  async function submitShelfCheck({ empId, shelf_id, items, note, photos }){
    const emp=await lookupEmployee(empId); if(!emp) throw new Error('ไม่พบรหัสพนักงานนี้');
    if(!shelf_id) throw new Error('ไม่ระบุเชลฟ์');
    const month=bangkokDate().slice(0,7); const today=bangkokDate();
    const { data: asg }=await sb.from('shelf_assignments').select('id').eq('emp_id', empId).eq('shelf_id', shelf_id).eq('month', month).limit(1);
    if(!asg||!asg.length) throw new Error('เชลฟ์นี้ไม่ได้อยู่ในความรับผิดชอบของคุณเดือนนี้');
    if(!(photos&&photos.length)) throw new Error('กรุณาแนบรูปถ่ายอย่างน้อย 1 รูป');
    // ★ 22 ก.ย. 69 — บังคับบันทึก "ทำถึงไหน / เหลืออะไร" ให้คนถัดไปทำต่อได้
    if(String(note||'').trim().length<5) throw new Error('กรุณาเขียนบันทึกว่าทำถึงไหน / เหลืออะไร (อย่างน้อย 5 ตัวอักษร)');
    const items2=(Array.isArray(items)?items:[]).map(it=>({ label:String(it.label||'').slice(0,120), done:!!it.done }));
    const urls=[];
    for(const p of (photos||[])){ if(p) urls.push(await uploadPhoto('employee-docs','shelf/'+(emp.branch_id||'x')+'_'+shelf_id+'_'+today+'_'+Date.now()+'_'+urls.length+'.jpg', p)); }
    const row={ shelf_id, emp_id:emp.emp_id, branch_id:emp.branch_id||null, check_date:today,
      items:items2, note:(note||'').trim()||null, photos:urls, updated_at:new Date().toISOString(),
      // ส่ง/ส่งใหม่ → กลับเข้าคิว "รอตรวจ" + ล้างผลรีวิวเดิม (คง sent_back_count ไว้เป็นสถิติ)
      status:'submitted', reviewer:null, review_note:null, review_markup:null, reviewed_at:null };
    const { error }=await sb.from('shelf_checks').upsert(row, { onConflict:'shelf_id,emp_id,check_date' });
    if(error) throw error;
    return { ok:true };
  }

  // ============================================================
  // ไรเดอร์: เบิกซ่อมบำรุงรถ (ฝั่งพนักงาน)
  // ============================================================
  async function riderIsRider(empId) {
    const { data } = await sb.from(await _EMPT()).select('is_rider').eq('emp_id', empId).maybeSingle();
    return !!(data && data.is_rider);
  }
  async function riderMyVehicles(empId) {
    const { data } = await sb.from('rider_vehicles').select('*').eq('emp_id', empId).eq('active', true).order('plate');
    return data || [];
  }
  async function riderItems(vehicle) {
    const { data } = await sb.from('rider_maint_items').select('*').eq('enabled', true).order('sort');
    let rows = data || [];
    if (vehicle) rows = rows.filter(it =>
      (!it.applies_cooling || it.applies_cooling === (vehicle.cooling || '')) &&
      (!it.applies_drivetrain || it.applies_drivetrain === (vehicle.drivetrain || '')));
    return rows;
  }
  // เช็คสิทธิ์ฝั่ง client (สรุปให้ไรเดอร์เห็นก่อนยื่น) — server เช็คซ้ำตอนสร้างจริง
  async function riderEligibility({ empId, vehicle, item, odoCurrent }) {
    const out = { ok: true, note: '', used: 0, allowed: null };
    const yStart = bangkokDate().slice(0, 4) + '-01-01';
    const { data: prev } = await sb.from('rider_claims').select('odo_current,created_at,status')
      .eq('emp_id', empId).eq('item_code', item.code)
      .not('status', 'in', '(rejected,cancelled)').gte('created_at', yStart).order('created_at', { ascending: false });
    const list = prev || []; out.used = list.length;
    if (item.cap_basis === 'fixed' && item.per_year_cap != null) {
      out.allowed = Number(item.per_year_cap);
      if (list.length >= Number(item.per_year_cap)) { out.ok = false; out.note = 'ครบเพดานปีนี้แล้ว (' + item.per_year_cap + ') — เกินต้องให้ผู้จัดการพิจารณา'; }
    } else if (item.cap_basis === 'by_distance' && item.interval_km && vehicle) {
      const dist = await riderDistanceYear(vehicle.id);
      if (dist > 0) {
        out.allowed = Math.floor(dist / Number(item.interval_km));
        if (out.allowed > 0 && list.length >= out.allowed) { out.ok = false; out.note = 'ครบจำนวนครั้งตามระยะทางปีนี้ (' + out.allowed + ' ครั้ง)'; }
      }
    }
    const lastOdo = list.find(x => x.odo_current != null);
    const lastKm = lastOdo ? lastOdo.odo_current : (vehicle ? vehicle.odo_start : null);
    if (item.interval_km && odoCurrent != null && lastKm != null) {
      const need = Number(item.interval_km) - (Number(item.early_km) || 0);
      const run = Number(odoCurrent) - Number(lastKm);
      if (run < need) { out.ok = false; out.note = (out.note ? out.note + ' · ' : '') + 'ยังไม่ถึงระยะ (วิ่งไป ' + run.toLocaleString() + '/' + need.toLocaleString() + ' กม.)'; }
    }
    if (item.per_period_months && list.length) {
      const months = (Date.now() - new Date(list[0].created_at).getTime()) / (1000 * 3600 * 24 * 30);
      if (months < Number(item.per_period_months)) { out.ok = false; out.note = (out.note ? out.note + ' · ' : '') + 'ยังไม่ครบรอบ ' + item.per_period_months + ' เดือน'; }
    }
    if (out.ok && !out.note) out.note = 'ผ่านเกณฑ์เบื้องต้น';
    return out;
  }
  async function riderSubmitClaim({ empId, vehicle_id, item_code, odo_current, amount_est, shop_name, reason, photos }) {
    const emp = await lookupEmployee(empId);
    if (!emp) throw new Error('ไม่พบรหัสพนักงานนี้');
    const { data: item } = await sb.from('rider_maint_items').select('*').eq('code', item_code).maybeSingle();
    if (!item) throw new Error('ไม่พบรายการที่เลือก');
    if (!item.enabled) throw new Error('รายการนี้ถูกปิดการเบิก');
    let vehicle = null;
    if (vehicle_id) { const { data } = await sb.from('rider_vehicles').select('*').eq('id', vehicle_id).maybeSingle(); vehicle = data; }
    if (item.require_reason && !String(reason || '').trim()) throw new Error('กรุณาระบุอาการ/เหตุผลการเบิก');
    if (item.require_before_photo && !(photos && photos.before)) throw new Error('กรุณาแนบรูปก่อนซ่อม/เลขไมล์ก่อน');

    const odoCur = odo_current != null && odo_current !== '' && isFinite(Number(odo_current)) ? Math.floor(Number(odo_current)) : null;   // ★ odo_current เป็น int — ตัดทศนิยมหน้าปัด
    const e = await riderEligibility({ empId, vehicle, item, odoCurrent: odoCur });

    // อัปโหลดรูป
    const ph = {};
    for (const k of ['before', 'after', 'part', 'receipt']) {
      const p = photos && photos[k];
      if (!p) continue;
      if (typeof p === 'string' && /^https?:/i.test(p)) ph[k] = p;
      else ph[k] = await uploadPhoto('employee-docs', 'rider/claim_' + k + '_' + empId + '_' + Date.now() + '.jpg', p);
    }
    // เลขที่ RC-<พ.ศ.>-####
    const yrBE = new Date().getFullYear() + 543, pre = 'RC-' + yrBE + '-';
    const { data: all } = await sb.from('rider_claims').select('claim_no').like('claim_no', pre + '%');
    let mx = 0; (all || []).forEach(r => { const n = parseInt(String(r.claim_no).slice(pre.length), 10); if (isFinite(n) && n > mx) mx = n; });
    const claim_no = pre + String(mx + 1).padStart(4, '0');

    const { data: br } = await sb.from('branches').select('name').eq('branch_id', emp.branch_id || '').maybeSingle();
    const cfg = (await sb.from('rider_claim_config').select('*').eq('id', 1).maybeSingle()).data || {};
    const amt = Math.floor(Number(amount_est) || 0);
    const tier = (item.approval_tier && item.approval_tier !== 'auto') ? item.approval_tier
      : (amt <= (cfg.approval_tier1_max || 500) ? 'lead' : amt <= (cfg.approval_tier2_max || 2000) ? 'manager' : 'exec');

    const row = {
      claim_no, emp_id: emp.emp_id, emp_name: emp.name, nickname: emp.nickname || null,
      branch_id: emp.branch_id || null, branch_name: (br && br.name) || null,
      vehicle_id: vehicle_id || null, vehicle_plate: vehicle ? vehicle.plate : null,
      item_code: item.code, item_name: item.name, odo_current: odoCur, amount_est: amt,
      shop_name: shop_name || null, photos: Object.keys(ph).length ? ph : null,
      reason: String(reason || '').trim() || null,
      elig_ok: e.ok, elig_note: e.note, used_this_year: e.used, allowed_this_year: e.allowed,
      status: 'submitted', approval_tier: tier, device: 'employee',
    };
    const { data: ins, error } = await sb.from('rider_claims').insert(row).select('id').maybeSingle();
    if (error) throw error;
    try { await sb.from('rider_claim_events').insert({ claim_id: ins && ins.id, emp_id: emp.emp_id, event: 'submit', actor: emp.name, role: 'emp', note: item.name + (e.ok ? '' : ' ⚠ ' + e.note), amount_after: amt }); } catch (_e) {}
    return { ok: true, claim_no, eligibility: e };
  }
  async function riderMyClaims(empId) {
    const { data } = await sb.from('rider_claims').select('*').eq('emp_id', empId).order('created_at', { ascending: false }).limit(50);
    return data || [];
  }
  // ระยะทางปฏิบัติงานปีนี้ (กม.) = ไมล์สูงสุด − ต่ำสุดของปี
  async function riderDistanceYear(vehicleId) {
    if (!vehicleId) return 0;
    const yStart = bangkokDate().slice(0, 4) + '-01-01';
    const { data } = await sb.from('rider_odometer').select('odo').eq('vehicle_id', vehicleId).gte('log_date', yStart);
    if (!data || data.length < 2) return 0;
    const vals = data.map(r => Number(r.odo)).filter(n => isFinite(n));
    return vals.length < 2 ? 0 : Math.max(...vals) - Math.min(...vals);
  }
  async function riderTodayOdometer(vehicleId) {
    if (!vehicleId) return { start: null, end: null };
    const { data } = await sb.from('rider_odometer').select('phase,odo,gps_ok').eq('vehicle_id', vehicleId).eq('log_date', bangkokDate());
    const map = {}; (data || []).forEach(r => map[r.phase] = r);
    return { start: map.start || null, end: map.end || null };
  }
  async function riderLogOdometer({ empId, vehicle_id, phase, odo, photo, lat, lng }) {
    if (!vehicle_id) throw new Error('ยังไม่เลือกรถ');
    if (odo == null || odo === '') throw new Error('กรอกเลขไมล์');
    const ph = phase === 'end' ? 'end' : 'start';
    const n = parseInt(odo) || 0;
    const { data: veh } = await sb.from('rider_vehicles').select('*').eq('id', vehicle_id).maybeSingle();
    if (!veh) throw new Error('ไม่พบรถ');
    const lastOdo = veh.odo_last != null ? veh.odo_last : veh.odo_start;
    if (lastOdo != null && n < Number(lastOdo)) throw new Error('เลขไมล์ (' + n.toLocaleString() + ') น้อยกว่าครั้งก่อน (' + Number(lastOdo).toLocaleString() + ') — ตรวจสอบอีกครั้ง');
    // GPS อยู่ในรัศมีสาขาไหม — เช็กกับ "สาขาที่ไปทำงานจริงวันนี้" ด้วย ไม่ใช่แค่สาขาประจำของรถ
    //   (กันเคสไรเดอร์ไปวิ่งแทนสาขาอื่น แล้วขึ้น "นอกเขต" ทั้งที่อยู่ที่สาขาที่ไปแทนจริง)
    let gps_ok = null;
    if (lat != null && lng != null) {
      const eid = empId || veh.emp_id || null;
      const brIds = new Set(); if (veh.branch_id) brIds.add(veh.branch_id);   // สาขาประจำของรถ
      if (eid) {
        const today = bangkokDate();
        const [schR, attR] = await Promise.all([
          sb.from('schedules').select('branch_id').eq('emp_id', eid).eq('work_date', today),          // สาขาที่ถูกจัดกะ (รวมไปแทน)
          sb.from('attendance').select('branch_id').eq('emp_id', eid).eq('work_date', today).not('branch_id', 'is', null),   // สาขาที่เช็กอินจริง
        ]);
        (schR.data || []).forEach(s => { if (s.branch_id) brIds.add(s.branch_id); });
        (attR.data || []).forEach(a => { if (a.branch_id) brIds.add(a.branch_id); });
      }
      if (brIds.size) {
        const { data: brs } = await sb.from('branches').select('branch_id,lat,lng,radius_m').in('branch_id', [...brIds]);
        const R = 6371000, toRad = x => x * Math.PI / 180;
        (brs || []).forEach(br => {
          if (br.lat == null || br.lng == null) return;
          const dLat = toRad(br.lat - lat), dLng = toRad(br.lng - lng);
          const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat)) * Math.cos(toRad(br.lat)) * Math.sin(dLng / 2) ** 2;
          const dist = 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
          const ok = dist <= (Number(br.radius_m || 200) + 200);
          gps_ok = (gps_ok === null) ? ok : (gps_ok || ok);   // อยู่ในรัศมีสาขาใดสาขาหนึ่งที่เกี่ยวข้องวันนี้ = ผ่าน
        });
      }
    }
    let photo_url = null;
    if (photo) photo_url = await uploadPhoto('employee-docs', 'rider/odo_' + vehicle_id + '_' + Date.now() + '.jpg', photo);
    const row = { vehicle_id, emp_id: empId || veh.emp_id || null, branch_id: veh.branch_id || null,
      log_date: bangkokDate(), phase: ph, odo: n, photo_url, gps_lat: lat != null ? lat : null, gps_lng: lng != null ? lng : null, gps_ok, device: 'employee' };
    const { error } = await sb.from('rider_odometer').upsert(row, { onConflict: 'vehicle_id,log_date,phase' });
    if (error) throw error;
    if (lastOdo == null || n >= Number(lastOdo)) await sb.from('rider_vehicles').update({ odo_last: n, updated_at: new Date().toISOString() }).eq('id', vehicle_id);
    return { ok: true, gps_ok };
  }

  // ============================================================
  // เบิกค่าน้ำมันไรเดอร์ (เงินหมุนเวียน — หักคืนจากเงินเดือน)
  // ============================================================
  const _DOW_TH = ['อาทิตย์', 'จันทร์', 'อังคาร', 'พุธ', 'พฤหัสบดี', 'ศุกร์', 'เสาร์'];
  const _bkkNow = () => new Date(Date.now() + 7 * 3600 * 1000);       // เวลาไทย
  async function riderFuelConfig() {
    const { data } = await sb.from('rider_fuel_config').select('*').eq('id', 1).maybeSingle();
    return data || { enabled: true, per_claim_max: 500, total_max: 1500, require_odometer: false, open_weekday: 1 };
  }
  async function riderFuelQuota(empId, cycleMonth) {
    const cfg = await riderFuelConfig();
    const m = cycleMonth || _cycleMonth();   // เดือนสิ้นรอบ 21–20
    const { data } = await sb.from('rider_fuel_claims').select('amount,status').eq('emp_id', empId).eq('cycle_month', m).in('status', ['submitted', 'approved']);
    const used = (data || []).reduce((s, r) => s + Number(r.amount || 0), 0);
    const openWd = (cfg.open_weekday == null) ? 1 : Number(cfg.open_weekday);   // ดีฟอลต์ = จันทร์
    const todayWd = _bkkNow().getUTCDay();
    return {
      per_claim_max: Number(cfg.per_claim_max || 500), total_max: Number(cfg.total_max || 1500),
      used, remaining: Math.max(0, Number(cfg.total_max || 1500) - used),
      enabled: cfg.enabled !== false, require_odometer: cfg.require_odometer === true, month: m,
      open_weekday: openWd, is_open_today: todayWd === openWd,
      open_day_th: _DOW_TH[openWd], payout_day_th: _DOW_TH[(openWd + 1) % 7],
    };
  }
  async function riderFuelSubmit({ empId, vehicle_id, amount, odometer, liters, shop_name, receipt, note, lat, lng }) {
    const emp = await lookupEmployee(empId);
    if (!emp) throw new Error('ไม่พบรหัสพนักงานนี้');
    const cfg = await riderFuelConfig();
    if (cfg.enabled === false) throw new Error('ระบบเบิกน้ำมันปิดใช้งานอยู่');
    // เปิดให้เบิกเฉพาะวันที่กำหนด (ดีฟอลต์ = จันทร์) · รับเงินวันถัดไป
    const openWd = (cfg.open_weekday == null) ? 1 : Number(cfg.open_weekday);
    const bkkNow = _bkkNow();
    if (bkkNow.getUTCDay() !== openWd) throw new Error('เบิกค่าน้ำมันได้เฉพาะวัน' + _DOW_TH[openWd] + 'เท่านั้น (วันนี้วัน' + _DOW_TH[bkkNow.getUTCDay()] + ') · เบิกวัน' + _DOW_TH[openWd] + ' รับเงินวัน' + _DOW_TH[(openWd + 1) % 7]);
    const amt = Math.floor(Number(amount) || 0);
    if (amt <= 0) throw new Error('ระบุยอดเบิก');
    if (amt > Number(cfg.per_claim_max || 500)) throw new Error('เบิกได้ครั้งละไม่เกิน ' + Number(cfg.per_claim_max || 500) + ' บาท');
    if (cfg.require_odometer && !(Number(odometer) > 0)) throw new Error('กรอกเลขไมล์');
    if (!receipt) throw new Error('แนบรูปบิลน้ำมัน');
    const month = _cycleMonth();   // เดือนสิ้นรอบ 21–20 (รอบจ่าย) — ไม่ใช่เดือนปฏิทิน
    const q = await riderFuelQuota(empId, month);
    if (amt > q.remaining) throw new Error('เกินวงเงินรวมรอบนี้ (เหลือ ' + q.remaining.toLocaleString() + ' บาท)');
    let vehicle = null;
    if (vehicle_id) { const { data } = await sb.from('rider_vehicles').select('plate').eq('id', vehicle_id).maybeSingle(); vehicle = data; }
    let receipt_url = null;
    if (typeof receipt === 'string' && /^https?:/i.test(receipt)) receipt_url = receipt;
    else receipt_url = await uploadPhoto('employee-docs', 'fuel/' + empId + '_' + Date.now() + '.jpg', receipt);
    const { data: br } = await sb.from('branches').select('name').eq('branch_id', emp.branch_id || '').maybeSingle();
    const yrBE = new Date().getFullYear() + 543, pre = 'RF-' + yrBE + '-';
    const { data: all } = await sb.from('rider_fuel_claims').select('claim_no').like('claim_no', pre + '%');
    let mx = 0; (all || []).forEach(r => { const n = parseInt(String(r.claim_no).slice(pre.length), 10); if (isFinite(n) && n > mx) mx = n; });
    const claim_no = pre + String(mx + 1).padStart(4, '0');
    const row = {
      claim_no, emp_id: emp.emp_id, emp_name: emp.name, nickname: emp.nickname || null,
      branch_id: emp.branch_id || null, branch_name: (br && br.name) || null,
      vehicle_id: vehicle_id || null, vehicle_plate: vehicle ? vehicle.plate : null,
      // ★ 21 ก.ย. 69 — หน้าปัดมอเตอร์ไซค์มีหลักทศนิยม (66085.1) แต่คอลัมน์ odometer เป็น integer
      //   เดิมส่งทศนิยมไปตรง ๆ → Postgres ปฏิเสธ 400 ทุกครั้ง (นุ่มนิ่ม กด 8 ครั้งเช้า 21/09 ไม่ผ่านสักครั้ง)
      //   ตัดทศนิยมทิ้ง — เหมือนหน้าบันทึกเลขไมล์ที่ใช้ parseInt อยู่แล้ว
      amount: amt, odometer: odometer != null && odometer !== '' && isFinite(Number(odometer)) ? Math.floor(Number(odometer)) : null,
      liters: liters != null && liters !== '' ? Number(liters) : null,
      shop_name: shop_name || null, gps_lat: lat != null ? lat : null, gps_lng: lng != null ? lng : null,
      receipt_url, note: (note || '').trim() || null, cycle_month: month, status: 'submitted', device: 'employee',
      payout_due_date: new Date(bkkNow.getTime() + 86400000).toISOString().slice(0, 10),   // รับเงินวันถัดไป
    };
    const { data: ins, error } = await sb.from('rider_fuel_claims').insert(row).select('id').maybeSingle();
    if (error) {
      // แปลเป็นภาษาคน — เดิมพนักงานเห็น "invalid input syntax for type integer" แล้วไม่รู้ว่าต้องแก้อะไร
      if (error.code === '22P02') throw new Error('ตัวเลขไม่ถูกรูปแบบ — กรอกเลขไมล์และยอดเป็นเลขเต็ม (ไม่ต้องใส่จุดทศนิยม)');
      if (error.code === '23505') throw new Error('เลขที่คำขอชนกัน (มีคนส่งพร้อมกัน) — กดส่งอีกครั้ง');
      throw new Error('ส่งคำขอไม่สำเร็จ: ' + (error.message || error.code || ''));
    }
    return { ok: true, claim_no, id: ins && ins.id };
  }
  async function riderFuelMyList(empId) {
    const { data } = await sb.from('rider_fuel_claims').select('*').eq('emp_id', empId).order('created_at', { ascending: false }).limit(50);
    return data || [];
  }

  // ============================================================
  // หน้าตรวจสอบเงินเดือน (Payroll Review) — ผจก.ระดับสูง (ไม่เห็นยอดเงินรวม)
  // ============================================================
  async function reviewCheckPassword(pw) {
    const { data, error } = await sb.rpc('review_check_password', { p_password: String(pw || '') });
    if (error) throw error;
    return data === true;
  }
  async function reviewSetPassword(hrPw, newPw) {
    const { data, error } = await sb.rpc('review_set_password', { p_hr_password: String(hrPw || ''), p_new_password: String(newPw || '') });
    if (error) throw error;
    return data === true;
  }
  function reviewCycleRange(which) {
    const t = new Date(bangkokDate() + 'T00:00:00'); const day = t.getDate();
    let endRef = (day <= 20) ? new Date(t.getFullYear(), t.getMonth(), 20) : new Date(t.getFullYear(), t.getMonth() + 1, 20);
    // back = จำนวนรอบย้อนหลัง (0=รอบปัจจุบัน, 1=รอบก่อน, -1=รอบถัดไป) · รองรับตัวเลข/สตริงตัวเลขเพื่อดูย้อนหลังหลายรอบ
    let back = 0;
    if (which === 'previous') back = 1;
    else if (which === 'next') back = -1;
    else if (typeof which === 'number') back = which;
    else if (typeof which === 'string' && /^-?\d+$/.test(which)) back = parseInt(which, 10);
    if (back) endRef = new Date(endRef.getFullYear(), endRef.getMonth() - back, 20);
    const end = new Date(endRef.getFullYear(), endRef.getMonth(), 20);
    const start = new Date(endRef.getFullYear(), endRef.getMonth() - 1, 21);
    const iso = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    return { start: iso(start), end: iso(end) };
  }
  async function reviewLoad(which, branch) {
    const cyc = reviewCycleRange(which);
    const today = bangkokDate(); const endEff = cyc.end < today ? cyc.end : today;
    // ★ 21 ก.ย. 69 — รวมคนที่ปิดใช้งานแล้วแต่ยังทำงานในรอบนี้ (ลาออกกลางรอบ) — รอบนั้นยังต้องจ่ายเงินเดือน
    //   เดิม .eq('active', true) → รอบ 21/08–20/09 หายไป 10 คน (ปอย 14 วัน · ฟาง 16 · แตงโม 12 · ทิว 9 · ใบปอ 8 ฯลฯ)
    //   ใช้เงื่อนไขเดียวกับเงินเดือนฝั่ง HR (hrPayrollRun): ยังเป็นพนักงาน หรือ วันสิ้นสุด ≥ วันเริ่มรอบ
    let empQ = sb.from(await _EMPT()).select('emp_id,name,nickname,branch_id,end_date,start_date,is_manager,active').or('end_date.is.null,end_date.gte.' + cyc.start).or('start_date.is.null,start_date.lte.' + cyc.end).order('emp_id');
    if (branch) empQ = empQ.eq('branch_id', branch);
    const [empR, brR, attR, shR, schR, lvR, rvR, advR, drR, scfgR, srR, sbR, seR, pcfgR, ctrlR] = await Promise.all([
      empQ,
      sb.from('branches').select('branch_id,name').order('branch_id'),
      _paged(() => sb.from('attendance').select('emp_id,work_date,check_in,check_out,ot_hours,late_min,day_value,shift_id,status,branch_id').gte('work_date', cyc.start).lte('work_date', endEff).order('id')).then(d => ({ data: d })),
      sb.from('shifts').select('shift_id,day_value,name,start_time,end_time,main_shift,night_allowance'),
      _paged(() => sb.from('schedules').select('emp_id,work_date,shift_id,note').gte('work_date', cyc.start).lte('work_date', endEff).order('id')).then(d => ({ data: d })),   // ★ note ไว้ตัดเวรเฉพาะกิจ
      sb.from('leaves').select('emp_id,start_date,end_date,status').eq('status', 'approved').lte('start_date', cyc.end).gte('end_date', cyc.start),
      sb.from('payroll_review').select('*').eq('period_start', cyc.start),
      // ★ 21 ก.ย. 69 — กรองรอบหักแบบเดียวกับเงินเดือน HR: รอบที่เริ่มแล้ว = ตกทอดใบเก่า (≤ เดือนสิ้นรอบ) · รอบอนาคต = เฉพาะเดือนนั้น
      (String(cyc.start) <= today
        ? sb.from('advance_requests').select('emp_id,amount,approved_amount,defer_rounds').eq('status', 'paid').eq('deducted', false).lte('cycle_month', cyc.end.slice(0, 7))
        : sb.from('advance_requests').select('emp_id,amount,approved_amount,defer_rounds').eq('status', 'paid').eq('deducted', false).eq('cycle_month', cyc.end.slice(0, 7))),
      Promise.resolve(null),   // (เดิม discipline_rules — เลิกใช้แล้ว)
      sb.from('score_config').select('*').eq('id', 1).maybeSingle(),
      sb.from('score_rules').select('*'),
      sb.from('score_bands').select('*'),
      sb.from('score_events').select('*').gte('event_date', cyc.start).lte('event_date', cyc.end),
      sb.from('payroll_config').select('key,value'),
      sb.from('shift_leads').select('branch_id,work_date,shift_id,emp_id').gte('work_date', cyc.start).lte('work_date', endEff),
    ]);
    // เกณฑ์เบี้ยวินัย/ขยัน (ต้องไม่ขาด + สายไม่เกินที่กำหนด) — จาก payroll_config
    let dilCfg = { enabled: true, require_no_absent: true, allow_late_count: 0 };
    try { const drow = (pcfgR.data || []).find(x => x.key === 'diligence'); if (drow && drow.value && typeof drow.value === 'object') dilCfg = Object.assign(dilCfg, drow.value); } catch (_e) {}
    const brName = {}; (brR.data || []).forEach(b => brName[b.branch_id] = b.name);
    const _offRv = await _offRosterIds();   // ★ 5 ธ.ค. 69 — เจ้าของร้าน/สำนักงาน ไม่เข้ารอบประเมิน/เงินเดือน
    if (empR && empR.data) empR.data = _cutOffR(empR.data, _offRv);
    const dv = {}; (shR.data || []).forEach(s => dv[s.shift_id] = s.day_value != null ? Number(s.day_value) : 1);
    // ปัด OT เป็นชั่วโมงเต็มไหม (ตั้งค่าเดียวกับที่ระบบเงินเดือนใช้)
    const _st = await _loadSettings(); const otWhole = (_st['ot_whole_day'] === '1' || _st['ot_whole_day'] === 'true');
    const minWorkDays = Number(_st['min_work_days'] || 0) || 0;   // เกณฑ์วันทำงานขั้นต่ำ (ไม่ถึง = ตัดเบี้ยวินัย) · 0 = ปิด
    const minWorkDaysPen = Number(_st['min_work_days_penalty'] || 0) || 0;   // หักคะแนนเมื่อไม่ถึงเกณฑ์ (เหมือน hrScoreGet)
    // ★ 21 ก.ย. 69 — สูตรเดียวกับหน้า HR: ตัดเวรเฉพาะกิจผี · วันทำงานกติกาเงินเดือน HR · ขาดถ่วงครึ่งวัน + ช่วงเป็นพนักงาน
    const _dvR = _dvFn(shR.data), _hrMapR = _shiftHoursMap(shR.data);
    const _schOkR = _dropPhantom(schR.data, attR.data);
    const _schOkByEmpR = {}; _schOkR.forEach(x => { (_schOkByEmpR[x.emp_id] || (_schOkByEmpR[x.emp_id] = [])).push(x); });
    // ค่ากะดึก: กะข้ามคืน (เลิก ≤ เข้า) · ผู้คุมผลัด = controller_rate · อื่น = staff_rate
    let saCfg = { enabled: true, controller_rate: 15, staff_rate: 10 };
    try { const srow = (pcfgR.data || []).find(x => x.key === 'shift_allowance'); if (srow && srow.value && typeof srow.value === 'object') saCfg = Object.assign(saCfg, srow.value); } catch (_e) {}
    const _isOvn = (s, e) => (s && e) ? (String(e).slice(0, 5) <= String(s).slice(0, 5)) : false;
    const grpOf = {}; (shR.data || []).forEach(s => { grpOf[s.shift_id] = s.main_shift || s.shift_id; });
    const _hasNightFlag = (shR.data || []).some(s => s.night_allowance === true);
    const nightSet = new Set(); (shR.data || []).forEach(s => { if (_hasNightFlag ? (s.night_allowance === true) : _isOvn(s.start_time, s.end_time)) nightSet.add(s.shift_id); });
    // ผู้คุมผลัด = หัวหน้าผลัดของกะนั้น (shift_leads แยกตามกะ) · จับคู่ (สาขา|วัน|กลุ่มกะ)
    const leadMap = {}; (ctrlR.data || []).forEach(c => { leadMap[(c.branch_id || '') + '|' + c.work_date + '|' + (grpOf[c.shift_id] || c.shift_id)] = c.emp_id; });
    const shiftAllowBy = {};
    if (saCfg.enabled !== false) (attR.data || []).forEach(a => {
      if (a.check_in && a.status !== 'TRAINING' && nightSet.has(a.shift_id)) {   // ★ วันอบรมไม่จ่ายเบี้ยกะดึก (เหมือนเงินเดือน HR)
        const grp = grpOf[a.shift_id] || a.shift_id;
        const isCtrl = leadMap[(a.branch_id || '') + '|' + a.work_date + '|' + grp] === a.emp_id;
        shiftAllowBy[a.emp_id] = (shiftAllowBy[a.emp_id] || 0) + (isCtrl ? Number(saCfg.controller_rate || 15) : Number(saCfg.staff_rate || 10));
      }
    });
    // แผนผ่อนหักที่ยัง active → สรุปต่อคน (จำนวนแผน · หัก/รอบ · คงเหลือ)
    let instByEmp = {};
    try {
      const { data: plans } = await sb.from('payroll_installments').select('*').eq('status', 'active');
      const pids = (plans || []).map(p => p.id); const paidMap = {};
      if (pids.length) { const { data: chs } = await sb.from('payroll_installment_charges').select('installment_id,amount,finalized').in('installment_id', pids); (chs || []).forEach(c => { if (c.finalized) paidMap[c.installment_id] = (paidMap[c.installment_id] || 0) + Number(c.amount || 0); }); }
      (plans || []).forEach(p => { const remaining = Number(p.total_amount) - Number(p.discount || 0) - (paidMap[p.id] || 0); if (remaining <= 0) return; const nextD = Math.min(Number(p.per_round), remaining); const m = instByEmp[p.emp_id] || (instByEmp[p.emp_id] = { count: 0, next: 0, remaining: 0 }); m.count++; m.next += nextD; m.remaining += remaining; });
    } catch (_e) {}
    const attBy = {}, schBy = {}, lvBy = {}, evBy = {};
    (attR.data || []).forEach(a => (attBy[a.emp_id] || (attBy[a.emp_id] = [])).push(a));
    (schR.data || []).forEach(s => (schBy[s.emp_id] || (schBy[s.emp_id] = [])).push(s));
    (lvR.data || []).forEach(l => (lvBy[l.emp_id] || (lvBy[l.emp_id] = [])).push(l));
    (seR.data || []).forEach(e => (evBy[e.emp_id] || (evBy[e.emp_id] = [])).push(e));
    const advBy = {}; (advR.data || []).forEach(r => { if (r.defer_rounds && Number(r.defer_rounds) > 0) return; const amt = Number(r.approved_amount != null ? r.approved_amount : r.amount) || 0; advBy[r.emp_id] = (advBy[r.emp_id] || 0) + amt; });
    const rvM = {}; (rvR.data || []).forEach(r => rvM[r.emp_id] = r);
    // ★ 21 ก.ย. 69 — ค่าที่ HR แก้ทีหลังในหน้าเงินเดือน (payroll_items) — โชว์ให้ ผจก. เห็นว่ายอดสุดท้ายต่างจากที่สรุป
    const hrM = {}; let runStatus = null;
    try {
      const { data: run } = await sb.from('payroll_runs').select('id,status').eq('period_start', cyc.start).maybeSingle();
      if (run) {
        runStatus = run.status;
        const { data: its } = await sb.from('payroll_items').select('*').eq('run_id', run.id);
        (its || []).forEach(x => { hrM[x.emp_id] = x; });
      }
    } catch (_e) { /* ยังไม่มีรอบเงินเดือน */ }
    const rows = (empR.data || []).filter(e => e.active !== false || e.end_date || (attBy[e.emp_id] || []).some(a => a.check_in)).map(e => {
      const att = attBy[e.emp_id] || [];
      const worked = new Set(att.filter(a => a.check_in).map(a => a.work_date));
      const myLeaves = lvBy[e.emp_id] || [];
      const onLeave = d => myLeaves.some(l => d >= l.start_date && d <= (l.end_date || l.start_date));
      // วันทำงาน = รวม day_value ต่อวัน + "เครดิตควบตามตารางเวร" (จัด ≥2 กะ/วัน = นับตามตาราง แม้สแกนครั้งเดียว) สำหรับ non-manager
      //   → ให้ตรงกับหน้ารายงาน/เงินเดือน (hrPayrollRun) · ผจก. ไม่นับควบทุกกรณี
      const _isMgr = e.is_manager === true;
      // วันทำงาน — กติกาเดียวกับเงินเดือน HR (≥2 กะ · ชั่วโมงจริง ≥75% · ผจก.ไม่นับควบ · ไม่รวมเวรเฉพาะกิจผี)
      const attDays = _workDaysFor(att, _schOkByEmpR[e.emp_id], _dvR, _hrMapR, _isMgr);
      const attOT = Math.round(att.reduce((s, a) => { let hh = Number(a.ot_hours) || 0; if (otWhole) hh = Math.floor(hh + 1e-9); return s + hh; }, 0) * 10) / 10;
      const late_count = att.filter(a => a.check_in && a.late_min > 0).length;
      // ขาดงาน — ถ่วงครึ่งวัน · ตัดเวรนอกช่วงเป็นพนักงาน (เหมือนหน้าวินัย/คะแนน)
      const schedMap = _schedMapFor(_schOkByEmpR[e.emp_id], e, today);
      const absent = _absentOf(schedMap, worked, onLeave, _dvR).weighted;
      let leave_days = 0; myLeaves.forEach(l => { const s = l.start_date < cyc.start ? cyc.start : l.start_date; const en = (l.end_date || l.start_date) > endEff ? endEff : (l.end_date || l.start_date); if (s <= en) leave_days += _daysBetween(s, en); });
      let score = null, band = '', bandColor = '', bandBonus = 0, bandCutWhy = '';
      // ★ 19 ธ.ค. 69 — เบี้ยวินัยในหน้านี้ต้องเท่ากับที่เงินเดือนจ่ายจริง (hrPayrollRun → hrScoreGet) จึงต้องตัดด้วย _dedFromFor
      try { const sc = _computeScore({ cfg: scfgR.data, rules: srR.data, bands: sbR.data, events: evBy[e.emp_id] || [], att, schedMap, dvOf: _dvR, worked, onLeave, daysWorked: attDays, minWD: minWorkDays, minWDpen: minWorkDaysPen, dedFrom: _dedFromFor(cyc, _st), disc: _st, cycEnd: cyc && cyc.end }); if (sc && sc.enabled !== false) { score = sc.score; band = sc.band_label; bandColor = sc.band_color; bandBonus = Number(sc.bonus || 0); bandCutWhy = sc.bonus_cut_why || ''; } } catch (_e) {}
      const rv = rvM[e.emp_id] || {};
      // เบี้ยวินัย = โบนัสตามแบนด์คะแนน (ตัวที่เข้าเงินเดือนจริง) · ถ้ายังไม่ตั้งระบบคะแนน → ใช้เกณฑ์ขาด/สาย (เบี้ยขยัน)
      let dil_ok = (score != null)
        ? (bandBonus > 0)
        : ((dilCfg.enabled === false) ? null : ((!dilCfg.require_no_absent || absent === 0) && (late_count <= Number(dilCfg.allow_late_count || 0))));
      // ★ เกณฑ์วันทำงานขั้นต่ำ: ใช้วันที่ HR ปรับ (days_override) ถ้ามี ไม่งั้นตามลงเวลา
      const _hrIt = hrM[e.emp_id] || {};   // HR แก้ทีหลัง > ผจก. > ลงเวลา (ลำดับเดียวกับเงินเดือน HR)
      const daysEff = (_hrIt.days_override != null) ? Number(_hrIt.days_override) : ((rv.days_override != null) ? Number(rv.days_override) : attDays);
      const below_min = minWorkDays > 0 && daysEff < minWorkDays;
      if (below_min && dil_ok !== null) dil_ok = false;   // วันไม่ถึงเกณฑ์ = ตัดเบี้ยวินัยด้วย
      // เหตุผลที่ตัดเบี้ยวินัย (auto) — โชว์ในช่องหมายเหตุหน้าตรวจ
      let dil_note = '';
      if (rv.dil_off === true) dil_note = 'ผจก.ปิดเบี้ยวินัยรอบนี้';
      else if (below_min) dil_note = 'วันทำงาน ' + daysEff + ' < เกณฑ์ขั้นต่ำ ' + minWorkDays + ' วัน — ไม่ได้เบี้ยวินัย';
      else if (dil_ok === false) {
        if (dilCfg.require_no_absent && absent > 0) dil_note = 'มีขาดงาน ' + absent + ' วัน — ไม่ได้เบี้ยวินัย';
        else if (late_count > Number(dilCfg.allow_late_count || 0)) dil_note = 'สายเกินเกณฑ์ (' + late_count + ' ครั้ง / ได้ไม่เกิน ' + Number(dilCfg.allow_late_count || 0) + ') — ไม่ได้เบี้ยวินัย';
        // ★ 31 ธ.ค. 69 — เข้าเกณฑ์ตักเตือนในรอบ ก็ตัดเบี้ยเหมือนกัน ต้องบอกเหตุนี้ก่อนจะไปโทษคะแนน
        else if (bandCutWhy) dil_note = 'เข้าเกณฑ์ตักเตือนในรอบนี้ — ' + bandCutWhy + ' — ไม่ได้เบี้ยวินัย';
        else if (score != null && bandBonus <= 0) dil_note = 'คะแนนวินัยไม่ถึงระดับที่ได้โบนัส — ไม่ได้เบี้ยวินัย';
      }
      return {
        emp_id: e.emp_id, name: e.name, nickname: e.nickname, branch_id: e.branch_id, branch_name: brName[e.branch_id] || '',
        ended: e.active === false || !!(e.end_date && String(e.end_date) <= cyc.end), end_date: e.end_date || null,   // ★ ลาออก/ปิดใช้งาน (ยังต้องจ่ายรอบนี้)
        att_days: attDays, att_ot: attOT, late_count, absent, leave_days, dil_ok, dil_note, below_min, dil_off: rv.dil_off === true,
        score, band, band_color: bandColor, auto_advance: advBy[e.emp_id] || 0,
        auto_shift_allowance: shiftAllowBy[e.emp_id] || 0, shift_allowance_override: rv.shift_allowance_override,
        installments: instByEmp[e.emp_id] || null,
        days_override: rv.days_override, ot_override: rv.ot_override, advance_override: rv.advance_override,
        hr_days: hrM[e.emp_id] && hrM[e.emp_id].days_override != null ? Number(hrM[e.emp_id].days_override) : null,
        hr_ot: hrM[e.emp_id] && hrM[e.emp_id].ot_override != null ? Number(hrM[e.emp_id].ot_override) : null,
        pay_days: hrM[e.emp_id] ? Number(hrM[e.emp_id].days_worked) : null, pay_ot: hrM[e.emp_id] ? Number(hrM[e.emp_id].ot_hours) : null,
        run_status: runStatus,
        add_special: rv.add_special, delivery: rv.delivery, ded_damaged: rv.ded_damaged, ded_other: rv.ded_other, ded_other_note: rv.ded_other_note, note: rv.note,
      };
    });
    return { period_start: cyc.start, period_end: cyc.end, rows, branches: brR.data || [] };
  }
  // ดูผู้คุมผลัดกะดึก (จาก shift_leads แยกตามกะ) เทียบใบลงเวลากะดึกรายคืน
  async function reviewShiftControllers(which) {
    const cyc = reviewCycleRange(which);
    const [leadR, empR, brR, attR, shR] = await Promise.all([
      sb.from('shift_leads').select('branch_id,work_date,shift_id,emp_id').gte('work_date', cyc.start).lte('work_date', cyc.end),
      sb.from(await _EMPT()).select('emp_id,name,nickname'),
      sb.from('branches').select('branch_id,name'),
      _paged(() => sb.from('attendance').select('emp_id,work_date,shift_id,branch_id,check_in').gte('work_date', cyc.start).lte('work_date', cyc.end).order('id')).then(d => ({ data: d })),
      sb.from('shifts').select('shift_id,name,start_time,end_time,main_shift,night_allowance'),
    ]);
    const empN = {}; (empR.data || []).forEach(e => empN[e.emp_id] = e.nickname || e.name || e.emp_id);
    const brN = {}; (brR.data || []).forEach(b => brN[b.branch_id] = b.name);
    const shName = {}; (shR.data || []).forEach(s => shName[s.shift_id] = s.name || s.shift_id);
    const grpOf = {}; (shR.data || []).forEach(s => grpOf[s.shift_id] = s.main_shift || s.shift_id);
    const _isOvn = (s, e) => (s && e) ? (String(e).slice(0, 5) <= String(s).slice(0, 5)) : false;
    const _hasNightFlag = (shR.data || []).some(s => s.night_allowance === true);
    const nightSet = new Set(); (shR.data || []).forEach(s => { if (_hasNightFlag ? (s.night_allowance === true) : _isOvn(s.start_time, s.end_time)) nightSet.add(s.shift_id); });
    // หัวหน้าผลัดต่อ (สาขา|วัน|กลุ่มกะ)
    const leadMap = {}; (leadR.data || []).forEach(l => { leadMap[(l.branch_id || '') + '|' + l.work_date + '|' + (grpOf[l.shift_id] || l.shift_id)] = l.emp_id; });
    // รวมใบลงเวลากะดึกเป็นรายคืน (สาขา|วัน|กลุ่มกะ)
    const byKey = {};
    (attR.data || []).forEach(a => {
      if (!a.check_in || !nightSet.has(a.shift_id)) return;
      const grp = grpOf[a.shift_id] || a.shift_id;
      const k = (a.branch_id || '') + '|' + a.work_date + '|' + grp;
      const o = byKey[k] || (byKey[k] = { branch_id: a.branch_id || '', work_date: a.work_date, grp, people: [], ids: new Set() });
      o.people.push(empN[a.emp_id] || a.emp_id); o.ids.add(a.emp_id);
    });
    const rows = Object.keys(byKey).map(k => {
      const o = byKey[k];
      const leadId = leadMap[k] || null;
      const matched = !!(leadId && o.ids.has(leadId));   // หัวหน้าผลัดของกะนี้มาลงเวลากะดึกคืนนี้ → ได้ 15
      return {
        work_date: o.work_date, branch_name: brN[o.branch_id] || o.branch_id || '(ไม่ระบุสาขา)',
        shift_name: shName[o.grp] || o.grp, lead_name: leadId ? (empN[leadId] || leadId) : null,
        matched, has_lead: !!leadId, people: o.people,
      };
    }).sort((a, b) => (a.work_date + a.branch_name).localeCompare(b.work_date + b.branch_name));
    const night_keys = rows.length;
    const matched_keys = rows.filter(r => r.matched).length;
    const nolead_keys = rows.filter(r => !r.has_lead).length;
    return { period_start: cyc.start, period_end: cyc.end, rows, night_keys, matched_keys, nolead_keys, night_shifts: [...nightSet] };
  }
  async function reviewSave(f) {
    f = f || {};
    if (!f.period_start || !f.emp_id) throw new Error('ข้อมูลไม่ครบ');
    const num = v => (v === '' || v == null) ? null : Number(v);
    const row = {
      period_start: f.period_start, emp_id: f.emp_id,
      days_override: num(f.days_override), ot_override: num(f.ot_override), advance_override: num(f.advance_override),
      add_special: num(f.add_special), delivery: num(f.delivery), ded_damaged: num(f.ded_damaged), ded_other: num(f.ded_other),
      shift_allowance_override: num(f.shift_allowance_override),
      dil_off: f.dil_off === true,
      ded_other_note: (f.ded_other_note || '').trim() || null,
      note: (f.note || '').trim() || null, updated_by: f.by || 'ผจก.ตรวจ', updated_at: new Date().toISOString(),
    };
    const { error } = await sb.from('payroll_review').upsert(row, { onConflict: 'period_start,emp_id' });
    if (error) throw error;
    return { ok: true };
  }
  // เปิด/ปิด "เบี้ยวินัย" รายคน (พนักงานใหม่ยังไม่ผ่านประเมิน) — แตะเฉพาะ dil_off ไม่ทับ override อื่น
  async function reviewSetDil(period_start, emp_id, dil_off) {
    if (!period_start || !emp_id) throw new Error('ข้อมูลไม่ครบ');
    const { data: ex } = await sb.from('payroll_review').select('emp_id').eq('period_start', period_start).eq('emp_id', emp_id).maybeSingle();
    if (ex) {
      const { error } = await sb.from('payroll_review').update({ dil_off: dil_off === true, updated_at: new Date().toISOString() }).eq('period_start', period_start).eq('emp_id', emp_id);
      if (error) throw error;
    } else {
      const { error } = await sb.from('payroll_review').insert({ period_start, emp_id, dil_off: dil_off === true, updated_by: 'ผจก.ตรวจ', updated_at: new Date().toISOString() });
      if (error) throw error;
    }
    return { ok: true };
  }
  // ---------- แผนผ่อนหัก (installment) ----------
  async function installmentList(empId) {
    const { data } = await sb.from('payroll_installments').select('*').eq('emp_id', empId).order('created_at', { ascending: false });
    const plans = data || []; const ids = plans.map(p => p.id); const paidMap = {};
    if (ids.length) { const { data: chs } = await sb.from('payroll_installment_charges').select('installment_id,amount,finalized').in('installment_id', ids); (chs || []).forEach(c => { if (c.finalized) paidMap[c.installment_id] = (paidMap[c.installment_id] || 0) + Number(c.amount || 0); }); }
    return plans.map(p => ({ ...p, paid: paidMap[p.id] || 0, remaining: Number(p.total_amount) - Number(p.discount || 0) - (paidMap[p.id] || 0) }));
  }
  async function installmentDiscount(id, amount, note) {
    if (!id) throw new Error('ไม่ระบุแผน');
    const amt = Number(amount) || 0;
    if (amt <= 0) throw new Error('ระบุยอดส่วนลด');
    const { data: p } = await sb.from('payroll_installments').select('*').eq('id', id).maybeSingle();
    if (!p) throw new Error('ไม่พบแผน');
    const { data: chs } = await sb.from('payroll_installment_charges').select('amount,finalized').eq('installment_id', id);
    const paid = (chs || []).filter(c => c.finalized).reduce((s, c) => s + Number(c.amount || 0), 0);
    const curRemain = Number(p.total_amount) - Number(p.discount || 0) - paid;
    const applied = Math.min(amt, Math.max(0, curRemain));   // ลดได้ไม่เกินคงเหลือ
    if (applied <= 0) throw new Error('ไม่มีหนี้คงเหลือให้ลด');
    const newDiscount = Number(p.discount || 0) + applied;
    const done = (Number(p.total_amount) - newDiscount - paid) <= 0;
    const upd = { discount: newDiscount, updated_at: new Date().toISOString() };
    if (done) upd.status = 'done';
    if (note) upd.note = ((p.note ? p.note + ' · ' : '') + 'ส่วนลด ' + applied.toLocaleString() + (String(note).trim() ? (' (' + String(note).trim() + ')') : ''));
    const { error } = await sb.from('payroll_installments').update(upd).eq('id', id);
    if (error) throw error;
    return { ok: true, applied, remaining: Number(p.total_amount) - newDiscount - paid };
  }
  async function installmentCreate(f) {
    f = f || {};
    if (!f.emp_id || !f.label || !String(f.label).trim()) throw new Error('กรอกรหัสพนักงานและรายการ');
    const total = Number(f.total_amount) || 0, per = Number(f.per_round) || 0;
    if (total <= 0 || per <= 0) throw new Error('ยอดรวมและงวดละ ต้องมากกว่า 0');
    const row = {
      emp_id: f.emp_id, emp_name: f.emp_name || null, label: String(f.label).trim(),
      total_amount: total, per_round: per,
      start_period: f.start_period || reviewCycleRange('current').start,
      status: 'active', note: (f.note || '').trim() || null, created_by: f.by || 'ผจก.ตรวจ',
    };
    const { error } = await sb.from('payroll_installments').insert(row);
    if (error) throw error;
    return { ok: true };
  }
  async function installmentCancel(id) {
    if (!id) throw new Error('ไม่ระบุแผน');
    const { error } = await sb.from('payroll_installments').update({ status: 'cancelled', updated_at: new Date().toISOString() }).eq('id', id);
    if (error) throw error;
    // ถ้าแผนนี้มาจากใบเบิกเงินล่วงหน้า (แปลงเป็นผ่อน) → คืนสถานะใบเบิก
    let advNote = '';
    try {
      const { data: adv } = await sb.from('advance_requests').select('id,req_no').eq('installment_id', id);
      if (adv && adv.length) {
        const { data: chs } = await sb.from('payroll_installment_charges').select('amount,finalized').eq('installment_id', id);
        const paid = (chs || []).filter(c => c.finalized).reduce((s, c) => s + Number(c.amount || 0), 0);
        for (const a of adv) {
          if (paid <= 0) {
            // ยังไม่หักงวดไหนเลย → คืนใบเบิกเป็นปกติ (จะถูกหักคืนก้อนเดียวรอบที่จะถึง)
            await sb.from('advance_requests').update({ deducted: false, deducted_at: null, deducted_by: null, installment_id: null }).eq('id', a.id);
            try { await sb.from('advance_events').insert({ request_id: a.id, event: 'installment_cancel', actor: 'ผจก.ตรวจ', role: 'hr', note: 'ยกเลิกผ่อน — คืนเป็นเบิกปกติ (จะหักคืนรอบที่จะถึง)' }); } catch (_e) {}
            advNote = 'คืนใบเบิกเป็นปกติ (จะหักคืนก้อนเดียวรอบที่จะถึง)';
          } else {
            // หักไปบางงวดแล้ว → ตัดสายผูก + คงสถานะหักแล้ว (ยอดที่เหลือถือว่ายกให้)
            await sb.from('advance_requests').update({ installment_id: null }).eq('id', a.id);
            try { await sb.from('advance_events').insert({ request_id: a.id, event: 'installment_cancel', actor: 'ผจก.ตรวจ', role: 'hr', note: 'ยกเลิกผ่อน (หักไปแล้ว ' + paid.toLocaleString() + ' · ยอดที่เหลือยกให้)' }); } catch (_e) {}
            advNote = 'หักไปแล้ว ' + paid.toLocaleString() + ' · ยอดที่เหลือถือว่ายกให้';
          }
        }
      }
    } catch (_e) {}
    return { ok: true, adv_note: advNote };
  }

  // รายวันในรอบของพนักงานคนเดียว (เวร/มา/สาย/ขาด/ลา) — สำหรับ modal ตรวจ+แก้
  async function reviewShiftDetail(empId, which) {
    const cyc = reviewCycleRange(which);
    const today = bangkokDate();
    // ★ 21 ก.ย. 69 — เพิ่มเวลาเข้า-ออก · ควบกะ · OT รายวัน (แก้ OT รายวันได้ → ยอด OT รวมคำนวณใหม่)
    const [attR, schR, lvR, shR, holR, drR] = await Promise.all([
      sb.from('attendance').select('id,work_date,check_in,check_out,late_min,early_out_min,ot_hours,shift_id,source,status,day_value,day_note').eq('emp_id', empId).gte('work_date', cyc.start).lte('work_date', cyc.end),
      sb.from('schedules').select('work_date,shift_id,note').eq('emp_id', empId).gte('work_date', cyc.start).lte('work_date', cyc.end),
      sb.from('leaves').select('start_date,end_date,type,status').eq('emp_id', empId).eq('status', 'approved').lte('start_date', cyc.end).gte('end_date', cyc.start),
      sb.from('shifts').select('shift_id,name,start_time,end_time,day_value'),
      sb.from('holidays').select('date,name').eq('active', true).gte('date', cyc.start).lte('date', cyc.end),
      sb.from('dual_requests').select('work_date,extra_shift,status').eq('emp_id', empId).gte('work_date', cyc.start).lte('work_date', cyc.end).in('status', ['pending', 'approved']),
    ]);
    const { data: empRow } = await sb.from(await _EMPT()).select('is_manager').eq('emp_id', empId).maybeSingle();
    const isMgr = !!(empRow && empRow.is_manager === true);
    const _st = await _loadSettings(); const otWhole = (_st['ot_whole_day'] === '1' || _st['ot_whole_day'] === 'true');
    const holiName = {}; (holR.data || []).forEach(h => holiName[h.date] = h.name || 'วันหยุดบริษัท');
    const shN = {}; (shR.data || []).forEach(s => shN[s.shift_id] = s.name);
    const hrMap = _shiftHoursMap(shR.data), dvOf = _dvFn(shR.data);
    const attM = {}; (attR.data || []).forEach(a => attM[a.work_date] = a);
    const schOk = _dropPhantom(schR.data, attR.data, empId);
    const schList = {}; schOk.forEach(s => { if (!s.shift_id) return; const l = schList[s.work_date] || (schList[s.work_date] = []); if (!l.includes(s.shift_id)) l.push(s.shift_id); });
    const drM = {}; (drR && drR.data || []).forEach(r => drM[r.work_date] = r);
    const lv = lvR.data || [];
    const onLeave = d => lv.find(l => d >= l.start_date && d <= (l.end_date || l.start_date));
    // ★ ทุกวันในรอบ (ถึงวันนี้) เพื่อจัดกะย้อนหลังได้ครบ ไม่จำกัดแค่วันที่มีเวร
    const endEff = cyc.end < today ? cyc.end : today;
    const dates = []; let _d = new Date(cyc.start + 'T00:00:00'), _e = new Date(endEff + 'T00:00:00');
    while (_d <= _e) { dates.push(_d.getFullYear() + '-' + String(_d.getMonth() + 1).padStart(2, '0') + '-' + String(_d.getDate()).padStart(2, '0')); _d.setDate(_d.getDate() + 1); }
    let otTotal = 0;
    const rows = dates.map(d => {
      const a = attM[d], l = onLeave(d), sl = schList[d] || [];
      let status = 'none';
      if (a && a.check_in) status = (a.late_min > 0) ? 'late' : 'present';
      else if (l) status = 'leave';
      else if (sl.length && d < today) status = 'absent';
      else if (sl.length) status = 'scheduled';
      const sid = (a && a.shift_id) || sl[0] || null;
      // ชั่วโมงทำจริง (ไม่นับแถวเติมย้อนหลังที่เวลาเข้า=ออก)
      let act_hr = null;
      if (a && a.check_in && a.check_out) { const h = (new Date(a.check_out) - new Date(a.check_in)) / 3600000; if (h > 0 && h < 26) act_hr = Math.round(h * 10) / 10; }
      // ควบกะ — กติกาเดียวกับวันทำงาน/เงินเดือน: จัด ≥2 กะ + ทำจริง ≥75% ของเวร · ผจก.ไม่นับควบ
      let dual = null;
      if (sl.length >= 2) {
        const need = Math.round(sl.reduce((x, id) => x + (hrMap[id] || 0), 0) * 10) / 10;
        const worked = !!(a && a.check_in);
        const credited = worked && !isMgr && !(act_hr != null && need > 0 && act_hr < need * _DUAL_MIN_RATIO);
        dual = { shifts: sl.map(id => shN[id] || id), need_hr: need, credited, is_mgr: isMgr };
      }
      const dr = drM[d] || null;
      let ot = a && a.check_in ? (Number(a.ot_hours) || 0) : 0;
      const otCounted = otWhole ? Math.floor(ot + 1e-9) : ot;
      otTotal += otCounted;
      const dv = a && a.check_in ? (a.day_value != null ? Number(a.day_value) : dvOf(a.shift_id)) : null;
      return {
        work_date: d, shift_id: sid,
        shift_name: sl.length >= 2 ? sl.map(id => shN[id] || id).join(' + ') : (shN[sid] || ''),
        status, has_att: !!a, att_id: a ? a.id : null, late_min: a ? (a.late_min || 0) : 0, early_out_min: a ? (a.early_out_min || 0) : 0,
        check_in: a ? a.check_in : null, check_out: a ? a.check_out : null, act_hr,
        ot_hours: ot, ot_counted: otCounted, day_value: dv, day_note: a ? (a.day_note || '') : '',
        dual, dual_req: dr ? { status: dr.status, extra: shN[dr.extra_shift] || dr.extra_shift } : null,
        source: a ? a.source : null, leave_type: l ? (l.type || 'ลา') : null,
        is_holiday: !!holiName[d], holiday_name: holiName[d] || '',
      };
    });
    return { period_start: cyc.start, period_end: cyc.end, rows, ot_total: Math.round(otTotal * 10) / 10, ot_whole: otWhole, is_mgr: isMgr };
  }
  // ★ 21 ก.ย. 69 — ผจก. แก้ OT รายวัน (แก้ที่ใบลงเวลาวันนั้น → ยอด OT รวมทุกหน้าคำนวณใหม่เอง)
  //   เก็บค่าเดิมไว้ในหมายเหตุวัน + activity_log · แก้ได้เฉพาะวันที่มาทำงาน (มี check-in)
  async function reviewSetDayOT({ emp_id, work_date, ot_hours, by }) {
    if (!emp_id || !work_date) throw new Error('ข้อมูลไม่ครบ');
    const v = (ot_hours === '' || ot_hours == null) ? 0 : Number(ot_hours);
    if (isNaN(v) || v < 0 || v > 16) throw new Error('ชั่วโมง OT ต้องอยู่ระหว่าง 0–16');
    const nv = Math.round(v * 100) / 100;
    const { data: a } = await sb.from('attendance').select('id,check_in,ot_hours,day_note').eq('emp_id', emp_id).eq('work_date', work_date).maybeSingle();
    if (!a || !a.check_in) throw new Error('วันนี้ไม่มีการลงเวลา — แก้ OT ไม่ได้');
    const old = Number(a.ot_hours) || 0;
    if (old === nv) return { ok: true, unchanged: true };
    const who = by || 'ผจก.ตรวจ';
    const stamp = who + ' แก้ OT ' + old + '→' + nv + ' ชม.';
    const base = String(a.day_note || '').replace(/\s*·?\s*ผจก\.ตรวจ แก้ OT [^·]*$/, '').trim();   // แก้ซ้ำ = แทนบรรทัดเดิม
    const note = base ? (base + ' · ' + stamp) : stamp;
    const { error } = await sb.from('attendance').update({ ot_hours: nv, day_note: note.slice(0, 500) }).eq('id', a.id);
    if (error) throw error;
    try { await sb.from('activity_log').insert({ action: 'แก้ OT รายวัน (หน้าตรวจเงินเดือน)', emp_id, actor: who, detail: work_date + ' · OT ' + old + ' → ' + nv + ' ชม.' }); } catch (_e) {}
    return { ok: true, old, ot_hours: nv };
  }
  // แก้สถานะรายวัน: present = สร้าง/คงแถวลงเวลา (มาปกติ) · absent = ลบแถว backfill (คืนสภาพขาด)
  async function reviewMarkDay({ emp_id, work_date, action, shift_id, branch_id, by }) {
    if (!emp_id || !work_date) throw new Error('ข้อมูลไม่ครบ');
    if (action === 'present') {
      const { data: veh } = await sb.from(await _EMPT()).select('branch_id,default_shift').eq('emp_id', emp_id).maybeSingle();
      const row = {
        emp_id, work_date, shift_id: shift_id || (veh && veh.default_shift) || null, branch_id: branch_id || (veh && veh.branch_id) || null,
        check_in: work_date + 'T00:00:00+07:00', check_out: work_date + 'T00:00:00+07:00',
        late_min: 0, ot_hours: 0, status: 'CLOSED', source: 'backfill', day_note: 'ผจก.ตรวจ: มาปกติ',
      };
      const { error } = await sb.from('attendance').upsert(row, { onConflict: 'emp_id,work_date', ignoreDuplicates: true });
      if (error) throw error;
      return { ok: true };
    } else if (action === 'absent') {
      // ลบเฉพาะแถวที่มาจาก backfill (ไม่แตะแถวสแกนจริง)
      const { error } = await sb.from('attendance').delete().eq('emp_id', emp_id).eq('work_date', work_date).eq('source', 'backfill');
      if (error) throw error;
      return { ok: true };
    }
    throw new Error('action ไม่ถูกต้อง');
  }


  // ===================================================================
  // เบิกซื้อเสื้อพนักงาน (ฝั่งพนักงาน — หน้าแรก)          ★ 25 ก.ย. 69
  //   พนง. เลือกเสื้อ/ไซส์/จำนวน → ใบ pending → ผจก. นำจ่าย → หักเงินเดือนรอบนั้น
  //   ราคาถูกตรึงตอน "นำจ่าย" ไม่ใช่ตอนสั่ง — ขึ้นราคาระหว่างรอไม่กระทบใบเก่า
  // ===================================================================
  const SHIRT_FALLBACK = {
    enabled: true, price_staff: 150, price_delivery: 300,
    sizes: 'S,M,L,XL,2XL,3XL', max_qty_per_order: 3,
    delivery_rider_only: true, auto_new_hire: true, auto_new_hire_qty: 1, allow_cancel: true,
  };
  async function shirtConfig() {
    try {
      const { data } = await sb.from('shirt_config').select('*').eq('id', 1).maybeSingle();
      return data || SHIRT_FALLBACK;
    } catch (_e) { return SHIRT_FALLBACK; }
  }
  function shirtSizeList(cfg) {
    return String((cfg || {}).sizes || SHIRT_FALLBACK.sizes).split(',').map(x => x.trim()).filter(Boolean);
  }
  function shirtPriceOf(cfg, itemType) {
    return Number(itemType === 'delivery' ? (cfg || {}).price_delivery : (cfg || {}).price_staff) || 0;
  }
  const SHIRT_LABEL = { staff: 'เสื้อพนักงาน', delivery: 'เสื้อ Delivery' };

  // สถานะรวมของพนักงาน 1 คน: ตั้งค่า + สิทธิ์ + ใบของตัวเอง
  async function shirtMyState(empId) {
    const id = String(empId || '').trim();
    if (!id) throw new Error('กรุณากรอกรหัสพนักงาน');
    const { data: emp } = await sb.from(await _EMPT())
      .select('emp_id,name,nickname,active,branch_id,is_rider').eq('emp_id', id).maybeSingle();
    if (!emp) throw new Error('ไม่พบรหัสพนักงานนี้');
    if (emp.active === false) throw new Error('รหัสนี้ไม่ได้ทำงานแล้ว');
    const cfg = await shirtConfig();
    const rows = await shirtMyOrders(id);
    return {
      emp, cfg, rows,
      sizes: shirtSizeList(cfg),
      can_delivery: cfg.delivery_rider_only === false || emp.is_rider === true,
      enabled: cfg.enabled !== false,
    };
  }

  async function shirtMyOrders(empId) {
    if (!empId) return [];
    const { data } = await sb.from('shirt_orders').select('*')
      .eq('emp_id', String(empId)).order('created_at', { ascending: false }).limit(24);
    return data || [];
  }

  async function shirtSubmit({ empId, item_type, size, qty }) {
    const st = await shirtMyState(empId);
    if (!st.enabled) throw new Error('ระบบเบิกซื้อเสื้อปิดใช้งานอยู่');
    const type = item_type === 'delivery' ? 'delivery' : 'staff';
    if (type === 'delivery' && !st.can_delivery) throw new Error('เสื้อ Delivery เบิกได้เฉพาะไรเดอร์');
    const sz = String(size || '').trim();
    if (!sz) throw new Error('กรุณาเลือกไซส์');
    if (!st.sizes.includes(sz)) throw new Error('ไซส์ไม่ถูกต้อง');
    const n = Math.floor(Number(qty) || 0);
    const maxQ = Number(st.cfg.max_qty_per_order) || 3;
    if (n < 1) throw new Error('กรุณาระบุจำนวน');
    if (n > maxQ) throw new Error('สั่งได้สูงสุด ' + maxQ + ' ตัวต่อครั้ง');

    // กันกดซ้ำ: ยังมีใบชนิดเดียวกันรออยู่
    const dup = (st.rows || []).find(r => r.status === 'pending' && r.item_type === type);
    if (dup) throw new Error('คุณมีใบเบิก' + SHIRT_LABEL[type] + 'ที่ยังรอผู้จัดการนำจ่ายอยู่แล้ว (' + (dup.order_no || '') + ')');

    let branch_name = '';
    try {
      const { data: b } = await sb.from('branches').select('name').eq('branch_id', st.emp.branch_id).maybeSingle();
      branch_name = (b && b.name) || '';
    } catch (_e) {}

    const { data: ins, error } = await sb.from('shirt_orders').insert({
      emp_id: st.emp.emp_id, emp_name: st.emp.nickname || st.emp.name || st.emp.emp_id,
      branch_id: st.emp.branch_id, branch_name,
      item_type: type, size: sz, qty: n,
      unit_price: shirtPriceOf(st.cfg, type),          // ราคาประมาณการ ณ วันสั่ง (ตรึงจริงตอนนำจ่าย)
      amount: shirtPriceOf(st.cfg, type) * n,
      status: 'pending', source: 'self', created_by: 'พนักงาน',
    }).select('id,order_no').maybeSingle();
    if (error) throw error;
    return { ok: true, id: ins && ins.id, order_no: ins && ins.order_no };
  }

  async function shirtCancel(id, empId) {
    const cfg = await shirtConfig();
    if (cfg.allow_cancel === false) throw new Error('ระบบไม่อนุญาตให้ยกเลิกเอง');
    const { data: r } = await sb.from('shirt_orders').select('*').eq('id', id).maybeSingle();
    if (!r) throw new Error('ไม่พบใบเบิกนี้');
    if (String(r.emp_id) !== String(empId)) throw new Error('ใบนี้ไม่ใช่ของคุณ');
    if (r.status !== 'pending') throw new Error('ยกเลิกได้เฉพาะใบที่ยังไม่ได้นำจ่าย');
    if (r.source === 'auto_new_hire') throw new Error('ใบของพนักงานใหม่ยกเลิกเองไม่ได้ — แจ้งผู้จัดการแทน');
    const { error } = await sb.from('shirt_orders').update({ status: 'cancelled' }).eq('id', id);
    if (error) throw error;
    return { ok: true };
  }

  // ============================================================
  // ★ 9 พ.ย. 69 — ปุ่ม "อัปเดตแอป" (hard refresh)
  //   บน iPad/มือถือ เวลามีเวอร์ชันใหม่ต้องปัดแอปทิ้งแล้วเปิดใหม่ ซึ่งต้องล็อกอินใหม่ทุกครั้ง
  //   ตัวนี้บังคับโหลดของใหม่ในแท็บเดิม — sessionStorage ไม่หาย จึงไม่ต้องล็อกอินใหม่
  //   ลำดับ: สั่ง service worker ไปเช็กไฟล์ใหม่ → ล้าง cache ทุกก้อน → โหลดหน้าใหม่
  // ============================================================
  async function hardRefresh() {
    // 1) ★ 10 พ.ย. 69 — "ถอด" service worker ตัวเดิมออกก่อน ไม่ใช่แค่สั่ง update()
    //   ของเดิมสั่ง update() แล้วรีโหลดทันที เป็นการแข่งกับเวลา: ตัวใหม่ยังติดตั้งไม่เสร็จ
    //   ตัวเก่าก็ชิงตอบจากแคชไปแล้ว บนเครื่องเร็วมักทัน แต่บน iPad แทบไม่เคยทัน
    //   ผลคือกดปุ่มอัปเดตกี่ครั้งก็ยังได้โค้ดเวอร์ชันเดิม ทั้งที่ของใหม่ขึ้นเซิร์ฟเวอร์แล้ว
    //   ถอดออกไปเลยปลอดภัย เพราะทุกหน้าลงทะเบียน sw ใหม่เองตอนโหลด (ดูท้ายไฟล์ index.html)
    try {
      if (navigator.serviceWorker) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map(r => r.unregister().catch(() => {})));
      }
    } catch (e) { /* เบราว์เซอร์ไม่รองรับก็ข้ามไป ยังล้าง cache กับโหลดใหม่ได้ */ }
    // 2) ล้าง cache ทุกก้อน — ของเก่าที่ค้างบน iOS หายหมด
    try {
      if (window.caches) {
        const keys = await caches.keys();
        await Promise.all(keys.map(k => caches.delete(k)));
      }
    } catch (e) { }
    // 3) ★ 9 พ.ย. 69 — ล้าง "แคชข้อมูลในแอป" ที่เก็บไว้ใน sessionStorage ด้วย
    //   ของพวกนี้รอดจากการรีเฟรชโดยตั้งใจ (เพื่อไม่ต้องล็อกอินใหม่) แต่ทำให้กดอัปเดตแล้ว
    //   ยังเห็นข้อมูลชุดเดิม เช่น บัตรพนักงานที่แคชไว้ 10 นาที → อัปเดตโค้ดแล้วแต่ตัวเลขไม่ขยับ
    //   ลบเฉพาะคีย์ที่เป็น "ข้อมูลที่ดึงมาแคชไว้" · คีย์ล็อกอินกับด่านรหัสไม่แตะ
    try {
      var KEEP = { hr_pwd: 1, mgr_branch: 1, mgr_emp: 1, mgr_pin: 1, login_mode: 1, gate_ok: 1, app_reload: 1 };
      var drop = [];
      for (var i = 0; i < sessionStorage.length; i++) {
        var k = sessionStorage.key(i);
        if (k && !KEEP[k]) drop.push(k);
      }
      drop.forEach(function (k) { try { sessionStorage.removeItem(k); } catch (e) { } });
    } catch (e) { }
    // 4) บอกด่านรหัสหน้าแรกว่า "นี่คือการรีเฟรชจากในแอป ไม่ใช่เปิดแอปใหม่" จะได้ไม่ถามรหัสซ้ำ
    try { sessionStorage.setItem('app_reload', String(Date.now())); } catch (e) { }
    // 5) โหลดใหม่ (replace เพื่อไม่ให้ปุ่มย้อนกลับพาไปหน้าเดิมที่ยังเป็นของเก่า)
    //   ★ ต่อท้าย ?u=<เวลา> ด้วย — Safari บน iOS มีแคช HTTP ของตัวเองอีกชั้นนอกเหนือจาก sw
    //   ถ้า URL เหมือนเดิมเป๊ะ มันหยิบหน้าเดิมมาให้ได้อีก ขอด้วย URL ใหม่จึงชัวร์กว่า
    try {
      var _u = new URL(location.href);
      _u.searchParams.set('u', String(Date.now()));
      location.replace(_u.toString());
    } catch (e) { location.replace(location.href); }
  }

  // ============================================================
  // ★ 19 พ.ย. 69 — ฝาก "งาน" หรือ "ข้อความ" ให้ผลัดถัดไป
  //   ต้องรัน supabase/shift_handover.sql ก่อน
  //   เดิม: ข้อความเดียวต่อผลัดใน shift_submits.note · เปิดแอปก็นับว่าอ่านแล้วอัตโนมัติ
  //         ถ้าเป็นงานที่ต้องทำต่อ ก็ไม่มีที่ลง กลายเป็นข้อความลอย ๆ ไม่มีใครรับผิดชอบ
  //   ใหม่: ใครในกะก็ฝากได้ → หัวหน้าผลัดอนุมัติ → ส่งถึงผลัดถัดไป
  //         งาน     = หัวหน้าผลัดถัดไปแจกให้คนในกะ · ติดธง [งานฝาก] · บังคับถ่ายรูปส่ง
  //         ข้อความ = ทุกคนในกะถัดไปต้องกดรับทราบ ยังไม่ครบ = ส่งผลัดไม่ได้
  // ============================================================
  const HO_TAG = '[งานฝาก] ';

  // ผลัดหลักถัดไป — กระจกของ _prevMainGroup (ใช้ธง report_shift เดียวกัน)
  // ★ 2 ธ.ค. 69 — สายส่งผลัดจริง (เช้า→บ่าย→ดึก) · กะที่ไม่ติดธง report_shift จะไม่อยู่ในสาย
  //   เช่น MNG (ผจก. 08:00–20:00) และ D (Delivery 08:00–21:00) → ไม่มี "ผลัดถัดไป" ให้ไล่
  async function _reportChain(){
    const list=(await sb.from('shifts').select('shift_id,name,start_time,end_time,main_shift,report_shift').order('start_time')).data||[];
    const hasRS=list.some(s=>s.report_shift===true);
    return list.filter(s=>hasRS?(s.report_shift===true):(s.main_shift&&s.main_shift===s.shift_id));
  }
  // ผลัดปลายทางที่เลือกส่งได้ พร้อม "วันทำงาน" ของผลัดนั้น
  //   กะที่ยังไม่เลิก = วันนี้ · กะที่เลิกไปแล้ว = พรุ่งนี้ (รองรับกะข้ามคืนอย่างกะดึก)
  async function _handoverTargets(baseDate){
    const today=bangkokDate();
    const day=baseDate||today;
    const _m=t=>{const q=String(t||'').match(/(\d{1,2}):(\d{2})/);return q?(+q[1]*60+ +q[2]):null;};
    const n=new Date(Date.now()+7*3600000);
    const nowMin=n.getUTCHours()*60+n.getUTCMinutes();
    return (await _reportChain()).map(sh=>{
      const a=_m(sh.start_time); let b=_m(sh.end_time);
      if(a!=null&&b!=null&&b<=a) b+=1440;                 // กะข้ามคืน
      const over = (day===today) && b!=null && nowMin>b;  // กะนี้เลิกไปแล้ววันนี้
      const d = over ? _addDays(day,1) : day;
      return { shift_id:sh.shift_id, name:sh.name||sh.shift_id, work_date:d,
               when: d===today ? 'วันนี้' : (d===_addDays(today,1) ? 'พรุ่งนี้' : d),
               time: String(sh.start_time||'').slice(0,5)+'–'+String(sh.end_time||'').slice(0,5) };
    });
  }
  async function _nextMainGroup(group, baseDate){
    const today = baseDate || bangkokDate();
    const list = (await sb.from('shifts').select('shift_id,main_shift,start_time,report_shift').order('start_time')).data || [];
    const _hasRS = list.some(s => s.report_shift === true);
    const chain = list.filter(s => _hasRS ? (s.report_shift === true) : (s.main_shift && s.main_shift === s.shift_id)).map(s => s.shift_id);
    const idx = chain.indexOf(group);
    if (idx < 0) return { group: null, date: today };
    if (idx === chain.length - 1) return { group: chain[0] || null, date: _addDays(today, 1) };   // ผลัดสุดท้าย(ดึก) → เช้าของวันถัดไป
    return { group: chain[idx + 1], date: today };
  }

  // คนที่อยู่ในกะนั้น "จริง ๆ" — ใช้ตัดสินว่าใครต้องกดรับทราบ และแจกงานให้ใครได้
  //   ยึดคนที่สแกนเข้างานแล้ว ไม่ใช่ตารางเวร — คนลา/คนสลับกะจะได้ไม่ติดมาล็อกเพื่อน
  async function _crewOf(branch, workDate, group){
    const [atR, shR] = await Promise.all([
      sb.from('attendance').select('emp_id,shift_id').eq('work_date', workDate)
        .eq('branch_id', branch || '').not('check_in', 'is', null),
      sb.from('shifts').select('shift_id,main_shift'),
    ]);
    const grpOf = {}; (shR.data || []).forEach(x => { grpOf[x.shift_id] = x.main_shift || x.shift_id; });
    const ids = [...new Set((atR.data || [])
      .filter(r => (grpOf[r.shift_id] || r.shift_id) === group).map(r => String(r.emp_id)))];
    if (!ids.length) return [];
    const { data } = await sb.from(await _EMPT()).select('emp_id,name,nickname').in('emp_id', ids);
    const nm = {}; (data || []).forEach(e => { nm[e.emp_id] = e.nickname || e.name || e.emp_id; });
    return ids.map(id => ({ emp_id: id, name: nm[id] || id }));
  }

  async function _hoOne(id){
    const { data } = await sb.from('shift_handovers').select('*').eq('id', Number(id)).maybeSingle();
    if (!data) throw new Error('ไม่พบรายการที่ฝากไว้');
    return data;
  }

  // ---- หน้าจอ: ของที่ฝากออกไป + ของที่รับมาจากผลัดก่อนหน้า ----
  async function handoverBoard(empId){
    const emp = await lookupEmployee(empId); if (!emp) throw new Error('ไม่พบรหัสพนักงานนี้');
    const { workDate, group: shift, branch } = await _shiftCtx(emp);
    if (!shift) return { ok: true, has_shift: false };
    const lead = await _leadOf(branch, workDate, shift);
    const nx = await _nextMainGroup(shift, workDate);
    const [outR, inR, crew, nxName, targets, chain] = await Promise.all([
      sb.from('shift_handovers').select('*').eq('branch_id', branch || '')
        .eq('work_date', workDate).eq('shift_id', shift).order('id'),
      sb.from('shift_handovers').select('*').eq('branch_id', branch || '')
        .eq('to_work_date', workDate).eq('to_shift_id', shift).eq('review', 'approved').order('id'),
      _crewOf(branch, workDate, shift),
      _shiftName(nx.group),
      _handoverTargets(workDate),
      _reportChain(),
    ]);
    // กะของคนเปิดหน้านี้อยู่ในสายส่งผลัดไหม — ถ้าไม่อยู่ ต้องเลือกปลายทางเอง
    const inChain = chain.some(x => x.shift_id === shift);
    const inbox = inR.data || [];
    const mids = inbox.filter(x => x.kind === 'msg').map(x => x.id);
    const acks = mids.length
      ? (((await sb.from('shift_handover_acks').select('handover_id,emp_id,emp_name,ack_at').in('handover_id', mids)).data) || [])
      : [];
    const ackBy = {}; acks.forEach(a => { (ackBy[a.handover_id] = ackBy[a.handover_id] || []).push(a); });
    const msgs = inbox.filter(x => x.kind === 'msg').map(x => {
      const got = ackBy[x.id] || [];
      const gotIds = new Set(got.map(a => String(a.emp_id)));
      return Object.assign({}, x, {
        acked_by: got.map(a => ({ emp_id: String(a.emp_id), name: a.emp_name || a.emp_id, at: a.ack_at })),
        waiting: crew.filter(c => !gotIds.has(c.emp_id)),
        i_acked: gotIds.has(String(emp.emp_id)) });
    });
    return { ok: true, has_shift: true, branch, work_date: workDate, shift,
      is_lead: !!(lead && String(lead.emp_id) === String(emp.emp_id)), lead,
      me: { emp_id: String(emp.emp_id), name: emp.nickname || emp.name || '' },
      crew, next_shift: nx.group, next_shift_name: nxName || nx.group || '', next_date: nx.date,
      // ★ 2 ธ.ค. 69 — เลือกผลัดปลายทางเองได้: ผจก. เลือกได้เสมอ · กะนอกสายส่งผลัดต้องเลือก
      in_chain: inChain, targets, must_pick: !inChain,
      can_pick: !inChain || !!emp.is_manager, is_manager: !!emp.is_manager,
      outgoing: outR.data || [], msgs, tasks: inbox.filter(x => x.kind === 'task') };
  }

  // ---- ฝากเรื่องใหม่ (ใครในกะก็ฝากได้ — รอหัวหน้าผลัดอนุมัติ) ----
  async function handoverAdd({ empId, kind, title, photos, to_shift }){
    const emp = await lookupEmployee(empId); if (!emp) throw new Error('ไม่พบรหัสพนักงานนี้');
    const { workDate, group: shift, branch } = await _shiftCtx(emp);
    if (!shift) throw new Error('วันนี้คุณไม่มีกะ จึงยังฝากเรื่องให้ผลัดถัดไปไม่ได้');
    // ★ 2 ธ.ค. 69 — กะนอกสายส่งผลัด (ผจก. / Delivery) ไม่มีผลัดถัดไปให้ไล่ ต้องเลือกเอง
    //   ของเดิม: ฝากได้ แต่พอกดอนุมัติจะเด้ง "หาผลัดถัดไปไม่เจอ" แล้วค้างตลอดไป
    const chainIds = (await _reportChain()).map(x => x.shift_id);
    const inChain = chainIds.includes(shift);
    const pick = String(to_shift || '').trim();
    if (pick && !chainIds.includes(pick)) throw new Error('ผลัดปลายทางไม่ถูกต้อง');
    if (!inChain && !pick) throw new Error('กะของคุณไม่ได้อยู่ในสายส่งผลัด — ต้องเลือกเองว่าจะส่งให้ผลัดไหน');
    if (pick && inChain && !emp.is_manager) throw new Error('เลือกผลัดปลายทางเองได้เฉพาะ ผจก.');
    const k = String(kind || '').trim();
    if (k !== 'task' && k !== 'msg') throw new Error('เลือกก่อนว่าเป็น "งาน" หรือ "ข้อความ"');
    const t = String(title || '').trim();
    if (t.length < 5) throw new Error('เขียนให้ผลัดถัดไปเข้าใจหน่อย — อย่างน้อย 5 ตัวอักษร');
    if (t.length > 500) throw new Error('ยาวเกินไป — ไม่เกิน 500 ตัวอักษร');
    const urls = [];
    for (const p of (photos || [])) { if (!p) continue;
      if (typeof p === 'string' && /^https?:/i.test(p)) urls.push(p);
      else urls.push(await uploadPhoto('employee-docs', 'handover/' + (branch || 'x') + '_' + Date.now() + '_' + urls.length + '.jpg', p)); }
    const row = { branch_id: branch || '', work_date: workDate, shift_id: shift,
      kind: k, title: t, photos: urls, created_by: String(emp.emp_id),
      created_by_name: emp.nickname || emp.name || '' };
    if (pick) {
      const tg = (await _handoverTargets(workDate)).find(x => x.shift_id === pick);
      row.to_shift_id = pick;
      row.to_work_date = tg ? tg.work_date : workDate;
      // ผจก. มีอำนาจเหนือหัวหน้าผลัดอยู่แล้ว — ที่ ผจก. ฝากเอง ส่งถึงปลายทางได้เลย ไม่ต้องรอใครอนุมัติ
      if (emp.is_manager) {
        row.review = 'approved';
        row.reviewed_by = String(emp.emp_id);
        row.reviewed_name = emp.nickname || emp.name || '';
        row.reviewed_at = new Date().toISOString();
        row.status = (k === 'task') ? 'open' : 'done';
      }
    }
    const { data, error } = await sb.from('shift_handovers').insert(row).select('id').single();
    if (error) throw new Error(/relation .* does not exist/i.test(error.message || '')
      ? 'ยังไม่ได้รัน supabase/shift_handover.sql' : error.message);
    try{ await sb.from('activity_log').insert({ action: 'ฝากให้ผลัดถัดไป', emp_id: String(emp.emp_id),
      detail: (k === 'task' ? 'งาน: ' : 'ข้อความ: ') + t.slice(0, 120)
        + (row.to_shift_id ? (' → ผลัด ' + row.to_shift_id + ' ' + row.to_work_date + (row.review === 'approved' ? ' (ผจก. ส่งเอง)' : '')) : ''),
      actor: emp.nickname || emp.name || '' }); }catch(e){}
    return { ok: true, id: data && data.id, to_shift: row.to_shift_id || null,
             to_date: row.to_work_date || null, sent: row.review === 'approved' };
  }

  // ---- คนฝากถอนเรื่องของตัวเองได้ ถ้าหัวหน้ายังไม่ตรวจ ----
  async function handoverDrop({ empId, id }){
    const emp = await lookupEmployee(empId); if (!emp) throw new Error('ไม่พบรหัสพนักงานนี้');
    const h = await _hoOne(id);
    if (String(h.created_by) !== String(emp.emp_id)) throw new Error('ถอนได้เฉพาะเรื่องที่ตัวเองฝากไว้');
    if (h.review !== 'pending') throw new Error('หัวหน้าผลัดตรวจไปแล้ว ถอนไม่ได้');
    const { error } = await sb.from('shift_handovers').delete().eq('id', Number(id));
    if (error) throw error;
    return { ok: true };
  }

  // ---- หัวหน้าผลัดอนุมัติ / ตีตก ----
  async function handoverReview({ empId, id, approve, note }){
    const emp = await lookupEmployee(empId); if (!emp) throw new Error('ไม่พบรหัสพนักงานนี้');
    const h = await _hoOne(id);
    const lead = await _leadOf(h.branch_id, h.work_date, h.shift_id);
    // ★ 2 ธ.ค. 69 — กะนอกสายส่งผลัด (ผจก./Delivery) แทบไม่เคยมีแถวหัวหน้าผลัด
    //   เดิมจะเด้ง "กะนี้ยังไม่มีหัวหน้าผลัด" แล้วเรื่องค้างถาวร → ให้ ผจก. อนุมัติแทนได้
    //   เฉพาะกรณีที่ "ไม่มีหัวหน้าผลัดจริง ๆ" เท่านั้น กะที่มีหัวหน้าผลัดอยู่แล้วยังเป็นของหัวหน้าผลัดเหมือนเดิม
    if (!lead && !emp.is_manager) throw new Error('กะนี้ยังไม่มีหัวหน้าผลัด');
    if (lead && String(lead.emp_id) !== String(emp.emp_id))
      throw new Error('อนุมัติได้เฉพาะหัวหน้าผลัด (' + (lead.emp_name || lead.emp_id) + ')');
    if (h.review !== 'pending') throw new Error('เรื่องนี้ตรวจไปแล้ว');
    const why = String(note || '').trim();
    if (!approve && why.length < 5) throw new Error('ตีตกต้องบอกเหตุผลให้คนฝากรู้ อย่างน้อย 5 ตัวอักษร');
    const upd = { review: approve ? 'approved' : 'rejected', reviewed_by: String(emp.emp_id),
      reviewed_name: emp.nickname || emp.name || '', review_note: why || null, reviewed_at: new Date().toISOString() };
    if (approve) {
      if (h.to_shift_id) {                                   // คนฝากเลือกปลายทางไว้แล้ว — ใช้ตามนั้น
        upd.to_shift_id = h.to_shift_id;
        upd.to_work_date = h.to_work_date || h.work_date;
      } else {
        const nx = await _nextMainGroup(h.shift_id, h.work_date);
        if (!nx.group) throw new Error('กะนี้ไม่ได้อยู่ในสายส่งผลัด — ต้องเลือกผลัดปลายทางตอนฝาก');
        upd.to_work_date = nx.date; upd.to_shift_id = nx.group;
      }
      upd.status = (h.kind === 'task') ? 'open' : 'done';   // ข้อความไม่ต้องแจก
    }
    const { error } = await sb.from('shift_handovers').update(upd).eq('id', Number(id));
    if (error) throw error;
    return { ok: true, to_shift: upd.to_shift_id || null, to_date: upd.to_work_date || null };
  }

  // ---- กดรับทราบข้อความ ----
  async function handoverAck({ empId, id }){
    const emp = await lookupEmployee(empId); if (!emp) throw new Error('ไม่พบรหัสพนักงานนี้');
    const h = await _hoOne(id);
    if (h.kind !== 'msg') throw new Error('รายการนี้เป็นงาน ไม่ใช่ข้อความ');
    if (h.review !== 'approved') throw new Error('เรื่องนี้ยังไม่ผ่านหัวหน้าผลัด');
    const { workDate, group: shift, branch } = await _shiftCtx(emp);
    if (String(h.to_shift_id) !== String(shift) || String(h.to_work_date) !== String(workDate) || String(h.branch_id) !== String(branch || ''))
      throw new Error('ข้อความนี้ไม่ได้ฝากถึงกะของคุณ');
    const { error } = await sb.from('shift_handover_acks').upsert(
      { handover_id: Number(id), emp_id: String(emp.emp_id), emp_name: emp.nickname || emp.name || '' },
      { onConflict: 'handover_id,emp_id', ignoreDuplicates: true });
    if (error) throw error;
    return { ok: true };
  }

  // ---- หัวหน้าผลัดปลายทางแจกงานฝากให้คนในกะ ----
  async function handoverAssign({ empId, id, toEmpId }){
    const emp = await lookupEmployee(empId); if (!emp) throw new Error('ไม่พบรหัสพนักงานนี้');
    const h = await _hoOne(id);
    if (h.kind !== 'task') throw new Error('รายการนี้เป็นข้อความ ไม่ใช่งาน');
    if (h.review !== 'approved') throw new Error('เรื่องนี้ยังไม่ผ่านหัวหน้าผลัดที่ฝากมา');
    if (h.status !== 'open') throw new Error('งานนี้แจกไปแล้ว');
    const lead = await _leadOf(h.branch_id, h.to_work_date, h.to_shift_id);
    if (!lead || String(lead.emp_id) !== String(emp.emp_id))
      throw new Error('แจกงานฝากได้เฉพาะหัวหน้าผลัด' + (lead ? (' (' + (lead.emp_name || lead.emp_id) + ')') : ''));
    const crew = await _crewOf(h.branch_id, h.to_work_date, h.to_shift_id);
    const who = crew.find(c => String(c.emp_id) === String(toEmpId));
    if (!who) throw new Error('คนที่เลือกไม่ได้อยู่ในกะนี้ — แจกได้เฉพาะคนที่สแกนเข้างานแล้ว');
    const row = { work_date: h.to_work_date, emp_id: who.emp_id, emp_name: who.name,
      branch_id: h.branch_id, task_def_id: null, title: HO_TAG + h.title,
      require_photo: true, status: 'todo' };
    const { data, error } = await sb.from('task_assignments').insert(row).select('id').single();
    if (error) throw error;
    const { error: e2 } = await sb.from('shift_handovers').update({ status: 'assigned',
      assignment_id: data && data.id, assigned_to: who.emp_id, assigned_name: who.name }).eq('id', Number(id));
    if (e2) throw e2;
    return { ok: true, assignment_id: data && data.id, emp_name: who.name };
  }

  // ---- หัวหน้าผลัดปลายทางปิดงานฝากพร้อมเหตุผล (ทางออกเวลาทำจริงไม่ได้) ----
  async function handoverCancel({ empId, id, reason }){
    const emp = await lookupEmployee(empId); if (!emp) throw new Error('ไม่พบรหัสพนักงานนี้');
    const h = await _hoOne(id);
    if (h.kind !== 'task') throw new Error('ปิดได้เฉพาะงานฝาก');
    const lead = await _leadOf(h.branch_id, h.to_work_date, h.to_shift_id);
    if (!lead || String(lead.emp_id) !== String(emp.emp_id)) throw new Error('ปิดงานฝากได้เฉพาะหัวหน้าผลัด');
    const why = String(reason || '').trim();
    if (why.length < 5) throw new Error('ปิดงานต้องบอกเหตุผล อย่างน้อย 5 ตัวอักษร');
    const { error } = await sb.from('shift_handovers').update({ status: 'cancelled',
      cancel_reason: why, closed_at: new Date().toISOString() }).eq('id', Number(id));
    if (error) throw error;
    return { ok: true };
  }

  // ---- ด่านตอนส่งผลัด ----
  //   1) เรื่องที่คนในกะฝากไว้ หัวหน้าต้องตรวจให้ครบก่อน (อนุมัติหรือตีตก)
  //   2) ข้อความที่รับมา ต้องกดรับทราบครบทุกคนในกะ
  //   3) งานฝากที่รับมา ต้องแจกและทำให้เสร็จ (หรือปิดพร้อมเหตุผล)
  async function _handoverGate(branch, workDate, shift){
    try{
      const [outR, inR] = await Promise.all([
        sb.from('shift_handovers').select('id,kind,title,review').eq('branch_id', branch || '')
          .eq('work_date', workDate).eq('shift_id', shift).eq('review', 'pending'),
        sb.from('shift_handovers').select('*').eq('branch_id', branch || '')
          .eq('to_work_date', workDate).eq('to_shift_id', shift).eq('review', 'approved'),
      ]);
      // ยังไม่ได้รัน shift_handover.sql → ปิดด่านไปเลย อย่าไปล็อกใครไว้
      if (outR.error || inR.error) return { review_pending: [], ack_waiting: [], unassigned: [], task_pending: [], off: true };
      const inbox = inR.data || [];
      const crew = await _crewOf(branch, workDate, shift);
      const mids = inbox.filter(x => x.kind === 'msg').map(x => x.id);
      const acks = mids.length
        ? (((await sb.from('shift_handover_acks').select('handover_id,emp_id').in('handover_id', mids)).data) || [])
        : [];
      const by = {}; acks.forEach(a => { (by[a.handover_id] = by[a.handover_id] || new Set()).add(String(a.emp_id)); });
      const ackWaiting = [];
      inbox.filter(x => x.kind === 'msg').forEach(x => {
        const got = by[x.id] || new Set();
        const left = crew.filter(c => !got.has(c.emp_id));
        if (left.length) ackWaiting.push({ id: x.id, title: x.title, waiting: left });
      });
      const hoTasks = inbox.filter(x => x.kind === 'task' && x.status !== 'cancelled');
      const unassigned = hoTasks.filter(x => x.status === 'open').map(x => ({ id: x.id, title: x.title }));
      const aIds = hoTasks.map(x => x.assignment_id).filter(Boolean);
      const asg = aIds.length
        ? (((await sb.from('task_assignments').select('id,title,status,emp_name').in('id', aIds)).data) || [])
        : [];
      const stOf = {}; asg.forEach(a => { stOf[a.id] = a; });
      const taskPending = hoTasks.filter(x => {
        const a = x.assignment_id ? stOf[x.assignment_id] : null;
        if (!a) return false;                                    // ยังไม่แจก — นับใน unassigned แล้ว
        return a.status !== 'submitted' && a.status !== 'approved';
      }).map(x => { const a = stOf[x.assignment_id] || {};
        return { id: x.id, title: x.title, status: a.status || 'todo', emp_name: a.emp_name || '' }; });
      return { review_pending: (outR.data || []).map(x => ({ id: x.id, kind: x.kind, title: x.title })),
        ack_waiting: ackWaiting, unassigned, task_pending: taskPending };
    }catch(e){
      // ยังไม่ได้รัน shift_handover.sql → อย่าล็อกใครไว้ ปล่อยให้ส่งผลัดได้เหมือนเดิม
      return { review_pending: [], ack_waiting: [], unassigned: [], task_pending: [], off: true };
    }
  }
  function _handoverBlocks(ho){
    const out = [];
    if (ho.review_pending.length) out.push('ยังมีเรื่องที่เพื่อนฝากไว้รอคุณตรวจ ' + ho.review_pending.length + ' รายการ — กดอนุมัติหรือตีตกให้ครบก่อน');
    ho.ack_waiting.forEach(m => out.push('ข้อความ "' + String(m.title).slice(0, 40) + '" ยังไม่ได้กดรับทราบ: ' + m.waiting.map(w => w.name).join(', ')));
    if (ho.unassigned.length) out.push('งานฝากจากผลัดก่อนยังไม่ได้แจก ' + ho.unassigned.length + ' รายการ');
    if (ho.task_pending.length) out.push('งานฝากยังไม่ได้ส่ง ' + ho.task_pending.length + ' รายการ');
    return out;
  }


  // ============================================================
  // แผนผลัด: เป้าจากหน้าจอ SC + สินค้าโฟกัส              ★ 24 ธ.ค. 69
  //
  //   ทำไมเป้าถึงไม่ได้มาจากฝ่ายบริหาร
  //     เป้ายอดขายของแต่ละผลัดอยู่บนหน้าจอ SC หน้าร้านอยู่แล้ว หัวหน้าผลัด
  //     ลอกมาตอนเตรียมความพร้อมก่อนรับผลัด ระบบไม่เติมให้เพราะถ้าเติม
  //     คนจะกดผ่านโดยไม่เปิดดู SC ซึ่งแย่กว่าไม่มีระบบ
  //
  //   ทำไมราคาสินค้าโฟกัสอยู่ในแถวของผลัด ไม่ได้อยู่ตารางกลาง
  //     โปรแต่ละรอบราคาไม่เท่ากัน ถ้าดึงราคาเก่ามาใช้ซ้ำจะผิดทุกครั้งที่โปรเปลี่ยน
  //     ตารางกลาง (focus_products) เก็บแค่ชื่อกับสถิติไว้ค้นหาและดูย้อนหลัง
  //
  //   ผลัดเช้าพิเศษ: เช้าลูกค้าเยอะ ประชุมไม่ได้ → ประชุมตอนสิ้นผลัดแล้ว
  //     วางแผนให้ผลัดเช้าพรุ่งนี้ (planned_at) เช้าวันจริงแค่กดยืนยัน (confirmed_at)
  //
  //   ต้องรัน supabase/shift_plans.sql ก่อน — ถ้ายังไม่รัน ทุกฟังก์ชันคืน
  //   { installed:false } ให้หน้าเว็บขึ้นข้อความแทนที่จะพัง
  // ============================================================
  const PLAN_BASICS = [
    { key:'allcafe',    name:'All Cafe', unit:'แก้ว' },
    { key:'khanomjeeb', name:'ขนมจีบ',   unit:'ไม้'  },
    { key:'salapao',    name:'ซาลาเปา',  unit:'ลูก'  },
  ];
  const PLAN_UNIT = { 1:'ชิ้น', 2:'คู่', 3:'แพ็ค' };
  function _planNotInstalled(e){
    return /shift_plans|shift_plan_items|focus_products|42P01|PGRST205|does not exist|schema cache/i.test(String((e&&e.message)||e||''));
  }
  function _planNum(v){
    if(v===null || v===undefined) return null;
    const t=String(v).replace(/,/g,'').trim();
    if(t==='') return null;                       // ช่องว่าง = ไม่ได้กรอก ไม่ใช่ศูนย์
    const x=Number(t); return isFinite(x)?x:null;
  }
  function _planDay(d){ return String(d||'').slice(0,10); }

  // ผลัดที่ "ประชุมตอนสิ้นผลัดแล้ววางแผนให้พรุ่งนี้" — ตั้งที่ app_settings.plan_plan_ahead
  //   ★ 24 ธ.ค. 69 — ค่าในตั้งค่าเขียนเป็นชื่อไทยได้ ("เช้า") แต่ของจริงในระบบใช้รหัสกะ
  //     (shift_id = M / A / N · main_shift = M / A / N) ถ้าเทียบตรง ๆ จะไม่มีวันตรงกัน
  //     จึงแปลงชื่อไทย → รหัสกะให้ด้วย รองรับทั้งเขียนชื่อและเขียนรหัส
  let _planAhead = null;
  async function _planAheadShifts(){
    if(_planAhead) return _planAhead;
    let raw = ['เช้า'];
    try{
      const { data } = await sb.from('app_settings').select('value').eq('key','plan_plan_ahead').maybeSingle();
      const v = String((data&&data.value) || 'เช้า').split(/[,\s]+/).filter(Boolean);
      if(v.length) raw = v;
    }catch(e){}
    const out = new Set(raw);
    try{
      const { data: sh } = await sb.from('shifts').select('shift_id,name,main_shift');
      (sh||[]).forEach(x=>{
        const hit = raw.indexOf(String(x.name||'')) >= 0
                 || raw.indexOf(String(x.shift_id||'')) >= 0
                 || raw.indexOf(String(x.main_shift||'')) >= 0;
        if(hit){ out.add(String(x.shift_id)); if(x.main_shift) out.add(String(x.main_shift)); }
      });
    }catch(e){}
    _planAhead = [...out];
    return _planAhead;
  }

  async function _planGrowDefault(){
    try{
      const { data } = await sb.from('app_settings').select('value').eq('key','plan_grow_default').maybeSingle();
      const v = _planNum(data&&data.value);
      return (v!=null && v>=0) ? v : 10;
    }catch(e){ return 10; }
  }

  function _planRow(p, items){
    const basics = [], focus = [];
    (items||[]).forEach(it=>{
      const r = {
        id: it.id, kind: it.kind, basic_key: it.basic_key || null, name: it.item_name,
        mode: it.sell_mode==null?null:Number(it.sell_mode),
        pcs: it.pcs_per==null?null:Number(it.pcs_per),
        price: it.price==null?null:Number(it.price),
        unit: it.unit_label || '',
        target_qty: Number(it.target_qty||0),
        target_baht: it.target_baht==null?null:Number(it.target_baht),
        sold_qty: it.sold_qty==null?null:Number(it.sold_qty),
        sold_baht: it.sold_baht==null?null:Number(it.sold_baht),
        sort: Number(it.sort||0),
      };
      (r.kind==='basic'?basics:focus).push(r);
    });
    const growBaht = p.grow_baht==null ? null : Number(p.grow_baht);
    const planBaht = focus.reduce((t,x)=> t + (Number(x.target_qty||0) * Number(x.price||0)), 0)
                   + basics.reduce((t,x)=> t + (Number(x.target_baht||0)), 0);
    const soldBaht = focus.reduce((t,x)=> t + (Number(x.sold_qty||0) * Number(x.price||0)), 0)
                   + basics.reduce((t,x)=> t + (Number(x.sold_baht||0)), 0);
    return {
      id: p.id, branch_id: p.branch_id, plan_date: _planDay(p.plan_date), shift_id: p.shift_id,
      tgt_product: p.tgt_product==null?null:Number(p.tgt_product),
      tgt_card:    p.tgt_card==null?null:Number(p.tgt_card),
      tgt_total:   p.tgt_total==null?null:Number(p.tgt_total),
      tgt_customers: p.tgt_customers==null?null:Number(p.tgt_customers),
      grow_pct:    p.grow_pct==null?null:Number(p.grow_pct),
      grow_baht:   growBaht,
      plan_baht:   Math.round(planBaht*100)/100,
      sold_baht:   Math.round(soldBaht*100)/100,
      grow_gap:    growBaht==null ? null : Math.round((planBaht-growBaht)*100)/100,
      meet_at: p.meet_at, meet_by_name: p.meet_by_name||'', meet_note: p.meet_note||'',
      attendees: Array.isArray(p.attendees)?p.attendees:[],
      meet_photos: Array.isArray(p.meet_photos)?p.meet_photos:[],
      planned_at: p.planned_at, planned_by_name: p.planned_by_name||'', planned_from: _planDay(p.planned_from),
      confirmed_at: p.confirmed_at, confirmed_by_name: p.confirmed_by_name||'',
      sc_recheck: p.sc_recheck==null?null:Number(p.sc_recheck),
      closed_at: p.closed_at, closed_by_name: p.closed_by_name||'',
      basics, focus,
    };
  }

  async function _planFetch(branch, day, shift){
    const { data: p, error } = await sb.from('shift_plans').select('*')
      .eq('branch_id', branch).eq('plan_date', day).eq('shift_id', shift).maybeSingle();
    if(error) throw error;
    if(!p) return null;
    const { data: items, error: e2 } = await sb.from('shift_plan_items').select('*')
      .eq('plan_id', p.id).order('sort').order('id');
    if(e2) throw e2;
    return _planRow(p, items||[]);
  }

  // ---------- โหลดแผนของผลัดที่กำลังทำงานอยู่ ----------
  //   คืน target = ผลัดที่ "แผนนี้ใช้กับ" ซึ่งอาจเป็นพรุ่งนี้ถ้าเป็นผลัดที่วางล่วงหน้า
  async function planGet(empId, opt){
    opt = opt || {};
    const emp = await lookupEmployee(empId); if(!emp) throw new Error('ไม่พบรหัสพนักงานนี้');
    const ctx = await _shiftCtx(emp);
    const branch = opt.branch_id || ctx.branch || emp.branch_id || '';
    const shift  = opt.shift_id  || ctx.group  || '';
    if(!branch || !shift) return { ok:false, error:'วันนี้ยังไม่มีข้อมูลกะ' };
    try{
      const ahead = await _planAheadShifts();
      const planAhead = ahead.indexOf(shift) >= 0;           // ผลัดนี้ประชุมสิ้นผลัดแล้ววางแผนให้พรุ่งนี้
      const today = _planDay(opt.work_date || ctx.workDate);
      const tomorrow = _addDays(today, 1);
      const [cur, next, lead] = await Promise.all([
        _planFetch(branch, today, shift),                     // แผนของผลัดที่ทำอยู่ตอนนี้
        planAhead ? _planFetch(branch, tomorrow, shift) : Promise.resolve(null),
        sb.from('shift_leads').select('emp_id,emp_name')
          .eq('work_date',today).eq('branch_id',branch).eq('shift_id',shift).maybeSingle(),
      ]);
      const leadRow = (lead && lead.data) || null;
      return {
        ok:true, installed:true, branch_id:branch, shift_id:shift,
        work_date: today, plan_ahead: planAhead,
        plan_for: planAhead ? tomorrow : today,               // แผ่นประชุมกำลังวางแผนให้วันไหน
        current: cur,                                          // แผนที่ใช้กับผลัดนี้ (ผลัดเช้า = ของที่วางไว้เมื่อวาน)
        drafting: planAhead ? next : cur,                      // แผ่นประชุมแก้แผนไหน
        grow_default: await _planGrowDefault(),
        basics: PLAN_BASICS,
        is_lead: !!(leadRow && String(leadRow.emp_id)===String(emp.emp_id)),
        lead_name: (leadRow && leadRow.emp_name) || '',
        me: { emp_id: String(emp.emp_id), name: emp.nickname || emp.name || String(emp.emp_id) },
      };
    }catch(e){
      if(_planNotInstalled(e)) return { ok:false, installed:false, error:'ยังไม่ได้ติดตั้งระบบแผนผลัด — ต้องรัน supabase/shift_plans.sql ก่อน' };
      return { ok:false, error:String(e.message||e) };
    }
  }

  // ★ 24 ธ.ค. 69 — แปลงรหัสกะเป็นชื่อไทยก่อนเขียนลง sales_daily
  //   ตาราง sales_daily คีย์ด้วย (สาขา, วันที่, ผลัด) และฝั่งไลน์เขียนชื่อไทยมาตลอด
  //   ถ้าฟอร์มเขียนรหัส M/A/N จะกลายเป็นคนละแถวกับไลน์ แยกกันอยู่ ไม่มีวันเทียบกันได้
  //   ต้องยอมตามฝั่งไลน์ เพราะรายงาน/สรุปยอด/เงินเดือนทั้งระบบอ่านชื่อไทยอยู่แล้ว
  let _shNameMap = null;
  async function _planShiftName(shiftId){
    const k = String(shiftId||'');
    if(!k) return k;
    if(!_shNameMap){
      _shNameMap = {};
      try{
        const { data } = await sb.from('shifts').select('shift_id,name,main_shift');
        (data||[]).forEach(r=>{
          const nm = String(r.name||'').trim();
          if(!nm) return;
          // ชื่อของรหัสหลัก (M/A/N) ชนะชื่อของกะย่อย เช่น M8 ที่ main_shift=M
          if(String(r.shift_id)===String(r.main_shift) || !_shNameMap[r.shift_id]) _shNameMap[r.shift_id] = nm;
        });
      }catch(e){ _shNameMap = {}; }
    }
    return _shNameMap[k] || k;   // ไม่รู้จัก → ใช้ค่าเดิม ดีกว่าเขียนค่าว่าง
  }

  // ---------- บันทึกเป้า + % เติบโต + รายการโฟกัส (ขั้นที่ 1-3 ของแผ่นประชุม) ----------
  async function planSave(empId, p){
    p = p || {};
    const emp = await lookupEmployee(empId); if(!emp) throw new Error('ไม่พบรหัสพนักงานนี้');
    const ctx = await _shiftCtx(emp);
    const branch = p.branch_id || ctx.branch || emp.branch_id || '';
    const shift  = p.shift_id  || ctx.group  || '';
    const day    = _planDay(p.plan_date || ctx.workDate);
    if(!branch || !shift || !day) return { ok:false, error:'ไม่รู้ว่าเป็นผลัดไหน' };

    const tp = _planNum(p.tgt_product), tc = _planNum(p.tgt_card), tu = _planNum(p.tgt_customers);
    const gw = _planNum(p.grow_pct);
    const tt = (tp==null && tc==null) ? null : ((tp||0)+(tc||0));
    const gb = (tp!=null && gw!=null) ? Math.round(tp*gw)/100 : null;
    const who = emp.nickname || emp.name || String(emp.emp_id);

    const row = {
      branch_id:branch, plan_date:day, shift_id:shift,
      tgt_product:tp, tgt_card:tc, tgt_total:tt, tgt_customers:tu,
      grow_pct:gw, grow_baht:gb,
    };
    // วางล่วงหน้า = วันของแผนไม่ใช่วันที่กำลังทำงาน
    const workDay = _planDay(ctx.workDate);
    if(day > workDay){ row.planned_at = new Date().toISOString(); row.planned_by_name = who; row.planned_from = workDay; }

    try{
      const { error } = await sb.from('shift_plans').upsert(row, { onConflict:'branch_id,plan_date,shift_id' });
      if(error) throw error;
      const cur = await _planFetch(branch, day, shift);
      if(!cur) return { ok:false, error:'บันทึกแล้วแต่อ่านกลับไม่ได้' };

      // ---- รายการสินค้า: ลบของเดิมแล้วใส่ชุดใหม่ (ชุดเล็ก แก้ทั้งชุดง่ายกว่าไล่ทีละแถว) ----
      if(Array.isArray(p.items)){
        const del = await sb.from('shift_plan_items').delete().eq('plan_id', cur.id);
        if(del.error) throw del.error;
        const rows = [];
        p.items.forEach((it,i)=>{
          const kind = (it.kind==='basic') ? 'basic' : 'focus';
          const name = String(it.name||'').trim().slice(0,120);
          if(!name) return;
          const qty = _planNum(it.target_qty) || 0;
          if(kind==='basic'){
            rows.push({ plan_id:cur.id, kind, basic_key:String(it.basic_key||'').slice(0,20),
              item_name:name, unit_label:String(it.unit||'').slice(0,20),
              target_qty:qty, target_baht:null, sort:i });
          }else{
            const mode = Math.min(3, Math.max(1, Number(it.mode)||1));
            const pcs  = _planNum(it.pcs) || mode;
            const price= _planNum(it.price);
            if(price==null || price<=0) return;          // ไม่มีราคา = ไม่บันทึก (กันแถวที่คิดเงินไม่ได้)
            rows.push({ plan_id:cur.id, kind, basic_key:null, item_name:name,
              sell_mode:mode, pcs_per:pcs, price,
              unit_label:String(it.unit||PLAN_UNIT[mode]||'ชิ้น').slice(0,20),
              target_qty:qty, target_baht:Math.round(qty*price*100)/100, sort:i });
          }
        });
        if(rows.length){
          const ins = await sb.from('shift_plan_items').insert(rows);
          if(ins.error) throw ins.error;
        }
        // ---- เก็บชื่อเข้าตารางค้นหา (ไม่เก็บราคาเป็นค่าตั้งต้น เก็บไว้ดูเฉย ๆ) ----
        try{
          for(const it of p.items){
            if(it.kind==='basic') continue;
            const name = String(it.name||'').trim().slice(0,120);
            const price = _planNum(it.price);
            if(!name || price==null) continue;
            const { data: ex } = await sb.from('focus_products').select('id,use_count')
              .eq('name', name).is('branch_id', null).maybeSingle();
            const patch = { name, branch_id:null, active:true, last_mode:Number(it.mode)||1,
              last_pcs:_planNum(it.pcs)||Number(it.mode)||1, last_price:price, last_used:day };
            if(ex){ await sb.from('focus_products').update(Object.assign(patch,{ use_count:(ex.use_count||0)+1 })).eq('id', ex.id); }
            else  { await sb.from('focus_products').insert(Object.assign(patch,{ use_count:1 })); }
          }
        }catch(e){ /* สถิติพลาดไม่เป็นไร แผนบันทึกไปแล้ว */ }
      }
      return { ok:true, plan: await _planFetch(branch, day, shift) };
    }catch(e){
      if(_planNotInstalled(e)) return { ok:false, installed:false, error:'ยังไม่ได้ติดตั้งระบบแผนผลัด — ต้องรัน supabase/shift_plans.sql ก่อน' };
      return { ok:false, error:String(e.message||e) };
    }
  }

  // ---------- ค้นชื่อสินค้าที่เคยจัดโปร ----------
  async function planFocusSearch(q){
    try{
      let x = sb.from('focus_products').select('name,last_mode,last_pcs,last_price,last_used,use_count')
        .eq('active', true).order('use_count',{ascending:false}).limit(30);
      const s = String(q||'').trim();
      if(s) x = x.ilike('name', '%'+s+'%');
      const { data, error } = await x;
      if(error) throw error;
      return { ok:true, rows:(data||[]).map(r=>({
        name:r.name, mode:r.last_mode==null?1:Number(r.last_mode),
        pcs:r.last_pcs==null?1:Number(r.last_pcs),
        price:r.last_price==null?null:Number(r.last_price),
        last_used:_planDay(r.last_used), use_count:Number(r.use_count||0),
      })) };
    }catch(e){
      if(_planNotInstalled(e)) return { ok:true, rows:[] };
      return { ok:true, rows:[] };
    }
  }

  // ---------- ปิดงานประชุม (ติ๊กคนเข้าวง + รูป 2 รูป + ย้ำพิเศษ) ----------
  async function planMeet(empId, p){
    p = p || {};
    const emp = await lookupEmployee(empId); if(!emp) throw new Error('ไม่พบรหัสพนักงานนี้');
    const photos = (Array.isArray(p.photos)?p.photos:[]).filter(u=>typeof u==='string' && u);
    if(photos.length < 2) return { ok:false, error:'ต้องแนบรูป 2 รูป — หน้า Log Book และวงประชุม' };
    const att = (Array.isArray(p.attendees)?p.attendees:[]).slice(0,40);
    if(!att.some(a=>a && a.joined)) return { ok:false, error:'ต้องมีอย่างน้อย 1 คนที่เข้าประชุม' };
    try{
      const { error } = await sb.from('shift_plans').update({
        meet_at: new Date().toISOString(),
        meet_by: String(emp.emp_id), meet_by_name: emp.nickname||emp.name||String(emp.emp_id),
        attendees: att, meet_photos: photos.slice(0,6),
        meet_note: String(p.note||'').slice(0,500),
      }).eq('id', Number(p.plan_id)||0);
      if(error) throw error;
      return { ok:true };
    }catch(e){
      if(_planNotInstalled(e)) return { ok:false, installed:false, error:'ยังไม่ได้ติดตั้งระบบแผนผลัด' };
      return { ok:false, error:String(e.message||e) };
    }
  }

  // ---------- เช้าวันจริง: ยืนยันแผนที่วางไว้เมื่อวาน ----------
  async function planConfirm(empId, p){
    p = p || {};
    const emp = await lookupEmployee(empId); if(!emp) throw new Error('ไม่พบรหัสพนักงานนี้');
    const sc = _planNum(p.sc_recheck);
    if(sc==null || sc<=0) return { ok:false, error:'ต้องใส่เป้าสินค้าที่ขึ้นบนหน้าจอ SC เช้านี้' };
    const id = Number(p.plan_id)||0;
    try{
      const { data: cur, error: e0 } = await sb.from('shift_plans')
        .select('id,tgt_product,tgt_card,grow_pct').eq('id', id).maybeSingle();
      if(e0) throw e0;
      if(!cur) return { ok:false, error:'ไม่พบแผนนี้' };
      const patch = {
        confirmed_at: new Date().toISOString(),
        confirmed_by_name: emp.nickname||emp.name||String(emp.emp_id),
        sc_recheck: sc,
      };
      // เป้าบน SC เช้านี้ไม่ตรงกับที่คีย์ล่วงหน้า → ยึดของเช้านี้ แล้วคิดเป้าเติบโตใหม่
      const old = cur.tgt_product==null?null:Number(cur.tgt_product);
      if(old==null || Math.abs(sc-old) > 1){
        patch.tgt_product = sc;
        patch.tgt_total = sc + Number(cur.tgt_card||0);
        if(cur.grow_pct!=null) patch.grow_baht = Math.round(sc*Number(cur.grow_pct))/100;
      }
      const { error } = await sb.from('shift_plans').update(patch).eq('id', id);
      if(error) throw error;
      return { ok:true, changed: !!patch.tgt_product, tgt_product: patch.tgt_product!=null?patch.tgt_product:old,
               grow_baht: patch.grow_baht!=null?patch.grow_baht:null };
    }catch(e){
      if(_planNotInstalled(e)) return { ok:false, installed:false, error:'ยังไม่ได้ติดตั้งระบบแผนผลัด' };
      return { ok:false, error:String(e.message||e) };
    }
  }

  // ---------- ปิดผลัด: ยอดจริง + จำนวนโฟกัสที่ขายได้ ----------
  //   เขียนลง sales_daily ด้วย เพื่อให้หน้าคุณภาพข้อมูลและรายงานเดิมใช้ได้ทันที
  //   ตั้ง edited_at/edited_by ไว้ด้วย เพราะ _salesKeepEdited ให้ค่าที่แก้มือชนะไฟล์ไลน์
  async function planClose(empId, p){
    p = p || {};
    const emp = await lookupEmployee(empId); if(!emp) throw new Error('ไม่พบรหัสพนักงานนี้');
    const who = emp.nickname||emp.name||String(emp.emp_id);
    let id = Number(p.plan_id)||0;
    const sp = _planNum(p.sales_product), sc2 = _planNum(p.sales_card), cu = _planNum(p.customers);
    if(sp==null) return { ok:false, error:'ต้องใส่ยอดขายสินค้า' };
    if(cu==null) return { ok:false, error:'ต้องใส่จำนวนลูกค้า' };
    if(!Number.isInteger(cu)) return { ok:false, error:'จำนวนลูกค้าต้องเป็นจำนวนเต็ม' };
    const stIn = _planNum(p.sales_total);
    const st = (stIn!=null) ? stIn : (sp + (sc2||0));

    try{
      // ★ 24 ธ.ค. 69 — ปิดผลัดส่งยอดได้เสมอ แม้ผลัดนี้ไม่ได้ตั้งเป้าไว้
      //   การส่งยอดขายคือ "งานที่ต้องทำทุกผลัด" ส่วนการตั้งเป้า/โฟกัสเป็นของเสริม
      //   ถ้าไม่มีแถวแผนของผลัดนี้ ให้สร้างแถวเปล่าขึ้นมารับยอด ไม่ใช่ปฏิเสธ
      //   (วันแรกที่เปิดใช้ ไม่มีใครวางแผนไว้ล่วงหน้าเลย — ของเดิมเลยส่งยอดไม่ได้ทั้งวัน)
      const ctxC = await _shiftCtx(emp);
      const brC  = p.branch_id || ctxC.branch || emp.branch_id || '';
      const shC  = p.shift_id  || ctxC.group  || '';
      const dayC = _planDay(p.work_date || ctxC.workDate);
      let pl = null;
      if(id){
        const { data, error: e0 } = await sb.from('shift_plans').select('*').eq('id', id).maybeSingle();
        if(e0) throw e0; pl = data || null;
      }
      if(!pl){
        if(!brC || !shC || !dayC) return { ok:false, error:'ไม่รู้ว่าเป็นผลัดไหน' };
        const { data: found } = await sb.from('shift_plans').select('*')
          .eq('branch_id', brC).eq('plan_date', dayC).eq('shift_id', shC).maybeSingle();
        pl = found || null;
        if(!pl){
          const { data: made, error: eM } = await sb.from('shift_plans')
            .upsert({ branch_id: brC, plan_date: dayC, shift_id: shC },
                    { onConflict:'branch_id,plan_date,shift_id' })
            .select('*').maybeSingle();
          if(eM) throw eM;
          pl = made || null;
        }
        if(!pl) return { ok:false, error:'สร้างแผนของผลัดนี้ไม่สำเร็จ' };
        id = pl.id;
      }

      // ---- ยอดโฟกัสที่ขายได้ ----
      let fxSold = 0;
      if(Array.isArray(p.items) && p.items.length){
        const { data: cur, error: e1 } = await sb.from('shift_plan_items').select('*').eq('plan_id', id);
        if(e1) throw e1;
        const byId = {}; (cur||[]).forEach(r=>{ byId[r.id]=r; });
        for(const it of p.items){
          const row = byId[Number(it.id)]; if(!row) continue;
          const q = _planNum(it.sold_qty);
          let baht = null;
          if(row.kind==='basic') baht = _planNum(it.sold_baht);
          else if(q!=null) baht = Math.round(q*Number(row.price||0)*100)/100;
          fxSold += (baht||0);
          const up = await sb.from('shift_plan_items').update({ sold_qty:q, sold_baht:baht }).eq('id', row.id);
          if(up.error) throw up.error;
        }
      }
      // ด่าน: ยอดโฟกัสรวมมากกว่ายอดขายสินค้าทั้งผลัด = เป็นไปไม่ได้
      if(fxSold > sp + 0.5) return { ok:false, error:'ยอดโฟกัสรวม '+Math.round(fxSold).toLocaleString()+' บาท มากกว่ายอดขายสินค้าทั้งผลัด — ตรวจอีกที' };

      const { error } = await sb.from('shift_plans').update({
        closed_at: new Date().toISOString(), closed_by_name: who,
      }).eq('id', id);
      if(error) throw error;

      // ---- เขียนลง sales_daily (ของเดิมทั้งระบบอ่านจากตารางนี้) ----
      let salesSaved = false, salesErr = '', salesKept = [];
      try{
        const now = new Date().toISOString();
        const row = {
          branch_id: pl.branch_id, sale_date: _planDay(pl.plan_date),
          shift: await _planShiftName(pl.shift_id),   // ★ ชื่อไทย ให้ตรงกับที่ไลน์เขียน
          target_product: pl.tgt_product, target_card: pl.tgt_card, target_total: pl.tgt_total,
          sales_product: sp, sales_card: sc2, sales_total: st,
          customers: cu, per_head: cu ? Math.round(sp/cu*100)/100 : null,
          allcafe_cups: _planNum(p.allcafe_cups), allcafe_baht: _planNum(p.allcafe_baht),
          delivery_bills: _planNum(p.delivery_bills), delivery_baht: _planNum(p.delivery_baht),
          truewallet_baht: _planNum(p.truewallet_baht),
          truewallet_pct: (_planNum(p.truewallet_baht)!=null && sp) ? Math.round(_planNum(p.truewallet_baht)/sp*10000)/100 : null,
          reporter: who, source: 'form',
          edited_at: now, edited_by: who, edit_note: 'คีย์จากฟอร์มปิดผลัด',
          // ★ 24 ธ.ค. 69 — เก็บตัวเลขฝั่งฟอร์มไว้ต่างหาก เพื่อเทียบกับที่พิมพ์ส่งไลน์
          //   sales_* คือค่าที่ระบบใช้จริง (ยึดฟอร์มก่อน) — form_* คือของดิบที่ไลน์ไม่มีวันทับ
          //   ห้ามแตะ line_* ตรงนี้ เป็นช่องของฝั่งไลน์
          form_product: sp, form_card: sc2, form_total: st, form_customers: cu,
          form_at: now, form_by: who,
        };
        // ★ 24 ธ.ค. 69 — สำรองรายช่อง: ช่องไหนหัวหน้าผลัดเว้นว่าง อย่าเขียนทับของไลน์
        //   ตัด key ที่เป็น null ออกจาก payload — Supabase upsert จะอัปเดตเฉพาะคอลัมน์ที่ส่งไป
        //   ค่าเดิมที่ไลน์เคยส่งมาจึงอยู่ครบ  ส่วน form_* ยังเขียน null ตามจริง (เป็นบันทึกของฟอร์ม)
        //   พิมพ์ 0 ไม่ใช่เว้นว่าง — _planNum('0') คืน 0 จึงถูกส่งไปทับตามเจตนา
        const _KEEPNULL = { branch_id:1, sale_date:1, shift:1, reporter:1, source:1,
                            edited_at:1, edited_by:1, edit_note:1,
                            form_product:1, form_card:1, form_total:1, form_customers:1, form_at:1, form_by:1 };
        const _blank = [];
        Object.keys(row).forEach(k=>{
          if(row[k]==null && !_KEEPNULL[k]){ _blank.push(k); delete row[k]; }
        });
        const r = await sb.from('sales_daily').upsert(row, { onConflict:'branch_id,sale_date,shift' });
        if(r.error) salesErr = r.error.message; else { salesSaved = true; salesKept = _blank; }
      }catch(e){ salesErr = String(e.message||e); }

      return { ok:true, sales_saved: salesSaved, sales_error: salesErr, sales_kept: salesKept, focus_baht: Math.round(fxSold*100)/100 };
    }catch(e){
      if(_planNotInstalled(e)) return { ok:false, installed:false, error:'ยังไม่ได้ติดตั้งระบบแผนผลัด' };
      return { ok:false, error:String(e.message||e) };
    }
  }

  // export
  window.HR = { sb, loadConfig, uploadPhoto, hardRefresh,
    reviewCheckPassword, reviewSetPassword, reviewCycleRange, reviewLoad, reviewSave, reviewSetDil, reviewShiftDetail, reviewShiftControllers, reviewMarkDay, reviewSetDayOT, installmentList, installmentCreate, installmentCancel, installmentDiscount,
    riderIsRider, riderMyVehicles, riderItems, riderEligibility, riderSubmitClaim, riderMyClaims, riderDistanceYear, riderTodayOdometer, riderLogOdometer,
    riderFuelConfig, riderFuelQuota, riderFuelSubmit, riderFuelMyList, registerFace, faceCheck, checkIn, checkInAdvisory, checkOut, bangkokDate, todayAttendance, selfStatus, myWorkHistory, myHistoryCycles, mySalesPerf, myStarAwards, branchStars, markStarSeen, starSeenLocal, jobDesc, jobDescCfg, jobDescSaveBand, jobDescSaveDelivery, requestLeave, myLeaves, getLeaveProposals, respondProposal, getMyNotifications, markNotificationsSeen, lookupEmployee, submitProfile, getMyProfile, getLeaveRules, getLeaveUsage, myAbsenceNotices, myDiscSnapshot, myExitOpen, myExitPreview, myExitSubmit, myExitWithdrawAsk, myExitCertAsk, acceptRules, getRuleAck, submitHandover, getPendingHandover, receiveHandover, reportNoHandover, getMyTasks, submitTask, getBranchTasks, reviewTask, getShiftBoard, doTaskSelf, assignColleague, leaderLogin, addShiftMember, leaderInfo, leaderConfirm, leadOptions, getMyAssignments, pullTask, submitTaskMulti, taskDraftPush, taskDraftDrop, taskDraftNote, getPrevShiftReview, reviewPrevTask, getMyFixTasks, getHandoverReport, myStatus, acknowledgeStatus, getAnnouncements, getPendingAnnouncements, getImageAnnouncements, markAnnouncementOpened, ackAnnouncement, getPendingDiscAcks, ackDiscAction, myDisciplineLadder, myDiscContext, getPendingHqReviews, ackHqReview, getSpecialTasks, submitSpecialTask, getMyMgrTasks, submitMgrTaskByEmp, getWarehouses, getShiftController, claimShiftController, releaseShiftController, getGoodsReceiving, submitGoodsReceipt, goodsConfirm, qssRef,
    crateCountState, submitCrateCount, crateCountConfirm,
    taskCloseCannotDo, taskReopen, shiftSubmitState, shiftSubmit, prevShiftNotes, unsubmitTask, overdueFixState,
    pendingCheckouts, releaseCheckout,   // ★ 11 ธ.ค. 69 — ตรวจแล้วปล่อยออกงานรายคน
    handoverBoard, handoverAdd, handoverDrop, handoverReview, handoverAck, handoverAssign, handoverCancel, getQaFolders, getQaItems, qaMyBoard, qaFolderFor, qaLookupProduct, qaSetProductImage, qaProductList, QA_REMOVE_REASON, qaCleanQueue, qaCleanCount, qaApplyCleanImage, qaKeepOldImage, qaRevertCleanImage, qaFindDuplicate, qaAddItem, qaUpdateItemStatus, qaCreateFolder, getQssiChecklist, submitQssiCheck, undoQssiCheck, addQssiPhotos, saveQssiDraft,
    getScaChecklist, saveScaTick, clearScaTicks, getScaProgress,
    getScaBranchesHr, getScaChecklistHr, saveScaTickHr, clearScaTicksHr, getMyShelves, submitShelfCheck, ojtMine, ojtAck, ojtTeachBoard, ojtTeachGet, ojtTeachMark, getMyExams, getExamPaper, submitExam, applyExamDiscipline, extendShift, requestDualShift, requestCheckoutCorrection, getCheckoutState, getPositions, getBranchesPublic, submitApplication,
    getAdvanceQuota, submitAdvance, myAdvances, cancelAdvance, getAdvanceWindow,
    shirtConfig, shirtMyState, shirtMyOrders, shirtSubmit, shirtCancel, shirtSizeList, shirtPriceOf,
    planGet, planSave, planFocusSearch, planMeet, planConfirm, planClose };
})();
